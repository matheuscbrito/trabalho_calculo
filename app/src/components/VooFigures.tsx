import { useMemo, useState } from 'react'
import { fmt } from '../lib/ui'

// Figuras do voo na página inicial: um corte esquemático do pulmão com bolsões de enfisema e a curva
// r(t) que a câmera percorre. É a mesma ideia de lib/flight.ts, em duas dimensões.

type P = [number, number]
const EMPH = '#ff7a3c'

// Pulmões (esquema), do ponto de vista de quem olha o paciente de frente
const LUNG_R = 'M214,112 C150,112 96,190 86,290 C79,360 110,410 170,405 C214,400 234,372 237,322 L239,152 C239,127 229,112 214,112 Z'
const LUNG_L = 'M306,112 C370,112 424,190 434,290 C441,360 410,410 350,405 C306,400 286,372 283,322 L281,152 C281,127 291,112 306,112 Z'
const AIRWAY = 'M260,28 V122 M260,122 Q236,146 210,168 M260,122 Q284,146 310,168'

const BUBBLES: { c: P; r: number }[] = [
  { c: [158, 196], r: 15 },
  { c: [124, 322], r: 11 },
  { c: [196, 300], r: 8 },
  { c: [334, 352], r: 9 },
  { c: [392, 296], r: 17 },
  { c: [358, 184], r: 12 },
]

/** Pontos de parada: um pouco antes de cada bolsão, como o voo do app (a câmera para perto, não dentro). */
const STOPS: P[] = [[260, 64], [176, 214], [134, 306], [206, 318], [326, 334], [374, 288], [346, 196], [260, 64]]

/** Catmull–Rom → cúbicas de Bézier: r e r′ contínuos nas emendas. */
function segments(pts: P[]) {
  const out: [P, P, P, P][] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)]
    const c1: P = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2: P = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    out.push([p1, c1, c2, p2])
  }
  return out
}
const SEGS = segments(STOPS)
const PATH = SEGS.map(([a, b, c, d], i) => `${i ? '' : `M${a[0]},${a[1]}`}C${b[0].toFixed(1)},${b[1].toFixed(1)} ${c[0].toFixed(1)},${c[1].toFixed(1)} ${d[0]},${d[1]}`).join('')

/** r(t) e r′(t) com t ∈ [0, 1] no caminho inteiro (cada trecho é um pedaço de t). */
function at(t: number) {
  const n = SEGS.length
  const x = Math.min(n - 1e-9, Math.max(0, t * n))
  const i = Math.floor(x), u = x - i
  const [a, b, c, d] = SEGS[i]
  const v = 1 - u
  const r: P = [0, 1].map((k) => v * v * v * a[k] + 3 * v * v * u * b[k] + 3 * v * u * u * c[k] + u * u * u * d[k]) as P
  const dr: P = [0, 1].map((k) => n * (3 * v * v * (b[k] - a[k]) + 6 * v * u * (c[k] - b[k]) + 3 * u * u * (d[k] - c[k]))) as P
  return { r, dr, seg: i }
}

const MM = 0.62 // mm por unidade do desenho (pulmão de ~27 cm de largura)

function Lungs() {
  return (
    <>
      <defs>
        <radialGradient id="bub" cx="40%" cy="35%" r="70%">
          <stop offset="0" stopColor="#ffc4a3" />
          <stop offset="0.55" stopColor={EMPH} />
          <stop offset="1" stopColor="#b4421a" />
        </radialGradient>
        <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6" /></filter>
      </defs>
      <path d={LUNG_R} fill="rgba(51, 140, 237, 0.07)" stroke="rgba(51, 140, 237, 0.55)" strokeWidth={1.5} />
      <path d={LUNG_L} fill="rgba(51, 140, 237, 0.07)" stroke="rgba(51, 140, 237, 0.55)" strokeWidth={1.5} />
      <path d={AIRWAY} fill="none" stroke="#e6dfcf" strokeOpacity={0.45} strokeWidth={7} strokeLinecap="round" />
      {BUBBLES.map((b, i) => (
        <g key={i}>
          <circle cx={b.c[0]} cy={b.c[1]} r={b.r * 1.2} fill={EMPH} opacity={0.35} filter="url(#glow)" />
          <circle cx={b.c[0]} cy={b.c[1]} r={b.r} fill="url(#bub)" />
        </g>
      ))}
    </>
  )
}

/** Ilustração do topo: a câmera percorrendo os bolsões, com a seta da velocidade r′(t). */
export function HeroLung() {
  const reduce = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, [])
  return (
    <svg viewBox="40 20 440 410" className="hero-lung" role="img" aria-label="Pulmão esquemático com bolsões de enfisema e a curva da câmera">
      <Lungs />
      <path d={PATH} fill="none" stroke="var(--series-ours)" strokeWidth={1.6} strokeDasharray="5 6" opacity={0.9} />
      <text x={268} y={78} className="fig-lbl" fill="var(--series-ours)">r(t)</text>
      <g>
        <line x1={0} y1={0} x2={34} y2={0} stroke="#fff" strokeWidth={2} />
        <path d="M34,-5 L44,0 L34,5 Z" fill="#fff" />
        <circle r={6} fill="var(--series-ours)" stroke="#fff" strokeWidth={2} />
        {reduce
          ? <animateMotion dur="1s" fill="freeze" keyPoints="0.12;0.12" keyTimes="0;1" rotate="auto" path={PATH} />
          : <animateMotion dur="16s" repeatCount="indefinite" rotate="auto" path={PATH} />}
      </g>
    </svg>
  )
}

/** Etapa 06: arraste t e veja r(t), a velocidade r′(t) e o comprimento de arco s(t). */
export function FigVoo() {
  const [t, setT] = useState(0.2)
  const { r, dr, seg } = at(t)
  const speed = Math.hypot(dr[0], dr[1])

  // comprimento de arco por soma de Riemann de ‖r′‖ (a mesma integral do app)
  const { sAt, L } = useMemo(() => {
    const N = 600
    const cum = [0]
    for (let k = 1; k <= N; k++) {
      const m = at((k - 0.5) / N).dr
      cum.push(cum[k - 1] + Math.hypot(m[0], m[1]) / N)
    }
    return { sAt: (x: number) => cum[Math.round(x * N)], L: cum[N] }
  }, [])
  const s = sAt(t)
  const arrow = 0.11 // a seta é r′ em escala, para caber no desenho
  const tip: P = [r[0] + dr[0] * arrow, r[1] + dr[1] * arrow]
  const traveled = useMemo(() => {
    const pts: string[] = []
    for (let k = 0; k <= 200; k++) { const p = at((k / 200) * t).r; pts.push(`${k ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`) }
    return pts.join('')
  }, [t])
  const ang = Math.atan2(dr[1], dr[0])

  return (
    <div className="fig-box">
      <svg viewBox="40 20 440 410" className="fig">
        <Lungs />
        <path d={PATH} fill="none" stroke="var(--series-ours)" strokeWidth={1.4} strokeDasharray="4 6" opacity={0.45} />
        <path d={traveled} fill="none" stroke="var(--series-ours)" strokeWidth={2.6} />
        <line x1={r[0]} y1={r[1]} x2={tip[0]} y2={tip[1]} stroke="#fff" strokeWidth={2} />
        <path d="M0,-5 L10,0 L0,5 Z" fill="#fff" transform={`translate(${tip[0]},${tip[1]}) rotate(${(ang * 180) / Math.PI})`} />
        <text x={tip[0] + 8} y={tip[1] - 6} className="fig-lbl" fill="#fff">r′(t)</text>
        <circle cx={r[0]} cy={r[1]} r={6.5} fill="var(--series-ours)" stroke="#fff" strokeWidth={2} />
      </svg>
      <div className="slider">
        <span>t</span>
        <input type="range" min={0} max={1} step={0.002} value={t} onChange={(e) => setT(Number(e.target.value))} />
        <span className="val">{fmt(t, 2)}</span>
      </div>
      <div className="fig-read">
        <span>trecho <b>{seg + 1}</b> de {SEGS.length}</span>
        <span>‖r′(t)‖ = <b>{fmt(speed * MM, 0)}</b> mm por unidade de t</span>
        <span>s(t) = <b>{fmt(s * MM, 0)}</b> de {fmt(L * MM, 0)} mm</span>
      </div>
      <div className="fig-hint">Nas curvas apertadas ‖r′‖ muda; o app usa s(t) para a câmera andar com velocidade constante.</div>
    </div>
  )
}
