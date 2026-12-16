import type { Value } from '../../sequence/engine.ts'
import type { DeviceState, Keyframe, Part, ScenePlacement, Values } from '../kernel/model.ts'
import type { Replay } from '../workerMessages.ts'
import type { SceneFrame } from './types.ts'
import { blendRotation, lerp } from '../kernel/rigid.ts'

export const mix = (a: number, b: number, fraction: number) => a + (b - a) * fraction

function lastIndex<T>(rows: readonly T[], time: number, at: (row: T) => number) {
  let left = 0, right = rows.length
  while (left < right) {
    const mid = (left + right) >>> 1
    if (at(rows[mid]!) <= time) left = mid + 1
    else right = mid
  }
  return left - 1
}

function blendState(a: DeviceState, b: DeviceState | undefined, fraction: number): DeviceState {
  if (a.kind === 'cylinder' && b?.kind === 'cylinder') return { ...a, pos: mix(a.pos, b.pos, fraction),
    ...(a.turns !== undefined && b.turns !== undefined ? { turns: mix(a.turns, b.turns, fraction) } : {}) }
  if (a.kind === 'gripper' && b?.kind === 'gripper') return { ...a, pos: mix(a.pos, b.pos, fraction) }
  if (a.kind === 'axis' && b?.kind === 'axis') return { ...a, x: mix(a.x, b.x, fraction) }
  if (a.kind === 'follower' && b?.kind === 'follower') return { ...a, x: mix(a.x, b.x, fraction), v: mix(a.v, b.v, fraction) }
  if (a.kind === 'labeler' && b?.kind === 'labeler') return { ...a, fed: mix(a.fed, b.fed, fraction), v: mix(a.v, b.v, fraction) }
  if (a.kind === 'conveyor' && b?.kind === 'conveyor') return { ...a, travel: mix(a.travel, b.travel, fraction),
    ...(a.stock !== undefined && b.stock !== undefined ? { stock: mix(a.stock, b.stock, fraction) } : {}) }
  return a
}

function blendFrame(a: Keyframe, b: Keyframe, time: number, pickups: ReadonlyMap<string, Part['at']>): Keyframe {
  const fraction = (time - a.t) / (b.t - a.t)
  const states = Object.fromEntries(Object.entries(a.states).map(([id, state]) => [id, blendState(state, b.states[id], fraction)]))
  const following = new Map(b.parts.map(p => [p.id, p.at]))
  const parts = a.parts.map(p => {
    const next = pickups.get(p.id) ?? following.get(p.id)
    if ('device' in p.at && next && 'device' in next && next.device === p.at.device) {
      return { ...p, at: { ...p.at, s: mix(p.at.s, next.s, fraction) } }
    }
    return p
  })
  const rigid=a.rigid?.map((body,i)=>{
    const next=b.rigid?.[i]
    if(!next||body.node!==next.node)return body
    return {...body,position:lerp(body.position,next.position,fraction),center:lerp(body.center,next.center,fraction),
      rotation:blendRotation(body.rotation,next.rotation,fraction),velocity:lerp(body.velocity,next.velocity,fraction)}
  })
  return { ...a, t: time, states, parts,...(rigid?{rigid}:{}) }
}

export function prepareReplay(replay: Replay, initialStep: string, placements: readonly ScenePlacement[]) {
  const { final, initialValues, cycleTimes, trace } = replay
  const { events, keyframes } = trace
  const start = trace.dropped ? events[0]?.t ?? final.t : 0
  const frames = keyframes.at(-1)?.t === final.t ? keyframes : [...keyframes, final]
  const times = (row: { t: number }) => row.t
  const steps: { t: number; from: string; to: string }[] = []
  const io = new Map<string, { t: number; value: Value; previous: Value }[]>()
  for (const event of events) {
    if (event.type === 'step') steps.push(event)
    if (event.type === 'io') {
      const series = io.get(event.name)
      if (series) series.push(event)
      else io.set(event.name, [event])
    }
  }
  const pickups = new Map<number, Map<string, Part['at']>>()
  for (const { event } of placements) {
    if (event.action !== 'pick') continue
    const list = pickups.get(event.t) ?? new Map()
    list.set(event.part, event.from)
    pickups.set(event.t, list)
  }
  const defaults = trace.dropped ? final.values : initialValues
  return {
    start, end: final.t, issues: final.issues,
    at(requested: number): SceneFrame {
      const time = Math.max(start, Math.min(final.t, requested))
      if (time === final.t) return final
      const index = Math.max(0, lastIndex(frames, time, times))
      const a = frames[index]!, b = frames[index + 1]
      const frame = b && time > a.t ? blendFrame(a, b, time, pickups.get(b.t) ?? new Map()) : a
      const values: Record<string, Value> = { ...defaults }
      for (const [name, series] of io) {
        const i = lastIndex(series, time, times)
        values[name] = i >= 0 ? series[i]!.value : series[0]!.previous
      }
      const stepIndex = lastIndex(steps, time, times)
      const step = stepIndex >= 0 ? steps[stepIndex]!.to : trace.dropped ? steps[0]?.from ?? final.step : initialStep
      const cycles = Math.max(0, lastIndex(cycleTimes, time, t => t))
      return { ...frame, step, cycles, values: values satisfies Values }
    },
  }
}
