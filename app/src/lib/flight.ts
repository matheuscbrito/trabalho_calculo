// O voo da câmera: uma curva parametrizada r(t) que passa por pontos escolhidos.
//
// Cada trecho entre dois pontos é um polinômio cúbico (spline de Catmull-Rom centrípeta), então
// r e r′ são contínuas nas junções e a câmera não dá trancos. Para andar com a velocidade que a
// gente quer, usamos o comprimento de arco s(t) = ∫ ‖r′(τ)‖ dτ e invertemos: dado s, achamos t.

import type { V3 } from './volume3d'

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const len = (a: V3) => Math.hypot(a[0], a[1], a[2])
export const norm = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
export const lerp = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]

/** Catmull-Rom centrípeta entre p1 e p2 (u ∈ [0, 1]); não faz laços nem passa muito do ponto. */
function catmull(p0: V3, p1: V3, p2: V3, p3: V3, u: number): V3 {
  const knot = (a: V3, b: V3) => Math.max(Math.sqrt(len(sub(b, a))), 1e-3)
  const t0 = 0, t1 = t0 + knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3)
  const t = t1 + (t2 - t1) * u
  const mix = (a: V3, b: V3, ta: number, tb: number) => lerp(a, b, (t - ta) / (tb - ta))
  const A1 = mix(p0, p1, t0, t1), A2 = mix(p1, p2, t1, t2), A3 = mix(p2, p3, t2, t3)
  const B1 = mix(A1, A2, t0, t2), B2 = mix(A2, A3, t1, t3)
  return mix(B1, B2, t1, t2)
}

/** Curva que passa por todos os pontos, trecho a trecho, com tabela de comprimento de arco. */
export class Spline {
  private ext: V3[]
  readonly arc: Float64Array[] = [] // s acumulado em amostras uniformes de u, por trecho
  readonly lengths: number[] = []
  static readonly SAMPLES = 96

  constructor(readonly pts: V3[]) {
    const n = pts.length
    // pontos fantasmas nas pontas: reflexo do vizinho
    this.ext = [sub(mul(pts[0], 2), pts[1] ?? pts[0]), ...pts, sub(mul(pts[n - 1], 2), pts[n - 2] ?? pts[n - 1])]
    for (let i = 0; i < n - 1; i++) {
      const tab = new Float64Array(Spline.SAMPLES + 1)
      let prev = this.at(i, 0)
      for (let k = 1; k <= Spline.SAMPLES; k++) {
        const p = this.at(i, k / Spline.SAMPLES)
        tab[k] = tab[k - 1] + len(sub(p, prev)) // ∫‖r′‖ dt pela soma das cordas
        prev = p
      }
      this.arc.push(tab)
      this.lengths.push(tab[Spline.SAMPLES])
    }
  }

  get segments() { return this.pts.length - 1 }

  at(i: number, u: number): V3 {
    const e = this.ext
    return catmull(e[i], e[i + 1], e[i + 2], e[i + 3], Math.max(0, Math.min(1, u)))
  }

  /** r′(u) por diferença central (mm por unidade de u). */
  deriv(i: number, u: number): V3 {
    const h = 1e-3
    const a = this.at(i, Math.max(0, u - h)), b = this.at(i, Math.min(1, u + h))
    return mul(sub(b, a), 1 / (Math.min(1, u + h) - Math.max(0, u - h)))
  }

  /** Inverte o comprimento de arco: o u em que s(u) = s. */
  uAt(i: number, s: number) {
    const tab = this.arc[i], n = Spline.SAMPLES
    if (s <= 0) return 0
    if (s >= tab[n]) return 1
    let lo = 0, hi = n
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tab[m] < s) lo = m; else hi = m }
    return (lo + (s - tab[lo]) / (tab[hi] - tab[lo] || 1)) / n
  }
}

/** Um voo: a posição segue uma spline, o olhar segue outra (os alvos), com paradas. */
export interface Flight {
  path: Spline
  looks: Spline
  legs: { travel: number; dwell: number }[] // segundos por trecho
  stops: number[] // bolsão em que se para ao fim de cada trecho (0 = nenhum)
}

export interface FlightState {
  pos: V3
  fwd: V3
  leg: number
  u: number // parâmetro dentro do trecho
  s: number // comprimento de arco percorrido no trecho (mm)
  L: number // comprimento do trecho (mm)
  speed: number // ‖dr/dτ‖ em mm/s
  dwelling: boolean
  dwellT: number // segundos parado no fim do trecho
  dwellDur: number // duração da parada
  done: boolean
  stop: number
}

const ease = (x: number) => (1 - Math.cos(Math.PI * x)) / 2 // começa e termina parado
const easeD = (x: number) => (Math.PI / 2) * Math.sin(Math.PI * x)

/** Monta o voo: duração de cada trecho proporcional ao comprimento dele. */
export function makeFlight(points: V3[], looks: V3[], stops: number[], { speed = 95, dwell = 2.6, minTravel = 1.6, dwells }: { speed?: number; dwell?: number; minTravel?: number; dwells?: number[] } = {}): Flight {
  const path = new Spline(points)
  const lk = new Spline(looks)
  const legs = path.lengths.map((L, i) => ({
    travel: Math.max(minTravel, 0.9 + L / speed),
    dwell: dwells?.[i] ?? (stops[i] ? dwell : 0),
  }))
  return { path, looks: lk, legs, stops }
}

export function flightAt(f: Flight, time: number): FlightState {
  let tt = time
  for (let i = 0; i < f.legs.length; i++) {
    const { travel, dwell } = f.legs[i]
    const L = f.path.lengths[i]
    if (tt <= travel + dwell || i === f.legs.length - 1) {
      const x = Math.min(1, tt / travel)
      const s = L * ease(x)
      const u = f.path.uAt(i, s)
      const pos = f.path.at(i, u)
      const target = f.looks.at(i, u)
      let fwd = norm(sub(target, pos))
      // no meio do trecho a câmera olha um pouco para a frente (r′), como num voo de verdade
      const T = f.path.deriv(i, u)
      if (len(T) > 1e-6) fwd = norm(lerp(fwd, norm(T), 0.55 * Math.sin(Math.PI * x) ** 2))
      return {
        pos, fwd, leg: i, u, s, L,
        speed: x < 1 ? (L * easeD(x)) / travel : 0,
        dwelling: x >= 1,
        dwellT: Math.max(0, tt - travel),
        dwellDur: dwell,
        done: i === f.legs.length - 1 && tt >= travel + dwell,
        stop: x >= 1 ? f.stops[i] : 0,
      }
    }
    tt -= travel + dwell
  }
  throw new Error('voo vazio')
}

export const flightDuration = (f: Flight) => f.legs.reduce((s, l) => s + l.travel + l.dwell, 0)
