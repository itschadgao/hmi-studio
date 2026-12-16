import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../../app/desktop/', import.meta.url))
const require = createRequire(new URL('../../app/desktop/package.json', import.meta.url))
const { startVitest } = await import(pathToFileURL(require.resolve('vitest/node')).href)
const names = ['camEngine', 'motionEngine', 'sizingEngine', 'pidEngine', 'timingEngine', 'sequenceEngine',
  'toolsConvert', 'toolsMechanics', 'toolsMotion', 'toolsSim', 'toolsWinder'].map(name => `tests/${name}.spec.ts`)
const runner = await startVitest('test', names, { root, config: false, run: true, watch: false, cache: false },
  { cacheDir: fileURLToPath(new URL('./vite-cache/', import.meta.url)) })
await runner.close()
