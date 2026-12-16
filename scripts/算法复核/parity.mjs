import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { cam, jsonNumber, motion, pid, sequence, sizing, timing } from './frontend.mjs'

const seed = 0x0502026
const tolerance = 1e-9
let rng = seed
const random = () => (rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 2 ** 32
const between = (lo, hi) => lo + (hi - lo) * random()
const pick = values => values[Math.floor(random() * values.length)]
const count = (lo, hi) => Math.floor(between(lo, hi + 1))
const clone = structuredClone
const cases = []
function add(module, label, input, category = 'boundary') {
  const n = cases.filter(row => row.module === module).length
  cases.push({ id: `${module}-${String(n + 1).padStart(3, '0')}`, module, label, category, input })
}
const step = (id, no, actions = []) => ({ id, no, name: id, timeout: 0, comment: '', actions })
const variable = (name, dir = 'input', type = 'Bool') => ({ name, dir, type, address: '', comment: '' })
const edge = (id, from, to, condition) => ({ id, from, to, condition, comment: '' })
const action = (qualifier, target, value = '') => ({ qualifier, target, value })

function camInput(profile) {
  const phases = [0, profile.cycle, -1, profile.cycle * 1.1, ...Array.from({ length: 18 }, () => between(0, profile.cycle))]
  for (const point of profile.points) phases.push(point.x, point.x - 1e-7, point.x + 1e-7)
  const laws = cam.curveOrder.flatMap(kind => [0, 1e-9, 1 / 8, 1 / 3, 1 / 2, 2 / 3, 7 / 8, 1 - 1e-9, 1, between(0, 1)].map(t => [kind, t]))
  return { profile, probes: phases, laws }
}
for (const p of cam.presets) add('cam', p.key, camInput(p.profile), 'fixture')
const camBase = cam.blankProfile()
const cam2 = (cycle, rpm, stroke, law, extra = {}) => camInput({ ...camBase, cycle, rpm, ...extra,
  points: [{ x: 0, y: 0, curve: law }, { x: cycle, y: stroke, curve: null }] })
add('cam', 'flat', cam2(360, 60, 0, 'quintic'))
add('cam', 'tiny stroke', cam2(1, 1, 1e-12, 'poly7'))
add('cam', 'high jerk', cam2(360, 60000, -1e6, 'modified_sine'))
add('cam', 'zero rpm direct-engine input', cam2(360, 0, 10, 'quintic'))
add('cam', 'negative rpm direct-engine input', cam2(360, -60, 10, 'cycloidal'))
add('cam', 'pulse/screw', cam2(360, 60, 10000, 'poly7', { unit: 'pulse' }))
add('cam', 'degree/direct', cam2(720, 120, 90, 'modified_trapezoid', { unit: 'deg', mechType: 'direct' }))
add('cam', 'narrow interior excursion', camInput({ ...camBase, cycle: 360, rpm: 60,
  points: [[0, 0], [10, 0], [10.1, 100], [10.2, 0], [360, 0]].map(([x, y], i) => ({ x, y, curve: i < 4 ? 'quintic' : null })) }))
for (let i = 0; i < 56; i++) {
  const cycle = pick([60, 360, 720, between(1, 1500)])
  const n = count(2, 8)
  const points = Array.from({ length: n }, (_, k) => ({ x: cycle * k / (n - 1), y: random() < .2 ? 0 : between(-300, 300),
    curve: k === n - 1 ? null : pick(cam.curveOrder) }))
  if (i % 2 === 0) points[n - 1].y = points[0].y
  const p = { ...camBase, unit: pick(['mm', 'deg', 'pulse']), mechType: pick(['screw', 'direct']), cycle, rpm: between(1, 6000),
    vLimit: pick([0, between(1, 1e5)]), aLimit: pick([0, between(1, 1e7)]), screwLead: between(1, 40), loadMass: between(.01, 60), points }
  add('cam', `random-${i}`, camInput(p), 'random')
}

const axis = (id, start, end, vmax, amax, dmax, jerk) => ({ id, name: id, unit: 'mm', start, end, vmax, amax, dmax, jerk })
const motionInput = job => ({ job, times: [-1, 0, 0.0001, 0.01, 0.03, 0.1, .5, 1, 2, 10, 1000] })
const motionBase = motion.normalize({ axes: [axis('x', 0, 1, 100, 10, 10, 0)] })
for (const p of motion.templates) add('motion', p.key, motionInput(p.motion), 'fixture')
for (const [label, patch, axes] of [
  ['rest', {}, [axis('x', 3, 3, 50, 5, 5, 0)]],
  ['triangular', {}, [axis('x', 0, 1, 100, 10, 10, 0)]],
  ['jerk triangle', {}, [axis('x', 0, 2, 1e3, 1e3, 1e3, 10)]],
  ['asymmetric', {}, [axis('x', 100, -100, 30, 20, 37, 150)]],
  ['infeasible fixed', { timeMode: 'fixed', duration: .01 }, motionBase.axes],
  ['tiny travel', {}, [axis('x', 0, 1e-120, 100, 10, 10, 0)]],
  ['huge fixed time', { timeMode: 'fixed', duration: 1e100 }, motionBase.axes],
  ['huge limits', {}, [axis('x', 0, 1, 1e100, 10, 10, 0)]],
  ['zero velocity', {}, [axis('x', 0, 1, 0, 10, 10, 0)]],
  ['negative jerk', {}, [axis('x', 0, 1, 10, 10, 10, -1)]],
  ['zero cycle', { cycle: 0 }, motionBase.axes],
  ['mixed jerk linear', { mode: 'linear' }, [axis('x', 0, 10, 100, 10, 10, 10), axis('y', 4, -1, 100, 30, 10, 0)]],
]) add('motion', label, motionInput({ ...motionBase, ...patch, axes }))
for (let i = 0; i < 56; i++) {
  const axes = Array.from({ length: count(1, 6) }, (_, j) => {
    const start = between(-1000, 1000)
    const end = random() < .15 ? start : start + between(-1200, 1200)
    return axis(`a${j}`, start, end, between(1, 2500), between(5, 20000), between(5, 20000), pick([0, between(10, 1e6)]))
  })
  add('motion', `random-${i}`, motionInput({ ...motionBase, mode: pick(['linear', 'sync', 'independent']), timeMode: pick(['fixed','fastest']),
    duration: between(.01, 40), cycle: pick([.1, 1, 4, 20]), axes }), 'random')
}

const sizingBase = clone(sizing.templates[0].sizing)
const move = (id, distance, time, accel) => ({ id, kind: 'move', distance, time, accel })
for (const p of sizing.templates) add('sizing', p.key, p.sizing, 'fixture')
for (const [label, patch] of [
  ['triangular', { moves: [move('x', 10, 200, 100)] }],
  ['zero time', { moves: [move('x', 10, 0, 0)] }],
  ['negative accel', { moves: [move('x', 10, 200, -1)] }],
  ['stationary no motors', { moves: [move('x', 0, 200, 100)], motors: [] }],
  ['zero rotor', { motors: [{ ...sizingBase.motors[0], inertia: 0 }] }],
  ['negative load', { mechanism: { ...sizingBase.mechanism, mass: -100 } }],
  ['zero ratio', { drive: { ...sizingBase.drive, ratio: 0 } }],
  ['zero lead', { mechanism: { ...sizingBase.mechanism, lead: 0 } }],
  ['tiny ratio', { drive: { ...sizingBase.drive, ratio: 1e-80 } }],
  ['near-zero phase', { moves: [move('x', 10, 1e-12, .75e-12)] }],
]) add('sizing', label, { ...sizingBase, ...patch })
for (let i = 0; i < 56; i++) {
  const kind = pick(sizing.mechKinds).key
  const mechanism = { ...sizingBase.mechanism, kind, mass: between(1, 1200), angle: between(-90, 90), friction: between(0, .3),
    force: between(0, 300), efficiency: between(.3, 1), lead: between(1, 35), pulleyDiameter: between(15, 90), loadInertia: between(1, 30_000) }
  const drive = { ...sizingBase.drive, ratio: between(.2, 30), gearEfficiency: between(.65, 1), gearInertia: between(0, 20) }
  const moves = Array.from({ length: count(1, 7) }, (_, j) => {
    const time = between(25, 4500)
    return random() < .2 ? { id: `m${j}`, kind: 'dwell', distance: 0, time, accel: 0 }
      : move(`m${j}`, between(-500, 500), time, between(.01, .5) * time)
  })
  add('sizing', `random-${i}`, { ...sizingBase, mechanism, drive, moves, brake: random() < .5 }, 'random')
}

const pidBase = pid.normalize({})
function pidInput(loop, index = 0) {
  const stepAt = 2, du = index % 7 === 0 ? -2 : 2
  const ts = index % 5 === 0 ? .13 : .5
  const base = 7
  const series = 't,pv\n' + Array.from({ length: 121 }, (_, k) => {
    const t = k * ts
    const trend = t < 3 ? 0 : (1 - Math.exp(-(t - 3) / 2.3)) * 4 * du
    return `${t},${base + trend}`
  }).join('\n')
  return { loop, series, stepAt, du }
}
for (const p of pid.templates) add('pid', p.key, pidInput(p.loop), 'fixture')
for (const [label, process, controller, scenario] of [
  ['zero-gain', { gain: 0 }, {}, {}], ['zero-cycle', {}, { ts: 0 }, {}],
  ['large-cycle', { t1: .02, deadTime: 0 }, { ts: 10, kp: 5, td: .4 }, { duration: 110 }],
  ['tiny-time-constant', { t1: 1e-15, deadTime: 0 }, { ts: .2 }, { duration: 4 }],
  ['negative process lag', { deadTime: -.1 }, {}, {}], ['huge lag/sample ratio within input schema', { deadTime: 86400 }, { ts: 1e-16 }, { duration: 2e-15, stepAt: 0 }],
  ['one-sided saturation', { t1: 2, deadTime: .2 }, { ti: .15, outMin: 5, outMax: 7 }, { u0: 6, pv0: 6, setpoint: 100 }],
  ['p-only', { deadTime: 0 }, { ti: 0, td: 0 }, {}], ['integrator', { kind: 'integrating', t1: 0, deadTime: 0 }, { kp: .1 }, {}],
  ['same bounds', {}, { outMax: 0 }, {}], ['negative gain', { gain: -1 }, { kp: -1, dOnPv: false }, {}],
]) add('pid', label, pidInput({ ...pidBase, process: { ...pidBase.process, ...process }, controller: { ...pidBase.controller, ...controller },
  scenario: { ...pidBase.scenario, ...scenario } }))
for (let i = 0; i < 56; i++) {
  const ts = pick([.02, .05, .1, .25, .5, 1.7])
  const process = { ...pidBase.process, kind: pick(pid.processKinds).key, gain: pick([-1, 1]) * between(.1, 2), t1: between(.08, 18),
    t2: pick([0, between(.04, 12)]), deadTime: pick([0, between(.01, 5)]) }
  const controller = { ...pidBase.controller, ts, kp: Math.sign(process.gain) * between(.02, 8), ti: pick([0, between(.03, 20)]),
    td: pick([0, between(0, 5)]), n: between(2, 20), b: between(0, 1), dOnPv: random() < .5, outMin: -12, outMax: 12 }
  const duration = Math.max(ts * 12, 8 + i % 12)
  const scenario = { ...pidBase.scenario, pv0: between(-10, 10), u0: between(-10, 10), setpoint: between(-30, 30),
    stepAt: pick([0, 1.123, ts * 5]), disturbanceAt: between(2, duration * .85), disturbance: pick([0, between(-6, 6)]),
    noise: pick([0, .5, between(0, 2)]), duration }
  add('pid', `random-${i}`, pidInput({ ...pidBase, process, controller, scenario, lambda: pick([0, between(.01, 10)]) }, i), 'random')
}

const seqBase = { ...sequence.templates[0].seq, initial: 'x1', variables: [variable('Go'), variable('Done'), variable('Motor', 'output'),
  variable('Count', 'static', 'Int')], steps: [step('x1', 10), step('x2', 20), step('x3', 30)],
  transitions: [edge('t1','x1','x2','Go'), edge('t2','x2','x3','Done'), edge('t3','x3','x1','TRUE')] }
for (const p of sequence.templates) add('sequence', p.key, p.seq, 'fixture')
for (const [label, patch] of [
  ['missing initial', { initial: 'missing' }], ['zero steps', { steps: [], transitions: [] }],
  ['duplicate step no', { steps: [step('x1', 10), step('x2', 10), step('x3', 30)] }],
  ['literal TRUE with parentheses', { transitions: [edge('t1','x1','x2','(TRUE)'), edge('t2','x1','x3','Go')] }],
  ['invalid expression', { transitions: [edge('t1','x1','x2','Go OR')]}],
  ['N and S conflict', { steps: [step('x1',10,[action('N','Motor')]),step('x2',20,[action('S','Motor')]),step('x3',30)] }],
  ['unknown identifier', { transitions: [edge('t1','x1','x2','StepTime >= T#2S AND Missing')] }],
  ['duplicate transition ID', { transitions: [edge('t1','x1','x2','FALSE'), edge('t1','x1','x3','TRUE')] }],
  ['reserved name', { variables: [...seqBase.variables, variable('Step')] }],
  ['non-integer step number direct engine', { steps: [step('x1', 10.5),step('x2', 20),step('x3',30)] }],
]) add('sequence', label, { ...seqBase, ...patch })
const conditionOptions = ['TRUE', '(TRUE)', 'false', 'Go AND NOT Done', 'StepTime >= T#1S200MS','Count > 5',
  'Go OR Ghost','', 'NOT (Go AND Done)', 'DONE', 'Go OR', 'Done MOD 2', 'Count = 1e-3', 'StepTime >= T#3Q']
for (let i = 0; i < 56; i++) {
  const n = count(1, 7)
  const steps = Array.from({ length: n }, (_, j) => step(`a${j}`, (j+1)*10, random() < .5 ? [] :
    [pick([action('N','Motor'),action('S','Motor'),action('R','Motor'),action('P','Count','Count + 1'),action('P','Count','Ghost'),action('S','Go')])]))
  const transitions = Array.from({ length: count(0, 2*n) }, (_, j) => edge(`t${j}`, pick(steps).id,
    random() < .1 ? 'bad' : pick(steps).id, pick(conditionOptions)))
  add('sequence', `random-${i}`, { ...seqBase, initial: random() < .08 ? 'unknown' : steps[0].id, steps, transitions }, 'random')
}

const timingBase = { name: 'check', description: '', targetCycle: 0, blockName: 'FB_Chart',
  mechanisms: [{ id: 'm1', name: 'Axis', kind: 'axis' }, { id: 'm2', name: 'Grip', kind: 'gripper' }] }
const jobAction = (id, duration, delay, deps = [], mechanism = 'm1', zone = '') => ({ id, label: id, code: '', mechanism, duration, delay, deps, zone })
for (const p of timing.templates) add('timing', p.key, p.chart, 'fixture')
for (const [label, actions] of [
  ['empty', []], ['zero duration', [jobAction('a0', 0, 0)]], ['tiny durations', [jobAction('a0', .2, 0), jobAction('a1', .3, .1, [], 'm2')]],
  ['shared zone', [jobAction('a0', 100, 0, [], 'm1', 'Z'), jobAction('a1', 100, 50, [], 'm2', 'Z')]],
  ['cycle', [jobAction('a0', 100, 0, [{action:'a1', edge:'start'}]), jobAction('a1', 50, 0, [{action:'a0', edge:'end'}])]],
  ['missing', [jobAction('a0', 100, 0, [{action:'missing', edge:'end'}])]],
  ['huge start', [jobAction('a0', 10, 1e18), jobAction('a1', 100, 1, [{action:'a0', edge:'end'}], 'm2')]],
]) add('timing', label, { ...timingBase, actions })
for (let i = 0; i < 56; i++) {
  const actions = Array.from({length: count(1, 20)}, (_, j) => jobAction(`a${j}`, pick([0, between(1, 5000)]),
    pick([0, between(1, 600)]), Array.from({length: j ? count(0, 3) : 0}, () => ({action:`a${count(0,j-1)}`, edge:pick(['start','end'])})),
    pick(['m1','m2']), pick(['','Z', 'Other'])))
  add('timing', `random-${i}`, { ...timingBase, targetCycle: pick([0, count(10, 10000)]), actions }, 'random')
}

function run({ module, input: x }) {
  if (module === 'cam') {
    const p = x.profile
    return { masterSpeed: cam.masterSpeed(p), segments: cam.segments(p), metrics: cam.metrics(p), diagnosis: cam.diagnose(p),
      evaluate: x.probes.map(probe => Object.values(cam.evaluate(p, probe))), laws: x.laws.map(([kind, t]) => cam.evalLaw(kind,t)) }
  }
  if (module === 'motion') {
    const p = motion.plan(motion.normalize(x.job))
    return { plan: p, states: p.axes.map(axis => x.times.map(t => motion.stateAt(axis, t))) }
  }
  if (module === 'sizing') return sizing.analyze(x)
  if (module === 'pid') {
    const p = pid.normalize(x.loop)
    return { simulation: pid.simulate(p), rules: pid.rules(p), identify: pid.identify(pid.parseSeries(x.series), x.stepAt, x.du) }
  }
  if (module === 'sequence') {
    const c = sequence.check(x)
    return { issues: c.issues, reachable: [...c.reachable].sort(), errors: c.issues.filter(i=>i.level === 'error').length,
      warnings: c.issues.filter(i=>i.level === 'warn').length }
  }
  if (module === 'timing') {
    const { cycle, times, issues, criticalCount, order } = timing.analyze(x)
    const schedule = [...order].sort((a,b) => times[a].start - times[b].start || order.indexOf(a)-order.indexOf(b))
    return { cycle, times, issues, criticalCount, schedule }
  }
  throw Error(module)
}

function publicCamDigits(path) {
  if (path === 'masterSpeed' || /^metrics\.(travel|vMax|aMax|jMax|torque)$/.test(path) || /^segments\.\d+\.(stroke|vMax|aMax)$/.test(path)) return 3
  if (path === 'metrics.thrust' || /^segments\.\d+\.durationMs$/.test(path)) return 2
  return null
}
function compare(a, b, kind, path = '', out = []) {
  if (typeof a === 'number' && typeof b === 'number') {
    const abs = Math.abs(a - b)
    const rel = a === b ? 0 : abs / Math.max(Math.abs(a), Math.abs(b))
    if (rel > tolerance) {
      const digits = kind === 'cam' ? publicCamDigits(path) : null
      const explained = digits !== null && cam.round(a, digits) === b
      out.push({ path, ts: a, py: b, abs, rel, publicRounding: explained })
    }
  } else if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push({ path: path + '.length', ts: a.length, py: b.length, structural: true })
    for (let i = 0; i < Math.min(a.length, b.length); i++) compare(a[i], b[i], kind, `${path}.${i}`, out)
  } else if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) compare(a[key], b[key], kind, path ? `${path}.${key}` : key, out)
  } else if (a !== b) out.push({ path, ts: a ?? null, py: b ?? null, tsMissing: a === undefined, pyMissing: b === undefined, structural: true })
  return out
}

const here = name => new URL(name, import.meta.url)
writeFileSync(here('parity-inputs.json'), JSON.stringify({ seed, tolerance, cases }, null, 2))
const py = process.env.T050_PYTHON || fileURLToPath(here('../../hmi/.venv/Scripts/python.exe'))
const processResult = spawnSync(py, ['-B', fileURLToPath(here('parity-backend.py')), fileURLToPath(here('parity-inputs.json'))],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true })
if (processResult.status !== 0) throw Error(processResult.error?.message ?? processResult.stderr)
const python = JSON.parse(processResult.stdout)
const typescript = Object.fromEntries(cases.map(item => {
  try { return [item.id, JSON.parse(JSON.stringify({ value: run(item) }, jsonNumber))] }
  catch (error) { return [item.id, { exception: error.name, message: error.message }] }
}))
const differences = Object.fromEntries(cases.map(item => [item.id,
  compare(typescript[item.id].value ?? typescript[item.id], python[item.id].value ?? python[item.id], item.module)]).filter(([, list]) => list.length))
const summary = Object.fromEntries([...new Set(cases.map(item => item.module))].map(module => {
  const items = cases.filter(item => item.module === module)
  const diffs = items.flatMap(item => differences[item.id] ?? [])
  return [module, { cases: items.length, random: items.filter(item => item.category === 'random').length,
    casesWithDifference: items.filter(item => differences[item.id]).length, numeric: diffs.filter(item => item.rel !== undefined).length,
    publicRounding: diffs.filter(item => item.publicRounding).length, structural: diffs.filter(item => item.structural).length,
    tsThrows: items.filter(item => typescript[item.id].exception).map(item => item.id), pyThrows: items.filter(item => python[item.id].exception).map(item => item.id) }]
}))
writeFileSync(here('parity-differences.json'), JSON.stringify({ seed, tolerance, summary, differences }, null, 2))
writeFileSync(here('parity-ts.json'), JSON.stringify(typescript))
writeFileSync(here('parity-py.json'), JSON.stringify(python))
console.log(JSON.stringify(summary, null, 2))
