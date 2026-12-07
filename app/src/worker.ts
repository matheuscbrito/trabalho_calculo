/// <reference lib="webworker" />
// Roda o pipeline inteiro fora da thread da interface, para a tela não travar.
import { loadContours, loadVolume, type ExamFiles, type Volume } from './lib/dicom'
import { fitConstrained, gradientMagnitude, riemannVolume, segment, thresholdCurve } from './lib/pipeline'
import { DATA_URL } from './lib/data'
import { airwayMasks, emphysemaStats } from './lib/emphysema'
import { buildVolume3D } from './lib/volume3d'
import { THUMB, type ExamSummary, type FromWorker, type Stage, type ToWorker } from './lib/types'

const post = (msg: FromWorker, transfer: Transferable[] = []) => self.postMessage(msg, transfer)
const progress = (stage: Stage, fraction: number) => post({ type: 'progress', stage, fraction })
const tick = () => new Promise((r) => setTimeout(r, 0)) // deixa as mensagens de progresso saírem

let vol: Volume | null = null
let grads: Float32Array[] = []
let masks: Uint8Array[] = []
let airways: Uint8Array[] = []
let summary: ExamSummary | null = null

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  try {
    const msg = e.data
    if (msg.type === 'load') await load(msg.exam)
    else if (msg.type === 'slice') sendSlice(msg.index)
    else if (msg.type === 'fit') refit(msg.degree)
    else if (msg.type === 'volume3d') sendVolume3D()
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}

async function load(exam: ExamFiles) {
  const timings: Record<string, number> = {}
  let t = performance.now()
  const lap = (k: string) => { const n = performance.now(); timings[k] = Math.round(n - t); t = n }

  // 1. Leitura
  vol = await loadVolume(`${DATA_URL}/${exam.id}/CT`, exam.ct, (f) => progress('leitura', f))
  const contours = exam.rtstruct[0] ? await loadContours(`${DATA_URL}/${exam.id}/RTSTRUCT/${exam.rtstruct[0]}`, vol) : []
  lap('leitura')

  // 2. Gradiente
  progress('gradiente', 0); await tick()
  grads = vol.slices.map((s, i) => {
    if (i % 20 === 0) progress('gradiente', i / vol!.slices.length)
    return gradientMagnitude(s.hu, vol!.rows, vol!.cols, vol!.dx, vol!.dy)
  })
  lap('gradiente')

  // 3. Limiar ótimo c*
  progress('limiar', 0); await tick()
  const threshold = thresholdCurve(vol, grads)
  lap('limiar')

  // 3b. Máscara e áreas A(z)
  progress('segmentacao', 0); await tick()
  masks = segment(vol, threshold.cStar)
  const pxArea = vol.dx * vol.dy
  const areas = masks.map((m) => { let c = 0; for (let i = 0; i < m.length; i++) c += m[i]; return c * pxArea })
  // 5. Enfisema: densidades dentro da máscara, sem traqueia e brônquios principais
  airways = airwayMasks(vol, masks)
  const emphysema = emphysemaStats(vol, masks, airways)
  lap('segmentacao')

  // Gabarito: soma das áreas dos contornos do especialista em cada fatia
  const zs = vol.slices.map((s) => s.z)
  const sliceOf = (z: number) => {
    let best = 0
    for (let i = 1; i < zs.length; i++) if (Math.abs(zs[i] - z) < Math.abs(zs[best] - z)) best = i
    return best
  }
  const gtAreas = zs.map(() => 0)
  const sliceContours = contours.map((c) => {
    const slice = sliceOf(c.z)
    gtAreas[slice] += c.areaMm2
    return { slice, roi: c.roi, points: c.points }
  })

  // 4–5. Ajuste com Lagrange e volume
  progress('ajuste', 0); await tick()
  const nonzero = areas.map((a, i) => (a > 0 ? i : -1)).filter((i) => i >= 0)
  const z0 = zs[nonzero[0] ?? 0] - vol.dz
  const zf = zs[nonzero.at(-1) ?? zs.length - 1] + vol.dz
  const fit = fitConstrained(zs, areas, 6, z0, zf)
  lap('ajuste')

  summary = {
    id: exam.id,
    meta: vol.meta,
    rows: vol.rows,
    cols: vol.cols,
    dx: vol.dx,
    dy: vol.dy,
    dz: vol.dz,
    zs,
    areas,
    gtAreas,
    threshold,
    fit,
    volumes: {
      riemann: riemannVolume(areas, vol.dz) / 1e6,
      fit: fit.volumeMm3 / 1e6,
      gabarito: riemannVolume(gtAreas, vol.dz) / 1e6,
    },
    emphysema,
    thumbs: vol.slices.map((s, i) => thumbnail(s.hu, masks[i], vol!.rows, vol!.cols)),
    contours: sliceContours,
    timings,
  }
  post({ type: 'summary', summary })
  progress('pronto', 1)
}

function sendSlice(index: number) {
  if (!vol || !vol.slices[index]) return
  const data = {
    index,
    hu: vol.slices[index].hu.slice(),
    grad: grads[index].slice(),
    mask: masks[index].slice(),
    airway: airways[index].slice(),
  }
  post({ type: 'slice', data }, [data.hu.buffer, data.grad.buffer, data.mask.buffer, data.airway.buffer])
}

function sendVolume3D() {
  if (!vol || !summary) return
  const t = performance.now()
  const data = buildVolume3D(summary.id, vol, masks, airways)
  post({ type: 'volume3d', data, ms: Math.round(performance.now() - t) }, [data.tex.buffer, data.density.buffer, data.ids.buffer])
}

function refit(degree: number) {
  if (!summary) return
  const fit = fitConstrained(summary.zs, summary.areas, degree, summary.fit.z0, summary.fit.zf)
  post({ type: 'fit', fit, volume: fit.volumeMm3 / 1e6 })
}

/** Miniatura da fatia: TC em janela de pulmão, com a máscara pintada por cima. */
function thumbnail(hu: Int16Array, mask: Uint8Array, rows: number, cols: number) {
  const out = new Uint8ClampedArray(THUMB * THUMB * 4)
  for (let ty = 0; ty < THUMB; ty++) {
    for (let tx = 0; tx < THUMB; tx++) {
      // recorte central (o pulmão ocupa o meio da imagem)
      const x = Math.floor(cols * (0.14 + (0.72 * (tx + 0.5)) / THUMB))
      const y = Math.floor(rows * (0.1 + (0.72 * (ty + 0.5)) / THUMB))
      const i = y * cols + x
      const v = Math.max(0, Math.min(1, (hu[i] + 1000) / 1400)) // janela [-1000, 400]
      const o = (ty * THUMB + tx) * 4
      if (mask[i]) {
        out[o] = 80; out[o + 1] = 165; out[o + 2] = 250; out[o + 3] = 230
      } else {
        const g = v * 150
        out[o] = g; out[o + 1] = g; out[o + 2] = g + 8
        out[o + 3] = v < 0.12 ? 0 : 4 + v * 16 // corpo bem apagado, ar transparente
      }
    }
  }
  return out
}
