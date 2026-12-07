import { useEffect, useMemo, useRef, useState } from 'react'
import { sdOf, type Volume3D } from '../lib/volume3d'
import './SlicePanel.css'

export type CutAxis = 'axial' | 'coronal' | 'sagital'
export const axisLen = (d: Volume3D, a: CutAxis) => (a === 'axial' ? d.nz : a === 'coronal' ? d.ny : d.nx)

const AXES: [CutAxis, string][] = [['axial', 'Axial'], ['coronal', 'Coronal'], ['sagital', 'Sagital']]
const INNER_W = 262 // largura interna do painel (px CSS)
const MAX_H = 300

// Geometria do plano: na × nb voxels (a = horizontal, b = vertical), lin(a, b) = índice no volume
function planeOf(d: Volume3D, axis: CutAxis, index: number) {
  const { nx, ny, nz, vox } = d
  if (axis === 'axial')
    return { na: nx, nb: ny, pw: nx * vox[0], ph: ny * vox[1], flip: false, lin: (a: number, b: number) => (index * ny + b) * nx + a }
  if (axis === 'coronal')
    return { na: nx, nb: nz, pw: nx * vox[0], ph: nz * vox[2], flip: true, lin: (a: number, b: number) => (b * ny + index) * nx + a }
  return { na: ny, nb: nz, pw: ny * vox[1], ph: nz * vox[2], flip: true, lin: (a: number, b: number) => (b * ny + a) * nx + index }
}

const mix = (c: number, t: number, k: number) => c + (t - c) * k

export default function SlicePanel(props: {
  data: Volume3D
  axis: CutAxis
  index: number
  sel: number
  showEmph: boolean
  showVessels: boolean
  onAxis: (a: CutAxis) => void
  onIndex: (i: number) => void
  onPickCluster: (id: number) => void
  onClose: () => void
}) {
  const { data, axis, index, sel, showEmph, showVessels, onAxis, onIndex, onPickCluster, onClose } = props
  const len = axisLen(data, axis)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [playing, setPlaying] = useState(false)
  const live = useRef({ index, len, onIndex })
  live.current = { index, len, onIndex }

  // Tamanho (px CSS) respeitando a proporção física
  const { cw, ch } = useMemo(() => {
    const p = planeOf(data, axis, 0)
    let w = INNER_W, h = (w * p.ph) / p.pw
    if (h > MAX_H) { h = MAX_H; w = (h * p.pw) / p.ph }
    return { cw: Math.round(w), ch: Math.round(h) }
  }, [data, axis])

  // Desenho da fatia
  useEffect(() => {
    const cv = canvasRef.current
    if (!cv) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const W = Math.round(cw * dpr), H = Math.round(ch * dpr)
    cv.width = W; cv.height = H
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const i = Math.max(0, Math.min(len - 1, index))
    const p = planeOf(data, axis, i)
    const { na, nb, lin } = p
    const img = ctx.createImageData(W, H)
    const out = img.data
    const { density, tex, ids } = data
    const w = p.pw / W // mm por pixel de saída
    for (let py = 0; py < H; py++) {
      const v = (py + 0.5) / H
      let fb = (p.flip ? 1 - v : v) * nb - 0.5
      // axial: sem interpolar em z (o índice já é exato); b contínuo em y
      fb = Math.max(0, Math.min(nb - 1, fb))
      const b0 = Math.min(nb - 2 < 0 ? 0 : nb - 2, Math.floor(fb)), b1 = Math.min(nb - 1, b0 + 1), tb = fb - b0
      for (let px = 0; px < W; px++) {
        let fa = ((px + 0.5) / W) * na - 0.5
        fa = Math.max(0, Math.min(na - 1, fa))
        const a0 = Math.min(na - 2 < 0 ? 0 : na - 2, Math.floor(fa)), a1 = Math.min(na - 1, a0 + 1), ta = fa - a0
        const j00 = lin(a0, b0), j10 = lin(a1, b0), j01 = lin(a0, b1), j11 = lin(a1, b1)
        const w00 = (1 - ta) * (1 - tb), w10 = ta * (1 - tb), w01 = (1 - ta) * tb, w11 = ta * tb
        const bl = (arr: Uint8Array, o: number, s: number) =>
          arr[j00 * s + o] * w00 + arr[j10 * s + o] * w10 + arr[j01 * s + o] * w01 + arr[j11 * s + o] * w11
        const dn = bl(density, 0, 1)
        const sdR = sdOf(bl(tex, 0, 4)), sdB = sdOf(bl(tex, 2, 4)), sdA = sdOf(bl(tex, 3, 4))
        const g = Math.pow(dn / 255, 1.15) * 255
        let r = g * 0.95, gg = g * 0.98, b = Math.min(255, g * 1.04)
        if (sdR > 0) { r = mix(r, 70, 0.06); gg = mix(gg, 130, 0.06); b = mix(b, 220, 0.08) }
        if (showVessels && sdA > 0) { r = mix(r, 255, 0.2); gg = mix(gg, 70, 0.2); b = mix(b, 70, 0.2) }
        const al = Math.max(0, 1 - Math.abs(sdR) / w)
        if (al > 0) { r = mix(r, 74, al * 0.85); gg = mix(gg, 163, al * 0.85); b = mix(b, 255, al * 0.85) }
        if (showEmph) {
          const nid = ids[lin(Math.round(fa), Math.round(fb))]
          const isSel = sel > 0 && nid === sel
          if (sdB > 0) {
            const k = isSel ? 0.75 : 0.45
            r = mix(r, 255, k); gg = mix(gg, 122, k); b = mix(b, 60, k)
          }
          const ao = Math.max(0, 1 - Math.abs(sdB) / w)
          if (ao > 0) {
            const t = isSel ? [255, 210, 170] : [255, 160, 100]
            r = mix(r, t[0], ao); gg = mix(gg, t[1], ao); b = mix(b, t[2], ao)
          }
        }
        const o = (py * W + px) * 4
        out[o] = r; out[o + 1] = gg; out[o + 2] = b; out[o + 3] = 255
      }
    }
    ctx.putImageData(img, 0, 0)
  }, [data, axis, index, len, sel, showEmph, showVessels, cw, ch])

  // Roda do mouse: passo de ±1 fatia
  useEffect(() => {
    const cv = canvasRef.current
    if (!cv) return
    const h = (e: WheelEvent) => {
      e.preventDefault()
      const { index: i, len: n, onIndex: cb } = live.current
      const ni = Math.max(0, Math.min(n - 1, i + (e.deltaY > 0 ? 1 : -1)))
      if (ni !== i) cb(ni)
    }
    cv.addEventListener('wheel', h, { passive: false })
    return () => cv.removeEventListener('wheel', h)
  }, [])

  // Reprodução automática
  useEffect(() => {
    if (!playing) return
    const t = setInterval(() => {
      const { index: i, len: n, onIndex: cb } = live.current
      cb(i + 1 >= n ? 0 : i + 1)
    }, 110)
    return () => clearInterval(t)
  }, [playing])

  // Bolsão sob o cursor (vizinho mais próximo)
  const idAt = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const u = (e.clientX - r.left) / r.width, v = (e.clientY - r.top) / r.height
    const p = planeOf(data, axis, Math.max(0, Math.min(len - 1, index)))
    const a = Math.max(0, Math.min(p.na - 1, Math.floor(u * p.na)))
    const b = Math.max(0, Math.min(p.nb - 1, Math.floor((p.flip ? 1 - v : v) * p.nb)))
    return data.ids[p.lin(a, b)]
  }

  // Bolsões que cruzam o plano atual
  const chips = useMemo(() => {
    const pos1 = data.k0 + index + 1
    const dim = axis === 'sagital' ? 0 : 1
    const mm = (index + 0.5) * data.vox[dim]
    return data.clusters
      .filter((c) => (axis === 'axial' ? c.slices[0] <= pos1 && pos1 <= c.slices[1] : c.box[0][dim] <= mm && mm <= c.box[1][dim]))
      .map((c) => c.id)
      .sort((a, b) => a - b)
  }, [data, axis, index])

  return (
    <div className="slice-panel sp-root">
      <div className="sp-head">
        <span className="sp-title">Corte</span>
        <span className="sp-sub">{axis === 'axial' ? `fatia ${data.k0 + index + 1}` : `plano ${index + 1} de ${len}`}</span>
        <button className="sp-close" onClick={onClose} aria-label="Fechar">×</button>
      </div>
      <div className="sp-seg">
        {AXES.map(([a, l]) => (
          <button key={a} className={a === axis ? 'sp-on' : ''} onClick={() => onAxis(a)}>{l}</button>
        ))}
      </div>
      <div className="sp-view">
        <canvas
          ref={canvasRef}
          className="sp-canvas"
          style={{ width: cw, height: ch }}
          onClick={(e) => { const id = idAt(e); if (id > 0) onPickCluster(id) }}
          onMouseMove={(e) => { e.currentTarget.style.cursor = showEmph && idAt(e) > 0 ? 'pointer' : 'default' }}
        />
      </div>
      <div className="sp-ctl">
        <button className="sp-btn" onClick={() => onIndex(Math.max(0, index - 1))} aria-label="Anterior">‹</button>
        <input
          className="sp-range"
          type="range"
          min={0}
          max={len - 1}
          value={Math.min(index, len - 1)}
          onPointerDown={() => setPlaying(false)}
          onChange={(e) => onIndex(+e.target.value)}
        />
        <button className="sp-btn" onClick={() => onIndex(Math.min(len - 1, index + 1))} aria-label="Próxima">›</button>
        <button className="sp-btn sp-play" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pausar' : 'Reproduzir'}>
          {playing ? '❚❚' : '▶'}
        </button>
      </div>
      <div className="sp-label">Bolsões nesta fatia</div>
      <div className="sp-chips">
        {chips.length === 0 && <span className="sp-none">nenhum bolsão neste plano</span>}
        {chips.slice(0, 10).map((id) => (
          <button key={id} className={'sp-chip' + (id === sel ? ' sp-sel' : '')} onClick={() => onPickCluster(id)}>#{id}</button>
        ))}
      </div>
    </div>
  )
}
