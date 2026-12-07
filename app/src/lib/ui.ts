import { useEffect, useRef, useState } from 'react'

/** As etapas do cálculo. `view` é o modo da fatia no Viewer (1 gradiente, 2 curva, 3 máscara, 4 enfisema). */
export const STEPS = [
  { key: 'gradiente', n: '01', label: 'Gradiente', idea: 'A borda é onde a imagem muda mais rápido', view: 1 },
  { key: 'curva', n: '02', label: 'Curva de nível', idea: 'O maior gradiente escolhe o limiar', view: 2 },
  { key: 'ajuste', n: '03', label: 'Ajuste', idea: 'Uma curva suave para as áreas, com Lagrange', view: 3 },
  { key: 'volume', n: '04', label: 'Volume', idea: 'Somar as fatias é integrar', view: 3 },
  { key: 'enfisema', n: '05', label: 'Enfisema', idea: 'Quanto do pulmão virou ar demais', view: 4 },
] as const
export type StepKey = (typeof STEPS)[number]['key']

/** Formata números no padrão brasileiro. */
export const fmt = (v: number, digits = 2) =>
  v.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })

/** Interpola suavemente até `target` (para contadores animados). */
export function useTween(target: number, ms = 700) {
  const [value, setValue] = useState(target)
  const from = useRef(target)
  const current = useRef(target)
  useEffect(() => {
    from.current = current.current
    const start = performance.now()
    let raf = 0
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / ms)
      const e = 1 - Math.pow(1 - k, 3)
      current.current = from.current + (target - from.current) * e
      setValue(current.current)
      if (k < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target, ms])
  return value
}

/** Largura observada de um elemento (para gráficos responsivos). */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

/** Mapa de cor sequencial (um tom de azul, escuro → claro) para ‖∇f‖. */
export const GRAD_LUT = (() => {
  const stops: [number, number, number, number][] = [
    [0, 6, 8, 12],
    [0.35, 15, 74, 150],
    [0.65, 51, 140, 237],
    [0.88, 157, 200, 247],
    [1, 245, 249, 255],
  ]
  const lut = new Uint8ClampedArray(256 * 3)
  for (let i = 0; i < 256; i++) {
    const t = i / 255
    let k = 0
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++
    const [t0, r0, g0, b0] = stops[k]
    const [t1, r1, g1, b1] = stops[k + 1]
    const u = (t - t0) / (t1 - t0)
    lut[i * 3] = r0 + (r1 - r0) * u
    lut[i * 3 + 1] = g0 + (g1 - g0) * u
    lut[i * 3 + 2] = b0 + (b1 - b0) * u
  }
  return lut
})()
