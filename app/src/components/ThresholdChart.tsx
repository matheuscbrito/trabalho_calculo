import type { ThresholdCurve } from '../lib/pipeline'
import { fmt, useWidth } from '../lib/ui'

interface Props {
  curve: ThresholdCurve
  cLevel: number
  onLevel: (c: number) => void
}

const H = 170
const M = { l: 34, r: 10, t: 18, b: 28 }

/** ‖∇f‖ médio ao longo de cada curva de nível γc. O máximo é o limiar c*. */
export default function ThresholdChart({ curve, cLevel, onLevel }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const W = Math.max(width, 200)
  const { c, meanGrad, cStar } = curve
  const yMax = Math.max(...meanGrad) * 1.12
  const x = (v: number) => M.l + ((v - c[0]) / (c.at(-1)! - c[0])) * (W - M.l - M.r)
  const y = (v: number) => M.t + (1 - v / yMax) * (H - M.t - M.b)
  const path = c.map((v, i) => `${i ? 'L' : 'M'}${x(v).toFixed(1)},${y(meanGrad[i]).toFixed(1)}`).join('')
  const iStar = c.indexOf(cStar)
  const iCur = Math.max(0, Math.min(c.length - 1, Math.round((cLevel - c[0]) / (c[1] - c[0]))))

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const k = (e.clientX - r.left - M.l) / (W - M.l - M.r)
    const v = c[0] + Math.max(0, Math.min(1, k)) * (c.at(-1)! - c[0])
    onLevel(Math.round(v / 10) * 10)
  }

  return (
    <div ref={ref}>
      <svg className="chart" width={W} height={H} onPointerMove={onMove} style={{ cursor: 'ew-resize' }}>
        <line className="axis" x1={M.l} x2={W - M.r} y1={y(0)} y2={y(0)} />
        {[-900, -700, -500, -300].map((v) => (
          <text key={v} x={x(v)} y={H - 10} textAnchor="middle">{v}</text>
        ))}
        <text x={W - M.r} y={H - 0} textAnchor="end">c · HU</text>
        <text x={M.l} y={10} textAnchor="start">‖∇f‖ médio na curva (HU/mm)</text>
        <path d={`${path}L${x(c.at(-1)!)},${y(0)}L${x(c[0])},${y(0)}Z`} fill="var(--series-ours)" opacity={0.1} />
        <path d={path} fill="none" stroke="var(--series-ours)" strokeWidth={2} />
        <line x1={x(cLevel)} x2={x(cLevel)} y1={M.t} y2={y(0)} stroke="var(--text-secondary)" strokeDasharray="3 3" />
        <circle cx={x(cLevel)} cy={y(meanGrad[iCur])} r={4} fill="var(--surface-1)" stroke="var(--text-primary)" strokeWidth={2} />
        <circle cx={x(cStar)} cy={y(meanGrad[iStar])} r={5} fill="var(--series-ours)" stroke="var(--surface-1)" strokeWidth={2} />
        <text x={x(cStar)} y={y(meanGrad[iStar]) - 10} textAnchor="middle" style={{ fill: 'var(--text-primary)', fontWeight: 600 }}>
          c* = {cStar}
        </text>
      </svg>
      <div className="muted" style={{ fontSize: 12 }}>
        Em c = <span className="mono" style={{ color: 'var(--text-primary)' }}>{cLevel}</span> HU, o gradiente médio na curva é{' '}
        <span className="mono" style={{ color: 'var(--text-primary)' }}>{fmt(meanGrad[iCur], 0)}</span> HU/mm.
      </div>
    </div>
  )
}
