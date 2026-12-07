// Gera app/public/pulmao.bin: o pulmão do paciente 1 em malhas de triângulos, para a página inicial.
//
// Roda o mesmo pipeline do app (leitura → gradiente → c* → máscara → vias aéreas → volume 3D) e
// extrai as superfícies de nível de cada campo do volume 3D com "surface nets": em cada cubinho da
// grade onde o campo cruza o nível entra um vértice, e cada aresta cruzada vira um quadrilátero.
// A normal de cada vértice é −∇F/‖∇F‖, por diferenças centrais.
//
// Uso, na raiz do projeto:
//   npx --prefix app rolldown scripts/pulmao_malha.ts --platform node -o /tmp/pulmao_malha.mjs && node /tmp/pulmao_malha.mjs
import fs from 'node:fs'
import path from 'node:path'
import { loadVolume } from '../app/src/lib/dicom'
import { gradientMagnitude, segment, thresholdCurve } from '../app/src/lib/pipeline'
import { airwayMasks } from '../app/src/lib/emphysema'
import { buildVolume3D, type Volume3D } from '../app/src/lib/volume3d'

const ROOT = process.cwd()
const EXAM = 'LCTSC-Train-S1-001'
const OUT = path.join(ROOT, 'app/public/pulmao.bin')

// o loadVolume lê por fetch: aqui os arquivos vêm do disco
globalThis.fetch = (async (url: string) => {
  const buf = fs.readFileSync(path.join(ROOT, url))
  return { arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }
}) as unknown as typeof fetch

const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/index.json'), 'utf8')) as { id: string; ct: string[] }[]
const exam = index.find((e) => e.id === EXAM)!
const vol = await loadVolume(`data/${EXAM}/CT`, exam.ct, () => {})
const grads = vol.slices.map((s) => gradientMagnitude(s.hu, vol.rows, vol.cols, vol.dx, vol.dy))
const th = thresholdCurve(vol, grads)
const masks = segment(vol, th.cStar)
const airways = airwayMasks(vol, masks)
const d = buildVolume3D(EXAM, vol, masks, airways)
console.log(`caixa ${d.nx}×${d.ny}×${d.nz} · voxel ${d.vox.map((v) => v.toFixed(2)).join(' × ')} mm · ${d.clusters.length} bolsões`)

interface Mesh { pos: number[]; nrm: number[]; den: number[]; tag: number[]; idx: number[] }

/** Superfície F = level do canal k (0 pulmão, 1 vias aéreas, 2 bolsões, 3 vasos), numa grade com passo s voxels. */
function surfaceNets(v: Volume3D, k: number, level: number, s: number, smooth = 0): Mesh {
  const { nx, ny, nz, vox, tex } = v
  const F = (i: number, j: number, l: number) => {
    i = Math.max(0, Math.min(nx - 1, i)); j = Math.max(0, Math.min(ny - 1, j)); l = Math.max(0, Math.min(nz - 1, l))
    return tex[((l * ny + j) * nx + i) * 4 + k] / 255
  }
  // grade grossa: ponto (a, b, c) = voxel (a·s, b·s, c·s); em z o passo é 1 (as fatias já são grossas)
  const sz = 1
  const gx = Math.ceil(nx / s) + 1, gy = Math.ceil(ny / s) + 1, gz = Math.ceil(nz / sz) + 1
  const G = (a: number, b: number, c: number) => F(a * s, b * s, c * sz) - level
  const vid = new Int32Array(gx * gy * gz).fill(-1)
  const cell = (a: number, b: number, c: number) => (c * gy + b) * gx + a
  const P: number[][] = []
  const at = (a: number, b: number, c: number): [number, number, number] => [(a * s + 0.5) * vox[0], (b * s + 0.5) * vox[1], (c * sz + 0.5) * vox[2]]

  // 1. um vértice por cubinho cruzado: média dos pontos onde as arestas cruzam o nível
  for (let c = -1; c < gz; c++) for (let b = -1; b < gy; b++) for (let a = -1; a < gx; a++) {
    const g = [0, 0, 0, 0, 0, 0, 0, 0].map((_, m) => G(a + (m & 1), b + ((m >> 1) & 1), c + ((m >> 2) & 1)))
    let inside = 0
    for (const x of g) if (x > 0) inside++
    if (inside === 0 || inside === 8) continue
    const acc = [0, 0, 0]; let n = 0
    for (let m = 0; m < 8; m++) for (const bit of [1, 2, 4]) {
      if (m & bit) continue
      const m2 = m | bit
      if ((g[m] > 0) === (g[m2] > 0)) continue
      const t = g[m] / (g[m] - g[m2])
      const p0 = at(a + (m & 1), b + ((m >> 1) & 1), c + ((m >> 2) & 1))
      const p1 = at(a + (m2 & 1), b + ((m2 >> 1) & 1), c + ((m2 >> 2) & 1))
      for (let q = 0; q < 3; q++) acc[q] += p0[q] + t * (p1[q] - p0[q])
      n++
    }
    if (a < 0 || b < 0 || c < 0) continue
    vid[cell(a, b, c)] = P.length
    P.push([acc[0] / n, acc[1] / n, acc[2] / n])
  }

  // 2. cada aresta da grade que cruza o nível vira um quadrilátero com os 4 cubinhos em volta dela
  const idx: number[] = []
  const quad = (q: number[], inFirst: boolean) => {
    if (q.some((x) => x < 0)) return
    const [p0, p1, p2, p3] = q
    if (inFirst) idx.push(p0, p1, p2, p0, p2, p3)
    else idx.push(p0, p2, p1, p0, p3, p2)
  }
  for (let c = 0; c < gz; c++) for (let b = 0; b < gy; b++) for (let a = 0; a < gx; a++) {
    const g0 = G(a, b, c) > 0
    if (a + 1 < gx && g0 !== G(a + 1, b, c) > 0 && b > 0 && c > 0)
      quad([vid[cell(a, b - 1, c - 1)], vid[cell(a, b, c - 1)], vid[cell(a, b, c)], vid[cell(a, b - 1, c)]], g0)
    if (b + 1 < gy && g0 !== G(a, b + 1, c) > 0 && a > 0 && c > 0)
      quad([vid[cell(a - 1, b, c - 1)], vid[cell(a - 1, b, c)], vid[cell(a, b, c)], vid[cell(a, b, c - 1)]], g0)
    if (c + 1 < gz && g0 !== G(a, b, c + 1) > 0 && a > 0 && b > 0)
      quad([vid[cell(a - 1, b - 1, c)], vid[cell(a, b - 1, c)], vid[cell(a, b, c)], vid[cell(a - 1, b, c)]], g0)
  }

  // 3. suavização de Laplace (cada vértice anda um pouco para a média dos vizinhos)
  if (smooth) {
    const nb: Set<number>[] = P.map(() => new Set())
    for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) { nb[idx[t + e]].add(idx[t + (e + 1) % 3]); nb[idx[t + (e + 1) % 3]].add(idx[t + e]) }
    for (let it = 0; it < smooth; it++) {
      const Q = P.map((p, i) => {
        if (!nb[i].size) return p
        const m = [0, 0, 0]
        for (const j of nb[i]) for (let q = 0; q < 3; q++) m[q] += P[j][q]
        return p.map((x, q) => x + 0.5 * (m[q] / nb[i].size - x))
      })
      for (let i = 0; i < P.length; i++) P[i] = Q[i]
    }
  }

  // 4. normais: soma das normais das faces (orientadas para fora, onde o campo é menor)
  const N = P.map(() => [0, 0, 0])
  for (let t = 0; t < idx.length; t += 3) {
    const [A, B, C] = [P[idx[t]], P[idx[t + 1]], P[idx[t + 2]]]
    const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], w = [C[0] - A[0], C[1] - A[1], C[2] - A[2]]
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
    for (const i of [idx[t], idx[t + 1], idx[t + 2]]) for (let q = 0; q < 3; q++) N[i][q] += n[q]
  }
  // conferência do sentido: a normal tem que apontar para onde o campo cai
  let agree = 0
  P.forEach((p, i) => {
    const ii = Math.round(p[0] / vox[0] - 0.5), jj = Math.round(p[1] / vox[1] - 0.5), ll = Math.round(p[2] / vox[2] - 0.5)
    const gr = [F(ii + 1, jj, ll) - F(ii - 1, jj, ll), F(ii, jj + 1, ll) - F(ii, jj - 1, ll), F(ii, jj, ll + 1) - F(ii, jj, ll - 1)]
    agree += Math.sign(-(gr[0] * N[i][0] + gr[1] * N[i][1] + gr[2] * N[i][2]))
  })
  if (agree < 0) {
    for (let t = 0; t < idx.length; t += 3) { const x = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = x }
    for (const n of N) for (let q = 0; q < 3; q++) n[q] = -n[q]
  }

  // densidade da tomografia logo abaixo da superfície (relevo e manchas do tecido) e número do bolsão
  const den: number[] = [], tag: number[] = []
  P.forEach((p, i) => {
    const l = Math.hypot(...N[i]) || 1
    const q = p.map((x, a) => x - (N[i][a] / l) * 2.5)
    const ii = Math.max(0, Math.min(nx - 1, Math.floor(q[0] / vox[0]))), jj = Math.max(0, Math.min(ny - 1, Math.floor(q[1] / vox[1])))
    const ll = Math.max(0, Math.min(nz - 1, Math.floor(q[2] / vox[2])))
    den.push(v.density[(ll * ny + jj) * nx + ii])
    let id = 0
    if (k === 2) {
      search: for (let r = 0; r <= 3; r++) for (let z = ll - r; z <= ll + r; z++) for (let y = jj - r; y <= jj + r; y++) for (let x = ii - r; x <= ii + r; x++) {
        if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue
        const c = v.ids[(z * ny + y) * nx + x]
        if (c) { id = c; break search }
      }
    }
    tag.push(id)
  })
  return { pos: P.flat(), nrm: N.flatMap((n) => { const l = Math.hypot(...n) || 1; return n.map((x) => x / l) }), den, tag, idx }
}

// cada canal guarda a distância com sinal até a superfície: o byte 128 é a própria superfície
const SURF = 128 / 255
const size: [number, number, number] = [d.nx * d.vox[0], d.ny * d.vox[1], d.nz * d.vox[2]]
const meshes = {
  lung: surfaceNets(d, 0, SURF, 3, 3),
  airway: surfaceNets(d, 1, SURF, 2, 2),
  vessel: surfaceNets(d, 3, SURF, 2, 1),
  bulla: surfaceNets(d, 2, SURF, 2, 1),
}

// Formato: [u32 tamanho do JSON][JSON][buffers alinhados a 4 bytes]
// posição: u16 × 3 (fração da caixa) · normal: i8 × 3 (+1 de folga) · densidade: u8 · bolsão: u8 · índices: u16 (u32 se wide)
const chunks: Buffer[] = []
let offset = 0
const push = (b: Buffer) => { const pad = (4 - (b.length % 4)) % 4; chunks.push(b, Buffer.alloc(pad)); const o = offset; offset += b.length + pad; return o }
const header: Record<string, unknown> = {
  exam: EXAM,
  size,
  lungCm3: d.lungCm3,
  lowCm3: d.lowCm3,
  center: d.lungCenter,
  clusters: d.clusters.map((c) => ({ id: c.id, cm3: +c.volumeCm3.toFixed(2), c: c.c.map((x) => +x.toFixed(1)), r: +c.r.toFixed(1), side: c.side, level: c.level, hu: Math.round(c.meanHu) })),
  meshes: {} as Record<string, unknown>,
}
for (const [name, m] of Object.entries(meshes)) {
  const nv = m.pos.length / 3
  const pos = new Uint16Array(nv * 3), nrm = new Int8Array(nv * 4), att = new Uint8Array(nv * 2)
  for (let i = 0; i < nv; i++) {
    for (let q = 0; q < 3; q++) {
      pos[i * 3 + q] = Math.round(Math.max(0, Math.min(1, m.pos[i * 3 + q] / size[q])) * 65535)
      nrm[i * 4 + q] = Math.round(m.nrm[i * 3 + q] * 127)
    }
    att[i * 2] = m.den[i]; att[i * 2 + 1] = m.tag[i]
  }
  const idx = nv < 65536 ? new Uint16Array(m.idx) : new Uint32Array(m.idx)
  ;(header.meshes as Record<string, unknown>)[name] = {
    vertices: nv, indices: idx.length, wide: nv >= 65536,
    pos: push(Buffer.from(pos.buffer)), nrm: push(Buffer.from(nrm.buffer)), att: push(Buffer.from(att.buffer)), idx: push(Buffer.from(idx.buffer)),
  }
  console.log(`${name}: ${nv} vértices, ${idx.length / 3} triângulos`)
}
const json = Buffer.from(JSON.stringify(header))
const jsonPad = Buffer.alloc((4 - ((4 + json.length) % 4)) % 4, 0x20)
const head = Buffer.alloc(4); head.writeUInt32LE(json.length + jsonPad.length)
fs.writeFileSync(OUT, Buffer.concat([head, json, jsonPad, ...chunks]))
console.log(`${OUT}: ${(fs.statSync(OUT).size / 1e6).toFixed(2)} MB`)
