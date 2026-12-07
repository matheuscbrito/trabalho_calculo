// Etapa 5 — Enfisema: quanto do pulmão tem densidade de "ar quase puro".
//
// Pulmão saudável fica em torno de −850 HU: é uma mistura de ar (−1000 HU) com as paredes finas
// dos alvéolos e os capilares. No enfisema essas paredes são destruídas, sobra mais ar e a densidade
// cai para perto de −1000 HU. A medida padrão em TC é o %LAA-950 (low attenuation area):
//
//   %LAA = volume de {f ≤ −950} dentro do pulmão / volume do pulmão
//
// A região {f ≤ −950} é limitada pela superfície de nível f(x, y, z) = −950: a mesma ideia da
// curva de nível da etapa 2, agora em 3D.

import type { Volume } from './dicom'

export const LAA_T = -950 // limiar padrão (HU)
export const LAA_REF = 5 // % — acima disso, estudos como o COPDGene costumam ler como enfisema

/** Faixa do histograma do pulmão inteiro (para o gráfico), 1 HU por barra. */
export const HIST_LO = -1100
export const HIST_HI = -500
/** Faixa dos histogramas por fatia (só a região onde o limiar pode ser mexido). */
export const SLICE_LO = -1100
export const SLICE_HI = -880

export interface Emphysema {
  hist: number[] // contagem de voxels do pulmão por HU, de HIST_LO a HIST_HI (pontas acumulam o que passa)
  sliceHist: number[][] // por fatia: contagem por HU de SLICE_LO a SLICE_HI (acima de SLICE_HI não conta)
  sliceLung: number[] // por fatia: voxels do pulmão
  voxelMm3: number
}

/**
 * Vias aéreas grandes (traqueia e brônquios principais) por fatia. Elas são ar puro (~−1000 HU) e,
 * como estão ligadas ao pulmão, entram na máscara. Se contassem, o ápice pareceria cheio de enfisema.
 * Critério: componente conexo da máscara pequeno (< 12 cm²) e com densidade média de ar (≤ −900 HU).
 */
export function airwayMasks(vol: Volume, masks: Uint8Array[]): Uint8Array[] {
  const { rows, cols } = vol
  const maxPx = 1200 / (vol.dx * vol.dy) // 12 cm²
  const queue = new Int32Array(rows * cols)
  return vol.slices.map((s, k) => {
    const m = masks[k]
    const seen = new Uint8Array(m.length)
    const out = new Uint8Array(m.length)
    for (let seed = 0; seed < m.length; seed++) {
      if (!m[seed] || seen[seed]) continue
      let qh = 0, qt = 0, sum = 0
      queue[qt++] = seed; seen[seed] = 1
      while (qh < qt) {
        const i = queue[qh++]
        sum += s.hu[i]
        const x = i % cols
        if (x > 0 && m[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; queue[qt++] = i - 1 }
        if (x < cols - 1 && m[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; queue[qt++] = i + 1 }
        if (i >= cols && m[i - cols] && !seen[i - cols]) { seen[i - cols] = 1; queue[qt++] = i - cols }
        if (i + cols < m.length && m[i + cols] && !seen[i + cols]) { seen[i + cols] = 1; queue[qt++] = i + cols }
      }
      if (qt < maxPx && sum / qt <= -900) for (let q = 0; q < qt; q++) out[queue[q]] = 1
    }
    return out
  })
}

/** Densidades do pulmão sem as vias aéreas grandes. */
export function emphysemaStats(vol: Volume, masks: Uint8Array[], airways: Uint8Array[]): Emphysema {
  const hist = new Array(HIST_HI - HIST_LO + 1).fill(0)
  const sliceHist: number[][] = []
  const sliceLung: number[] = []
  vol.slices.forEach((s, k) => {
    const m = masks[k], air = airways[k]
    const sh = new Array(SLICE_HI - SLICE_LO + 1).fill(0)
    let n = 0
    for (let i = 0; i < m.length; i++) {
      if (!m[i] || air[i]) continue
      n++
      const v = s.hu[i]
      hist[Math.max(0, Math.min(hist.length - 1, v - HIST_LO))]++
      if (v <= SLICE_HI) sh[Math.max(0, v - SLICE_LO)]++
    }
    sliceHist.push(sh)
    sliceLung.push(n)
  })
  return { hist, sliceHist, sliceLung, voxelMm3: vol.dx * vol.dy * vol.dz }
}

/** Voxels com f ≤ t num histograma que começa em `lo`. */
export function countBelow(h: number[], lo: number, t: number) {
  let c = 0
  for (let i = 0; i <= Math.min(h.length - 1, t - lo); i++) c += h[i]
  return c
}

/** %LAA de um conjunto de fatias [a, b) para o limiar t. */
export function laaRange(e: Emphysema, t: number, a = 0, b = e.sliceLung.length) {
  let low = 0, lung = 0
  for (let k = a; k < b; k++) { low += countBelow(e.sliceHist[k], SLICE_LO, t); lung += e.sliceLung[k] }
  return { low, lung, pct: lung ? (100 * low) / lung : 0 }
}
