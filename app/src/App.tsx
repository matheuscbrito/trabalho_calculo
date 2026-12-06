import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CalcCard, { type Probe } from './components/CalcCard'
import ContextCard from './components/ContextCard'
import ModeSwitch from './components/ModeSwitch'
import ProfileChart from './components/ProfileChart'
import Stack3D from './components/Stack3D'
import StepPanel from './components/StepPanel'
import Viewer from './components/Viewer'
import VolumeCard from './components/VolumeCard'
import { DATA_URL } from './lib/data'
import type { ExamFiles } from './lib/dicom'
import type { Fit } from './lib/pipeline'
import type { ExamSummary, FromWorker, SliceData, Stage, ToWorker } from './lib/types'
import { STEPS } from './lib/ui'

const STAGE_LABEL: Record<Stage, string> = {
  leitura: 'Lendo o DICOM',
  gradiente: 'Calculando ∇f',
  limiar: 'Procurando c*',
  segmentacao: 'Separando o pulmão',
  ajuste: 'Ajustando A(z)',
  pronto: 'Pronto',
}
// em qual etapa da tela cada fase do worker cai
const STAGE_STEP: Record<Stage, number> = { leitura: 0, gradiente: 1, limiar: 2, segmentacao: 2, ajuste: 3, pronto: 5 }

/** Pixel inicial da sonda: o ponto da borda da máscara com o maior gradiente. */
function borderProbe(d: SliceData, rows: number, cols: number): Probe {
  let best = -1, bi = (rows >> 1) * cols + (cols >> 1)
  for (let y = 2; y < rows - 2; y++) {
    for (let x = 2; x < cols - 2; x++) {
      const i = y * cols + x
      if (!d.mask[i] || (d.mask[i - 1] && d.mask[i + 1] && d.mask[i - cols] && d.mask[i + cols])) continue
      if (d.grad[i] > best) { best = d.grad[i]; bi = i }
    }
  }
  return { x: bi % cols, y: (bi / cols) | 0 }
}

interface AppProps {
  active: boolean // false enquanto a página inicial está na tela (o exame já vai carregando)
  requestedStep: number | null
}

export default function App({ active, requestedStep }: AppProps) {
  const worker = useRef<Worker | null>(null)
  const [exams, setExams] = useState<ExamFiles[]>([])
  const [examId, setExamId] = useState<string | null>(null)
  const [summary, setSummary] = useState<ExamSummary | null>(null)
  const [progress, setProgress] = useState<{ stage: Stage; fraction: number }>({ stage: 'leitura', fraction: 0 })
  const [error, setError] = useState<string | null>(null)

  const [step, setStep] = useState(0)
  const [slice, setSlice] = useState(0)
  const [sliceData, setSliceData] = useState<SliceData | null>(null)
  const [layers, setLayers] = useState({ mask: true, gt: true })
  const [cLevel, setCLevel] = useState(-400)
  const [degree, setDegree] = useState(6)
  const [fit, setFit] = useState<{ fit: Fit; volume: number } | null>(null)
  const [sweep, setSweep] = useState<number | null>(null)
  const [probe, setProbe] = useState<Probe | null>(null)
  const [pinned, setPinned] = useState(false)

  useEffect(() => { if (requestedStep !== null) setStep(requestedStep) }, [requestedStep])

  // Primeira fatia de um exame: põe a sonda num ponto da borda, onde as contas ficam interessantes
  useEffect(() => {
    if (sliceData && summary && probe === null) setProbe(borderProbe(sliceData, summary.rows, summary.cols))
  }, [sliceData, summary, probe])

  const onProbe = (p: Probe, click: boolean) => {
    if (click) { setProbe(p); setPinned((v) => !v) }
    else if (!pinned) setProbe(p)
  }

  // ── Worker e cache de fatias ──
  const cache = useRef(new Map<number, SliceData>())
  const pending = useRef<number | null>(null)
  const wanted = useRef(0)

  const send = (msg: ToWorker) => worker.current?.postMessage(msg)
  const requestSlice = useCallback((i: number) => {
    wanted.current = i
    const hit = cache.current.get(i)
    if (hit) return setSliceData(hit)
    if (pending.current === null) {
      pending.current = i
      send({ type: 'slice', index: i })
    }
  }, [])

  useEffect(() => {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    worker.current = w
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      const msg = e.data
      if (msg.type === 'progress') setProgress({ stage: msg.stage, fraction: msg.fraction })
      else if (msg.type === 'error') setError(msg.message)
      else if (msg.type === 'fit') setFit({ fit: msg.fit, volume: msg.volume })
      else if (msg.type === 'summary') {
        const s = msg.summary
        cache.current.clear()
        pending.current = null
        setSummary(s)
        setFit({ fit: s.fit, volume: s.volumes.fit })
        setDegree(s.fit.degree)
        setCLevel(s.threshold.cStar)
        const peak = s.areas.indexOf(Math.max(...s.areas))
        setSlice(peak)
        requestSlice(peak)
      } else if (msg.type === 'slice') {
        const d = msg.data
        cache.current.set(d.index, d)
        if (cache.current.size > 40) cache.current.delete(cache.current.keys().next().value!)
        pending.current = null
        if (d.index === wanted.current) setSliceData(d)
        else requestSlice(wanted.current) // o usuário já foi para outra fatia
      }
    }
    let alive = true
    fetch(`${DATA_URL}/index.json`).then((r) => r.json()).then((list: ExamFiles[]) => {
      if (!alive) return
      setExams(list)
      if (list[0]) setExamId(list[0].id)
    }).catch(() => setError('Não achei os exames. Rode scripts/baixar_dados.sh na raiz do projeto.'))
    return () => { alive = false; w.terminate() }
  }, [requestSlice])

  useEffect(() => {
    const exam = exams.find((e) => e.id === examId)
    if (!exam) return
    setSummary(null)
    setSliceData(null)
    setSweep(null)
    setProbe(null)
    setPinned(false)
    setError(null)
    setProgress({ stage: 'leitura', fraction: 0 })
    send({ type: 'load', exam })
  }, [examId, exams])

  const goSlice = useCallback((i: number) => {
    if (!summary) return
    const k = Math.max(0, Math.min(summary.zs.length - 1, i))
    setSlice(k)
    requestSlice(k)
  }, [summary, requestSlice])

  // ── Teclado: setas trocam de fatia, 1–5 trocam de etapa ──
  useEffect(() => {
    if (!active) return
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); goSlice(slice + 1) }
      if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); goSlice(slice - 1) }
      if (e.key >= '1' && e.key <= '5') setStep(Number(e.key) - 1)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [slice, goSlice, active])

  const onDegree = (d: number) => { setDegree(d); send({ type: 'fit', degree: d }) }

  // ── Animação: a integral sendo somada fatia por fatia ──
  const range = useMemo(() => {
    if (!summary) return [0, 0] as const
    const nz = summary.areas.map((a, i) => (a > 0 ? i : -1)).filter((i) => i >= 0)
    return [nz[0] ?? 0, nz.at(-1) ?? 0] as const
  }, [summary])

  const runVolume = () => {
    if (!summary) return
    setStep(4)
    const a = range[0] - 1, b = range[1] + 1
    const dur = 3800
    const start = performance.now()
    const frame = (now: number) => {
      const k = Math.min(1, (now - start) / dur)
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2
      const idx = a + (b - a) * e
      setSweep(idx)
      goSlice(Math.round(idx))
      if (k < 1) requestAnimationFrame(frame)
      else setTimeout(() => setSweep(null), 500)
    }
    requestAnimationFrame(frame)
  }
  const runningVolume = useMemo(() => {
    if (sweep === null || !summary) return null
    let v = 0
    for (let i = 0; i <= Math.floor(sweep) && i < summary.areas.length; i++) v += summary.areas[i] * summary.dz
    return v / 1e6
  }, [sweep, summary])

  const loading = !summary
  const stageStep = STAGE_STEP[progress.stage]

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1 className="title">Volume pulmonar <em>por TC</em></h1>
          <div className="subtitle">Cálculo II · segmentação com gradiente, curvas de nível e Lagrange · dataset LCTSC (TCIA)</div>
        </div>
        <div className="header-right">
        <ModeSwitch active="tool" />
        <div className="patients">
          {exams.map((e, k) => (
            <button key={e.id} className={`chip${e.id === examId ? ' active' : ''}`} onClick={() => setExamId(e.id)}>
              Paciente {k + 1}<span className="mono">{e.id.replace('LCTSC-Train-', '')}</span>
            </button>
          ))}
        </div>
        </div>
      </header>

      {summary && fit && <ContextCard summary={summary} fitVolume={fit.volume} />}

      <nav className="stepper">
        {STEPS.map((s, k) => {
          const fill = loading ? (k < stageStep ? 100 : k === stageStep ? progress.fraction * 100 : 0) : step === k ? 100 : 0
          return (
            <button key={s.n} className={`step${step === k ? ' active' : ''}${loading && k > stageStep ? ' pending' : ''}`} onClick={() => setStep(k)}>
              <div className="n">{s.n}</div>
              <div className="label">{s.label}</div>
              <div className="hint">{s.hint}</div>
              <div className="bar" style={{ width: `${fill}%` }} />
            </button>
          )
        })}
      </nav>

      {error && <div className="card error">{error}</div>}

      <div className="grid">
        <div className="left-col">
        <div className="card">
          <div className="card-title">
            <h3>Fatia</h3>
            <span className="aside">roda do mouse ou ← → para navegar</span>
          </div>
          {summary ? (
            <>
              <Viewer summary={summary} data={sliceData} sliceIndex={slice} step={step} layers={layers} cLevel={cLevel}
                onWheel={(d) => goSlice(slice - d)} probe={probe} pinned={pinned} onProbe={onProbe} />
              <div className="layers">
                {step >= 3 ? (
                  <>
                    <button className={`toggle${layers.mask ? ' on' : ''}`} onClick={() => setLayers((l) => ({ ...l, mask: !l.mask }))}>
                      <span className="sw" style={{ background: 'var(--series-ours)' }} />Nossa máscara
                    </button>
                    <button className={`toggle${layers.gt ? ' on' : ''}`} onClick={() => setLayers((l) => ({ ...l, gt: !l.gt }))}>
                      <span className="sw" style={{ background: 'var(--series-gt)' }} />Contorno do especialista
                    </button>
                  </>
                ) : (
                  <span className="muted" style={{ fontSize: 12, padding: '5px 0' }}>
                    {['Valores em HU, mostrados em tons de cinza.', 'Tamanho do gradiente em cada pixel.', 'A curva de nível muda com c: passe o mouse no gráfico ao lado.'][step]}
                  </span>
                )}
              </div>
            </>
          ) : (
            <div className="viewer" />
          )}
          {loading && !error && (
            <div className="loading">
              <div className="box">
                <div className="stage">{STAGE_LABEL[progress.stage]}…</div>
                <div className="track"><div style={{ width: `${progress.fraction * 100}%` }} /></div>
              </div>
            </div>
          )}
        </div>

        {summary && (
          <div className="card">
            <div className="card-title">
              <h3>O exame em 3D</h3>
              <span className="aside">{summary.zs.length} fatias · Δz = {summary.dz} mm · a fatia atual brilha</span>
            </div>
            <Stack3D summary={summary} sliceIndex={slice} onSlice={goSlice} revealUpTo={sweep} />
          </div>
        )}
        </div>

        {summary && fit ? (
          <CalcCard step={step} summary={summary} data={sliceData} probe={probe} pinned={pinned} cLevel={cLevel}
            fit={fit.fit} fitVolume={fit.volume} sliceIndex={slice} />
        ) : (
          <div className="card calc-card" />
        )}

        <div className="side">
          {summary && fit && (
            <>
              <StepPanel step={step} summary={summary} fit={fit.fit} cLevel={cLevel} onLevel={setCLevel} degree={degree} onDegree={onDegree} />
              <VolumeCard summary={summary} fitVolume={fit.volume} running={runningVolume} onRun={runVolume} />
            </>
          )}
        </div>
      </div>

      {summary && fit && (
        <div className="card profile">
          <ProfileChart summary={summary} fit={fit.fit} sliceIndex={slice} onSlice={goSlice} showFit={step >= 3} sweep={sweep} />
        </div>
      )}
    </div>
  )
}
