'use strict'
// Only for the two-station project made by the isolated desktop test in this directory.
const {open,wait}=require('./loopback.cjs')
const assert=require('node:assert/strict')
const {performance}=require('node:perf_hooks')
const expected=['FeedBox','Home','AtEnd','Seen','WeightKg','OffsetMM','光电定位工站 Home','AtMark','GapMM','TravelMM']
const addresses=['线圈 0','线圈 1','线圈 2','线圈 3','保持 0–1','保持 2–3','线圈 4','线圈 5','保持 4–5','保持 6–7']
async function run(){
  const gateway=JSON.parse(process.env.TABLE93||'null')
  assert(gateway?.ok&&gateway.listening&&gateway.connected&&gateway.bits===32&&gateway.unit===1&&gateway.slot==='T088'&&
    gateway.endpoint==='127.0.0.1:21588'&&gateway.project==='包装生产线')
  assert.deepEqual(gateway.rows.map(v=>v.name),expected)
  assert.deepEqual(gateway.rows.map(v=>v.address),addresses)
  const p=await open(),measurement=await open()
  const log=[],started=performance.now(),elapsed=()=>Math.round(performance.now()-started)
  try {
    const first=await p.bits(0,6)
    assert.deepEqual(first,[false,true,false,false,true,false])
    assert.equal(await measurement.number(6),0)
    for(let cycle=1;cycle<=3;cycle++){
      const item={cycle,start:elapsed()}
      log.push(item)
      await p.bit(0,true)
      while(elapsed()-item.start<9500){
        const [feed,home,end,seen,homeB,mark]=await p.bits(0,6)
        if(!item.seen&&seen)item.seen=elapsed()
        if(!item.end&&end&&seen){
          item.end=elapsed()
          item.kg=await measurement.number(0)
          item.offset=await measurement.number(2)
          assert.equal(item.kg,2.5);assert.equal(item.offset,0)
        }
        if(feed&&end&&mark&&!item.mark){
          item.mark=elapsed()
          item.travel=await measurement.number(6)
          item.gap=await measurement.number(4)
          assert(item.travel>0&&item.travel<=296&&item.gap>=125&&item.gap<421)
        }
        if(!item.off&&item.end&&item.mark&&end&&seen){
          item.off=elapsed()
          await p.bit(0,false)
        }
        if(item.off&&!feed&&home&&homeB&&!seen&&!end&&!mark){
          item.home=elapsed()
          assert.equal(await measurement.number(0),0)
          assert.equal(await measurement.number(6),0)
          assert.equal(await measurement.number(4),421)
          break
        }
        await wait(15)
      }
      assert(item.home&&item.home>item.off&&item.off>=item.mark&&item.mark>item.end&&item.end>item.seen,'missing transitions')
    }
    console.log(JSON.stringify({ok:true,elapsed:elapsed(),cycles:log}))
  }catch(e){
    console.log(JSON.stringify({ok:false,elapsed:elapsed(),cycles:log}))
    throw e
  }finally{
    try{await p.bit(0,false)}catch{}
    p.close();measurement.close()
  }
}
run().catch(e=>{console.error(e.message);process.exitCode=1})
