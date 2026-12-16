import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useState } from 'react'
import { useDataSource, type SourceState } from '../linkscope/source.ts'
import { useVariables } from './useVariables.ts'
import type { VariableStore, View } from './store.ts'
import styles from './SignalFeed.module.css'

type Raw=ReturnType<typeof useDataSource>
export function useSignalFeed(workspaceId:string) {
  const raw=useDataSource(workspaceId)
  const {state,actions}=useVariables(workspaceId)
  const [choice,setChoice]=useState<'project'|'raw'|null>(null)
  const both=!!state?.feed && !!raw.state.active && !state.clip
  const project=!!state?.feed && (!both || choice!=='raw')
  const picker=both ? <div className={styles.switcher} role="group" aria-label="信号来源">
    <button type="button" aria-pressed={project} onClick={()=>setChoice('project')}>项目变量</button>
    <button type="button" aria-pressed={!project} onClick={()=>setChoice('raw')}>LinkScope 原始点</button>
  </div> : null
  if(!project || !actions || !state?.feed) return {source:raw,picker,project:false,playback:null}
  const p=state.feed
  const replay=state.history?{...state.history,sourceId:p.info.sourceId,revision:p.info.revision,mode:p.info.mode}:null
  const feed:SourceState={
    ...raw.state,workspaceId,status:replay?'replay':state.online?'live':'offline',active:p,profile:p,replay,
    frames:state.frames,currentFrame:state.currentFrame,busy:state.busy,error:state.error,
  }
  if(!feed.error && !replay && Object.keys(state.issues).some(id=>state.variables.some(v=>v.id===id&&v.source==='linkscope'))){
    feed.error='部分项目变量的 LinkScope 来源不可用，请在变量中心核对。'
  }
  const source:Raw={state:feed,actions:{...raw.actions,saveBindings:actions.saveBindings,useReplayBindings:actions.useReplayBindings}}
  return {source,picker,project:true,playback:replay?{state,actions}:null}
}

export function Playback({state,actions}:{state:View;actions:VariableStore['actions']}) {
  const at=state.frames[state.cursor]
  const start=state.frames[0]
  if(!state.history || !at || !start)return null
  return <div className={styles.playback} aria-label="项目回放">
    <button type="button" aria-label="前一帧" disabled={state.cursor===0} onClick={()=>actions.seek(state.cursor-1)}>‹</button>
    <button type="button" disabled={state.frames.length<2} onClick={()=>state.playing?actions.pause():actions.play()}>
      {state.playing?'暂停':state.cursor===state.frames.length-1?'重播':'播放'}</button>
    <button type="button" aria-label="后一帧" disabled={state.cursor>=state.frames.length-1} onClick={()=>actions.seek(state.cursor+1)}>›</button>
    <input type="range" aria-label="项目回放位置" value={state.cursor} min={0} max={state.frames.length-1} onChange={e=>actions.seek(e.target.valueAsNumber)}/>
    <small>{((at.timeMs-start.timeMs)/1000).toFixed(2)} s · {state.cursor+1} / {state.frames.length} 帧</small>
    <NativeSelect aria-label="项目回放倍速" value={state.rate} onChange={e=>{actions.speed(Number(e.target.value))}}>
      {[.5,1,2].map(rate=><option key={rate} value={rate}>{rate} 倍</option>)}
    </NativeSelect>
  </div>
}
