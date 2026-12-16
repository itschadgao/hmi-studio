/** Machine timing charts: mechanisms with actions linked by start conditions.
 *  Scheduling (forward / backward pass), conflict diagnosis and step-sequence code generation.
 *  hmi/backend/timing_engine.py keeps the same analysis for agents; keep both in step. */

export type MechKind = 'cylinder' | 'axis' | 'gripper' | 'vacuum' | 'conveyor' | 'signal' | 'other'
export const mechKinds: { key: MechKind; label: string }[] = [
  { key: 'cylinder', label: '气缸' }, { key: 'axis', label: '轴' }, { key: 'gripper', label: '夹爪' }, { key: 'vacuum', label: '真空' },
  { key: 'conveyor', label: '输送' }, { key: 'signal', label: '信号' }, { key: 'other', label: '其他' },
]
export interface Mechanism { id: string; name: string; kind: MechKind }
export interface Dep { action: string; edge: 'end' | 'start' }
export interface Action {
  id: string; mechanism: string; label: string
  /** Planned duration, ms. */
  duration: number
  /** Wait after every start condition holds (or after cycle start when there is none), ms. */
  delay: number
  deps: Dep[]
  /** Actions of different mechanisms in the same zone must not overlap. */
  zone: string
  /** Identifier in generated code; empty means A01, A02… */
  code: string
}
export interface TimingChart {
  name: string; description: string
  /** Target cycle time, ms; 0 = none. */
  targetCycle: number
  blockName: string
  mechanisms: Mechanism[]
  actions: Action[]
}

export const MAX_ACTIONS = 200
export const MAX_MECHANISMS = 40
const EPS = 0.5

export type Issue = { level: 'error' | 'warn'; kind: 'loop' | 'missing' | 'zone' | 'overlap' | 'target'; text: string; actions: string[] }
export type Timing = { start: number; end: number; latest: number; slack: number; critical: boolean }
export type Analysis = { times: Record<string, Timing>; cycle: number; order: string[]; issues: Issue[]; criticalCount: number }

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
const pad = (n: number) => String(n).padStart(2, '0')

export function nextId(prefix: 'm' | 'a', used: { id: string }[]) {
  let n = used.length + 1
  const ids = new Set(used.map(u => u.id))
  while (ids.has(prefix + n)) n++
  return prefix + n
}

/** Fill defaults and drop malformed parts of a stored or imported chart. */
export function normalize(raw: any): TimingChart {
  const mechanisms: Mechanism[] = Array.isArray(raw?.mechanisms) ? raw.mechanisms.filter((m: any) => m && typeof m.id === 'string')
    .map((m: any) => ({ id: m.id, name: String(m.name ?? m.id), kind: mechKinds.some(k => k.key === m.kind) ? m.kind : 'other' })) : []
  const actions: Action[] = Array.isArray(raw?.actions) ? raw.actions.filter((a: any) => a && typeof a.id === 'string').map((a: any) => ({
    id: a.id, mechanism: String(a.mechanism ?? ''), label: String(a.label ?? ''),
    duration: Math.max(0, Number(a.duration) || 0), delay: Math.max(0, Number(a.delay) || 0),
    deps: Array.isArray(a.deps) ? a.deps.filter((d: any) => d && typeof d.action === 'string').map((d: any) => ({ action: d.action, edge: d.edge === 'start' ? 'start' : 'end' })) : [],
    zone: String(a.zone ?? ''), code: String(a.code ?? ''),
  })) : []
  return {
    name: String(raw?.name ?? '新时序图'), description: String(raw?.description ?? ''),
    targetCycle: Math.max(0, Number(raw?.targetCycle) || 0), blockName: String(raw?.blockName || 'FB_Sequence'),
    mechanisms, actions,
  }
}

/** Find one dependency loop, as action ids, or null. */
function findLoop(actions: Action[]) {
  const byId = new Map(actions.map(a => [a.id, a]))
  const state = new Map<string, 1 | 2>()
  const stack: string[] = []
  const visit = (id: string): string[] | null => {
    state.set(id, 1); stack.push(id)
    for (const dep of byId.get(id)?.deps ?? []) {
      if (!byId.has(dep.action)) continue
      if (state.get(dep.action) === 1) return stack.slice(stack.indexOf(dep.action))
      if (!state.has(dep.action)) { const loop = visit(dep.action); if (loop) return loop }
    }
    stack.pop(); state.set(id, 2)
    return null
  }
  for (const a of actions) if (!state.has(a.id)) { const loop = visit(a.id); if (loop) return loop }
  return null
}

export function analyze(chart: TimingChart): Analysis {
  const issues: Issue[] = []
  const byId = new Map(chart.actions.map(a => [a.id, a]))
  const mechIds = new Set(chart.mechanisms.map(m => m.id))
  const name = (id: string) => actionName(chart, id)
  for (const a of chart.actions) {
    if (!mechIds.has(a.mechanism)) issues.push({ level: 'error', kind: 'missing', text: `“${name(a.id)}”所属的机构不存在`, actions: [a.id] })
    for (const d of a.deps) {
      if (d.action === a.id) issues.push({ level: 'error', kind: 'loop', text: `“${name(a.id)}”把自己作为前置条件`, actions: [a.id] })
      else if (!byId.has(d.action)) issues.push({ level: 'error', kind: 'missing', text: `“${name(a.id)}”的前置动作不存在`, actions: [a.id] })
    }
  }
  const deps = (a: Action) => a.deps.filter(d => d.action !== a.id && byId.has(d.action))
  // Kahn's order over valid dependencies.
  const indegree = new Map(chart.actions.map(a => [a.id, deps(a).length]))
  const successors = new Map<string, Action[]>(chart.actions.map(a => [a.id, []]))
  for (const a of chart.actions) for (const d of deps(a)) successors.get(d.action)!.push(a)
  const queue = chart.actions.filter(a => indegree.get(a.id) === 0).map(a => a.id)
  const order: string[] = []
  while (queue.length) {
    const id = queue.shift()!
    order.push(id)
    for (const s of successors.get(id)!) {
      indegree.set(s.id, indegree.get(s.id)! - 1)
      if (indegree.get(s.id) === 0) queue.push(s.id)
    }
  }
  if (order.length < chart.actions.length) {
    const loop = findLoop(chart.actions.map(a => ({ ...a, deps: deps(a) }))) ?? chart.actions.filter(a => !order.includes(a.id)).map(a => a.id)
    issues.push({ level: 'error', kind: 'loop', text: `前置条件形成循环等待（死锁）：${loop.map(name).join(' → ')} → ${name(loop[0]!)}`, actions: loop })
  }
  const times: Record<string, Timing> = {}
  for (const id of order) {
    const a = byId.get(id)!
    const base = deps(a).reduce((t, d) => Math.max(t, d.edge === 'end' ? times[d.action]!.end : times[d.action]!.start), 0)
    const start = base + a.delay
    times[id] = { start, end: start + a.duration, latest: 0, slack: 0, critical: false }
  }
  const cycle = order.reduce((t, id) => Math.max(t, times[id]!.end), 0)
  // Backward pass: latest start that keeps the cycle time.
  for (const id of [...order].reverse()) {
    const a = byId.get(id)!
    let latestEnd = cycle, latestStart = cycle - a.duration
    for (const s of successors.get(id)!) {
      const limit = times[s.id]!.latest - s.delay
      for (const d of deps(s)) if (d.action === id) {
        if (d.edge === 'end') latestEnd = Math.min(latestEnd, limit)
        else latestStart = Math.min(latestStart, limit)
      }
    }
    const t = times[id]!
    t.latest = Math.min(latestEnd - a.duration, latestStart)
    t.slack = Math.max(0, t.latest - t.start)
    t.critical = t.latest - t.start < EPS
  }
  // Overlaps on one mechanism, and interference zones across mechanisms.
  const scheduled = chart.actions.filter(a => times[a.id])
  const overlaps = (a: Action, b: Action) => times[a.id]!.start < times[b.id]!.end - EPS && times[b.id]!.start < times[a.id]!.end - EPS
  for (let i = 0; i < scheduled.length; i++) for (let j = i + 1; j < scheduled.length; j++) {
    const a = scheduled[i]!, b = scheduled[j]!
    if (a.duration <= 0 || b.duration <= 0 || !overlaps(a, b)) continue
    if (a.mechanism === b.mechanism) {
      issues.push({ level: 'warn', kind: 'overlap', text: `同一机构的“${a.label || a.id}”和“${b.label || b.id}”时间重叠`, actions: [a.id, b.id] })
    } else if (a.zone.trim() && a.zone.trim() === b.zone.trim()) {
      issues.push({ level: 'error', kind: 'zone', text: `干涉区“${a.zone.trim()}”：${name(a.id)} 与 ${name(b.id)} 同时进行`, actions: [a.id, b.id] })
    }
  }
  if (chart.targetCycle > 0 && cycle > chart.targetCycle + EPS) {
    issues.push({ level: 'warn', kind: 'target', text: `节拍 ${round(cycle)} ms，超过目标 ${round(chart.targetCycle)} ms（多 ${round(cycle - chart.targetCycle)} ms）`,
      actions: order.filter(id => times[id]!.critical) })
  }
  return { times, cycle, order, issues, criticalCount: order.filter(id => times[id]!.critical).length }
}

export const round = (value: number, digits = 0) => { const f = 10 ** digits; return Math.round(value * f) / f }

export function actionName(chart: TimingChart, id: string) {
  const a = chart.actions.find(x => x.id === id)
  if (!a) return id
  const m = chart.mechanisms.find(x => x.id === a.mechanism)
  return (m ? m.name + ' ' : '') + (a.label || a.id)
}

/** Would making `action` wait for `candidate` close a loop? */
export function createsLoop(chart: TimingChart, action: string, candidate: string) {
  if (action === candidate) return true
  const byId = new Map(chart.actions.map(a => [a.id, a]))
  const seen = new Set<string>()
  const stack = [candidate]
  while (stack.length) {
    const id = stack.pop()!
    if (id === action) return true
    if (seen.has(id)) continue
    seen.add(id)
    for (const d of byId.get(id)?.deps ?? []) stack.push(d.action)
  }
  return false
}

/** Remove an action and every condition that waits for it. */
export function removeAction(chart: TimingChart, id: string): TimingChart {
  return { ...chart, actions: chart.actions.filter(a => a.id !== id).map(a => ({ ...a, deps: a.deps.filter(d => d.action !== id) })) }
}
export function removeMechanism(chart: TimingChart, id: string): TimingChart {
  let next: TimingChart = { ...chart, mechanisms: chart.mechanisms.filter(m => m.id !== id) }
  for (const a of chart.actions.filter(x => x.mechanism === id)) next = removeAction(next, a.id)
  return next
}

// ---------- Code generation ----------

export type ExportFormat = 'siemens_scl' | 'codesys_st' | 'csv'
export const exportFormats: { key: ExportFormat; label: string; vendor: string }[] = [
  { key: 'siemens_scl', label: 'SCL 步序功能块', vendor: '西门子博途' },
  { key: 'codesys_st', label: 'ST 步序功能块', vendor: 'CODESYS 等 IEC 平台' },
  { key: 'csv', label: '动作表 CSV', vendor: 'Excel' },
]

/** Identifier per action, in schedule order: the action's own code when valid and unique, else A01, A02… */
export function codeNames(chart: TimingChart, order: string[]) {
  const names = new Map<string, string>()
  const used = new Set<string>()
  order.forEach((id, i) => {
    const own = chart.actions.find(a => a.id === id)?.code.trim() ?? ''
    let name = IDENT.test(own) && !used.has(own.toUpperCase()) ? own : 'A' + pad(i + 1)
    while (used.has(name.toUpperCase())) name += '_'
    used.add(name.toUpperCase()); names.set(id, name)
  })
  return names
}

const comment = (text: string) => text.replace(/\*\)|\(\*|[\r\n]/g, ' ')
const timeout = (duration: number) => Math.round(Math.max(duration * 2, duration + 1000))
export const blockIdentifier = (name: string) => IDENT.test(name.trim()) ? name.trim() : 'FB_Sequence'

export function generate(chart: TimingChart, format: ExportFormat): { filename: string; content: string; help: string } {
  const result = analyze(chart)
  const block = blockIdentifier(chart.blockName)
  if (result.issues.some(i => i.kind === 'loop' || i.kind === 'missing')) {
    return { filename: block + (format === 'csv' ? '.csv' : format === 'siemens_scl' ? '.scl' : '.st'), content: '时序图有循环或缺失的前置条件，请先在“诊断”中修正。', help: '' }
  }
  const order = [...result.order].sort((a, b) => result.times[a]!.start - result.times[b]!.start || result.order.indexOf(a) - result.order.indexOf(b))
  const names = codeNames(chart, order)
  const index = new Map(order.map((id, i) => [id, i + 1]))
  const byId = new Map(chart.actions.map(a => [a.id, a]))
  if (format === 'csv') {
    const q = (v: string | number) => { const s = String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s }
    const rows = [['序号', '程序名', '机构', '动作', '开始 ms', '结束 ms', '时长 ms', '延时 ms', '前置条件', '余量 ms', '关键路径', '干涉区']]
    for (const id of order) {
      const a = byId.get(id)!, t = result.times[id]!
      const m = chart.mechanisms.find(x => x.id === a.mechanism)
      rows.push([String(index.get(id)), names.get(id)!, m?.name ?? '', a.label, String(round(t.start)), String(round(t.end)), String(round(a.duration)), String(round(a.delay)),
        a.deps.map(d => `${names.get(d.action)}${d.edge === 'end' ? '结束' : '开始'}`).join(' '), String(round(t.slack)), t.critical ? '是' : '', a.zone])
    }
    rows.push([], ['节拍 ms', String(round(result.cycle))])
    return { filename: block + '.csv', content: rows.map(r => r.map(q).join(',')).join('\r\n') + '\r\n', help: '动作按开始时间排序，可在 Excel 中打开。' }
  }
  const scl = format === 'siemens_scl'
  const v = (name: string) => scl ? '#' + name : name
  const n = order.length
  if (n === 0) return { filename: block + (scl ? '.scl' : '.st'), content: '请先添加动作', help: '' }
  const lines: string[] = []
  const push = (...items: string[]) => lines.push(...items)
  const head = `${chart.name}：${n} 个动作，计划节拍 ${round(result.cycle)} ms`
  if (scl) {
    push(`FUNCTION_BLOCK "${block}"`, `TITLE = '${comment(chart.name).replace(/'/g, '')}'`, `{ S7_Optimized_Access := 'TRUE' }`, 'VERSION : 0.1', `// ${comment(head)}`,
      `// 由 HMI Studio 时序图生成。每个动作：前置条件满足 → 延时 → 输出 _Cmd → 收到 _Done 完成；超时报故障。`)
  } else {
    push(`(* ${comment(head)} *)`, `(* 由 HMI Studio 时序图生成。每个动作：前置条件满足 -> 延时 -> 输出 _Cmd -> 收到 _Done 完成；超时报故障。 *)`, `FUNCTION_BLOCK ${block}`)
  }
  const decl = (name: string, type: string, note: string) => scl ? `      ${name} : ${type};   // ${comment(note)}` : `    ${name} : ${type}; (* ${comment(note)} *)`
  const section = (kind: string) => push(scl ? `   ${kind}` : kind)
  const end = () => push(scl ? '   END_VAR' : 'END_VAR')
  section('VAR_INPUT')
  push(decl('Start', 'Bool', '上升沿开始一个循环'), decl('Reset', 'Bool', '复位故障和全部动作'), decl('Simulate', 'Bool', 'TRUE 时按计划时长代替到位反馈'))
  for (const id of order) push(decl(names.get(id)! + '_Done', 'Bool', actionName(chart, id) + ' 到位'))
  end()
  section('VAR_OUTPUT')
  push(decl('Busy', 'Bool', '循环进行中'), decl('Done', 'Bool', '本循环全部动作完成'), decl('Fault', 'Bool', '动作超时'), decl('FaultStep', 'Int', '超时的动作序号，0 = 无'))
  for (const id of order) push(decl(names.get(id)! + '_Cmd', 'Bool', actionName(chart, id) + ' 进行中'))
  end()
  section('VAR')
  push(decl('Running', 'Bool', '循环运行'), decl('StartPrev', 'Bool', 'Start 上一周期'),
    decl('Started', `Array[1..${n}] of Bool`, '动作已开始'), decl('Finished', `Array[1..${n}] of Bool`, '动作已完成'),
    decl('DelayTimer', `Array[1..${n}] of ${scl ? 'TON_TIME' : 'TON'}`, '前置条件满足后的延时'),
    decl('RunTimer', `Array[1..${n}] of ${scl ? 'TON_TIME' : 'TON'}`, '动作计时与超时'))
  end()
  section('VAR_TEMP')
  push(decl('i', 'Int', '循环变量'), decl('AllDone', 'Bool', '全部完成'))
  end()
  if (scl) push('', 'BEGIN')
  const ind = scl ? '   ' : ''
  const t = (ms: number) => `T#${Math.round(ms)}MS`
  const assign = scl ? ':=' : ':='
  push('', `${ind}IF ${v('Reset')} THEN`,
    `${ind}   ${v('Running')} ${assign} FALSE; ${v('Fault')} ${assign} FALSE; ${v('FaultStep')} ${assign} 0; ${v('Done')} ${assign} FALSE;`,
    `${ind}   FOR ${v('i')} ${assign} 1 TO ${n} DO ${v('Started')}[${v('i')}] ${assign} FALSE; ${v('Finished')}[${v('i')}] ${assign} FALSE; END_FOR;`,
    `${ind}ELSIF ${v('Start')} AND NOT ${v('StartPrev')} AND NOT ${v('Running')} AND NOT ${v('Fault')} THEN`,
    `${ind}   ${v('Running')} ${assign} TRUE; ${v('Done')} ${assign} FALSE;`,
    `${ind}   FOR ${v('i')} ${assign} 1 TO ${n} DO ${v('Started')}[${v('i')}] ${assign} FALSE; ${v('Finished')}[${v('i')}] ${assign} FALSE; END_FOR;`,
    `${ind}END_IF;`, `${ind}${v('StartPrev')} ${assign} ${v('Start')};`)
  for (const id of order) {
    const a = byId.get(id)!, i = index.get(id)!, nm = names.get(id)!
    const conds = a.deps.map(d => `${v(d.edge === 'end' ? 'Finished' : 'Started')}[${index.get(d.action)}]`)
    const ready = [v('Running'), `NOT ${v('Started')}[${i}]`, ...conds].join(' AND ')
    const pre = a.deps.length ? a.deps.map(d => `${names.get(d.action)}${d.edge === 'end' ? '结束' : '开始'}`).join('、') : '循环开始'
    push('', `${ind}${scl ? '//' : '(*'} ${i} ${nm} ${comment(actionName(chart, id))}：${comment(pre)}后延时 ${round(a.delay)} ms，计划 ${round(a.duration)} ms，超时 ${timeout(a.duration)} ms${scl ? '' : ' *)'}`,
      `${ind}${v('DelayTimer')}[${i}](IN ${assign} ${ready}, PT ${assign} ${t(a.delay)});`,
      `${ind}IF ${v('DelayTimer')}[${i}].Q THEN ${v('Started')}[${i}] ${assign} TRUE; END_IF;`,
      `${ind}${v('RunTimer')}[${i}](IN ${assign} ${v('Running')} AND ${v('Started')}[${i}] AND NOT ${v('Finished')}[${i}], PT ${assign} ${t(timeout(a.duration))});`,
      `${ind}IF ${v('Started')}[${i}] AND NOT ${v('Finished')}[${i}] AND (${v(nm + '_Done')} OR ${v('Simulate')} AND ${v('RunTimer')}[${i}].ET >= ${t(a.duration)}) THEN ${v('Finished')}[${i}] ${assign} TRUE; END_IF;`,
      `${ind}IF ${v('RunTimer')}[${i}].Q AND NOT ${v('Fault')} THEN ${v('Fault')} ${assign} TRUE; ${v('FaultStep')} ${assign} ${i}; ${v('Running')} ${assign} FALSE; END_IF;`)
  }
  push('', `${ind}${v('AllDone')} ${assign} TRUE;`,
    `${ind}FOR ${v('i')} ${assign} 1 TO ${n} DO ${v('AllDone')} ${assign} ${v('AllDone')} AND ${v('Finished')}[${v('i')}]; END_FOR;`,
    `${ind}IF ${v('Running')} AND ${v('AllDone')} THEN ${v('Running')} ${assign} FALSE; ${v('Done')} ${assign} TRUE; END_IF;`)
  for (const [offset, id] of order.entries()) {
    const i = offset + 1
    push(`${ind}${v(names.get(id)! + '_Cmd')} ${assign} ${v('Running')} AND ${v('Started')}[${i}] AND NOT ${v('Finished')}[${i}];`)
  }
  push(`${ind}${v('Busy')} ${assign} ${v('Running')};`)
  push('', scl ? 'END_FUNCTION_BLOCK' : 'END_FUNCTION_BLOCK')
  return {
    filename: block + (scl ? '.scl' : '.st'), content: lines.join('\r\n') + '\r\n',
    help: scl
      ? '在博途中“添加新的外部源文件”导入后“从源生成块”。_Cmd 是动作进行中信号，单电控阀需在调用处保持输出。'
      : 'CODESYS 中新建功能块后粘贴；变量声明与实现分别放入声明区和实现区。_Cmd 是动作进行中信号。',
  }
}

// ---------- Templates ----------

const act = (id: string, mechanism: string, label: string, duration: number, deps: Dep[] = [], delay = 0, zone = ''): Action =>
  ({ id, mechanism, label, duration, delay, deps, zone, code: '' })
const after = (action: string, edge: Dep['edge'] = 'end'): Dep => ({ action, edge })

export const templates: { key: string; title: string; hint: string; chart: TimingChart }[] = [
  {
    key: 'blank', title: '空白', hint: '一个机构，一个动作',
    chart: { name: '新时序图', description: '', targetCycle: 0, blockName: 'FB_Sequence', mechanisms: [{ id: 'm1', name: '机构 1', kind: 'cylinder' }], actions: [act('a1', 'm1', '伸出', 300)] },
  },
  {
    key: 'pick', title: '取放单元', hint: '升降气缸、夹爪、横移轴，横移与上升重叠',
    chart: {
      name: '取放单元', description: '来料到位后下降夹取，上升途中开始横移，放料后返回。', targetCycle: 3000, blockName: 'FB_PickPlace',
      mechanisms: [{ id: 'm1', name: '来料', kind: 'signal' }, { id: 'm2', name: '升降气缸', kind: 'cylinder' },
        { id: 'm3', name: '夹爪', kind: 'gripper' }, { id: 'm4', name: '横移轴', kind: 'axis' }],
      actions: [
        act('a1', 'm1', '等待来料', 200), act('a2', 'm2', '下降', 300, [after('a1')]), act('a3', 'm3', '夹紧', 150, [after('a2')]),
        act('a4', 'm2', '上升', 300, [after('a3')]), act('a5', 'm4', '移到放料位', 600, [after('a4', 'start')], 150),
        act('a6', 'm2', '下降', 300, [after('a5')]), act('a7', 'm3', '松开', 150, [after('a6')]),
        act('a8', 'm2', '上升', 300, [after('a7')]), act('a9', 'm4', '回取料位', 600, [after('a8')]),
      ],
    },
  },
  {
    key: 'press', title: '压装工位', hint: '定位、压装与推出，压头与推料共用干涉区',
    chart: {
      name: '压装工位', description: '定位气缸夹紧后压头下压保压，返回后推料气缸推出成品。', targetCycle: 4000, blockName: 'FB_Press',
      mechanisms: [{ id: 'm1', name: '定位气缸', kind: 'cylinder' }, { id: 'm2', name: '压头', kind: 'axis' }, { id: 'm3', name: '推料气缸', kind: 'cylinder' }],
      actions: [
        act('a1', 'm1', '夹紧', 250), act('a2', 'm2', '快进', 400, [after('a1')], 0, '压装区'), act('a3', 'm2', '压装保压', 1200, [after('a2')], 0, '压装区'),
        act('a4', 'm2', '返回', 500, [after('a3')], 0, '压装区'), act('a5', 'm1', '松开', 250, [after('a3')]),
        act('a6', 'm3', '推出', 400, [after('a4'), after('a5')], 0, '压装区'), act('a7', 'm3', '退回', 400, [after('a6')]),
      ],
    },
  },
]
