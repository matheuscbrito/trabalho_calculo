import type { ReactNode } from 'react'
import { STEPS } from '../lib/ui'
import { FigAjuste, FigCurva, FigGradiente, FigVolume } from './IntroFigures'
import RotatingWord from './RotatingWord'
import Tex from './Tex'
import { FigEnfisema } from './Emphysema'

/** Rola até um elemento com animação (o link não muda o endereço, que é usado pelas rotas). */
export function scrollToId(id: string) {
  const el = document.getElementById(id)
  if (!el) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 76, behavior: reduce ? 'auto' : 'smooth' })
}

export default function Intro() {
  return (
    <div className="intro page">
      <section className="hero">
        <div className="kicker">Projeto de Cálculo II</div>
        <h1>
          Volume pulmonar
          <br />
          <RotatingWord words={['por tomografia', 'por cálculo']} />
        </h1>
        <p className="lead">
          Uma tomografia é uma pilha de fatias. Achando a área do pulmão em cada fatia, o volume é uma integral.
          Para achar essas áreas, usamos o gradiente, as curvas de nível e os multiplicadores de Lagrange.
        </p>
        <div className="hero-actions">
          <a className="btn" href="#/ferramenta">Ver o volume de um paciente →</a>
          <button className="btn ghost" onClick={() => scrollToId('ideia')}>Como funciona ↓</button>
        </div>
      </section>

      <section className="idea-row" id="ideia">
        <div>
          <div className="kicker">A ideia</div>
          <h2>Volume = soma das áreas das fatias</h2>
          <p>Se A(z) é a área do pulmão na altura z, o volume é a integral de A. O trabalho todo é medir A(z) em cada fatia.</p>
        </div>
        <Tex className="formula big">{String.raw`V = \int_{z_0}^{z_f} A(z)\,dz`}</Tex>
      </section>

      <nav className="pipeline" aria-label="Etapas">
        {STEPS.map((s) => (
          <button key={s.key} onClick={() => scrollToId(`passo-${s.key}`)}>
            <span className="n">{s.n}</span>
            {s.label}
          </button>
        ))}
      </nav>

      <Step k={0} figure={<FigGradiente />}
        text={<>Cada fatia é uma função <b>f(x, y)</b>: um número de densidade em cada ponto. Dentro do pulmão f quase não muda; na parede, ela dá um salto. O <b>gradiente</b> mede quanto f muda, então ele acende só as bordas.</>}
        formula={String.raw`\|\nabla f\| = \sqrt{\left(\tfrac{\partial f}{\partial x}\right)^2 + \left(\tfrac{\partial f}{\partial y}\right)^2}`}
      />
      <Step k={1} figure={<FigCurva />}
        text={<>Cada valor c desenha uma <b>curva de nível</b> f = c. Para separar o pulmão do resto, escolhemos a curva que passa onde o gradiente é maior. Achar esse c* é um <b>problema de máximo</b>.</>}
        formula={String.raw`c^* = \arg\max_c\ \frac{1}{|\gamma_c|}\int_{\gamma_c} \|\nabla f\|\,ds`}
      />
      <Step k={2} figure={<FigAjuste />}
        text={<>Cada fatia vira um ponto (z, área). Procuramos o polinômio de <b>menor erro E</b>, com a condição de que a área seja zero no topo e na base do pulmão. Mínimo com restrição: <b>multiplicadores de Lagrange</b>.</>}
        formula={String.raw`\nabla E = \lambda_1 \nabla g_1 + \lambda_2 \nabla g_2`}
      />
      <Step k={3} figure={<FigVolume />}
        text={<>Área × espessura de cada fatia, somadas: uma <b>soma de Riemann</b>. Com fatias mais finas, ela tende à <b>integral</b>, que com o polinômio sai exata.</>}
        formula={String.raw`V = \int_{z_0}^{z_f} A(z)\,dz \approx \sum_i A(z_i)\,\Delta z`}
      />

      <Step k={4} figure={<FigEnfisema />}
        text={<>Com o pulmão separado, dá para olhar <b>dentro</b> dele. No enfisema as paredes dos alvéolos se rompem e sobra ar, então a densidade cai para perto de −1000 HU. A fração do pulmão abaixo de −950 HU é a região limitada pela <b>superfície de nível</b> f = −950, e mede o enfisema.</>}
        formula={String.raw`\%\text{LAA} = \frac{\iiint_P \mathbf{1}[f \le -950]\,dV}{\iiint_P dV}`}
      />

      <section className="outro">
        <h2>Agora num pulmão de verdade</h2>
        <p>Três tomografias reais, com o contorno feito por especialistas para comparar.</p>
        <div className="hero-actions center">
          <a className="btn" href="#/ferramenta">Ver o volume de um paciente →</a>
          <a className="btn ghost" href="#/ferramenta/voo">Entrar no pulmão em 3D →</a>
        </div>
        <p className="source">Dados: Lung CT Segmentation Challenge 2017 (LCTSC), The Cancer Imaging Archive, CC BY 3.0.</p>
      </section>
    </div>
  )
}

function Step({ k, text, formula, figure }: { k: number; text: ReactNode; formula: string; figure: ReactNode }) {
  const s = STEPS[k]
  return (
    <section className="intro-step" id={`passo-${s.key}`}>
      <div className="step-text">
        <div className="step-n">{s.n} · {s.label}</div>
        <h2>{s.idea}</h2>
        <p>{text}</p>
        <Tex>{formula}</Tex>
        <a className="see" href={`#/ferramenta/${s.key}`}>Ver no exame real →</a>
      </div>
      <figure className="step-fig">{figure}</figure>
    </section>
  )
}
