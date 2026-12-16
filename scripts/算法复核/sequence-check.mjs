import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { sequence, timing, jsonNumber } from './frontend.mjs'
import { newBlock, parseBlock } from './st-runner.mjs'

const out = name => new URL(name, import.meta.url)
const variable = (name, dir = 'input', type = 'Bool') => ({ name, dir, type, comment: '', address: '' })
const step = (id, no, timeout = 0, actions = []) => ({ id, no, name: id, timeout, comment: '', actions })
const transition = (id, from, to, condition) => ({ id, from, to, condition, comment: '' })
const action = (qualifier, target, value = '') => ({ qualifier, target, value })
const model = (name, variables, steps, transitions) => ({ name, description: '', blockName: 'FB_' + name, initial: steps[0].id, variables, steps, transitions })
const holdSequence = model('BranchAndActions', [variable('Go'), variable('Alternate'), variable('Back'), variable('Active', 'output'),
  variable('Latch', 'output'), variable('Count', 'static','Int')], [step('s1',10,0,[action('N','Active')]),
  step('s2',20,0,[action('S','Latch'), action('P','Count','Count + 1')]), step('s3',30,0,[action('R','Latch')])],
  [transition('t1','s1','s2','Go'), transition('t2','s1','s3','Alternate'), transition('t3','s2','s3','Back'), transition('t4','s3','s1','Back')])
const timer = model('Timer', [], [step('s1',10), step('s2',20)], [transition('t1','s1','s2','StepTime >= T#200MS')])
const resetCase = model('ResetCase', [variable('Go')], [step('s1',10),step('s2',20)], [transition('t1','s1','s2','Go')])
const timeout = model('Timeout', [variable('Go')], [step('s1',10,200),step('s2',20)], [transition('t1','s1','s2','Go')])
const conditionType = model('ConditionType', [], [step('s1',10),step('s2',20)], [transition('t1','s1','s2','1')])

function run(seq, inputs, format, dt = 100) {
  const chk = sequence.check(seq)
  const text = sequence.generate(seq, format).content
  writeFileSync(out(`${seq.blockName}.${format === 'codesys_st' ? 'st' : 'scl'}`), text)
  const block = newBlock(text)
  let sim = sequence.initSim(seq)
  const snapshot = (scan, values) => ({ step: seq.steps.find(step => step.id === scan.step)?.no, time: scan.time,
    fault: scan.fault, faultStep: scan.faultStep, ...Object.fromEntries(seq.variables.filter(v => v.dir !== 'input').map(v => [v.name, values[v.name.toLowerCase()]])) })
  return inputs.map((values, i) => {
    const t = i * dt
    for (const [key, val] of Object.entries(values)) {
      const field = seq.variables.find(v => v.name === key && v.dir === 'input')
      if (field) sim.values[key.toLowerCase()] = val
    }
    sim = values.Reset ? sequence.initSim(seq, sim.values) : sequence.scan(seq, chk, sim, dt, !!values.Hold)
    const expected = snapshot(sim, sim.values)
    let actual
    try {
      const tree = block.scan(values, t)
      actual = { step: tree.STEP, time: tree.STEPTIME, fault: tree.FAULT, faultStep: tree.FAULTSTEP,
        ...Object.fromEntries(seq.variables.filter(v => v.dir !== 'input').map(v => [v.name, tree[v.name.toUpperCase()]])) }
    } catch (error) { actual = { error: error.message } }
    const differences = Object.keys(expected).filter(key => !Object.is(expected[key], actual[key]))
    return { t, input: values, sim: expected, generated: actual, differences }
  })
}

const examples = []
const both = ['siemens_scl','codesys_st']
const fill = sequence.templates.find(t => t.key === 'fill').seq
const pickPlace = sequence.templates.find(t => t.key === 'pick-place').seq
for (const [seq, inputs] of [
  [fill, Array.from({length:45},(_,k)=>({ Start: true, BottleIn:k%15<10, BottleOK:k%18<12, ClampClosed:k%10<8,
    HeadDown:true,LevelOK:true,HeadUp:true, Hold:k===5 || k===6 }))],
  [pickPlace, Array.from({length:40},(_,k)=>({ ...Object.fromEntries(pickPlace.variables.filter(v=>v.dir==='input').map((v,i)=>[v.name, (k+i)%17 !== 0])), Hold:k>4&&k<7 }))],
  [holdSequence, [{Go:true,Alternate:true,Hold:true}, {Go:true,Alternate:true,Hold:false}, {},{Back:true}, {Back:true}, {Go:false,Back:false,Alternate:true},{}]],
]) {
  for (const format of both) {
    const trace = run(seq, inputs, format)
    const timedDifferent = trace.filter(scan => scan.differences.includes('time')).length
    const behavioural = trace.filter(scan => scan.differences.some(key => key !== 'time')).length
    examples.push({ name: seq.name, format, scans: trace.length, timedDifferent, behavioural, trace })
    if (seq === holdSequence) {
      assert.deepEqual(trace.slice(0,5).map(row => row.sim.step), [10,20,20,30,10])
      assert.deepEqual(trace.slice(0,5).map(row => row.sim.Latch), [false,false,true,true,false])
      assert.equal(trace[2].sim.Count, 1)
      assert.equal(trace[1].sim.Active, false)
      assert.equal(behavioural, 0)
    }
  }
}

const cases = {}
for (const format of both) {
  // TON starts from ET=0 at the first scan with IN=true after the entry-scan reset.
  const timerTrace = run(timer, Array.from({length:6},()=>({})), format)
  assert.deepEqual(timerTrace.slice(0,4).map(row=>[row.sim.step,row.generated.step]), [[10,10],[10,10],[20,10],[20,20]])
  const reset = run(resetCase, [{Reset:true, Go:true}], format)
  assert.deepEqual([reset[0].sim.step,reset[0].generated.step],[10,20])
  const plcDue = run(timeout, [{},{},{},{Go:true}], format)
  assert.deepEqual([plcDue[3].generated.step, plcDue[3].generated.fault, plcDue[3].generated.faultStep], [20,true,10])
  const jsDue = run(timeout, [{},{},{Go:true}], format)
  assert.deepEqual([jsDue[2].sim.step, jsDue[2].sim.fault], [20,false])
  const condition = run(conditionType, [{}], format)
  assert.equal(condition[0].sim.step,20)
  assert.match(condition[0].generated.error,/expected BOOL/)
  cases[format] = { timerTrace, reset, plcDue, jsDue, condition }
}

const timingAction = (id, duration, mechanism) => ({ id, label: id, code: id, mechanism, duration, delay: 0, deps: [], zone: '' })
const schedule = { name:'Two outputs', description:'', blockName:'FB_TimingFault', targetCycle:0,
  mechanisms:[{id:'m1',name:'Axis 1',kind:'axis'},{id:'m2',name:'Axis 2',kind:'axis'}],
  actions:[timingAction('Early',1000,'m1'),timingAction('Late',100,'m2')] }
const timingTrace = {}
for (const format of both) {
  const text = timing.generate(schedule, format).content
  writeFileSync(out(`${schedule.blockName}.${format === 'codesys_st' ? 'st':'scl'}`), text)
  const block = newBlock(text)
  const track = Array.from({length:13}, (_,i) => {
    const t = i*100
    const d = block.scan({Start:i===0, Simulate:false, Early_Done:false,Late_Done:false},t)
    return {t, fault:d.FAULT, faultStep:d.FAULTSTEP, early:d.EARLY_CMD, late:d.LATE_CMD, busy:d.BUSY}
  })
  const fault = track.find(row => row.fault)
  assert.deepEqual(fault,{t:1100,fault:true,faultStep:2,early:true,late:false,busy:false})
  assert.equal(track[12].early,false)
  const empty = timing.generate({...schedule,actions:[]},format).content
  assert.match(empty,/Array\[1\.\.0\]/)
  assert.throws(()=>parseBlock(empty),/invalid ARRAY bounds/)
  timingTrace[format]={schedule, track, invalidArray:empty.match(/Array\[1\.\.0\].*?;/)?.[0]}
}
writeFileSync(out('scan-comparison.json'),JSON.stringify({dtMs:100,examples,cases,timingTrace},jsonNumber,2))
console.log(JSON.stringify({examples:examples.map(({trace,...item})=>item), sequenceCounterexamples:Object.keys(cases.siemens_scl), timingFault:timingTrace.siemens_scl.track.find(row=>row.fault)},null,2))
