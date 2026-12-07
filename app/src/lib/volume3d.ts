// Etapa 6 — O pulmão em 3D: as fatias viram uma função f(x, y, z) amostrada numa grade de voxels.
//
// O worker recorta a caixa do pulmão e monta uma textura 3D com quatro campos. Cada campo é a
// distância com sinal até a superfície (mm; positivo dentro): d(p) = ±min ‖p − q‖ sobre os pontos q
// da borda. A superfície é o nível d = 0, e a placa de vídeo interpola d linearmente entre as fatias,
// o que dá uma parede nítida e lisa mesmo com 3 mm entre uma fatia e outra. De quebra, |d| diz até
// onde o raio pode andar sem atravessar nada.
//   R = pulmão (máscara com os vasos preenchidos)      → a "película" translúcida
//   G = vias aéreas grandes                            → traqueia e brônquios
//   B = bolsões de enfisema (componentes de f ≤ −950)  → as bolhas laranja
//   A = vasos (f > −500 dentro do pulmão, só pedaços grandes)
// e uma segunda textura com a densidade f, para mostrar a fatia da tomografia no corte.
//
// Cada bolsão é um componente conexo em 3D do conjunto {f ≤ −950} dentro do pulmão. O volume
// dele é a soma das áreas das fatias vezes a espessura, N·Δx·Δy·Δz, e o centro é o centróide
// (a média das posições dos voxels).

import type { Volume } from './dicom'
import { LAA_T } from './emphysema'

export type V3 = [number, number, number]

export interface Cluster {
  id: number // 1 = o maior
  voxels: number
  volumeCm3: number
  c: V3 // centróide (mm, coordenadas da caixa)
  r: number // raio da esfera de mesmo volume (mm)
  meanHu: number
  minHu: number
  side: 'direito' | 'esquerdo'
  level: 'superior' | 'médio' | 'inferior'
  slices: [number, number] // primeira e última fatia do exame (base 1)
  inner: V3 // ponto mais fundo do bolsão (mm): onde a câmera para quando entra nele
  depth: number // distância desse ponto até a parede (mm)
  box: [V3, V3] // caixa que contém o bolsão (mm)
}

export interface Volume3D {
  examId: string
  nx: number
  ny: number
  nz: number
  vox: V3 // mm por voxel (Δx, Δy, Δz)
  k0: number // primeira fatia do exame dentro da caixa (base 0)
  tex: Uint8Array // RGBA por voxel (pulmão, vias aéreas, bolsões, vasos), x mais rápido, depois y, depois z
  density: Uint8Array // f em janela de pulmão, para desenhar a fatia no corte
  ids: Uint8Array // número do bolsão (1..255) por voxel; 0 = nenhum
  clusters: Cluster[] // só os que entram no desenho (≥ MIN_CM3), do maior para o menor
  totalClusters: number // todos os componentes, inclusive os de 1 voxel
  airwayPieces: number // componentes encostados nas vias aéreas (contados como via aérea)
  lungCm3: number
  lowCm3: number // volume com f ≤ −950 dentro do pulmão (mesma conta da etapa 5)
  lungCenter: V3
}

/** Bolsões menores que isso são ruído da imagem e não entram no desenho. */
export const MIN_CM3 = 0.1

const VESSEL_HU = -500
const VESSEL_MIN_MM3 = 250

const LUNG_WINDOW = [-1000, 400] as const

/** Alcance da distância guardada na textura (mm): d ∈ [−SDR, SDR] vira um byte, 128 = superfície. */
export const SDR = 12
/** Byte da textura → distância com sinal (mm). */
export const sdOf = (b: number) => ((b - 128) / 127) * SDR

export function buildVolume3D(examId: string, vol: Volume, masks: Uint8Array[], airways: Uint8Array[]): Volume3D {
  const { rows, cols, dx, dy, dz } = vol
  const NZ = vol.slices.length

  // 1. Caixa do pulmão, com uma margem para a película não encostar na borda
  let x0 = cols, x1 = -1, y0 = rows, y1 = -1, k0 = NZ, k1 = -1
  for (let k = 0; k < NZ; k++) {
    const m = masks[k]
    for (let i = 0; i < m.length; i++) {
      if (!m[i]) continue
      const x = i % cols, y = (i / cols) | 0
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      if (k < k0) k0 = k
      if (k > k1) k1 = k
    }
  }
  if (x1 < 0) throw new Error('Máscara do pulmão vazia')
  const lungMidX = (x0 + x1) / 2
  const lungK0 = k0, lungK1 = k1
  const M = 10
  x0 = Math.max(0, x0 - M); x1 = Math.min(cols - 1, x1 + M)
  y0 = Math.max(0, y0 - M); y1 = Math.min(rows - 1, y1 + M)
  k0 = Math.max(0, k0 - 2); k1 = Math.min(NZ - 1, k1 + 2)
  const nx = x1 - x0 + 1, ny = y1 - y0 + 1, nz = k1 - k0 + 1
  const plane = nx * ny
  const N = plane * nz

  // 2. Campos no recorte
  const lung = new Float32Array(N)
  const air = new Float32Array(N)
  const dens = new Float32Array(N)
  const low = new Uint8Array(N)
  const huAt = new Int16Array(N)
  let lungVox = 0, lowVox = 0
  const inLung = new Uint8Array(plane)
  const outside = new Uint8Array(plane)
  const queue = new Int32Array(Math.max(plane, 1))
  for (let k = 0; k < nz; k++) {
    const m = masks[k0 + k], a = airways[k0 + k], hu = vol.slices[k0 + k].hu
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = (y0 + y) * cols + x0 + x
        const j = k * plane + y * nx + x
        const p = y * nx + x
        const v = hu[i]
        huAt[j] = v
        air[j] = a[i]
        dens[j] = Math.max(0, Math.min(1, (v - LUNG_WINDOW[0]) / (LUNG_WINDOW[1] - LUNG_WINDOW[0])))
        inLung[p] = m[i] && !a[i] ? 1 : 0
        if (inLung[p]) {
          lungVox++
          if (v <= LAA_T) { low[j] = 1; lowVox++ }
        }
      }
    }
    // Pulmão "cheio": tudo que não dá para alcançar da borda sem passar pelo pulmão (os vasos são buracos)
    outside.fill(0)
    let qh = 0, qt = 0
    const seed = (p: number) => { if (!inLung[p] && !outside[p]) { outside[p] = 1; queue[qt++] = p } }
    for (let x = 0; x < nx; x++) { seed(x); seed((ny - 1) * nx + x) }
    for (let y = 0; y < ny; y++) { seed(y * nx); seed(y * nx + nx - 1) }
    while (qh < qt) {
      const p = queue[qh++]
      const x = p % nx
      if (x > 0) seed(p - 1)
      if (x < nx - 1) seed(p + 1)
      if (p >= nx) seed(p - nx)
      if (p + nx < plane) seed(p + nx)
    }
    for (let p = 0; p < plane; p++) lung[k * plane + p] = outside[p] ? 0 : 1
  }

  // 3. Bolsões: componentes conexos de {f ≤ −950} em 3D (vizinhança de 6)
  const label = new Int32Array(N)
  const sizes: number[] = [0]
  const q3 = new Int32Array(N)
  for (let s = 0; s < N; s++) {
    if (!low[s] || label[s]) continue
    const id = sizes.length
    let qh = 0, qt = 0
    q3[qt++] = s; label[s] = id
    while (qh < qt) {
      const j = q3[qh++]
      const k = (j / plane) | 0, p = j - k * plane, x = p % nx, y = (p / nx) | 0
      const visit = (n: number) => { if (low[n] && !label[n]) { label[n] = id; q3[qt++] = n } }
      if (x > 0) visit(j - 1)
      if (x < nx - 1) visit(j + 1)
      if (y > 0) visit(j - nx)
      if (y < ny - 1) visit(j + nx)
      if (k > 0) visit(j - plane)
      if (k < nz - 1) visit(j + plane)
    }
    sizes.push(qt)
  }
  // Traqueia que o filtro por fatia não pegou: um tubo de ar. Em cada fatia é um círculo pequeno
  // (até ~4,5 cm²) perto da linha média, e de uma fatia para a outra quase não sai do lugar.
  // Um bolsão de enfisema é largo, ou fica longe do meio, ou muda de forma de fatia em fatia.
  // Vira via aérea, e o que encostar nela também (passo seguinte).
  {
    const nc = sizes.length
    const area = new Int32Array(nc * nz)
    const sumX = new Float64Array(nc * nz)
    for (let j = 0; j < N; j++) {
      const id = label[j]
      if (!id || sizes[id] < 60) continue
      const k = (j / plane) | 0
      area[id * nz + k]++
      sumX[id * nz + k] += (j - k * plane) % nx
    }
    const midPx = lungMidX - x0
    const maxPx = 450 / (dx * dy)
    for (let id = 1; id < nc; id++) {
      if (sizes[id] < 60) continue
      let slices = 0, big = false, far = 0, drift = 0, prevX = NaN
      for (let k = 0; k < nz; k++) {
        const a = area[id * nz + k]
        if (!a) continue
        const x = sumX[id * nz + k] / a
        slices++
        if (a > maxPx) big = true
        far += Math.abs(x - midPx) * dx
        if (!Number.isNaN(prevX)) drift += Math.abs(x - prevX) * dx
        prevX = x
      }
      const tube = (slices >= 6 && !big && far / slices <= 25 && drift / (slices - 1) <= 4) ||
        (slices >= 3 && !big && far / slices <= 15 && drift / (slices - 1) <= 3)
      if (tube) for (let j = 0; j < N; j++) if (label[j] === id) air[j] = 1
    }
  }

  // Pedaços de ar encostados na traqueia ou nos brônquios são via aérea que o filtro por fatia
  // deixou passar (por exemplo, os brônquios principais deitados): em 3D eles ficam ligados ao tubo.
  const touchesAir = new Uint8Array(sizes.length)
  for (let j = 0; j < N; j++) {
    const id = label[j]
    if (!id || touchesAir[id]) continue
    const k = (j / plane) | 0, p = j - k * plane, x = p % nx, y = (p / nx) | 0
    if ((x > 0 && air[j - 1]) || (x < nx - 1 && air[j + 1]) || (y > 0 && air[j - nx]) || (y < ny - 1 && air[j + nx]) ||
      (k > 0 && air[j - plane]) || (k < nz - 1 && air[j + plane])) touchesAir[id] = 1
  }
  let airwayPieces = 0
  for (let id = 1; id < sizes.length; id++) airwayPieces += touchesAir[id]
  for (let j = 0; j < N; j++) if (label[j] && touchesAir[label[j]]) air[j] = 1

  const voxMm3 = dx * dy * dz
  const minVox = Math.ceil((MIN_CM3 * 1000) / voxMm3)
  const kept = sizes.map((n, id) => ({ n, id })).filter((c) => c.id > 0 && c.n >= minVox && !touchesAir[c.id]).sort((a, b) => b.n - a.n)
  const rank = new Int32Array(sizes.length) // componente → posição (1 = maior)
  kept.forEach((c, r) => { rank[c.id] = r + 1 })

  const acc = kept.map(() => ({ sx: 0, sy: 0, sz: 0, hu: 0, min: 0, k0: Infinity, k1: -Infinity, x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity }))
  const emph = new Float32Array(N)
  const ids = new Uint8Array(N)
  for (let j = 0; j < N; j++) {
    const r = label[j] ? rank[label[j]] : 0
    if (!r) continue
    emph[j] = 1
    if (r <= 255) ids[j] = r
    const a = acc[r - 1]
    const k = (j / plane) | 0, p = j - k * plane
    a.sx += (p % nx) + 0.5; a.sy += ((p / nx) | 0) + 0.5; a.sz += k + 0.5
    a.hu += huAt[j]
    if (huAt[j] < a.min) a.min = huAt[j]
    if (k < a.k0) a.k0 = k
    if (k > a.k1) a.k1 = k
    const x = p % nx, y = (p / nx) | 0
    if (x < a.x0) a.x0 = x
    if (x > a.x1) a.x1 = x
    if (y < a.y0) a.y0 = y
    if (y > a.y1) a.y1 = y
  }
  const third = (lungK1 - lungK0) / 3
  const clusters: Cluster[] = kept.map((c, r) => {
    const a = acc[r]
    const cx = a.sx / c.n, cy = a.sy / c.n, cz = a.sz / c.n
    const volumeMm3 = c.n * voxMm3
    const kExam = k0 + cz
    return {
      id: r + 1,
      voxels: c.n,
      volumeCm3: volumeMm3 / 1000,
      c: [cx * dx, cy * dy, cz * dz],
      r: Math.cbrt((3 * volumeMm3) / (4 * Math.PI)),
      meanHu: a.hu / c.n,
      minHu: a.min,
      side: x0 + cx < lungMidX ? 'direito' : 'esquerdo', // coluna cresce para a esquerda do paciente
      level: kExam > lungK1 - third ? 'superior' : kExam < lungK0 + third ? 'inferior' : 'médio',
      slices: [k0 + a.k0 + 1, k0 + a.k1 + 1],
      inner: [cx * dx, cy * dy, cz * dz],
      depth: 0,
      // um voxel e meio de folga: a parede suavizada passa um pouco da máscara
      box: [[(a.x0 - 1.5) * dx, (a.y0 - 1.5) * dy, (a.k0 - 1.5) * dz], [(a.x1 + 2.5) * dx, (a.y1 + 2.5) * dy, (a.k1 + 2.5) * dz]],
    }
  })

  // Ponto mais fundo de cada bolsão: a distância até a parede (transformada de distância) é máxima.
  // O centróide pode cair fora de um bolsão torto; esse ponto está sempre dentro dele.
  {
    const inside = new Uint8Array(N)
    for (let j = 0; j < N; j++) inside[j] = emph[j] > 0.5 ? 1 : 0
    const dist = edt2(inside, 0, nx, ny, nz, dx, dy, dz)
    for (let j = 0; j < N; j++) dist[j] = Math.sqrt(dist[j])
    const best = kept.map(() => ({ d: -1, c2: Infinity, j: -1 }))
    for (let j = 0; j < N; j++) {
      const r = label[j] ? rank[label[j]] : 0
      if (!r) continue
      const k = (j / plane) | 0, p = j - k * plane
      const c = clusters[r - 1].c
      const ex = ((p % nx) + 0.5) * dx - c[0], ey = (((p / nx) | 0) + 0.5) * dy - c[1], ez = (k + 0.5) * dz - c[2]
      const c2 = ex * ex + ey * ey + ez * ez
      const b = best[r - 1]
      if (dist[j] > b.d + 1e-3 || (Math.abs(dist[j] - b.d) <= 1e-3 && c2 < b.c2)) { b.d = dist[j]; b.c2 = c2; b.j = j }
    }
    best.forEach((b, r) => {
      const k = (b.j / plane) | 0, p = b.j - k * plane
      clusters[r].inner = [((p % nx) + 0.5) * dx, (((p / nx) | 0) + 0.5) * dy, (k + 0.5) * dz]
      clusters[r].depth = b.d
    })
  }

  // 4. Vasos: dentro do pulmão (longe da borda), f > −500 HU; só os pedaços grandes, que formam a árvore.
  //    Pontos soltos com f alto são ruído da imagem e virariam um chuvisco.
  const lungS = lung.slice()
  blur3(lungS, nx, ny, nz, 1.3, 0.6)
  const densS = dens.slice()
  blur3(densS, nx, ny, nz, 0.8, 0.4)
  const vesT = (VESSEL_HU - LUNG_WINDOW[0]) / (LUNG_WINDOW[1] - LUNG_WINDOW[0])
  const vesC = new Uint8Array(N)
  for (let j = 0; j < N; j++) vesC[j] = lungS[j] > 0.85 && densS[j] > vesT ? 1 : 0
  label.fill(0)
  const vessel = new Float32Array(N)
  const minVes = Math.ceil(VESSEL_MIN_MM3 / voxMm3)
  for (let s0 = 0; s0 < N; s0++) {
    if (!vesC[s0] || label[s0]) continue
    let qh = 0, qt = 0
    q3[qt++] = s0; label[s0] = 1
    while (qh < qt) {
      const j = q3[qh++]
      const k = (j / plane) | 0, p = j - k * plane, x = p % nx, y = (p / nx) | 0
      const visit = (n: number) => { if (vesC[n] && !label[n]) { label[n] = 1; q3[qt++] = n } }
      if (x > 0) visit(j - 1)
      if (x < nx - 1) visit(j + 1)
      if (y > 0) visit(j - nx)
      if (y < ny - 1) visit(j + nx)
      if (k > 0) visit(j - plane)
      if (k < nz - 1) visit(j + plane)
    }
    if (qt >= minVes) for (let q = 0; q < qt; q++) vessel[q3[q]] = 1
  }

  // 5. Distância com sinal de cada campo, empacotada em bytes
  const tex = new Uint8Array(N * 4)
  const bin = new Uint8Array(N)
  const fields = [lung, air, emph, vessel]
  for (let c = 0; c < 4; c++) {
    const f = fields[c]
    for (let j = 0; j < N; j++) bin[j] = f[j] > 0.5 ? 1 : 0
    const sd = signedDistance(bin, nx, ny, nz, dx, dy, dz)
    for (let j = 0; j < N; j++) tex[j * 4 + c] = Math.max(0, Math.min(255, Math.round(128 + (sd[j] / SDR) * 127)))
  }
  const density = new Uint8Array(N)
  for (let j = 0; j < N; j++) density[j] = dens[j] * 255 + 0.5

  // centro do pulmão (para a câmera orbitar)
  let sx = 0, sy = 0, sz = 0, n = 0
  for (let k = 0; k < nz; k += 2) for (let p = 0; p < plane; p += 3) {
    if (lung[k * plane + p] < 0.5) continue
    sx += (p % nx) + 0.5; sy += ((p / nx) | 0) + 0.5; sz += k + 0.5; n++
  }

  return {
    examId,
    nx, ny, nz,
    vox: [dx, dy, dz],
    k0,
    tex,
    density,
    ids,
    clusters,
    totalClusters: sizes.length - 1,
    airwayPieces,
    lungCm3: (lungVox * voxMm3) / 1000,
    lowCm3: (lowVox * voxMm3) / 1000,
    lungCenter: n ? [(sx / n) * dx, (sy / n) * dy, (sz / n) * dz] : [(nx * dx) / 2, (ny * dy) / 2, (nz * dz) / 2],
  }
}

/**
 * Distância euclidiana exata ao quadrado (mm²) de cada voxel até o voxel mais perto com mask = val.
 * Algoritmo de Felzenszwalb: em cada eixo, d(q) = min_p [ f(p) + w²(q − p)² ] é o envelope inferior
 * de parábolas, calculado em tempo linear. Feito em x, depois y, depois z, dá a distância em 3D.
 */
function edt2(mask: Uint8Array, val: number, nx: number, ny: number, nz: number, dx: number, dy: number, dz: number) {
  const N = nx * ny * nz, plane = nx * ny
  const INF = 1e20
  const d = new Float32Array(N)
  for (let j = 0; j < N; j++) d[j] = mask[j] === val ? 0 : INF
  const n = Math.max(nx, ny, nz)
  const f = new Float64Array(n), out = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1)
  const line = (len: number, w: number) => {
    let q0 = 0
    while (q0 < len && f[q0] >= INF) q0++
    if (q0 === len) return false
    const w2 = w * w
    let k = 0
    v[0] = q0; z[0] = -Infinity; z[1] = Infinity
    for (let q = q0 + 1; q < len; q++) {
      if (f[q] >= INF) continue
      let p = v[k]
      let s = (f[q] + w2 * q * q - (f[p] + w2 * p * p)) / (2 * w2 * (q - p))
      while (s <= z[k]) { k--; p = v[k]; s = (f[q] + w2 * q * q - (f[p] + w2 * p * p)) / (2 * w2 * (q - p)) }
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity
    }
    k = 0
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++
      const p = v[k]
      out[q] = w2 * (q - p) * (q - p) + f[p]
    }
    return true
  }
  // x
  for (let r = 0; r < ny * nz; r++) {
    const o = r * nx
    for (let i = 0; i < nx; i++) f[i] = d[o + i]
    if (line(nx, dx)) for (let i = 0; i < nx; i++) d[o + i] = out[i]
  }
  // y
  for (let k = 0; k < nz; k++) for (let x = 0; x < nx; x++) {
    const o = k * plane + x
    for (let i = 0; i < ny; i++) f[i] = d[o + i * nx]
    if (line(ny, dy)) for (let i = 0; i < ny; i++) d[o + i * nx] = out[i]
  }
  // z
  for (let p = 0; p < plane; p++) {
    for (let i = 0; i < nz; i++) f[i] = d[p + i * plane]
    if (line(nz, dz)) for (let i = 0; i < nz; i++) d[p + i * plane] = out[i]
  }
  return d
}

/**
 * Distância com sinal (mm): + dentro da máscara, − fora. Dentro vale a distância até o voxel de fora
 * mais perto e fora até o de dentro, então o zero cai no meio entre os dois. Uma gaussiana leve tira
 * os degraus dos voxels sem mudar onde a superfície passa.
 */
function signedDistance(mask: Uint8Array, nx: number, ny: number, nz: number, dx: number, dy: number, dz: number) {
  const N = nx * ny * nz
  const din = edt2(mask, 0, nx, ny, nz, dx, dy, dz)
  const dout = edt2(mask, 1, nx, ny, nz, dx, dy, dz)
  const lim = SDR * 1.5
  for (let j = 0; j < N; j++) din[j] = mask[j] ? Math.min(lim, Math.sqrt(din[j])) : -Math.min(lim, Math.sqrt(dout[j]))
  blur3(din, nx, ny, nz, 0.7, 0.35)
  return din
}

/** Gaussiana separável: σ em voxels no plano (x, y) e no eixo z. */
function blur3(f: Float32Array, nx: number, ny: number, nz: number, sxy: number, sz: number) {
  const tmp = new Float32Array(Math.max(nx, ny, nz))
  const line = new Float32Array(Math.max(nx, ny, nz))
  const pass = (sigma: number, n: number, count: number, at: (c: number, i: number) => number) => {
    if (sigma < 0.2) return
    const R = Math.ceil(sigma * 2.5)
    const w = new Float32Array(2 * R + 1)
    let ws = 0
    for (let i = -R; i <= R; i++) { w[i + R] = Math.exp(-(i * i) / (2 * sigma * sigma)); ws += w[i + R] }
    for (let i = 0; i < w.length; i++) w[i] /= ws
    for (let c = 0; c < count; c++) {
      for (let i = 0; i < n; i++) line[i] = f[at(c, i)]
      for (let i = 0; i < n; i++) {
        let s = 0
        for (let d = -R; d <= R; d++) {
          const q = i + d < 0 ? 0 : i + d >= n ? n - 1 : i + d
          s += w[d + R] * line[q]
        }
        tmp[i] = s
      }
      for (let i = 0; i < n; i++) f[at(c, i)] = tmp[i]
    }
  }
  const plane = nx * ny
  pass(sxy, nx, ny * nz, (c, i) => c * nx + i) // linhas em x
  pass(sxy, ny, nx * nz, (c, i) => ((c / nx) | 0) * plane + i * nx + (c % nx)) // colunas em y
  pass(sz, nz, plane, (c, i) => i * plane + c) // em z
}
