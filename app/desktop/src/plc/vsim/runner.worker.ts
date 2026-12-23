import { createReport, scanFaults } from './kernel/analysis.ts'
import { Simulation } from './kernel/simulation.ts'
import { loadPhysics } from './kernel/physics.ts'
import type { Speed, WorkerReply, WorkerRequest } from './workerMessages.ts'

// Small batches yield to pause/stop messages even when wall time is not limiting the speed.
const scope = self
const send = (message: WorkerReply) => scope.postMessage(message)
let session: Extract<WorkerRequest, { type: 'init' | 'batch' }> | null = null
let simulation: Simulation | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let playing = false, speed: Speed = 1, start = 0, simStart = 0, last = 0
let singleStep: string | null = null, reported = false
/** How to go on once the operator has set a manual signal. */
let onManual: { speed: Speed; singleStep: string | null } | null = null
let replayAt = ''

function publish() {
  if (!simulation || !session) return
  last = performance.now()
  const data = simulation.status()
  send({ type: 'status', playing, data, io: simulation.recentIO(), placements: simulation.takePlacements() })
  const key = data.t + ':' + (data.stop ?? '')
  const replay = !playing && !!session.config.scene.file && data.scans > 0 && replayAt !== key
  const report = simulation.stopped && !reported
  if (!replay && !report) return
  const result = simulation.result()
  if (replay) {
    replayAt = key
    send({ type: 'replay', data: { trace: result.trace, initialValues: result.initialValues, cycleTimes: result.cycleTimes,
      final: result.status } })
  }
  if (report) {
    reported = true
    const { config, sequence, options } = session
    send({ type: 'report', report: createReport(config, sequence, result, options.fault) })
  }
}

function pause() {
  clearTimeout(timer)
  timer = undefined
  singleStep = null
  playing = false
  onManual = null
}

function schedule() {
  if (!simulation || !playing || !session) return
  const sim = simulation
  const now = performance.now()
  const target = speed === 'fast' ? Infinity : simStart + (now - start) * speed
  for (let i = 0; i < 512 && !sim.stopped && sim.time + session.config.scanMs <= target; i++) {
    sim.tick()
    if (singleStep !== null && sim.step !== singleStep) { pause(); break }
    if (sim.held) {
      const next = { speed, singleStep }
      pause()
      onManual = next
      break
    }
  }
  if (sim.stopped) pause()
  if (!playing || now - last >= (session.config.scene.file ? 33 : 65)) publish()
  if (playing) timer = setTimeout(withError(schedule), speed === 'fast' ? 0 : 16)
}

function play(rate: Speed, until: string | null) {
  if (!simulation) return
  pause()
  playing = true
  speed = rate
  singleStep = until
  start = performance.now()
  simStart = simulation.time
  publish()
  schedule()
}

function withError<T extends unknown[]>(run: (...args: T) => void) {
  return (...args: T) => {
    try { run(...args) }
    catch (error) { pause(); send({ type: 'error', message: error instanceof Error ? error.message : String(error) }) }
  }
}

async function receive(msg:WorkerRequest) {
  if(msg.type==='init'||msg.type==='batch'){
    pause()
    simulation?.dispose()
    simulation=null
    if(msg.config.scene.spatial?.physics)await loadPhysics()
  }
  switch (msg.type) {
    case 'init':
      pause()
      simulation = new Simulation(msg.config, msg.sequence, { ...msg.options, attended: true }, !!msg.config.scene.file)
      session = msg
      reported = false
      replayAt = ''
      publish()
      break
    case 'batch':
      send({ type: 'report', report: scanFaults(msg.config, msg.sequence, msg.options,
        (done, total) => send({ type: 'progress', done, total })) })
      break
    case 'run':
    case 'step':
      if (!simulation || simulation.stopped) return
      play(msg.type === 'run' ? msg.speed : 'fast', msg.type === 'step' ? simulation.step : null)
      break
    case 'pause': pause(); publish(); break
    case 'scan': pause(); simulation?.tick(); publish(); break
    case 'stop': pause(); simulation?.stop(); publish(); break
    case 'manual':
      simulation?.setManual(msg.id, msg.value)
      if (onManual && !simulation?.stopped) play(onManual.speed, onManual.singleStep)
      break
  }
}
// Preserve init -> run -> pause ordering while the local WASM module is loading.
let queue=Promise.resolve()
scope.addEventListener('message',(event:MessageEvent<WorkerRequest>)=>{
  queue=queue.then(()=>receive(event.data)).catch(error=>{
    pause();simulation?.dispose();simulation=null
    send({type:'error',message:error instanceof Error?error.message:String(error)})
  })
})
