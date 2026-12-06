import katex from 'katex'
import { useMemo } from 'react'

/** Fórmula em LaTeX renderizada com KaTeX. `inline` para usar no meio do texto. */
export default function Tex({ children, inline = false, className }: { children: string; inline?: boolean; className?: string }) {
  const html = useMemo(
    () => katex.renderToString(children, { displayMode: !inline, throwOnError: false }),
    [children, inline],
  )
  if (inline) return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />
  return <div className={className ?? 'formula'} dangerouslySetInnerHTML={{ __html: html }} />
}

/**
 * Número formatado para dentro do LaTeX, no padrão brasileiro (vírgula decimal).
 * Negativos vão entre parênteses quando `paren` é true, para a substituição ficar legível: 2 − (−842).
 */
export function tn(v: number, digits = 2, paren = false) {
  const s = v
    .toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    .replace(',', '@')
    .replace(/\./g, '\\,')
    .replace('@', '{,}')
  return paren && v < 0 ? `(${s})` : s
}
