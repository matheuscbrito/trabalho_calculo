import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CalcEnfisema, EmphysemaChart } from './components/Emphysema'
import { CalcAjuste, CalcCurva, CalcGradiente, CalcVolume, NeighborGrid, type Probe } from './components/CalcCard'
import ProfileChart from './components/ProfileChart'
import Stack3D from './components/Stack3D'
import ThresholdChart from './components/ThresholdChart'
import Tex from './components/Tex'
import Trail from './components/Trail'
import Lung3D from './components/Lung3D'
import Viewer from './components/Viewer'
import VolumeCard from './components/VolumeCard'
import { DATA_URL } from './lib/data'
import type { ExamFiles } from './lib/dicom'
import { evalPoly, type Fit } from './lib/pipeline'
import type { ExamSummary, FromWorker, SliceData, Stage, ToWorker } from './lib/types'
import { fmt, HREF, STEPS, VOO, type StepKey } from './lib/ui'
import type { Volume3D } from './lib/volume3d'

const STAGE_LABEL: Record<Stage, string> = {
  leitura: 'Lendo as fatias',
  gradiente: 'Calculando o gradiente',
  limiar: 'Procurando c*',
  segmentacao: 'Separando o pulmão',
  ajuste: 'Ajustando A(z)',
  pronto: 'Pronto',
}
const STAGE_ORDER: Stage[] = ['leitura', 'gradiente', 'limiar', 'segmentacao', 'ajuste', 'pronto']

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
  focus: StepKey | 'voo' | null // etapa aberta em tela própria; 'voo' = pulmão em 3D; null = tela do volume
}

export default function App({ active, focus }: AppProps) {
  const worker = useRef<Worker | null>(null)
  const [exams, setExams] = useState<ExamFiles[]>([])
  const [examId, setExamId] = useState<string | null>(null)
  const [summary, setSummary] = useState<ExamSummary | null>(null)
  const [progress, setProgress] = useState<{ stage: Stage; fraction: number }>({ stage: 'leitura', fraction: 0 })
  const [error, setError] = useState<string | null>(null)

  const [slice, setSlice] = useState(0)
  const [sliceData, setSliceData] = useState<SliceData | null>(null)
  const [layers, setLayers] = useState({ mask: true, gt: true })
  const [cLevel, setCLevel] = useState(-400)
  const [degree, setDegree] = useState(6)
  const [fit, setFit] = useState<{ fit: Fit; volume: number } | null>(null)
  const [sweep, setSweep] = useState<number | null>(null)
  const [probe, setProbe] = useState<Probe | null>(null)
  const [pinned, setPinned] = useState(false)
  const [laaT, setLaaT] = useState(-950)
  const [vol3d, setVol3d] = useState<Volume3D | null>(null)
  const v3Pending = useRef<string | null>(null)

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
      else if (msg.type === 'volume3d') {
        v3Pending.current = null
        setVol3d(msg.data)
      }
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
    setVol3d(null)
    v3Pending.current = null
    setSliceData(null)
    setSweep(null)
    setProbe(null)
    setPinned(false)
    setError(null)
    setProgress({ stage: 'leitura', fraction: 0 })
    send({ type: 'load', exam })
  }, [examId, exams])

  // O pulmão em 3D é a tela principal: já é montado enquanto se lê a página inicial ou ao abrir o voo.
  // Nas telas das fatias espera, porque o worker é um só e as fatias pedidas ficariam na fila.
  useEffect(() => {
    if ((active && focus !== 'voo') || !summary || vol3d?.examId === summary.id || v3Pending.current === summary.id) return
    v3Pending.current = summary.id
    send({ type: 'volume3d' })
  }, [active, focus, summary, vol3d])

  const goSlice = useCallback((i: number) => {
    if (!summary) return
    const k = Math.max(0, Math.min(summary.zs.length - 1, i))
    setSlice(k)
    requestSlice(k)
  }, [summary, requestSlice])

  // ── Teclado: setas trocam de fatia ──
  useEffect(() => {
    if (!active || focus === 'voo') return
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); goSlice(slice + 1) }
      if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); goSlice(slice - 1) }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [slice, goSlice, active, focus])

  // Do 3D para a tomografia: abre a etapa do enfisema na fatia do bolsão
  const openSlice = useCallback((i: number) => {
    goSlice(i)
    location.hash = HREF.step('enfisema')
  }, [goSlice])

  const onDegree = (d: number) => { setDegree(d); send({ type: 'fit', degree: d }) }

  // ── Animação: a integral sendo somada fatia por fatia ──
  const range = useMemo(() => {
    if (!summary) return [0, 0] as const
    const nz = summary.areas.map((a, i) => (a > 0 ? i : -1)).filter((i) => i >= 0)
    return [nz[0] ?? 0, nz.at(-1) ?? 0] as const
  }, [summary])

  const raf = useRef(0)
  const runVolume = useCallback(() => {
    if (!summary) return
    cancelAnimationFrame(raf.current)
    const a = range[0] - 1, b = range[1] + 1
    const dur = 4200
    const start = performance.now()
    const frame = (now: number) => {
      const k = Math.min(1, (now - start) / dur)
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2
      const idx = a + (b - a) * e
      setSweep(idx)
      goSlice(Math.round(idx))
      if (k < 1) raf.current = requestAnimationFrame(frame)
      else setTimeout(() => setSweep(null), 400)
    }
    raf.current = requestAnimationFrame(frame)
  }, [summary, range, goSlice])
  useEffect(() => () => cancelAnimationFrame(raf.current), [])

  // Ao abrir um paciente na tela do volume, a soma roda sozinha uma vez
  const ranFor = useRef<string | null>(null)
  useEffect(() => {
    if (!active || focus !== null || !summary || ranFor.current === summary.id) return
    ranFor.current = summary.id
    const t = setTimeout(runVolume, 500)
    return () => clearTimeout(t)
  }, [active, focus, summary, runVolume])

  const runningVolume = useMemo(() => {
    if (sweep === null || !summary) return null
    let v = 0
    for (let i = 0; i <= Math.floor(sweep) && i < summary.areas.length; i++) v += summary.areas[i] * summary.dz
    return v / 1e6
  }, [sweep, summary])

  const loading = !summary || !fit
  const stageK = STAGE_ORDER.indexOf(progress.stage)
  const overall = Math.min(1, (stageK + progress.fraction) / 5)
  const fi = focus ? STEPS.findIndex((s) => s.key === focus) : -1

  const loader = loading && !error && (
    <div className="loading">
      <div className="box">
        <div className="stage">{STAGE_LABEL[progress.stage]}…</div>
        <div className="track"><div style={{ width: `${overall * 100}%` }} /></div>
      </div>
    </div>
  )

  // no celular não há roda do mouse nem setas: uma barra para trocar de fatia (só aparece em tela de toque)
  const sliceNav = summary && (
    <div className="slider slice-touch">
      <button className="sn-btn" onClick={() => goSlice(slice - 1)} aria-label="Fatia anterior">‹</button>
      <input type="range" min={0} max={summary.zs.length - 1} step={1} value={slice} onChange={(e) => goSlice(Number(e.target.value))} />
      <button className="sn-btn" onClick={() => goSlice(slice + 1)} aria-label="Próxima fatia">›</button>
      <span className="val">{slice + 1}/{summary.zs.length}</span>
    </div>
  )

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href={HREF.home}><img src="/favicon.svg" alt="" width={26} height={26} />Investigação em enfisema <span>· Cálculo II</span></a>
        <nav className="modes" aria-label="Telas">
          <a href={HREF.pulmao} className={focus === 'voo' ? 'on is-voo' : ''}><span className="dot" />Explorar em 3D</a>
          <a href={HREF.passos} className={focus !== 'voo' ? 'on' : ''}>Passo a passo do cálculo</a>
        </nav>
        <div className="patients">
          {exams.map((e, k) => (
            <button key={e.id} className={`chip${e.id === examId ? ' active' : ''}`} onClick={() => setExamId(e.id)}>
              Paciente {k + 1}
            </button>
          ))}
        </div>
      </header>

      {error && <div className="card error">{error}</div>}

      {focus === 'voo' ? (
        <main className="page voo-page" key="voo">
          <Lung3D data={summary && vol3d?.examId === summary.id ? vol3d : null} lungL={fit?.volume ?? null} onOpenSlice={openSlice}
            loading={error ? 'Erro' : !summary ? STAGE_LABEL[progress.stage] : 'Montando o pulmão em 3D'} />
        </main>
      ) : focus === null ? (
        <main className="page" key="main">
          <div className="page-head">
            <div className="kicker">Passo a passo</div>
            <h1>Do exame ao enfisema</h1>
            <p>Cada etapa usa uma ferramenta de Cálculo II, e cada uma prepara a seguinte: a borda separa o pulmão, o pulmão
              tem um volume, e dentro dele procuramos o ar demais. No fim, os bolsões viram objetos em 3D que dá para visitar.
              Clique numa etapa para ver as contas feitas neste exame.</p>
          </div>
          <Trail />

          <div className="section-head">
            <h2>O exame</h2>
            <p>A tomografia é uma pilha de fatias: uma função f(x, y, z) com a densidade em cada ponto. Aqui o volume é somado fatia por fatia.</p>
          </div>
          <div className="main-grid">
            <div className="card stack-card">
              <div className="card-title"><h3>O exame em 3D</h3><span className="aside">{summary ? `${summary.zs.length} fatias` : ''}</span></div>
              {summary ? <Stack3D summary={summary} sliceIndex={slice} onSlice={goSlice} revealUpTo={sweep} /> : <div className="stack-wrap" />}
            </div>

            <div className="card">
              <div className="card-title">
                <h3>Fatia {summary ? slice + 1 : ''}</h3>
                <div className="layers">
                  <button className={`toggle${layers.mask ? ' on' : ''}`} onClick={() => setLayers((l) => ({ ...l, mask: !l.mask }))}>
                    <span className="sw" style={{ background: 'var(--series-ours)' }} />Nosso cálculo
                  </button>
                  <button className={`toggle${layers.gt ? ' on' : ''}`} onClick={() => setLayers((l) => ({ ...l, gt: !l.gt }))}>
                    <span className="sw" style={{ background: 'var(--series-gt)' }} />Especialista
                  </button>
                </div>
              </div>
              {summary ? (
                <Viewer summary={summary} data={sliceData} sliceIndex={slice} step={3} layers={layers} cLevel={cLevel}
                  onWheel={(d) => goSlice(slice - d)} probe={null} pinned={false} onProbe={() => {}} captureWheel={false} />
              ) : <div className="viewer" />}
              {loader}
            </div>

            {summary && fit ? (
              <VolumeCard summary={summary} fitVolume={fit.volume} running={runningVolume} onRun={runVolume}
                sliceLabel={sweep === null ? null : `fatia ${Math.max(1, Math.min(summary.zs.length, Math.round(sweep) + 1))} de ${summary.zs.length}`} />
            ) : <div className="card volume-card" />}
          </div>

          {summary && fit && (
            <div className="card profile">
              <ProfileChart summary={summary} fit={fit.fit} sliceIndex={slice} onSlice={goSlice} showFit={false} sweep={sweep} />
            </div>
          )}

          <a className="voo-cta" href={HREF.pulmao}>
            <span className="kicker">{VOO.n} · {VOO.label}</span>
            <b>Entrar no pulmão</b>
            <span>Voe por dentro do exame e visite cada bolsão de enfisema. A câmera anda numa curva r(t), e para no centróide de cada bolsão.</span>
            <i>→</i>
          </a>
        </main>
      ) : (
        <main className="page focus" key={focus}>
          <nav className="focus-steps">
            <a href={HREF.passos}>Visão geral</a>
            {STEPS.map((s) => (
              <a key={s.key} href={HREF.step(s.key)} className={s.key === focus ? 'on' : ''}>
                <span className="n">{s.n}</span>{s.label}
              </a>
            ))}
            <a href={HREF.pulmao} className="is-voo"><span className="n">{VOO.n}</span>{VOO.label}</a>
          </nav>
          <div className="focus-head">
            <div className="kicker">Etapa {STEPS[fi].n} · {STEPS[fi].goal}</div>
            <h1>{STEPS[fi].label}</h1>
            <div className="calc-tag">Cálculo II · {STEPS[fi].calc}</div>
            <p>{FOCUS_TEXT[focus]}</p>
            <p className="why"><b>Por que importa para o enfisema:</b> {FOCUS_WHY[focus]}</p>
          </div>

          <div className="focus-grid">
            <div className="card focus-main">
              {loading || !summary || !fit ? (
                <><div className="viewer" />{loader}</>
              ) : focus === 'gradiente' || focus === 'curva' ? (
                <>
                  <Viewer summary={summary} data={sliceData} sliceIndex={slice} step={STEPS[fi].view} layers={layers} cLevel={cLevel}
                    onWheel={(d) => goSlice(slice - d)} probe={probe} pinned={pinned} onProbe={onProbe} />
                  <div className="focus-hint"><span className="on-mouse">Passe o mouse na fatia para escolher um pixel · clique para fixar · roda do mouse troca de fatia</span><span className="on-touch">Toque na fatia para escolher um pixel · a barra abaixo troca de fatia</span></div>
                  {sliceNav}
                </>
              ) : focus === 'enfisema' ? (
                <>
                  <Viewer summary={summary} data={sliceData} sliceIndex={slice} step={4} layers={layers} cLevel={cLevel} laaT={laaT}
                    onWheel={(d) => goSlice(slice - d)} probe={null} pinned={false} onProbe={() => {}} />
                  <div className="focus-hint">Laranja = pulmão com densidade ≤ {laaT} HU · branco = traqueia e brônquios (fora da conta) <span className="on-mouse"> · roda do mouse ou setas trocam de fatia</span></div>
                  {sliceNav}
                </>
              ) : (
                <>
                  <ProfileChart summary={summary} fit={fit.fit} sliceIndex={slice} onSlice={goSlice} showFit sweep={sweep} />
                  {focus === 'ajuste' && <AjusteControls summary={summary} fit={fit.fit} degree={degree} onDegree={onDegree} />}
                  {focus === 'volume' && (
                    <div className="volume-row">
                      <div><span className="muted">Integral do polinômio</span><b>{fmt(runningVolume ?? fit.volume, 2)} L</b></div>
                      <div><span className="muted">Especialista</span><b className="gt">{fmt(summary.volumes.gabarito, 2)} L</b></div>
                      <button className="btn" onClick={runVolume} disabled={sweep !== null}>{sweep !== null ? 'Somando…' : '▶  Somar as fatias'}</button>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="side">
              {focus === 'curva' && summary && (
                <div className="card">
                  <div className="card-title"><h3>Qual c escolher?</h3><span className="aside">c* = {summary.threshold.cStar} HU</span></div>
                  <ThresholdChart curve={summary.threshold} cLevel={cLevel} onLevel={setCLevel} />
                  <div className="slider">
                    <span>c</span>
                    <input type="range" min={summary.threshold.c[0]} max={summary.threshold.c.at(-1)} step={10} value={cLevel}
                      onChange={(e) => setCLevel(Number(e.target.value))} />
                    <span className="val">{cLevel} HU</span>
                  </div>
                </div>
              )}
              {focus === 'enfisema' && summary && (
                <div className="card">
                  <div className="card-title"><h3>Densidades dentro do pulmão</h3><span className="aside">exame inteiro</span></div>
                  <EmphysemaChart summary={summary} t={laaT} onT={setLaaT} />
                  <div className="slider">
                    <span>limiar T</span>
                    <input type="range" min={-1000} max={-900} step={5} value={laaT} onChange={(e) => setLaaT(Number(e.target.value))} />
                    <span className="val">{laaT} HU</span>
                  </div>
                  {laaT !== -950 && <button className="link" onClick={() => setLaaT(-950)}>voltar ao padrão clínico (−950 HU)</button>}
                </div>
              )}
              <div className="card calc-card">
                <div className="card-title">
                  <h3>A conta</h3>
                  <span className="aside">
                    {focus === 'gradiente' || focus === 'curva' ? (probe ? `pixel (${probe.x}, ${probe.y})${pinned ? ' · fixado' : ''}` : '') : focus === 'ajuste' ? `fatia ${slice + 1}` : 'exame inteiro'}
                  </span>
                </div>
                <div className="panel" key={focus}>
                  {summary && fit ? (
                    <FocusCalc focus={focus} summary={summary} fit={fit} data={sliceData} probe={probe} pinned={pinned} cLevel={cLevel} slice={slice} laaT={laaT} />
                  ) : <p className="muted">Carregando…</p>}
                </div>
              </div>
            </div>
          </div>

          <nav className="focus-nav">
            {fi > 0 ? <a href={HREF.step(STEPS[fi - 1].key)}>← {STEPS[fi - 1].n} · {STEPS[fi - 1].label}</a> : <a href={HREF.passos}>← Visão geral</a>}
            {fi < STEPS.length - 1
              ? <a href={HREF.step(STEPS[fi + 1].key)}>{STEPS[fi + 1].n} · {STEPS[fi + 1].label} →</a>
              : <a className="to-voo" href={HREF.pulmao}>{VOO.n} · Ver os bolsões em 3D →</a>}
          </nav>
        </main>
      )}
    </div>
  )
}

const FOCUS_TEXT: Record<StepKey, ReactNode> = {
  gradiente: <>Cada pixel tem um valor de densidade f(x, y). O gradiente mede quanto f muda ao redor dele: é enorme na parede do pulmão e quase zero no resto.</>,
  curva: <>Cada valor c desenha uma curva de nível f = c. A curva escolhida é a que passa onde o gradiente médio é maior: o máximo c*.</>,
  ajuste: <>Cada ponto é a área de uma fatia. A curva verde é o polinômio de menor erro com área zero nas pontas, achado com multiplicadores de Lagrange.</>,
  volume: <>A integral do polinômio dá o volume. A soma de Riemann das fatias (área × espessura) confere o resultado.</>,
  enfisema: <>Com o pulmão separado, olhamos a densidade de dentro dele. No enfisema as paredes dos alvéolos se rompem e sobra ar: o tecido fica com densidade de ar quase puro. A fração do pulmão abaixo de −950 HU (%LAA-950) mede quanto.</>,
}

const FOCUS_WHY: Record<StepKey, ReactNode> = {
  gradiente: <>o enfisema só se mede dentro do pulmão, e para isso primeiro é preciso saber onde ele termina. É a borda que o gradiente acende.</>,
  curva: <>a curva f = c* é o contorno do pulmão P. Tudo o que vem depois (o volume, o %LAA e os bolsões em 3D) acontece dentro de P.</>,
  ajuste: <>a área de cada fatia vira uma função suave A(z), que é o que integramos para medir o pulmão.</>,
  volume: <>o volume do pulmão é o denominador do %LAA. O enfisema é medido como uma fração dele.</>,
  enfisema: <>os voxels laranja, agrupados em três dimensões, são os bolsões que se visitam no pulmão em 3D.</>,
}

function FocusCalc({ focus, summary, fit, data, probe, pinned, cLevel, slice, laaT }: {
  focus: StepKey; summary: ExamSummary; fit: { fit: Fit; volume: number }; data: SliceData | null
  probe: Probe | null; pinned: boolean; cLevel: number; slice: number; laaT: number
}) {
  if (focus === 'enfisema') return <CalcEnfisema summary={summary} t={laaT} />
  if (focus === 'ajuste') return <CalcAjuste summary={summary} fit={fit.fit} sliceIndex={slice} />
  if (focus === 'volume') return <CalcVolume summary={summary} fit={fit.fit} fitVolume={fit.volume} />
  if (!data || !probe) return <p className="muted">Carregando a fatia…</p>
  const step = focus === 'gradiente' ? 1 : 2
  return (
    <>
      <NeighborGrid step={step} summary={summary} data={data} probe={probe} pinned={pinned} cLevel={cLevel}
        fit={fit.fit} fitVolume={fit.volume} sliceIndex={slice} />
      {focus === 'gradiente'
        ? <CalcGradiente summary={summary} data={data} probe={probe} />
        : <CalcCurva summary={summary} data={data} probe={probe} cLevel={cLevel} />}
    </>
  )
}

function AjusteControls({ summary, fit, degree, onDegree }: { summary: ExamSummary; fit: Fit; degree: number; onDegree: (d: number) => void }) {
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
    <div className="ajuste-row">
      <div className="slider">
        <span>grau do polinômio</span>
        <input type="range" min={2} max={12} step={1} value={degree} onChange={(e) => onDegree(Number(e.target.value))} />
        <span className="val">{degree}</span>
      </div>
      <div className="muted">erro médio <b className="mono">{fmt(rms, 1)} cm²</b> por fatia</div>
      <Tex className="formula slim">{String.raw`\min E \ \text{ com }\ \hat A(z_0) = \hat A(z_f) = 0 \;\Rightarrow\; \nabla E = \lambda_1 \nabla g_1 + \lambda_2 \nabla g_2`}</Tex>
    </div>
  )
}
