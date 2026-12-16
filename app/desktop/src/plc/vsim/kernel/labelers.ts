import { rampMotion } from './followers.ts'
import type { Labeler, Part, StateOf } from './model.ts'

const epsilon = 1e-9

interface Application {
  part: Part
  offset: number
  position: number
  travel: number
}

export class LabelDispenser {
  readonly kind = 'labeler'
  readonly state: StateOf<'labeler'>
  gap = false
  private commanded = false
  private exhausted = false
  private sent = 0
  private applying: Application | undefined

  constructor(readonly config: Labeler) {
    this.state = { kind: 'labeler', dispensing: false, left: config.params.stock, v: 0, fed: 0 }
  }

  get part() { return this.applying?.part }

  get low() { return this.exhausted || this.config.params.stock > 0 && this.state.left <= this.config.params.lowAt }

  get ready() {
    return !this.state.dispensing && !this.exhausted && (this.config.params.stock === 0 || this.state.left > 0)
  }

  command(on: boolean, empty: boolean): boolean {
    this.gap = false
    if (!this.state.dispensing) delete this.state.missed
    if (empty) {
      this.exhausted = true
      this.state.left = 0
    }
    const start = on && !this.commanded && this.ready
    this.commanded = on
    return start
  }

  start(part: Part | undefined, position: number, offset: number) {
    this.sent = 0
    this.state.dispensing = true
    if (this.state.left > 0) this.state.left--
    this.applying = part ? { part, offset, position, travel: 0 } : undefined
    if (!part) this.state.missed = true
  }

  advance(seconds: number, speed: number, factor: number, position?: number, leaving = false) {
    const p = this.config.params, s = this.state
    if (!s.dispensing) return
    const target = ('follow' in p.speed ? speed * p.speed.follow : p.speed.fixed) / factor
    const motion = rampMotion(s.v, target, p.a, seconds)
    if (motion.distance <= 0) { s.v = motion.v; return }
    const remaining = p.labelLength - this.sent
    const finished = remaining - motion.distance <= epsilon
    const elapsed = finished ? this.completionTime(s.v, target, remaining, motion, seconds) : seconds
    const advance = finished ? remaining : motion.distance
    this.sent += advance
    s.fed += advance
    const applying = this.applying
    if (applying) {
      if (position === undefined) this.applying = undefined
      else {
        const moved = Math.abs(position - applying.position)
        applying.travel += Math.min(moved, speed * elapsed)
        applying.position = position
        // A bottle leaving before the last of the label was fed cannot receive a complete label.
        if (leaving && (!finished || moved + epsilon < speed * elapsed)) this.applying = undefined
      }
    }
    s.v = finished ? 0 : motion.v
    if (!finished) return
    s.dispensing = false
    this.gap = true
    const applied = this.applying
    this.applying = undefined
    if (applied) return { part: applied.part, offset: applied.offset, slip: Math.abs(p.labelLength - applied.travel) / p.labelLength * 100 }
  }

  private completionTime(initial: number, target: number, remaining: number, motion: ReturnType<typeof rampMotion>, seconds: number) {
    // Invert the same ramp integral over the last partial scan.
    if (remaining > motion.rampDistance) {
      return target > 0 ? Math.min(seconds, motion.rampTime + (remaining - motion.rampDistance) / target) : seconds
    }
    const acceleration = Math.sign(target - initial) * this.config.params.a
    const end = Math.sqrt(Math.max(0, initial ** 2 + 2 * acceleration * remaining))
    return Math.min(seconds, 2 * remaining / (initial + end))
  }
}
