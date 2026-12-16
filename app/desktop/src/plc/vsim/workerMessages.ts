import type { Sequence } from '../sequence/engine.ts'
import type { DebugReport } from './kernel/analysis.ts'
import type { RunOptions, RunStatus, ScenePlacement, Trace, TraceEvent, Values, VSim } from './kernel/model.ts'

export type Speed = 1 | 5 | 20 | 'fast'
export type WorkerRequest =
  | { type: 'init' | 'batch'; config: VSim; sequence: Sequence; options: RunOptions }
  | { type: 'run'; speed: Speed }
  | { type: 'pause' | 'scan' | 'step' | 'stop' }
  | { type: 'manual'; id: string; value: boolean }

export type IOPoint = Extract<TraceEvent, { type: 'io' }>
export interface Replay { trace: Trace; initialValues: Values; cycleTimes: number[]; final: RunStatus }
export type WorkerReply =
  | { type: 'status'; playing: boolean; data: RunStatus; io: IOPoint[]; placements: ScenePlacement[] }
  | { type: 'replay'; data: Replay }
  | { type: 'report'; report: DebugReport }
  | { type: 'progress'; done: number; total: number }
  | { type: 'error'; message: string }
