import { useEffect, useMemo, useRef } from 'react'
import type { ExamSummary, SliceData } from '../lib/types'
import { fmt, GRAD_LUT } from '../lib/ui'
import { partials, type Probe } from './CalcCard'

interface Props {
  summary: ExamSummary
  data: SliceData | null
  sliceIndex: number
  step: number
  layers: { mask: boolean; gt: boolean }
  cLevel: number
  onWheel: (delta: number) => void
  probe: Probe | null
  pinned: boolean
  onProbe: (p: Probe, click: boolean) => void
  captureWheel?: boolean // false: a roda do mouse rola a página normalmente
  laaT?: number // etapa 5: limiar do enfisema (HU)
}

// Janela de pulmão: nível −600 HU, largura 1500 HU
const W_LO = -1350
const W_HI = 150
const R_BOX = 2 // a vizinhança 5×5 mostrada no card "Cálculo ao vivo"

export default function Viewer({ summary, data, sliceIndex, step, layers, cLevel, onWheel, probe, pinned, onProbe, captureWheel = true, laaT = -950 }: Props) {
  const gray = useRef<HTMLCanvasElement>(null)
  const grad = useRef<HTMLCanvasElement>(null)
  const level = useRef<HTMLCanvasElement>(null)
  const mask = useRef<HTMLCanvasElement>(null)
  const gt = useRef<HTMLCanvasElement>(null)
  const emph = useRef<HTMLCanvasElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const { rows, cols } = summary

  // Roda do mouse troca de fatia (listener não passivo para poder bloquear a rolagem da página)
  const wheelRef = useRef(onWheel)
  wheelRef.current = onWheel
  useEffect(() => {
    if (!captureWheel) return
    const el = root.current!
    const h = (e: WheelEvent) => { e.preventDefault(); wheelRef.current(Math.sign(e.deltaY)) }
    el.addEventListener('wheel', h, { passive: false })
    return () => el.removeEventListener('wheel', h)
  }, [captureWheel])

  // Fatia em tons de cinza e mapa do gradiente
  useEffect(() => {
    if (!data) return
    const n = rows * cols
    const g = new ImageData(cols, rows)
    const h = new ImageData(cols, rows)
    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(255, ((data.hu[i] - W_LO) / (W_HI - W_LO)) * 255))
      const o = i * 4
      g.data[o] = g.data[o + 1] = g.data[o + 2] = v
      g.data[o + 3] = 255
      const t = Math.min(255, Math.sqrt(data.grad[i] / 700) * 255) | 0
      h.data[o] = GRAD_LUT[t * 3]; h.data[o + 1] = GRAD_LUT[t * 3 + 1]; h.data[o + 2] = GRAD_LUT[t * 3 + 2]
      h.data[o + 3] = 255
    }
    gray.current!.getContext('2d')!.putImageData(g, 0, 0)
    grad.current!.getContext('2d')!.putImageData(h, 0, 0)

    // Máscara do nosso método: preenchimento + borda
    const m = new ImageData(cols, rows)
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1; x < cols - 1; x++) {
        const i = y * cols + x
        if (!data.mask[i]) continue
        const edge = !data.mask[i - 1] || !data.mask[i + 1] || !data.mask[i - cols] || !data.mask[i + cols]
        const o = i * 4
        if (edge) { m.data[o] = 150; m.data[o + 1] = 205; m.data[o + 2] = 255; m.data[o + 3] = 255 }
        else { m.data[o] = 51; m.data[o + 1] = 140; m.data[o + 2] = 237; m.data[o + 3] = 95 }
      }
    }
    mask.current!.getContext('2d')!.putImageData(m, 0, 0)
  }, [data, rows, cols])

  // Curva de nível γc = {f = c}: pixels onde f cruza c em relação ao vizinho
  useEffect(() => {
    if (!data) return
    const img = new ImageData(cols, rows)
    const c = cLevel
    for (let y = 0; y < rows - 1; y++) {
      for (let x = 0; x < cols - 1; x++) {
        const i = y * cols + x
        const a = data.hu[i] < c
        if (a !== data.hu[i + 1] < c || a !== data.hu[i + cols] < c) {
          const o = i * 4
          img.data[o] = 130; img.data[o + 1] = 195; img.data[o + 2] = 255; img.data[o + 3] = 255
        }
      }
    }
    level.current!.getContext('2d')!.putImageData(img, 0, 0)
  }, [data, cLevel, rows, cols])

  // Enfisema: voxels do pulmão com f ≤ limiar, pintados de laranja forte
  const emphPct = useMemo(() => {
    if (!data) return 0
    let low = 0, lung = 0
    for (let i = 0; i < rows * cols; i++) if (data.mask[i] && !data.airway[i]) { lung++; if (data.hu[i] <= laaT) low++ }
    return lung ? (100 * low) / lung : 0
  }, [data, laaT, rows, cols])
  useEffect(() => {
    if (!data) return
    const img = new ImageData(cols, rows)
    for (let i = 0; i < rows * cols; i++) {
      if (!data.mask[i]) continue
      const o = i * 4
      if (data.airway[i]) { img.data[o] = 230; img.data[o + 1] = 230; img.data[o + 2] = 235; img.data[o + 3] = 200; continue } // via aérea: branco, fora da conta
      if (data.hu[i] > laaT) continue
      img.data[o] = 255; img.data[o + 1] = 120; img.data[o + 2] = 60; img.data[o + 3] = 235
    }
    emph.current!.getContext('2d')!.putImageData(img, 0, 0)
  }, [data, laaT, rows, cols])

  // Contorno do especialista (gabarito)
  useEffect(() => {
    const ctx = gt.current!.getContext('2d')!
    ctx.clearRect(0, 0, cols, rows)
    ctx.lineWidth = 2
    ctx.strokeStyle = '#e76624'
    ctx.shadowColor = 'rgba(231, 102, 36, 0.7)'
    ctx.shadowBlur = 6
    for (const c of summary.contours) {
      if (c.slice !== sliceIndex) continue
      ctx.beginPath()
      for (let k = 0; k < c.points.length; k += 2) {
        if (k === 0) ctx.moveTo(c.points[k], c.points[k + 1])
        else ctx.lineTo(c.points[k], c.points[k + 1])
      }
      ctx.closePath()
      ctx.stroke()
    }
  }, [summary, sliceIndex, rows, cols])

  const area = summary.areas[sliceIndex] ?? 0
  const gtArea = summary.gtAreas[sliceIndex] ?? 0
  const showGrad = step === 1
  const showLevel = step === 2
  const showMask = step >= 3 && layers.mask
  const showGt = step === 3 && layers.gt
  const showEmph = step === 4

  // Sonda: o pixel cujo cálculo aparece no card "Cálculo ao vivo"
  const pixelAt = (e: React.MouseEvent<HTMLDivElement>): Probe => {
    const r = e.currentTarget.getBoundingClientRect()
    return {
      x: Math.max(1, Math.min(cols - 2, Math.floor(((e.clientX - r.left) / r.width) * cols))),
      y: Math.max(1, Math.min(rows - 2, Math.floor(((e.clientY - r.top) / r.height) * rows))),
    }
  }
  const showProbe = probe && step <= 2
  const p = data && probe ? partials(data, summary, probe) : null
  const ARROW = 26 // comprimento da seta ∇f, em pixels da imagem
  const ux = p && p.g > 1 ? p.fx / p.g : 0
  const uy = p && p.g > 1 ? p.fy / p.g : 0

  return (
    <div className="viewer" ref={root} style={{ cursor: step <= 2 ? 'crosshair' : undefined }}
      onPointerMove={(e) => { if (step <= 2) onProbe(pixelAt(e), false) }}
      onClick={(e) => { if (step <= 2) onProbe(pixelAt(e), true) }}>
      <canvas ref={gray} width={cols} height={rows} style={{ opacity: showGrad ? 0 : 1 }} />
      <canvas ref={grad} width={cols} height={rows} style={{ opacity: showGrad ? 1 : 0 }} />
      <canvas ref={level} width={cols} height={rows}
        style={{ opacity: showLevel ? 1 : 0, filter: 'drop-shadow(0 0 3px rgba(51,140,237,0.9))' }} />
      <canvas ref={mask} width={cols} height={rows} style={{ opacity: showMask ? (showEmph ? 0.45 : 1) : 0 }} />
      <canvas ref={emph} width={cols} height={rows} style={{ opacity: showEmph ? 1 : 0 }} />
      <canvas ref={gt} width={cols} height={rows} style={{ opacity: showGt ? 1 : 0 }} />
      {showProbe && (
        <svg className="probe" viewBox={`0 0 ${cols} ${rows}`} preserveAspectRatio="none">
          <defs>
            <marker id="probe-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M0 0L10 5L0 10z" fill="#ffd166" />
            </marker>
          </defs>
          {step >= 1 && p && p.g > 1 && (
            <line x1={probe.x + 0.5} y1={probe.y + 0.5} x2={probe.x + 0.5 + ux * ARROW} y2={probe.y + 0.5 + uy * ARROW}
              stroke="#ffd166" strokeWidth={2.2} markerEnd="url(#probe-arrow)" />
          )}
          {step === 2 && p && p.g > 1 && (
            <line x1={probe.x + 0.5 + uy * 22} y1={probe.y + 0.5 - ux * 22} x2={probe.x + 0.5 - uy * 22} y2={probe.y + 0.5 + ux * 22}
              stroke="#ffd166" strokeWidth={1.6} strokeDasharray="3 3" />
          )}
          <rect x={probe.x - R_BOX} y={probe.y - R_BOX} width={2 * R_BOX + 1} height={2 * R_BOX + 1}
            fill="none" stroke="#fff" strokeWidth={1.2} opacity={pinned ? 1 : 0.75} />
          <circle cx={probe.x + 0.5} cy={probe.y + 0.5} r={1.6} fill={pinned ? '#ffd166' : '#fff'} />
        </svg>
      )}
      <div className="hud">
        <span>Fatia {sliceIndex + 1} / {summary.zs.length}</span>
        <span>z = {fmt(summary.zs[sliceIndex] ?? 0, 1)} mm</span>
      </div>
      <div className="area-badge">
        {step === 1 ? (
          <span className="muted">‖∇f‖ em HU/mm · claro = borda</span>
        ) : step === 2 ? (
          <><b>{fmt(cLevel, 0)}</b> HU <span className="muted">· curva de nível γ<sub>c</sub></span></>
        ) : step === 4 ? (
          <><b>{fmt(emphPct, 1)}%</b>
            <span className="muted"> desta fatia ≤ {laaT} HU</span></>
        ) : step === 0 ? (
          <span className="muted">Janela de pulmão · −1350 a 150 HU</span>
        ) : (
          <><b>{fmt(area / 100, 1)}</b> cm² <span className="muted">· gabarito {fmt(gtArea / 100, 1)} cm²</span></>
        )}
      </div>
    </div>
  )
}
