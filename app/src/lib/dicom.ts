// Etapa 1 — Leitura: arquivos DICOM → função f(x, y) em HU por fatia.
import dicomParser from 'dicom-parser'

export interface ExamFiles {
  id: string
  ct: string[]
  rtstruct: string[]
}

export interface Slice {
  z: number // posição da fatia (mm)
  hu: Int16Array // f(x, y) em Hounsfield, linha a linha
}

export interface Volume {
  rows: number
  cols: number
  dx: number // mm por pixel na horizontal
  dy: number // mm por pixel na vertical
  dz: number // espaçamento entre fatias (mm)
  originX: number // posição (mm) do pixel (0, 0)
  originY: number
  slices: Slice[] // ordenadas por z crescente
  meta: Record<string, string>
}

/** Contorno do especialista numa fatia, já em coordenadas de pixel. */
export interface Contour {
  roi: string
  z: number
  points: Float32Array // x0, y0, x1, y1, ... em pixels
  areaMm2: number
}

// Em DICOM "implicit VR" o parser não sabe sozinho quais tags são sequências.
const SEQUENCES = new Set(['x30060020', 'x30060039', 'x30060040'])
const parse = (buf: ArrayBuffer) =>
  dicomParser.parseDicom(new Uint8Array(buf), {
    vrCallback: (tag: string) => (SEQUENCES.has(tag) ? 'SQ' : undefined),
  } as dicomParser.ParseDicomOptions)

const num = (ds: dicomParser.DataSet, tag: string, i = 0, fallback = 0) =>
  ds.floatString(tag, i) ?? fallback

export async function loadVolume(
  baseUrl: string,
  files: string[],
  onProgress: (fraction: number) => void,
): Promise<Volume> {
  let done = 0
  const parsed = await Promise.all(
    files.map(async (f) => {
      const buf = await (await fetch(`${baseUrl}/${f}`)).arrayBuffer()
      onProgress(++done / files.length)
      return { buf, ds: parse(buf) }
    }),
  )

  const first = parsed[0].ds
  const rows = first.uint16('x00280010')!
  const cols = first.uint16('x00280011')!
  const dy = num(first, 'x00280030', 0, 1) // PixelSpacing = [linha, coluna]
  const dx = num(first, 'x00280030', 1, 1)

  const slices: Slice[] = parsed.map(({ buf, ds }) => {
    const slope = num(ds, 'x00281053', 0, 1)
    const intercept = num(ds, 'x00281052', 0, 0)
    const signed = ds.uint16('x00280103') === 1
    const el = ds.elements.x7fe00010
    const n = rows * cols
    const raw = signed
      ? new Int16Array(buf.slice(el.dataOffset, el.dataOffset + n * 2))
      : new Uint16Array(buf.slice(el.dataOffset, el.dataOffset + n * 2))
    const hu = new Int16Array(n)
    // HU = pixel · RescaleSlope + RescaleIntercept (cada exame tem o seu intercept!)
    for (let i = 0; i < n; i++) hu[i] = Math.max(-1024, Math.min(3071, raw[i] * slope + intercept))
    return { z: num(ds, 'x00200032', 2), hu }
  })
  slices.sort((a, b) => a.z - b.z)

  const dz = slices.length > 1 ? Math.abs(slices[1].z - slices[0].z) : num(first, 'x00180050', 0, 1)

  return {
    rows,
    cols,
    dx,
    dy,
    dz,
    originX: num(first, 'x00200032', 0),
    originY: num(first, 'x00200032', 1),
    slices,
    meta: {
      Paciente: first.string('x00100020') ?? '—',
      Sexo: first.string('x00100040') || '—',
      Idade: first.string('x00101010') || '—',
      Fabricante: first.string('x00080070') || '—',
      kVp: first.string('x00180060') || '—',
      'Pixel (mm)': `${dx.toFixed(3)} × ${dy.toFixed(3)}`,
      'Espessura (mm)': first.string('x00180050') || dz.toFixed(2),
      Intercept: first.string('x00281052') ?? '—',
    },
  }
}

/** Lê o RTSTRUCT e devolve os contornos de pulmão (Lung_L e Lung_R). */
export async function loadContours(url: string, vol: Volume): Promise<Contour[]> {
  const ds = parse(await (await fetch(url)).arrayBuffer())
  const names = new Map<string, string>()
  for (const item of ds.elements.x30060020?.items ?? []) {
    names.set(item.dataSet!.string('x30060022')!, item.dataSet!.string('x30060026')!)
  }

  const out: Contour[] = []
  for (const roiItem of ds.elements.x30060039?.items ?? []) {
    const roi = (names.get(roiItem.dataSet!.string('x30060084')!) ?? '').replace(' ', '_')
    if (roi !== 'Lung_L' && roi !== 'Lung_R') continue
    for (const c of roiItem.dataSet!.elements.x30060040?.items ?? []) {
      const data = (c.dataSet!.string('x30060050') ?? '').split('\\').map(Number)
      const k = Math.floor(data.length / 3)
      const points = new Float32Array(k * 2)
      let area = 0
      for (let i = 0; i < k; i++) {
        const x = data[3 * i], y = data[3 * i + 1]
        const j = (i + k - 1) % k
        area += x * data[3 * j + 1] - y * data[3 * j] // fórmula do laço (shoelace)
        points[2 * i] = (x - vol.originX) / vol.dx
        points[2 * i + 1] = (y - vol.originY) / vol.dy
      }
      out.push({ roi, z: data[2], points, areaMm2: Math.abs(area) / 2 })
    }
  }
  return out
}
