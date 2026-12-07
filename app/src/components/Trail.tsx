import { HREF, STEPS, VOO } from '../lib/ui'
import Tex from './Tex'

/**
 * O caminho do cálculo: as cinco etapas que levam do exame aos bolsões, e o pulmão em 3D no fim.
 * Cada cartão diz para que a etapa serve (goal) e qual ferramenta de Cálculo II ela usa (calc).
 * `onStep` troca o link por uma ação (na página inicial, rolar até a explicação da etapa).
 */
export default function Trail({ onStep, current }: { onStep?: (key: string) => void; current?: string }) {
  const all = [...STEPS, VOO]
  return (
    <ol className="trail">
      {all.map((s) => {
        const voo = s.key === 'voo'
        const href = voo ? HREF.pulmao : HREF.step(s.key)
        const body = (
          <>
            <span className="n">{s.n}</span>
            <b>{s.goal}</b>
            <span className="calc">{s.calc}</span>
            <Tex inline className="t-tex">{s.tex}</Tex>
          </>
        )
        return (
          <li key={s.key} className={`${voo ? 'is-voo' : ''}${current === s.key ? ' on' : ''}`}>
            {onStep && !voo
              ? <button onClick={() => onStep(s.key)}>{body}</button>
              : <a href={href}>{body}</a>}
          </li>
        )
      })}
    </ol>
  )
}
