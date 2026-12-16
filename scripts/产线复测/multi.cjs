'use strict'
const assert=require('node:assert/strict')
const {createPlant,plantPorts}=require('../../app/desktop/dist-main/plant.cjs')
const groups=44, n=128, steps=2500
const cmd=i=>'Valve'+i
const variable=(name,dir)=>({name,type:'Bool',dir,comment:'',address:'',initial:''})
const variables=Array.from({length:groups},(_,i)=>variable(cmd(i),'output'))
const devices=Array.from({length:n},(_,i)=>{
 const extended='Limit'+i,retracted='Zero'+i
 variables.push(variable(extended,'input'),variable(retracted,'input'))
 return {kind:'cylinder',id:'Cell'+i,name:'Cell'+i,extend:cmd(i%groups),extended,retracted,
    params:{solenoid:'single',stroke:100,tExtend:120+(i%groups%4)*20,tRetract:100+(i%groups%4)*20,sensorBand:0}}
})
const model={name:'Group',description:'',sequenceId:'123456789abc',scanMs:10,seed:1,devices,interlocks:[],faults:[],scene:{file:null,bindings:[]}}
const sequence={name:'Group',description:'',blockName:'FB_Group',initial:'idle',steps:[{id:'idle',no:10,name:'idle',actions:[],timeout:1,comment:''}],transitions:[],variables}
assert.equal(plantPorts(model,sequence).length,300)
const plant=createPlant(model,sequence,20)
let {feedback}=plant.snapshot()
const inputs={},times=[],totals=new Array(n).fill(0),reached=new Array(n).fill(false)
for(let i=0;i<n;i++)assert.equal(feedback['Zero'+i],true)
for(let k=0;k<steps;k++){
 for(let g=0;g<groups;g++){
  if(feedback['Zero'+g])inputs[cmd(g)]=true
  if(feedback['Limit'+g])inputs[cmd(g)]=false
 }
 const start=performance.now()
 const result=plant.step(inputs)
 times.push(performance.now()-start)
 assert.equal(result.frame.t,(k+1)*20);assert.equal(result.issues.length,0)
 feedback=result.feedback
 for(let i=0;i<n;i++){
   const end=feedback['Limit'+i],home=feedback['Zero'+i],g=i%groups
   assert(!(end&&home))
   assert.equal(feedback['Limit'+g],end);assert.equal(feedback['Zero'+g],home)
   if(end)reached[i]=true
   if(home&&reached[i]){totals[i]++;reached[i]=false}
 }
}
assert(Math.min(...totals)>=120)
times.sort((a,b)=>a-b)
const ms=p=>+times[Math.ceil(p*steps)-1].toFixed(3)
console.log(JSON.stringify({devices:n,commands:groups,feedbacks:n*2,steps,periodMs:20,scanMs:10,rendered:false,ipc:false,
  completeReturns:totals.reduce((a,b)=>a+b,0),minReturns:Math.min(...totals),maxReturns:Math.max(...totals),
  stepMs:{p50:ms(.5),p95:ms(.95),p99:ms(.99),max:ms(1)},above20:times.filter(t=>t>20).length}))
