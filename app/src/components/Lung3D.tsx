import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { add, dot, flightAt, makeFlight, mul, norm, sub, len, type Flight, type FlightState } from '../lib/flight'
import { cameraBasis, LungRenderer, project, type Camera } from '../lib/render3d'
import { fmt, VOO } from '../lib/ui'
import { sdOf, type Cluster, type V3, type Volume3D } from '../lib/volume3d'
import SlicePanel, { axisLen, type CutAxis } from './SlicePanel'

type Mode = 'orbit' | 'free' | 'flight'
type Lens = 'in' | 'out' | null // trecho do voo que entra num bolsão (a ótica abre) ou sai dele (fecha)
const AXIS_N: Record<CutAxis, number> = { axial: 1, coronal: 2, sagital: 3 }
const AXIS_DIM: Record<CutAxis, number> = { axial: 2, coronal: 1, sagital: 0 }

const FOV = (50 * Math.PI) / 180
const FOV_IN = (88 * Math.PI) / 180 // dentro do bolsão: grande-angular, como a ótica de um endoscópio
const TAGS = 12 // quantos bolsões ganham etiqueta na tela
const TOUR = 8 // quantos o passeio visita
const MAP_FOV = (38 * Math.PI) / 180
const MAP_H = 230 // altura do mapa (px)

interface Hud {
  mode: Mode
  fs: FlightState | null
  legs: number
  tour: boolean
  paused: boolean
  inside: number // bolsão em que a câmera está (0 = fora)
}

/** Distância com sinal (mm) do campo k (0 pulmão, 1 vias aéreas, 2 bolsões, 3 vasos) em p, interpolada como na placa de vídeo. */
function fieldAt(d: Volume3D, p: V3, k: number) {
  const g = [p[0] / d.vox[0] - 0.5, p[1] / d.vox[1] - 0.5, p[2] / d.vox[2] - 0.5]
  const n = [d.nx, d.ny, d.nz]
  const i0 = g.map((v, a) => Math.max(0, Math.min(n[a] - 1, Math.floor(v))))
  const i1 = i0.map((v, a) => Math.min(n[a] - 1, v + 1))
  const f = g.map((v, a) => Math.max(0, Math.min(1, v - i0[a])))
  let s = 0
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? i1[0] : i0[0], y = c & 2 ? i1[1] : i0[1], z = c & 4 ? i1[2] : i0[2]
    const w = (c & 1 ? f[0] : 1 - f[0]) * (c & 2 ? f[1] : 1 - f[1]) * (c & 4 ? f[2] : 1 - f[2])
    s += w * d.tex[((z * d.ny + y) * d.nx + x) * 4 + k]
  }
  return sdOf(s)
}

/** Direção em que o campo k cresce em p (para dentro do bolsão), por diferenças centrais. */
function fieldNormal(d: Volume3D, p: V3, k: number): V3 {
  const h = 0.6
  const g: V3 = [
    fieldAt(d, [p[0] + h, p[1], p[2]], k) - fieldAt(d, [p[0] - h, p[1], p[2]], k),
    fieldAt(d, [p[0], p[1] + h, p[2]], k) - fieldAt(d, [p[0], p[1] - h, p[2]], k),
    fieldAt(d, [p[0], p[1], p[2] + h], k) - fieldAt(d, [p[0], p[1], p[2] - h], k),
  ]
  const n = len(g)
  return n > 1e-6 ? mul(g, 1 / n) : [0, 0, 0]
}

/** Número do bolsão em p (procura num cubinho em volta, porque a parede suavizada passa um pouco da máscara). */
function idNear(d: Volume3D, p: V3) {
  const ci = Math.floor(p[0] / d.vox[0]), cj = Math.floor(p[1] / d.vox[1]), ck = Math.floor(p[2] / d.vox[2])
  for (let r = 0; r <= 2; r++)
    for (let k = ck - r; k <= ck + r; k++) for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
      if (i < 0 || j < 0 || k < 0 || i >= d.nx || j >= d.ny || k >= d.nz) continue
      const id = d.ids[(k * d.ny + j) * d.nx + i]
      if (id) return id
    }
  return 0
}

/** Gira v em torno do eixo unitário a pelo ângulo th (fórmula de Rodrigues). */
function rotate(v: V3, a: V3, th: number): V3 {
  const c = Math.cos(th), s = Math.sin(th), k = (1 - c) * (a[0] * v[0] + a[1] * v[1] + a[2] * v[2])
  const x: V3 = [a[1] * v[2] - a[2] * v[1], a[2] * v[0] - a[0] * v[2], a[0] * v[1] - a[1] * v[0]]
  return [v[0] * c + x[0] * s + a[0] * k, v[1] * c + x[1] * s + a[1] * k, v[2] * c + x[2] * s + a[2] * k]
}

interface Orbit { target: V3; dist: number; az: number; el: number }

/** Etiqueta com o corte ligado: só os bolsões que o plano atravessa (os outros estão escondidos atrás da face ou foram tirados). */
function onCut(s: { cutAxis: number; cutPos: number }, cl: Cluster) {
  if (!s.cutAxis) return true
  const k = s.cutAxis === 1 ? 2 : s.cutAxis === 2 ? 1 : 0
  return cl.box[0][k] <= s.cutPos && s.cutPos <= cl.box[1][k]
}

/** O ponto p está na parte que o corte tirou? (axial tira z > corte, coronal y < corte, sagital x < corte) */
function cutAway(s: { cutAxis: number; cutPos: number }, p: V3, margin = 0) {
  return s.cutAxis === 1 ? p[2] > s.cutPos + margin : s.cutAxis === 2 ? p[1] < s.cutPos - margin : s.cutAxis === 3 ? p[0] < s.cutPos - margin : false
}
/** Aproxima a de b com taxa k por segundo, do mesmo jeito em qualquer taxa de quadros: 1 − e^(−k·dt). */
const damp = (a: number, b: number, k: number, dt: number) => a + (b - a) * (1 - Math.exp(-k * dt))
const orbitPos = (o: Orbit): V3 => add(o.target, mul([Math.cos(o.el) * Math.cos(o.az), Math.cos(o.el) * Math.sin(o.az), Math.sin(o.el)], o.dist))

/** O pulmão em 3D: girar por fora, voar por dentro e visitar cada bolsão de enfisema. */
export default function Lung3D({ data, loading, onOpenSlice }: {
  data: Volume3D | null
  loading: string | null
  lungL: number | null // volume do pulmão pela integral de A(z) (etapa 4), em litros
  onOpenSlice: (index: number) => void // abre a fatia (base 0) na etapa do enfisema
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const tagRefs = useRef<(HTMLButtonElement | null)[]>([])
  const mapRef = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<LungRenderer | null>(null)
  const [glError, setGlError] = useState<string | null>(null)

  const [hud, setHud] = useState<Hud>({ mode: 'orbit', fs: null, legs: 0, tour: false, paused: false, inside: 0 })
  const [sel, setSel] = useState(0)
  const [show, setShow] = useState({ vessels: true, airways: true, emph: true })
  const [cut, setCut] = useState<{ axis: CutAxis; index: number } | null>(null) // plano de corte ou null
  const [full, setFull] = useState(false)
  const [lamp, setLamp] = useState(1) // intensidade da lanterna dentro do bolsão
  // tela de toque (celular, tablet): joystick para andar, botões de subir e descer, pinça para aproximar
  const [touch] = useState(() => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches)
  const thumbRef = useRef<HTMLDivElement>(null)

  // Estado que muda a cada quadro fica em ref (não re-renderiza o React 60 vezes por segundo)
  const S = useRef({
    mode: 'orbit' as Mode,
    orbit: { target: [0, 0, 0], dist: 600, az: -Math.PI / 2, el: 0.12 } as Orbit,
    orbitT: { target: [0, 0, 0], dist: 600, az: -Math.PI / 2, el: 0.12 } as Orbit, // para onde a órbita vai (o mouse mexe aqui; a órbita segue suave)
    home: { target: [0, 0, 0], dist: 600, az: -Math.PI / 2, el: 0.12 } as Orbit,
    pos: [0, 0, 0] as V3,
    fwd: [0, 1, 0] as V3,
    yaw: 0,
    pitch: 0,
    yawT: 0,
    pitchT: 0,
    vel: [0, 0, 0] as V3, // velocidade (mm/s) no modo livre, com inércia
    push: 0, // avanço pendente da roda (mm), gasto aos poucos
    pointerIn: false, // mouse sobre o 3D: não gira sozinho (as etiquetas não fogem do cursor)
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
    show: { vessels: true, airways: true, emph: true },
    cutAxis: 0,
    cutPos: 0, // mm, suavizado
    cutTarget: 0,
    scale: Math.min(window.devicePixelRatio || 1, 1.5),
    scaledAt: 0, // quando a resolução mudou pela última vez (ms)
    still: 0, // desde quando nada se mexe (ms): parado, desenha em resolução cheia
    sharp: false, // o quadro na tela já é o de resolução cheia
    lastKey: '',
    inK: 0, // 0..1, suavizado: quanto a câmera está dentro de um bolsão
    inId: 0,
    inRange: 15,
    lock: 0, // bolsão que segura a câmera: andando, a parede não deixa sair (só o botão Sair)
    lockMargin: 1.5, // quanto a câmera fica longe da parede (mm)
    lamp: 1, // intensidade da lanterna (1 = normal)
    joy: [0, 0] as [number, number], // joystick de toque: x vira de lado, y anda para a frente (−1..1)
    lift: 0, // botões de toque: sobe (+1) ou desce (−1)
    fov: FOV,
    lookAround: [] as boolean[], // paradas dentro de um bolsão: a câmera olha em volta
    lensLegs: [] as Lens[], // trechos que entram num bolsão ou saem dele: a ótica abre ou fecha no fim/começo
    lens: 0, // 0..1: ótica do endoscópio (vinheta, grande-angular, distorção)
    aspect: 1.6, // largura/altura da imagem principal
    map: null as { key: string; img: HTMLCanvasElement; cam: Camera } | null, // mapa do bolsão já desenhado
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
    s.orbitT = { ...home }
    s.mode = 'orbit'
    s.flight = null
    s.tour = false
    s.sel = 0
    s.lastInput = performance.now()
    setSel(0)
    setCut(null)
    setHud({ mode: 'orbit', fs: null, legs: 0, tour: false, paused: false, inside: 0 })
  }, [data])

  useEffect(() => { S.current.show = show }, [show])
  useEffect(() => { S.current.lamp = lamp }, [lamp])
  useEffect(() => {
    const s = S.current
    if (!cut || !data) { s.cutAxis = 0; return }
    const dim = AXIS_DIM[cut.axis]
    const pos = (cut.index + 0.5) * data.vox[dim]
    if (s.cutAxis !== AXIS_N[cut.axis]) s.cutPos = pos // eixo novo: o plano já começa no lugar
    s.cutAxis = AXIS_N[cut.axis]
    s.cutTarget = pos
  }, [cut, data])

  // ── Voos ──
  const startFlight = useCallback((points: V3[], looks: V3[], stops: number[], after: 'free' | 'orbit', tour: boolean, dwells?: number[],
    lookAround: boolean[] = [], { lens = [] as Lens[], speed, maxTravel }: { lens?: Lens[]; speed?: number; maxTravel?: number } = {}) => {
    const s = S.current
    s.flight = makeFlight(points, looks, stops, { dwells, speed, maxTravel, minTravel: maxTravel ? 1.1 : 1.6 })
    s.lookAround = lookAround
    s.lensLegs = lens
    s.ft = 0
    s.lock = 0 // voo (entrar, sair, tour) passa pela parede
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

  // Entrar no bolsão: um zoom só, de onde a câmera está até o ponto mais fundo. No fim do caminho a
  // ótica do endoscópio fecha em volta da imagem e a parede troca de textura; lá dentro a câmera fica
  // parada, para o médico explorar. (O passeio automático ainda para do lado de fora e olha em volta.)
  const DWELL_OUT = 2.2, DWELL_IN = 6
  const inLook = (cl: Cluster, vp: V3): V3 => {
    let dir = sub(cl.inner, vp)
    if (len(dir) < 1e-3) dir = sub(cl.c, vp)
    return add(cl.inner, mul(norm(dir), 40))
  }

  // Ir até um bolsão: chega do lado de fora olhando para ele, para um instante e entra.
  // Se a câmera está dentro de outro bolsão, primeiro sai dele pelo caminho de onde olha.
  const flyTo = useCallback((cl: Cluster) => {
    const s = S.current
    s.sel = cl.id
    setSel(cl.id)
    if (s.inId === cl.id && s.inK > 0.5) return // já está dentro dele
    const points: V3[] = [s.pos], looks: V3[] = [add(s.pos, mul(s.fwd, 80))], stops: number[] = [], dwells: number[] = [], lens: Lens[] = []
    const cur = s.inK > 0.5 ? data?.clusters.find((c) => c.id === s.inId) : undefined
    let from = s.pos
    if (cur) {
      const out = add(cur.c, mul(norm(sub(cl.c, cur.c)), Math.max(22, Math.min(95, cur.r * 3.2 + 18))))
      points.push(out); looks.push(cl.c); stops.push(cl.id); dwells.push(0.15); lens.push('out')
      from = out
    }
    const vp = viewpoint(cl, from)
    if (len(sub(vp, from)) > 8) { points.push(vp); looks.push(cl.c); stops.push(cl.id); dwells.push(0.35); lens.push(null) }
    points.push(cl.inner); looks.push(inLook(cl, vp)); stops.push(cl.id); dwells.push(0); lens.push('in')
    startFlight(points, looks, stops, 'free', false, dwells, [], { lens, speed: 160, maxTravel: 2.4 })
  }, [data, startFlight])

  // Sair do bolsão: a câmera recua para fora dele (a ótica fecha) e, sem parar, volta para a vista de
  // longe do pulmão inteiro, olhando para ele. O bolsão continua selecionado.
  const exitBulla = useCallback(() => {
    const s = S.current
    const cl = data?.clusters.find((c) => c.id === s.inId)
    if (!cl) return
    const home = orbitPos(s.home)
    const away = norm(sub(home, cl.c))
    const vp = add(cl.c, mul(away, Math.max(18, Math.min(60, cl.r * 2.2 + 12)))) // saída pelo lado de quem vai para casa
    startFlight([s.pos, vp, home], [add(s.pos, mul(s.fwd, 80)), cl.c, s.home.target], [cl.id, 0], 'orbit', false, [0, 0], [],
      { lens: ['out', null], speed: 220, maxTravel: 2.6 })
  }, [data, startFlight])

  const flyHome = useCallback(() => {
    const s = S.current
    s.sel = 0
    setSel(0)
    s.orbit = { ...s.home }
    startFlight([s.pos, orbitPos(s.home)], [add(s.pos, mul(s.fwd, 80)), s.home.target], [0], 'orbit', false, undefined, [], { lens: [s.inK > 0.5 ? 'out' : null], speed: 260, maxTravel: 2.6 })
  }, [startFlight])

  // Voa até uma órbita (para mostrar a face do corte de frente)
  const flyOrbit = useCallback((o: Orbit) => {
    const s = S.current
    s.orbit = { ...o }
    startFlight([s.pos, orbitPos(o)], [add(s.pos, mul(s.fwd, 80)), o.target], [0], 'orbit', false, undefined, [], { lens: [s.inK > 0.5 ? 'out' : null], speed: 260, maxTravel: 2.6 })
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
    const dwells: number[] = [], around: boolean[] = []
    let prev = s.pos
    for (const cl of order) {
      // de fora, depois por dentro
      const vp = viewpoint(cl, prev)
      points.push(vp); looks.push(cl.c); stops.push(cl.id); dwells.push(DWELL_OUT); around.push(false)
      points.push(cl.inner); looks.push(inLook(cl, vp)); stops.push(cl.id); dwells.push(DWELL_IN); around.push(true)
      prev = cl.inner
    }
    points.push(orbitPos(s.home)); looks.push(s.home.target); stops.push(0); dwells.push(0); around.push(false)
    const lens: Lens[] = around.map((a, i) => (a ? 'in' : i > 0 && around[i - 1] ? 'out' : null))
    startFlight(points, looks, stops, 'orbit', true, dwells, around, { lens })
  }, [data, startFlight])

  const stopFlight = useCallback((to: 'free' | 'orbit' = 'free') => {
    const s = S.current
    s.flight = null
    s.tour = false
    if (to === 'orbit') {
      const d = sub(s.pos, s.orbit.target)
      const r = len(d) || 1
      s.orbit = { ...s.orbit, dist: r, az: Math.atan2(d[1], d[0]), el: Math.asin(Math.max(-1, Math.min(1, d[2] / r))) }
      s.orbitT = { ...s.orbit }
      s.mode = 'orbit'
    } else {
      s.yaw = s.yawT = Math.atan2(s.fwd[1], s.fwd[0])
      s.pitch = s.pitchT = Math.asin(Math.max(-1, Math.min(1, s.fwd[2])))
      s.vel = [0, 0, 0]
      s.push = 0
      s.mode = 'free'
    }
    s.lastInput = performance.now()
    setHud((h) => ({ ...h, mode: s.mode, tour: false, paused: false, fs: null }))
  }, [])

  const setMode = (m: 'orbit' | 'free') => {
    const s = S.current
    if (m === 'orbit') flyHome() // sempre volta para a vista de frente
    else if (s.mode === 'orbit') {
      // entra no pulmão: voa até o centro, olhando para a frente
      const c = s.home.target
      startFlight([s.pos, add(c, [0, -40, 10])], [add(s.pos, mul(s.fwd, 80)), add(c, [0, 60, 0])], [0], 'free', false, undefined, [], { speed: 200, maxTravel: 2.6 })
    }
  }

  // Corte: liga num plano que passa pelo bolsão escolhido (ou pelo meio) e leva a câmera para ver a face de frente
  const viewCut = useCallback((axis: CutAxis) => {
    const s = S.current
    const o: Orbit = { ...s.home, target: [...s.home.target] as V3 }
    if (axis === 'axial') { o.el = 0.95; o.dist = s.home.dist * 0.95 }
    else if (axis === 'coronal') { o.az = -Math.PI / 2; o.el = 0.12 }
    else { o.az = Math.PI; o.el = 0.12 }
    flyOrbit(o)
  }, [flyOrbit])
  const openCut = useCallback((axis: CutAxis) => {
    if (!data) return
    const dim = AXIS_DIM[axis]
    const cl = data.clusters.find((c) => c.id === S.current.sel)
    const n = axisLen(data, axis)
    const mid = cl ? cl.c[dim] / data.vox[dim] - 0.5 : data.lungCenter[dim] / data.vox[dim] - 0.5
    setCut({ axis, index: Math.max(0, Math.min(n - 1, Math.round(mid))) })
    viewCut(axis)
  }, [data, viewCut])

  const togglePause = useCallback(() => {
    const s = S.current
    if (s.mode !== 'flight') return
    s.paused = !s.paused
    setHud((h) => ({ ...h, paused: s.paused }))
  }, [])

  const deselect = useCallback(() => {
    S.current.sel = 0
    setSel(0)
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
    if (s.inK > 0.5) return 0 // de dentro, a parede é opaca: não dá para escolher outro bolsão
    const ty = Math.tan(s.fov / 2), tx = ty * (rect.width / rect.height)
    const d = norm(add(add(s.fwd, mul(r, x * tx)), mul(u, y * ty)))
    const { nx, ny, nz, vox, ids } = data
    const size: V3 = [nx * vox[0], ny * vox[1], nz * vox[2]]
    let t0 = 0, t1 = Infinity
    for (let k = 0; k < 3; k++) {
      if (Math.abs(d[k]) < 1e-9) { if (s.pos[k] < 0 || s.pos[k] > size[k]) return 0; continue }
      const a = (0 - s.pos[k]) / d[k], b = (size[k] - s.pos[k]) / d[k]
      t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b))
    }
    for (let t = Math.max(t0, 2); t < t1; t += 0.6) {
      const p = add(s.pos, mul(d, t))
      if (cutAway(s, p)) continue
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

    // dedos na tela: com dois, a pinça aproxima (por fora) ou anda para a frente e para trás (por dentro)
    const fingers = new Map<number, { x: number; y: number }>()
    let pinch = 0
    const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) }
    const down = (e: PointerEvent) => {
      cv.setPointerCapture(e.pointerId)
      s.lastInput = performance.now()
      if (e.pointerType === 'touch') {
        fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
        if (fingers.size === 2) { pinch = spread(); drag = null; return }
        if (fingers.size > 2) return
      }
      drag = { x: e.clientX, y: e.clientY, moved: 0 }
    }
    const move = (e: PointerEvent) => {
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (fingers.size >= 2 && pinch > 0) {
        const d = spread()
        s.lastInput = performance.now()
        if (s.mode === 'orbit') s.orbitT.dist = Math.max(30, Math.min(s.home.dist * 2.2, s.orbitT.dist * (pinch / d)))
        else if (s.mode === 'free') s.push = Math.max(-80, Math.min(80, s.push + (d - pinch) * (s.inK > 0.5 ? 0.06 : 0.35)))
        pinch = d
        return
      }
      if (!drag) {
        if (e.pointerType === 'touch') return
        if (hoverRaf) return
        hoverRaf = requestAnimationFrame(() => {
          hoverRaf = 0
          const id = pick(e.clientX, e.clientY)
          if (id !== s.hover) s.hover = id
          cv.style.cursor = id ? 'pointer' : 'grab'
        })
        return
      }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y
      drag.x = e.clientX; drag.y = e.clientY
      drag.moved += Math.abs(dx) + Math.abs(dy)
      s.lastInput = performance.now()
      if (s.mode === 'orbit') {
        s.orbitT.az -= dx * 0.006
        s.orbitT.el = Math.max(-1.45, Math.min(1.45, s.orbitT.el + dy * 0.006))
      } else if (s.mode === 'free') {
        s.yawT -= dx * 0.004
        s.pitchT = Math.max(-1.5, Math.min(1.5, s.pitchT - dy * 0.004))
      }
    }
    const up = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        const was = fingers.size
        fingers.delete(e.pointerId)
        if (was >= 2) {
          // saiu da pinça: o dedo que ficou continua girando, sem virar um toque
          pinch = 0
          const rest = [...fingers.values()][0]
          drag = rest ? { x: rest.x, y: rest.y, moved: 99 } : null
          return
        }
      }
      if (drag && drag.moved < (e.pointerType === 'touch' ? 10 : 5) && data) {
        const id = pick(e.clientX, e.clientY)
        const cl = data.clusters.find((c) => c.id === id)
        if (cl) flyTo(cl)
        else if (s.mode !== 'flight' && s.inK < 0.5) deselect() // clique no vazio: tira a seleção
      }
      drag = null
    }
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      s.lastInput = performance.now()
      if (s.mode === 'orbit') s.orbitT.dist = Math.max(30, Math.min(s.home.dist * 2.2, s.orbitT.dist * Math.exp(e.deltaY * 0.0012)))
      else if (s.mode === 'free') s.push = Math.max(-80, Math.min(80, s.push - e.deltaY * (s.inK > 0.5 ? 0.03 : 0.12)))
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
      if (k === 'escape' && s.inK < 0.5) { deselect(); return }
      if (MOVE.has(k)) {
        e.preventDefault()
        if (s.mode === 'flight') stopFlight('free')
        else if (s.mode === 'orbit') stopFlight('free') // sai da órbita e passa a andar
        s.keys.add(k)
      }
      if (k === 'shift') s.keys.add('shift')
      if (s.inK > 0.5 && (k === '-' || k === '=' || k === '+')) setLamp((l) => Math.max(0.3, Math.min(3, +(l + (k === '-' ? -0.2 : 0.2)).toFixed(2))))
    }
    const ku = (e: KeyboardEvent) => { s.keys.delete(e.key.toLowerCase()) }
    const blur = () => s.keys.clear()
    const root = rootRef.current!
    const enter = () => { s.pointerIn = true; s.lastInput = performance.now() }
    const leave = () => { s.pointerIn = false; s.hover = 0; s.lastInput = performance.now() }
    root.addEventListener('pointerenter', enter)
    root.addEventListener('pointerleave', leave)

    cv.addEventListener('pointerdown', down)
    cv.addEventListener('pointermove', move)
    cv.addEventListener('pointerup', up)
    const cancel = (e: PointerEvent) => { fingers.delete(e.pointerId); pinch = 0; drag = null }
    cv.addEventListener('pointercancel', cancel)
    cv.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', kd)
    window.addEventListener('keyup', ku)
    window.addEventListener('blur', blur)
    return () => {
      cv.removeEventListener('pointerdown', down)
      cv.removeEventListener('pointermove', move)
      cv.removeEventListener('pointerup', up)
      cv.removeEventListener('pointercancel', cancel)
      cv.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', kd)
      window.removeEventListener('keyup', ku)
      window.removeEventListener('blur', blur)
      root.removeEventListener('pointerenter', enter)
      root.removeEventListener('pointerleave', leave)
      cancelAnimationFrame(hoverRaf)
    }
  }, [data, pick, flyTo, stopFlight, togglePause, deselect])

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

    const maxScale = () => Math.min(window.devicePixelRatio || 1, 2)
    const fit = (k = s.sharp ? maxScale() : s.scale) => {
      const w = Math.max(1, Math.round(root.clientWidth * k))
      const h = Math.max(1, Math.round(root.clientHeight * k))
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; s.lastKey = '' }
    }
    const ro = new ResizeObserver(() => fit())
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
        if (fs.dwelling && s.lookAround[fs.leg] && fs.dwellDur > 0) {
          // parado dentro do bolsão: olha para os lados e para cima e para baixo, voltando ao centro no fim
          const x = Math.min(1, fs.dwellT / fs.dwellDur)
          const { r: right } = cameraBasis(fs.fwd)
          s.fwd = norm(rotate(rotate(fs.fwd, [0, 0, 1], 1.05 * Math.sin(2 * Math.PI * x)), right, 0.35 * Math.sin(4 * Math.PI * x)))
        }
        s.fs = fs
        const target = s.flight.stops[fs.leg]
        if (target && target !== s.sel) { s.sel = target; setSel(target) }
        if (fs.done) {
          const after = s.after, wasTour = s.tour
          stopFlight(after)
          if (after === 'orbit' && wasTour) { s.sel = 0; setSel(0) }
        }
      } else if (s.mode === 'orbit') {
        // gira sozinho quando ninguém mexe e o mouse está fora do 3D
        if (!s.pointerIn && now - s.lastInput > 4000) { s.orbitT.az += dt * 0.1; s.orbit.az += dt * 0.1 }
        const o = s.orbit, T = s.orbitT
        o.az = damp(o.az, T.az, 10, dt)
        o.el = damp(o.el, T.el, 10, dt)
        o.dist = damp(o.dist, T.dist, 8, dt)
        s.pos = orbitPos(o)
        s.fwd = norm(sub(o.target, s.pos))
      } else {
        s.yaw = damp(s.yaw, s.yawT, 14, dt)
        s.pitch = damp(s.pitch, s.pitchT, 14, dt)
        s.fwd = [Math.cos(s.pitch) * Math.cos(s.yaw), Math.cos(s.pitch) * Math.sin(s.yaw), Math.sin(s.pitch)]
        const k = s.keys
        const f = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0) - s.joy[1]
        const r = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0) + s.joy[0]
        const z = (k.has('e') ? 1 : 0) - (k.has('q') ? 1 : 0) + s.lift
        const { r: right } = cameraBasis(s.fwd)
        const v = (k.has('shift') ? 3 : 1) * (s.inK > 0.5 ? 14 : 45) // dentro do bolsão, devagar
        const want = add(add(mul(s.fwd, f * v), mul(right, r * v)), [0, 0, z * v])
        // inércia: a velocidade chega na desejada em ~0,15 s (dentro do bolsão, ~0,25 s: desliza como
        // se flutuasse), e a câmera não dá tranco ao começar ou parar
        const kv = s.lock ? 5.5 : 9
        s.vel = [damp(s.vel[0], want[0], kv, dt), damp(s.vel[1], want[1], kv, dt), damp(s.vel[2], want[2], kv, dt)]
        const m = s.push * (1 - Math.exp(-10 * dt))
        s.push -= m
        const prev = s.pos
        let np = add(s.pos, add(mul(s.vel, dt), mul(s.fwd, m)))
        if (s.lock) {
          // Física dentro do bolsão: a parede é a superfície d = 0 do campo de distância. Perto dela
          // a câmera é empurrada de volta pela normal (∇d) como por uma mola, a parte da velocidade
          // que vai contra a parede some (com um quiquinho) e o resto continua: ela escorrega rente.
          if (fieldAt(data, np, 2) > 0) { const o = idNear(data, np); if (o && o !== s.lock) np = prev } // bolsão vizinho encostado: não passa
          const M = s.lockMargin
          for (let it = 0; it < 2; it++) {
            const e = fieldAt(data, np, 2)
            if (e >= M) break
            const n = fieldNormal(data, np, 2)
            const vn = dot(s.vel, n)
            if (vn < 0) s.vel = sub(s.vel, mul(n, vn)) // sem quique: encostar não sacode a câmera
            if (s.push * dot(s.fwd, n) < 0) s.push = 0
            const hard = e < M * 0.35 // encostou: corrige de uma vez; na faixa de folga, devagar
            np = add(np, mul(n, (M - e) * (hard ? 1 : 1 - Math.exp(-16 * dt))))
          }
        }
        s.pos = np
        if (f || r || z || Math.abs(m) > 0.01) s.lastInput = now
      }
      s.cutPos = damp(s.cutPos, s.cutTarget, 12, dt)

      // Dentro de um bolsão? O campo dos bolsões na posição da câmera passa do nível da parede.
      const e = fieldAt(data, s.pos, 2)
      const inTarget = s.lock ? 1 : Math.max(0, Math.min(1, e / 1.2))
      s.inK += (inTarget - s.inK) * Math.min(1, dt * 4) // a textura troca em ~0,4 s depois de atravessar a parede
      if (s.inK < 0.002) s.inK = 0
      const id = s.lock ? s.lock : inTarget > 0 ? idNear(data, s.pos) : 0
      if (id && id !== s.inId) {
        s.inId = id
        const cl = data.clusters.find((c) => c.id === id)
        s.inRange = cl ? Math.max(6, Math.min(28, cl.r * 0.9)) : 12
        if (s.sel !== id) { s.sel = id; setSel(id) }
      } else if (!inTarget && s.inK < 0.5) s.inId = 0
      // andando, entrou de vez num bolsão: a parede passa a segurar a câmera até clicar em Sair
      if (s.mode === 'free' && !s.lock && s.inId && s.inK > 0.5 && e > 0) {
        const cl = data.clusters.find((c) => c.id === s.inId)
        s.lock = s.inId
        s.lockMargin = cl ? Math.max(0.8, Math.min(2.5, cl.r * 0.25)) : 1.5
      }
      // ótica: abre só no fim do trecho de entrada (o ângulo não muda enquanto a câmera ainda anda longe)
      // e fecha no começo do trecho de saída; fora do voo segue a posição
      const sm = (x: number) => { const c = Math.max(0, Math.min(1, x)); return c * c * (3 - 2 * c) }
      const lensLeg = s.mode === 'flight' && s.fs ? s.lensLegs[s.fs.leg] : null
      const x = s.fs && s.fs.L > 0 ? s.fs.s / s.fs.L : 1
      if (lensLeg === 'in') s.lens = Math.max(s.inK, sm((x - 0.55) / 0.45))
      else if (lensLeg === 'out') s.lens = 1 - sm(x / 0.5)
      else s.lens = damp(s.lens, s.inK, 6, dt)
      s.fov = FOV + (FOV_IN - FOV) * s.lens

      const cam: Camera = { pos: s.pos, fwd: s.fwd, fovY: s.fov }
      const opts = {
        sel: s.sel, hover: s.hover, time: now / 1000, near: s.inK > 0 ? 0.4 : s.mode === 'orbit' ? 1 : 2.5, step: 0.6,
        cutAxis: s.cutAxis, cutPos: s.cutPos,
        showVessels: s.show.vessels, showAirways: s.show.airways, showEmph: s.show.emph,
        inside: s.inK, lens: s.lens, insideRange: s.inRange * Math.sqrt(s.lamp), lamp: s.lamp,
      }
      // Parado: um quadro em resolução cheia, e nada mais até algo mudar. Em movimento: resolução
      // automática, medindo quanto a placa de vídeo leva de verdade a cada 30 quadros.
      // Só o movimento (câmera, corte, entrada no bolsão) baixa a resolução; destacar um bolsão com o
      // mouse ou ligar uma camada redesenha na resolução em que já está, sem a imagem piscar.
      const moveKey = [cam.pos, cam.fwd].flat().map((v) => v.toFixed(3)).join() +
        `|${cam.fovY.toFixed(4)}|${s.cutAxis}|${s.cutPos.toFixed(2)}|${s.inK.toFixed(3)}|${s.lens.toFixed(3)}`
      const lookKey = `${s.sel}|${s.hover}|${s.show.vessels}${s.show.airways}${s.show.emph}|${s.lamp.toFixed(2)}`
      const key = moveKey + '#' + lookKey
      const moved = moveKey !== s.lastKey.split('#')[0]
      if (moved) {
        if (!s.sharp || s.lastKey === '') s.still = now
        else { s.sharp = false; fit(); s.still = now }
      }
      const idle = now - s.still > 220 && s.mode !== 'flight'
      if (renderer.current) {
        if (idle && !s.sharp) { s.sharp = true; fit(); renderer.current.draw(cam, opts) }
        else if (key === s.lastKey && (idle || s.sharp)) { /* nada mudou: o quadro já está na tela */ }
        else if (!moved && s.sharp) renderer.current.draw(cam, opts)
        else if (measure && !s.sharp) {
          const ms = renderer.current.timeDraw(cam, opts)
          // a resolução só muda com folga (abaixo de 6 ms ou acima de 17 ms) e no máximo a cada 1,2 s:
          // trocar de tamanho a todo momento fazia a imagem "respirar" e tremer enquanto se anda
          const next = ms > 17 ? Math.max(0.5, s.scale * 0.85) : ms < 6 ? Math.min(maxScale(), s.scale * 1.08) : s.scale
          if (Math.abs(next - s.scale) > 0.01 && now - s.scaledAt > 1200) { s.scale = next; s.scaledAt = now; fit() }
        } else renderer.current.draw(cam, opts)
      }
      s.lastKey = key

      // etiquetas dos bolsões acompanham a projeção do centróide
      const W = root.clientWidth, H = root.clientHeight
      data.clusters.slice(0, TAGS).forEach((cl, i) => {
        const el = tagRefs.current[i]
        if (!el) return
        // com o corte, a etiqueta fica no plano (sobre a face), na direção do centróide
        const at: V3 = [...cl.c]
        if (s.cutAxis) at[s.cutAxis === 1 ? 2 : s.cutAxis === 2 ? 1 : 0] = s.cutPos
        const p = project(at, cam, W, H)
        const visible = p && (s.cutAxis ? p.z > 2 : p.z > cl.r * 1.5) && p.x > -20 && p.x < W + 20 && p.y > -20 && p.y < H + 20 && onCut(s, cl) && s.show.emph
        if (!visible || s.inK > 0.2) { el.style.opacity = '0'; el.style.pointerEvents = 'none'; return }
        el.style.opacity = s.mode === 'flight' && cl.id !== s.sel ? '0.35' : '1'
        el.style.pointerEvents = 'auto'
        el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`
      })

      s.aspect = cv.width / Math.max(1, cv.height)
      drawMap(mapRef.current, renderer.current, data, s)

      if (now - lastHud > 110) {
        lastHud = now
        setHud((h) => ({ ...h, mode: s.mode, fs: s.mode === 'flight' ? s.fs : null, inside: s.inK > 0.5 ? s.inId : 0 }))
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
  const laa = data ? (100 * data.lowCm3) / data.lungCm3 : 0
  // fatia do exame que passa pelo centróide do bolsão escolhido (base 0)
  // joystick: o polegar arrasta a bolinha; a distância ao centro vira a velocidade (como W A S D, mas gradual)
  const JOY_R = 44
  const joyMove = (e: RPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2)
    const m = Math.hypot(dx, dy)
    if (m > JOY_R) { dx *= JOY_R / m; dy *= JOY_R / m }
    S.current.joy = [dx / JOY_R, dy / JOY_R]
    S.current.lastInput = performance.now()
    if (thumbRef.current) thumbRef.current.style.transform = `translate(${dx}px, ${dy}px)`
  }
  const takeControl = () => { const s = S.current; if (s.mode !== 'free') stopFlight('free') } // como apertar W A S D
  const capture = (e: RPointerEvent<HTMLElement>) => { try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ponteiro já solto */ } }
  const joyDown = (e: RPointerEvent<HTMLDivElement>) => { capture(e); takeControl(); joyMove(e) }
  const joyUp = () => { S.current.joy = [0, 0]; if (thumbRef.current) thumbRef.current.style.transform = '' }
  const liftDown = (v: number) => (e: RPointerEvent<HTMLButtonElement>) => { capture(e); takeControl(); S.current.lift = v }
  const liftUp = () => { S.current.lift = 0 }

  const centerSlice = selected && data ? data.k0 + Math.max(0, Math.round(selected.c[2] / data.vox[2] - 0.5)) : 0

  return (
    <div className={`voo${full ? ' full' : ''}${touch ? ' touch' : ''}${selected ? ' has-sel' : ''}${hud.inside > 0 ? ' is-in' : ''}`} ref={rootRef}>
      <canvas ref={canvasRef} />

      <div className="voo-tags">
        {data?.clusters.slice(0, TAGS).map((cl, i) => (
          <button key={cl.id} ref={(el) => { tagRefs.current[i] = el }} className={`voo-tag${cl.id === sel ? ' on' : ''}`}
            onClick={() => flyTo(cl)} onPointerEnter={() => { S.current.hover = cl.id }}
            onPointerLeave={() => { S.current.hover = 0 }}>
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

      {data && selected && (
        <div className="voo-panel voo-map">
          {hud.inside !== selected.id && hud.mode !== 'flight' && (
            <button className="map-close" onClick={deselect} title="Tirar a seleção (Esc)" aria-label="Tirar a seleção">×</button>
          )}
          <div className="voo-panel-h col">Bolsão {selected.id}<span>{fmt(selected.volumeCm3, selected.volumeCm3 < 10 ? 1 : 0)} cm³ · pulmão {selected.side} · terço {selected.level}</span></div>
          <canvas ref={mapRef} className="map3d" style={{ height: MAP_H }} />
          <div className="map-legend">
            <span><i className="dot" />câmera</span>
            <span><i className="cone" />para onde olha</span>
            <b className={hud.inside === selected.id ? 'in' : ''}>{hud.inside === selected.id ? 'dentro do bolsão' : 'fora do bolsão'}</b>
          </div>
          <button className="vbtn see-slice" onClick={() => onOpenSlice(centerSlice)}>
            Ver na tomografia · fatia {centerSlice + 1} <span>→</span>
          </button>
        </div>
      )}

      {data && cut && (
        <SlicePanel data={data} axis={cut.axis} index={cut.index} sel={sel} showEmph={show.emph} showVessels={show.vessels}
          onAxis={(a) => openCut(a)}
          onIndex={(i) => setCut((c) => (c ? { ...c, index: i } : c))}
          onPickCluster={(id) => { const cl = data.clusters.find((c) => c.id === id); if (cl) { S.current.sel = id; setSel(id) } }}
          onClose={() => setCut(null)} />
      )}

      {data && (
        <div className="voo-bar">
          {hud.mode === 'flight' ? (
            <>
              <button className="vbtn primary" onClick={togglePause}>{hud.paused ? '▶  Continuar' : '❚❚  Pausar'}</button>
              <button className="vbtn" onClick={() => stopFlight('free')}>■  Parar aqui</button>
            </>
          ) : (
            <>
              <button className="vbtn primary tour-btn" onClick={tour} disabled={!data.clusters.length}>▶  Percorrer<span className="lbl-x"> os bolsões</span></button>
              {hud.inside > 0 && <button className="vbtn" onClick={exitBulla}>↩  Sair do bolsão</button>}
            </>
          )}
          {hud.inside > 0 && (
            <label className="lamp" title="Intensidade da lanterna (teclas − e +)">
              <span>Lanterna</span>
              <input type="range" min={0.3} max={3} step={0.05} value={lamp}
                onChange={(e) => setLamp(+e.target.value)}
                onPointerUp={(e) => e.currentTarget.blur()} />
              <b>{Math.round(lamp * 100)}%</b>
            </label>
          )}
          <div className="seg">
            <button className={hud.mode === 'orbit' ? 'on' : ''} onClick={() => setMode('orbit')}>Por fora</button>
            <button className={hud.mode === 'free' ? 'on' : ''} onClick={() => setMode('free')}>Por dentro</button>
          </div>
          <button className={`vbtn toggle${show.emph ? ' on' : ''}`} onClick={() => setShow((v) => ({ ...v, emph: !v.emph }))}>
            <span className="sw" style={{ background: '#ff7a3c' }} />Bolsões
          </button>
          <button className={`vbtn toggle${show.vessels ? ' on' : ''}`} onClick={() => setShow((v) => ({ ...v, vessels: !v.vessels }))}>
            <span className="sw" style={{ background: '#cc5463' }} />Vasos
          </button>
          <button className={`vbtn toggle${show.airways ? ' on' : ''}`} onClick={() => setShow((v) => ({ ...v, airways: !v.airways }))}>
            <span className="sw" style={{ background: '#e6dfcf' }} />Brônquios
          </button>
          <button className={`vbtn toggle${cut !== null ? ' on' : ''}`} onClick={() => (cut ? setCut(null) : openCut('axial'))}>
            <span className="sw" style={{ background: '#9aa1aa' }} />Cortes
          </button>
          <button className="vbtn icon" onClick={toggleFull} title="Tela cheia">{full ? '⤡' : '⤢'}</button>
        </div>
      )}

      {data && touch && hud.mode !== 'flight' && (
        <>
          <div className="joy" onPointerDown={joyDown} onPointerMove={(e) => { if (e.buttons || e.pointerType === 'touch') joyMove(e) }}
            onPointerUp={joyUp} onPointerCancel={joyUp} aria-label="Andar">
            <div className="joy-thumb" ref={thumbRef} />
          </div>
          <div className="lift">
            <button onPointerDown={liftDown(1)} onPointerUp={liftUp} onPointerCancel={liftUp} aria-label="Subir">▲</button>
            <button onPointerDown={liftDown(-1)} onPointerUp={liftUp} onPointerCancel={liftUp} aria-label="Descer">▼</button>
          </div>
        </>
      )}

      {data && touch && (
        <div className="voo-hint">
          {hud.mode === 'orbit' && 'um dedo gira · pinça aproxima · toque num bolsão para ir até ele · joystick para entrar'}
          {hud.mode === 'free' && (hud.inside
            ? `dentro do bolsão ${hud.inside} · arraste para olhar · joystick anda · ▲ ▼ sobe e desce`
            : 'arraste para olhar · joystick anda · pinça avança · ▲ ▼ sobe e desce')}
          {hud.mode === 'flight' && 'toque em Parar aqui para assumir o controle'}
        </div>
      )}

      {data && !touch && (
        <div className="voo-hint">
          {hud.mode === 'orbit' && (sel ? 'clique no vazio ou Esc para soltar o bolsão · arraste para girar · roda para aproximar' : 'arraste para girar · roda para aproximar · clique num bolsão para ir até ele · W A S D para entrar')}
          {hud.mode === 'free' && (hud.inside
            ? `dentro do bolsão ${hud.inside} · arraste para olhar em volta · W A S D anda · Q E desce e sobe · a parede segura a câmera: para sair, “Sair do bolsão” · − + lanterna`
            : 'arraste para olhar · W A S D anda · Q E desce e sobe · Shift acelera · clique num bolsão para entrar nele')}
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

/**
 * Mapa do bolsão escolhido: o bolsão sozinho, visto sempre do mesmo lugar (de frente para o paciente,
 * como a vista inicial), desenhado uma vez só. Por cima, a cada quadro: a câmera (ponto) e o campo de
 * visão dela (a pirâmide de visão cortada a uma distância fixa), projetados com a câmera do mapa.
 */
function drawMap(cv: HTMLCanvasElement | null, r: LungRenderer | null, data: Volume3D,
  s: { sel: number; aspect: number; pos: V3; fwd: V3; fov: number; home: { az: number; el: number }; map: { key: string; img: HTMLCanvasElement; cam: Camera } | null }) {
  const cl = data.clusters.find((c) => c.id === s.sel)
  if (!cv || !cl) return
  const W = cv.clientWidth, H = cv.clientHeight
  if (!W || !H) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const pw = Math.round(W * dpr), ph = Math.round(H * dpr)
  if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph }

  const key = `${data.examId}:${cl.id}:${pw}x${ph}`
  if (!s.map || s.map.key !== key) {
    if (!r) return
    const [b0, b1] = cl.box
    const center: V3 = [(b0[0] + b1[0]) / 2, (b0[1] + b1[1]) / 2, (b0[2] + b1[2]) / 2]
    const R = 0.5 * len(sub(b1, b0))
    const dir: V3 = [Math.cos(s.home.el) * Math.cos(s.home.az), Math.cos(s.home.el) * Math.sin(s.home.az), Math.sin(s.home.el)]
    const dist = (R / Math.sin(MAP_FOV / 2)) * 0.78 // a diagonal da caixa sobra; o bolsão quase nunca chega nos cantos
    const cam: Camera = { pos: add(center, mul(dir, dist)), fwd: mul(dir, -1), fovY: MAP_FOV }
    const img = r.renderImage(cam, {
      sel: 0, hover: 0, time: 0, near: 1, step: 0.5, cutZ: 1e9, vesselT: 1, showVessels: false, showAirways: false, showEmph: true,
      inside: 0, lens: 0, insideRange: 15, only: cl.id, box0: b0, box1: b1,
    }, pw, ph)
    if (!img) return
    const off = document.createElement('canvas')
    off.width = pw; off.height = ph
    off.getContext('2d')!.putImageData(img, 0, 0)
    s.map = { key, img: off, cam }
  }

  const ctx = cv.getContext('2d')!
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.drawImage(s.map.img, 0, 0)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const mc = s.map.cam
  const p = project(s.pos, mc, W, H)
  if (!p) return
  const onMap = p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H
  if (onMap) {
    // campo de visão: os quatro cantos da imagem da câmera a uma distância D, ligados à câmera
    const D = 0.14 * len(sub(cl.box[1], cl.box[0]))
    const { r, u } = cameraBasis(s.fwd)
    const ty = Math.tan(s.fov / 2), tx = ty * s.aspect
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => project(add(s.pos, mul(add(add(s.fwd, mul(r, a * tx)), mul(u, b * ty)), D)), mc, W, H))
    if (corners.every(Boolean)) {
      const c = corners as { x: number; y: number }[]
      ctx.fillStyle = 'rgba(120, 190, 255, 0.16)'
      ctx.strokeStyle = 'rgba(150, 205, 255, 0.75)'
      ctx.lineWidth = 1
      for (let i = 0; i < 4; i++) {
        const q = c[i], n = c[(i + 1) % 4]
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.lineTo(n.x, n.y); ctx.closePath(); ctx.fill()
      }
      ctx.beginPath()
      c.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)))
      ctx.closePath(); ctx.stroke()
      ctx.beginPath()
      c.forEach((q) => { ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y) })
      ctx.stroke()
      // eixo do olhar
      const f = project(add(s.pos, mul(s.fwd, D)), mc, W, H)
      if (f) { ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(f.x, f.y); ctx.stroke(); ctx.setLineDash([]) }
    }
    ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2)
    ctx.fillStyle = '#fff'; ctx.fill()
    ctx.lineWidth = 2; ctx.strokeStyle = '#4a9cff'; ctx.stroke()
  } else {
    // câmera longe do bolsão: uma seta na borda apontando para onde ela está
    const cx = W / 2, cy = H / 2
    const ang = Math.atan2(p.y - cy, p.x - cx)
    const k = Math.min((W / 2 - 12) / Math.abs(Math.cos(ang) || 1e-6), (H / 2 - 12) / Math.abs(Math.sin(ang) || 1e-6))
    const x = cx + Math.cos(ang) * k, y = cy + Math.sin(ang) * k
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang)
    ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(-5, -5); ctx.lineTo(-5, 5); ctx.closePath()
    ctx.fillStyle = 'rgba(150, 205, 255, 0.9)'; ctx.fill()
    ctx.restore()
  }
}
