const { createHash } = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { setTimeout: delay } = require('node:timers/promises')
const { connectSim } = require('../sim-wire.cjs')

const POINTS = 1000
const PERIOD_MS = 20
const TYPES = ['bool', 'int', 'real']
const project = { id: 'local', name: '隔离仿真性能验证' }

class BenchmarkError extends Error {
  constructor(code, details = {}) {
    super(code)
    this.details = details
  }
}

function directory() {
  const signals = []
  for (let index = 0; index < POINTS; index++) {
    for (const direction of ['command', 'feedback']) {
      const port = `${direction}_${index}`
      const number = index * 2 + Number(direction === 'feedback') + 1
      signals.push({ id: number.toString(16).padStart(12, '0'), name: port, port,
        type: TYPES[index % TYPES.length], unit: '', direction })
    }
  }
  const revision = createHash('sha256').update(JSON.stringify({ project, periodMs: PERIOD_MS, signals })).digest('hex')
  return { project, revision, periodMs: PERIOD_MS, signals }
}

function samples(seq, step, offset) {
  return Array.from({ length: POINTS }, (_, index) => {
    const value = seq * step + index + offset
    const type = TYPES[index % TYPES.length]
    if (type === 'bool') return value % 2 === 1
    return type === 'int' ? value : value / 10
  })
}

const round = value => Math.round(value * 1000) / 1000

function distribution(values) {
  const sorted = values.slice().sort((a, b) => a - b)
  const percentile = p => round(sorted[Math.ceil(sorted.length * p) - 1])
  return { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: percentile(1) }
}

async function waitUntil(target, signal) {
  for (let remaining = target - performance.now(); remaining > 0; remaining = target - performance.now()) {
    await delay(Math.max(1, remaining), undefined, { signal })
  }
}

async function runBenchmark(code, rounds, signal) {
  const client = await connectSim({ code, signal })
  try {
    const counts = await client.publish(directory())
    if (counts.commands !== POINTS || counts.feedbacks !== POINTS) throw new BenchmarkError('unexpected_point_count')
    const readyBy = performance.now() + 30000
    while (!(await client.status()).ready) {
      if (performance.now() > readyBy) throw new BenchmarkError('mapping_not_ready')
      await delay(250, undefined, { signal })
    }
    await client.start()

    const roundTrips = []
    const cycleIntervals = []
    const jitter = []
    const lateness = []
    let firstStart
    let previousStart
    let scheduleAt = performance.now()
    let roundTripsOverPeriod = 0
    let deadlineMisses = 0
    let skippedSlots = 0
    let lastFinish

    for (let seq = 1; seq <= rounds; seq++) {
      const feedback = samples(seq, 3, 11)
      const expected = samples(seq, 1, 0)
      await waitUntil(scheduleAt, signal)
      const startedAt = performance.now()
      firstStart ??= startedAt
      const commands = await client.exchange(feedback, seq)
      const receivedAt = performance.now()
      if (commands.length !== POINTS) throw new BenchmarkError('incomplete_commands', { seq })
      for (let index = 0; index < POINTS; index++) {
        if (commands[index] !== expected[index]) throw new BenchmarkError('incorrect_command', { seq, index })
      }
      lastFinish = performance.now()
      const rtt = receivedAt - startedAt
      roundTrips.push(rtt)
      if (rtt > PERIOD_MS) roundTripsOverPeriod++
      if (previousStart !== undefined) {
        const interval = startedAt - previousStart
        cycleIntervals.push(interval)
        jitter.push(Math.abs(interval - PERIOD_MS))
      }
      previousStart = startedAt
      lateness.push(startedAt - scheduleAt)
      scheduleAt += PERIOD_MS
      if (lastFinish > scheduleAt) {
        deadlineMisses++
        if (seq < rounds) {
          const slots = Math.ceil((lastFinish - scheduleAt) / PERIOD_MS)
          skippedSlots += slots
          scheduleAt += slots * PERIOD_MS
        }
      }
    }

    await client.stop()
    const targetMet = deadlineMisses === 0 && roundTripsOverPeriod === 0
    return { ok: true, targetMet, rounds, periodMs: PERIOD_MS, commandsPerRound: POINTS, feedbacksPerRound: POINTS,
      commandValuesVerified: POINTS * rounds, feedbackValuesSent: POINTS * rounds,
      roundTripsOverPeriod, deadlineMisses, skippedSlots, roundTripMs: distribution(roundTrips),
      cycleIntervalMs: distribution(cycleIntervals), absoluteCycleJitterMs: distribution(jitter),
      dispatchLatenessMs: distribution(lateness), elapsedMs: round(lastFinish - firstStart) }
  } finally { client.close() }
}

async function main() {
  const code = process.env.HMI_SIM_CODE
  delete process.env.HMI_SIM_CODE
  const rounds = Number(process.env.HMI_SIM_ROUNDS ?? 500)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  try {
    if (typeof code !== 'string' || !/^LS3-[0-9a-f]{32}$/.test(code)) throw new BenchmarkError('invalid_pairing_code_env')
    if (!Number.isSafeInteger(rounds) || rounds < 500 || rounds > 30000) throw new BenchmarkError('invalid_round_count')
    const result = await runBenchmark(code, rounds, controller.signal)
    console.log(JSON.stringify(result))
    if (!result.targetMet) process.exitCode = 2
  } catch (error) {
    const result = error instanceof BenchmarkError ? { error: error.message, ...error.details }
      : { error: controller.signal.aborted ? 'cancelled' : 'simulation_exchange_failed', status: Number.isSafeInteger(error?.status) ? error.status : undefined }
    console.error(JSON.stringify({ ok: false, ...result }))
    process.exitCode = 1
  } finally {
    process.removeListener('SIGINT', cancel)
  }
}

main()
