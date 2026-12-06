import { useState } from 'react'
import type { ExamSummary } from '../lib/types'
import { fmt } from '../lib/ui'
import Tex, { tn } from './Tex'

/**
 * Contexto no topo da ferramenta: como o volume de um órgão sai de uma tomografia
 * por integrais em x, y e z, já com os números do exame aberto. Serve de apoio
 * para quem apresenta; os cálculos de cada etapa vêm logo abaixo.
 */
export default function ContextCard({ summary, fitVolume }: { summary: ExamSummary; fitVolume: number }) {
  const [open, setOpen] = useState(true)
  const { dx, dy, dz } = summary
  const voxels = Math.round(summary.areas.reduce((s, a) => s + a, 0) / (dx * dy))
  const voxelMm3 = dx * dy * dz
  const gt = summary.volumes.gabarito
  const err = ((fitVolume - gt) / gt) * 100

  return (
    <section className={`card context${open ? '' : ' closed'}`}>
      <div className="card-title">
        <h3>Como sai o volume de uma tomografia</h3>
        <button className="toggle" onClick={() => setOpen((v) => !v)}>{open ? 'Ocultar' : 'Mostrar'}</button>
      </div>
      {open && (
        <div className="context-body">
          <div className="context-col">
            <h4>1 · O volume é uma integral tripla</h4>
            <p>
              O pulmão é uma região Ω do espaço. Seu volume é a integral de 1 sobre Ω. Fatiando em z, a integral
              de dentro (em x e y) é a <b>área A(z)</b> do pulmão naquela fatia, e a de fora soma as áreas ao longo do corpo.
            </p>
            <Tex>{String.raw`V = \iiint_{\Omega} 1\,dx\,dy\,dz = \int_{z_0}^{z_f}\left(\iint_{R(z)} dx\,dy\right) dz = \int_{z_0}^{z_f} A(z)\,dz`}</Tex>
          </div>

          <div className="context-col">
            <h4>2 · Na tomografia, a integral vira soma de voxels</h4>
            <p>
              A imagem já vem dividida em caixinhas (voxels) de Δx × Δy × Δz. Cada voxel do pulmão contribui com o
              próprio volume: é uma soma de Riemann tripla. O trabalho todo é decidir <b>quais voxels estão em Ω</b>,
              e é aí que entram o gradiente e as curvas de nível (etapas 1 a 3).
            </p>
            <Tex>{String.raw`\begin{aligned}
              V &\approx \sum_k \sum_{i,j} \mathbb{1}_{\Omega}(x_i, y_j, z_k)\,\Delta x\,\Delta y\,\Delta z \\[2pt]
                &= ${tn(voxels, 0)} \cdot (${tn(dx, 3)} \cdot ${tn(dy, 3)} \cdot ${tn(dz, 1)})\ \text{mm}^3 \\[2pt]
                &= ${tn(voxels, 0)} \cdot ${tn(voxelMm3, 2)}\ \text{mm}^3 = ${tn(summary.volumes.riemann, 2)}\ \text{L}
            \end{aligned}`}</Tex>
          </div>

          <div className="context-col">
            <h4>3 · Como comparamos com o especialista</h4>
            <p>
              O gabarito passa pela mesma integral: o especialista desenhou o contorno do pulmão em cada fatia, a área
              sai pela fórmula do laço e soma-se A(z)·Δz. Nosso volume final usa o ajuste com Lagrange (etapa 4) e a
              integral exata do polinômio (etapa 5).
            </p>
            <div className="context-compare">
              <div><span>Nosso método</span><b>{fmt(fitVolume, 2)} L</b></div>
              <div><span>Especialista</span><b className="gt">{fmt(gt, 2)} L</b></div>
              <div><span>Erro</span><b>{err > 0 ? '+' : ''}{fmt(err, 1)}%</b></div>
            </div>
            <Tex>{String.raw`\text{erro} = \frac{V_{\text{nosso}} - V_{\text{especialista}}}{V_{\text{especialista}}}`}</Tex>
          </div>
        </div>
      )}
      {open && <div className="context-next">↓ Abaixo, cada etapa desse caminho calculada no exame aberto</div>}
    </section>
  )
}
