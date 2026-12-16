import { defineConfig } from 'vitest/config'

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  // Share only explicit checked-in inputs outside the desktop package.
  server: { fs: { allow: ['.', '../../CHANGELOG.md?raw', '../../hmi/backend/assembly_catalog.json', '../../examples/技术支持接线识图/index.html?raw'] } },
  test: { include: ['tests/**/*.spec.{ts,tsx}', 'support/test/**/*.spec.ts'] },
})
