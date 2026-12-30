'use strict'
const { parentPort, workerData } = require('node:worker_threads')
const { join } = require('node:path')
const { buildRoot, task, args } = workerData
const engine = require(join(buildRoot, 'dist-main', 'agent.cjs'))

const tasks = {
  export: () => engine.exportSource(args.kind, args.record, args.format),
  run: () => engine.runStation(args.config, args.sequence, args.options),
}
Promise.resolve().then(tasks[task]).then(
  result => parentPort.postMessage({ result }),
  error => parentPort.postMessage({ error: String(error?.message || error) }))
