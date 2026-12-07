import type { ReactNode } from 'react'
import { HREF, STEPS, VOO, type StepKey } from '../lib/ui'
import { FigAjuste, FigCurva, FigGradiente, FigVolume } from './IntroFigures'
import RotatingWord from './RotatingWord'
import Tex from './Tex'
import Trail from './Trail'
import { FigEnfisema } from './Emphysema'
import { FigVoo, HeroLung } from './VooFigures'

/** Rola até um elemento com animação (o link não muda o endereço, que é usado pelas rotas). */
export function scrollToId(id: string) {
  const el = document.getElementById(id)
  if (!el) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 24, behavior: reduce ? 'auto' : 'smooth' })
}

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
            <button className="btn ghost" onClick={() => scrollToId('ideia')}>Como o cálculo chega lá ↓</button>
          </div>
        </div>
        <figure className="hero-fig">
          <HeroLung />
          <figcaption>Esquema: bolsões de enfisema (laranja) e a curva r(t) que a câmera percorre para visitá-los.</figcaption>
        </figure>
      </section>

      <section className="idea-row" id="ideia">
        <div>
          <div className="kicker">A pergunta</div>
          <h2>Quanto do pulmão virou ar demais, e onde?</h2>
          <p>
            Medimos a fração do pulmão P com densidade de ar quase puro (f ≤ −950 HU). É uma razão de duas integrais
            triplas. Só que, para calcular qualquer uma delas, primeiro é preciso achar o pulmão dentro da tomografia.
          </p>
        </div>
        <Tex className="formula big">{String.raw`\%\text{LAA} = \frac{\iiint_P \mathbf{1}[f \le -950]\,dV}{\iiint_P dV}`}</Tex>
      </section>

      <section className="road" id="caminho">
        <div className="kicker">O caminho</div>
        <h2>Seis etapas, da fatia ao bolsão</h2>
        <p>Cada etapa resolve um problema com uma ferramenta de Cálculo II e entrega o resultado para a próxima.</p>
        <Trail onStep={(k) => scrollToId(`passo-${k}`)} />
      </section>

      <Step k="gradiente" figure={<FigGradiente />}
        text={<>Cada fatia é uma função <b>f(x, y)</b>: um número de densidade em cada ponto. Dentro do pulmão f quase não muda; na parede, ela dá um salto. O <b>gradiente</b> mede quanto f muda, então ele acende só as bordas.</>}
        formula={String.raw`\|\nabla f\| = \sqrt{\left(\tfrac{\partial f}{\partial x}\right)^2 + \left(\tfrac{\partial f}{\partial y}\right)^2}`}
      />
      <Step k="curva" figure={<FigCurva />}
        text={<>Cada valor c desenha uma <b>curva de nível</b> f = c. Para separar o pulmão do resto, escolhemos a curva que passa onde o gradiente é maior. Achar esse c* é um <b>problema de máximo</b>. O que fica dentro da curva é o pulmão P.</>}
        formula={String.raw`c^* = \arg\max_c\ \frac{1}{|\gamma_c|}\int_{\gamma_c} \|\nabla f\|\,ds`}
      />
      <Step k="ajuste" figure={<FigAjuste />}
        text={<>Cada fatia vira um ponto (z, área). Procuramos o polinômio de <b>menor erro E</b>, com a condição de que a área seja zero no topo e na base do pulmão. Mínimo com restrição: <b>multiplicadores de Lagrange</b>.</>}
        formula={String.raw`\nabla E = \lambda_1 \nabla g_1 + \lambda_2 \nabla g_2`}
      />
      <Step k="volume" figure={<FigVolume />}
        text={<>Área × espessura de cada fatia, somadas: uma <b>soma de Riemann</b>. Com fatias mais finas, ela tende à <b>integral</b>, que com o polinômio sai exata. Esse volume é o denominador do %LAA, e conferimos com o contorno feito por especialistas.</>}
        formula={String.raw`V = \int_{z_0}^{z_f} A(z)\,dz \approx \sum_i A(z_i)\,\Delta z`}
      />
      <Step k="enfisema" figure={<FigEnfisema />}
        text={<>Com o pulmão separado, dá para olhar <b>dentro</b> dele. No enfisema sobra ar, então a densidade cai para perto de −1000 HU. A região abaixo de −950 HU é limitada pela <b>superfície de nível</b> f = −950, e a fração dela no pulmão mede o enfisema.</>}
        formula={String.raw`\%\text{LAA} = \frac{\iiint_P \mathbf{1}[f \le -950]\,dV}{\iiint_P dV}`}
      />

      <section className="intro-step voo-step" id="passo-voo">
        <div className="step-text">
          <div className="step-n">{VOO.n} · {VOO.goal}</div>
          <div className="calc-tag">Cálculo II · {VOO.calc}</div>
          <h2>{VOO.idea}</h2>
          <p>
            Agrupando em 3D os voxels com f ≤ −950, cada pedaço conexo vira um <b>bolsão</b>. O volume dele é uma
            <b> integral tripla</b> e o centro é o <b>centróide</b>. Para visitá-los, a câmera anda numa <b>curva r(t)</b> feita
            de cúbicas emendadas, e o <b>comprimento de arco</b> controla a velocidade do voo.
          </p>
          <Tex>{String.raw`V_B = \iiint_B dV,\qquad s(t) = \int_0^t \|\vec r\,'(\tau)\|\,d\tau`}</Tex>
          <a className="see emph" href={HREF.pulmao}>Entrar no pulmão em 3D →</a>
        </div>
        <figure className="step-fig"><FigVoo /></figure>
      </section>

      <section className="outro">
        <h2>Agora num pulmão de verdade</h2>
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

function Step({ k, text, formula, figure }: { k: StepKey; text: ReactNode; formula: string; figure: ReactNode }) {
  const s = STEPS.find((x) => x.key === k)!
  return (
    <section className="intro-step" id={`passo-${s.key}`}>
      <div className="step-text">
        <div className="step-n">{s.n} · {s.goal}</div>
        <div className="calc-tag">Cálculo II · {s.calc}</div>
        <h2>{s.idea}</h2>
        <p>{text}</p>
        <Tex>{formula}</Tex>
        <a className="see" href={HREF.step(s.key)}>Ver no exame real →</a>
      </div>
      <figure className="step-fig">{figure}</figure>
    </section>
  )
}
