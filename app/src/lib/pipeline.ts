// Etapas 2–5 do pipeline. Tudo aqui são funções puras: entram números, saem números.
// Frente "Segmentação": gradient, thresholdCurve, segment.
// Frente "Modelagem e validação": fitConstrained, riemannVolume.
import type { Volume } from './dicom'

// ───────────────────────── Etapa 2 — Gradiente ─────────────────────────
/**
 * |∇f| por diferenças centrais:
 *   ∂f/∂x ≈ (f(x+1, y) − f(x−1, y)) / 2Δx,   ∂f/∂y ≈ (f(x, y+1) − f(x, y−1)) / 2Δy
 * Resultado em HU/mm.
 */
export function gradientMagnitude(hu: Int16Array, rows: number, cols: number, dx: number, dy: number) {
  const g = new Float32Array(rows * cols)
  for (let y = 1; y < rows - 1; y++) {
    for (let x = 1; x < cols - 1; x++) {
      const i = y * cols + x
      const fx = (hu[i + 1] - hu[i - 1]) / (2 * dx)
      const fy = (hu[i + cols] - hu[i - cols]) / (2 * dy)
      g[i] = Math.hypot(fx, fy)
    }
  }
  return g
}

// ───────────────────── Etapa 3 — Limiar pelo gradiente ─────────────────────
export interface ThresholdCurve {
  c: number[] // níveis candidatos (HU)
  meanGrad: number[] // (1/|γc|) ∮γc ‖∇f‖ ds
  cStar: number // argmax
}

/**
 * Para cada nível c, a curva de nível γc = {f = c} passa entre dois pixels vizinhos
 * sempre que c está entre os valores deles. Somamos ‖∇f‖ nesses cruzamentos (≈ ∫ ‖∇f‖ ds)
 * e dividimos pelo número de cruzamentos (≈ comprimento |γc|).
 * Truque: cada par de vizinhos soma no intervalo inteiro de c de uma vez (array de diferenças),
 * então o custo é proporcional ao número de pixels, não de pixels × níveis.
 */
export function thresholdCurve(
  vol: Volume,
  grads: Float32Array[],
  { cMin = -950, cMax = -150, step = 10, sliceStride = 2 } = {},
): ThresholdCurve {
  const nBins = Math.floor((cMax - cMin) / step) + 1
  const sum = new Float64Array(nBins + 1)
  const cnt = new Float64Array(nBins + 1)
  const binOf = (v: number) => Math.ceil((v - cMin) / step) // primeiro nível ≥ v

  const addPair = (a: number, b: number, g: number) => {
    const lo = a < b ? a : b
    const hi = a < b ? b : a
    if (hi - lo < step) return
    const k0 = Math.max(0, binOf(lo))
    const k1 = Math.min(nBins, binOf(hi)) // níveis c em [lo, hi)
    if (k1 <= k0) return
    sum[k0] += g; sum[k1] -= g
    cnt[k0] += 1; cnt[k1] -= 1
  }

  const { rows, cols } = vol
  for (let s = 0; s < vol.slices.length; s += sliceStride) {
    const hu = vol.slices[s].hu
    const g = grads[s]
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1; x < cols - 1; x++) {
        const i = y * cols + x
        addPair(hu[i], hu[i + 1], (g[i] + g[i + 1]) / 2)
        addPair(hu[i], hu[i + cols], (g[i] + g[i + cols]) / 2)
      }
    }
  }

  const c: number[] = []
  const meanGrad: number[] = []
  let accS = 0, accC = 0, best = 0, cStar = cMin
  for (let k = 0; k < nBins; k++) {
    accS += sum[k]; accC += cnt[k]
    const m = accC > 0 ? accS / accC : 0
    c.push(cMin + k * step)
    meanGrad.push(m)
    if (m > best) { best = m; cStar = cMin + k * step }
  }
  return { c, meanGrad, cStar }
}

// ───────────────────── Etapa 3b — Máscara do pulmão ─────────────────────
/**
 * Pulmão = região {f < c*} que (1) não toca a borda da imagem (o ar de fora do corpo)
 * e (2) pertence a um dos 2 maiores componentes conexos em 3D (descarta gás do intestino etc.).
 * Devolve uma máscara (0/1) por fatia.
 */
export function segment(vol: Volume, cStar: number): Uint8Array[] {
  const { rows, cols } = vol
  const nz = vol.slices.length
  const plane = rows * cols
  const N = plane * nz
  // 0 = fundo, 1 = candidato (f < c*), 2 = ar externo, 3 = visitado, 4 = pulmão
  const m = new Uint8Array(N)
  for (let s = 0; s < nz; s++) {
    const hu = vol.slices[s].hu
    for (let i = 0; i < plane; i++) m[s * plane + i] = hu[i] < cStar ? 1 : 0
  }

  // Fila circular para BFS (sem alocar uma fila do tamanho do volume).
  const Q = new Int32Array(1 << 22)
  const QM = Q.length - 1
  let qh = 0, qt = 0
  const push = (i: number, from: number, to: number) => {
    if (m[i] === from) { m[i] = to; Q[qt++ & QM] = i }
  }

  // (1) Por fatia: acha o corpo (maior componente de tecido, f ≥ c*) e marca como ar externo
  //     tudo que dá pra alcançar da borda sem atravessar o corpo. Isso tira o ar de fora e também
  //     o ar preso dentro da mesa do tomógrafo (que é fechada, mas não é o corpo).
  const t = new Uint8Array(plane) // 0 = ar, 1 = tecido, 2 = tecido visitado, 3 = corpo, 4 = externo
  const flood2d = (seed: number, from: number, to: number, pass: (v: number) => boolean) => {
    qh = qt = 0
    if (!pass(t[seed]) || t[seed] === to) return 0
    t[seed] = to; Q[qt++ & QM] = seed
    let size = 0
    while (qh < qt) {
      const i = Q[qh++ & QM]
      size++
      const x = i % cols, y = (i / cols) | 0
      const nb = [x > 0 ? i - 1 : -1, x < cols - 1 ? i + 1 : -1, y > 0 ? i - cols : -1, y < rows - 1 ? i + cols : -1]
      for (const j of nb) if (j >= 0 && t[j] !== to && pass(t[j])) { t[j] = to; Q[qt++ & QM] = j }
    }
    return size
  }
  for (let s = 0; s < nz; s++) {
    const o = s * plane
    for (let i = 0; i < plane; i++) t[i] = m[o + i] === 1 ? 0 : 1
    let bestSeed = -1, bestSize = 0
    for (let i = 0; i < plane; i++) {
      if (t[i] !== 1) continue
      const size = flood2d(i, 1, 2, (v) => v === 1)
      if (size > bestSize) { bestSize = size; bestSeed = i }
    }
    if (bestSeed >= 0) flood2d(bestSeed, 2, 3, (v) => v === 2)
    const notBody = (v: number) => v !== 3
    for (let x = 0; x < cols; x++) { flood2d(x, 0, 4, notBody); flood2d((rows - 1) * cols + x, 0, 4, notBody) }
    for (let y = 0; y < rows; y++) { flood2d(y * cols, 0, 4, notBody); flood2d(y * cols + cols - 1, 0, 4, notBody) }
    for (let i = 0; i < plane; i++) if (m[o + i] === 1 && t[i] === 4) m[o + i] = 2
  }

  // (2) componentes conexos 3D (vizinhança 6): mede o tamanho de cada um.
  const bfs = (seed: number, from: number, to: number) => {
    qh = qt = 0
    push(seed, from, to)
    let size = 0
    while (qh < qt) {
      const i = Q[qh++ & QM]
      size++
      const s = (i / plane) | 0, p = i - s * plane, x = p % cols, y = (p / cols) | 0
      if (x > 0) push(i - 1, from, to)
      if (x < cols - 1) push(i + 1, from, to)
      if (y > 0) push(i - cols, from, to)
      if (y < rows - 1) push(i + cols, from, to)
      if (s > 0) push(i - plane, from, to)
      if (s < nz - 1) push(i + plane, from, to)
    }
    return size
  }
  const comps: { seed: number; size: number }[] = []
  for (let i = 0; i < N; i++) if (m[i] === 1) comps.push({ seed: i, size: bfs(i, 1, 3) })
  comps.sort((a, b) => b.size - a.size)
  const keep = comps.slice(0, 2).filter((c) => c.size >= 0.15 * (comps[0]?.size ?? 0))
  for (const c of keep) bfs(c.seed, 3, 4)

  const masks: Uint8Array[] = []
  for (let s = 0; s < nz; s++) {
    const mk = new Uint8Array(plane)
    const o = s * plane
    for (let i = 0; i < plane; i++) mk[i] = m[o + i] === 4 ? 1 : 0
    masks.push(mk)
  }
  return masks
}

// ─────────────── Etapa 4 — Ajuste polinomial com Lagrange ───────────────
export interface Fit {
  degree: number
  coef: number[] // A(t) = Σ a_k t^k, com t = (z − z0)/(zf − z0) ∈ [0, 1]
  lambdas: number[]
  z0: number
  zf: number
  volumeMm3: number
}

export const evalPoly = (coef: number[], t: number) => coef.reduceRight((acc, a) => acc * t + a, 0)

/**
 * Minimiza E(a) = Σ (A(t_i) − A_i)² sujeito a g1: A(0) = 0 e g2: A(1) = 0.
 * Condição de Lagrange: ∇E(a) = λ1 ∇g1(a) + λ2 ∇g2(a). Como E é quadrática e g é linear,
 * isso vira um sistema linear (KKT):
 *   [ 2XᵀX  Cᵀ ] [a]   [2XᵀA]
 *   [  C    0  ] [λ] = [ 0  ]
 * z é normalizado para [0, 1] para o sistema não ficar mal condicionado.
 */
export function fitConstrained(zs: number[], areas: number[], degree: number, z0: number, zf: number): Fit {
  const n = degree + 1
  const L = zf - z0
  const M = Array.from({ length: n + 2 }, () => new Float64Array(n + 2))
  const rhs = new Float64Array(n + 2)
  for (let i = 0; i < zs.length; i++) {
    const t = (zs[i] - z0) / L
    if (t < 0 || t > 1) continue
    const pw = Array.from({ length: n }, (_, k) => t ** k)
    for (let r = 0; r < n; r++) {
      rhs[r] += 2 * pw[r] * areas[i]
      for (let c = 0; c < n; c++) M[r][c] += 2 * pw[r] * pw[c]
    }
  }
  // g1(a) = A(0) = a0      → ∇g1 = (1, 0, 0, …)
  // g2(a) = A(1) = Σ a_k   → ∇g2 = (1, 1, 1, …)
  for (let k = 0; k < n; k++) {
    const g1 = k === 0 ? 1 : 0
    M[n][k] = M[k][n] = g1
    M[n + 1][k] = M[k][n + 1] = 1
  }
  const sol = solve(M, rhs)
  const coef = Array.from(sol.slice(0, n))
  // Etapa 5: V = ∫ A(z) dz = L · ∫₀¹ Σ a_k t^k dt = L · Σ a_k / (k + 1)
  const volumeMm3 = L * coef.reduce((s, a, k) => s + a / (k + 1), 0)
  return { degree, coef, lambdas: [sol[n], sol[n + 1]], z0, zf, volumeMm3 }
}

/** Eliminação de Gauss com pivoteamento parcial. */
function solve(A: Float64Array[], b: Float64Array) {
  const n = b.length
  const M = A.map((row, i) => [...row, b[i]])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r
    ;[M[c], M[p]] = [M[p], M[c]]
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c]
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]
    }
  }
  const x = new Float64Array(n)
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n]
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]
    x[r] = s / M[r][r]
  }
  return x
}

// ───────────────────────── Etapa 5 — Volume ─────────────────────────
/** Soma de Riemann: V ≈ Σ A(z_i) · Δz. */
export const riemannVolume = (areas: number[], dz: number) => areas.reduce((s, a) => s + a * dz, 0)
