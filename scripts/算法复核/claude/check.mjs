import { pid, cutting, cam, sizing } from '../frontend.mjs'
const base = pid.normalize({})
// PID-03 my own: U0 at limit, SP far above, Kp=Ti=1 — trace u and count
const L = pid.normalize({ ...base, process: { kind: 'fopdt', gain: 1, t1: 10, t2: 0, deadTime: 0 },
  controller: { ...pid.defaultController, kp: 1, ti: 1, ts: 0.1, outMin: -10, outMax: 10, dOnPv: true },
  scenario: { ...pid.defaultScenario, pv0: 0, u0: 10, setpoint: 20, stepAt: 0, duration: 5 } })
const s = pid.simulate(L)
console.log('PID-03 u first/last', s.trace.u.slice(0, 4), s.trace.u.at(-1), 'sat', s.metrics.saturated)
// same but step later (realistic): stepAt 1
const L2 = pid.normalize({ ...L, scenario: { ...L.scenario, u0: 0, stepAt: 1, duration: 20 } })
const s2 = pid.simulate(L2); console.log('PID realistic sat', s2.metrics.saturated, 'umax', s2.metrics.uMax)
// PID-01
const L3 = pid.normalize({ ...base, process: { kind: 'fopdt', gain: 1, t1: 2, t2: 0, deadTime: 0 },
  controller: { ...pid.defaultController, kp: 1, ti: 0, ts: 0.1, outMin: -10, outMax: 10 },
  scenario: { ...pid.defaultScenario, pv0: 0, u0: 0, setpoint: 1, stepAt: 0, duration: 5 } })
const s3 = pid.simulate(L3); console.log('PID-01 stepAt0 u', s3.trace.u.slice(0, 3), 'pv end', s3.trace.pvTrue.at(-1))
const s4 = pid.simulate(pid.normalize({ ...L3, scenario: { ...L3.scenario, stepAt: 0.1 } })); console.log('PID-01 stepAt0.1 u', s4.trace.u.slice(0, 3), 'pv end', s4.trace.pvTrue.at(-1))
// IAE default loop relative extra
const d = pid.simulate(pid.normalize({})); const last = Math.abs(d.trace.sp.at(-1) - d.trace.pvTrue.at(-1)) * 0.1
console.log('IAE default', d.metrics.iae, 'extra term', last)
