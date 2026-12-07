import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './styles.css'
import App from './App'
import Intro from './components/Intro'
import { STEPS, type StepKey } from './lib/ui'

// Rotas por hash:
//   "#/pulmao"            o pulmão em 3D, a tela principal (voar pelos bolsões de enfisema)
//   "#/passos"            visão geral do exame, com o caminho do cálculo
//   "#/passos/gradiente"  uma etapa em tela própria (curva, ajuste, volume, enfisema)
//   qualquer outra coisa  a página inicial
// Os endereços antigos ("#/ferramenta", "#/ferramenta/voo", "#/ferramenta/<etapa>") continuam valendo.
type Route = { tool: boolean; focus: StepKey | 'voo' | null }

function readRoute(): Route {
  const h = location.hash
  if (/^#\/(pulmao|ferramenta\/voo)\b/.test(h)) return { tool: true, focus: 'voo' }
  const m = h.match(/^#\/(?:passos|ferramenta)(?:\/(\w+))?/)
  if (!m) return { tool: false, focus: null }
  return { tool: true, focus: STEPS.find((s) => s.key === m[1])?.key ?? null }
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
      {/* A ferramenta fica montada mesmo escondida: o primeiro exame (e o pulmão em 3D) já carregam enquanto se lê a página inicial. */}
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
