'use strict'
// The worker owns all station states. A hidden Python pulse source keeps WebView throttling out of the scan.
const {parentPort,workerData}=require('node:worker_threads')
const {join}=require('node:path')
const {spawn}=require('node:child_process')
const {performance}=require('node:perf_hooks')
const {plan,models,initial,waves,buildRoot}=workerData
const {createLineEngine,simulate,loadPhysics}=require(join(buildRoot,'dist-main','plant.cjs'))
const oscillators=new Map(waves.map(v=>[v.id,v]))
const meter={lastMs:0,maxMs:0,p95:0,jitter:0,skipped:0,overruns:0}
const times=[]
const history={alarms:[],interventions:0,stops:0}
let engine,view,last=0,index=-1,clock,closing=false,tail=Buffer.alloc(0),accepted=0
function send(id){
  if(times.length){
    const sorted=times.slice().sort((a,b)=>a-b)
    meter.p95=sorted[Math.ceil(sorted.length*.95)-1]
  }
  parentPort.postMessage({id,accepted,live:{...view,meter,history}})
}
function end(message){
  if(closing)return
  closing=true
  clock?.kill()
  if(message)parentPort.postMessage({error:message})
}
function update(next,inputs){
  if(next.paused&&!view.paused)history.stops++
  for(const issue of next.issues){
    if(history.alarms.length<60&&!history.alarms.includes(issue))history.alarms.push(issue)
  }
  const changes={}
  for(const [id,p] of Object.entries(next.values)){
    const prev=inputs?.[id]??view.values[id]
    if(!prev||p.value!==prev.value||p.q!==prev.q||p.timeMs!==prev.timeMs)changes[id]=p
  }
  view=next
  if(Object.keys(changes).length)parentPort.postMessage({changes,accepted,forces:view.forces})
}
function pulse(data){
  if(closing)return
  const packet=tail.length?Buffer.concat([tail,data]):data
  const length=packet.length-(packet.length%8)
  tail=packet.subarray(length)
  if(!length)return
  const current=Number(packet.readBigUInt64LE(length-8))
  if(current<=index)return
  const skipped=current-index-1
  index=current
  if(view.paused){last=0;return}
  const begin=performance.now()
  if(last)meter.jitter=Math.max(meter.jitter,Math.abs(begin-last-plan.periodMs))
  last=begin
  meter.skipped+=skipped
  const changes={}
  for(const [id,v] of oscillators){
    changes[id]={q:'good',value:simulate(v,view.timeMs),timeMs:Date.now()}
  }
  update(engine.tick(changes))
  meter.lastMs=performance.now()-begin
  meter.maxMs=Math.max(meter.maxMs,meter.lastMs)
  if(meter.lastMs>plan.periodMs)meter.overruns++
  times.push(meter.lastMs)
  if(times.length>2048)times.shift()
}
function startClock(){
  const home=join(__dirname,'..','..','hmi')
  const python=process.env.HMI_STUDIO_PYTHON||join(home,'.venv','Scripts','python.exe')
  clock=spawn(python,['-I','-B','-S','-u',join(home,'backend','closed_loop_clock.py'),String(plan.periodMs)],
    {windowsHide:true,stdio:['ignore','pipe','ignore']})
  clock.once('error',()=>end('产线仿真时钟启动失败。'))
  clock.once('exit',()=>end('产线仿真时钟退出。'))
  clock.stdout.on('error',()=>end('产线仿真时钟中断。'))
  clock.stdout.on('data',data=>{try{pulse(data)}catch(e){end(e.message)}})
}
function receive({op,id,changes,serial,control}){
  if(closing)return
  try {
    if(op==='start'){startClock();send(id);return}
    if(op==='stop'){
      const stopped=view
      for(const key of Object.keys(stopped.forces))update(engine.control({op:'force',id:key,value:null}))
      end()
      parentPort.postMessage({id,accepted,live:{...stopped,values:view.values,forces:{},meter,history}})
      return
    }
    if(op==='update'){
      for(const key of Object.keys(changes))oscillators.delete(key)
      accepted=serial
      update(engine.update(changes),changes)
      // A shared write can be accepted even when it produces no feedback.
      if(!id)parentPort.postMessage({accepted})
    }else if(op==='control'){
      update(engine.control(control))
      if(control.op==='force'||control.op==='fault')history.interventions++
      last=0
    }
    if(id)send(id)
  }catch(error){
    if(op==='control')parentPort.postMessage({id,refused:error.message})
    else end(error.message)
  }
}
async function initialise(){
  if(models.some(m=>m.config.scene.spatial?.physics))await loadPhysics()
  engine=createLineEngine(plan,models,initial)
  view=engine.snapshot()
  // Attach after loading so incoming messages keep their original order.
  parentPort.on('message',receive)
}
initialise().catch(error=>end(error.message))
