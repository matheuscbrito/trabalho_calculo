import { LAA_T, laaRange } from '../lib/emphysema'
import type { ExamSummary } from '../lib/types'
import { fmt, HREF, useTween } from '../lib/ui'

interface Props {
  summary: ExamSummary
  fitVolume: number
  running: number | null // volume parcial durante a animação (L)
  sliceLabel: string | null // "fatia 45 de 140" enquanto soma
  onRun: () => void
}

/** O número principal: o volume do paciente, somado fatia a fatia na animação. */
export default function VolumeCard({ summary, fitVolume, running, sliceLabel, onRun }: Props) {
  const shown = useTween(running ?? fitVolume, running !== null ? 60 : 700)
  const gt = summary.volumes.gabarito
  const err = ((fitVolume - gt) / gt) * 100
  const done = running === null
  return (
    <div className="card volume-card">
      <div className="vc-label">{done ? 'Volume dos pulmões' : 'Somando área × espessura…'}</div>
      <div className={`big${done ? '' : ' counting'}`}>{fmt(shown, 2)}<small>L</small></div>
      <div className="vc-sub">{done ? 'V = ∫ A(z) dz' : sliceLabel}</div>
      <div className={`vc-compare${done ? ' show' : ''}`}>
        <div><span className="sw" style={{ background: 'var(--series-gt)' }} />Especialista <b>{fmt(gt, 2)} L</b></div>
        <div>Diferença <b>{err > 0 ? '+' : ''}{fmt(err, 1)}%</b></div>
        <a className="vc-emph" href={HREF.step('enfisema')}>
          <span className="sw" style={{ background: '#ff7a3c' }} />Enfisema (%LAA-950) <b>{fmt(laaRange(summary.emphysema, LAA_T).pct, 1)}%</b>
        </a>
      </div>
      <button className="btn ghost" onClick={onRun} disabled={!done}>
        {done ? '↻  Somar de novo' : 'Somando…'}
      </button>
    </div>
  )
}
