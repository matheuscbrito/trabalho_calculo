// Gera app/public/fatia.bin: uma fatia real (paciente 1) para as figuras da página inicial.
// Escolhe a fatia com mais pulmão, recorta o centro (384 × 384 px) e reamostra para 256 × 256.
// Formato: Int16 little-endian, HU, linha a linha.
// Uso, na raiz do projeto: node scripts/fatia_exemplo.mjs
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const dicomParser = require('../app/node_modules/dicom-parser')

const DIR = 'data/LCTSC-Train-S1-001/CT'
const OUT = 'app/public/fatia.bin'
const N = 256, CROP = 384

const slices = fs.readdirSync(DIR).filter((f) => f.endsWith('.dcm')).map((f) => {
  const buf = fs.readFileSync(path.join(DIR, f))
  const ds = dicomParser.parseDicom(new Uint8Array(buf))
  const rows = ds.uint16('x00280010'), cols = ds.uint16('x00280011')
  const slope = Number(ds.string('x00281053') ?? 1), intercept = Number(ds.string('x00281052') ?? 0)
  const el = ds.elements.x7fe00010
  const raw = ds.uint16('x00280103') === 1
    ? new Int16Array(buf.buffer.slice(buf.byteOffset + el.dataOffset, buf.byteOffset + el.dataOffset + rows * cols * 2))
    : new Uint16Array(buf.buffer.slice(buf.byteOffset + el.dataOffset, buf.byteOffset + el.dataOffset + rows * cols * 2))
  const hu = Float32Array.from(raw, (p) => p * slope + intercept)
  const z = Number(ds.string('x00200032').split('\\')[2])
  return { z, rows, cols, hu, dx: Number(ds.string('x00280030').split('\\')[1]) }
})

// fatia com mais pulmão: pixels entre −950 e −500 HU na região central
const score = (s) => {
  let k = 0
  for (let y = s.rows * 0.2; y < s.rows * 0.8; y++) for (let x = s.cols * 0.15; x < s.cols * 0.85; x++) {
    const v = s.hu[(y | 0) * s.cols + (x | 0)]
    if (v > -950 && v < -500) k++
  }
  return k
}
const best = slices.reduce((a, b) => (score(b) > score(a) ? b : a))

const off = (best.cols - CROP) / 2
const offY = off - 24 // um pouco para cima: corta parte da mesa do tomógrafo
const out = new Int16Array(N * N)
for (let j = 0; j < N; j++) {
  for (let i = 0; i < N; i++) {
    const sx = off + ((i + 0.5) * CROP) / N - 0.5, sy = offY + ((j + 0.5) * CROP) / N - 0.5
    const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0
    const at = (x, y) => best.hu[y * best.cols + x]
    out[j * N + i] = Math.round(
      at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy) + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy,
    )
  }
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, Buffer.from(out.buffer))
console.log(`z = ${best.z} mm · pixel = ${(best.dx * CROP / N).toFixed(3)} mm · ${OUT}`)
