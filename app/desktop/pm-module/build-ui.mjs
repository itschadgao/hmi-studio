import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Reuse PM's dependencies and HMI build mode without changing the standalone PM app.
const root = process.cwd()
const { build, normalizePath } = await import(pathToFileURL(resolve(root, 'node_modules/vite/dist/node/index.js')).href)
const entry = normalizePath(resolve(root, 'src/HmiProjectTools.tsx'))
const materials = normalizePath(resolve(root, 'src/Resources.module.css'))
const source = await readFile(new URL('./HmiProjectTools.tsx', import.meta.url), 'utf8')
let hosted = false
await build({
  root, mode: 'hmistudio', configLoader: 'runner',
  plugins: [{
    name: 'hmi-project-entry', enforce: 'pre',
    async load(id) {
      if (normalizePath(id) === entry) {
        hosted = true
        return source
      }
      if (normalizePath(id) === materials) {
        return await readFile(id, 'utf8') + `
:global(.pm-material-library) { position: relative; min-width: 0; overflow-wrap: anywhere; }
.topRow, .cardRow, .viewerHead, .viewerTitle, .cardActions { flex-wrap: wrap; min-width: 0; }
.cardMeta { flex: 1 1 min(100%, 180px); }
.cardActions { margin-inline-start: auto; }
`
      }
    },
  }],
})
if (!hosted) throw new Error('未加载 HMI 项目管理入口，请检查 PM 前端构建配置。')
