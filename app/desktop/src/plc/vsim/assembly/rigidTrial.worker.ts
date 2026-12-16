import { loadPhysics } from '../kernel/physics.ts'
import { createTrial, type TrialData } from './rigidTrial.ts'

let trial:ReturnType<typeof createTrial>|undefined
let queue=Promise.resolve()
self.addEventListener('message',(event:MessageEvent<TrialData|number>)=>{
  queue=queue.then(async()=>{
    const data=event.data
    if(typeof data!=='number'){
      await loadPhysics()
      trial?.dispose()
      trial=createTrial(data)
    } else if(trial)self.postMessage({frame:data,poses:trial.seek(data)})
  }).catch(e=>self.postMessage({error:e instanceof Error?e.message:String(e)}))
})
