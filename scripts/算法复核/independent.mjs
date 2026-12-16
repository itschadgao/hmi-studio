import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { cam, motion, sizing, pid, timing, convert, mechanics, stopping, winder, cutting, path, modbus, jsonNumber } from './frontend.mjs'

const checks = [], repro = {}
function equal(name, actual, expected, tol = 1e-9) {
  if (typeof expected === 'number') assert.ok(Math.abs(actual-expected) <= tol*Math.max(1,Math.abs(expected)), `${name}: ${actual} ≠ ${expected}`)
  else assert.deepEqual(actual,expected,name)
  checks.push({name, expected, actual})
}
const report = (id, input, expected, actual) => { repro[id] = {input,expected,actual} }

// Convention: compare shape derivatives from independent polynomials or finite differences.
equal('CAM quintic midpoint position',cam.evalLaw('quintic',.5)[0],.5)
equal('CAM quintic midpoint speed',cam.evalLaw('quintic',.5)[1],30/16)
equal('CAM poly7 endpoint jerk',cam.evalLaw('poly7',1).slice(1),[0,0,0])
equal('CAM cycloidal midpoint speed',cam.evalLaw('cycloidal',.5)[1],2)
equal('CAM harmonic start acceleration',cam.evalLaw('harmonic',0)[2],Math.PI**2/2)
equal('CAM cubic endpoint acceleration',cam.evalLaw('cubic',1)[2],-6)
equal('CAM parabolic one-sided acceleration',cam.evalLaw('parabolic',.5)[2]-cam.evalLaw('parabolic',.50001)[2],8)
for (const law of cam.curveOrder) {
  const probe = .2187, dx = 1e-5
  const a=cam.evalLaw(law,probe-dx), b=cam.evalLaw(law,probe+dx), mid=cam.evalLaw(law,probe)
  for (let i=0; i<3; i++) equal(`CAM ${law} derivative ${i+1}`,(b[i]-a[i])/(2*dx),mid[i+1],2e-6)
}
for (const [law,joints] of [['modified_sine',[.125,.875]],['modified_trapezoid',[.125,.375,.5,.625,.875]]])
  for (const g of joints) for (let i=0;i<3;i++) equal(`CAM ${law} continuity d${i} at ${g}`,cam.evalLaw(law,g-1e-9)[i],cam.evalLaw(law,g+1e-9)[i],2e-6)
const camProfile = (points,patch={}) => ({...cam.blankProfile(),cycle:360,rpm:60,points:points.map(([x,y],i)=>({x,y,curve:i<points.length-1?'quintic':null})),...patch})
const camPeakMiss = camProfile([[0,0],[10.1,0],[10.2,100],[10.3,0],[360,0]],{vLimit:5000,aLimit:10000})
const theta = (camPeakMiss.points[2].x - camPeakMiss.points[1].x)/360
const analyticPeak = { travel:100, vMax:100*(15/8)/theta, aMax:100*(10/Math.sqrt(3))/theta**2, vOver:true,aOver:true }
report('CAM-01',camPeakMiss,analyticPeak,{metrics:cam.metrics(camPeakMiss),diagnosis:cam.diagnose(camPeakMiss),segment:cam.segments(camPeakMiss)[1]})
assert.equal(repro['CAM-01'].actual.metrics.vMax,0)
const smoothCam = camProfile([[0,0],[20,100],[40,200],[360,0]],{rpm:600})
const joint = cam.diagnose(smoothCam)
assert.ok(joint.issues.some(issue=>issue.node===1))
report('CAM-02',smoothCam,{node1VelocityJump:0,node1AccelJump:0},joint)
const mismatched = camProfile([[0,0],[360,6000]],{unit:'pulse',mechType:'screw',screwLead:10,loadMass:1})
report('CAM-03',mismatched,'pulse units require pulse/mm before mass×acceleration or torque calculation',cam.metrics(mismatched))

// Rest-to-rest motion oracles from the area under velocity and integrated jerk.
const mkAxis=(over={})=>({id:'x',name:'X',unit:'mm',start:0,end:1,vmax:100,amax:10,dmax:10,jerk:0,...over})
const job=(a,props={})=>({name:'check',description:'',mode:'independent',timeMode:'fastest',duration:1,cycle:4,axes:[a],...props})
const tri=motion.plan(job(mkAxis()))
equal('MOTION analytical triangle speed',tri.axes[0].vPeak,Math.sqrt(10))
equal('MOTION analytical triangle time',tri.time,2*Math.sqrt(.1))
const jerk=motion.plan(job(mkAxis({end:2,amax:1000,dmax:1000,jerk:10})))
const tj=Math.cbrt(2/(2*10))
equal('MOTION jerk triangle displacement',motion.stateAt(jerk.axes[0],jerk.time+1).p,2)
equal('MOTION jerk triangle time',jerk.time,4*tj)
equal('MOTION fewer than max acceleration',jerk.axes[0].aPeak,10*tj)
const fixed=job(mkAxis({end:1}),{timeMode:'fixed',duration:49.9995,cycle:1})
const fixedPlan=motion.plan(fixed), smp=motion.sample(fixed,fixedPlan)
equal('MOTION ordinary fixed-time antiderivative',motion.stateAt(fixedPlan.axes[0],fixedPlan.time+1).p,1)
report('MOT-01',fixed,{endTime:49.9995,endPosition:1,truncatedIfEndMissing:true},
  {plannedTime:fixedPlan.time,samples:smp.t.length,lastTime:smp.t.at(-1),lastPosition:smp.axes[0].pos.at(-1),truncated:smp.truncated})
assert.ok(!smp.truncated && smp.t.at(-1) < 49.9995)
const tiny=job(mkAxis({end:1e-120}))
report('MOT-02',tiny,{fastest:2*Math.sqrt(1e-120/10),positionAfter:1e-120},motion.plan(tiny))
assert.equal(repro['MOT-02'].actual.time,0)

const sz={...structuredClone(sizing.templates[0].sizing), moves:[{ id:'move',kind:'move',distance:100,time:1000,accel:250 },{id:'wait',kind:'dwell',distance:0,time:500,accel:0}],
  mechanism:{...sizing.defaultMechanism,lead:10,mass:20,screwLength:0,friction:0,efficiency:1},
  drive:{...sizing.defaultDrive,ratio:2,gearEfficiency:1,couplingInertia:0}, motors:[] }
const sr=sizing.analyze(sz), leadArm=.01/(2*Math.PI)
const motorRpm=.1/(1-.25)/.01*2*60
const jMotor=20*leadArm**2/4
const torque=jMotor*(motorRpm*Math.PI/30)/.25
equal('SERVO ball-screw kinetic-energy ratio',sr.loadInertia,jMotor*1e4)
equal('SERVO motor RPM from lead and area',sr.maxSpeed,motorRpm)
equal('SERVO RMS with 500ms dwell',sr.rms,torque*Math.sqrt(.5/1.5))
equal('SERVO recovered kinetic energy',sr.regenEnergy,.5*jMotor*(motorRpm*Math.PI/30)**2)
const rmsBad={...sz,safety:1,motors:[{id:'A',name:'check',ratedPower:10,ratedTorque:.02,peakTorque:100,ratedSpeed:2000,maxSpeed:4000,inertia:1}],selected:'A'}
const m=sizing.analyze(rmsBad).motors[0]
assert.ok(m.rms>rmsBad.motors[0].ratedTorque && m.ok)
report('SIZE-01',rmsBad,{rms:Math.sqrt(.5/1.5)*((jMotor+1e-4)*(motorRpm*Math.PI/30)/.25),ok:false},m)

const pp=pid.normalize({process:{kind:'fopdt',gain:2,t1:2,t2:0,deadTime:0},controller:{kp:0,ti:0,td:0,ts:.2,outMin:-10,outMax:10},
  scenario:{pv0:0,u0:0,setpoint:0,stepAt:0,disturbance:1,disturbanceAt:0,duration:4}})
const ptrace=pid.simulate(pp).trace
equal('PID exact first-order ZOH at 2 seconds',ptrace.pvTrue[10],2*(1-Math.exp(-1)))
const largeTs = {...pp,controller:{...pp.controller,ts:10},scenario:{...pp.scenario,duration:110}}
equal('PID ZOH remains bounded with Ts/T=5',pid.simulate(largeTs).trace.pvTrue[1],2*(1-Math.exp(-5)))
const ruleInput = {...pp,process:{...pp.process,deadTime:1},lambda:2}
const tuning = Object.fromEntries(pid.rules(ruleInput).map(x=>[x.key,x.gains]))
equal('PID open-loop ZN PID',tuning['zn-pid'],{kp:1.2,ti:2,td:.5})
equal('PID SIMC PI gain and reset',tuning.simc,{kp:1/3,ti:2,td:0})
const p0={...pp,process:{...pp.process,gain:1},controller:{...pp.controller,kp:1,ts:.1},scenario:{...pp.scenario,duration:2,setpoint:1,disturbance:0}}
const pSim=pid.simulate(p0)
assert.deepEqual(pSim.trace.u.slice(0,2),[0,0])
report('PID-01',p0,{atStep:{u:1,pv:0},pvAt0_1:1-Math.exp(-.1/2)},{u:pSim.trace.u.slice(0,2),pv:pSim.trace.pvTrue.slice(0,2)})
const pInd={...p0,scenario:{...p0.scenario,setpoint:9,disturbance:0},controller:{...p0.controller,kp:0,ti:0}}
const err=pid.simulate(pInd).metrics
report('PID-02',pInd,{iae:18},err)
equal('PID exposed IAE off-by-one witness',err.iae,18.9)
const pSat={...p0,scenario:{...p0.scenario,setpoint:20,u0:10},controller:{...p0.controller,ti:1}}
const sat=pid.simulate(pSat)
assert.ok(sat.trace.u.every(value=>value===10) && sat.metrics.saturated===0)
report('PID-03',pSat,{saturated:1,reason:'upper bound and positive rejected integral on every scan'},
  {saturated:sat.metrics.saturated,u:sat.trace.u,issues:sat.issues})
const doublePole={...pp,process:{kind:'sopdt',gain:1,t1:1,t2:1,deadTime:0},controller:{...pp.controller,ts:.1},scenario:{...pp.scenario,duration:3}}
const dp=pid.simulate(doublePole)
report('PID-05',doublePole,{pvAt1:1-2*Math.exp(-1)},{pvAt1:dp.trace.pvTrue[10],substeps:dp.substeps})
assert.ok(dp.trace.pvTrue[10] > 1-2*Math.exp(-1)+.015)

const act=(id,mechanism,duration,delay,deps=[],zone='')=>({id,label:id,mechanism,duration,delay,deps,zone,code:''})
const tJob={name:'check',description:'',blockName:'FB_Schedule',targetCycle:0,mechanisms:[{id:'m1',name:'X',kind:'axis'},{id:'m2',name:'Y',kind:'axis'}],
  actions:[act('A','m1',100,20),act('B','m2',50,10,[{action:'A',edge:'start'}]),act('C','m2',40,10,[{action:'A',edge:'end'},{action:'B',edge:'end'}])]}
const t=timing.analyze(tJob)
equal('TIMING mixed dependency earliest times',[t.times.A.start,t.times.B.start,t.times.C.start,t.cycle],[20,30,130,170])
equal('TIMING backwards-pass slack B',t.times.B.slack,40)

const s={speed:1000,cycle:10,response:'cyclic',decel:.1,spread:10,delays:[{key:'sensor',name:'Sensor',min:5,max:7}]}
const r=stopping.stopRange(s)
equal('STOP range and repeatability with scan uncertainty',[r.min,r.max,r.nominal,r.repeat],[60,82,71,11])
equal('STOP constant-deceleration crawl distance',stopping.slowdownDistance(s,50),37.5)
const sampled=stopping.simulateStops(s,2000,1)
assert.ok(sampled.stops.every(x=>x>=60&&x<=82) && Math.abs(sampled.mean-71)<.5)
checks.push({name:'STOP all seed-1 draws in analytical bounds',actual:[Math.min(...sampled.stops),Math.max(...sampled.stops),sampled.mean],expected:{min:60,max:82,mean:71}})

const conveyor={kind:'drum',diameter:100,teeth:20,pitch:5,ratio:10,ratedHz:50,ratedRpm:1500}
equal('MECH line travel at rated motor',mechanics.conveyorSpeeds(conveyor,'hz',50).line,15*Math.PI)
equal('MECH signed cylinder force on blind and rod sides',mechanics.cylinderForce(20,10,.5),{push:50*Math.PI,pull:37.5*Math.PI})
equal('MECH one way time with valve delay',mechanics.strokeTime({stroke:150,speed:300,response:20}),.52)
equal('MECH ANR per extend–retract',mechanics.airPerCycle(20,10,100,.5),175*Math.PI*.0001*(1+.5/.1013))
equal('MECH rejects zero gearbox',!!mechanics.conveyorIssue({...conveyor,ratio:0}),true)

equal('ANALOG IEC analog quarter-span scaling',convert.mapSpan(6912,{lo:0, hi:27648},{lo:4,hi:20}),8)
equal('ANALOG reverse-span midpoint',convert.mapSpan(12,{lo:20,hi:4},{lo:0,hi:100}),50)
equal('DATA IEEE binary32 1.0',convert.parseValue('Real','1').bytes,[0x3f,0x80,0,0])
equal('DATA signed register -1 to 0xFFFF',convert.parseRegister('-1'),65535)
const canon=[0x12,0x34,0x56,0x78]; const byteOrders=[[0x1234,0x5678],[0x5678,0x1234],[0x3412,0x7856],[0x7856,0x3412]]
for (let i=0;i<4;i++) {
  const order=convert.orders[4][i]
  equal('DATA wire words '+order.key,convert.registersOf(convert.toWire(canon,order)),byteOrders[i])
  equal('DATA inverse permutation '+order.key,convert.fromWire(convert.bytesOfRegisters(byteOrders[i]),order),canon)
}
const raw={lo:0,hi:65535}, eng={lo:0,hi:100}, names={raw:'Raw16',eng:'Value'}
report('CONV-01',{raw,eng,names,lang:'st',rawValue:65535},{expectedEngineering:100,expectedRaw:65535,signedIntMaximum:32767},
  {input:convert.scaleCode('st','in',raw,eng,names),output:convert.scaleCode('st','out',raw,eng,names)})
const lowWordFirst=convert.bytesOfRegisters([0,0x3f80]);
report('CONV-02',{registers:[0,0x3f80]},'Each 16-bit register is high-byte first, register word order is device-specific',
  convert.orders[4].slice(0,2).map(order=>({order:order.key,hint:order.hint,real:convert.interpret(convert.fromWire(lowWordFirst,order)).real})))

const wind={...winder.defaultWinder,thickness:1,width:100,density:1,core:100,full:200,tension:4,taper:0,mode:'rewind',speed:60,ratio:1,
  accelTime:1,stopTime:2,coreInertia:1,efficiency:50,friction:0,motorInertia:0,ratedTorque:1,maxTorque:100,maxSpeed:10000,ratedSpeed:5000}
const w=winder.analyse(wind), inner=winder.rollAt(wind,100)
equal('WINDER material length from annulus',w.length,Math.PI/4*(.2**2-.1**2)/.001)
equal('WINDER mass from volume × density',w.fullMass,1000*.1*Math.PI/4*(.2**2-.1**2))
equal('WINDER tension lever and efficiency',inner.steady,.4)
equal('WINDER rpm from circumference',inner.motorRpm,60/(Math.PI*.1))
report('WIND-01',{job:wind,diameter:100},{accelerationTorque:40.4},{accelerationTorque:inner.accel,steady:inner.steady})
equal('WINDER current inertial torque witness',inner.accel,20.4)
const lowRating={...wind,tension:60}; const lowW=winder.analyse(lowRating)
report('WIND-02',lowRating,{continuousTorqueFails:true,ok:false},lowW.checks)
assert.ok(lowW.checks.some(c=>c.level==='ok') && lowW.checks.some(c=>/过热/.test(c.text)))

const rotary={...cutting.defaultRotary,length:580,maxTorque:1000,ratedTorque:100,maxSpeed:50000}
const rot=cutting.planCut(rotary)
equal('CUT cycle and rate by independent unit conversion',rot.cycleTime,.58)
equal('CUT knife surface travel per tooth',rot.pitch,Math.PI*100)
const badDwell=rot.parts.find(p=>p.kind==='dwell')
report('CUT-01',rotary,{nonNegativeParts:true,surfaceTravel:Math.PI*100,feasibleOnlyWithValidPhases:true},
  {parts:rot.parts,mode:rot.mode,slaveTravel:rot.samples.at(-1).s,feasible:rot.feasible})
assert.ok(badDwell.len<0 && rot.feasible)
const searchJob={...cutting.defaultRotary,length:800,maxTorque:.2,ratedTorque:.1,maxSpeed:3000}
const exact=cutting.planCut({...searchJob,length:cutting.pitchOf(searchJob)})
assert.equal(exact.feasible,true)
const claimed = cutting.minCutLength(searchJob)
const verifyDense = cutting.planCut({...searchJob,length:claimed},4000)
const peakRotary = (searchJob.knifeInertia + searchJob.motorInertia) *
  (1 / ((Math.PI*100-Math.PI*100*20/360)/1000) * (35/16)) / .05
report('CUT-02',searchJob,{existsFeasibleLength:cutting.pitchOf(searchJob),shortestIsFinite:true},
  {minimum:claimed,equalCutFeasible:exact.feasible,recheckPeakTorque:verifyDense.peakTorque,recheckFeasible:verifyDense.feasible,analyticStopPeakTorque:peakRotary})
assert.ok(claimed > cutting.pitchOf(searchJob) && !verifyDense.feasible && peakRotary > searchJob.maxTorque)
const flying = {...cutting.defaultFlying,speed:60,length:1200,syncLength:200,accelLimit:10,law:'quintic'}
const fp=cutting.planCut(flying)
equal('CUT flying forward travel',fp.stroke,200+(1/10)*(15/8)*1000)

const arc={start:{x:0,y:0},segs:[{kind:'ccw',x:10,y:10,r:10}],vmax:1000,accel:100,corner:'stop',tolerance:1}
const arcPlan=path.planPath(arc)
equal('PATH quarter arc length',arcPlan.length,5*Math.PI)
equal('PATH circular radial-only speed limit',arcPlan.segs[0].cap,Math.sqrt(1000))
const vArc=.999*arcPlan.segs[0].vpeak
report('PATH-01',arc,{totalAccelerationMaximum:100},
  {v:vArc,tangential:100,centripetal:vArc*vArc/10,total:Math.hypot(100,vArc*vArc/10)})
const longRadius={...arc,segs:[{kind:'ccw',x:10,y:0,r:1e12}]}
report('PATH-02',longRadius,{length:10},path.geometry(longRadius))
assert.ok(repro['PATH-02'].actual.geo[0].length>1e12)

const link={protocol:'rtu',baud:19200,parity:'even',stopBits:1,slaveDelay:0,pollGap:0,timeout:200,retries:2,maxRegs:125,tcpLatency:4}
const remote={id:'1',name:'Station',regs:125,regBlocks:1,bits:0,bitBlocks:1,writes:0,offline:false}
equal('MODBUS maximum FC03 request and response bytes',modbus.framesOf(remote,link),[{kind:'read-regs',request:8,response:255}])
equal('MODBUS low-baud gap at 19200 and 11 bits',modbus.frameGap(link),1000*3.5*11/19200)
equal('MODBUS fixed high-baud gap',modbus.frameGap({...link,baud:38400}),1.75)
const blocks={...remote,regs:250,regBlocks:2}
const trueByBlocks=[{...remote,id:'1:a',regs:1},{...remote,id:'1:b',regs:249}]
report('MB-01',{station:blocks,actualRangeSizes:[1,249],link},modbus.pollCycle(trueByBlocks,link),modbus.pollCycle([blocks],link))
assert.deepEqual([repro['MB-01'].expected.frames,repro['MB-01'].actual.frames],[3,2])
const offline=modbus.pollCycle([{...remote,offline:true}],link)
report('MB-02',{station:{...remote,offline:true},link},{attempts:3,requestBytes:24},offline)
assert.deepEqual([offline.frames,offline.stations[0].bytes],[1,8])

writeFileSync(new URL('independent-results.json',import.meta.url),JSON.stringify({checks,repro},jsonNumber,2))
console.log(JSON.stringify({ checks: checks.length, repro: Object.keys(repro) },null,2))
