import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { add, flightAt, makeFlight, mul, norm, sub, len, type Flight, type FlightState } from '../lib/flight'
import { cameraBasis, LungRenderer, project, type Camera } from '../lib/render3d'
import { fmt, HREF, STEPS, VOO } from '../lib/ui'
import { MIN_CM3, type Cluster, type V3, type Volume3D } from '../lib/volume3d'
import Tex, { tn } from './Tex'

type Mode = 'orbit' | 'free' | 'flight'

const FOV = (50 * Math.PI) / 180
const VESSEL_T = 0.4 // nível do campo dos vasos (máscara suavizada)
const TAGS = 12 // quantos bolsões ganham etiqueta na tela
const TOUR = 8 // quantos o passeio visita

interface Hud {
  mode: Mode
  fs: FlightState | null
  legs: number
  tour: boolean
  paused: boolean
}

interface Orbit { target: V3; dist: number; az: number; el: number }
const orbitPos = (o: Orbit): V3 => add(o.target, mul([Math.cos(o.el) * Math.cos(o.az), Math.cos(o.el) * Math.sin(o.az), Math.sin(o.el)], o.dist))

/** O pulmão em 3D: girar por fora, voar por dentro e visitar cada bolsão de enfisema. */
export default function Lung3D({ data, loading, lungL, onOpenSlice }: {
  data: Volume3D | null
  loading: string | null
  lungL: number | null // volume do pulmão pela integral de A(z) (etapa 4), em litros
  onOpenSlice: (index: number) => void // abre a fatia (base 0) na etapa do enfisema
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const tagRefs = useRef<(HTMLButtonElement | null)[]>([])
  const renderer = useRef<LungRenderer | null>(null)
  const [glError, setGlError] = useState<string | null>(null)

  const [hud, setHud] = useState<Hud>({ mode: 'orbit', fs: null, legs: 0, tour: false, paused: false })
  const [sel, setSel] = useState(0)
  const [hoverId, setHoverId] = useState(0)
  const [show, setShow] = useState({ vessels: true, airways: true })
  const [cut, setCut] = useState<number | null>(null) // altura do corte (mm) ou null
  const [full, setFull] = useState(false)

  // Estado que muda a cada quadro fica em ref (não re-renderiza o React 60 vezes por segundo)
  const S = useRef({
    mode: 'orbit' as Mode,
    orbit: { target: [0, 0, 0], dist: 600, az: -Math.PI / 2, el: 0.12 } as Orbit,
    home: { target: [0, 0, 0], dist: 600, az: -Math.PI / 2, el: 0.12 } as Orbit,
    pos: [0, 0, 0] as V3,
    fwd: [0, 1, 0] as V3,
    yaw: 0,
    pitch: 0,
    flight: null as Flight | null,
    ft: 0,
    fs: null as FlightState | null,
    tour: false,
    paused: false,
    after: 'free' as 'free' | 'orbit',
    keys: new Set<string>(),
    lastInput: 0,
    sel: 0,
    hover: 0,
    show: { vessels: true, airways: true },
    cutZ: 1e9,
    scale: Math.min(window.devicePixelRatio || 1, 1),
  })

  // ── Renderizador ──
  useEffect(() => {
    try {
      renderer.current = new LungRenderer(canvasRef.current!)
    } catch (e) {
      setGlError(e instanceof Error ? e.message : String(e))
    }
    return () => { renderer.current?.dispose(); renderer.current = null }
  }, [])

  // ── Novo volume: câmera de frente, enquadrando o pulmão ──
  useEffect(() => {
    if (!data || !renderer.current) return
    renderer.current.setVolume(data)
    const size = renderer.current.size
    const R = 0.5 * Math.hypot(size[0], size[1], size[2])
    const home: Orbit = { target: data.lungCenter, dist: (R / Math.sin(FOV / 2)) * 0.78, az: -Math.PI / 2 - 0.35, el: 0.18 }
    const s = S.current
    s.home = home
    s.orbit = { ...home }
    s.mode = 'orbit'
    s.flight = null
    s.tour = false
    s.sel = 0
    s.lastInput = performance.now()
    setSel(0)
    setCut(null)
    setHud({ mode: 'orbit', fs: null, legs: 0, tour: false, paused: false })
  }, [data])

  useEffect(() => { S.current.show = show }, [show])
  useEffect(() => { S.current.cutZ = cut ?? 1e9 }, [cut])

  // ── Voos ──
  const startFlight = useCallback((points: V3[], looks: V3[], stops: number[], after: 'free' | 'orbit', tour: boolean) => {
    const s = S.current
    s.flight = makeFlight(points, looks, stops)
    s.ft = 0
    s.mode = 'flight'
    s.after = after
    s.tour = tour
    s.paused = false
    setHud((h) => ({ ...h, mode: 'flight', tour, paused: false, legs: points.length - 1 }))
  }, [])

  const viewpoint = (cl: Cluster, from: V3): V3 => {
    const d = Math.max(22, Math.min(95, cl.r * 3.2 + 18))
    let dir = sub(from, cl.c)
    if (len(dir) < 1e-3) dir = [0, -1, 0]
    return add(cl.c, mul(norm(dir), d))
  }

  const flyTo = useCallback((cl: Cluster) => {
    const s = S.current
    const vp = viewpoint(cl, s.pos)
    s.sel = cl.id
    setSel(cl.id)
    startFlight([s.pos, vp], [add(s.pos, mul(s.fwd, 80)), cl.c], [cl.id], 'free', false)
  }, [startFlight])

  const flyHome = useCallback(() => {
    const s = S.current
    s.sel = 0
    setSel(0)
    startFlight([s.pos, orbitPos(s.home)], [add(s.pos, mul(s.fwd, 80)), s.home.target], [0], 'orbit', false)
  }, [startFlight])

  const tour = useCallback(() => {
    if (!data) return
    const s = S.current
    const pool = data.clusters.slice(0, TOUR)
    if (!pool.length) return
    // ordem: sempre o bolsão mais perto de onde a câmera está (caminho curto)
    const order: Cluster[] = []
    let at = s.pos
    const left = [...pool]
    while (left.length) {
      let bi = 0
      left.forEach((c, i) => { if (len(sub(c.c, at)) < len(sub(left[bi].c, at))) bi = i })
      order.push(left[bi])
      at = left[bi].c
      left.splice(bi, 1)
    }
    const points: V3[] = [s.pos], looks: V3[] = [add(s.pos, mul(s.fwd, 80))], stops: number[] = []
    let prev = s.pos
    for (const cl of order) {
      const vp = viewpoint(cl, prev)
      points.push(vp); looks.push(cl.c); stops.push(cl.id)
      prev = vp
    }
    points.push(orbitPos(s.home)); looks.push(s.home.target); stops.push(0)
    startFlight(points, looks, stops, 'orbit', true)
  }, [data, startFlight])

  const stopFlight = useCallback((to: 'free' | 'orbit' = 'free') => {
    const s = S.current
    s.flight = null
    s.tour = false
    if (to === 'orbit') {
      const d = sub(s.pos, s.orbit.target)
      const r = len(d) || 1
      s.orbit = { ...s.orbit, dist: r, az: Math.atan2(d[1], d[0]), el: Math.asin(Math.max(-1, Math.min(1, d[2] / r))) }
      s.mode = 'orbit'
    } else {
      s.yaw = Math.atan2(s.fwd[1], s.fwd[0])
      s.pitch = Math.asin(Math.max(-1, Math.min(1, s.fwd[2])))
      s.mode = 'free'
    }
    s.lastInput = performance.now()
    setHud((h) => ({ ...h, mode: s.mode, tour: false, paused: false, fs: null }))
  }, [])

  const setMode = (m: 'orbit' | 'free') => {
    const s = S.current
    if (m === 'orbit') { if (s.mode !== 'orbit') flyHome() }
    else if (s.mode === 'orbit') {
      // entra no pulmão: voa até o centro, olhando para a frente
      const c = s.home.target
      startFlight([s.pos, add(c, [0, -40, 10])], [add(s.pos, mul(s.fwd, 80)), add(c, [0, 60, 0])], [0], 'free', false)
    }
  }

  const togglePause = useCallback(() => {
    const s = S.current
    if (s.mode !== 'flight') return
    s.paused = !s.paused
    setHud((h) => ({ ...h, paused: s.paused }))
  }, [])

  // ── Seleção por clique no desenho: anda pelo raio até achar um bolsão ──
  const pick = useCallback((clientX: number, clientY: number) => {
    const cv = canvasRef.current
    if (!data || !cv) return 0
    const s = S.current
    const rect = cv.getBoundingClientRect()
    const x = ((clientX - rect.left) / rect.width) * 2 - 1
    const y = 1 - ((clientY - rect.top) / rect.height) * 2
    const { r, u } = cameraBasis(s.fwd)
    const ty = Math.tan(FOV / 2), tx = ty * (rect.width / rect.height)
    const d = norm(add(add(s.fwd, mul(r, x * tx)), mul(u, y * ty)))
    const { nx, ny, nz, vox, ids } = data
    const size: V3 = [nx * vox[0], ny * vox[1], nz * vox[2]]
    let t0 = 0, t1 = Infinity
    for (let k = 0; k < 3; k++) {
      if (Math.abs(d[k]) < 1e-9) { if (s.pos[k] < 0 || s.pos[k] > size[k]) return 0; continue }
      const a = (0 - s.pos[k]) / d[k], b = (size[k] - s.pos[k]) / d[k]
      t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b))
    }
    const cutZ = s.cutZ
    for (let t = Math.max(t0, 2); t < t1; t += 0.6) {
      const p = add(s.pos, mul(d, t))
      if (p[2] > cutZ) continue
      const i = Math.floor(p[0] / vox[0]), j = Math.floor(p[1] / vox[1]), k = Math.floor(p[2] / vox[2])
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue
      const id = ids[(k * ny + j) * nx + i]
      if (id) return id
    }
    return 0
  }, [data])

  // ── Mouse, roda e teclado ──
  useEffect(() => {
    const cv = canvasRef.current!
    let drag: { x: number; y: number; moved: number } | null = null
    let hoverRaf = 0
    const s = S.current

    const down = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY, moved: 0 }
      cv.setPointerCapture(e.pointerId)
      s.lastInput = performance.now()
    }
    const move = (e: PointerEvent) => {
      if (!drag) {
        if (hoverRaf) return
        hoverRaf = requestAnimationFrame(() => {
          hoverRaf = 0
          const id = pick(e.clientX, e.clientY)
          if (id !== s.hover) { s.hover = id; setHoverId(id) }
          cv.style.cursor = id ? 'pointer' : 'grab'
        })
        return
      }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y
      drag.x = e.clientX; drag.y = e.clientY
      drag.moved += Math.abs(dx) + Math.abs(dy)
      s.lastInput = performance.now()
      if (s.mode === 'orbit') {
        s.orbit.az -= dx * 0.006
        s.orbit.el = Math.max(-1.45, Math.min(1.45, s.orbit.el + dy * 0.006))
      } else if (s.mode === 'free') {
        s.yaw -= dx * 0.004
        s.pitch = Math.max(-1.5, Math.min(1.5, s.pitch - dy * 0.004))
      }
    }
    const up = (e: PointerEvent) => {
      if (drag && drag.moved < 5 && data) {
        const id = pick(e.clientX, e.clientY)
        const cl = data.clusters.find((c) => c.id === id)
        if (cl) flyTo(cl)
      }
      drag = null
    }
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      s.lastInput = performance.now()
      if (s.mode === 'orbit') s.orbit.dist = Math.max(30, Math.min(s.home.dist * 2.2, s.orbit.dist * Math.exp(e.deltaY * 0.0012)))
      else if (s.mode === 'free') s.pos = add(s.pos, mul(s.fwd, -e.deltaY * 0.12))
    }
    const MOVE = new Set(['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'])
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      const k = e.key.toLowerCase()
      if (k === ' ') {
        e.preventDefault()
        if (s.mode === 'flight') togglePause()
        return
      }
      if (k === 'escape' && s.mode === 'flight') { stopFlight('free'); return }
      if (MOVE.has(k)) {
        e.preventDefault()
        if (s.mode === 'flight') stopFlight('free')
        else if (s.mode === 'orbit') stopFlight('free') // sai da órbita e passa a andar
        s.keys.add(k)
      }
      if (k === 'shift') s.keys.add('shift')
    }
    const ku = (e: KeyboardEvent) => { s.keys.delete(e.key.toLowerCase()) }
    const blur = () => s.keys.clear()

    cv.addEventListener('pointerdown', down)
    cv.addEventListener('pointermove', move)
    cv.addEventListener('pointerup', up)
    cv.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', kd)
    window.addEventListener('keyup', ku)
    window.addEventListener('blur', blur)
    return () => {
      cv.removeEventListener('pointerdown', down)
      cv.removeEventListener('pointermove', move)
      cv.removeEventListener('pointerup', up)
      cv.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', kd)
      window.removeEventListener('keyup', ku)
      window.removeEventListener('blur', blur)
      cancelAnimationFrame(hoverRaf)
    }
  }, [data, pick, flyTo, stopFlight, togglePause])

  // ── Laço de desenho ──
  useEffect(() => {
    if (!data) return
    const cv = canvasRef.current!
    const root = rootRef.current!
    const s = S.current
    let raf = 0
    let last = performance.now()
    let lastHud = 0
    let frames = 0

    const fit = () => {
      const w = Math.max(1, Math.round(root.clientWidth * s.scale))
      const h = Math.max(1, Math.round(root.clientHeight * s.scale))
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h }
    }
    const ro = new ResizeObserver(fit)
    ro.observe(root)
    fit()

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (document.hidden) return
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now

      // qualidade automática: a cada 30 quadros mede quanto a placa de vídeo leva de verdade
      // (o intervalo entre quadros não serve: o navegador pode limitar a 30 por segundo)
      const measure = ++frames % 30 === 0
      if (s.mode === 'flight' && s.flight) {
        if (!s.paused) s.ft += dt
        const fs = flightAt(s.flight, s.ft)
        s.pos = fs.pos
        s.fwd = fs.fwd
        s.fs = fs
        const target = s.flight.stops[fs.leg]
        if (target && target !== s.sel) { s.sel = target; setSel(target) }
        if (fs.done) {
          const after = s.after
          stopFlight(after)
          if (after === 'orbit') { s.orbit = { ...s.home }; s.sel = 0; setSel(0) }
        }
      } else if (s.mode === 'orbit') {
        if (now - s.lastInput > 4000) s.orbit.az += dt * 0.12 // gira sozinho quando ninguém mexe
        s.pos = orbitPos(s.orbit)
        s.fwd = norm(sub(s.orbit.target, s.pos))
      } else {
        s.fwd = [Math.cos(s.pitch) * Math.cos(s.yaw), Math.cos(s.pitch) * Math.sin(s.yaw), Math.sin(s.pitch)]
        const k = s.keys
        const f = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0)
        const r = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0)
        const z = (k.has('e') ? 1 : 0) - (k.has('q') ? 1 : 0)
        if (f || r || z) {
          const { r: right } = cameraBasis(s.fwd)
          const v = (k.has('shift') ? 130 : 45) * dt
          s.pos = add(s.pos, add(add(mul(s.fwd, f * v), mul(right, r * v)), [0, 0, z * v]))
          s.lastInput = now
        }
      }

      const cam: Camera = { pos: s.pos, fwd: s.fwd, fovY: FOV }
      const opts = {
        sel: s.sel, hover: s.hover, time: now / 1000, near: s.mode === 'orbit' ? 1 : 2.5, step: s.scale < 0.6 ? 1 : 0.7, cutZ: s.cutZ,
        vesselT: VESSEL_T, showVessels: s.show.vessels, showAirways: s.show.airways, showEmph: true,
      }
      if (measure && renderer.current) {
        const ms = renderer.current.timeDraw(cam, opts)
        const max = Math.min(window.devicePixelRatio || 1, 2)
        const next = ms > 14 ? Math.max(0.4, s.scale * 0.85) : ms < 6 ? Math.min(max, s.scale * 1.1) : s.scale
        if (Math.abs(next - s.scale) > 0.01) { s.scale = next; fit() }
      } else renderer.current?.draw(cam, opts)

      // etiquetas dos bolsões acompanham a projeção do centróide
      const W = root.clientWidth, H = root.clientHeight
      data.clusters.slice(0, TAGS).forEach((cl, i) => {
        const el = tagRefs.current[i]
        if (!el) return
        const p = project(cl.c, cam, W, H)
        const visible = p && p.z > cl.r * 1.5 && p.x > -20 && p.x < W + 20 && p.y > -20 && p.y < H + 20 && cl.c[2] <= s.cutZ
        if (!visible) { el.style.opacity = '0'; el.style.pointerEvents = 'none'; return }
        el.style.opacity = s.mode === 'flight' && cl.id !== s.sel ? '0.35' : '1'
        el.style.pointerEvents = 'auto'
        el.style.transform = `translate(${p.x}px, ${p.y}px)`
      })

      if (now - lastHud > 110) {
        lastHud = now
        setHud((h) => ({ ...h, mode: s.mode, fs: s.mode === 'flight' ? s.fs : null }))
      }
    }
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); ro.disconnect() }
  }, [data, stopFlight])

  // ── Tela cheia ──
  useEffect(() => {
    const h = () => setFull(document.fullscreenElement === rootRef.current)
    document.addEventListener('fullscreenchange', h)
    return () => document.removeEventListener('fullscreenchange', h)
  }, [])
  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else rootRef.current?.requestFullscreen?.()
  }

  const selected = data?.clusters.find((c) => c.id === sel) ?? null
  const hovered = data?.clusters.find((c) => c.id === hoverId) ?? null
  const laa = data ? (100 * data.lowCm3) / data.lungCm3 : 0
  const maxVol = data?.clusters[0]?.volumeCm3 ?? 1
  const zSize = data ? data.nz * data.vox[2] : 1
  const flying = hud.mode === 'flight' && hud.fs && !hud.fs.dwelling

  return (
    <div className={`voo${full ? ' full' : ''}`} ref={rootRef}>
      <canvas ref={canvasRef} />

      <div className="voo-tags">
        {data?.clusters.slice(0, TAGS).map((cl, i) => (
          <button key={cl.id} ref={(el) => { tagRefs.current[i] = el }} className={`voo-tag${cl.id === sel ? ' on' : ''}`}
            onClick={() => flyTo(cl)} onPointerEnter={() => { S.current.hover = cl.id; setHoverId(cl.id) }}
            onPointerLeave={() => { S.current.hover = 0; setHoverId(0) }}>
            {cl.id}
          </button>
        ))}
      </div>

      <div className="voo-title">
        <div className="kicker">{VOO.n} · {VOO.goal}</div>
        <h1>Bolsões de enfisema</h1>
        {data && (
          <p>
            <b>{data.clusters.length}</b> {data.clusters.length === 1 ? 'bolsão' : 'bolsões'} de enfisema · <b>{fmt(data.lowCm3, 0)} cm³</b> com f ≤ −950 HU · <b>{fmt(laa, 1)}%</b> do pulmão
          </p>
        )}
      </div>

      {data && (
        <div className="voo-panel voo-list">
          <div className="voo-panel-h">Bolsões <span>{data.clusters.length > TAGS ? `${TAGS} maiores de ${data.clusters.length}` : `${data.clusters.length}`}</span></div>
          {data.clusters.length === 0 && <p className="muted small">Nenhum bolsão maior que {fmt(MIN_CM3, 1)} cm³: pulmão sem enfisema visível.</p>}
          {data.clusters.slice(0, TAGS).map((cl) => (
            <button key={cl.id} className={`voo-row${cl.id === sel ? ' on' : ''}${cl.id === hoverId ? ' hover' : ''}`} onClick={() => flyTo(cl)}
              onPointerEnter={() => { S.current.hover = cl.id; setHoverId(cl.id) }} onPointerLeave={() => { S.current.hover = 0; setHoverId(0) }}>
              <span className="n">{cl.id}</span>
              <span className="what">
                <b>{fmt(cl.volumeCm3, cl.volumeCm3 < 10 ? 1 : 0)} cm³</b>
                <i>{cl.side}, terço {cl.level}</i>
              </span>
              <span className="bar"><span style={{ width: `${Math.max(4, (100 * cl.volumeCm3) / maxVol)}%` }} /></span>
            </button>
          ))}
        </div>
      )}

      {data && (
        <div className="voo-panel voo-math" key={flying ? 'curva' : selected ? `b${selected.id}` : 'nivel'}>
          {flying && hud.fs ? <CurveCard fs={hud.fs} legs={hud.legs} />
            : selected ? <ClusterCard cl={selected} data={data} onOpenSlice={onOpenSlice} />
            : <LevelCard data={data} hovered={hovered} lungL={lungL} />}
        </div>
      )}

      {data && (
        <div className="voo-bar">
          {hud.mode === 'flight' ? (
            <>
              <button className="vbtn primary" onClick={togglePause}>{hud.paused ? '▶  Continuar' : '❚❚  Pausar'}</button>
              <button className="vbtn" onClick={() => stopFlight('free')}>■  Parar aqui</button>
            </>
          ) : (
            <button className="vbtn primary" onClick={tour} disabled={!data.clusters.length}>▶  Percorrer os bolsões</button>
          )}
          <div className="seg">
            <button className={hud.mode === 'orbit' ? 'on' : ''} onClick={() => setMode('orbit')}>Por fora</button>
            <button className={hud.mode === 'free' ? 'on' : ''} onClick={() => setMode('free')}>Por dentro</button>
          </div>
          <button className={`vbtn toggle${show.vessels ? ' on' : ''}`} onClick={() => setShow((v) => ({ ...v, vessels: !v.vessels }))}>
            <span className="sw" style={{ background: '#cc5463' }} />Vasos
          </button>
          <button className={`vbtn toggle${show.airways ? ' on' : ''}`} onClick={() => setShow((v) => ({ ...v, airways: !v.airways }))}>
            <span className="sw" style={{ background: '#e6dfcf' }} />Brônquios
          </button>
          <button className={`vbtn toggle${cut !== null ? ' on' : ''}`} onClick={() => setCut((c) => (c === null ? zSize * 0.55 : null))}>
            <span className="sw" style={{ background: '#9aa1aa' }} />Corte
          </button>
          {cut !== null && (
            <label className="cut">
              <input type="range" min={0} max={zSize} step={data.vox[2]} value={cut} onChange={(e) => setCut(Number(e.target.value))} />
              <span className="mono">fatia {data.k0 + Math.round(cut / data.vox[2] - 0.5) + 1}</span>
            </label>
          )}
          <button className="vbtn icon" onClick={toggleFull} title="Tela cheia">{full ? '⤡' : '⤢'}</button>
        </div>
      )}

      {data && (
        <div className="voo-hint">
          {hud.mode === 'orbit' && 'arraste para girar · roda para aproximar · clique num bolsão para ir até ele · W A S D para entrar'}
          {hud.mode === 'free' && 'arraste para olhar · W A S D anda · Q E desce e sobe · Shift acelera · clique num bolsão para ir até ele'}
          {hud.mode === 'flight' && 'espaço pausa · Esc ou W A S D assume o controle'}
        </div>
      )}

      {(!data || glError) && (
        <div className="voo-loading">
          <div className="box">
            {glError ? <><b>Não deu para abrir o 3D</b><span>{glError}</span></> : <><b>{loading ?? 'Montando o pulmão em 3D'}…</b><span>separando os bolsões de f ≤ −950 HU em três dimensões</span></>}
            {!glError && <div className="track"><div /></div>}
          </div>
        </div>
      )}
    </div>
  )
}

const stepHref = (k: (typeof STEPS)[number]['key']) => HREF.step(k)

/** Sem nada selecionado: o caminho do cálculo até as bolhas, e a superfície de nível. */
function LevelCard({ data, hovered, lungL }: { data: Volume3D; hovered: Cluster | null; lungL: number | null }) {
  const laa = (100 * data.lowCm3) / data.lungCm3
  const chain: { k: (typeof STEPS)[number]['key']; tex: string; text: string }[] = [
    { k: 'gradiente', tex: String.raw`\|\nabla f\|`, text: 'acende a parede do pulmão' },
    { k: 'curva', tex: String.raw`f = c^*`, text: 'contorna o pulmão P' },
    { k: 'ajuste', tex: String.raw`\min E`, text: 'suaviza a área A(z), com Lagrange' },
    { k: 'volume', tex: String.raw`\textstyle\int A\,dz`, text: lungL ? `mede o pulmão: ${fmt(lungL, 2)} L` : 'mede o pulmão' },
    { k: 'enfisema', tex: String.raw`f \le -950`, text: `ar demais: ${fmt(laa, 1)}% do pulmão` },
  ]
  return (
    <>
      <div className="voo-panel-h">Como o cálculo chega aqui <span>clique para ver a conta</span></div>
      <ol className="chain">
        {chain.map((c) => {
          const s = STEPS.find((x) => x.key === c.k)!
          return (
            <li key={c.k}>
              <a href={stepHref(c.k)}>
                <span className="n">{s.n}</span>
                <span className="what"><b>{s.label}</b> {c.text}</span>
                <Tex inline className="t-tex">{c.tex}</Tex>
              </a>
            </li>
          )
        })}
        <li className="here">
          <span className="n">{VOO.n}</span>
          <span className="what"><b>Bolsões</b> cada pedaço conexo de f ≤ −950 em 3D</span>
          <Tex inline className="t-tex">{String.raw`\iiint_B dV`}</Tex>
        </li>
      </ol>

      <div className="voo-panel-h sub">Superfície de nível <span>f(x, y, z) = −950</span></div>
      <p>Cada bolsão é uma região onde a densidade fica abaixo de −950 HU, separada do resto do pulmão pela superfície de nível. A parede dele é desenhada translúcida, como o tecido fino que sobra; o bolsão escolhido acende em laranja.</p>
      <Tex className="formula slim">{String.raw`B = \{(x,y,z) \in P : f(x,y,z) \le -950\}`}</Tex>
      <p>Para iluminar cada ponto da superfície, a normal vem do gradiente, como na etapa 01, agora com três variáveis:</p>
      <Tex className="formula slim">{String.raw`\vec n = -\frac{\nabla F}{\|\nabla F\|},\quad \nabla F = \left(\tfrac{\partial F}{\partial x}, \tfrac{\partial F}{\partial y}, \tfrac{\partial F}{\partial z}\right)`}</Tex>

      <div className="voo-panel-h sub">A luz também é cálculo <span>lanterna na câmera</span></div>
      <p>A luz sai da câmera, como num broncoscópio, e enfraquece com o quadrado da distância d. O quanto cada ponto recebe vem do produto escalar entre a normal e a direção da luz:</p>
      <Tex className="formula slim">{String.raw`I = \frac{\max(\vec n \cdot \vec L,\,0)}{1 + (d/d_0)^2}`}</Tex>
      <p>O relevo da parede vem do próprio exame: a parte do gradiente da densidade que é tangente à superfície entorta um pouco a normal.</p>
      <Tex className="formula slim">{String.raw`\vec n' \propto \vec n - k\,\big(\nabla f - (\nabla f\cdot\vec n)\,\vec n\big)`}</Tex>
      <p className="muted small">
        {hovered
          ? <>Bolsão {hovered.id}: {fmt(hovered.volumeCm3, 1)} cm³, pulmão {hovered.side}. Clique para ir até ele.</>
          : <>{data.totalClusters.toLocaleString('pt-BR')} pedaços conexos no total. {data.clusters.length ? <>Desenhamos os {data.clusters.length} com mais de {fmt(MIN_CM3, 1)} cm³</> : <>Nenhum passa de {fmt(MIN_CM3, 1)} cm³: pulmão sem bolsões</>}; os {data.airwayPieces} que encostam na traqueia ou nos brônquios são via aérea, não enfisema.</>}
      </p>
    </>
  )
}

/** Um bolsão: volume como integral tripla e centróide. */
function ClusterCard({ cl, data, onOpenSlice }: { cl: Cluster; data: Volume3D; onOpenSlice: (i: number) => void }) {
  const [dx, dy, dz] = data.vox
  const vMm3 = dx * dy * dz
  const c = useMemo(() => cl.c.map((v) => v) as V3, [cl])
  // fatia do exame que passa pelo centróide (base 0), a mesma conta do rótulo do corte
  const centerSlice = data.k0 + Math.max(0, Math.round(cl.c[2] / data.vox[2] - 0.5))
  const frac = (100 * cl.volumeCm3) / data.lungCm3
  return (
    <>
      <div className="voo-panel-h col">Bolsão {cl.id}<span>pulmão {cl.side} · terço {cl.level} · fatias {cl.slices[0]} a {cl.slices[1]}</span></div>
      <div className="voo-big"><b>{fmt(cl.volumeCm3, cl.volumeCm3 < 10 ? 2 : 1)}</b> cm³</div>
      <p>O volume é uma integral tripla sobre o bolsão. Cada voxel é uma caixinha Δx·Δy·Δz, e a integral vira uma soma:</p>
      <Tex className="formula slim">{String.raw`\begin{aligned} V &= \iiint_B dV \approx N\,\Delta x\,\Delta y\,\Delta z \\ &= ${cl.voxels.toLocaleString('pt-BR').replace(/\./g, '\\,')} \times ${tn(vMm3, 2)}\ \text{mm}^3 \end{aligned}`}</Tex>
      <p>O centro é o centróide, a média de x, y e z ponderada pelo volume:</p>
      <Tex className="formula slim">{String.raw`\begin{aligned} \bar x &= \frac{1}{V}\iiint_B x\,dV \\ (\bar x, \bar y, \bar z) &= (${tn(c[0], 0)},\ ${tn(c[1], 0)},\ ${tn(c[2], 0)})\ \text{mm} \end{aligned}`}</Tex>
      <p>Comparado ao pulmão inteiro (a mesma razão de integrais do %LAA, só que para um bolsão):</p>
      <Tex className="formula slim">{String.raw`\frac{V_B}{V_P} = \frac{${tn(cl.volumeCm3, 1)}\ \text{cm}^3}{${tn(data.lungCm3, 0)}\ \text{cm}^3} = ${tn(frac, frac < 0.1 ? 3 : 2)}\%`}</Tex>
      <div className="voo-facts">
        <div><span>densidade média</span><b>{fmt(cl.meanHu, 0)} HU</b></div>
        <div><span>esfera de mesmo volume</span><b>r = {fmt(cl.r, 1)} mm</b></div>
      </div>
      <button className="vbtn see-slice" onClick={() => onOpenSlice(centerSlice)}>
        Ver na tomografia · fatia {centerSlice + 1} <span>→</span>
      </button>
    </>
  )
}

/** Durante o voo: a curva r(t), o comprimento de arco e a velocidade. */
function CurveCard({ fs, legs }: { fs: FlightState; legs: number }) {
  return (
    <>
      <div className="voo-panel-h">A câmera numa curva <span>trecho {fs.leg + 1} de {legs}</span></div>
      <p>Cada trecho do caminho é um polinômio cúbico em t ∈ [0, 1]. Nas emendas r e r′ são contínuas, por isso o voo não dá trancos:</p>
      <Tex className="formula slim">{String.raw`\vec r_i(t) = \vec a_i + \vec b_i\,t + \vec c_i\,t^2 + \vec d_i\,t^3`}</Tex>
      <p>Para controlar a velocidade, medimos o comprimento de arco:</p>
      <Tex className="formula slim">{String.raw`s(t) = \int_0^{t} \|\vec r\,'(\tau)\|\,d\tau = ${tn(fs.s, 0)}\ \text{de}\ ${tn(fs.L, 0)}\ \text{mm}`}</Tex>
      <div className="voo-facts">
        <div><span>t</span><b>{fmt(fs.u, 2)}</b></div>
        <div><span>velocidade ‖r′‖</span><b>{fmt(fs.speed, 0)} mm/s</b></div>
      </div>
      <div className="voo-progress"><div style={{ width: `${(100 * fs.s) / (fs.L || 1)}%` }} /></div>
    </>
  )
}
