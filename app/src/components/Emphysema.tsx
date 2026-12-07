import { useMemo } from 'react'
import { HIST_HI, HIST_LO, LAA_REF, laaRange } from '../lib/emphysema'
import type { ExamSummary } from '../lib/types'
import { fmt, useWidth } from '../lib/ui'
import Tex, { tn } from './Tex'

const EMPH = '#ff7a3c' // cor do enfisema (≤ limiar)

// ───────────────────────── histograma do exame ─────────────────────────

const H = 190
const M = { l: 12, r: 12, t: 26, b: 30 }
const BIN = 5 // HU por barra no desenho

/** Quantos voxels do pulmão têm cada densidade. A área laranja (f ≤ T) é o enfisema. */
export function EmphysemaChart({ summary, t, onT }: { summary: ExamSummary; t: number; onT: (t: number) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const W = Math.max(width, 220)
  const { hist } = summary.emphysema

  // Agrupa de 5 em 5 HU, ignorando as pontas (que acumulam o que sai da faixa)
  const bars = useMemo(() => {
    const out: { lo: number; n: number }[] = []
    for (let lo = HIST_LO + 1; lo + BIN <= HIST_HI; lo += BIN) {
      let n = 0
      for (let k = 0; k < BIN; k++) n += hist[lo + k - HIST_LO]
      out.push({ lo, n })
    }
    return out
  }, [hist])
  const yMax = Math.max(...bars.map((b) => b.n)) * 1.08
  const peak = bars.reduce((a, b) => (b.n > a.n ? b : a), bars[0])
  const x = (v: number) => M.l + ((v - HIST_LO) / (HIST_HI - HIST_LO)) * (W - M.l - M.r)
  const y = (n: number) => M.t + (1 - n / yMax) * (H - M.t - M.b)
  const bw = Math.max(1, x(HIST_LO + BIN) - x(HIST_LO) - 0.6)

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.buttons !== 1 && e.pointerType === 'mouse') return
    const r = e.currentTarget.getBoundingClientRect()
    const v = HIST_LO + ((e.clientX - r.left - M.l) / (W - M.l - M.r)) * (HIST_HI - HIST_LO)
    onT(Math.max(-1000, Math.min(-900, Math.round(v / 5) * 5)))
  }

  return (
    <div ref={ref}>
      <svg className="chart" width={W} height={H} onPointerDown={onMove} onPointerMove={onMove} style={{ cursor: 'ew-resize', touchAction: 'none' }}>
        <text x={M.l} y={12}>voxels do pulmão por densidade</text>
        {bars.map((b) => (
          <rect key={b.lo} x={x(b.lo) + 0.3} y={y(b.n)} width={bw} height={y(0) - y(b.n)}
            fill={b.lo + BIN - 1 <= t ? EMPH : 'var(--series-ours)'} opacity={b.lo + BIN - 1 <= t ? 0.95 : 0.55} />
        ))}
        <line className="axis" x1={M.l} x2={W - M.r} y1={y(0)} y2={y(0)} />
        <line x1={x(t)} x2={x(t)} y1={M.t - 6} y2={y(0)} stroke={EMPH} strokeWidth={1.5} strokeDasharray="4 3" />
        <text x={x(t) + 5} y={M.t + 4} style={{ fill: EMPH, fontWeight: 600 }}>T = {t}</text>
        <text x={x(peak.lo)} y={y(peak.n) - 6} textAnchor="middle">pico ≈ {peak.lo + 2} HU</text>
        {[-1000, -900, -800, -700, -600].map((v) => (
          <text key={v} x={x(v)} y={H - 12} textAnchor="middle">{v}</text>
        ))}
        <text x={W - M.r} y={H} textAnchor="end">f · HU</text>
        <text x={M.l} y={H} style={{ fill: EMPH }}>← ar puro</text>
      </svg>
    </div>
  )
}

// ───────────────────────── a conta ─────────────────────────

export function CalcEnfisema({ summary, t }: { summary: ExamSummary; t: number }) {
  const e = summary.emphysema
  const all = laaRange(e, t)
  const dV = e.voxelMm3
  const lungMl = (all.lung * dV) / 1000
  const lowMl = (all.low * dV) / 1000

  // Terços do pulmão, de cima (ápice) para baixo (base). Índice maior = fatia mais alta.
  const thirds = useMemo(() => {
    const nz = e.sliceLung.map((n, i) => (n > 0 ? i : -1)).filter((i) => i >= 0)
    const a = nz[0] ?? 0, b = (nz.at(-1) ?? 0) + 1, s = (b - a) / 3
    return [
      { label: 'Superior', ...laaRange(e, t, Math.round(a + 2 * s), b) },
      { label: 'Médio', ...laaRange(e, t, Math.round(a + s), Math.round(a + 2 * s)) },
      { label: 'Inferior', ...laaRange(e, t, a, Math.round(a + s)) },
    ]
  }, [e, t])
  const maxPct = Math.max(LAA_REF * 1.6, ...thirds.map((x) => x.pct))
  const above = all.pct >= LAA_REF

  return (
    <>
      <p><b>Por que "ar demais"?</b> O pulmão saudável é uma esponja: ar (−1000 HU) com paredes finas de tecido
        (~0 HU), e a mistura dá em torno de −850 HU. No enfisema as paredes dos alvéolos se rompem, sobra ar
        e a densidade desce para perto de −1000.</p>
      <p><b>A medida</b> é a fração do pulmão abaixo do limiar T. É uma razão de dois volumes, e cada um sai como na
        etapa 4: a área em cada fatia, integrada ao longo de z. A região f ≤ T é limitada pela <b>superfície de
        nível</b> f(x, y, z) = T.</p>
      <Tex>{String.raw`\%\text{LAA} = \frac{V_{\le T}}{V_P} = \frac{\int A_{\le T}(z)\,dz}{\int A_P(z)\,dz}
        \approx \frac{\sum_i A_{\le T}(z_i)\,\Delta z}{\sum_i A_P(z_i)\,\Delta z}`}</Tex>
      <p className="calc-hint">A<sub>≤T</sub>(z) é a área dos pixels da fatia com f ≤ T, dentro do pulmão: número de pixels × Δx Δy.</p>
      <Tex>{String.raw`\begin{aligned}
        \Delta x\,\Delta y\,\Delta z &= ${tn(summary.dx, 3)} \cdot ${tn(summary.dy, 3)} \cdot ${tn(summary.dz, 1)} = ${tn(dV, 2)}\ \text{mm}^3 \\[2pt]
        \%\text{LAA} &= \frac{${tn(all.low, 0)} \cdot ${tn(dV, 2)}}{${tn(all.lung, 0)} \cdot ${tn(dV, 2)}}
          = \frac{${tn(lowMl, 0)}\ \text{mL}}{${tn(lungMl, 0)}\ \text{mL}} = \mathbf{${tn(all.pct, 1)}\%}
      \end{aligned}`}</Tex>

      <p><b>Onde está</b>, por terço do pulmão:</p>
      <div className="thirds">
        {thirds.map((x) => (
          <div key={x.label}>
            <span>{x.label}</span>
            <div className="bar"><i style={{ width: `${(x.pct / maxPct) * 100}%` }} />
              <em style={{ left: `${(LAA_REF / maxPct) * 100}%` }} /></div>
            <b className="mono">{fmt(x.pct, 1)}%</b>
          </div>
        ))}
      </div>
      <p className="calc-hint">O traço vertical marca {LAA_REF}%. Enfisema de fumante costuma começar nos lobos superiores.</p>

      <div className={`verdict${above ? ' warn' : ''}`}>
        {t !== -950 ? (
          <>Com T = {t} HU a referência muda: o valor clínico usual é medido em −950 HU.</>
        ) : above ? (
          <>{fmt(all.pct, 1)}% passa da faixa de ~{LAA_REF}% que estudos como o COPDGene costumam ler como enfisema.</>
        ) : (
          <>{fmt(all.pct, 1)}% fica abaixo dos ~{LAA_REF}% que estudos como o COPDGene costumam ler como enfisema.</>
        )}
      </div>
      <p className="calc-hint">Não é diagnóstico: a DPOC se diagnostica por espirometria. A TC mede quanto e onde.
        A traqueia e os brônquios principais (ar puro, em branco na imagem) ficam fora da conta. Limitações: brônquios
        menores ainda entram, e o ruído da imagem também empurra alguns voxels para baixo de −950.</p>
    </>
  )
}
