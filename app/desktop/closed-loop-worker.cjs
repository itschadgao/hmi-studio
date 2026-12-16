'use strict'
// This process-local worker owns both the pipe and the complete device state.
// The webview only drains observations. It never schedules a plant step.
const { parentPort, workerData } = require('node:worker_threads')
const { join } = require('node:path')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { connectSim } = require('./sim-wire.cjs')
const { setup, project, variables, config, sequence, faultId, buildRoot } = workerData
const { createPlant, plantPorts, runTrial, validateSlots, simulate } = require(join(buildRoot,'dist-main','plant.cjs'))
const { periodMs, signals } = setup
const commands = signals.filter(s=>s.direction==='command')
const feedbacks = signals.filter(s=>s.direction==='feedback')
const byId = new Map(variables.map(v=>[v.id,v]))
const ring = []
// Keep several seconds of observations even when a background webview polls slowly.
// The project chart has a separate, smaller point budget.
const capacity = Math.min(2048, Math.max(512, Math.floor(65536/signals.length)))
const times = []
const events = [], issues = new Set()
let client, plant, current, ticking, failure='', clock, started=0, ticks=0, cycles=0
let last=0, lastMs=0, jitter=0, maxMs=0, overruns=0, skipped=0, lastStamp=0, endSeen=false, ending=false
let previous=[], lastChange=0, wallMs=0
const canonical = new Map()
const pushEvent = text => {
  if(events.length===60)events.shift()
  events.push(ticks*periodMs+' ms · '+text)
}
const fault = reason => {
  failure = String(reason?.message || '仿真通道已中断').replace(/LS[23]-[a-f0-9]{32}/ig,'[已隐藏]').slice(0,220)
  stopClock()
  client?.close()
  pushEvent('已停止 · '+failure)
}
function checkPlan() {
  const problem=validateSlots(setup,variables)
  if(problem)throw Error(problem)
  if(!config)return
  const ports=plantPorts(config,sequence)
  if(ports.length!==signals.length)throw Error('场景端口未完整配置。')
  for(const s of signals) {
    const port=ports.find(p=>p.port.toLowerCase()===s.port.toLowerCase())
    if(!port || port.type!==s.type || port.direction!==s.direction || port.unit!==s.unit)
      throw Error('请核对仿真端口 '+s.port+' 的类型、单位和方向。')
    canonical.set(s.id,port.port)
  }
  if(faultId&&!config.faults?.some(f=>f.id===faultId))throw Error('所选故障不属于此仿真。')
}
function snapshotValues() {
  return feedbacks.map(s=>{
    if(plant)return current.feedback[canonical.get(s.id)]
    const v=byId.get(s.id)
    return v.source==='simulation'?simulate(v,ticks*periodMs):v.manual
  })
}
function metrics() {
  const sorted=times.slice().sort((a,b)=>a-b)
  const bytes=ticks*(56+signals.length*9)
  return {ticks,cycles,elapsedMs:ticks*periodMs,wallMs,lastMs,p95:sorted[Math.ceil(.95*sorted.length)-1]??0,maxMs,
    jitter,overruns,skipped,bytes,issues:[...issues],events,frame:current?.frame??null}
}
async function scan() {
  const begin=performance.now()
  if(last)jitter=Math.max(jitter,Math.abs(begin-last-periodMs))
  last=begin
  const sent=snapshotValues()
  const values=await client.exchange(sent,ticks+1)
  lastMs=performance.now()-begin
  maxMs=Math.max(lastMs,maxMs)
  times.push(lastMs)
  if(times.length>2048)times.shift()
  if(plant) {
    const input=Object.fromEntries(commands.map((s,i)=>[canonical.get(s.id),values[i]]))
    current=plant.step(input)
    if(current.issues.length)for(const issue of current.issues)if(issues.size<40)issues.add(issue)
    const { Home,AtEnd }=current.feedback
    if(AtEnd===true)endSeen=true
    if(endSeen && Home===true){cycles++;endSeen=false}
    if(current.frame)current.frame.cycles=cycles
  }
  ticks++
  const observed=plant?snapshotValues():sent
  let c=0,f=0
  const packed=signals.map(s=>s.direction==='command'?values[c++]:observed[f++])
  // Keep wall time for charts. The model always advances one negotiated period per acknowledgment.
  lastStamp=Math.max(Date.now(),lastStamp+1)
  ring.push({seq:ticks,timeMs:lastStamp,values:packed})
  if(ring.length>capacity)ring.shift()
  if(signals.length<=64) {
    for(let i=0;i<signals.length;i++){
      const s=signals[i]
      if(s.type==='bool' && previous[i]!==packed[i]){
        pushEvent(s.port+' '+(packed[i]?'开':'关'))
        if(s.direction==='command')lastChange=ticks
      }
    }
    if(plant&&ticks-lastChange===Math.ceil(5000/periodMs))pushEvent('命令保持超过 5 s，请核对传感器和工步。')
  }
  previous=packed
  wallMs=performance.now()-started
  const finished=performance.now()
  if(finished-begin>periodMs)overruns++
}
function stopClock() {
  if(clock){
    const processClock=clock
    clock=null
    processClock.kill()
  }
}
function loop() {
  const kernel=resolveKernel()
  let tail=Buffer.alloc(0),active=false,previousTick=-1
  const pulse=clock=spawn(kernel.python,['-I','-B','-S','-u',kernel.file,String(periodMs)],{
    windowsHide:true,stdio:['ignore','pipe','ignore'],
  })
  pulse.once('error',()=>{if(!ending&&!failure)fault(Error('仿真时钟启动失败。'))})
  pulse.once('exit',()=>{if(!ending&&!failure)fault(Error('仿真时钟已退出。'))})
  pulse.stdout.on('error',()=>{if(!ending&&!failure)fault(Error('仿真时钟已中断。'))})
  pulse.stdout.on('data',data=>{
    if(ending||failure)return
    const packet=tail.length?Buffer.concat([tail,data]):data
    const length=packet.length-(packet.length%8)
    tail=packet.subarray(length)
    if(!length)return
    const tick=Number(packet.readBigUInt64LE(length-8))
    if(tick<=previousTick)return
    skipped+=tick-previousTick-1
    previousTick=tick
    if(active){skipped++;return}
    if(!ticks)started=performance.now()
    active=true
    ticking=scan().catch(fault).finally(()=>{active=false})
  })
}
function resolveKernel(){
  const home=join(__dirname,'..','..','hmi')
  return {python:process.env.HMI_STUDIO_PYTHON||join(home,'.venv','Scripts','python.exe'),file:join(home,'backend','closed_loop_clock.py')}
}
async function handle(op,data) {
  if(op==='trial'){
    checkPlan()
    if(!config)throw Error('自动测试需要带反馈的仿真。')
    return runTrial(config,sequence,periodMs,faultId||undefined)
  }
  if(op==='publish'){
    checkPlan()
    if(config) {
      plant=createPlant(config,sequence,periodMs,faultId||undefined)
      current=plant.snapshot()
    }
    const revision=createHash('sha256').update(JSON.stringify({project,setup,faultId})).digest('hex')
    client=await connectSim({code:data.code})
    const counts=await client.publish({project,revision,periodMs,signals})
    return {name:client.name,...counts}
  }
  if(op==='status')return client.status()
  if(op==='start'){
    const state=await client.status()
    if(!state.ready)throw Error('请先在 LinkScope 确认仿真端口。')
    await client.start()
    started=performance.now()
    pushEvent('启动隔离交换 · 周期 '+periodMs+' ms')
    if(faultId){
      const message='已注入故障 · '+config.faults.find(f=>f.id===faultId).name
      issues.add(message);pushEvent(message)
    }
    loop()
    return {running:true}
  }
  if(op==='stop'){
    ending=true
    stopClock()
    await ticking
    if(!failure) {
      try{await client.stop();pushEvent('双方已确认停止')}catch(e){fault(e)}
    }
    client?.close()
  }
  if(started&&!ending&&!failure&&performance.now()-(last||started)>(ticks?Math.max(500,periodMs*10):2000))fault(Error('仿真周期超时，已停止。'))
  const after=data.after||0
  return {rows:ring.filter(r=>r.seq>after),meter:metrics(),lost:!!ring.length && after<ring[0].seq-1,fault:failure}
}
parentPort.on('message',async ({id,op,data})=>{
  try{parentPort.postMessage({id,value:await handle(op,data)})}
  catch(e){fault(e);parentPort.postMessage({id,error:failure})}
})
