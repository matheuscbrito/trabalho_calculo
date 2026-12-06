// Fatia real do paciente 1 (LCTSC-Train-S1-001) para as figuras da página inicial:
// 256 × 256 pixels em HU, gerada por scripts/fatia_exemplo.mjs (public/fatia.bin).
import { useEffect, useState } from 'react'

export const N = 256 // lado da imagem (pixels)
export const PX = 1.465 // tamanho do pixel (mm): 0,977 mm × 384/256

export interface Slice {
  f: Float32Array // HU
  grad: Float32Array // ‖∇f‖ em HU/mm
  fx: Float32Array
  fy: Float32Array
  body: Uint8Array // 1 dentro do corpo
  levels: { c: number[]; mean: number[]; cStar: number } // ‖∇f‖ médio sobre cada curva f = c
  edge: { x: number; y: number } // um ponto da parede do pulmão, para a sonda começar
}

let cache: Promise<Slice> | null = null

function build(hu: Int16Array): Slice {
  const f = Float32Array.from(hu)
  // corpo: tudo que o ar de fora (ligado à borda da imagem) não alcança
  const outside = new Uint8Array(N * N)
  const stack: number[] = []
  for (let k = 0; k < N; k++) stack.push(k, (N - 1) * N + k, k * N, k * N + N - 1)
  while (stack.length) {
    const i = stack.pop()!
    if (outside[i] || f[i] > -400) continue
    outside[i] = 1
    const x = i % N, y = (i / N) | 0
    if (x > 0) stack.push(i - 1)
    if (x < N - 1) stack.push(i + 1)
    if (y > 0) stack.push(i - N)
    if (y < N - 1) stack.push(i + N)
  }
  const body = Uint8Array.from(outside, (o) => 1 - o)

  const fx = new Float32Array(N * N), fy = new Float32Array(N * N), grad = new Float32Array(N * N)
  for (let y = 1; y < N - 1; y++) {
    for (let x = 1; x < N - 1; x++) {
      const i = y * N + x
      fx[i] = (f[i + 1] - f[i - 1]) / (2 * PX)
      fy[i] = (f[i + N] - f[i - N]) / (2 * PX)
      grad[i] = Math.hypot(fx[i], fy[i])
    }
  }
  // longe da pele: o pixel e os vizinhos a 8 px (retos e diagonais) estão dentro do corpo
  const R8 = [-8, 8, -8 * N, 8 * N, -6 * N - 6, -6 * N + 6, 6 * N - 6, 6 * N + 6]
  const deep = (i: number) => body[i] === 1 && R8.every((d) => body[i + d] === 1)

  // c* como no app: para cada c, a média de ‖∇f‖ nos pixels por onde a curva f = c passa (dentro do corpo)
  const c: number[] = [], mean: number[] = []
  for (let lv = -950; lv <= -100; lv += 10) {
    let s = 0, k = 0
    for (let y = 9; y < N - 9; y++) {
      for (let x = 9; x < N - 9; x++) {
        const i = y * N + x
        if (!deep(i)) continue
        const a = f[i] < lv
        if (a !== f[i + 1] < lv || a !== f[i + N] < lv) { s += grad[i]; k++ }
      }
    }
    c.push(lv)
    mean.push(k ? s / k : 0)
  }
  const cStar = c[mean.indexOf(Math.max(...mean))]

  // sonda inicial: o maior gradiente na parede do pulmão (um lado em f < −600, o outro em tecido)
  let best = 0, edge = { x: N >> 2, y: N >> 1 }
  for (let y = 9; y < N - 9; y++) {
    for (let x = 9; x < N - 9; x++) {
      const i = y * N + x
      if (grad[i] <= best || !deep(i)) continue
      const lo = Math.min(f[i - 2], f[i + 2], f[i - 2 * N], f[i + 2 * N])
      const hi = Math.max(f[i - 2], f[i + 2], f[i - 2 * N], f[i + 2 * N])
      if (lo < -600 && hi > -100 && hi < 200) { best = grad[i]; edge = { x, y } }
    }
  }
  return { f, grad, fx, fy, body, levels: { c, mean, cStar }, edge }
}

export function loadSlice() {
  cache ??= fetch('/fatia.bin').then((r) => r.arrayBuffer()).then((b) => build(new Int16Array(b)))
  return cache
}

/** A fatia de exemplo; null enquanto carrega (131 kB). */
export function useSlice() {
  const [s, setS] = useState<Slice | null>(null)
  useEffect(() => { let on = true; loadSlice().then((v) => on && setS(v)); return () => { on = false } }, [])
  return s
}

/** Perfil de área sintético (cm²) ao longo de t ∈ [0, 1], para as figuras de ajuste e volume. */
export const areaOf = (t: number) => (t <= 0 || t >= 1 ? 0 : 300 * Math.pow(Math.sin(Math.PI * t), 1.2) * (0.72 + 0.5 * t))
export const noisy = (t: number, k: number) => areaOf(t) * (1 + 0.07 * Math.sin(k * 2.7) + 0.05 * Math.cos(k * 5.3))
