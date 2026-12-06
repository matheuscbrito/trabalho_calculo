import type { ReactNode } from 'react'
import ModeSwitch from './ModeSwitch'
import Tex from './Tex'

/**
 * Página inicial: o problema e as 5 etapas, cada uma com o que fazemos,
 * a fórmula, por que a ferramenta matemática funciona e uma ilustração.
 * As ilustrações usam funções sintéticas (não são dados do exame).
 */
export default function Intro() {
  return (
    <div className="intro">
      <section className="hero">
        <div className="kicker">Projeto de Cálculo II</div>
        <h1>Volume pulmonar <em>por tomografia</em></h1>
        <p className="lead">
          Dá para achar o pulmão numa tomografia e medir o volume dele usando só Cálculo II? Esta aplicação mostra
          que sim, uma etapa de cada vez, com as contas feitas na sua frente.
        </p>
        <ModeSwitch active="intro" />
      </section>

      <section className="intro-block">
        <h2>O problema</h2>
        <p>
          Uma tomografia do tórax é uma pilha de centenas de imagens (fatias). O volume dos pulmões serve para acompanhar
          doenças como DPOC e fibrose e para planejar cirurgias. Para medir esse volume, é preciso decidir, em cada fatia,
          quais pixels são pulmão. Na computação, isso se chama <b>segmentação</b>.
        </p>
        <p>
          Os métodos modernos fazem isso com redes neurais, que acertam mas não explicam como. Aqui fazemos com as
          ferramentas da disciplina, entendendo cada passo, e comparamos com o contorno desenhado por especialistas.
        </p>
        <div className="idea">
          <span>A ideia em uma frase</span>
          Tratar a tomografia como uma função f(x, y, z), usar o gradiente para achar a borda do pulmão, medir a área em
          cada fatia e integrar.
        </div>
      </section>

      <nav className="pipeline">
        {['Leitura', 'Gradiente', 'Curva de nível', 'Ajuste', 'Volume'].map((s, k) => (
          <a key={s} href={`#passo-${k + 1}`}>
            <span className="n">0{k + 1}</span>
            {s}
          </a>
        ))}
      </nav>

      <Step n={1} title="A tomografia vira uma função" concept="Funções de várias variáveis" figure={<FigTabela />}
        what={<>O tomógrafo mede quanto cada ponto do corpo absorve de raio X. Cada fatia vem num arquivo DICOM como uma matriz de 512 × 512 números, que convertemos para a escala Hounsfield (HU).</>}
        formula={String.raw`f(x,y) = p(x,y)\cdot\text{slope} + \text{intercept}, \qquad f : D \subset \mathbb{R}^2 \to \mathbb{R}`}
        why={<>Uma função de duas variáveis é uma regra que dá um número para cada ponto (x, y), e a imagem já é exatamente isso. O ar vale cerca de −1000 HU, o pulmão (cheio de ar) cerca de −800, a água 0 e o osso mais de 400. Com o exame inteiro, temos f(x, y, z). A partir daqui, tudo é Cálculo aplicado a f.</>}
      />

      <Step n={2} title="A borda é onde f muda rápido" concept="Derivadas parciais e gradiente" figure={<FigDerivada />}
        what={<>Calculamos as derivadas parciais de f em cada pixel. Como a imagem é discreta, cada derivada vira uma diferença entre os vizinhos dividida pela distância entre eles (diferença central).</>}
        formula={String.raw`\begin{gathered} \nabla f = \left(\frac{\partial f}{\partial x}, \frac{\partial f}{\partial y}\right), \qquad \|\nabla f\| = \sqrt{f_x^2 + f_y^2} \\[10pt] \frac{\partial f}{\partial x} \approx \frac{f(x{+}1,y) - f(x{-}1,y)}{2\,\Delta x} \end{gathered}`}
        why={<>Dentro do pulmão, f quase não muda e ‖∇f‖ ≈ 0. Na parede do pulmão, f salta de −800 para perto de 0 HU em poucos milímetros, e ‖∇f‖ fica enorme. O mapa de ‖∇f‖ acende só as bordas, sem ninguém dizer onde elas estão.</>}
      />

      <Step n={3} title="O gradiente escolhe a curva de nível" concept="Curvas de nível, derivada direcional, máximos" figure={<FigCurvas />}
        what={<>Cada valor c define uma curva de nível γ<sub>c</sub> = {'{'}(x, y) : f(x, y) = c{'}'}, que separa os pixels com f &lt; c (ar e pulmão) dos com f ≥ c (tecido). Testamos todos os c entre −950 e −150 HU e, para cada um, medimos o ‖∇f‖ médio ao longo da curva. Com o c* escolhido, a área da fatia é a contagem de pixels da região vezes a área de um pixel.</>}
        formula={String.raw`c^* = \arg\max_c \frac{1}{|\gamma_c|}\int_{\gamma_c} \|\nabla f\|\,ds, \qquad A(z) = N \cdot \Delta x \cdot \Delta y`}
        why={<>Ao longo de uma curva de nível, f é constante: a derivada na direção da curva é zero, então ∇f é perpendicular a ela. Na direção normal n = ∇f / ‖∇f‖, a derivada direcional vale exatamente ‖∇f‖, a maior taxa de variação possível. A curva que corta a parede do pulmão onde ela é mais íngreme é a borda verdadeira. Achá-la é um problema de máximo.</>}
      />

      <Step n={4} title="Um polinômio para as áreas" concept="Mínimos quadrados e multiplicadores de Lagrange" figure={<FigAjuste />}
        what={<>Cada fatia virou um ponto (z, A). Procuramos o polinômio que passa o mais perto possível desses pontos, com uma condição física: a área é zero no topo e na base do pulmão.</>}
        formula={String.raw`\begin{gathered} \min\ E(a_0,\dots,a_n) = \sum_i \big(\hat A(z_i) - A_i\big)^2 \\[4pt] \text{com}\quad g_1: \hat A(z_0) = 0,\ \ g_2: \hat A(z_f) = 0 \\[10pt] \nabla E = \lambda_1 \nabla g_1 + \lambda_2 \nabla g_2 \end{gathered}`}
        why={<>E é uma função de várias variáveis: os coeficientes do polinômio. Sem restrição, o mínimo está onde todas as derivadas parciais zeram (∇E = 0). Com as duas restrições, o mínimo está onde ∇E é combinação de ∇g₁ e ∇g₂, que são os multiplicadores de Lagrange. Como E é quadrática e as restrições são lineares, essas condições formam um sistema linear, que resolvemos por eliminação de Gauss.</>}
      />

      <Step n={5} title="A integral fecha a conta" concept="Integral definida" figure={<FigVolume />}
        what={<>O volume é a soma das áreas das fatias vezes a espessura. Com o polinômio, a integral sai exata, termo a termo. A soma de Riemann das fatias serve de conferência.</>}
        formula={String.raw`V = \int_{z_0}^{z_f} A(z)\,dz = L\sum_{k} \frac{a_k}{k+1} \;\approx\; \sum_i A(z_i)\,\Delta z`}
        why={<>É a própria definição da integral: fatiar o sólido, somar área × espessura e fazer a espessura tender a zero. O resultado é comparado com o volume do contorno desenhado por especialistas, que é o nosso gabarito.</>}
      />

      <section className="intro-block outro">
        <h2>Agora veja acontecendo</h2>
        <p>
          Na ferramenta, escolha um paciente, navegue pelas fatias e passe o mouse sobre a imagem. O painel
          <b> Cálculo ao vivo</b> mostra cada conta desta página feita com os números do pixel, da fatia ou do exame.
        </p>
        <a className="btn" href="#/ferramenta">Testar a ferramenta →</a>
        <p className="source">
          Dados: Lung CT Segmentation Challenge 2017 (LCTSC), The Cancer Imaging Archive, licença CC BY 3.0. Três pacientes, cada um com o contorno dos pulmões feito por especialistas.
        </p>
      </section>
    </div>
  )
}

function Step({ n, title, concept, what, formula, why, figure }: {
  n: number; title: string; concept: string; what: ReactNode; formula: string; why: ReactNode; figure: ReactNode
}) {
  return (
    <section className="intro-step" id={`passo-${n}`}>
      <div className="step-head">
        <span className="n">0{n}</span>
        <div>
          <h2>{title}</h2>
          <div className="concept">{concept}</div>
        </div>
      </div>
      <div className="step-body">
        <div className="step-text">
          <h4>O que fazemos</h4>
          <p>{what}</p>
          <Tex>{formula}</Tex>
          <h4>Por que funciona</h4>
          <p>{why}</p>
          <a className="see" href={`#/ferramenta/${n}`}>Ver esta etapa na ferramenta →</a>
        </div>
        <figure className="step-fig">{figure}</figure>
      </div>
    </section>
  )
}

// ───────────────────────── ilustrações ─────────────────────────
// Perfil sintético de f atravessando a parede do pulmão: uma sigmoide de −850 (pulmão) a 40 HU (tecido).
const LO = -850, HI = 40, K = 22
const sig = (s: number) => LO + (HI - LO) / (1 + Math.exp(-K * (s - 0.5)))
const dsig = (s: number) => { const f = sig(s); return (K * (f - LO) * (HI - f)) / (HI - LO) }
const ink = 'var(--text-primary)', quiet = 'var(--text-secondary)', axis = 'var(--line-strong)'
const blue = 'var(--series-ours)', green = 'var(--series-fit)', orange = 'var(--series-gt)'

function FigTabela() {
  const N = 7, C = 44
  const val = (x: number, y: number) => {
    const b = 3 + (y > 3 ? 1 : 0) - (y < 1 ? 1 : 0) // a borda entorta um pouco
    if (x < b) return -870 + ((x * 37 + y * 53) % 60)
    if (x === b) return -420 + ((x * 13 + y * 29) % 90)
    return 20 + ((x * 23 + y * 41) % 45)
  }
  return (
    <svg viewBox={`0 0 ${N * C + 20} ${N * C + 44}`} className="fig">
      {Array.from({ length: N * N }, (_, k) => {
        const x = k % N, y = (k / N) | 0, v = val(x, y)
        const g = Math.max(0, Math.min(1, (v + 1350) / 1500))
        return (
          <g key={k}>
            <rect x={10 + x * C + 1} y={10 + y * C + 1} width={C - 2} height={C - 2} rx={5} fill={`rgb(${g * 235},${g * 235},${g * 240})`} />
            <text x={10 + x * C + C / 2} y={10 + y * C + C / 2 + 4} textAnchor="middle" className="fig-num" fill={g > 0.55 ? '#0b0d10' : '#eceef1'}>{v}</text>
          </g>
        )
      })}
      <text x={10} y={N * C + 34} className="fig-cap" fill={quiet}>Um pedaço de fatia: cada pixel é um valor de f em HU</text>
    </svg>
  )
}

function FigDerivada() {
  const W = 340, x0 = 40, x1 = W - 10
  const X = (s: number) => x0 + s * (x1 - x0)
  const Yf = (v: number) => 20 + (1 - (v - LO) / (HI - LO)) * 110
  const dMax = dsig(0.5)
  const Yd = (v: number) => 260 - (v / dMax) * 90
  const pts = Array.from({ length: 121 }, (_, k) => k / 120)
  const pf = pts.map((s, k) => `${k ? 'L' : 'M'}${X(s)},${Yf(sig(s))}`).join('')
  const pd = pts.map((s, k) => `${k ? 'L' : 'M'}${X(s)},${Yd(dsig(s))}`).join('')
  return (
    <svg viewBox={`0 0 ${W} 300`} className="fig">
      <text x={x0} y={12} className="fig-lbl" fill={quiet}>f ao atravessar a parede do pulmão (HU)</text>
      <line x1={x0} x2={x1} y1={Yf(LO)} y2={Yf(LO)} stroke={axis} />
      <path d={pf} fill="none" stroke={ink} strokeWidth={2} />
      <text x={X(0.06)} y={Yf(LO) - 8} className="fig-lbl" fill={blue}>pulmão ≈ −850</text>
      <text x={X(0.98)} y={Yf(HI) + 16} textAnchor="end" className="fig-lbl" fill={quiet}>tecido ≈ 40</text>
      <text x={x0} y={158} className="fig-lbl" fill={quiet}>|df/ds|: a derivada ao longo do caminho (HU/mm)</text>
      <line x1={x0} x2={x1} y1={Yd(0)} y2={Yd(0)} stroke={axis} />
      <path d={`${pd}L${X(1)},${Yd(0)}L${X(0)},${Yd(0)}Z`} fill={green} opacity={0.15} />
      <path d={pd} fill="none" stroke={green} strokeWidth={2} />
      <line x1={X(0.5)} x2={X(0.5)} y1={Yf(HI) - 4} y2={Yd(0)} stroke={orange} strokeDasharray="4 4" />
      <text x={X(0.5) + 6} y={Yd(dMax) + 4} className="fig-lbl" fill={orange}>borda: derivada máxima</text>
      <text x={X(0.12)} y={Yd(0) - 6} className="fig-lbl" fill={quiet}>≈ 0</text>
      <text x={X(0.88)} y={Yd(0) - 6} className="fig-lbl" fill={quiet}>≈ 0</text>
      <text x={W / 2} y={292} textAnchor="middle" className="fig-cap" fill={quiet}>posição ao longo de uma linha que cruza a borda →</text>
    </svg>
  )
}

function FigCurvas() {
  // esquerda: o perfil com três níveis c; direita: |∇f| na curva em função de c (máximo no meio)
  const X = (s: number) => 30 + s * 150
  const Y = (v: number) => 30 + (1 - (v - LO) / (HI - LO)) * 160
  const pts = Array.from({ length: 101 }, (_, k) => k / 100)
  const pf = pts.map((s, k) => `${k ? 'L' : 'M'}${X(s)},${Y(sig(s))}`).join('')
  const sOf = (c: number) => 0.5 - Math.log((HI - LO) / (c - LO) - 1) / K
  const levels = [{ c: -780, col: quiet }, { c: (LO + HI) / 2, col: orange }, { c: -40, col: quiet }]
  const gAt = (c: number) => (K * (c - LO) * (HI - c)) / (HI - LO)
  const gMax = gAt((LO + HI) / 2)
  const cs = Array.from({ length: 81 }, (_, k) => LO + 5 + (k / 80) * (HI - LO - 10))
  const RX = (c: number) => 220 + ((c - LO) / (HI - LO)) * 120
  const RY = (g: number) => 190 - (g / gMax) * 140
  const pg = cs.map((c, k) => `${k ? 'L' : 'M'}${RX(c)},${RY(gAt(c))}`).join('')
  return (
    <svg viewBox="0 0 360 262" className="fig">
      <text x={30} y={16} className="fig-lbl" fill={quiet}>f e três níveis c</text>
      <path d={pf} fill="none" stroke={ink} strokeWidth={2} />
      {levels.map(({ c, col }) => {
        const s = sOf(c)
        return (
          <g key={c}>
            <line x1={X(0)} x2={X(1)} y1={Y(c)} y2={Y(c)} stroke={col} strokeDasharray="4 4" />
            <circle cx={X(s)} cy={Y(c)} r={4} fill={col} />
          </g>
        )
      })}
      <text x={X(0.5) + 8} y={Y((LO + HI) / 2) + 16} className="fig-lbl" fill={orange}>c*</text>
      <text x={30} y={252} className="fig-cap" fill={quiet}>c*: o nível que corta a borda onde ela é mais íngreme</text>
      <text x={220} y={16} className="fig-lbl" fill={quiet}>‖∇f‖ médio na curva</text>
      <line x1={220} x2={340} y1={RY(0)} y2={RY(0)} stroke={axis} />
      <path d={pg} fill="none" stroke={green} strokeWidth={2} />
      <circle cx={RX((LO + HI) / 2)} cy={RY(gMax)} r={5} fill={orange} />
      <text x={RX((LO + HI) / 2)} y={RY(gMax) - 10} textAnchor="middle" className="fig-lbl" fill={orange}>máximo → c*</text>
      <text x={220} y={208} className="fig-lbl" fill={quiet}>−850</text>
      <text x={340} y={208} textAnchor="end" className="fig-lbl" fill={quiet}>40</text>
      <text x={280} y={226} textAnchor="middle" className="fig-cap" fill={quiet}>c (HU)</text>
    </svg>
  )
}

// Perfil de área sintético para as figuras 4 e 5
const areaOf = (t: number) => 320 * Math.pow(Math.sin(Math.PI * t), 1.25) * (0.75 + 0.45 * t)
const noisy = (t: number, k: number) => areaOf(t) * (1 + 0.06 * Math.sin(k * 2.7) + 0.04 * Math.cos(k * 5.3))

function FigAjuste() {
  const X = (t: number) => 30 + t * 300
  const Y = (a: number) => 200 - (a / 400) * 170
  const n = 22
  const pts = Array.from({ length: n }, (_, k) => (k + 0.5) / n)
  const curve = Array.from({ length: 101 }, (_, k) => k / 100).map((t, k) => `${k ? 'L' : 'M'}${X(t)},${Y(areaOf(t))}`).join('')
  return (
    <svg viewBox="0 0 360 240" className="fig">
      <text x={30} y={16} className="fig-lbl" fill={quiet}>A(z): área de cada fatia (cm²)</text>
      <line x1={X(0)} x2={X(1)} y1={Y(0)} y2={Y(0)} stroke={axis} />
      {pts.map((t, k) => <circle key={k} cx={X(t)} cy={Y(noisy(t, k))} r={3.5} fill={blue} />)}
      <path d={curve} fill="none" stroke={green} strokeWidth={2.2} />
      {[0, 1].map((t) => (
        <g key={t}>
          <circle cx={X(t)} cy={Y(0)} r={6} fill="none" stroke={orange} strokeWidth={2} />
        </g>
      ))}
      <text x={X(0) + 4} y={Y(0) + 22} className="fig-lbl" fill={orange}>Â(z<tspan fontSize={9} dy={3}>0</tspan><tspan dy={-3}>) = 0</tspan></text>
      <text x={X(1) - 4} y={Y(0) + 22} textAnchor="end" className="fig-lbl" fill={orange}>Â(z<tspan fontSize={9} dy={3}>f</tspan><tspan dy={-3}>) = 0</tspan></text>
      <text x={X(0.62)} y={Y(380)} className="fig-lbl" fill={green}>polinômio que minimiza E</text>
      <text x={X(0.08)} y={Y(330)} className="fig-lbl" fill={blue}>● medidas</text>
    </svg>
  )
}

function FigVolume() {
  const X = (t: number) => 30 + t * 300
  const Y = (a: number) => 200 - (a / 400) * 170
  const n = 16
  const curvePts = Array.from({ length: 101 }, (_, k) => k / 100)
  const curve = curvePts.map((t, k) => `${k ? 'L' : 'M'}${X(t)},${Y(areaOf(t))}`).join('')
  return (
    <svg viewBox="0 0 360 240" className="fig">
      <text x={30} y={16} className="fig-lbl" fill={quiet}>V = área sob A(z)</text>
      {Array.from({ length: n }, (_, k) => {
        const t0 = k / n, t1 = (k + 1) / n, a = areaOf((t0 + t1) / 2)
        return <rect key={k} x={X(t0) + 0.5} y={Y(a)} width={X(t1) - X(t0) - 1} height={Y(0) - Y(a)} fill={blue} opacity={0.22} stroke={blue} strokeOpacity={0.5} />
      })}
      <path d={`${curve}L${X(1)},${Y(0)}L${X(0)},${Y(0)}Z`} fill={green} opacity={0.12} />
      <path d={curve} fill="none" stroke={green} strokeWidth={2.2} />
      <line x1={X(0)} x2={X(1)} y1={Y(0)} y2={Y(0)} stroke={axis} />
      <text x={X(0.5)} y={Y(0) + 20} textAnchor="middle" className="fig-lbl" fill={quiet}>cada barra: A(zᵢ) · Δz (Riemann)</text>
      <text x={X(0.5)} y={Y(0) + 36} textAnchor="middle" className="fig-lbl" fill={green}>a curva: ∫ A(z) dz exata</text>
    </svg>
  )
}
