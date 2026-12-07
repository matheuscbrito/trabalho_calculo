import { useCallback, useEffect, useRef, useState } from 'react'
import { add, flightAt, makeFlight, mul, norm, sub, len, type Flight, type FlightState } from '../lib/flight'
import { cameraBasis, LungRenderer, project, type Camera } from '../lib/render3d'
import { fmt, VOO } from '../lib/ui'
import type { Cluster, V3, Volume3D } from '../lib/volume3d'

type Mode = 'orbit' | 'free' | 'flight'

const FOV = (50 * Math.PI) / 180
const FOV_IN = (88 * Math.PI) / 180 // dentro do bolsão: grande-angular, como a ótica de um endoscópio
const ET = 0.32 // nível dos bolsões no campo suavizado (o mesmo do shader)
const VESSEL_T = 0.4 // nível do campo dos vasos (máscara suavizada)
const TAGS = 12 // quantos bolsões ganham etiqueta na tela
const TOUR = 8 // quantos o passeio visita
const MAP_FOV = (38 * Math.PI) / 180
const MAP_H = 230 // altura do mapa (px)

interface Hud {
  mode: Mode
  fs: FlightState | null
  legs: number
  tour: boolean
  paused: boolean
  inside: number // bolsão em que a câmera está (0 = fora)
}

/** Valor do campo k (0 pulmão, 1 vias aéreas, 2 bolsões, 3 vasos) em p, interpolado como na placa de vídeo. */
function fieldAt(d: Volume3D, p: V3, k: number) {
  const g = [p[0] / d.vox[0] - 0.5, p[1] / d.vox[1] - 0.5, p[2] / d.vox[2] - 0.5]
  const n = [d.nx, d.ny, d.nz]
  const i0 = g.map((v, a) => Math.max(0, Math.min(n[a] - 1, Math.floor(v))))
  const i1 = i0.map((v, a) => Math.min(n[a] - 1, v + 1))
  const f = g.map((v, a) => Math.max(0, Math.min(1, v - i0[a])))
  let s = 0
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? i1[0] : i0[0], y = c & 2 ? i1[1] : i0[1], z = c & 4 ? i1[2] : i0[2]
    const w = (c & 1 ? f[0] : 1 - f[0]) * (c & 2 ? f[1] : 1 - f[1]) * (c & 4 ? f[2] : 1 - f[2])
    s += w * d.tex[((z * d.ny + y) * d.nx + x) * 4 + k]
  }
  return s / 255
}

/** Número do bolsão em p (procura num cubinho em volta, porque a parede suavizada passa um pouco da máscara). */
function idNear(d: Volume3D, p: V3) {
  const ci = Math.floor(p[0] / d.vox[0]), cj = Math.floor(p[1] / d.vox[1]), ck = Math.floor(p[2] / d.vox[2])
  for (let r = 0; r <= 2; r++)
    for (let k = ck - r; k <= ck + r; k++) for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
      if (i < 0 || j < 0 || k < 0 || i >= d.nx || j >= d.ny || k >= d.nz) continue
      const id = d.ids[(k * d.ny + j) * d.nx + i]
      if (id) return id
    }
  return 0
}

/** Gira v em torno do eixo unitário a pelo ângulo th (fórmula de Rodrigues). */
function rotate(v: V3, a: V3, th: number): V3 {
  const c = Math.cos(th), s = Math.sin(th), k = (1 - c) * (a[0] * v[0] + a[1] * v[1] + a[2] * v[2])
  const x: V3 = [a[1] * v[2] - a[2] * v[1], a[2] * v[0] - a[0] * v[2], a[0] * v[1] - a[1] * v[0]]
  return [v[0] * c + x[0] * s + a[0] * k, v[1] * c + x[1] * s + a[1] * k, v[2] * c + x[2] * s + a[2] * k]
}

interface Orbit { target: V3; dist: number; az: number; el: number }
const orbitPos = (o: Orbit): V3 => add(o.target, mul([Math.cos(o.el) * Math.cos(o.az), Math.cos(o.el) * Math.sin(o.az), Math.sin(o.el)], o.dist))

/** O pulmão em 3D: girar por fora, voar por dentro e visitar cada bolsão de enfisema. */
export default function Lung3D({ data, loading, onOpenSlice }: {
  data: Volume3D | null
  loading: string | null
  lungL: number | null // volume do pulmão pela integral de A(z) (etapa 4), em litros
  onOpenSlice: (index: number) => void // abre a fatia (base 0) na etapa do enfisema
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const tagRefs = useRef<(HTMLButtonElement | null)[]>([])
  const mapRef = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<LungRenderer | null>(null)
  const [glError, setGlError] = useState<string | null>(null)

  const [hud, setHud] = useState<Hud>({ mode: 'orbit', fs: null, legs: 0, tour: false, paused: false, inside: 0 })
  const [sel, setSel] = useState(0)
  const [show, setShow] = useState({ vessels: true, airways: true })
  const [cut, setCut] = useState<number | null>(null) // altura do corte (mm) ou null
  const [full, setFull] = useState(false)

  // Estado que muda a cada quadro fica em ref (não re-renderiza o React 60 vezes por segundo)
  const S = useRef({
    mode: 'orbit' as Mode,
    orbit: { target: [0, 0, 0], dist: 600, az: -Math.PI / 2, el: 0.12 } as Orbit,
    home: { target: [0, 0, 0], dist: 600, az: -Math.PI / 2, el: 0.12 } as Orbit,
    pos: [0, 0, 0] as V3,
    fwd: [0, 1, 0] as V3,
    yaw: 0,
    pitch: 0,
    flight: null as Flight | null,
    ft: 0,
    fs: null as FlightState | null,
    tour: false,
    paused: false,
    after: 'free' as 'free' | 'orbit',
    keys: new Set<string>(),
    lastInput: 0,
    sel: 0,
    hover: 0,
    show: { vessels: true, airways: true },
    cutZ: 1e9,
    scale: Math.min(window.devicePixelRatio || 1, 1),
    inK: 0, // 0..1, suavizado: quanto a câmera está dentro de um bolsão
    inId: 0,
    inRange: 15,
    fov: FOV,
    lookAround: [] as boolean[], // paradas dentro de um bolsão: a câmera olha em volta
    enters: [] as boolean[], // trechos que terminam dentro de um bolsão: a vinheta da ótica cresce no caminho
    lens: 0, // 0..1: ótica do endoscópio (vinheta, grande-angular, distorção)
    aspect: 1.6, // largura/altura da imagem principal
    map: null as { key: string; img: HTMLCanvasElement; cam: Camera } | null, // mapa do bolsão já desenhado
  })

  // ── Renderizador ──
  useEffect(() => {
    try {
      renderer.current = new LungRenderer(canvasRef.current!)
    } catch (e) {
      setGlError(e instanceof Error ? e.message : String(e))
    }
    return () => { renderer.current?.dispose(); renderer.current = null }
  }, [])

  // ── Novo volume: câmera de frente, enquadrando o pulmão ──
  useEffect(() => {
    if (!data || !renderer.current) return
    renderer.current.setVolume(data)
    const size = renderer.current.size
    const R = 0.5 * Math.hypot(size[0], size[1], size[2])
    const home: Orbit = { target: data.lungCenter, dist: (R / Math.sin(FOV / 2)) * 0.78, az: -Math.PI / 2 - 0.35, el: 0.18 }
    const s = S.current
    s.home = home
    s.orbit = { ...home }
    s.mode = 'orbit'
    s.flight = null
    s.tour = false
    s.sel = 0
    s.lastInput = performance.now()
    setSel(0)
    setCut(null)
    setHud({ mode: 'orbit', fs: null, legs: 0, tour: false, paused: false, inside: 0 })
  }, [data])

  useEffect(() => { S.current.show = show }, [show])
  useEffect(() => { S.current.cutZ = cut ?? 1e9 }, [cut])

  // ── Voos ──
  const startFlight = useCallback((points: V3[], looks: V3[], stops: number[], after: 'free' | 'orbit', tour: boolean, dwells?: number[],
    lookAround: boolean[] = [], { enters = [] as boolean[], speed }: { enters?: boolean[]; speed?: number } = {}) => {
    const s = S.current
    s.flight = makeFlight(points, looks, stops, { dwells, speed })
    s.lookAround = lookAround
    s.enters = enters
    s.ft = 0
    s.mode = 'flight'
    s.after = after
    s.tour = tour
    s.paused = false
    setHud((h) => ({ ...h, mode: 'flight', tour, paused: false, legs: points.length - 1 }))
  }, [])

  const viewpoint = (cl: Cluster, from: V3): V3 => {
    const d = Math.max(22, Math.min(95, cl.r * 3.2 + 18))
    let dir = sub(from, cl.c)
    if (len(dir) < 1e-3) dir = [0, -1, 0]
    return add(cl.c, mul(norm(dir), d))
  }

  // Entrar no bolsão: um zoom só, de onde a câmera está até o ponto mais fundo. No fim do caminho a
  // ótica do endoscópio fecha em volta da imagem e a parede troca de textura; lá dentro a câmera fica
  // parada, para o médico explorar. (O passeio automático ainda para do lado de fora e olha em volta.)
  const DWELL_OUT = 2.2, DWELL_IN = 6
  const inLook = (cl: Cluster, vp: V3): V3 => {
    let dir = sub(cl.inner, vp)
    if (len(dir) < 1e-3) dir = sub(cl.c, vp)
    return add(cl.inner, mul(norm(dir), 40))
  }

  const flyTo = useCallback((cl: Cluster) => {
    const s = S.current
    s.sel = cl.id
    setSel(cl.id)
    if (s.inId === cl.id) return // já está dentro dele
    startFlight([s.pos, cl.inner], [add(s.pos, mul(s.fwd, 80)), inLook(cl, s.pos)], [cl.id], 'free', false,
      [0], [false], { enters: [true], speed: 220 })
  }, [startFlight])

  // Sair do bolsão: a câmera recua pela direção de onde olha e para do lado de fora, olhando para ele
  const exitBulla = useCallback(() => {
    const s = S.current
    const cl = data?.clusters.find((c) => c.id === s.inId)
    if (!cl) return
    const d = Math.max(22, Math.min(95, cl.r * 3.2 + 18))
    const vp = add(cl.c, mul(s.fwd, -d))
    startFlight([s.pos, vp], [add(s.pos, mul(s.fwd, 80)), cl.c], [cl.id], 'free', false, [0])
  }, [data, startFlight])

  const flyHome = useCallback(() => {
    const s = S.current
    s.sel = 0
    setSel(0)
    startFlight([s.pos, orbitPos(s.home)], [add(s.pos, mul(s.fwd, 80)), s.home.target], [0], 'orbit', false)
  }, [startFlight])

  const tour = useCallback(() => {
    if (!data) return
    const s = S.current
    const pool = data.clusters.slice(0, TOUR)
    if (!pool.length) return
    // ordem: sempre o bolsão mais perto de onde a câmera está (caminho curto)
    const order: Cluster[] = []
    let at = s.pos
    const left = [...pool]
    while (left.length) {
      let bi = 0
      left.forEach((c, i) => { if (len(sub(c.c, at)) < len(sub(left[bi].c, at))) bi = i })
      order.push(left[bi])
      at = left[bi].c
      left.splice(bi, 1)
    }
    const points: V3[] = [s.pos], looks: V3[] = [add(s.pos, mul(s.fwd, 80))], stops: number[] = []
    const dwells: number[] = [], around: boolean[] = []
    let prev = s.pos
    for (const cl of order) {
      // de fora, depois por dentro
      const vp = viewpoint(cl, prev)
      points.push(vp); looks.push(cl.c); stops.push(cl.id); dwells.push(DWELL_OUT); around.push(false)
      points.push(cl.inner); looks.push(inLook(cl, vp)); stops.push(cl.id); dwells.push(DWELL_IN); around.push(true)
      prev = cl.inner
    }
    points.push(orbitPos(s.home)); looks.push(s.home.target); stops.push(0); dwells.push(0); around.push(false)
    startFlight(points, looks, stops, 'orbit', true, dwells, around, { enters: around })
  }, [data, startFlight])

  const stopFlight = useCallback((to: 'free' | 'orbit' = 'free') => {
    const s = S.current
    s.flight = null
    s.tour = false
    if (to === 'orbit') {
      const d = sub(s.pos, s.orbit.target)
      const r = len(d) || 1
      s.orbit = { ...s.orbit, dist: r, az: Math.atan2(d[1], d[0]), el: Math.asin(Math.max(-1, Math.min(1, d[2] / r))) }
      s.mode = 'orbit'
    } else {
      s.yaw = Math.atan2(s.fwd[1], s.fwd[0])
      s.pitch = Math.asin(Math.max(-1, Math.min(1, s.fwd[2])))
      s.mode = 'free'
    }
    s.lastInput = performance.now()
    setHud((h) => ({ ...h, mode: s.mode, tour: false, paused: false, fs: null }))
  }, [])

  const setMode = (m: 'orbit' | 'free') => {
    const s = S.current
    if (m === 'orbit') { if (s.mode !== 'orbit') flyHome() }
    else if (s.mode === 'orbit') {
      // entra no pulmão: voa até o centro, olhando para a frente
      const c = s.home.target
      startFlight([s.pos, add(c, [0, -40, 10])], [add(s.pos, mul(s.fwd, 80)), add(c, [0, 60, 0])], [0], 'free', false)
    }
  }

  const togglePause = useCallback(() => {
    const s = S.current
    if (s.mode !== 'flight') return
    s.paused = !s.paused
    setHud((h) => ({ ...h, paused: s.paused }))
  }, [])

  // ── Seleção por clique no desenho: anda pelo raio até achar um bolsão ──
  const pick = useCallback((clientX: number, clientY: number) => {
    const cv = canvasRef.current
    if (!data || !cv) return 0
    const s = S.current
    const rect = cv.getBoundingClientRect()
    const x = ((clientX - rect.left) / rect.width) * 2 - 1
    const y = 1 - ((clientY - rect.top) / rect.height) * 2
    const { r, u } = cameraBasis(s.fwd)
    if (s.inK > 0.5) return 0 // de dentro, a parede é opaca: não dá para escolher outro bolsão
    const ty = Math.tan(s.fov / 2), tx = ty * (rect.width / rect.height)
    const d = norm(add(add(s.fwd, mul(r, x * tx)), mul(u, y * ty)))
    const { nx, ny, nz, vox, ids } = data
    const size: V3 = [nx * vox[0], ny * vox[1], nz * vox[2]]
    let t0 = 0, t1 = Infinity
    for (let k = 0; k < 3; k++) {
      if (Math.abs(d[k]) < 1e-9) { if (s.pos[k] < 0 || s.pos[k] > size[k]) return 0; continue }
      const a = (0 - s.pos[k]) / d[k], b = (size[k] - s.pos[k]) / d[k]
      t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b))
    }
    const cutZ = s.cutZ
    for (let t = Math.max(t0, 2); t < t1; t += 0.6) {
      const p = add(s.pos, mul(d, t))
      if (p[2] > cutZ) continue
      const i = Math.floor(p[0] / vox[0]), j = Math.floor(p[1] / vox[1]), k = Math.floor(p[2] / vox[2])
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue
      const id = ids[(k * ny + j) * nx + i]
      if (id) return id
    }
    return 0
  }, [data])

  // ── Mouse, roda e teclado ──
  useEffect(() => {
    const cv = canvasRef.current!
    let drag: { x: number; y: number; moved: number } | null = null
    let hoverRaf = 0
    const s = S.current

    const down = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY, moved: 0 }
      cv.setPointerCapture(e.pointerId)
      s.lastInput = performance.now()
    }
    const move = (e: PointerEvent) => {
      if (!drag) {
        if (hoverRaf) return
        hoverRaf = requestAnimationFrame(() => {
          hoverRaf = 0
          const id = pick(e.clientX, e.clientY)
          if (id !== s.hover) s.hover = id
          cv.style.cursor = id ? 'pointer' : 'grab'
        })
        return
      }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y
      drag.x = e.clientX; drag.y = e.clientY
      drag.moved += Math.abs(dx) + Math.abs(dy)
      s.lastInput = performance.now()
      if (s.mode === 'orbit') {
        s.orbit.az -= dx * 0.006
        s.orbit.el = Math.max(-1.45, Math.min(1.45, s.orbit.el + dy * 0.006))
      } else if (s.mode === 'free') {
        s.yaw -= dx * 0.004
        s.pitch = Math.max(-1.5, Math.min(1.5, s.pitch - dy * 0.004))
      }
    }
    const up = (e: PointerEvent) => {
      if (drag && drag.moved < 5 && data) {
        const id = pick(e.clientX, e.clientY)
        const cl = data.clusters.find((c) => c.id === id)
        if (cl) flyTo(cl)
      }
      drag = null
    }
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      s.lastInput = performance.now()
      if (s.mode === 'orbit') s.orbit.dist = Math.max(30, Math.min(s.home.dist * 2.2, s.orbit.dist * Math.exp(e.deltaY * 0.0012)))
      else if (s.mode === 'free') s.pos = add(s.pos, mul(s.fwd, -e.deltaY * (s.inK > 0.5 ? 0.03 : 0.12)))
    }
    const MOVE = new Set(['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'])
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      const k = e.key.toLowerCase()
      if (k === ' ') {
        e.preventDefault()
        if (s.mode === 'flight') togglePause()
        return
      }
      if (k === 'escape' && s.mode === 'flight') { stopFlight('free'); return }
      if (MOVE.has(k)) {
        e.preventDefault()
        if (s.mode === 'flight') stopFlight('free')
        else if (s.mode === 'orbit') stopFlight('free') // sai da órbita e passa a andar
        s.keys.add(k)
      }
      if (k === 'shift') s.keys.add('shift')
    }
    const ku = (e: KeyboardEvent) => { s.keys.delete(e.key.toLowerCase()) }
    const blur = () => s.keys.clear()

    cv.addEventListener('pointerdown', down)
    cv.addEventListener('pointermove', move)
    cv.addEventListener('pointerup', up)
    cv.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', kd)
    window.addEventListener('keyup', ku)
    window.addEventListener('blur', blur)
    return () => {
      cv.removeEventListener('pointerdown', down)
      cv.removeEventListener('pointermove', move)
      cv.removeEventListener('pointerup', up)
      cv.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', kd)
      window.removeEventListener('keyup', ku)
      window.removeEventListener('blur', blur)
      cancelAnimationFrame(hoverRaf)
    }
  }, [data, pick, flyTo, stopFlight, togglePause])

  // ── Laço de desenho ──
  useEffect(() => {
    if (!data) return
    const cv = canvasRef.current!
    const root = rootRef.current!
    const s = S.current
    let raf = 0
    let last = performance.now()
    let lastHud = 0
    let frames = 0

    const fit = () => {
      const w = Math.max(1, Math.round(root.clientWidth * s.scale))
      const h = Math.max(1, Math.round(root.clientHeight * s.scale))
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h }
    }
    const ro = new ResizeObserver(fit)
    ro.observe(root)
    fit()

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (document.hidden) return
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now

      // qualidade automática: a cada 30 quadros mede quanto a placa de vídeo leva de verdade
      // (o intervalo entre quadros não serve: o navegador pode limitar a 30 por segundo)
      const measure = ++frames % 30 === 0
      if (s.mode === 'flight' && s.flight) {
        if (!s.paused) s.ft += dt
        const fs = flightAt(s.flight, s.ft)
        s.pos = fs.pos
        s.fwd = fs.fwd
        if (fs.dwelling && s.lookAround[fs.leg] && fs.dwellDur > 0) {
          // parado dentro do bolsão: olha para os lados e para cima e para baixo, voltando ao centro no fim
          const x = Math.min(1, fs.dwellT / fs.dwellDur)
          const { r: right } = cameraBasis(fs.fwd)
          s.fwd = norm(rotate(rotate(fs.fwd, [0, 0, 1], 1.05 * Math.sin(2 * Math.PI * x)), right, 0.35 * Math.sin(4 * Math.PI * x)))
        }
        s.fs = fs
        const target = s.flight.stops[fs.leg]
        if (target && target !== s.sel) { s.sel = target; setSel(target) }
        if (fs.done) {
          const after = s.after
          stopFlight(after)
          if (after === 'orbit') { s.orbit = { ...s.home }; s.sel = 0; setSel(0) }
        }
      } else if (s.mode === 'orbit') {
        if (now - s.lastInput > 4000) s.orbit.az += dt * 0.12 // gira sozinho quando ninguém mexe
        s.pos = orbitPos(s.orbit)
        s.fwd = norm(sub(s.orbit.target, s.pos))
      } else {
        s.fwd = [Math.cos(s.pitch) * Math.cos(s.yaw), Math.cos(s.pitch) * Math.sin(s.yaw), Math.sin(s.pitch)]
        const k = s.keys
        const f = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0)
        const r = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0)
        const z = (k.has('e') ? 1 : 0) - (k.has('q') ? 1 : 0)
        if (f || r || z) {
          const { r: right } = cameraBasis(s.fwd)
          const v = (k.has('shift') ? 3 : 1) * (s.inK > 0.5 ? 12 : 45) * dt // dentro do bolsão, devagar
          s.pos = add(s.pos, add(add(mul(s.fwd, f * v), mul(right, r * v)), [0, 0, z * v]))
          s.lastInput = now
        }
      }

      // Dentro de um bolsão? O campo dos bolsões na posição da câmera passa do nível da parede.
      const e = fieldAt(data, s.pos, 2)
      const inTarget = Math.max(0, Math.min(1, (e - ET) / 0.08))
      s.inK += (inTarget - s.inK) * Math.min(1, dt * 4) // a textura troca em ~0,4 s depois de atravessar a parede
      if (s.inK < 0.002) s.inK = 0
      const id = inTarget > 0 ? idNear(data, s.pos) : 0
      if (id && id !== s.inId) {
        s.inId = id
        const cl = data.clusters.find((c) => c.id === id)
        s.inRange = cl ? Math.max(6, Math.min(28, cl.r * 0.9)) : 12
        if (s.sel !== id) { s.sel = id; setSel(id) }
      } else if (!inTarget && s.inK < 0.5) s.inId = 0
      // ótica: no voo de entrada ela vai fechando com o caminho percorrido; fora do voo segue a posição
      let lensFlight = 0
      if (s.mode === 'flight' && s.fs && s.enters[s.fs.leg]) {
        const x = s.fs.L > 0 ? s.fs.s / s.fs.L : 1
        lensFlight = x * x * (3 - 2 * x) // suave no começo e no fim
      }
      s.lens = Math.max(s.inK, lensFlight)
      s.fov = FOV + (FOV_IN - FOV) * s.lens

      const cam: Camera = { pos: s.pos, fwd: s.fwd, fovY: s.fov }
      const opts = {
        sel: s.sel, hover: s.hover, time: now / 1000, near: s.inK > 0 ? 0.4 : s.mode === 'orbit' ? 1 : 2.5, step: s.scale < 0.6 ? 1 : 0.7, cutZ: s.cutZ,
        vesselT: VESSEL_T, showVessels: s.show.vessels, showAirways: s.show.airways, showEmph: true,
        inside: s.inK, lens: s.lens, insideRange: s.inRange,
      }
      if (measure && renderer.current) {
        const ms = renderer.current.timeDraw(cam, opts)
        const max = Math.min(window.devicePixelRatio || 1, 2)
        const next = ms > 14 ? Math.max(0.4, s.scale * 0.85) : ms < 6 ? Math.min(max, s.scale * 1.1) : s.scale
        if (Math.abs(next - s.scale) > 0.01) { s.scale = next; fit() }
      } else renderer.current?.draw(cam, opts)

      // etiquetas dos bolsões acompanham a projeção do centróide
      const W = root.clientWidth, H = root.clientHeight
      data.clusters.slice(0, TAGS).forEach((cl, i) => {
        const el = tagRefs.current[i]
        if (!el) return
        const p = project(cl.c, cam, W, H)
        const visible = p && p.z > cl.r * 1.5 && p.x > -20 && p.x < W + 20 && p.y > -20 && p.y < H + 20 && cl.c[2] <= s.cutZ
        if (!visible || s.inK > 0.2) { el.style.opacity = '0'; el.style.pointerEvents = 'none'; return }
        el.style.opacity = s.mode === 'flight' && cl.id !== s.sel ? '0.35' : '1'
        el.style.pointerEvents = 'auto'
        el.style.transform = `translate(${p.x}px, ${p.y}px)`
      })

      s.aspect = cv.width / Math.max(1, cv.height)
      drawMap(mapRef.current, renderer.current, data, s)

      if (now - lastHud > 110) {
        lastHud = now
        setHud((h) => ({ ...h, mode: s.mode, fs: s.mode === 'flight' ? s.fs : null, inside: s.inK > 0.5 ? s.inId : 0 }))
      }
    }
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); ro.disconnect() }
  }, [data, stopFlight])

  // ── Tela cheia ──
  useEffect(() => {
    const h = () => setFull(document.fullscreenElement === rootRef.current)
    document.addEventListener('fullscreenchange', h)
    return () => document.removeEventListener('fullscreenchange', h)
  }, [])
  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else rootRef.current?.requestFullscreen?.()
  }

  const selected = data?.clusters.find((c) => c.id === sel) ?? null
  const laa = data ? (100 * data.lowCm3) / data.lungCm3 : 0
  const zSize = data ? data.nz * data.vox[2] : 1
  // fatia do exame que passa pelo centróide do bolsão escolhido (base 0)
  const centerSlice = selected && data ? data.k0 + Math.max(0, Math.round(selected.c[2] / data.vox[2] - 0.5)) : 0

  return (
    <div className={`voo${full ? ' full' : ''}`} ref={rootRef}>
      <canvas ref={canvasRef} />

      <div className="voo-tags">
        {data?.clusters.slice(0, TAGS).map((cl, i) => (
          <button key={cl.id} ref={(el) => { tagRefs.current[i] = el }} className={`voo-tag${cl.id === sel ? ' on' : ''}`}
            onClick={() => flyTo(cl)} onPointerEnter={() => { S.current.hover = cl.id }}
            onPointerLeave={() => { S.current.hover = 0 }}>
            {cl.id}
          </button>
        ))}
      </div>

      <div className="voo-title">
        <div className="kicker">{VOO.n} · {VOO.goal}</div>
        <h1>Bolsões de enfisema</h1>
        {data && (
          <p>
            <b>{data.clusters.length}</b> {data.clusters.length === 1 ? 'bolsão' : 'bolsões'} de enfisema · <b>{fmt(data.lowCm3, 0)} cm³</b> com f ≤ −950 HU · <b>{fmt(laa, 1)}%</b> do pulmão
          </p>
        )}
      </div>

      {data && selected && (
        <div className="voo-panel voo-map">
          <div className="voo-panel-h col">Bolsão {selected.id}<span>{fmt(selected.volumeCm3, selected.volumeCm3 < 10 ? 1 : 0)} cm³ · pulmão {selected.side} · terço {selected.level}</span></div>
          <canvas ref={mapRef} className="map3d" style={{ height: MAP_H }} />
          <div className="map-legend">
            <span><i className="dot" />câmera</span>
            <span><i className="cone" />para onde olha</span>
            <b className={hud.inside === selected.id ? 'in' : ''}>{hud.inside === selected.id ? 'dentro do bolsão' : 'fora do bolsão'}</b>
          </div>
          <button className="vbtn see-slice" onClick={() => onOpenSlice(centerSlice)}>
            Ver na tomografia · fatia {centerSlice + 1} <span>→</span>
          </button>
        </div>
      )}

      {data && (
        <div className="voo-bar">
          {hud.mode === 'flight' ? (
            <>
              <button className="vbtn primary" onClick={togglePause}>{hud.paused ? '▶  Continuar' : '❚❚  Pausar'}</button>
              <button className="vbtn" onClick={() => stopFlight('free')}>■  Parar aqui</button>
            </>
          ) : (
            <>
              <button className="vbtn primary" onClick={tour} disabled={!data.clusters.length}>▶  Percorrer os bolsões</button>
              {hud.inside > 0 && <button className="vbtn" onClick={exitBulla}>↩  Sair do bolsão</button>}
            </>
          )}
          <div className="seg">
            <button className={hud.mode === 'orbit' ? 'on' : ''} onClick={() => setMode('orbit')}>Por fora</button>
            <button className={hud.mode === 'free' ? 'on' : ''} onClick={() => setMode('free')}>Por dentro</button>
          </div>
          <button className={`vbtn toggle${show.vessels ? ' on' : ''}`} onClick={() => setShow((v) => ({ ...v, vessels: !v.vessels }))}>
            <span className="sw" style={{ background: '#cc5463' }} />Vasos
          </button>
          <button className={`vbtn toggle${show.airways ? ' on' : ''}`} onClick={() => setShow((v) => ({ ...v, airways: !v.airways }))}>
            <span className="sw" style={{ background: '#e6dfcf' }} />Brônquios
          </button>
          <button className={`vbtn toggle${cut !== null ? ' on' : ''}`} onClick={() => setCut((c) => (c === null ? zSize * 0.55 : null))}>
            <span className="sw" style={{ background: '#9aa1aa' }} />Corte
          </button>
          {cut !== null && (
            <label className="cut">
              <input type="range" min={0} max={zSize} step={data.vox[2]} value={cut} onChange={(e) => setCut(Number(e.target.value))} />
              <span className="mono">fatia {data.k0 + Math.round(cut / data.vox[2] - 0.5) + 1}</span>
            </label>
          )}
          <button className="vbtn icon" onClick={toggleFull} title="Tela cheia">{full ? '⤡' : '⤢'}</button>
        </div>
      )}

      {data && (
        <div className="voo-hint">
          {hud.mode === 'orbit' && 'arraste para girar · roda para aproximar · clique num bolsão para ir até ele · W A S D para entrar'}
          {hud.mode === 'free' && (hud.inside
            ? `dentro do bolsão ${hud.inside} · arraste para olhar em volta · W A S D anda devagar · Q E desce e sobe`
            : 'arraste para olhar · W A S D anda · Q E desce e sobe · Shift acelera · clique num bolsão para entrar nele')}
          {hud.mode === 'flight' && 'espaço pausa · Esc ou W A S D assume o controle'}
        </div>
      )}

      {(!data || glError) && (
        <div className="voo-loading">
          <div className="box">
            {glError ? <><b>Não deu para abrir o 3D</b><span>{glError}</span></> : <><b>{loading ?? 'Montando o pulmão em 3D'}…</b><span>separando os bolsões de f ≤ −950 HU em três dimensões</span></>}
            {!glError && <div className="track"><div /></div>}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Mapa do bolsão escolhido: o bolsão sozinho, visto sempre do mesmo lugar (de frente para o paciente,
 * como a vista inicial), desenhado uma vez só. Por cima, a cada quadro: a câmera (ponto) e o campo de
 * visão dela (a pirâmide de visão cortada a uma distância fixa), projetados com a câmera do mapa.
 */
function drawMap(cv: HTMLCanvasElement | null, r: LungRenderer | null, data: Volume3D,
  s: { sel: number; aspect: number; pos: V3; fwd: V3; fov: number; home: { az: number; el: number }; map: { key: string; img: HTMLCanvasElement; cam: Camera } | null }) {
  const cl = data.clusters.find((c) => c.id === s.sel)
  if (!cv || !cl) return
  const W = cv.clientWidth, H = cv.clientHeight
  if (!W || !H) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const pw = Math.round(W * dpr), ph = Math.round(H * dpr)
  if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph }

  const key = `${data.examId}:${cl.id}:${pw}x${ph}`
  if (!s.map || s.map.key !== key) {
    if (!r) return
    const [b0, b1] = cl.box
    const center: V3 = [(b0[0] + b1[0]) / 2, (b0[1] + b1[1]) / 2, (b0[2] + b1[2]) / 2]
    const R = 0.5 * len(sub(b1, b0))
    const dir: V3 = [Math.cos(s.home.el) * Math.cos(s.home.az), Math.cos(s.home.el) * Math.sin(s.home.az), Math.sin(s.home.el)]
    const dist = (R / Math.sin(MAP_FOV / 2)) * 0.78 // a diagonal da caixa sobra; o bolsão quase nunca chega nos cantos
    const cam: Camera = { pos: add(center, mul(dir, dist)), fwd: mul(dir, -1), fovY: MAP_FOV }
    const img = r.renderImage(cam, {
      sel: 0, hover: 0, time: 0, near: 1, step: 0.5, cutZ: 1e9, vesselT: 1, showVessels: false, showAirways: false, showEmph: true,
      inside: 0, lens: 0, insideRange: 15, only: cl.id, box0: b0, box1: b1,
    }, pw, ph)
    if (!img) return
    const off = document.createElement('canvas')
    off.width = pw; off.height = ph
    off.getContext('2d')!.putImageData(img, 0, 0)
    s.map = { key, img: off, cam }
  }

  const ctx = cv.getContext('2d')!
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.drawImage(s.map.img, 0, 0)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const mc = s.map.cam
  const p = project(s.pos, mc, W, H)
  if (!p) return
  const onMap = p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H
  if (onMap) {
    // campo de visão: os quatro cantos da imagem da câmera a uma distância D, ligados à câmera
    const D = 0.14 * len(sub(cl.box[1], cl.box[0]))
    const { r, u } = cameraBasis(s.fwd)
    const ty = Math.tan(s.fov / 2), tx = ty * s.aspect
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => project(add(s.pos, mul(add(add(s.fwd, mul(r, a * tx)), mul(u, b * ty)), D)), mc, W, H))
    if (corners.every(Boolean)) {
      const c = corners as { x: number; y: number }[]
      ctx.fillStyle = 'rgba(120, 190, 255, 0.16)'
      ctx.strokeStyle = 'rgba(150, 205, 255, 0.75)'
      ctx.lineWidth = 1
      for (let i = 0; i < 4; i++) {
        const q = c[i], n = c[(i + 1) % 4]
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.lineTo(n.x, n.y); ctx.closePath(); ctx.fill()
      }
      ctx.beginPath()
      c.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)))
      ctx.closePath(); ctx.stroke()
      ctx.beginPath()
      c.forEach((q) => { ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y) })
      ctx.stroke()
      // eixo do olhar
      const f = project(add(s.pos, mul(s.fwd, D)), mc, W, H)
      if (f) { ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(f.x, f.y); ctx.stroke(); ctx.setLineDash([]) }
    }
    ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2)
    ctx.fillStyle = '#fff'; ctx.fill()
    ctx.lineWidth = 2; ctx.strokeStyle = '#4a9cff'; ctx.stroke()
  } else {
    // câmera longe do bolsão: uma seta na borda apontando para onde ela está
    const cx = W / 2, cy = H / 2
    const ang = Math.atan2(p.y - cy, p.x - cx)
    const k = Math.min((W / 2 - 12) / Math.abs(Math.cos(ang) || 1e-6), (H / 2 - 12) / Math.abs(Math.sin(ang) || 1e-6))
    const x = cx + Math.cos(ang) * k, y = cy + Math.sin(ang) * k
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang)
    ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(-5, -5); ctx.lineTo(-5, 5); ctx.closePath()
    ctx.fillStyle = 'rgba(150, 205, 255, 0.9)'; ctx.fill()
    ctx.restore()
  }
}
