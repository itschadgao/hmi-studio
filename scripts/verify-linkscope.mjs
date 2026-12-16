// Run against the isolated, one-shot LinkScope.HmiProbe only. Nothing here starts a workbench or a device.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { connectLinkScope } from '../app/desktop/linkscope.cjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const desktop = join(root, 'app/desktop')
const types = {
  FeedBox: ['bool', ''], Home: ['bool', ''], AtEnd: ['bool', ''], Seen: ['bool', ''],
  WeightKg: ['real', 'kg'], OffsetMM: ['real', 'mm'],
}

async function capture(pipe, single) {
  const client = await connectLinkScope({ pipe })
  try {
    const keys = Object.keys(types)
    assert.deepEqual(Object.fromEntries(client.signals.map(s => [s.key, [s.type, s.unit]])), types)
    const frames = [], batches = [], roundTripMs = []
    // Cross both quality events at page boundaries and verify EOF.
    const sizes = single ? Array(129).fill(1) : [1, 29, 1, 1, 32, 64, 1]
    for (const n of sizes) {
      const start = performance.now()
      const batch = await client.read(keys, n)
      if (batch.length) roundTripMs.push(performance.now() - start)
      batches.push(batch.length)
      frames.push(...batch)
    }
    assert.deepEqual(batches, [...sizes.slice(0, -1), 0])
    assert.equal(frames[127].timeMs - frames[0].timeMs, 2540)
    assert.deepEqual(frames[30].values.WeightKg, { q: 'bad', value: null })
    assert.deepEqual(frames[31].values.OffsetMM, { q: 'stale', value: null })
    return { info: client.info, signals: client.signals, batches, roundTripMs, frames }
  } finally { client.close() }
}

async function run(pipe, single) {
  const data = await capture(pipe, single)
  const sorted = data.roundTripMs.slice().sort((a, b) => a - b)
  const at = p => sorted[Math.ceil(p * sorted.length) - 1]
  const timing = { single, requests: sorted.length, firstMs: data.roundTripMs[0], medianMs: at(.5), p95Ms: at(.95), maxMs: at(1) }
  const tmp = join(root, 'tmp')
  await mkdir(tmp, { recursive: true })
  const folder = await mkdtemp(join(tmp, 'LinkScope-'))
  await writeFile(join(folder, 'capture.json'), JSON.stringify(data, null, 2), { flag: 'wx' })
  // Bundle only the actual HMI replay code, outside the production output directory.
  const require = createRequire(join(desktop, 'package.json'))
  const { build } = await import(pathToFileURL(require.resolve('vite')).href)
  await build({
    configFile: false, envFile: false, root: desktop, publicDir: false, logLevel: 'error',
    build: {
      ssr: join(desktop, 'src/linkscope/replay.ts'), target: 'node22', emptyOutDir: false, outDir: folder,
      rollupOptions: { output: { entryFileNames: 'replay.mjs', inlineDynamicImports: true } },
    },
  })
  const { replayWeigh } = await import(pathToFileURL(join(folder, 'replay.mjs')).href)
  const { samples, metrics } = replayWeigh(data.frames, data.info.periodMs)
  assert.equal(samples.length, 128)
  assert.equal(metrics.validSamples, 127)
  assert.equal(metrics.badSamples, 1)
  assert.equal(metrics.offsetStaleSamples, 1)
  assert.equal(metrics.peakKg, 2.5)
  assert.deepEqual(metrics.periodsMs, [1280])
  assert.equal(metrics.periodIntervals[0].crossesGap, true)
  assert.equal(metrics.motionPausedAtSeq, null)
  assert.equal(samples[30].weightKg, null)
  assert.equal(samples[31].offsetMm, null)
  assert.equal(samples[0].positionMm, 0)
  assert.equal(samples[20].positionMm, 505)
  assert.equal(samples[60].positionMm, 0)
  const trace = samples.map((sample, i) => ({
    ...sample, relativeMs: sample.timeMs - data.frames[0].timeMs, seen: data.frames[i].values.Seen.value,
  }))
  const result = { info: data.info, metrics, timing, samples: trace }
  await writeFile(join(folder, 'analysis.json'), JSON.stringify(result, null, 2), { flag: 'wx' })
  const html = await readFile(new URL('./linkscope-report.html', import.meta.url), 'utf8')
  const json = JSON.stringify(result).replaceAll('<', '\\u003c')
  await writeFile(join(folder, 'report.html'), html.replace('/*CAPTURE*/', () => json), { flag: 'wx' })
  console.log(JSON.stringify({ folder: basename(folder), session: data.info.session, timing, metrics }))
}

const single = process.argv[4] === '--single'
if (process.argv.length !== (single ? 5 : 4) || process.argv[2] !== '--pipe') {
  console.error('用法  node scripts/verify-linkscope.mjs --pipe LinkScope.HMI.Test.<32 位小写十六进制> [--single]')
  process.exitCode = 2
} else {
  await run(process.argv[3], single)
}
