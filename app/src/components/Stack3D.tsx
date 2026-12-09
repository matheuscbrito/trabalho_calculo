import { useEffect, useMemo, useRef, useState } from 'react'
import { THUMB, type ExamSummary } from '../lib/types'
import { useWidth } from '../lib/ui'

interface Props {
  summary: ExamSummary
  sliceIndex: number
  onSlice: (i: number) => void
  revealUpTo: number | null // durante a animação do volume, só as fatias já "integradas" aparecem
}

/**
 * As fatias empilhadas em 3D (CSS), na proporção real do exame.
 * Mover o mouse para cima/baixo escolhe a fatia; arrastar para os lados gira a pilha.
 */
export default function Stack3D({ summary, sliceIndex, onSlice, revealUpTo }: Props) {
  const [wrapRef, width] = useWidth<HTMLDivElement>()
  const canvases = useRef<(HTMLCanvasElement | null)[]>([])
  const [rot, setRot] = useState(-32)
  const [hovering, setHovering] = useState(false)
  const drag = useRef<{ x: number; rot: number } | null>(null)

  const n = summary.zs.length
  const ps = width * 0.66 // lado de cada plano (px)
  // espaçamento real entre fatias: Δz em relação à largura física da imagem
  const gap = ps * (summary.dz / (0.72 * summary.cols * summary.dx)) // miniatura = 72% da largura

  useEffect(() => {
    summary.thumbs.forEach((t, i) => {
      const c = canvases.current[i]
      if (c) c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(t), THUMB, THUMB), 0, 0)
    })
  }, [summary])

  const range = useMemo(() => {
    const nz = summary.areas.map((a, i) => (a > 0 ? i : -1)).filter((i) => i >= 0)
    return [nz[0] ?? 0, nz.at(-1) ?? n - 1] as const
  }, [summary, n])

  const pick = (clientY: number) => {
    const r = wrapRef.current!.getBoundingClientRect()
    // a pilha ocupa a faixa central; topo = fatia mais alta (cranial)
    const span = n * gap * Math.sin((58 * Math.PI) / 180)
    const top = r.top + r.height / 2 - span / 2
    const pos = (1 - (clientY - top) / span) * (n - 1)
    // histerese: só troca de fatia quando o mouse passa bem do meio entre duas,
    // para um tremor de 1 px na fronteira não ficar alternando entre elas
    if (Math.abs(pos - sliceIndex) < 0.7) return
    onSlice(Math.max(0, Math.min(n - 1, Math.round(pos))))
  }

  return (
    <div
      className="stack-wrap"
      ref={wrapRef}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => { setHovering(false); drag.current = null }}
      onPointerDown={(e) => {
        if (e.pointerType === 'touch') pick(e.clientY) // no toque não há mouse passando: tocar escolhe a fatia
        drag.current = { x: e.clientX, rot }; (e.target as Element).setPointerCapture?.(e.pointerId)
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerMove={(e) => {
        if (drag.current) setRot(drag.current.rot + (e.clientX - drag.current.x) * 0.4)
        else pick(e.clientY)
      }}
    >
      <div className="stack" style={{ transform: `rotateX(58deg) rotateZ(${rot}deg)`, transition: drag.current ? 'none' : undefined }}>
        {summary.thumbs.map((_, i) => {
          const current = i === sliceIndex
          const hidden = revealUpTo !== null && i > revealUpTo
          const inLung = i >= range[0] && i <= range[1]
          const dim = hovering || revealUpTo !== null ? 0.5 : 0.85
          const lift = current ? ps * 0.12 : 0
          return (
            <div
              key={i}
              className={`plane${current ? ' current' : ''}${hidden ? ' hidden' : ''}`}
              style={{
                width: ps,
                height: ps,
                left: -ps / 2,
                top: -ps / 2,
                opacity: current ? 1 : inLung ? dim : dim * 0.35,
                transform: `translate3d(${lift}px, ${-lift}px, ${(i - n / 2) * gap + (current ? 6 : 0)}px)`,
                zIndex: current ? 2 : undefined,
              }}
            >
              <canvas ref={(el) => { canvases.current[i] = el }} width={THUMB} height={THUMB}
                style={current ? { outline: '1px solid rgba(150,205,255,0.9)', background: 'rgba(18,20,23,0.65)' } : undefined} />
            </div>
          )
        })}
      </div>
      <div className="stack-hint"><span className="on-mouse">mova o mouse para subir e descer · arraste para girar</span><span className="on-touch">toque numa altura para escolher a fatia · arraste para os lados para girar</span></div>
    </div>
  )
}
