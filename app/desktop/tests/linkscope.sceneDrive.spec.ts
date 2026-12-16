import { describe, expect, it } from 'vitest'
import { driveAt, driveOptions } from '../src/linkscope/sceneDrive.ts'
import type { Frame, Reading, Signal } from '../src/linkscope/source.ts'
import type { Axis, Binding, Conveyor, Cylinder, Follower, Gripper, Sensor } from '../src/plc/vsim/kernel/model.ts'
import { bindingDistance } from '../src/plc/vsim/kernel/sceneTransform.ts'

const epoch = 1797120000000
const signal = (key: string, unit: string, type: Signal['type'] = 'real'): Signal => ({ key, name: key, type, unit })
const mm = signal('mm', 'mm'), percent = signal('pct', '％'), command = signal('cmd', '', 'bool')
const frame = (seq: number, ms: number, key: string, value: Reading['value'], q: Reading['q'] = 'good', atMs = ms): Frame => ({
  seq, timeMs: epoch + ms, values: { [key]: { timeMs: epoch + atMs, q, value } },
})
const cylinder = (): Cylinder => ({ kind: 'cylinder', id: 'Cyl', name: '气缸', extend: 'Feed', extended: 'AtEnd', retracted: 'Home',
  params: { solenoid: 'single', stroke: 100, tExtend: 60, tRetract: 40 } })
const gripper: Gripper = { kind: 'gripper', id: 'Grip', name: '夹爪', close: 'Clamp', closed: 'Closed', opened: 'Open', part: 'GripPart',
  params: { kind: 'jaw', tOpen: 200, tClose: 120 } }
const axis: Axis = { kind: 'axis', id: 'X', name: 'X 轴', start: 'Start', target: 'Setpoint', done: 'Done', busy: 'Busy',
  params: { v: 200, a: 500, d: 400, j: 0, min: -10, max: 90 } }
const follower: Follower = { kind: 'follower', id: 'Slave', name: '跟随轴', engage: 'Engage', inSync: 'Sync',
  params: { master: { virtual: { speed: 10 } }, coupling: { mode: 'gear', ratio: 1 }, min: -20, max: 80, syncTol: 10, v: 45, a: 120 } }
const conveyor: Conveyor = { kind: 'conveyor', id: 'Belt', name: '输送带', run: 'Run',
  params: { speed: 45, length: 200, sensors: [], spawn: null, exit: 'remove' } }
const sensor: Sensor = { kind: 'sensor', id: 'Probe', name: '光电', input: 'Seen', params: { expr: 'TRUE' } }
const keys = (device: Parameters<typeof driveOptions>[0]) => driveOptions(device,
  [mm, percent, command, signal('unset', ''), signal('metres', 'm')]).map(result => [result.key, result.kind])

describe('LinkScope scene drive', () => {
  it('offers only explicit, compatible units or boolean mappings for each device', () => {
    expect(keys(cylinder())).toEqual([['mm', 'position'], ['pct', 'position'], ['cmd', 'command']])
    const double = cylinder()
    double.params.solenoid = 'double'
    expect(keys(double)).toEqual([['mm', 'position'], ['pct', 'position']])
    expect(keys(gripper)).toEqual([['pct', 'position']])
    for (const device of [axis, follower, conveyor]) expect(keys(device)).toEqual([['mm', 'position']])
    expect(keys(sensor)).toEqual([['cmd', 'switch']])
  })

  it('renders measured cylinder position through the existing pose transform and holds on invalid positions', () => {
    const device = cylinder()
    const frames = [frame(38, 0, 'pct', 2), frame(39, 20, 'pct', 98), frame(40, 40, 'pct', 101),
      frame(41, 60, 'pct', null, 'stale'), frame(42, 80, 'pct', 32)]
    expect(driveAt(device, percent, frames, 0, 20)).toMatchObject({ kind: 'position', value: 2, unit: 'mm', feedback: { Home: true, AtEnd: false } })
    const atEnd = driveAt(device, percent, frames, 1, 20)
    expect(atEnd).toMatchObject({ state: { kind: 'cylinder', pos: .98 }, value: 98,
      held: false, feedback: { Home: false, AtEnd: true } })
    const rod: Binding = { node: 'Drive', device: 'Cyl', role: 'rod', motion: 'translate', axis: 'X', stroke: .1 }
    expect(bindingDistance(rod, device, atEnd.state!)).toBeCloseTo(.098)
    expect(driveAt(device, percent, frames, 2, 20)).toMatchObject({ state: atEnd.state, value: 98, held: true, warning: expect.stringContaining('超出') })
    expect(driveAt(device, percent, frames, 3, 20)).toMatchObject({ state: atEnd.state, held: true, warning: expect.stringContaining('过期') })
    expect(driveAt(device, percent, frames, 4, 20)).toMatchObject({ value: 32, held: false })
    expect(driveAt(device, percent, frames.slice(2), 0, 20)).toMatchObject({ state: null, value: null, held: false })
  })

  it('holds older samples at a frame gap but uses a newly sampled absolute position without extrapolation', () => {
    const device = cylinder()
    const frames = [frame(10, 0, 'mm', 12), frame(12, 40, 'mm', 12, 'good', 0),
      frame(13, 60, 'mm', 68, 'good', 59), frame(14, 80, 'mm', 90, 'good', 39)]
    expect(driveAt(device, mm, frames, 1, 20)).toMatchObject({ value: 12, held: true, warning: expect.stringContaining('缺口') })
    expect(driveAt(device, mm, frames, 2, 20)).toMatchObject({ value: 68, held: false })
    expect(driveAt(device, mm, frames, 3, 20)).toMatchObject({ value: 68, held: true, warning: expect.stringContaining('回退') })
    const first = driveAt(device, mm, frames, 3, 20)
    first.feedback.Home = true
    expect(driveAt(device, mm, frames, 3, 20).feedback.Home).toBe(false)
  })

  it('sets only observable states and supports signed cumulative belt travel', () => {
    expect(driveAt(gripper, percent, [frame(1, 0, 'pct', 100)], 0, 20)).toMatchObject({
      value: 100, state: { pos: 1, holding: null }, feedback: { Closed: true, Open: false },
    })
    expect(driveAt(axis, mm, [frame(1, 0, 'mm', -2)], 0, 20)).toMatchObject({ state: { x: -2 }, feedback: {} })
    expect(driveAt(follower, mm, [frame(1, 0, 'mm', 40)], 0, 20)).toMatchObject({ state: { x: 40 }, feedback: {} })
    const belt = driveAt(conveyor, mm, [frame(1, 0, 'mm', -450)], 0, 20)
    expect(belt).toMatchObject({ value: -450, state: { travel: -450 }, feedback: {} })
    const roller: Binding = { node: 'Roller', device: 'Belt', role: 'belt', motion: 'rotate', axis: 'Z', stroke: 360 }
    expect(bindingDistance(roller, conveyor, belt.state!)).toBe(-810)
    expect(driveAt(sensor, command, [frame(1, 0, 'cmd', true), frame(2, 20, 'cmd', null, 'bad')], 1, 20)).toMatchObject({
      kind: 'switch', value: true, state: { kind: 'sensor', value: true }, held: true, feedback: { Seen: true },
    })
  })

  it('synchronizes an unknown cylinder only after enough continuous command time, then follows actual time', () => {
    const device = cylinder()
    const frames = [frame(100, 0, 'cmd', true), frame(101, 20, 'cmd', true), frame(102, 45, 'cmd', true),
      frame(103, 66, 'cmd', false), frame(104, 86, 'cmd', false), frame(105, 107, 'cmd', false)]
    expect(driveAt(device, command, frames, 0, 20)).toMatchObject({ kind: 'command', state: null, value: null, warning: expect.stringContaining('端点') })
    expect(driveAt(device, command, frames, 2, 20).state).toBeNull()
    expect(driveAt(device, command, frames, 3, 20)).toMatchObject({ value: 100, state: { pos: 1, dir: 0 }, feedback: { AtEnd: true } })
    expect(driveAt(device, command, frames, 4, 20)).toMatchObject({ value: 50, state: { pos: .5, dir: -1 }, feedback: { AtEnd: false } })
    expect(driveAt(device, command, frames, 5, 20)).toMatchObject({ value: 0, state: { pos: 0, dir: 0 }, feedback: { Home: true } })
    const midStroke = frames.slice(3, 5)
    expect(driveAt(device, command, midStroke, 1, 20)).toMatchObject({ state: null, held: false })
  })

  it('freezes the last trusted command pose across a gap and recovers only after a new confirmed endpoint', () => {
    const device = cylinder()
    const frames = [frame(1, 0, 'cmd', false), frame(2, 20, 'cmd', false), frame(3, 40, 'cmd', true),
      frame(4, 60, 'cmd', true), frame(5, 80, 'cmd', null, 'bad'), frame(6, 100, 'cmd', true),
      frame(7, 120, 'cmd', true), frame(8, 140, 'cmd', true), frame(9, 160, 'cmd', true)]
    expect(driveAt(device, command, frames, 2, 20)).toMatchObject({ feedback: { Home: true }, value: 0, held: false })
    const last = driveAt(device, command, frames, 3, 20)
    expect(last.value).toBeCloseTo(100 / 3)
    for (let index = 4; index <= 7; index++) {
      const frozen = driveAt(device, command, frames, index, 20)
      expect(frozen.value).toBeCloseTo(100 / 3)
      expect(frozen).toMatchObject({ state: { moving: false, dir: 0 }, held: true, warning: expect.stringContaining('重新同步') })
    }
    expect(driveAt(device, command, frames, 8, 20)).toMatchObject({ value: 100, held: false, feedback: { AtEnd: true } })
    expect(driveAt(device, command, frames.slice(6), 2, 20).state).toBeNull()
  })

  it('does not reread a full rolling window of unanchored commands on each live append', () => {
    const device = cylinder()
    device.params.tExtend = device.params.tRetract = 400
    let reads = 0
    const make = (seq: number) => {
      const row = frame(seq, seq * 20, 'cmd', seq % 2 === 0)
      const values = row.values
      return { ...row, get values() { reads++; return values } }
    }
    let frames = Array.from({ length: 4096 }, (_, i) => make(1 + i))
    expect(driveAt(device, command, frames, frames.length - 1, 20).state).toBeNull()
    reads = 0
    for (let seq = 4097; seq <= 4110; seq++) {
      frames = [...frames.slice(1), make(seq)]
      expect(driveAt(device, command, frames, frames.length - 1, 20).state).toBeNull()
    }
    expect(reads).toBeLessThan(120)
  })

  it('matches forward minimum and maximum trajectories on fresh and rolling captures', () => {
    const device = cylinder()
    let seed = 173
    const rand = () => { seed = Math.imul(seed, 1664525) + 1013904223 >>> 0; return seed / 4294967296 }
    const clip = (x: number) => Math.min(1, Math.max(0, x))

    function forward(window: readonly Frame[]) {
      let minimum = 0, maximum = 1, value: number | null = null, held = false
      for (const [index, current] of window.entries()) {
        const previous = window[index - 1], input = previous?.values.cmd?.value
        const dt = previous ? current.timeMs - previous.timeMs : 0
        if (previous && current.seq === previous.seq + 1 && dt <= 60 && typeof input === 'boolean'
            && typeof current.values.cmd?.value === 'boolean') {
          const delta = input ? dt / 60 : -dt / 40
          minimum = clip(minimum + delta)
          maximum = clip(maximum + delta)
        } else { minimum = 0; maximum = 1 }
        held = maximum - minimum > 1e-9
        if (!held) value = (minimum + maximum) * 50
      }
      return { value, held: held && value !== null }
    }

    for (let round = 0; round < 12; round++) {
      let elapsed = 0, seq = 900
      const capture = Array.from({ length: 75 }, () => {
        elapsed += Math.floor(rand() * 35) + 5
        seq += rand() < .07 ? 2 : 1
        const lost = rand() < .09
        return frame(seq, elapsed, 'cmd', lost ? null : rand() < .5, lost ? 'bad' : 'good')
      })
      for (let end = 1; end <= capture.length; end++) {
        const window = capture.slice(Math.max(0, end - 20), end)
        const expected = forward(window)
        const cached = driveAt(device, command, window, window.length - 1, 20)
        const fresh = driveAt(cylinder(), command, window, window.length - 1, 20)
        for (const actual of [fresh, cached]) {
          expect(actual.held).toBe(expected.held)
          if (expected.value === null) expect(actual.state).toBeNull()
          else expect(actual.value).toBeCloseTo(expected.value)
        }
      }
    }
  })
})
