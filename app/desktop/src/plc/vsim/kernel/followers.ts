import { evaluate, masterSpeed } from '../../cam/engine.ts'
import { plan, stateAt, type AxisPlan } from '../../motion/engine.ts'
import type { Follower, StateOf } from './model.ts'

const epsilon = 1e-9

export function speedDeviation(actual: number, target: number): number {
  if (Math.abs(actual - target) <= epsilon) return 0
  return target === 0 ? Infinity : Math.abs((actual - target) / target) * 100
}

export function rampMotion(initial: number, target: number, acceleration: number, seconds: number) {
  const gap = target - initial
  const rampTime = Math.min(seconds, Math.abs(gap) / acceleration)
  const v = rampTime < seconds ? target : initial + Math.sign(gap) * rampTime * acceleration
  const rampDistance = (initial + v) * rampTime / 2
  return { v, rampTime, rampDistance, distance: rampDistance + v * (seconds - rampTime) }
}

export interface MasterMotion { travel: number; speed: number }
const stoppedMaster: MasterMotion = { travel: 0, speed: 0 }

export class FollowingAxis {
  readonly kind = 'follower'
  readonly state: StateOf<'follower'>
  private virtualTravel = 0
  private lastTravel = 0
  private masterVelocity = 0
  private limited = false
  private requested = false
  private homeOn = false
  private returnMove: { axis: AxisPlan; start: number; elapsed: number } | undefined

  constructor(readonly config: Follower) {
    const { min, max } = config.params
    this.state = { kind: 'follower', x: Math.max(min, Math.min(max, 0)), v: 0, engaged: false, synced: false }
  }

  get phaseAdvancing() {
    return this.config.params.coupling.mode === 'cam' && this.requested && this.masterVelocity !== 0 && !this.limited
  }

  advance(master: MasterMotion | undefined, engage: boolean, home: boolean, seconds: number, limit: (x: number) => void) {
    const d = this.config, p = d.params, s = this.state, coupling = p.coupling
    if ('virtual' in p.master) {
      this.virtualTravel += p.master.virtual.speed * seconds
      master = { travel: this.virtualTravel, speed: p.master.virtual.speed }
    }
    const { travel, speed } = master ?? stoppedMaster
    const previousTravel = this.lastTravel
    this.lastTravel = travel
    this.masterVelocity = speed
    const startHome = home && (!this.homeOn || this.requested)
    this.homeOn = home
    this.requested = engage
    s.synced = false
    if (!engage) {
      s.engaged = false
      s.v = 0
      this.limited = false
      if (startHome) {
        if (p.min > 0 || p.max < 0) limit(0)
        else {
          const axis = plan({ name: d.name, description: '', mode: 'independent', timeMode: 'fastest', duration: 0, cycle: 10,
            axes: [{ id: d.id, name: d.name, unit: 'mm', start: s.x, end: 0, vmax: p.v, amax: p.a, dmax: p.a, jerk: 0 }],
          }).axes[0]
          if (axis) this.returnMove = { axis, start: s.x, elapsed: 0 }
        }
      }
      const move = this.returnMove
      if (move) {
        move.elapsed += seconds
        const at = stateAt(move.axis, move.elapsed)
        s.x = move.start + at.p
        s.v = at.v
        if (move.elapsed >= move.axis.time) {
          s.x = s.v = 0
          this.returnMove = undefined
        }
      }
      return
    }
    this.returnMove = undefined
    if (this.limited) return
    let x: number, v: number, target: number
    if (coupling.mode === 'gear') {
      if (!s.engaged) s.v = 0
      target = coupling.ratio * speed
      const motion = rampMotion(s.v, target, p.a, seconds)
      v = motion.v
      x = s.x + motion.distance
    } else {
      if (!coupling.cam) return
      const { profile } = coupling.cam, cycle = coupling.masterCycle
      if (!s.engaged) {
        const crossed = travel > previousTravel
          ? Math.floor((travel + epsilon) / cycle) > Math.floor((previousTravel + epsilon) / cycle)
          : Math.ceil((travel - epsilon) / cycle) < Math.ceil((previousTravel - epsilon) / cycle)
        if (!crossed) { s.v = 0; return }
      }
      const offset = travel % cycle
      const distance = Math.abs(offset) <= epsilon || cycle - Math.abs(offset) <= epsilon ? 0 : offset < 0 ? offset + cycle : offset
      const at = evaluate(profile, distance / cycle * profile.cycle)
      x = at.s
      v = at.v / masterSpeed(profile) * (speed / cycle * profile.cycle)
      target = speed
    }
    if (x < p.min - epsilon || x > p.max + epsilon) {
      s.x = Math.max(p.min, Math.min(p.max, x))
      s.v = 0
      s.engaged = false
      this.limited = true
      limit(x)
      return
    }
    s.x = Math.max(p.min, Math.min(p.max, x))
    s.v = v
    s.engaged = true
    const error = speedDeviation(v, target)
    s.synced = (coupling.mode === 'gear' || speed !== 0) && (error === 0 || error < p.syncTol)
  }
}
