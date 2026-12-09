import { HREF } from '../lib/ui'
import HeroLung3D from './HeroLung3D'
import RotatingWord from './RotatingWord'
import Trail from './Trail'

/** Rola até um elemento com animação (o link não muda o endereço, que é usado pelas rotas). */
export function scrollToId(id: string) {
  const el = document.getElementById(id)
  if (!el) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 24, behavior: reduce ? 'auto' : 'smooth' })
}

// A página inicial: a apresentação, o pulmão do paciente 1 em 3D e as seis etapas.
// A explicação de cada etapa fica no passo a passo, com as contas feitas no exame.
export default function Intro() {
  return (
    <div className="intro page">
      <section className="hero">
        <div className="hero-text">
          <div className="kicker">Projeto de Cálculo II</div>
          <h1>
            Investigar o enfisema
            <br />
            <RotatingWord words={['por tomografia', 'por cálculo']} />
          </h1>
          <p className="lead">
            No enfisema, as paredes dos alvéolos se rompem e sobram bolsões de ar dentro do pulmão.
            Aqui dá para entrar no pulmão em 3D e visitar cada um deles. Para chegar lá, a tomografia passa por
            cinco etapas de Cálculo II, e todas aparecem com as contas feitas no exame.
          </p>
          <div className="hero-actions">
            <a className="btn emph" href={HREF.pulmao}>Entrar no pulmão em 3D →</a>
            <button className="btn ghost" onClick={() => scrollToId('caminho')}>As seis etapas ↓</button>
          </div>
        </div>
        <figure className="hero-fig">
          <HeroLung3D />
          <figcaption>Pulmão do paciente 1, montado a partir da tomografia. Arraste para girar e <span className="on-mouse">passe o mouse</span><span className="on-touch">toque</span> para ver por dentro.</figcaption>
        </figure>
      </section>

      <section className="road" id="caminho">
        <div className="kicker">O caminho</div>
        <h2>Seis etapas, da fatia ao bolsão</h2>
        <p>Cada etapa resolve um problema com uma ferramenta de Cálculo II e entrega o resultado para a próxima. Clique numa delas para ver as contas no exame.</p>
        <Trail />
      </section>

      <section className="outro">
        <h2>Agora, por dentro do pulmão</h2>
        <p>Três tomografias reais, com o contorno feito por especialistas para comparar.</p>
        <div className="hero-actions center">
          <a className="btn emph" href={HREF.pulmao}>Entrar no pulmão em 3D →</a>
          <a className="btn ghost" href={HREF.passos}>Ver o passo a passo no exame →</a>
        </div>
        <p className="source">Dados: Lung CT Segmentation Challenge 2017 (LCTSC), The Cancer Imaging Archive, CC BY 3.0.</p>
      </section>
    </div>
  )
}
