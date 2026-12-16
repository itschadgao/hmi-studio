'use strict'
const { Worker } = require('node:worker_threads')
const { randomBytes } = require('node:crypto')
const { join, resolve } = require('node:path')
const { TextDecoder } = require('node:util')

function ensure(condition, message, status=422) {
  if(!condition)throw Object.assign(Error(message),{status})
}
const fields={
  publish:['revision','variablesRevision','faultId','code','name'],
  trial:['revision','variablesRevision','faultId'],
  status:['handle'], start:['handle'], read:['handle','after'], stop:['handle','after'],
}
async function payload(request,op) {
  ensure(Object.hasOwn(fields,op),'未知的仿真操作。',404)
  ensure(request.method==='POST','仿真操作仅接受 POST。',405)
  ensure(/^application\/json(?:\s*;|$)/i.test(request.headers['content-type']||''),'仿真操作需要 JSON。',415)
  let size=0
  const parts=[]
  for await(const part of request.iterator({destroyOnReturn:false})) {
    size+=part.length
    if(size>4096){request.resume();ensure(false,'仿真请求过大。',413)}
    parts.push(part)
  }
  let b
  try{b=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)))}catch{ensure(false,'无效的仿真请求。')}
  const keys=fields[op]
  ensure(b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).length===keys.length&&keys.every(k=>Object.hasOwn(b,k)),'仿真请求字段不符。')
  for(const k of keys)ensure(k==='after'?Number.isSafeInteger(b[k])&&b[k]>=0:typeof b[k]==='string','仿真请求中的值不合法。')
  if(keys.includes('handle'))ensure(/^[a-f0-9]{48}$/.test(b.handle),'仿真会话无效。')
  if(keys.includes('revision'))ensure(/^[a-f0-9]{24}$/.test(b.revision)&&/^[a-f0-9]{24}$/.test(b.variablesRevision)&&b.faultId.length<=96,'工程版本或故障标识无效。')
  if(op==='publish'){
    ensure(/^LS3-[a-f0-9]{32}$/.test(b.code),'请输入本机 LS3 仿真配对码。')
    ensure(b.name.trim()&&b.name.length<=120&&!/[\x00-\x1f\\/:]/.test(b.name)&&!/LS[23]-[0-9a-f]{32}/i.test(b.name),'共享名称不可包含路径或连接码。')
  }
  return b
}
function createLoopHost({port,proxyToken,license,canStart=()=>true,buildRoot=process.env.HMI_STUDIO_BUILD_ROOT||__dirname}) {
  let current,closed=false
  async function read(wid,path,signal) {
    let result
    try {
      const server=port()
      ensure(server,'内核尚未就绪。')
      const r=await fetch('http://127.0.0.1:'+server+'/api/plc/'+path+'?workspaceId='+wid,{
        method:'GET',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),headers:{'x-hmistudio-proxy':proxyToken,'x-hmistudio-window':'1'},
      })
      if(!r.ok)throw Error()
      result=await r.json()
    }catch{ensure(false,'无法读取本项目的仿真、变量或闭环配置，请刷新。',409)}
    return result
  }
  async function plan(wid,b,signal) {
    const [doc,vars]=await Promise.all([read(wid,'closed-loop',signal),read(wid,'project-variables',signal)])
    ensure(doc.workspaceId===wid&&vars.workspaceId===wid&&doc.setup&&doc.revision===b.revision&&vars.revision===b.variablesRevision,
      '项目或共享配置已修改，请刷新后重新核对。',409)
    const setup=doc.setup
    let config=null,sequence=null
    if(setup.vsimId){
      ensure([setup.vsimId,setup.sequenceId].every(id=>/^[a-f0-9]{12}$/.test(id)),'仿真来源无效。')
      ;[config,sequence]=await Promise.all([read(wid,'vsims/'+setup.vsimId,signal),read(wid,'sequences/'+setup.sequenceId,signal)])
      ensure(config.id===setup.vsimId&&config.sequenceId===setup.sequenceId&&config.updatedAt===setup.configUpdatedAt
        &&(config.sceneInfo?.revision??'')===setup.sceneRevision&&sequence.id===setup.sequenceId&&sequence.updated_at===setup.sequenceUpdatedAt,
        '仿真来源已改变，请重新核对设备端口。',409)
    }
    // Only explicitly selected, non-secret definitions enter the worker.
    const ids=new Set(setup.signals.map(s=>s.id))
    const variables=vars.variables.filter(v=>ids.has(v.id)).map(({id,name,type,unit,source,min,max,periodMs,manual})=>
      ({id,name,type,unit,source,min,max,periodMs,manual}))
    return {setup,variables,config,sequence,project:{id:wid,name:b.name||'本地试验'},faultId:b.faultId,buildRoot:resolve(buildRoot)}
  }
  function release(s) {
    if(!s||s!==current)return
    current=null
    s.cancel.abort()
    clearTimeout(s.expiry)
    for(const p of s.pending.values()){clearTimeout(p.timer);p.reject(Error('联调会话已结束。'))}
    s.pending.clear()
    if(s.worker)void s.worker.terminate()
  }
  function renew(s){
    clearTimeout(s.expiry)
    // The scheduler is independent of the view. Reap abandoned windows after a bounded lease.
    s.expiry=setTimeout(()=>release(s),s.running?180000:300000)
    s.expiry.unref()
  }
  function launch(s,data) {
    const worker=s.worker=new Worker(join(__dirname,'closed-loop-worker.cjs'),{workerData:data})
    worker.on('error',()=>release(s))
    worker.on('exit',()=>release(s))
    worker.on('message',({id,error,value})=>{
      const p=s.pending.get(id)
      if(!p)return
      clearTimeout(p.timer);s.pending.delete(id)
      if(error)p.reject(Object.assign(Error(error),{status:409}))
      else p.resolve(value)
    })
  }
  function invoke(s,op,data) {
    ensure(current===s&&s.worker,'仿真会话已失效，请重新配对。',409)
    return new Promise((resolve,reject)=>{
      const id=++s.id
      const timer=setTimeout(()=>{s.pending.delete(id);reject(Object.assign(Error('仿真工作线程超时。'),{status:504}));release(s)},op==='trial'?25000:12000)
      s.pending.set(id,{resolve,reject,timer})
      s.worker.postMessage({op,data,id})
    })
  }
  async function serve(op,wid,req,res,json){
    let s, owns=false
    const abandon=()=>{if(owns && !res.writableEnded)release(s)}
    try {
      const b=await payload(req,op)
      ensure(!closed,'联调服务正在关闭。',409)
      if(op!=='stop') {
        try{license.assertFeature('plc')}catch{if(current?.wid===wid)release(current);ensure(false,'需要 IO 点表授权。',403)}
      }
      ensure(!res.destroyed,'窗口已关闭。',409)
      if(op==='publish'||op==='trial'){
        ensure(!current,'已有联调或测试在运行，请先停止。',409)
        ensure(canStart(),'请先停止 LinkScope 变量共享。',409)
        s=current={wid,id:0,cancel:new AbortController(),handle:randomBytes(24).toString('hex'),pending:new Map(),running:false,busy:false,
          meta:{revision:b.revision,variablesRevision:b.variablesRevision,faultId:b.faultId}}
      }else{
        s=current
        ensure(s&&s.wid===wid&&s.handle===b.handle,'本项目没有这个仿真会话。',404)
        if(s.busy && op==='stop'){
          release(s)
          return json(res,200,{workspaceId:wid,rows:[],meter:null,lost:false,fault:'已强制结束在途请求。'})
        }
        ensure(!s.busy,'请等待上次操作完成。',409)
        ensure(op==='stop'||(s.running?op==='read':op==='status'||op==='start'),'当前联调阶段不允许此操作。',409)
      }
      s.busy=true;owns=true;renew(s);res.once('close',abandon)
      if(op==='publish'||op==='trial'){
        const data=await plan(wid,b,s.cancel.signal)
        ensure(s===current,'仿真会话已取消。',409)
        launch(s,data)
      }
      if(op==='start')await plan(wid,s.meta,s.cancel.signal)
      const reply=await invoke(s,op,op==='publish'?{code:b.code}:{after:b.after??0})
      if(op==='start')s.running=true
      if(op==='stop'||op==='trial'||reply.fault)release(s)
      else renew(s)
      json(res,200,{...reply,workspaceId:wid,...(op==='publish'?{handle:s.handle}:{})})
    }catch(e){
      if(owns)release(s)
      if(!res.destroyed&&!res.writableEnded)json(res,e.status||500,{detail:e.status?e.message:'联调工作线程已停止，请重新配对。'})
    }finally{res.off('close',abandon);if(owns)s.busy=false}
  }
  return {serve,close(){closed=true;release(current)},active:()=>!!current,locked:wid=>current?.wid===wid}
}
module.exports={createLoopHost}
