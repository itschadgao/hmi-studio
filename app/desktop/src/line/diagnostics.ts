import {formatValue,qualityNames} from '../projectVariables/model.ts'
import type {LiveView,Model,Plan} from './types.ts'

export function lineReport(live:LiveView,models:Model[],plan:Plan,error:string){
  const {meter,line,history,values}=live
  const slots=new Map(plan.stations.flatMap(s=>s.signals.map(p=>[p.id,p] as const)))
  const names=new Map(models.map(m=>[m.config.id,m.config.name]))
  const unstable=Object.values(values).some(p=>p.q!=='good')
  const warnings=Array.from(new Set([...(history?.alarms??[]),...live.issues]))
  const hasIntervention=!!history?.interventions||!!Object.keys(live.faults).length||!!Object.keys(live.forces).length
  const cycles=line?.cycles??0
  const tests={rise:'上升沿',fall:'下降沿',change:'值变化',gte:'大于或等于',lte:'小于或等于'}
  const incomplete=live.stations.some(s=>s.countable)&&!cycles
  const passed=!!live.ticks&&!error&&!warnings.length&&!unstable&&!hasIntervention&&!incomplete&&!meter.overruns&&!meter.skipped
  const summary=[
    '仿真记录 · '+models.length+' 个工站 · 周期 '+plan.periodMs+' ms',
    '模型时间 '+live.timeMs+' ms · 扫描 '+live.ticks+' 拍 · 联合运行完成 '+cycles+' 次',
    '最近节拍 '+(line?.lastCycleMs||'—')+' ms · 平均节拍 '+(line?.avgCycleMs?.toFixed(1)||'—')+' ms',
    '计算耗时 P95 '+meter.p95.toFixed(3)+' ms · 峰值 '+meter.maxMs.toFixed(3)+' ms · 最大抖动 '+meter.jitter.toFixed(3)+' ms',
    '超周期 '+meter.overruns+' 拍 · 跳拍 '+meter.skipped+' · 暂停 '+(history?.stops??0)+' 次 · 故障及强制操作 '+(history?.interventions??0)+' 次',
    error||live.reason||'已记录当前状态。',
    ...(unstable?['存在失效值。']:[]),...(incomplete?['尚未完成联合运行循环。']:[]),
    '本记录只反映仿真状态，不能代替设备验收。','',
    '工站与节拍',...live.stations.map(s=>(names.get(s.id)??s.id)+' · '+(s.countable?s.cycles+' 次，最近 '+(s.lastCycleMs||'—')+' ms':'未配置可识别的往返条件')),
    ...((line?.links??[]).map(x=>(names.get(x.from)??x.from)+' → '+(names.get(x.to)??x.to)+' · '+slots.get(x.id)?.name+' · 变化 '+x.changes+' 次，最近 '+x.at+' ms')),
    '','运行诊断',...(warnings.length?warnings:['未记录模型报警']),
    ...Object.entries(live.forces).map(([id,x])=>'强制 · '+slots.get(id)?.name+' '+formatValue(x)),
    ...Object.entries(live.faults).map(([id,x])=>'故障 · '+names.get(id)+' · '+(models.find(m=>m.config.id===id)?.config.faults.find(f=>f.id===x)?.name??x)),
    ...(live.breakpoint?['断点 · '+slots.get(live.breakpoint.id)?.name+' · '+tests[live.breakpoint.test]+' '+(live.breakpoint.value??'')]:[]),
    '','近期事件',...live.events.map(e=>e.at+' ms · '+e.text),
    '','项目变量',...Array.from(slots,([id,s])=>{
      const p=values[id]
      return s.name+' · '+(p?.q==='good'?formatValue(p.value)+' '+s.unit:qualityNames[p?.q??'missing'])
    }),
  ].join('\n')
  const detail=summary.length<=32000?summary:summary.slice(0,31928).replace(/[\uD800-\uDBFF]$/,'')+'\n记录过长，已截取前段。'
  const name='仿真 · '+models.map(m=>m.config.name).join(' / ').slice(0,92).replace(/[\uD800-\uDBFF]$/,'')
  return {name,cycles,elapsedMs:live.timeMs,passed,detail}
}
