/** Seletor entre a explicação (passo a passo) e a ferramenta. O lado ativo é onde a pessoa está. */
export default function ModeSwitch({ active }: { active: 'intro' | 'tool' }) {
  return (
    <nav className="mode-switch" aria-label="Seções">
      <a className={`mode${active === 'intro' ? ' active' : ''}`} href="#/" aria-current={active === 'intro' ? 'page' : undefined}>
        Passo a passo
      </a>
      <a className={`mode${active === 'tool' ? ' active' : ''}`} href="#/ferramenta" aria-current={active === 'tool' ? 'page' : undefined}>
        Testar a ferramenta →
      </a>
    </nav>
  )
}
