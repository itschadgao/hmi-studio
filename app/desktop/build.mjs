import { fileURLToPath } from 'node:url'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))
const output = process.env.HMI_STUDIO_BUILD_ROOT ? resolve(process.env.HMI_STUDIO_BUILD_ROOT) : root

await build({
  configFile: false,
  root,
  esbuild: { jsx: 'automatic' },
  worker: { format: 'es' },
  build: {
    outDir: join(output, 'dist'),
    rollupOptions: { input: [join(root, 'index.html'), join(root, 'support/index.html')] },
    target: 'es2022',
    // An open workbench can still request the previous build's lazy 3D chunks.
    emptyOutDir: process.env.HMI_STUDIO_KEEP_OPEN_ASSETS !== '1',
  },
})

// The wiring guide stays one reviewed file: its inline script must match the hash in gateway.cjs.
mkdirSync(join(output, 'dist/wiring'), { recursive: true })
copyFileSync(join(root, '../../examples/技术支持接线识图/index.html'), join(output, 'dist/wiring/index.html'))

await build({
  configFile: false,
  root,
  build: {
    outDir: join(output, 'dist-main'),
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    lib: { entry: join(root, 'src/license/engine.ts'), formats: ['cjs'], fileName: () => 'license.cjs' },
    rollupOptions: { external: id => id.startsWith('node:') },
  },
})

// Exports and unattended station runs for MCP, also in a Node worker.
await build({
  configFile: false,
  root,
  build: {
    outDir: join(output, 'dist-main'),
    emptyOutDir: false,
    target: 'node22',
    minify: false,
    lib: { entry: join(root, 'src/agent/nodeAgent.ts'), formats: ['cjs'], fileName: () => 'agent.cjs' },
    rollupOptions: { external: id => id.startsWith('node:') },
  },
})

// The isolated plant runs in a Node worker. It has no dependency on the render loop.
await build({
  configFile: false,
  root,
  build: {
    outDir: join(output, 'dist-main'),
    emptyOutDir: false,
    target: 'node22',
    minify: false,
    lib: { entry: join(root, 'src/closedLoop/nodePlant.ts'), formats: ['cjs'], fileName: () => 'plant.cjs' },
    rollupOptions: { external: id => id.startsWith('node:') },
  },
})
