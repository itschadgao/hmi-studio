'use strict'
const {Worker}=require('node:worker_threads')
const {randomBytes}=require('node:crypto')
const {join,resolve}=require('node:path')
const {validateSample}=require('./variable-publisher.cjs')

const ensure=(ok,msg,status=422)=>{if(!ok)throw Object.assign(Error(msg),{status})}
const object=x=>x&&typeof x==='object'&&!Array.isArray(x)
const exact=(o,keys)=>object(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))
const operations={start:['revision','variablesRevision','values','station'],read:['handle'],write:['handle','values'],control:['handle','control'],stop:['handle']}
const clean=message=>String(message||'仿真工作线程已停止。').replace(/LS[234]-[a-f0-9]{32}/ig,'[已隐藏]').slice(0,350)
async function payload(req,op){
  ensure(Object.hasOwn(operations,op),'未知仿真操作。',404)
  ensure(req.method==='POST','仿真运行只接受 POST。',405)
  ensure(/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''),'请使用 JSON。',415)
  const chunks=[]
  let size=0
  for await(const part of req.iterator({destroyOnReturn:false})){
    size+=part.length
    if(size>512*1024){req.resume();ensure(false,'请求超过容量。',413)}
    chunks.push(part)
  }
  let body
  try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}catch{ensure(false,'无效的仿真请求。')}
  ensure(exact(body,operations[op]),'仿真请求字段不匹配。')
  if(op==='start'){
    ensure([body.revision,body.variablesRevision].every(v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v)),'请读取已保存的配置。')
    ensure(body.station===''||typeof body.station==='string'&&/^[a-f0-9]{12}$/.test(body.station),'工位来源无效。')
  }else ensure(typeof body.handle==='string'&&/^[a-f0-9]{48}$/.test(body.handle),'运行标识无效。')
  return body
}
function validateValues(s,values,all=false){
  ensure(object(values)&&Object.keys(values).length>0&&(!all||Object.keys(values).length===s.vars.size),'请核对项目变量数量。')
  for(const [id,p] of Object.entries(values)){
    const v=s.vars.get(id)
    ensure(v&&exact(p,['q','value','timeMs'])&&validateSample(v.type,[p.q,p.value,p.timeMs]),'项目变量不存在或读数无效。')
  }
}
function validateControl(s,c){
  ensure(object(c),'请检查调试操作。')
  if(['pause','resume','step'].includes(c.op))ensure(exact(c,['op']),'运行操作参数无效。')
  else if(c.op==='force'){
    const v=s.vars.get(c.id)
    ensure(exact(c,['op','id','value'])&&v&&(c.value===null||validateSample(v.type,['good',c.value,1])),'强制值与变量不匹配。')
  }else if(c.op==='fault'){
    const m=s.models.find(x=>x.config.id===c.station)
    ensure(exact(c,['op','station','faultId'])&&m,'没有找到要注入故障的工站。')
    ensure(c.faultId===''||m.config.faults.length>0,'该工站还没有配置故障。请先停止仿真，在工站的「搭建」中添加故障并保存，再启动仿真。')
    ensure(c.faultId===''||m.config.faults.some(f=>f.id===c.faultId),'该工站没有此故障。可选：'+m.config.faults.map(f=>f.name+'（'+f.id+'）').join('、')+'。')
  }else if(c.op==='breakpoint'){
    ensure(exact(c,['op','point']),'断点参数不完整。')
    if(c.point!==null){
      const p=c.point,v=s.vars.get(p?.id)
      ensure(v&&(exact(p,['id','test'])&&(p.test==='change'||v.type==='bool'&&['rise','fall'].includes(p.test))||
        exact(p,['id','test','value'])&&v.type!=='bool'&&['gte','lte'].includes(p.test)&&Number.isFinite(p.value)),'无效的断点条件。')
    }
  }else ensure(false,'未知调试操作。')
}

function createLineHost({port,proxyToken,license,share,canStart,buildRoot=process.env.HMI_STUDIO_BUILD_ROOT||__dirname,
  spawnWorker=data=>new Worker(join(__dirname,'line-worker.cjs'),{workerData:data}),validate,leaseMs=180000}){
  // Bound bursts without merging changes that might be observed by a breakpoint.
  const maxAhead=16
  let current,closed=false
  async function read(s,path){
    try{
      const response=await fetch('http://127.0.0.1:'+port()+'/api/plc/'+path+'?workspaceId='+s.id,{
        method:'GET',redirect:'error',signal:AbortSignal.any([s.abort.signal,AbortSignal.timeout(12000)]),
        headers:{'x-hmistudio-proxy':proxyToken,'x-hmistudio-window':'1'},
      })
      if(response.ok)return await response.json()
    }catch{}
    ensure(false,'本项目的仿真或变量不可用，请刷新后重新核对。',409)
  }
  async function load(s,b){
    const [doc,vars]=await Promise.all([read(s,'line'),read(s,'project-variables')])
    ensure(doc.workspaceId===s.id&&vars.workspaceId===s.id&&doc.plan&&doc.revision===b.revision&&vars.revision===b.variablesRevision,'仿真绑定或变量表已变化，请刷新后检查。',409)
    // Match runningPlan and warningsFor in src/line/types.ts.
    const own=!b.station&&doc.plan.stations.length===1?doc.plan.stations[0].vsimId:b.station
    const plan={...doc.plan,stations:doc.plan.stations.filter(s=>own?s.vsimId===own:s.inLine!==false)}
    const ids=plan.stations.map(s=>s.vsimId)
    const others=new Set(Object.entries(doc.stationWarnings??{}).filter(([id])=>!ids.includes(id)).flatMap(([,rows])=>rows))
    ensure(!(doc.warnings??[]).some(text=>!others.has(text)),'仿真绑定或变量表已变化，请刷新后检查。',409)
    ensure(plan.stations.length>=1&&plan.stations.length<=8,'工位数量无效。')
    const models=await Promise.all(plan.stations.map(async station=>{
      ensure([station.vsimId,station.sequenceId].every(id=>typeof id==='string'&&/^[a-f0-9]{12}$/.test(id)),'工位来源无效。')
      const [config,sequence]=await Promise.all([read(s,'vsims/'+station.vsimId),read(s,'sequences/'+station.sequenceId)])
      return {config,sequence}
    }))
    ensure(current===s,'仿真启动已取消。',409)
    const root=resolve(buildRoot)
    const validateLine=validate??require(join(root,'dist-main','plant.cjs')).validateLine
    let selected
    try{selected=new Set(validateLine(plan,models,vars.variables))}catch(e){ensure(false,clean(e.message),409)}
    s.models=models
    s.vars=new Map(vars.variables.filter(v=>selected.has(v.id)).map(v=>[v.id,v]))
    s.feedback=new Set(plan.stations.flatMap(st=>st.signals.filter(s=>s.direction==='feedback').map(s=>s.id)))
    validateValues(s,b.values,true)
    const source=share.image(s.id)
    const initial={...b.values}
    if(source)for(const id of selected)if(source.values[id])initial[id]=source.values[id]
    const waves=[...s.vars.values()].filter(v=>v.source==='simulation'&&!s.feedback.has(v.id)&&
      (!source?.values[v.id]||source.waves.has(v.id))).map(({id,type,min,max,periodMs})=>({id,type,min,max,periodMs}))
    s.waveKeys=new Set(waves.map(v=>v.id))
    return {initial,plan,models,waves,buildRoot:root}
  }
  function release(s,reason){
    if(!s||s!==current)return
    current=undefined
    clearTimeout(s.expiry)
    s.abort.abort()
    for(const p of s.pending.values()){
      clearTimeout(p.timer)
      p.reject(Object.assign(Error(clean(reason)),{status:409}))
    }
    s.pending.clear()
    s.drain?.resolve()
    s.drain=null
    if(s.worker)void s.worker.terminate()
    if(s.ready) {
      share.mask(s.id,{})
      const values={}
      for(const id of new Set([...s.feedback,...Object.keys(s.forces)])) values[id]={q:'stale',value:null,timeMs:Date.now()}
      share.reflect(s.id,values,new Set([...s.feedback,...s.waveKeys]))
    }
  }
  function keep(s){
    clearTimeout(s.expiry)
    s.expiry=setTimeout(()=>release(s),leaseMs)
    s.expiry.unref()
  }
  function accept(s,changes,accepted,forces={}){
    const delta={}
    for(const [id,p] of Object.entries(changes)){
      if((s.input.get(id)||0)>accepted||Object.hasOwn(forces,id))continue
      delta[id]=p
      s.image[id]=p
    }
    if(Object.keys(delta).length)share.reflect(s.id,delta)
  }
  function launch(s,data) {
    s.image=data.initial
    const worker=s.worker=spawnWorker(data)
    worker.on('exit',()=>release(s))
    worker.on('error',()=>release(s))
    worker.on('message',msg=>{
      if(s!==current)return
      if(msg.error){release(s,msg.error);return}
      if(msg.accepted>s.processed){
        s.processed=msg.accepted
        if(s.drain&&s.processed>=s.drain.serial){
          s.drain.resolve()
          s.drain=null
        }
      }
      if(msg.changes){accept(s,msg.changes,msg.accepted,msg.forces);return}
      const p=s.pending.get(msg.id)
      if(!p)return
      clearTimeout(p.timer);s.pending.delete(msg.id)
      if(msg.refused){p.reject(Object.assign(Error(clean(msg.refused)),{status:409}));return}
      if(p.op==='start'){
        s.ready=true
        // Keep ownership of existing remote commands so disconnects still invalidate them.
        accept(s,Object.fromEntries(Object.entries(msg.live.values).filter(([id])=>s.feedback.has(id))),msg.accepted)
      }
      if(p.op==='control'||p.op==='stop'){
        s.forces=Object.fromEntries(Object.keys(msg.live.forces).map(id=>[id,msg.live.values[id]]))
        share.mask(s.id,s.forces)
      }
      p.resolve(msg.live)
    })
  }
  function invoke(s,op,extra={}){
    ensure(s===current&&s.worker,'该仿真已停止。',409)
    return new Promise((resolve,reject)=>{
      const id=++s.serial
      const timer=setTimeout(()=>release(s,'模型运行超时，已停止。'),10000)
      s.pending.set(id,{op,timer,resolve,reject})
      s.worker.postMessage({op,id,...extra})
    })
  }
  function update(s,changes,reply){
    const serial=++s.version
    for(const [id,value] of Object.entries(changes)){
      s.image[id]=value
      s.input.set(id,serial)
      s.waveKeys.delete(id)
    }
    if(reply)return invoke(s,'update',{changes,serial})
    s.worker.postMessage({op:'update',changes,serial})
    if(serial-s.processed>=maxAhead&&!s.drain){
      let resolve
      const ready=new Promise(done=>{resolve=done})
      s.drain={serial,resolve,ready}
    }
    return s.drain?.ready
  }
  function onWrites(wid,points){
    const s=current
    if(!s?.worker||s.id!==wid||s.ending)return
    const changes=Object.fromEntries(Object.entries(points).filter(([key])=>s.vars.has(key)))
    if(Object.keys(changes).length)return update(s,changes,false)
  }
  function onReady(wid){
    if(current?.ready&&current.id===wid){
      share.reflect(wid,current.image)
      share.mask(wid,current.forces)
    }
  }

  async function serve(op,wid,req,res,json){
    let s
    const abandon=()=>{if(op==='start'&&!res.writableEnded)release(s)}
    try{
      const b=await payload(req,op)
      ensure(!closed&&!res.destroyed,'工作台正在关闭。',409)
      if(op!=='stop'){
        try{license.assertFeature('plc')}catch{
          if(current?.id===wid)release(current)
          ensure(false,'需要 IO 点表授权。',403)
        }
      }
      if(op==='start'){
        ensure(!current&&canStart(wid),'仿真或配置保存正在进行，请稍后重试。',409)
        s=current={id:wid,handle:randomBytes(24).toString('hex'),serial:0,version:0,processed:0,abort:new AbortController(),
          pending:new Map(),input:new Map(),ready:false,forces:{}}
        res.once('close',abandon)
        const data=await load(s,b)
        ensure(s===current&&!res.destroyed,'仿真启动已取消。',409)
        launch(s,data)
      }else{
        s=current
        ensure(s?.id===wid&&s.handle===b.handle&&s.ready&&!s.ending,'项目运行会话已失效。',404)
      }
      keep(s)
      let live
      if(op==='write'){
        validateValues(s,b.values)
        live=await update(s,b.values,true)
      }else{
        if(op==='control')validateControl(s,b.control)
        if(op==='stop')s.ending=true
        live=await invoke(s,op,{control:b.control})
      }
      if(op==='stop')release(s)
      json(res,200,{workspaceId:wid,live,...(op==='start'?{handle:s.handle}:{})})
    }catch(e){
      if(op==='start'||(op==='stop'&&s?.ending))release(s)
      if(!res.destroyed&&!res.writableEnded)json(res,e.status||500,{detail:e.status?clean(e.message):'仿真启动或运行失败，请重新核对。'})
    }finally{res.off('close',abandon)}
  }
  return {serve,onWrites,onReady,locked:id=>current?.id===id,active:()=>!!current,close(){closed=true;release(current)}}
}
module.exports={createLineHost}
