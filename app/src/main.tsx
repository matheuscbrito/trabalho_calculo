import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './styles.css'
import App from './App'
import Intro from './components/Intro'

// Rotas por hash: "#/ferramenta" (ou "#/ferramenta/3" para abrir numa etapa); qualquer outra coisa é a página inicial.
function readRoute() {
  const m = location.hash.match(/^#\/ferramenta(?:\/(\d))?/)
  return m ? { tool: true, step: m[1] ? Number(m[1]) - 1 : null } : { tool: false, step: null }
}

function Root() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const h = () => {
      const r = readRoute()
      setRoute((prev) => {
        if (prev.tool !== r.tool) window.scrollTo(0, 0)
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
        <App active={route.tool} requestedStep={route.step} />
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
