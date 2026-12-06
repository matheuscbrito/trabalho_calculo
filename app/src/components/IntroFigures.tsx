import { useEffect, useMemo, useRef, useState } from 'react'
import { evalPoly, fitConstrained } from '../lib/pipeline'
import { areaOf, N, noisy, useSlice, type Slice } from '../lib/slice'
import { fmt, GRAD_LUT } from '../lib/ui'

// Figuras interativas da página inicial. As duas primeiras usam uma fatia real do paciente 1 (lib/slice.ts).

const W_LO = -1350, W_HI = 150 // janela de pulmão

function paintGray(ctx: CanvasRenderingContext2D, f: Float32Array) {
  const img = new ImageData(N, N)
  for (let i = 0; i < N * N; i++) {
    const g = Math.max(0, Math.min(255, ((f[i] - W_LO) / (W_HI - W_LO)) * 255))
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = g
    img.data[i * 4 + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}

function paintGrad(ctx: CanvasRenderingContext2D, grad: Float32Array) {
  const img = new ImageData(N, N)
  for (let i = 0; i < N * N; i++) {
    const t = Math.min(255, Math.sqrt(grad[i] / 600) * 255) | 0
    img.data[i * 4] = GRAD_LUT[t * 3]; img.data[i * 4 + 1] = GRAD_LUT[t * 3 + 1]; img.data[i * 4 + 2] = GRAD_LUT[t * 3 + 2]
    img.data[i * 4 + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}

const pixelOf = (e: React.PointerEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect()
  return {
    x: Math.max(1, Math.min(N - 2, Math.floor(((e.clientX - r.left) / r.width) * N))),
    y: Math.max(1, Math.min(N - 2, Math.floor(((e.clientY - r.top) / r.height) * N))),
  }
}

// ───────────────────────── 1 · gradiente ─────────────────────────

const Loading = () => <div className="fig-box"><div className="fig-canvas loading-fig" /></div>

export function FigGradiente() {
  const s = useSlice()
  return s ? <Gradiente s={s} /> : <Loading />
}

function Gradiente({ s }: { s: Slice }) {
  const gray = useRef<HTMLCanvasElement>(null)
  const grad = useRef<HTMLCanvasElement>(null)
  const [mode, setMode] = useState<'f' | 'grad'>('grad')
  // começa num ponto da parede do pulmão, onde a seta aparece bem
  const [p, setP] = useState(s.edge)

  useEffect(() => {
    paintGray(gray.current!.getContext('2d')!, s.f)
    paintGrad(grad.current!.getContext('2d')!, s.grad)
  }, [s])

  const i = p.y * N + p.x
  const g = s.grad[i]
  const len = Math.min(26, 6 + g / 16)
  const ux = g > 1 ? s.fx[i] / g : 0, uy = g > 1 ? s.fy[i] / g : 0

  return (
    <div className="fig-box">
      <div className="fig-tabs">
        <button className={mode === 'f' ? 'on' : ''} onClick={() => setMode('f')}>a fatia f(x, y)</button>
        <button className={mode === 'grad' ? 'on' : ''} onClick={() => setMode('grad')}>o tamanho do gradiente ‖∇f‖</button>
      </div>
      <div className="fig-canvas" onPointerMove={(e) => setP(pixelOf(e))}>
        <canvas ref={gray} width={N} height={N} style={{ opacity: mode === 'f' ? 1 : 0 }} />
        <canvas ref={grad} width={N} height={N} style={{ opacity: mode === 'grad' ? 1 : 0 }} />
        <svg viewBox={`0 0 ${N} ${N}`}>
          <defs>
            <marker id="fig-arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto">
              <path d="M0 0L10 5L0 10z" fill="#ffd166" />
            </marker>
          </defs>
          {g > 15 && (
            <line x1={p.x + 0.5} y1={p.y + 0.5} x2={p.x + 0.5 + ux * len} y2={p.y + 0.5 + uy * len}
              stroke="#ffd166" strokeWidth={2} markerEnd="url(#fig-arrow)" />
          )}
          <circle cx={p.x + 0.5} cy={p.y + 0.5} r={2.4} fill="#fff" stroke="#0b0d10" strokeWidth={0.8} />
        </svg>
      </div>
      <div className="fig-read">
        <span>‖∇f‖ = <b>{fmt(g, 0)}</b> HU/mm</span>
        <span className="muted">{g > 120 ? 'borda: f muda rápido aqui' : g > 40 ? 'alguma variação (um vaso, por exemplo)' : 'região lisa: f quase não muda'}</span>
      </div>
      <div className="fig-hint">Passe o mouse na imagem. A seta é ∇f: aponta para onde f mais cresce.</div>
    </div>
  )
}

// ───────────────────────── 2 · curva de nível ─────────────────────────

export function FigCurva() {
  const s = useSlice()
  return s ? <Curva s={s} /> : <Loading />
}

function Curva({ s }: { s: Slice }) {
  const { c: cs, mean, cStar } = s.levels
  const gray = useRef<HTMLCanvasElement>(null)
  const over = useRef<HTMLCanvasElement>(null)
  const [c, setC] = useState(-150)
  const [touched, setTouched] = useState(false)

  useEffect(() => { paintGray(gray.current!.getContext('2d')!, s.f) }, [s])

  // Sem interação, a curva desliza sozinha até c* para mostrar o que acontece
  useEffect(() => {
    if (touched) return
    let raf = 0
    const start = performance.now()
    const from = -150, to = cStar
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / 2600)
      const e = 1 - Math.pow(1 - k, 3)
      setC(Math.round((from + (to - from) * e) / 10) * 10)
      if (k < 1) raf = requestAnimationFrame(step)
    }
    const io = new IntersectionObserver(([en]) => {
      if (en.isIntersecting) { raf = requestAnimationFrame(step); io.disconnect() }
    }, { threshold: 0.5 })
    io.observe(gray.current!)
    return () => { cancelAnimationFrame(raf); io.disconnect() }
  }, [touched, cStar])

  // só por dentro do corpo, longe da pele (senão a curva também contorna o corpo por fora)
  const inner = useMemo(() => {
    const m = new Uint8Array(N * N), b = s.body
    for (let i = 4 * N; i < N * N - 4 * N; i++) m[i] = b[i] & b[i - 4] & b[i + 4] & b[i - 4 * N] & b[i + 4 * N]
    return m
  }, [s])

  useEffect(() => {
    const img = new ImageData(N, N)
    for (let y = 0; y < N - 1; y++) {
      for (let x = 0; x < N - 1; x++) {
        const i = y * N + x, o = i * 4
        const a = s.f[i] < c
        if (inner[i] && (a !== s.f[i + 1] < c || a !== s.f[i + N] < c)) {
          img.data[o] = 150; img.data[o + 1] = 210; img.data[o + 2] = 255; img.data[o + 3] = 255
        } else if (inner[i] && a) {
          img.data[o] = 51; img.data[o + 1] = 140; img.data[o + 2] = 237; img.data[o + 3] = 110
        }
      }
    }
    over.current!.getContext('2d')!.putImageData(img, 0, 0)
  }, [c, s, inner])

  const set = (v: number) => { setTouched(true); setC(v) }
  const k = cs.indexOf(c)
  const mMax = Math.max(...mean)
  const CW = 560, CH = 150
  const X = (v: number) => 12 + ((v - cs[0]) / (cs.at(-1)! - cs[0])) * (CW - 24)
  const Y = (m: number) => CH - 30 - (m / mMax) * (CH - 62)
  const path = cs.map((v, j) => `${j ? 'L' : 'M'}${X(v).toFixed(1)},${Y(mean[j]).toFixed(1)}`).join('')

  return (
    <div className="fig-box">
      <div className="fig-canvas">
        <canvas ref={gray} width={N} height={N} />
        <canvas ref={over} width={N} height={N} style={{ filter: 'drop-shadow(0 0 2px rgba(51,140,237,0.9))' }} />
      </div>
      <svg viewBox={`0 0 ${CW} ${CH}`} className="fig mini"
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          const v = cs[0] + ((((e.clientX - r.left) / r.width) * CW - 12) / (CW - 24)) * (cs.at(-1)! - cs[0])
          set(Math.max(cs[0], Math.min(cs.at(-1)!, Math.round(v / 10) * 10)))
        }}>
        <text x={12} y={14} className="fig-lbl" fill="var(--text-secondary)">‖∇f‖ médio sobre a curva f = c (passe o mouse)</text>
        <line x1={12} x2={CW - 12} y1={Y(0)} y2={Y(0)} stroke="var(--line-strong)" />
        <path d={path} fill="none" stroke="var(--series-fit)" strokeWidth={2} />
        <line x1={X(cStar)} x2={X(cStar)} y1={Y(0)} y2={Y(mMax) - 4} stroke="var(--series-gt)" strokeDasharray="3 3" />
        <text x={X(cStar) + 6} y={Y(mMax) + 2} className="fig-lbl" fill="var(--series-gt)">máximo: c*</text>
        <circle cx={X(c)} cy={Y(mean[k] ?? 0)} r={5} fill="var(--text-primary)" stroke="var(--surface-1)" strokeWidth={2} />
        <text x={12} y={CH - 10} className="fig-lbl" fill="var(--text-tertiary)">{cs[0]} HU</text>
        <text x={CW - 12} y={CH - 10} textAnchor="end" className="fig-lbl" fill="var(--text-tertiary)">{cs.at(-1)} HU</text>
      </svg>
      <div className="slider">
        <span>c</span>
        <input type="range" min={cs[0]} max={cs.at(-1)} step={10} value={c} onChange={(e) => set(Number(e.target.value))} />
        <span className="val">{c} HU</span>
      </div>
      <div className="fig-read">
        <span>{c === cStar ? <b>c = c*: a curva cola na parede do pulmão</b> : c > cStar + 100 ? 'c alto demais: a região engorda e pega tecido' : c < cStar - 100 ? 'c baixo demais: a região encolhe e fura' : 'quase lá'}</span>
        {c !== cStar && <button className="link" onClick={() => set(cStar)}>ir para c* →</button>}
      </div>
    </div>
  )
}

// ───────────────────────── 3 · ajuste ─────────────────────────

const PTS = 26
const zs = Array.from({ length: PTS }, (_, k) => (k + 0.5) / PTS)
const as = zs.map((t, k) => noisy(t, k))

export function FigAjuste() {
  const [deg, setDeg] = useState(2)
  const fit = useMemo(() => fitConstrained(zs, as, deg, 0, 1), [deg])
  const E = useMemo(() => zs.reduce((s, t, i) => s + (evalPoly(fit.coef, t) - as[i]) ** 2, 0), [fit])
  const X = (t: number) => 30 + t * 500
  const Y = (a: number) => 290 - (a / 420) * 262
  const curve = Array.from({ length: 121 }, (_, k) => k / 120)
    .map((t, k) => `${k ? 'L' : 'M'}${X(t).toFixed(1)},${Y(evalPoly(fit.coef, t)).toFixed(1)}`).join('')

  return (
    <div className="fig-box">
      <svg viewBox="0 0 560 330" className="fig">
        <text x={30} y={14} className="fig-lbl" fill="var(--text-secondary)">área de cada fatia (cm²) ao longo do corpo</text>
        <line x1={X(0)} x2={X(1)} y1={Y(0)} y2={Y(0)} stroke="var(--line-strong)" />
        {zs.map((t, i) => (
          <line key={`r${i}`} x1={X(t)} x2={X(t)} y1={Y(as[i])} y2={Y(evalPoly(fit.coef, t))} stroke="var(--series-gt)" strokeOpacity={0.55} />
        ))}
        <path d={curve} fill="none" stroke="var(--series-fit)" strokeWidth={2.4} style={{ transition: 'd 0.4s' }} />
        {zs.map((t, i) => <circle key={i} cx={X(t)} cy={Y(as[i])} r={3.4} fill="var(--series-ours)" />)}
        {[0, 1].map((t) => <circle key={t} cx={X(t)} cy={Y(0)} r={6} fill="none" stroke="var(--series-gt)" strokeWidth={2} />)}
        <text x={X(0)} y={Y(0) + 22} className="fig-lbl" fill="var(--series-gt)">A = 0</text>
        <text x={X(1)} y={Y(0) + 22} textAnchor="end" className="fig-lbl" fill="var(--series-gt)">A = 0</text>
      </svg>
      <div className="slider">
        <span>grau</span>
        <input type="range" min={2} max={10} step={1} value={deg} onChange={(e) => setDeg(Number(e.target.value))} />
        <span className="val">{deg}</span>
      </div>
      <div className="fig-read">
        <span>erro E = <b>{fmt(E / 1000, 1)}</b> mil cm⁴</span>
        <span className="muted">os tracinhos laranja são os erros; E soma os quadrados deles</span>
      </div>
    </div>
  )
}

// ───────────────────────── 4 · volume ─────────────────────────

const EXACT = (() => {
  const M = 4000
  let s = 0
  for (let k = 0; k <= M; k++) s += areaOf(k / M) * (k === 0 || k === M ? 1 : k % 2 ? 4 : 2)
  return (s / (3 * M)) * 30 // pulmão de 30 cm de altura
})()

export function FigVolume() {
  const [n, setN] = useState(6)
  const X = (t: number) => 30 + t * 500
  const Y = (a: number) => 290 - (a / 420) * 262
  const curve = Array.from({ length: 121 }, (_, k) => k / 120).map((t, k) => `${k ? 'L' : 'M'}${X(t).toFixed(1)},${Y(areaOf(t)).toFixed(1)}`).join('')
  let sum = 0
  const rects = Array.from({ length: n }, (_, k) => {
    const t0 = k / n, t1 = (k + 1) / n, a = areaOf((t0 + t1) / 2)
    sum += a * (30 / n)
    return <rect key={k} x={X(t0) + 0.6} y={Y(a)} width={Math.max(0.5, X(t1) - X(t0) - 1.2)} height={Y(0) - Y(a)} rx={1.5}
      fill="var(--series-ours)" fillOpacity={0.3} stroke="var(--series-ours)" strokeOpacity={0.7} />
  })
  const err = ((sum - EXACT) / EXACT) * 100

  return (
    <div className="fig-box">
      <svg viewBox="0 0 560 330" className="fig">
        <text x={30} y={14} className="fig-lbl" fill="var(--text-secondary)">cada barra é uma fatia: área × espessura</text>
        {rects}
        <path d={`${curve}L${X(1)},${Y(0)}L${X(0)},${Y(0)}Z`} fill="var(--series-fit)" opacity={0.1} />
        <path d={curve} fill="none" stroke="var(--series-fit)" strokeWidth={2.2} />
        <line x1={X(0)} x2={X(1)} y1={Y(0)} y2={Y(0)} stroke="var(--line-strong)" />
      </svg>
      <div className="slider">
        <span>fatias</span>
        <input type="range" min={3} max={80} step={1} value={n} onChange={(e) => setN(Number(e.target.value))} />
        <span className="val">{n}</span>
      </div>
      <div className="fig-read">
        <span>soma = <b>{fmt(sum / 1000, 2)} L</b> · integral = {fmt(EXACT / 1000, 2)} L</span>
        <span className="muted">diferença {err > 0 ? '+' : ''}{fmt(err, 1)}%</span>
      </div>
    </div>
  )
}
