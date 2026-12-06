import type { ExamSummary } from '../lib/types'
import { fmt, useTween } from '../lib/ui'

interface Props {
  summary: ExamSummary
  fitVolume: number
  running: number | null // volume parcial durante a animação (L)
  onRun: () => void
}

export default function VolumeCard({ summary, fitVolume, running, onRun }: Props) {
  const shown = useTween(running ?? fitVolume, running !== null ? 80 : 900)
  const gt = summary.volumes.gabarito
  const err = ((fitVolume - gt) / gt) * 100
  return (
    <div className="card volume-card">
      <div className="card-title">
        <h3>Volume pulmonar</h3>
        <span className="aside">{running !== null ? 'somando Σ A·Δz…' : 'V = ∫ A(z) dz'}</span>
      </div>
      <div className="big">{fmt(shown, 2)}<small>L</small></div>
      <div className="compare">
        <div><div className="k">Riemann</div><div className="v">{fmt(summary.volumes.riemann, 2)} L</div></div>
        <div><div className="k" style={{ color: 'var(--series-gt)' }}>Gabarito</div><div className="v">{fmt(gt, 2)} L</div></div>
        <div><div className="k">Erro</div><div className="v">{err > 0 ? '+' : ''}{fmt(err, 1)}%</div></div>
      </div>
      <button className="btn" onClick={onRun} disabled={running !== null}>
        {running !== null ? 'Calculando…' : '▶  Calcular volume'}
      </button>
    </div>
  )
}
