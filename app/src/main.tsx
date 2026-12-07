import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './styles.css'
import App from './App'
import Intro from './components/Intro'
import { STEPS, type StepKey } from './lib/ui'

// Rotas por hash: "#/ferramenta" é a tela do volume; "#/ferramenta/gradiente" (curva, ajuste, volume)
// abre uma etapa em tela própria; qualquer outra coisa é a página inicial.
type Route = { tool: boolean; focus: StepKey | 'voo' | null }

function readRoute(): Route {
  const m = location.hash.match(/^#\/ferramenta(?:\/(\w+))?/)
  if (!m) return { tool: false, focus: null }
  const focus = m[1] === 'voo' ? 'voo' : STEPS.find((s) => s.key === m[1])?.key ?? null
  return { tool: true, focus }
}

function Root() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const h = () => {
      const r = readRoute()
      setRoute((prev) => {
        if (prev.tool !== r.tool || prev.focus !== r.focus) window.scrollTo({ top: 0 })
        return r
      })
    }
    window.addEventListener('hashchange', h)
    return () => window.removeEventListener('hashchange', h)
  }, [])

  return (
    <>
      {!route.tool && <Intro />}
      {/* A ferramenta fica montada mesmo escondida: o primeiro exame já carrega enquanto se lê a página inicial. */}
      <div style={{ display: route.tool ? undefined : 'none' }}>
        <App active={route.tool} focus={route.focus} />
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
