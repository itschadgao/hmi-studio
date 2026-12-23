import { useEffect, useRef, useState } from 'react'
import type { StoredSequence } from '../sequence/sequenceApi.ts'
import type { Sequence } from '../sequence/engine.ts'
import type { DebugReport } from './kernel/analysis.ts'
import { isButton } from './kernel/config.ts'
import type { RunOptions, RunStatus, ScenePlacement, VSim } from './kernel/model.ts'
import type { IOPoint, Replay, WorkerReply, WorkerRequest } from './workerMessages.ts'

type Action = Exclude<WorkerRequest, { type: 'init' | 'batch' }>
type Result = (report: DebugReport) => void

function runWorker(receive: (reply: WorkerReply) => void) {
  const worker = new Worker(new URL('./runner.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (event: MessageEvent<WorkerReply>) => receive(event.data)
  worker.onerror = event => receive({ type: 'error', message: event.message || '仿真工作线程启动失败' })
  return worker
}

export function useVSimRun() {
  const worker = useRef<Worker | null>(null), batchWorker = useRef<Worker | null>(null)
  const [sequence, setSequence] = useState<StoredSequence | null>(null)
  const [status, setStatus] = useState<RunStatus | null>(null)
  const [io, setIO] = useState<IOPoint[]>([]), [playing, setPlaying] = useState(false)
  const [placements, setPlacements] = useState<ScenePlacement[]>([])
  const [replay, setReplay] = useState<Replay | null>(null)
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null)
  const [error, setError] = useState('')
  const [manual, setManual] = useState<Record<string, boolean>>({})

  useEffect(() => () => { worker.current?.terminate(); batchWorker.current?.terminate() }, [])

  function reset() {
    worker.current?.terminate()
    worker.current = null
    setSequence(null)
    setPlaying(false); setStatus(null); setIO([]); setPlacements([]); setReplay(null); setManual({}); setError('')
  }
  function cancelBatch() {
    batchWorker.current?.terminate()
    batchWorker.current = null
    setBatch(null)
  }
  function act(action: Action, config: VSim, source: StoredSequence, options: RunOptions, complete: Result, restart = false) {
    if (restart) reset()
    setError('')
    if (action.type === 'manual') {
      // A running simulation releases a button itself. Before the run the press is kept for the start.
      if (!worker.current || !isButton(config, action.id)) setManual(value => ({ ...value, [action.id]: action.value }))
      if (!worker.current) return
    }
    try {
      if (!worker.current) {
        const session = runWorker(reply => {
          if (worker.current !== session) return
          if (reply.type === 'status') {
            setSequence(source)
            setStatus(reply.data); setIO(reply.io); setPlaying(reply.playing)
            if (reply.placements.length) setPlacements(previous => [...previous, ...reply.placements])
          }
          if (reply.type === 'replay') setReplay(reply.data)
          if (reply.type === 'report') complete(reply.report)
          if (reply.type === 'error') {
            setError(reply.message); setPlaying(false)
            worker.current?.terminate()
            worker.current = null
          }
        })
        worker.current = session
        session.postMessage({ type: 'init', config, sequence: source, options } satisfies WorkerRequest)
        if (!restart) for (const [id, value] of Object.entries(manual)) session.postMessage({ type: 'manual', id, value } satisfies WorkerRequest)
        setManual(value => Object.fromEntries(Object.entries(value).filter(([id]) => !isButton(config, id))))
      }
      if (action.type === 'run' || action.type === 'step') setPlaying(true)
      worker.current.postMessage(action)
    } catch (reason) {
      setPlaying(false)
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }
  function scanBatch(config: VSim, sequence: Sequence, options: RunOptions, complete: Result) {
    if (batchWorker.current) return
    setError('')
    setBatch({ done: 0, total: config.faults.length + 1 })
    try {
      batchWorker.current = runWorker(reply => {
        if (reply.type === 'progress') setBatch({ done: reply.done, total: reply.total })
        if (reply.type === 'report') { cancelBatch(); complete(reply.report) }
        if (reply.type === 'error') { cancelBatch(); setError(reply.message) }
      })
      batchWorker.current.postMessage({ type: 'batch', config, sequence, options } satisfies WorkerRequest)
    } catch (reason) { cancelBatch(); setError(reason instanceof Error ? reason.message : String(reason)) }
  }

  return { sequence, status, io, placements, replay, playing, batch, error, manual, reset, act, scanBatch, cancelBatch }
}
