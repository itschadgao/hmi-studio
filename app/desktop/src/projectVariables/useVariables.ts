import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useWorkspaceId } from '../WorkbenchContext.tsx'
import type { VariableStore, View } from './store.ts'
import type { VariableLink } from './model.ts'
export type { VariableLink, Variable, Target } from './model.ts'

export const VariableContext=createContext<VariableStore|null>(null)
const noSubscription=()=>()=>{}
const empty=()=>null
const noLinks:VariableLink[]=[]
const noPublish=(_id:string,_values:Readonly<Record<string,number|boolean>>)=>{}

export function useVariables(workspaceId:string) {
  const owner=useContext(VariableContext)
  const store=owner && owner.workspaceId===workspaceId && workspaceId!=='unassigned'?owner:null
  const state=useSyncExternalStore<View|null>(store?.subscribe??noSubscription,store?.snapshot??empty)
  useEffect(()=>{store?.ensure()},[store])
  return {state,actions:store?.actions??null}
}

/** Hands the values of a station run to the project variables that read them. */
export function useStationValues(sequenceId:string,values:Readonly<Record<string,number|boolean>>|undefined,running:boolean) {
  const workspaceId=useWorkspaceId('unassigned')
  const owner=useContext(VariableContext)
  const store=owner && owner.workspaceId===workspaceId && workspaceId!=='unassigned'?owner:null
  useEffect(()=>{store?.ensure()},[store])
  useEffect(()=>{
    if(!store)return
    if(!values){store.actions.endStation();return}
    store.actions.publish(sequenceId,values,'station')
    if(!running)store.actions.endStation()
  },[store,sequenceId,values,running])
  useEffect(()=>()=>{store?.actions.endStation()},[store,sequenceId])
}

export function useVariableLinks() {
  const workspaceId=useWorkspaceId('unassigned')
  const owner=useContext(VariableContext)
  const store=owner && owner.workspaceId===workspaceId && workspaceId!=='unassigned'?owner:null
  // Unrelated samples must not redraw every workbench control.
  const read=useMemo(()=>{
    let prev:Pick<View,'ready'|'error'|'links'>|undefined
    return ()=>{
      if(!store)return null
      const {ready,error,links}=store.snapshot()
      if(!prev || ready!==prev.ready || error!==prev.error || links!==prev.links)prev={ready,error,links}
      return prev
    }
  },[store])
  const state=useSyncExternalStore(store?.subscribe??noSubscription,read)
  useEffect(()=>{store?.ensure()},[store])
  return {links:state?.links??noLinks,ready:state?.ready??true,error:state?.error??'',publish:store?.actions.publish??noPublish}
}
