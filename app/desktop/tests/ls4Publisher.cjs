'use strict'
// Offline harness. The coordinator supplies a random code via environment, never argv or stdout.
const {createVariablePublisher}=require('../variable-publisher.cjs')
const code=process.env.LS4_TEST_CODE
delete process.env.LS4_TEST_CODE
if(!/^LS4-[a-f0-9]{32}$/.test(code||'')) {
  console.error('Missing test code')
  process.exit(2)
}
const variables=[
  {id:'000000000001',name:'温度',type:'real',unit:'°C',source:'manual'},
  {id:'000000000002',name:'开关',type:'bool',unit:'',source:'manual'},
  {id:'000000000003',name:'计数',type:'int',unit:'',source:'manual'},
]
const project={id:'local',name:'HMI Studio 隔离测试'}
const values=[23.5,false,7].map(x=>['good',x,Date.now()])
const pub=createVariablePublisher({project,variables,values,code})
console.log('READY')
let last=''
const tracker=setInterval(()=>{
  const view=pub.snapshot()
  const signature=JSON.stringify([view.status,view.values])
  if(last!==signature){
    last=signature
    console.log(JSON.stringify({status:view.status,values:view.values}))
  }
},100)
const timer=setTimeout(stop,30*60*1000)
function stop(){clearInterval(tracker);clearTimeout(timer);pub.close()}
process.on('SIGINT',stop)
process.on('SIGTERM',stop)
