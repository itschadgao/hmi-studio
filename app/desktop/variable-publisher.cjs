'use strict'
const {createHash,createHmac,randomBytes,timingSafeEqual}=require('node:crypto')
const {createConnection}=require('node:net')
const {performance}=require('node:perf_hooks')
const {TextDecoder}=require('node:util')

const LIMIT=2*1024*1024
const utf8=new TextDecoder('utf-8',{fatal:true})
const hex=(n=16)=>randomBytes(n).toString('hex')
const natural=x=>Number.isSafeInteger(x)&&x>0
const string=(x,min,max)=>typeof x==='string'&&x.length>=min&&x.length<=max&&!/[\x00-\x1f\x7f]|LS[234]-[a-f0-9]{32}/iu.test(x)
const fields=(obj,names)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===names.length&&names.every(k=>Object.hasOwn(obj,k))
const good=(type,x)=>type==='bool'?typeof x==='boolean':type==='int'?Number.isSafeInteger(x):Number.isFinite(x)
function ensure(ok){if(!ok)throw Error('变量交换数据无效。')}
function reading(type,q,value,time){
  ensure(natural(time)&&(q==='good'?good(type,value):(q==='bad'||q==='stale')&&value===null))
  return [q,value,time]
}

// Only the isolated no-UI harness supplies its own ephemeral code. The desktop always generates one.
function createVariablePublisher({project,variables,values,simulate,code='LS4-'+hex(),dial=createConnection,onWrites}) {
  ensure(/^LS4-[a-f0-9]{32}$/.test(code)&&/^(local|[a-f0-9]{32})$/.test(project.id)&&string(project.name,1,120))
  ensure(Array.isArray(variables)&&variables.length&&variables.length<=2000&&Array.isArray(values)&&variables.length===values.length)
  const ids=new Set()
  const signals=variables.map(({id,name,type,unit})=>{
    ensure(/^[0-9a-f]{12}$/.test(id)&&!ids.has(id)&&string(name,1,64)&&string(unit,0,64)&&['bool','int','real'].includes(type))
    ids.add(id)
    return {id,name,type,unit}
  })
  const bank=values.map((v,i)=>{
    ensure(Array.isArray(v)&&v.length===3)
    return reading(signals[i].type,...v)
  })
  const waves=new Set(variables.flatMap((v,i)=>v.source==='simulation'?[i]:[]))
  ensure(!waves.size||typeof simulate==='function')
  const born=performance.now(),remote=new Set()
  let forced=new Map()
  const effective=()=>!forced.size?bank:bank.map((p,i)=>forced.get(i)??p)
  function setForces(rows){
    const mask=new Map()
    for(const [i,p] of rows){
      ensure(Number.isInteger(i)&&i>=0&&i<signals.length&&!mask.has(i)&&p.q==='good')
      mask.set(i,reading(signals[i].type,p.q,p.value,p.timeMs))
    }
    forced=mask
    version++
  }
  let closed=false,status='waiting',syncs=0,version=0,socket,retry
  function notify(indexes){
    if(!onWrites)return
    const changed={}
    for(const i of indexes){
      const [q,value,timeMs]=bank[i]
      changed[signals[i].id]={q,value,timeMs}
    }
    return onWrites(changed)
  }
  function apply(writes,external,model=false){
    ensure(!closed&&Array.isArray(writes)&&writes.length<=signals.length)
    if(!writes.length)return
    const changes=new Map()
    for(const row of writes){
      ensure(Array.isArray(row)&&row.length===4)
      const [index,q,value,time]=row
      ensure(Number.isInteger(index)&&index>=0&&index<signals.length&&!changes.has(index))
      changes.set(index,reading(signals[index].type,q,value,time))
    }
    // Validate the entire batch before touching the shared memory image.
    let applied=false
    for(const [i,value] of changes){
      if(model && bank[i].every((x,k)=>x===value[k]))continue
      applied=true
      bank[i]=value
      waves.delete(i)
      if(external)remote.add(i)
      else remote.delete(i)
    }
    // Even a repeated explicit write transfers ownership. Polls and identical model echoes do not.
    if(applied)version++
    if(!model)return notify(changes.keys())
  }
  function refresh(){
    if(!waves.size)return
    const now=Date.now(),elapsed=performance.now()-born
    for(const i of waves)bank[i]=reading(signals[i].type,'good',simulate(variables[i],elapsed),now)
    version++
  }
  function snapshot(){
    ensure(!closed)
    refresh()
    return {status,syncs,version,values:effective().map(v=>v.slice())}
  }
  const path='\\\\.\\pipe\\LinkScope.HMI.Vars.'+createHash('sha256').update(code,'ascii').digest('hex')
  const proof=(role,nonce,session)=>createHmac('sha256',code).update(role+':'+nonce+':'+session,'ascii').digest()
  function schedule(){
    if(!closed)retry=setTimeout(connect,300)
  }
  function connect(){
    if(closed)return
    let peer
    try{peer=dial({path})}catch{schedule();return}
    socket=peer
    let nonce,session,serial=1,authenticated=false,ending=false,workerDrain
    function reply(msg){
      ensure(msg?.v===4&&natural(msg.id)&&msg.id===serial)
      const base={v:4,id:serial,ok:true}
      if(serial===1){
        ensure(fields(msg,['v','id','op','nonce'])&&msg.op==='hello'&&typeof msg.nonce==='string'&&/^[0-9a-f]{32}$/.test(msg.nonce))
        nonce=msg.nonce;session=hex()
        return {...base,session,proof:proof('HMI',nonce,session).toString('hex')}
      }
      ensure(msg.session===session)
      if(serial===2){
        ensure(fields(msg,['v','id','op','session','proof'])&&msg.op==='catalog'&&typeof msg.proof==='string'&&
          /^[a-f0-9]{64}$/.test(msg.proof)&&timingSafeEqual(proof('LS',nonce,session),Buffer.from(msg.proof,'hex')))
        authenticated=true;status='connected';version++
        return {...base,session,project:{id:project.id,name:project.name},signals}
      }
      ensure(authenticated&&fields(msg,['v','id','op','session','writes'])&&msg.op==='sync')
      workerDrain=apply(msg.writes,true)
      refresh()
      // Traffic counts are independent of the revision of the sample bank.
      syncs++
      if(!forced.size)return {...base,session,values:bank}
      // A writer needs an exact receipt for its input, even when the model masks the point.
      // Clients overlay the effective forced readings after verifying that receipt.
      const values=effective()
      for(const [i] of msg.writes)values[i]=bank[i]
      return {...base,session,values,forced:Array.from(forced,([i,p])=>[i,...p])}
    }
    const pack=body=>{
      const bytes=Buffer.from(JSON.stringify(body))
      ensure(bytes.length>0&&bytes.length<=LIMIT)
      const size=Buffer.alloc(4)
      size.writeUInt32LE(bytes.length)
      return Buffer.concat([size,bytes])
    }
    const header=Buffer.alloc(4)
    let used=0,body=null
    function deadline(){peer.destroy()}
    let timeout=setTimeout(deadline,3000)
    peer.on('error',()=>peer.destroy())
    peer.once('close',()=>{
      clearTimeout(timeout)
      if(socket!==peer||closed)return
      socket=undefined
      if(authenticated){
        status='disconnected'
        // Never advertise a previous peer's values as fresh on automatic reconnect.
        for(const i of remote)bank[i]=['stale',null,bank[i][2]]
        if(remote.size)notify(remote)
        version++
      }
      schedule()
    })
    peer.on('data',chunk=>{
      if(closed||ending||socket!==peer)return
      let errorId=serial
      try{
        let offset=0
        if(!body){
          offset=chunk.copy(header,used)
          used+=offset
          if(used<4)return
          const n=header.readUInt32LE()
          ensure(n>0&&n<=LIMIT)
          body=Buffer.allocUnsafe(n);used=0
        }
        ensure(chunk.length-offset<=body.length-used)
        used+=chunk.copy(body,used,offset)
        if(used!==body.length)return
        const request=JSON.parse(utf8.decode(body))
        if(natural(request?.id))errorId=request.id
        const packet=pack(reply(request))
        body=null;used=0;serial++
        const flushed=peer.write(packet)
        // Always send this receipt first. Backpressure only the next request, never drop a write.
        if(!flushed||typeof workerDrain?.then==='function'){
          peer.pause()
          const drain=flushed?undefined:new Promise(resolve=>peer.once('drain',resolve))
          Promise.all([drain,workerDrain]).then(()=>{
            if(!closed&&!ending&&socket===peer&&!peer.destroyed)peer.resume()
          },deadline)
          workerDrain=undefined
        }
        timeout.refresh()
      }catch{
        ending=true
        peer.end(pack({v:4,id:errorId,ok:false,code:'invalid_request',message:'变量交换请求无效。'}),()=>peer.destroy())
      }
    })
  }
  connect()
  return {code,snapshot,write(writes){apply(writes,false);return snapshot()},
    reflect(writes){apply(writes,false,true)},setForces,
    activeWaves(){return new Set([...waves].map(i=>signals[i].id))},
    releaseModel(keys){
      variables.forEach((v,i)=>{if(keys.has(v.id)&&v.source==='simulation'&&!remote.has(i))waves.add(i)})
    },
    close(){
    if(!closed&&remote.size){
      for(const i of remote)bank[i]=['stale',null,bank[i][2]]
      notify(remote)
    }
    closed=true;clearTimeout(retry);socket?.destroy();socket=undefined
  }}
}
function validateSample(type,sample){
  if(!Array.isArray(sample)||sample.length!==3)return false
  try{reading(type,...sample);return true}catch{return false}
}
module.exports={createVariablePublisher,validateSample}
