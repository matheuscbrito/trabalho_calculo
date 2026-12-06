import { useMemo } from 'react'
import { evalPoly, type Fit } from '../lib/pipeline'
import type { ExamSummary, SliceData } from '../lib/types'
import { fmt } from '../lib/ui'
import Tex, { tn } from './Tex'

export interface Probe { x: number; y: number }

interface Props {
  step: number
  summary: ExamSummary
  data: SliceData | null
  probe: Probe | null
  pinned: boolean
  cLevel: number
  fit: Fit
  fitVolume: number // L
  sliceIndex: number
}

/**
 * "Cálculo ao vivo": a conta de cada etapa feita com os números de verdade
 * do pixel (etapas 1–3), da fatia (etapa 4) ou do exame inteiro (etapa 5).
 */
export default function CalcCard(props: Props) {
  const { step, summary, data, probe, pinned, sliceIndex } = props
  const aside =
    step <= 2 ? (probe ? `pixel (${probe.x}, ${probe.y}) · ${pinned ? 'fixado' : 'segue o mouse'}` : '')
      : step === 3 ? `fatia ${sliceIndex + 1}` : 'exame inteiro'

  return (
    <div className="card calc-card">
      <div className="card-title">
        <h3>Cálculo ao vivo</h3>
        <span className="aside">{aside}</span>
      </div>
      <div className="panel" key={step}>
        {!data || !probe ? (
          <p className="muted">Carregando a fatia…</p>
        ) : (
          <>
            {step <= 3 && <NeighborGrid {...props} data={data} probe={probe} />}
            {step === 0 && <CalcLeitura summary={summary} data={data} probe={probe} />}
            {step === 1 && <CalcGradiente summary={summary} data={data} probe={probe} />}
            {step === 2 && <CalcCurva summary={summary} data={data} probe={probe} cLevel={props.cLevel} />}
            {step === 3 && <CalcAjuste summary={summary} fit={props.fit} sliceIndex={sliceIndex} />}
            {step === 4 && <CalcVolume summary={summary} fit={props.fit} fitVolume={props.fitVolume} />}
          </>
        )}
        {step <= 2 && <div className="calc-hint">Passe o mouse na fatia para escolher o pixel. Clique para fixar ou soltar.</div>}
      </div>
    </div>
  )
}

// ───────────────────────── utilidades ─────────────────────────

const at = (d: SliceData, cols: number, rows: number, x: number, y: number) =>
  d.hu[Math.max(0, Math.min(rows - 1, y)) * cols + Math.max(0, Math.min(cols - 1, x))]

/** Derivadas parciais por diferenças centrais, exatamente como em pipeline.ts. */
export function partials(d: SliceData, s: ExamSummary, p: Probe) {
  const f = (x: number, y: number) => at(d, s.cols, s.rows, x, y)
  const right = f(p.x + 1, p.y), left = f(p.x - 1, p.y)
  const down = f(p.x, p.y + 1), up = f(p.x, p.y - 1)
  const fx = (right - left) / (2 * s.dx)
  const fy = (down - up) / (2 * s.dy)
  return { v: f(p.x, p.y), right, left, down, up, fx, fy, g: Math.hypot(fx, fy) }
}

function tissue(v: number) {
  if (v <= -900) return 'ar (fora do corpo ou na traqueia)'
  if (v <= -500) return 'pulmão: tecido cheio de ar'
  if (v <= -150) return 'transição: borda do pulmão ou vaso pequeno'
  if (v <= -30) return 'gordura'
  if (v <= 120) return 'tecido mole, músculo ou sangue'
  if (v <= 400) return 'tecido denso ou contraste'
  return 'osso'
}

// ───────────────────── vizinhança 5×5 do pixel ─────────────────────

const R = 2 // raio da vizinhança
const CELL = 46

export function NeighborGrid({ step, summary, data, probe, cLevel }: Props & { data: SliceData; probe: Probe }) {
  const { cols, rows } = summary
  const size = (2 * R + 1) * CELL
  const cells: { i: number; j: number; v: number; inMask: boolean }[] = []
  for (let j = -R; j <= R; j++) {
    for (let i = -R; i <= R; i++) {
      const x = Math.max(0, Math.min(cols - 1, probe.x + i))
      const y = Math.max(0, Math.min(rows - 1, probe.y + j))
      cells.push({ i, j, v: data.hu[y * cols + x], inMask: data.mask[y * cols + x] === 1 })
    }
  }
  const inside = (v: number) => v < cLevel
  const cellAt = (i: number, j: number) => cells[(j + R) * (2 * R + 1) + (i + R)]
  // pedaços da curva de nível: arestas entre vizinhos de lados opostos de c
  const edges: [number, number, number, number][] = []
  if (step === 2) {
    for (let j = -R; j <= R; j++) {
      for (let i = -R; i <= R; i++) {
        const a = inside(cellAt(i, j).v)
        if (i < R && a !== inside(cellAt(i + 1, j).v)) edges.push([i + 1, j, i + 1, j + 1])
        if (j < R && a !== inside(cellAt(i, j + 1).v)) edges.push([i, j + 1, i + 1, j + 1])
      }
    }
  }
  const px = (i: number) => (i + R) * CELL
  const role = (i: number, j: number) =>
    step !== 1 ? null : (i === 1 || i === -1) && j === 0 ? 'x' : i === 0 && (j === 1 || j === -1) ? 'y' : null

  return (
    <div className="neighbor">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="neighbor-grid">
        {cells.map(({ i, j, v, inMask }) => {
          const g = Math.max(0, Math.min(1, (v + 1350) / 1500))
          const light = g > 0.55
          const r = role(i, j)
          const tint = (step === 2 && inside(v)) || (step === 3 && inMask)
          return (
            <g key={`${i},${j}`}>
              <rect x={px(i) + 1} y={px(j) + 1} width={CELL - 2} height={CELL - 2} rx={5}
                fill={`rgb(${g * 235},${g * 235},${g * 240})`} />
              {tint && <rect x={px(i) + 1} y={px(j) + 1} width={CELL - 2} height={CELL - 2} rx={5} fill="var(--series-ours)" opacity={0.42} />}
              {r && <rect x={px(i) + 2.5} y={px(j) + 2.5} width={CELL - 5} height={CELL - 5} rx={4} fill="none"
                stroke={r === 'x' ? 'var(--series-ours)' : 'var(--series-fit)'} strokeWidth={3} />}
              <text x={px(i) + CELL / 2} y={px(j) + CELL / 2 + 4} textAnchor="middle"
                className="cell-val" fill={light && !tint ? '#0b0d10' : '#eceef1'}>{v}</text>
            </g>
          )
        })}
        {edges.map(([x1, y1, x2, y2], k) => (
          <line key={k} x1={px(x1 - 0)} y1={px(y1)} x2={px(x2)} y2={px(y2)} stroke="#9dd0ff" strokeWidth={3} strokeLinecap="round" />
        ))}
        <rect x={px(0) + 1} y={px(0) + 1} width={CELL - 2} height={CELL - 2} rx={5} fill="none" stroke="#fff" strokeWidth={2} />
      </svg>
      <div className="neighbor-legend">
        {step === 0 && <span>Valores de f em HU ao redor do pixel escolhido (contorno branco). A imagem é uma tabela de números.</span>}
        {step === 1 && (
          <>
            <span><i style={{ background: 'var(--series-ours)' }} />vizinhos usados em ∂f/∂x</span>
            <span><i style={{ background: 'var(--series-fit)' }} />vizinhos usados em ∂f/∂y</span>
          </>
        )}
        {step === 2 && (
          <>
            <span><i style={{ background: 'var(--series-ours)' }} />f &lt; c (lado do pulmão)</span>
            <span><i style={{ background: '#9dd0ff' }} />curva de nível f = c passando entre os pixels</span>
          </>
        )}
        {step === 3 && <span><i style={{ background: 'var(--series-ours)' }} />pixels da máscara: cada um soma Δx·Δy à área</span>}
      </div>
    </div>
  )
}

// ───────────────────────── etapa 1 ─────────────────────────

function CalcLeitura({ summary, data, probe }: { summary: ExamSummary; data: SliceData; probe: Probe }) {
  const { v } = partials(data, summary, probe)
  const [lo, hi] = useMemo(() => {
    let a = Infinity, b = -Infinity
    for (const h of data.hu) { if (h < a) a = h; if (h > b) b = h }
    return [a, b]
  }, [data])
  return (
    <>
      <Tex>{String.raw`f(x_0,y_0) = f(${probe.x},\ ${probe.y}) = ${tn(v, 0)}\ \text{HU}`}</Tex>
      <p className="calc-read">→ {tissue(v)}</p>
      <Tex>{String.raw`\begin{aligned}
        D(f) &= \{0,\dots,${summary.cols - 1}\} \times \{0,\dots,${summary.rows - 1}\} \\
        \text{Im}(f) &= [${tn(lo, 0)},\ ${tn(hi, 0)}]\ \text{HU nesta fatia}
      \end{aligned}`}</Tex>
      <p>Cada pixel mede {fmt(summary.dx, 3)} × {fmt(summary.dy, 3)} mm. Esse tamanho entra nas derivadas e nas áreas das próximas etapas.</p>
    </>
  )
}

// ───────────────────────── etapa 2 ─────────────────────────

export function CalcGradiente({ summary, data, probe }: { summary: ExamSummary; data: SliceData; probe: Probe }) {
  const p = partials(data, summary, probe)
  const dx = tn(summary.dx, 3), dy = tn(summary.dy, 3)
  return (
    <>
      <Tex>{String.raw`\begin{aligned}
        \frac{\partial f}{\partial x} &\approx \frac{f(x_0{+}1,y_0) - f(x_0{-}1,y_0)}{2\,\Delta x}
          = \frac{${tn(p.right, 0)} - ${tn(p.left, 0, true)}}{2 \cdot ${dx}} \\[2pt]
          &= ${tn(p.fx, 1)}\ \text{HU/mm} \\[8pt]
        \frac{\partial f}{\partial y} &\approx \frac{f(x_0,y_0{+}1) - f(x_0,y_0{-}1)}{2\,\Delta y}
          = \frac{${tn(p.down, 0)} - ${tn(p.up, 0, true)}}{2 \cdot ${dy}} \\[2pt]
          &= ${tn(p.fy, 1)}\ \text{HU/mm} \\[8pt]
        \|\nabla f\| &= \sqrt{(${tn(p.fx, 1)})^2 + (${tn(p.fy, 1)})^2} \\[2pt]
          &= \mathbf{${tn(p.g, 1)}}\ \text{HU/mm}
      \end{aligned}`}</Tex>
      <p className="calc-read">
        {p.g > 120
          ? '→ valor alto: f muda rápido aqui, então este pixel está numa borda. A seta na fatia mostra ∇f, que aponta para onde f cresce.'
          : p.g > 40
            ? '→ valor médio: alguma variação, como um vaso ou uma borda suave.'
            : '→ valor baixo: região homogênea, sem borda. Leve o mouse até a parede do pulmão.'}
      </p>
    </>
  )
}

// ───────────────────────── etapa 3 ─────────────────────────

export function CalcCurva({ summary, data, probe, cLevel }: { summary: ExamSummary; data: SliceData; probe: Probe; cLevel: number }) {
  const p = partials(data, summary, probe)
  const cStar = summary.threshold.cStar
  if (p.g < 1) {
    return (
      <>
        <Tex>{String.raw`f(x_0,y_0) = ${tn(p.v, 0)} ${p.v < cLevel ? '<' : '\\ge'} c = ${tn(cLevel, 0)}`}</Tex>
        <p className="calc-read">→ aqui ∇f ≈ 0: não há borda nem direção normal. Leve o mouse até a parede do pulmão.</p>
      </>
    )
  }
  const nx = p.fx / p.g, ny = p.fy / p.g
  return (
    <>
      <Tex>{String.raw`f(x_0,y_0) = ${tn(p.v, 0)}\ ${p.v < cLevel ? '<' : '\\ge'}\ c = ${tn(cLevel, 0)}`}</Tex>
      <p className="calc-read">→ o pixel está {p.v < cLevel ? 'dentro' : 'fora'} da região {'{'}f &lt; c{'}'}{p.v < cLevel ? ', candidato a pulmão' : ''}.</p>
      <Tex>{String.raw`\begin{aligned}
        \mathbf{n} &= \frac{\nabla f}{\|\nabla f\|} = (${tn(nx, 2)},\ ${tn(ny, 2)}) \\[2pt]
        D_{\mathbf{n}} f &= \nabla f \cdot \mathbf{n} = ${tn(p.fx, 1)}\cdot${tn(nx, 2, true)} + ${tn(p.fy, 1, true)}\cdot${tn(ny, 2, true)} \\[2pt]
          &= \mathbf{${tn(p.g, 1)}}\ \text{HU/mm} = \|\nabla f\| \\[6pt]
        D_{\mathbf{t}} f &= \nabla f \cdot \mathbf{t} = 0 \quad \text{com } \mathbf{t} = (${tn(-ny, 2)},\ ${tn(nx, 2)})
      \end{aligned}`}</Tex>
      <p>
        Na direção normal à curva de nível (n, seta sólida), f varia o máximo possível: {fmt(p.g, 1)} HU/mm. Ao longo da curva (t, tracejado), não varia.
        Por isso escolhemos o c cuja curva tem o maior ‖∇f‖ médio: c* = {cStar} HU.
      </p>
    </>
  )
}

// ───────────────────────── etapa 4 ─────────────────────────

/** Polinômio com os coeficientes numéricos (em cm²) para o LaTeX. */
function polyTex(coef: number[], variable: string) {
  const terms = coef
    .map((a, k) => {
      const c = a / 100
      const sign = k === 0 ? (c < 0 ? '-' : '') : c < 0 ? ' - ' : ' + '
      const mag = tn(Math.abs(c), 1)
      const term = k === 0 ? '' : k === 1 ? variable : `${variable}^{${k}}`
      if (k === 0 && Math.abs(c) < 0.05) return '' // A(0) = 0 força a₀ = 0
      return `${sign}${mag}${term ? '\\,' + term : ''}`
    })
    .filter(Boolean)
  const first = terms[0]?.trimStart().replace(/^\+ /, '') ?? '0'
  const rows: string[] = []
  const rest = [first, ...terms.slice(1)]
  for (let i = 0; i < rest.length; i += 3) rows.push(rest.slice(i, i + 3).join(''))
  return rows.map((r, i) => (i === 0 ? `\\hat A(t) &= ${r}` : `&\\quad ${r}`)).join(' \\\\[2pt] ')
}

export function CalcAjuste({ summary, fit, sliceIndex }: { summary: ExamSummary; fit: Fit; sliceIndex: number }) {
  const area = summary.areas[sliceIndex] ?? 0
  const n = Math.round(area / (summary.dx * summary.dy))
  const z = summary.zs[sliceIndex]
  const L = fit.zf - fit.z0
  const t = (z - fit.z0) / L
  const inRange = t >= 0 && t <= 1
  const hat = inRange ? evalPoly(fit.coef, t) : 0
  const E = useMemo(() => {
    let s = 0
    summary.zs.forEach((zi, i) => {
      const ti = (zi - fit.z0) / L
      if (ti >= 0 && ti <= 1) s += ((evalPoly(fit.coef, ti) - summary.areas[i]) / 100) ** 2
    })
    return s
  }, [summary, fit, L])

  return (
    <>
      <p><b>A área desta fatia</b> é a contagem de pixels da máscara vezes a área de um pixel:</p>
      <Tex>{String.raw`A(z_i) = N \cdot \Delta x \cdot \Delta y = ${tn(n, 0)} \cdot ${tn(summary.dx, 3)} \cdot ${tn(summary.dy, 3)} = ${tn(area / 100, 1)}\ \text{cm}^2`}</Tex>
      {inRange ? (
        <>
          <p><b>O polinômio ajustado</b> (grau {fit.degree}, z normalizado em t ∈ [0, 1]):</p>
          <Tex>{String.raw`\begin{aligned} ${polyTex(fit.coef, 't')} \end{aligned}`}</Tex>
          <Tex>{String.raw`\begin{aligned}
            t_i &= \frac{z_i - z_0}{z_f - z_0} = \frac{${tn(z, 1)} - ${tn(fit.z0, 1, true)}}{${tn(L, 1)}} = ${tn(t, 3)} \\[2pt]
            \hat A(t_i) &= ${tn(hat / 100, 1)}\ \text{cm}^2 \\[2pt]
            r_i &= \hat A(t_i) - A(z_i) = ${tn((hat - area) / 100, 1)}\ \text{cm}^2 \\[2pt]
            E &= \sum_i r_i^2 = ${tn(E, 0)}\ \text{cm}^4
          \end{aligned}`}</Tex>
          <p>E é o menor erro possível entre todos os polinômios de grau {fit.degree} com Â(0) = Â(1) = 0. Os multiplicadores que saem do sistema de Lagrange:</p>
          <Tex>{String.raw`\lambda_1 = ${tn(fit.lambdas[0] / 1e4, 1)} \qquad \lambda_2 = ${tn(fit.lambdas[1] / 1e4, 1)} \qquad (\times 10^4)`}</Tex>
        </>
      ) : (
        <p className="calc-read">→ esta fatia está fora do pulmão (fora de [z₀, z_f]). Navegue até uma fatia com pulmão.</p>
      )}
    </>
  )
}

// ───────────────────────── etapa 5 ─────────────────────────

export function CalcVolume({ summary, fit, fitVolume }: { summary: ExamSummary; fit: Fit; fitVolume: number }) {
  const Lcm = (fit.zf - fit.z0) / 10
  const fr = fit.coef
    .map((a, k) => ({ a: a / 100, k }))
    .filter(({ a, k }) => !(k === 0 && Math.abs(a) < 0.05)) // a₀ = 0 pela restrição A(0) = 0
    .map(({ a, k }, i) => `${a < 0 ? '-' : i ? '+' : ''}\\frac{${tn(Math.abs(a), 1)}}{${k + 1}}`)
  const terms = Array.from({ length: Math.ceil(fr.length / 3) }, (_, i) => fr.slice(3 * i, 3 * i + 3).join(' '))
    .join(' \\\\[4pt] &\\qquad ')
  const sumTerms = fit.coef.reduce((s, a, k) => s + a / 100 / (k + 1), 0)
  const sumA = summary.areas.reduce((s, a) => s + a, 0) / 100
  const dzcm = summary.dz / 10
  const gt = summary.volumes.gabarito
  const err = ((fitVolume - gt) / gt) * 100
  return (
    <>
      <p><b>Integral exata do polinômio</b>, termo a termo (a<sub>k</sub> em cm², L = z<sub>f</sub> − z<sub>0</sub>):</p>
      <Tex>{String.raw`\begin{aligned}
        V &= \int_{z_0}^{z_f} A(z)\,dz = L\int_0^1 \sum_k a_k t^k\,dt = L \sum_k \frac{a_k}{k+1} \\[4pt]
          &= ${tn(Lcm, 2)} \cdot \Big[\, ${terms} \,\Big] \\[4pt]
          &= ${tn(Lcm, 2)} \cdot ${tn(sumTerms, 1)} = ${tn(Lcm * sumTerms, 0)}\ \text{cm}^3 = \mathbf{${tn(fitVolume, 2)}\ \text{L}}
      \end{aligned}`}</Tex>
      <p><b>Conferência pela soma de Riemann</b> das fatias:</p>
      <Tex>{String.raw`\sum_i A(z_i)\,\Delta z = ${tn(sumA, 0)}\ \text{cm}^2 \cdot ${tn(dzcm, 2)}\ \text{cm} = ${tn(summary.volumes.riemann, 2)}\ \text{L}`}</Tex>
      <Tex>{String.raw`\text{gabarito} = ${tn(gt, 2)}\ \text{L} \qquad \text{erro} = \frac{${tn(fitVolume, 2)} - ${tn(gt, 2)}}{${tn(gt, 2)}} = ${err > 0 ? '+' : ''}${tn(err, 1)}\%`}</Tex>
    </>
  )
}
