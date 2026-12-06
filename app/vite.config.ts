import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'

// Os exames ficam em ../data (fora do git). Este plugin serve essa pasta em /data
// e expõe /data/index.json com a lista de pacientes e arquivos de cada série.
const DATA_DIR = path.resolve(__dirname, '../data')

function listExams() {
  if (!fs.existsSync(DATA_DIR)) return []
  return fs
    .readdirSync(DATA_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = path.join(DATA_DIR, d.name)
      const dcm = (sub: string) =>
        fs.existsSync(path.join(dir, sub))
          ? fs.readdirSync(path.join(dir, sub)).filter((f) => f.endsWith('.dcm')).sort()
          : []
      return { id: d.name, ct: dcm('CT'), rtstruct: dcm('RTSTRUCT') }
    })
    .filter((e) => e.ct.length > 0)
    .sort((a, b) => a.id.localeCompare(b.id))
}

// Grava data/index.json (vai para o git, e é o que o app publicado lê do GitHub).
function writeIndex() {
  if (fs.existsSync(DATA_DIR)) fs.writeFileSync(path.join(DATA_DIR, 'index.json'), JSON.stringify(listExams(), null, 2) + '\n')
}

function dataPlugin(): Plugin {
  return {
    name: 'dados-dicom',
    buildStart: writeIndex,
    configureServer(server) {
      writeIndex()
      server.middlewares.use('/data', (req, res, next) => {
        const url = decodeURIComponent((req.url ?? '/').split('?')[0])
        if (url === '/index.json') {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(listExams()))
          return
        }
        const file = path.normalize(path.join(DATA_DIR, url))
        if (!file.startsWith(DATA_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next()
        res.setHeader('Content-Type', 'application/dicom')
        res.setHeader('Cache-Control', 'max-age=3600')
        fs.createReadStream(file).pipe(res)
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), dataPlugin()],
  worker: { format: 'es' },
})
