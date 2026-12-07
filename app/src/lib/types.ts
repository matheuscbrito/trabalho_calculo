import type { ExamFiles } from './dicom'
import type { Emphysema } from './emphysema'
import type { Fit, ThresholdCurve } from './pipeline'
import type { Volume3D } from './volume3d'

export type Stage = 'leitura' | 'gradiente' | 'limiar' | 'segmentacao' | 'ajuste' | 'pronto'

export const THUMB = 112 // lado das miniaturas da pilha 3D

export interface ExamSummary {
  id: string
  meta: Record<string, string>
  rows: number
  cols: number
  dx: number
  dy: number
  dz: number
  zs: number[] // z de cada fatia (mm)
  areas: number[] // A(z) do nosso método (mm²)
  gtAreas: number[] // A(z) do gabarito (mm²)
  threshold: ThresholdCurve
  fit: Fit
  volumes: { riemann: number; fit: number; gabarito: number } // litros
  emphysema: Emphysema // histogramas de densidade dentro do pulmão (etapa 5)
  thumbs: Uint8ClampedArray[] // RGBA THUMB×THUMB por fatia: TC + máscara
  contours: { slice: number; roi: string; points: Float32Array }[]
  timings: Record<string, number> // ms por etapa
}

export interface SliceData {
  index: number
  hu: Int16Array
  grad: Float32Array
  mask: Uint8Array
  airway: Uint8Array // vias aéreas grandes (excluídas da medida de enfisema)
}

export type ToWorker =
  | { type: 'load'; exam: ExamFiles }
  | { type: 'slice'; index: number }
  | { type: 'fit'; degree: number }
  | { type: 'volume3d' }

export type FromWorker =
  | { type: 'progress'; stage: Stage; fraction: number }
  | { type: 'summary'; summary: ExamSummary }
  | { type: 'slice'; data: SliceData }
  | { type: 'fit'; fit: Fit; volume: number }
  | { type: 'volume3d'; data: Volume3D; ms: number }
  | { type: 'error'; message: string }
