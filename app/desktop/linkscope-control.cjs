'use strict'
// Hands the connection code of a running share to LinkScope over its own per-user automation pipe,
// so the code never passes through an agent, a log or the clipboard. LinkScope applies its own access switch.
const {execFile}=require('node:child_process')
const {createHash}=require('node:crypto')
const {createConnection}=require('node:net')
const {userInfo}=require('node:os')
const {join,isAbsolute,resolve}=require('node:path')
const {TextDecoder}=require('node:util')

const LIMIT=1024*1024
const clean=text=>String(text??'').replace(/LS[234]-[a-f0-9]{32}/ig,'[已隐藏]').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,400)
const failure=message=>Object.assign(Error(clean(message)),{linkScope:true})

let sidPromise
function userSid(){
  sidPromise??=new Promise((done,reject)=>{
    const tool=join(process.env.SystemRoot||'C:\\Windows','System32','whoami.exe')
    execFile(tool,['/user','/fo','csv','/nh'],{windowsHide:true,timeout:5000},(error,out)=>{
      const sid=/S-1-[0-9-]+/.exec(String(out))?.[0]
      if(error||!sid){sidPromise=undefined;reject(failure('无法识别当前 Windows 用户，请手动粘贴连接码。'))}
      else done(sid)
    })
  })
  return sidPromise
}
// Same derivation as McpWindowsPipe.Resolve in LinkScope 3.0.4.
function pipeNames(sid,env=process.env,home=userInfo().homedir){
  // LinkScope asks Windows for the folder, so the account's own profile comes before a redirected LOCALAPPDATA.
  const roots=env.CDT_DATA_DIR?[env.CDT_DATA_DIR]
    :[home&&join(home,'AppData','Local'),env.LOCALAPPDATA].filter(Boolean).map(folder=>join(folder,'CommunicationDebugTool'))
  const names=roots.filter(isAbsolute).map(root=>{
    const key=resolve(root).replace(/(?<!:)\\+$/,'').toUpperCase()
    return '\\\\.\\pipe\\cdt-mcp-v1-'+createHash('sha256').update(sid+'\n'+key,'utf8').digest('hex').toUpperCase()
  })
  if(!names.length)throw failure('找不到 LinkScope 的数据目录，请手动粘贴连接码。')
  return [...new Set(names)]
}
function exchange(path,body,{dial=createConnection,timeoutMs=25000}={}){
  return new Promise((done,reject)=>{
    const chunks=[]
    let size=0,socket
    const finish=(error,value)=>{
      clearTimeout(timer)
      socket?.destroy()
      if(error)reject(error)
      else done(value)
    }
    const timer=setTimeout(()=>finish(failure('LinkScope 没有在限定时间内回应。')),timeoutMs)
    try{socket=dial({path})}catch{finish(failure('无法连接 LinkScope。'));return}
    socket.once('connect',()=>{
      const bytes=Buffer.from(JSON.stringify(body)),head=Buffer.alloc(4)
      head.writeUInt32LE(bytes.length)
      socket.write(Buffer.concat([head,bytes]))
    })
    socket.on('error',error=>finish(error?.code==='ENOENT'
      ?Object.assign(failure('未找到 LinkScope。请打开 3.0.4 或更新版本，并确认「设置 → MCP 接入」已启用。'),{absent:true})
      :failure(error?.code==='EBUSY'?'LinkScope 正在处理其他请求，请稍后重试。':'与 LinkScope 的本机连接已中断。')))
    socket.on('close',()=>finish(failure('LinkScope 提前结束了连接。')))
    socket.on('data',chunk=>{
      chunks.push(chunk);size+=chunk.length
      if(size<4)return
      const all=Buffer.concat(chunks),length=all.readUInt32LE()
      if(!length||length>LIMIT||size>length+4){finish(failure('LinkScope 返回了无效的数据。'));return}
      if(size<length+4)return
      try{finish(null,JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(all.subarray(4))))}
      catch{finish(failure('LinkScope 返回了无效的数据。'))}
    })
  })
}
async function pairLinkScope(code,options={}){
  const paths=options.paths??pipeNames(await userSid())
  let reply
  for(const [i,path] of paths.entries()){
    try{reply=await exchange(path,{operation:'desktop_action',arguments:{action:'hmiPair',secret:code}},options);break}
    catch(error){if(!error.absent||i===paths.length-1)throw error}
  }
  if(reply?.error){
    const steps=Array.isArray(reply.error.steps)?reply.error.steps.filter(s=>typeof s==='string').slice(0,4):[]
    throw failure('LinkScope 未接受连接：'+[reply.error.message,...steps].filter(Boolean).join(' '))
  }
  if(!reply||!Object.hasOwn(reply,'result'))throw failure('LinkScope 返回了无效的数据。')
}
module.exports={pairLinkScope,pipeNames}
