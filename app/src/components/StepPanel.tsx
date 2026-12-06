import katex from 'katex'
import { useMemo } from 'react'
import type { Fit } from '../lib/pipeline'
import { evalPoly } from '../lib/pipeline'
import type { ExamSummary } from '../lib/types'
import { fmt, STEPS } from '../lib/ui'
import ThresholdChart from './ThresholdChart'

function Tex({ children }: { children: string }) {
  const html = useMemo(() => katex.renderToString(children, { displayMode: true, throwOnError: false }), [children])
  return <div className="formula" dangerouslySetInnerHTML={{ __html: html }} />
}

interface Props {
  step: number
  summary: ExamSummary
  fit: Fit
  cLevel: number
  onLevel: (c: number) => void
  degree: number
  onDegree: (d: number) => void
}

export default function StepPanel({ step, summary, fit, cLevel, onLevel, degree, onDegree }: Props) {
  const s = STEPS[step]
  return (
    <div className="card">
      <div className="card-title">
        <h3>{s.n} · {s.label}</h3>
        <span className="aside">{summary.timings[timingKey[step]] ?? 0} ms</span>
      </div>
      <div className="panel" key={step}>
        {step === 0 && <Leitura summary={summary} />}
        {step === 1 && <Gradiente />}
        {step === 2 && <Limiar summary={summary} cLevel={cLevel} onLevel={onLevel} />}
        {step === 3 && <Ajuste summary={summary} fit={fit} degree={degree} onDegree={onDegree} />}
        {step === 4 && <VolumeExpl />}
      </div>
    </div>
  )
}

const timingKey = ['leitura', 'gradiente', 'limiar', 'ajuste', 'ajuste']

function Leitura({ summary }: { summary: ExamSummary }) {
  return (
    <>
      <p>Cada fatia é uma <b>função de duas variáveis</b>: para cada pixel (x, y), um número que mede a densidade. O DICOM guarda o valor bruto e a conversão para Hounsfield.</p>
      <Tex>{String.raw`f(x,y) = \text{pixel}\cdot\text{slope} + \text{intercept}`}</Tex>
      <p>Ar ≈ −1000 HU · pulmão ≈ −800 · água 0 · osso &gt; 400.</p>
      <dl className="meta">
        {Object.entries(summary.meta).map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd>{v.trim()}</dd></div>
        ))}
      </dl>
    </>
  )
}

function Gradiente() {
  return (
    <>
      <p>As <b>derivadas parciais</b> dizem quanto f muda andando em x e em y. Juntas formam o gradiente, e o tamanho dele é grande onde o ar do pulmão encontra o tecido.</p>
      <Tex>{String.raw`\nabla f = \left(\frac{\partial f}{\partial x},\ \frac{\partial f}{\partial y}\right)`}</Tex>
      <p>Na imagem, cada derivada vira uma diferença entre vizinhos:</p>
      <Tex>{String.raw`\frac{\partial f}{\partial x} \approx \frac{f(x+h,y) - f(x-h,y)}{2h}`}</Tex>
    </>
  )
}

function Limiar({ summary, cLevel, onLevel }: { summary: ExamSummary; cLevel: number; onLevel: (c: number) => void }) {
  return (
    <>
      <p>Cada valor c desenha uma <b>curva de nível</b> γ<sub>c</sub>. Em vez de chutar o limiar, escolhemos a curva onde o gradiente é, em média, o maior: essa é a borda.</p>
      <Tex>{String.raw`c^* = \arg\max_c \frac{1}{|\gamma_c|}\int_{\gamma_c} \|\nabla f\|\, ds`}</Tex>
      <ThresholdChart curve={summary.threshold} cLevel={cLevel} onLevel={onLevel} />
      <div className="slider">
        <span>c</span>
        <input type="range" min={summary.threshold.c[0]} max={summary.threshold.c.at(-1)} step={10} value={cLevel}
          onChange={(e) => onLevel(Number(e.target.value))} />
        <span className="val">{cLevel} HU</span>
      </div>
    </>
  )
}

function Ajuste({ summary, fit, degree, onDegree }: { summary: ExamSummary; fit: Fit; degree: number; onDegree: (d: number) => void }) {
  const rms = useMemo(() => {
    let s = 0, k = 0
    summary.zs.forEach((z, i) => {
      const t = (z - fit.z0) / (fit.zf - fit.z0)
      if (t < 0 || t > 1) return
      s += (evalPoly(fit.coef, t) - summary.areas[i]) ** 2; k++
    })
    return Math.sqrt(s / Math.max(1, k)) / 100
  }, [summary, fit])
  return (
    <>
      <p>Cada fatia virou um ponto (z, A). Procuramos o polinômio que <b>minimiza o erro</b> E(a₀, …, aₙ), com área zero nas pontas do pulmão.</p>
      <Tex>{String.raw`\nabla E(a) = \lambda_1 \nabla g_1(a) + \lambda_2 \nabla g_2(a)`}</Tex>
      <p style={{ marginBottom: 0 }}>g₁: A(z₀) = 0 · g₂: A(z<sub>f</sub>) = 0</p>
      <div className="slider">
        <span>grau n</span>
        <input type="range" min={2} max={12} step={1} value={degree} onChange={(e) => onDegree(Number(e.target.value))} />
        <span className="val">{degree}</span>
      </div>
      <div className="compare" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
        <div><div className="k">erro RMS</div><div className="v">{fmt(rms, 1)} cm²</div></div>
        <div><div className="k">λ₁</div><div className="v">{fmt(fit.lambdas[0] / 1e4, 1)}</div></div>
        <div><div className="k">λ₂</div><div className="v">{fmt(fit.lambdas[1] / 1e4, 1)}</div></div>
      </div>
    </>
  )
}

function VolumeExpl() {
  return (
    <>
      <p>O volume é a <b>integral da área</b> ao longo do eixo z. Com o polinômio, a integral sai exata; sem ele, é uma soma de Riemann das fatias.</p>
      <Tex>{String.raw`V = \int_{z_0}^{z_f} A(z)\,dz \;\approx\; \sum_i A(z_i)\,\Delta z`}</Tex>
      <p>Aperte <b>Calcular volume</b> e veja a integral sendo somada fatia por fatia.</p>
    </>
  )
}
