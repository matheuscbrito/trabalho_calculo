import { useMemo, useState } from 'react'
import { evalPoly, type Fit } from '../lib/pipeline'
import type { ExamSummary } from '../lib/types'
import { fmt, useWidth } from '../lib/ui'

interface Props {
  summary: ExamSummary
  fit: Fit
  sliceIndex: number
  onSlice: (i: number) => void
  showFit: boolean
  sweep: number | null // índice (contínuo) até onde a integral já foi somada
}

const H = 230
const M = { l: 52, r: 18, t: 14, b: 34 }

export default function ProfileChart({ summary, fit, sliceIndex, onSlice, showFit, sweep }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const { zs, areas, gtAreas, dz } = summary
  const n = zs.length

  const W = Math.max(width, 300)
  const iw = W - M.l - M.r
  const ih = H - M.t - M.b
  const band = iw / n
  const xOf = (i: number) => M.l + (i + 0.5) * band
  const xOfZ = (z: number) => xOf((z - zs[0]) / (zs[1] - zs[0] || 1))
  const yMax = useMemo(() => Math.max(...areas, ...gtAreas) * 1.12 / 100 || 1, [areas, gtAreas])
  const yOf = (cm2: number) => M.t + ih - (cm2 / yMax) * ih
  const ticks = useMemo(() => {
    const step = niceStep(yMax / 4)
    return Array.from({ length: Math.floor(yMax / step) + 1 }, (_, k) => k * step)
  }, [yMax])
  const zTicks = useMemo(() => {
    const step = niceStep((zs[n - 1] - zs[0]) / 7)
    const out: number[] = []
    for (let z = Math.ceil(zs[0] / step) * step; z <= zs[n - 1]; z += step) out.push(z)
    return out
  }, [zs, n])

  const gtPath = useMemo(
    () => gtAreas.map((a, i) => `${i ? 'L' : 'M'}${xOf(i).toFixed(1)},${yOf(a / 100).toFixed(1)}`).join(''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gtAreas, W, yMax],
  )
  const fitPts = useMemo(() => {
    const pts: [number, number][] = []
    for (let k = 0; k <= 160; k++) {
      const t = k / 160
      const z = fit.z0 + t * (fit.zf - fit.z0)
      pts.push([xOfZ(z), yOf(Math.max(0, evalPoly(fit.coef, t)) / 100)])
    }
    return pts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit, W, yMax])
  const fitPath = fitPts.map(([x, y], k) => `${k ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('')

  const sweepX = sweep === null ? null : M.l + (sweep + 0.5) * band
  const areaPath =
    sweepX === null
      ? null
      : (() => {
          const inside = fitPts.filter(([x]) => x <= sweepX)
          if (inside.length < 2) return null
          return `M${inside[0][0]},${yOf(0)}` + inside.map(([x, y]) => `L${x},${y}`).join('') + `L${inside.at(-1)![0]},${yOf(0)}Z`
        })()

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const i = Math.floor((e.clientX - r.left - M.l) / band)
    if (i < 0 || i >= n) return setHover(null)
    setHover(i)
    onSlice(i)
  }

  const bw = Math.max(1, band - Math.min(2, band * 0.35))
  const gtPeak = gtAreas.indexOf(Math.max(...gtAreas))
  const tip = hover ?? null

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <div className="card-title">
        <h3>Área de cada fatia, A(z) <span className="muted" style={{ fontWeight: 400 }}>· o volume é a área sob a curva</span></h3>
        <div className="legend">
          <span><i className="bar" style={{ background: 'var(--series-ours)' }} />Nosso cálculo</span>
          <span><i style={{ background: 'var(--series-gt)' }} />Especialista</span>
          {showFit && <span><i style={{ background: 'var(--series-fit)' }} />Ajuste polinomial</span>}
        </div>
      </div>
      <svg className="chart" width={W} height={H} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={M.l} x2={W - M.r} y1={yOf(t)} y2={yOf(t)} />
            <text x={M.l - 8} y={yOf(t) + 4} textAnchor="end">{fmt(t, 0)}</text>
          </g>
        ))}
        <text x={14} y={M.t + ih / 2} transform={`rotate(-90 14 ${M.t + ih / 2})`} textAnchor="middle">A(z) · cm²</text>
        {zTicks.map((z) => (
          <text key={z} x={xOfZ(z)} y={H - 12} textAnchor="middle">{fmt(z, 0)}</text>
        ))}
        <text x={W - M.r} y={H - 0} textAnchor="end">z · mm</text>
        <line className="axis" x1={M.l} x2={W - M.r} y1={yOf(0)} y2={yOf(0)} />

        {/* integral já somada: área sob o ajuste até a posição da varredura */}
        {areaPath && <path d={areaPath} fill="var(--series-fit)" opacity={0.18} />}

        {areas.map((a, i) => {
          const h = yOf(0) - yOf(a / 100)
          const done = sweep === null || i <= sweep
          const cur = i === sliceIndex
          return (
            <rect
              key={i}
              x={xOf(i) - bw / 2}
              y={yOf(a / 100)}
              width={bw}
              height={Math.max(0, h)}
              rx={Math.min(2, bw / 2)}
              fill={cur ? '#cfe5ff' : 'var(--series-ours)'}
              opacity={done ? (cur ? 1 : 0.85) : 0.16}
              style={{ transition: 'opacity 0.25s, fill 0.2s' }}
            />
          )
        })}

        <path d={gtPath} fill="none" stroke="var(--series-gt)" strokeWidth={2} strokeLinejoin="round" />
        {gtPeak >= 0 && (
          <text x={xOf(gtPeak) + 8} y={yOf(gtAreas[gtPeak] / 100) - 6} style={{ fill: 'var(--text-primary)' }}>gabarito</text>
        )}
        <path d={fitPath} fill="none" stroke="var(--series-fit)" strokeWidth={2}
          style={{ opacity: showFit ? 1 : 0, transition: 'opacity 0.5s' }} />

        {sweepX !== null && (
          <line x1={sweepX} x2={sweepX} y1={M.t} y2={yOf(0)} stroke="var(--series-fit)" strokeWidth={2}
            style={{ filter: 'drop-shadow(0 0 6px rgba(0,168,136,0.9))' }} />
        )}
        <line x1={xOf(sliceIndex)} x2={xOf(sliceIndex)} y1={M.t} y2={yOf(0)} stroke="#cfe5ff" strokeOpacity={0.35} strokeDasharray="3 3" />
      </svg>
      {tip !== null && (
        <div className="tooltip" style={{ left: xOf(tip), top: yOf(Math.max(areas[tip], gtAreas[tip]) / 100) }}>
          <div className="row"><span className="muted">Fatia {tip + 1}</span><span>z = {fmt(zs[tip], 1)} mm</span></div>
          <div className="row"><span style={{ color: 'var(--series-ours)' }}>■ Nosso A(z)</span><span>{fmt(areas[tip] / 100, 1)} cm²</span></div>
          <div className="row"><span style={{ color: 'var(--series-gt)' }}>— Gabarito</span><span>{fmt(gtAreas[tip] / 100, 1)} cm²</span></div>
          <div className="row"><span className="muted">A · Δz</span><span>{fmt((areas[tip] * dz) / 1000, 1)} mL</span></div>
        </div>
      )}
    </div>
  )
}

function niceStep(raw: number) {
  const p = Math.pow(10, Math.floor(Math.log10(raw)))
  const f = raw / p
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p
}
