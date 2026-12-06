import { useEffect, useState } from 'react'

const HOLD = 2600 // tempo parado em cada frase (ms)
const STAGGER = 38 // atraso entre uma letra e a seguinte (ms)
const LETTER = 520 // duração da animação de cada letra (ms)

/**
 * Troca entre frases letra por letra: as letras da frase atual sobem e somem
 * em sequência, e as da próxima chegam de baixo, também em sequência.
 */
export default function RotatingWord({ words }: { words: string[] }) {
  const [k, setK] = useState(0)
  const [phase, setPhase] = useState<'in' | 'out'>('in')
  const word = words[k]

  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const total = (word.length - 1) * STAGGER + LETTER
    const t = phase === 'in'
      ? setTimeout(() => setPhase('out'), total + HOLD)
      : setTimeout(() => { setK((v) => (v + 1) % words.length); setPhase('in') }, reduce ? 0 : total)
    return () => clearTimeout(t)
  }, [phase, word, words.length])

  return (
    <span className="rotating" aria-label={words.join(' / ')}>
      <span key={`${k}-${phase}`} className={`rot-word ${phase}`} aria-hidden>
        {[...word].map((ch, i) => (
          <span key={i} className="rot-ch" style={{ animationDelay: `${i * STAGGER}ms`, animationDuration: `${LETTER}ms` }}>
            {ch === ' ' ? ' ' : ch}
          </span>
        ))}
      </span>
    </span>
  )
}
