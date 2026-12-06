// Uma "fatia" sintética para as figuras da página inicial: corpo (tecido ≈ 40 HU)
// cercado de ar (−1000) e dois pulmões (≈ −850) com bordas suaves.
// Não são dados do exame: serve só para mostrar as ideias com uma função conhecida.

export const N = 150 // lado da imagem (pixels)
export const PX = 2 // tamanho do pixel (mm)

const sig = (t: number) => 1 / (1 + Math.exp(-t))
function hash(i: number) {
  const s = Math.sin(i * 12.9898) * 43758.5453
  return s - Math.floor(s)
}

/** Distância aproximada (em pixels) até a borda de uma elipse; negativa dentro. */
function ellipse(u: number, v: number, cx: number, cy: number, a: number, b: number, rot = 0) {
  const c = Math.cos(rot), s = Math.sin(rot)
  const du = (u - cx) * c + (v - cy) * s
  const dv = -(u - cx) * s + (v - cy) * c
  return (Math.hypot(du / a, dv / b) - 1) * Math.min(a, b) * (N / 2)
}

export interface Synthetic {
  f: Float32Array // HU
  grad: Float32Array // ‖∇f‖ em HU/mm
  fx: Float32Array
  fy: Float32Array
  body: Uint8Array // 1 dentro do corpo
  levels: { c: number[]; mean: number[]; cStar: number } // ‖∇f‖ médio sobre cada curva f = c
}

let cache: Synthetic | null = null

export function synthetic(): Synthetic {
  if (cache) return cache
  const f = new Float32Array(N * N)
  const body = new Uint8Array(N * N)
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = (x / (N - 1)) * 2 - 1
      const v = (y / (N - 1)) * 2 - 1
      const dB = ellipse(u, v, 0, 0.04, 0.9, 0.7)
      const dL = Math.min(
        ellipse(u, v, -0.36, 0.02, 0.24, 0.42, 0.12),
        ellipse(u, v, 0.37, 0.04, 0.26, 0.44, -0.1),
      )
      // vasos: pontinhos mais densos dentro do pulmão
      let vessel = 0
      for (const [cx, cy, r] of [[-0.42, -0.12, 0.022], [-0.3, 0.2, 0.018], [0.33, -0.16, 0.022], [0.45, 0.2, 0.018], [0.3, 0.12, 0.016]]) {
        vessel = Math.max(vessel, sig(-(Math.hypot(u - cx, v - cy) - r) * 160))
      }
      const i = y * N + x
      let val = -1000 + 1040 * sig(-dB / 0.8)
      val += -890 * sig(-dL / 0.8)
      val += 620 * vessel * sig(-dL / 0.8)
      val += (hash(i) - 0.5) * 14
      f[i] = val
      body[i] = dB < -2 ? 1 : 0
    }
  }
  const fx = new Float32Array(N * N), fy = new Float32Array(N * N), grad = new Float32Array(N * N)
  for (let y = 1; y < N - 1; y++) {
    for (let x = 1; x < N - 1; x++) {
      const i = y * N + x
      fx[i] = (f[i + 1] - f[i - 1]) / (2 * PX)
      fy[i] = (f[i + N] - f[i - N]) / (2 * PX)
      grad[i] = Math.hypot(fx[i], fy[i])
    }
  }
  // c* como no app: para cada c, a média de ‖∇f‖ nos pixels por onde a curva f = c passa (dentro do corpo)
  const c: number[] = [], mean: number[] = []
  for (let lv = -950; lv <= -100; lv += 10) {
    let s = 0, k = 0
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const i = y * N + x
        if (!body[i]) continue
        const a = f[i] < lv
        if (a !== f[i + 1] < lv || a !== f[i + N] < lv) { s += grad[i]; k++ }
      }
    }
    c.push(lv)
    mean.push(k ? s / k : 0)
  }
  const cStar = c[mean.indexOf(Math.max(...mean))]
  cache = { f, grad, fx, fy, body, levels: { c, mean, cStar } }
  return cache
}

/** Perfil de área sintético (cm²) ao longo de t ∈ [0, 1], para as figuras de ajuste e volume. */
export const areaOf = (t: number) => (t <= 0 || t >= 1 ? 0 : 300 * Math.pow(Math.sin(Math.PI * t), 1.2) * (0.72 + 0.5 * t))
export const noisy = (t: number, k: number) => areaOf(t) * (1 + 0.07 * Math.sin(k * 2.7) + 0.05 * Math.cos(k * 5.3))
