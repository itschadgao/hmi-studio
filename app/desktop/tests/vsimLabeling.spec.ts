import { BoxGeometry, Matrix4, Mesh, MeshBasicMaterial, Object3D } from 'three'
import { describe, expect, it } from 'vitest'
import { normalize } from '../src/plc/sequence/engine.ts'
import { examples } from '../src/plc/vsim/examples.ts'
import { scanFaults } from '../src/plc/vsim/kernel/analysis.ts'
import { compileVSim } from '../src/plc/vsim/kernel/config.ts'
import { Machines } from '../src/plc/vsim/kernel/devices.ts'
import { LabelDispenser } from '../src/plc/vsim/kernel/labelers.ts'
import type { Conveyor, Cylinder, Device, Labeler, RunIssue, TraceEvent } from '../src/plc/vsim/kernel/model.ts'
import { bindingTransform } from '../src/plc/vsim/kernel/sceneTransform.ts'
import { Simulation, simulate } from '../src/plc/vsim/kernel/simulation.ts'
import { clonePart, showPart } from '../src/plc/vsim/scene/partAppearance.ts'

const normal = examples.find(item => item.key === 'labeling')!
const late = examples.find(item => item.key === 'labeling-fixed')!
const head = normal.config.devices.find(d => d.kind === 'labeler') as Labeler
const feed = normal.config.devices.find(d => d.kind === 'conveyor') as Conveyor

describe('labeling-line commissioning', () => {
  it('labels ten bottles at their intended position and matches the single-sheet ramp calculation', () => {
    const sim = new Simulation(normal.config, normal.sequence, {}, true)
    while (!sim.stopped) sim.tick()
    const run = sim.result()
    expect(run.status).toMatchObject({ t: 19_673, stop: 'cycles', cycles: 10, issues: [] })
    expect(run.quality).toMatchObject({ produced: 10, qualified: 10, rejected: 0,
      rules: [{ name: '贴标位置 10 ± 1 mm', failures: 0 }, { name: '标签速度匹配', failures: 0 }] })
    const nominalSlip = (125 ** 2 / (2 * 8000)) / 54 * 100
    for (const row of run.quality!.rows) {
      expect(row.attrs.labeled).toBe(true)
      expect(row.attrs.labelOffset).toBeCloseTo(10, 10)
      expect(row.attrs.labelSlip).toBeCloseTo(nominalSlip, 9)
    }
    const first = run.trace.events.find(e => e.type === 'part' && e.action === 'label')!
    expect(first).toMatchObject({ t: 1482, part: 'P1', device: 'Head' })
    expect(run.trace.keyframes.find(frame => frame.t === first.t)?.parts[0]?.attrs?.labeled).toBe(true)
    const gap = run.trace.events.filter(e => e.type === 'io' && e.name === 'labelgap')
    expect(gap.slice(0, 2)).toMatchObject([{ t: first.t, value: true }, { t: first.t + 1, value: false }])
  })

  it('isolates fixed-delay position error and gives the expected fault conclusions', () => {
    const demo = simulate(late.config, late.sequence)
    expect(demo.quality).toMatchObject({ produced: 10, qualified: 0,
      rules: [{ name: '贴标位置 10 ± 1 mm', failures: 10 }, { name: '标签速度匹配', failures: 0 }] })
    const extraTravel = .2 * 60
    for (const row of demo.quality!.rows) {
      expect(row.failed).toEqual(['label_position'])
      expect(Math.abs(Number(row.attrs.labelOffset) - (10 + extraTravel))).toBeLessThanOrEqual(.15)
      expect(row.attrs.labelSlip).toBeCloseTo((150 ** 2 / (2 * 8000)) / 54 * 100, 9)
    }
    expect(demo.status.issues[0]).toMatchObject({ t: 1769, kind: 'quality', part: 'P1', text: expect.stringContaining('22.05') })

    const report = scanFaults(normal.config, normal.sequence)
    const [empty, slow, entry] = report.scenarios
    expect(empty).toMatchObject({ outcome: 'alarm', stop: 'alarm', stepNo: 90, t: 1894 })
    expect(entry).toMatchObject({ outcome: 'alarm', stop: 'alarm', stepNo: 91, t: 1701 })
    expect(slow).toMatchObject({ outcome: 'issues', passed: false, quality: { produced: 10, qualified: 0 } })
    expect(slow!.issues).toHaveLength(10)
    expect(slow!.issues[0]).toMatchObject({ t: 1589, kind: 'quality', text: expect.stringContaining('标签起皱或拉伸') })
    expect(slow!.quality?.rows[0]?.attrs.labelSlip).toBeCloseTo((125 * (54 / 100 + 100 / 16_000) - 54) / 54 * 100, 9)
    expect(slow!.quality?.rows[0]?.failed).toEqual(['builtin:label_speed'])
  })

  it('debits a wasted label on a rising edge, pulses gap once, and requires a new edge to label a bottle', () => {
    const devices = [feed, { ...head, params: { ...head.params, stock: 2, lowAt: 1 } }]
    const machines = new Machines(devices, 1, compileVSim({ ...normal.config, devices }, normal.sequence))
    const issues: RunIssue['kind'][] = [], events: TraceEvent[] = []
    const inputs: Record<string, number | boolean> = {}
    function scan(t: number, dispense: boolean) {
      machines.advance({ feedrun: true, dispense }, t, 1, undefined, event => events.push(event), kind => {
        issues.push(kind)
        return undefined
      })
      machines.inputs(inputs, t, t)
    }
    scan(1, true)
    expect(machines.state('Head')).toMatchObject({ dispensing: true, left: 1, missed: true })
    expect(inputs).toMatchObject({ labellow: true, labelready: false, labelgap: false })
    for (let t = 2; t < 440; t++) scan(t, true)
    expect(inputs.labelgap).toBe(false)
    scan(440, true)
    expect(inputs).toMatchObject({ labelgap: true, labelready: true })
    for (let t = 441; t <= 1040; t++) scan(t, true)
    expect(inputs.labelgap).toBe(false)
    expect(machines.state('Head')).toMatchObject({ left: 1, fed: 54, dispensing: false })
    expect(machines.snapshot(1040).parts[0]?.attrs).toBeUndefined()
    scan(1041, false)
    for (let t = 1042; t <= 1500; t++) scan(t, true)
    expect(issues).toEqual(['label_miss'])
    expect(events.filter(e => e.type === 'part' && e.action === 'label')).toHaveLength(1)
    expect(machines.snapshot(1500).parts[0]?.attrs).toMatchObject({ labeled: true, labelOffset: 10 })
    expect(inputs).toMatchObject({ labelready: false, labellow: true })
  })

  it('applies fixed-speed feed on a stationary bottle and supports exhaustion on an unlimited roll', () => {
    const drive = new LabelDispenser({ ...head, params: { ...head.params, stock: 0, speed: { fixed: 125 } } })
    const part = { id: 'P1', at: { device: 'Feed', s: 0 } }
    expect(drive.low).toBe(false)
    expect(drive.command(true, false)).toBe(true)
    drive.start(part, 0, 10)
    expect(drive.advance(.5, 0, 1, 0)).toEqual({ part, offset: 10, slip: 100 })
    expect(drive.gap).toBe(true)
    expect(drive.command(false, false)).toBe(false)
    expect(drive.gap).toBe(false)
    expect(drive.command(true, true)).toBe(false)
    expect(drive).toMatchObject({ ready: false, low: true, state: { left: 0, fed: 54 } })
  })

  it('renders the label only on finished workpieces, shifts it along the reference axis, and turns the reel by web travel', () => {
    const template = new Object3D(), regular = new MeshBasicMaterial(), warning = new MeshBasicMaterial()
    const label = new Mesh(new BoxGeometry(.05, .001, .04), regular)
    label.position.set(.008, 0, 0)
    label.userData = { hmi_role: 'label', hmi_axis: 'X' }
    template.add(label)
    const visual = clonePart(template), clone = visual.labels[0]!.object
    const pose = { parent: null, matrix: new Matrix4() }
    showPart(visual, pose, warning, warning)
    expect(clone.visible).toBe(false)
    showPart(visual, { ...pose, attrs: { labeled: true, labelOffset: 22 } }, warning, warning)
    expect(clone.visible).toBe(true)
    expect(clone.position.x).toBeCloseTo(-.004)
    showPart(visual, { ...pose, attrs: { labeled: true, labelOffset: 10 } }, warning, warning)
    expect(clone.position.x).toBeCloseTo(.008)
    const rotation = bindingTransform({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      { node: 'Reel', device: 'Head', role: 'spin', axis: 'Y', motion: 'rotate', stroke: 90 }, head,
      { kind: 'labeler', dispensing: false, left: 39, v: 0, fed: 54 }).rotation
    expect(rotation[1]).toBeCloseTo(Math.SQRT1_2)
  })

  it('simulates 20,000 scans with 20 devices, four labelers and 50 steps within one second', () => {
    const steps = Array.from({ length: 50 }, (_, i) => ({
      id: 's' + i, no: i + 1, name: '测试步', timeout: 0,
      actions: [{ target: 'FeedRun', qualifier: 'N' }, ...(i % 2 ? [{ target: 'Dispense', qualifier: 'N' }] : [])],
    }))
    const seq = normalize({ name: '贴标性能', blockName: 'FB_TestLabeler', initial: 's0',
      variables: ['FeedRun', 'Dispense'].map(name => ({ name, dir: 'output', type: 'Bool' })),
      steps, transitions: steps.map((step, i) => ({ id: 't' + i, from: step.id, to: steps[(i + 1) % steps.length]!.id, condition: 'StepTime >= T#390MS' })),
    })
    const belts: Conveyor[] = Array.from({ length: 4 }, (_, i) => ({
      ...feed, id: 'Feed' + i, params: { ...feed.params, sensors: [], spawn: { interval: 800, jitter: 0, maxParts: 6 } },
    }))
    const heads: Labeler[] = belts.map((belt, i) => ({
      kind: 'labeler', id: 'Head' + i, name: '贴标头', dispense: 'Dispense',
      params: { ...head.params, conveyor: belt.id, labelLength: 20, stock: 0 },
    }))
    const devices: Device[] = [...belts, ...heads, ...Array.from({ length: 12 }, (_, i): Cylinder => ({
      kind: 'cylinder', id: 'Cyl' + i, name: '测试气缸', extend: 'Dispense',
      params: { solenoid: 'single', stroke: 50, tExtend: 160, tRetract: 110 },
    }))]
    const start = performance.now()
    const result = simulate({ ...normal.config, scanMs: 10, devices, faults: [], quality: [] }, seq, { cycles: 100, maxMs: 200_000 })
    const elapsed = performance.now() - start
    expect(result.status.scans).toBe(20_000)
    expect(result.coverage.steps).toHaveLength(50)
    expect(heads.every(head => {
      const state = result.status.states[head.id]
      return state?.kind === 'labeler' && state.fed > 0
    })).toBe(true)
    expect(elapsed).toBeLessThan(1000)
  })
})
