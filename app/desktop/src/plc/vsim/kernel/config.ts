import {
  check as checkSequence, IDENT, identifiers, rulesOf, usesOff, type Check, type Expr, type Sequence, type Transition, type VarType,
} from '../../sequence/engine.ts'
import { parseDeviceExpression } from './expressions.ts'
import type { CompiledRule, PartPredicate } from './quality.ts'
import { curveMeta, MAX_POINTS } from '../../cam/engine.ts'
import { validateSpace, type Probe } from './spatial.ts'
import {
  DEFAULT_SCAN_MS, keyOf, partSpawn, sensorFields, type CheckIssue, type CheckResult, type ConveyorSite, type Device, type Fault, type VSim,
} from './model.ts'

/** A manual signal that releases by itself. */
export const isButton = (vsim: VSim, id: string) => vsim.devices.some(d =>
  d.kind === 'signal' && d.params.mode === 'manual' && !!d.params.release && keyOf(d.id) === keyOf(id))

export function emptyVSim(sequenceId: string, name = '新仿真'): VSim {
  return { name, description: '', sequenceId, scanMs: DEFAULT_SCAN_MS, seed: 1,
    devices: [], interlocks: [], faults: [], scene: { file: null, bindings: [] } }
}

type Port = { path: string; name: string | undefined; dir: 'read' | 'write'; types: readonly VarType[]; optional: boolean }
export function ports(d: Device): Port[] {
  const read = (path: string, name: string | undefined, optional = false, types: VarType[] = ['Bool']): Port =>
    ({ path, name, dir: 'read', types, optional })
  const write = (path: string, name: string | undefined, optional = false, types: VarType[] = ['Bool']): Port =>
    ({ path, name, dir: 'write', types, optional })
  switch (d.kind) {
    case 'cylinder': return [read('extend', d.extend), read('retract', d.retract, d.params.solenoid === 'single'),
      write('extended', d.extended, true), write('retracted', d.retracted, true)]
    case 'gripper': return [read('close', d.close), read('open', d.open, true), write('closed', d.closed, true),
      write('opened', d.opened, true), write('part', d.part, true)]
    case 'conveyor': return [read('run', d.run), read('reverse', d.reverse, true),
      ...d.params.sensors.map((s, i) => write('params.sensors.' + i + '.input', s.input))]
    case 'axis': return [read('start', d.start), read('target', d.target, false, ['Int', 'Real']), read('home', d.home, true),
      write('done', d.done), write('busy', d.busy, true), write('actual', d.actual, true, ['Real'])]
    case 'follower': return [read('engage', d.engage), read('home', d.home, true),
      write('inSync', d.inSync, true), write('actual', d.actual, true, ['Real'])]
    case 'doser': return [read('valve', d.valve), read('fine', d.fine, true), write('full', d.full, true),
      write('amount', d.amount, true, ['Real'])]
    case 'labeler': return [read('dispense', d.dispense), write('gap', d.gap, true), write('low', d.low, true), write('ready', d.ready, true)]
    case 'signal':
    case 'sensor': return [write('input', d.input)]
  }
}

export function checkProbeInputs(probes:(Probe & {id:string})[], seq:Sequence, devices:Device[]) {
  const inputs=new Set<string>()
  const issues:{path:string;text:string}[]=[]
  if(!probes.length)return {inputs,issues}
  const variables=new Map(seq.variables.map(v=>[keyOf(v.name),v]))
  const occupied=new Set(devices.flatMap(d=>ports(d).filter(p=>p.dir==='write'&&p.name).map(p=>keyOf(p.name!))))
  for(const sensor of probes) {
    for(const [field,type] of [['input','Bool'],['analog','Real']] as const) {
      const name=sensor[field], key=keyOf(name)
      if(!key)continue
      const v=variables.get(key), path='scene.spatial.'+sensor.id+'.'+field
      if(!v||v.dir!=='input'||v.type!==type)issues.push({path,text:name+' 须为 '+type+' 输入'})
      if(inputs.has(key)||occupied.has(key)&&!sensor.replace)issues.push({path,text:'输入“'+name+'”已有写入来源'})
      inputs.add(key)
    }
  }
  return {inputs,issues}
}

export interface CompiledVSim extends CheckResult {
  sequenceCheck: Check; writers: Map<string, Device>; expressions: Map<Device, Expr>
  partConditions: Map<{ when?: string }, PartPredicate>; quality: CompiledRule[]
  interlocks: { id: string; name: string; expr: Expr; outputs: boolean }[]
  outgoing: Map<string, (Transition & { expr: Expr; refs: string[] })[]>
}

export function compileVSim(vsim: VSim, seq: Sequence): CompiledVSim {
  const issues: CheckIssue[] = []
  const add = (kind: CheckIssue['kind'], path: string, text: string, device?: string) => issues.push({
    kind, level: kind === 'input_missing' ? 'warn' : 'error', path, text, ...(device ? { device } : {}),
  })
  const valid = (ok: boolean, path: string, label: string) => {
    if (!ok) add('parameter', path, label)
  }
  const finite = (n: number, lo: number, hi = Infinity) => Number.isFinite(n) && n >= lo && n <= hi
  const positive = (n: number) => Number.isFinite(n) && n > 0
  const integer = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi
  valid(!!vsim.name.trim() && vsim.name.length <= 64, 'name', '工站名称须为 1–64 个字符')
  valid(vsim.description.length <= 500, 'description', '说明不可超过 500 个字符')
  valid(/^[a-f0-9]{12}$/.test(vsim.sequenceId), 'sequenceId', '请选择已保存的逻辑')
  valid(integer(vsim.scanMs, 1, 1000), 'scanMs', '扫描周期须为 1–1000 ms 的整数')
  valid(integer(vsim.seed, 0, 0xffffffff), 'seed', '种子须为 0–4294967295 的整数')
  valid(vsim.devices.length <= 128 && vsim.interlocks.length <= 128 && vsim.faults.length <= 128, 'limits', '设备、互锁和故障各最多 128 条')
  const devs = new Map<string, Device>(), writers = new Map<string, Device>()
  const partAttributes = new Set<string>()
  const attrName = (name: string) => IDENT.test(name) && name.length <= 64
  const variables = new Map(seq.variables.map(v => [keyOf(v.name), v]))
  const sequenceCheck = checkSequence(seq)
  const partReference = /\bPart\.[A-Za-z_]\w*\b/i
  const scopedRows = new Set([
    ...seq.transitions.filter(row => partReference.test(row.condition)).map(row => 'transition:' + row.id),
    ...seq.steps.filter(row => row.actions.some(action => action.qualifier === 'P' && partReference.test(action.value))).map(row => 'step:' + row.id),
    ...rulesOf(seq).filter(row => partReference.test(row.on) || usesOff(row.mode) && partReference.test(row.off)).map(row => 'rule:' + row.id),
  ])
  if (scopedRows.size) add('reference', 'sequenceId', 'Part 属性只能用于工件光电条件和质量规则')
  for (const issue of sequenceCheck.issues) {
    if (issue.level === 'error' && !(issue.kind === 'syntax' && scopedRows.has(issue.where.kind + ':' + issue.where.id))) {
      add('sequence', 'sequenceId', issue.text)
    }
  }
  for (const d of vsim.devices) {
    const key = keyOf(d.id), path = 'devices.' + d.id
    valid(IDENT.test(d.id) && d.id.length <= 64, path + '.id', '设备 ID 须为 1–64 位标识符')
    valid(!!d.name.trim() && d.name.length <= 64, path + '.name', '设备名称须为 1–64 个字符')
    if (devs.has(key)) add('reference', path + '.id', '设备 ID 重复', d.id)
    else devs.set(key, d)
  }

  function location(place: { device: string; at: number }, path: string, d: Device) {
    const belt = devs.get(keyOf(place.device))
    if (belt?.kind !== 'conveyor') add('reference', path + '.device', '请选择拾取或放料位置所在的输送带', d.id)
    else valid(finite(place.at, 0, belt.params.length), path + '.at', '拾取或放料位置须在输送带范围内')
  }
  function checkSite(site: ConveyorSite, path: string, device: string) {
    const belt = devs.get(keyOf(site.conveyor))
    if (belt?.kind !== 'conveyor') add('reference', path + '.conveyor', '请选择工位所在的输送带', device)
    else valid(finite(site.at, 0, belt.params.length), path + '.at', '工位位置须在输送带范围内')
    valid(finite(site.tolerance, 0), path + '.tolerance', '工位公差不得为负数')
  }
  for (const d of vsim.devices) {
    const path = 'devices.' + d.id
    for (const p of ports(d)) {
      const key = keyOf(p.name ?? '')
      if (!key && p.optional) continue
      const v = variables.get(key)
      if (!v) {
        add('reference', path + '.' + p.path, p.name ? '逻辑中没有变量“' + p.name + '”' : '请选择逻辑变量', d.id)
        continue
      }
      if ((v.dir === 'input') !== (p.dir === 'write') || !p.types.includes(v.type)) {
        add('reference', path + '.' + p.path, v.name + ' 须为 ' + p.types.join(' / ') + (p.dir === 'write' ? ' 输入' : ' 输出或内部变量'), d.id)
        continue
      }
      if (p.dir === 'write') {
        if (writers.has(key)) add('reference', path + '.' + p.path, '输入“' + v.name + '”已有写入设备', d.id)
        else writers.set(key, d)
      }
    }

    const param = (ok: boolean, field: string, text: string) => valid(ok, path + '.params.' + field, text)
    // Values this small are almost certainly in seconds or metres.
    const unit = (value: number, floor: number, field: string, text: string) => {
      if (value > 0 && value < floor) issues.push({ kind: 'parameter', level: 'warn', path: path + '.params.' + field, text, device: d.id })
    }
    const short = (value: number, field: string, label: string) =>
      unit(value, 10, field, label + '不足 10 ms。时间按毫秒填写，请确认是否误按秒填写')
    switch (d.kind) {
      case 'cylinder':
        param(positive(d.params.tExtend), 'tExtend', '伸出时间须大于 0')
        param(positive(d.params.tRetract), 'tRetract', '缩回时间须大于 0')
        short(d.params.tExtend, 'tExtend', '伸出时间')
        short(d.params.tRetract, 'tRetract', '缩回时间')
        param(positive(d.params.stroke), 'stroke', '行程须大于 0')
        param(finite(d.params.sensorBand ?? .02, 0, .499999), 'sensorBand', '到位开关端区须在 0 至 0.5 之间，不含 0.5')
        if (d.params.solenoid === 'double' && keyOf(d.extend) === keyOf(d.retract ?? '') && !!d.extend) {
          add('reference', path + '.retract', '双电控的伸出和缩回输出须不同', d.id)
        }
        if (d.params.reject) checkSite(d.params.reject, path + '.params.reject', d.id)
        if (d.params.cut) {
          const cut = d.params.cut, strip = devs.get(keyOf(cut.strip))
          if (strip?.kind !== 'conveyor' || strip.params.spawn?.mode !== 'strip') {
            add('reference', path + '.params.cut.strip', '请选择连续料输送带', d.id)
          } else param(finite(cut.at, 0, strip.params.length), 'cut.at', '切点须在材料线范围内')
          if (cut.carriage && devs.get(keyOf(cut.carriage))?.kind !== 'follower') {
            add('reference', path + '.params.cut.carriage', '请选择承载切刀的跟随轴', d.id)
          }
          partAttributes.add('length')
        }
        break
      case 'gripper':
        param(positive(d.params.tClose), 'tClose', '闭合时间须大于 0')
        param(positive(d.params.tOpen), 'tOpen', '张开时间须大于 0')
        short(d.params.tClose, 'tClose', '闭合时间')
        short(d.params.tOpen, 'tOpen', '张开时间')
        param(d.params.releaseAt === undefined || finite(d.params.releaseAt, 0) && d.params.releaseAt < 1,
          'releaseAt', '放料张开比例须在 0 至 1 之间，不含 1')
        if (d.open && keyOf(d.open) === keyOf(d.close)) add('reference', path + '.open', '夹紧和张开输出须不同', d.id)
        if (d.params.pickFrom) {
          location(d.params.pickFrom, path + '.params.pickFrom', d)
          param(finite(d.params.pickFrom.tolerance, 0), 'pickFrom.tolerance', '拾取公差不得为负数')
        }
        if (d.params.dropTo) location(d.params.dropTo, path + '.params.dropTo', d)
        break
      case 'conveyor': {
        const p = d.params
        param(positive(p.speed), 'speed', '带速须大于 0')
        unit(p.speed, 1, 'speed', '带速不足 1 mm/s。速度按毫米每秒填写，请确认是否误按米每秒填写')
        param(positive(p.length), 'length', '带长须大于 0')
        param(positive(p.partLength ?? 50), 'partLength', '工件长度须大于 0')
        param(p.sensors.length <= 128, 'sensors', '光电最多 128 个')
        const sensorIds = new Set<string>()
        for (const [index, sensor] of p.sensors.entries()) {
          const id = keyOf(sensor.id)
          param(IDENT.test(sensor.id) && sensor.id.length <= 64 && !sensorIds.has(id), 'sensors.' + index + '.id', '光电 ID 须为不重复的标识符')
          sensorIds.add(id)
          param(finite(sensor.at, 0, p.length), 'sensors.' + index + '.at', '光电位置须在输送带范围内')
        }
        if (p.spawn?.mode === 'strip' && p.spawn.outfeed) {
          const out = devs.get(keyOf(p.spawn.outfeed))
          if (out?.kind !== 'conveyor' || out.params.spawn?.mode === 'strip') {
            add('reference', path + '.params.spawn.outfeed', '请选择成品输送带', d.id)
          }
        }
        const spawn = partSpawn(p.spawn)
        if (spawn) {
          param(positive(spawn.interval), 'spawn.interval', '来料间隔须大于 0')
          short(spawn.interval, 'spawn.interval', '来料间隔')
          param(finite(spawn.jitter, 0) && spawn.jitter < spawn.interval, 'spawn.jitter', '抖动须小于来料间隔')
          param(integer(spawn.maxParts, 1, 1000), 'spawn.maxParts', '带上工件数量上限须为 1–1000 的整数')
          const attributes = new Set<string>()
          for (const [index, defect] of (spawn.defects ?? []).entries()) {
            const key = keyOf(defect.attr)
            const field = 'spawn.defects.' + index
            param(attrName(defect.attr) && !attributes.has(key), field + '.attr', '属性须为不重复的标识符')
            param(finite(defect.rate, 0, 1), field + '.rate', '不良率须在 0 至 1 之间')
            attributes.add(key)
            partAttributes.add(key)
          }
        }
        break
      }
      case 'axis': {
        const p = d.params
        for (const key of ['v', 'a', 'd'] as const) param(positive(p[key]), key, '速度和加减速度须大于 0')
        param(finite(p.j, 0), 'j', '跃度不得为负数')
        param(Number.isFinite(p.min) && Number.isFinite(p.max) && p.max > p.min, 'max', '轴上限须大于下限')
        break
      }
      case 'follower': {
        const p = d.params, coupling = p.coupling
        if ('conveyor' in p.master) {
          if (devs.get(keyOf(p.master.conveyor))?.kind !== 'conveyor') {
            add('reference', path + '.params.master.conveyor', '请选择作为主轴的输送带', d.id)
          }
        } else param(Number.isFinite(p.master.virtual.speed), 'master.virtual.speed', '虚拟主轴速度须为有限数值')
        param(positive(p.v), 'v', '回零速度须大于 0')
        param(positive(p.a), 'a', '加速度须大于 0')
        param(Number.isFinite(p.min) && Number.isFinite(p.max) && p.max > p.min, 'max', '跟随轴上限须大于下限')
        param(finite(p.syncTol, 0, 100), 'syncTol', '同步容差须在 0 至 100% 之间')
        if (coupling.mode === 'gear') {
          param(Number.isFinite(coupling.ratio) && coupling.ratio !== 0, 'coupling.ratio', '齿轮比须为有限非零数值')
        } else {
          param(positive(coupling.masterCycle), 'coupling.masterCycle', '主轴周期走长须大于 0')
          const cam = coupling.cam, profile = cam?.profile, points = profile?.points
          param(!!cam?.id.trim() && cam.id.length <= 64 && !!cam.name.trim() && cam.name.length <= 64 && !!profile &&
            profile.unit === 'mm' && positive(profile.cycle) && profile.cycle <= 1_000_000 && finite(profile.rpm, 1, 60_000) &&
            Array.isArray(points) && points.length >= 2 && points.length <= MAX_POINTS &&
            Math.abs(points[0]!.x) <= 1e-6 && Math.abs(points.at(-1)!.x - profile.cycle) <= 1e-6 &&
            points.every((point, i) => Number.isFinite(point.x) && Number.isFinite(point.y) &&
              (!i || point.x > points[i - 1]!.x) && (!point.curve || Object.hasOwn(curveMeta, point.curve))),
          'coupling.cam', '请选择有效的毫米凸轮曲线')
        }
        break
      }
      case 'doser': {
        const p = d.params, attr = p.attr ?? 'fill'
        checkSite(p, path + '.params', d.id)
        param(positive(p.flow), 'flow', '主阀流量须大于 0')
        param(d.fine ? positive(p.fineFlow ?? 0) : finite(p.fineFlow ?? 0, 0), 'fineFlow', '配置慢加阀后，慢加流量须大于 0')
        param(positive(p.fullAt), 'fullAt', '到量设定须大于 0')
        param(finite(p.afterflow, 0), 'afterflow', '关阀余量不得为负数')
        param(finite(p.jitter, 0, 100), 'jitter', '流量波动须在 0 至 100% 之间')
        param(attrName(attr), 'attr', '工件属性须为标识符')
        if (d.fine && keyOf(d.fine) === keyOf(d.valve)) add('reference', path + '.fine', '主阀与慢加阀须使用不同输出', d.id)
        partAttributes.add(keyOf(attr))
        break
      }
      case 'labeler': {
        const p = d.params, belt = devs.get(keyOf(p.conveyor))
        if (belt?.kind !== 'conveyor') add('reference', path + '.params.conveyor', '请选择剥标板所在的输送带', d.id)
        else param(finite(p.at, 0, belt.params.length), 'at', '剥标板位置须在输送带范围内')
        param(positive(p.labelLength), 'labelLength', '标签长度须大于 0')
        param(positive(p.a), 'a', '出标加速度须大于 0')
        param(integer(p.stock, 0, Number.MAX_SAFE_INTEGER), 'stock', '标签张数须为非负整数')
        param(integer(p.lowAt, 0, Number.MAX_SAFE_INTEGER), 'lowAt', '将尽阈值须为非负整数')
        param(finite(p.speedTol, 0, 100), 'speedTol', '速度匹配容差须在 0 至 100% 之间')
        param('follow' in p.speed ? !('fixed' in p.speed) && positive(p.speed.follow) : positive(p.speed.fixed),
          'speed', '请选择大于 0 的出标速度或跟随比例')
        for (const attr of ['labeled', 'labeloffset', 'labelslip']) partAttributes.add(attr)
        break
      }
      case 'signal': {
        const p = d.params
        if (p.mode === 'manual' && p.release !== undefined) {
          param(positive(p.release), 'release', '松开时间须大于 0')
          short(p.release, 'release', '松开时间')
        }
        if (p.mode === 'pulse') {
          param(finite(p.at, 0), 'at', '开始时间不得为负数')
          param(positive(p.width), 'width', '脉宽须大于 0')
          short(p.width, 'width', '脉宽')
          param(p.every === 0 || p.every >= p.width && Number.isFinite(p.every), 'every', '周期应为 0（仅一次）或不小于脉宽')
        }
        if (p.mode === 'follow') param(finite(p.delay, 0), 'delay', '跟随延时不得为负数')
        break
      }
    }
  }

  const checkedExpr = (source: string, path: string, device?: string, partScope = false): Expr | undefined => {
    let parsed: Expr
    try {
      if (source.length > 1000) throw new Error('表达式不可超过 1000 个字符')
      parsed = parseDeviceExpression(source)
    } catch (err) {
      add('expression', path, (err as Error).message, device)
      return
    }
    for (const ident of identifiers(parsed)) {
      const [key, field] = keyOf(ident).split('.')
      if (partScope) {
        if (key !== 'part' || !field || !partAttributes.has(field)) add('reference', path, '未知工件属性“' + ident + '”', device)
      } else if (field) {
        const ref = devs.get(key!)
        if (!ref || !sensorFields[ref.kind].includes(field)) add('reference', path, '未知设备状态“' + ident + '”', device)
      } else if (key !== 'steptime' && !variables.has(key!)) add('reference', path, '未知变量“' + ident + '”', device)
    }
    return parsed
  }
  const expressions = new Map<Device, Expr>()
  for (const d of vsim.devices) {
    if (d.kind !== 'sensor' && !(d.kind === 'signal' && d.params.mode === 'follow')) continue
    const source = d.kind === 'sensor' ? d.params.expr : d.params.mode === 'follow' ? d.params.expr : ''
    const expr = checkedExpr(source, 'devices.' + d.id + '.params.expr', d.id)
    if (expr) expressions.set(d, expr)
  }
  const checkRow = (section: string, ids: Set<string>, row: { id: string; name: string }) => {
    const path = section + '.' + row.id
    const key = keyOf(row.id)
    valid(IDENT.test(row.id) && row.id.length <= 64 && !ids.has(key), path + '.id', 'ID 须为不重复的标识符')
    valid(!!row.name.trim() && row.name.length <= 64, path + '.name', '名称须为 1–64 个字符')
    ids.add(key)
    return path
  }
  const partCondition = (source: string, path: string, device?: string): PartPredicate | undefined => {
    const expression = checkedExpr(source, path, device, true)
    if (expression) return { expression, attrs: [...identifiers(expression)].map(ref => keyOf(ref).slice(5)) }
  }
  const partConditions = new Map<{ when?: string }, PartPredicate>()
  for (const d of vsim.devices) {
    if (d.kind !== 'conveyor') continue
    for (const [index, sensor] of d.params.sensors.entries()) {
      if (!sensor.when?.trim()) continue
      const condition = partCondition(sensor.when, 'devices.' + d.id + '.params.sensors.' + index + '.when', d.id)
      if (condition) partConditions.set(sensor, condition)
    }
  }
  const quality: CompiledRule[] = [], qualityIds = new Set<string>()
  valid((vsim.quality?.length ?? 0) <= 128, 'quality', '质量规则最多 128 条')
  for (const rule of vsim.quality ?? []) {
    const path = checkRow('quality', qualityIds, rule) + '.expr'
    valid(!!rule.expr.trim(), path, '请填写质量条件')
    const condition = partCondition(rule.expr, path)
    if (condition) quality.push({ ...rule, ...condition })
  }
  const interlocks: CompiledVSim['interlocks'] = [], interlockIds = new Set<string>()
  const isOutput = (e: Expr) => e.k === 'var' && variables.get(keyOf(e.name))?.dir === 'output' && variables.get(keyOf(e.name))?.type === 'Bool'
  for (const item of vsim.interlocks) {
    const path = checkRow('interlocks', interlockIds, item)
    const expr = checkedExpr(item.never, path + '.never')
    if (expr) interlocks.push({ id: item.id, name: item.name, expr,
      outputs: expr.k === 'bin' && expr.op === 'AND' && isOutput(expr.l) && isOutput(expr.r) })
  }

  const {inputs:spatialInputs,issues:probeIssues}=checkProbeInputs(vsim.scene.spatial?.probes??[],seq,vsim.devices)
  if(vsim.scene.spatial) {
    const issue=validateSpace(vsim.scene.spatial,vsim.scene.bindings,vsim.devices)
    if(issue) add('parameter','scene.spatial',issue)
    for(const {path,text} of probeIssues)add('reference',path,text)
  }
  const faultIds = new Set<string>()
  const stepNos = new Set(seq.steps.map(s => s.no))
  for (const fault of vsim.faults) {
    const path = checkRow('faults', faultIds, fault)
    const target = keyOf(fault.target), v = variables.get(target), dev = devs.get(target)
    const boolInput = v?.dir === 'input' && v.type === 'Bool'
    const motion = dev && ['cylinder', 'gripper', 'conveyor', 'axis'].includes(dev.kind)
    const targetValid: Record<Fault['kind'], boolean> = {
      stuck_on: boolInput, stuck_off: boolInput, slow: !!motion || dev?.kind === 'doser' || dev?.kind === 'labeler', no_move: !!motion,
      no_part: dev?.kind === 'conveyor' && dev.params.spawn?.mode !== 'strip',
      never: dev?.kind === 'signal' || (boolInput && (!writers.has(target) || writers.get(target)?.kind === 'signal')),
      defect_rate: dev?.kind === 'conveyor' && !!partSpawn(dev.params.spawn)?.defects?.some(defect => keyOf(defect.attr) === keyOf(fault.attr ?? '')),
      no_label: dev?.kind === 'labeler',
    }
    if (!targetValid[fault.kind]) add('reference', path + '.target', '目标不适用于这种故障', dev?.id)
    valid(finite(fault.from ?? 0, 0), path + '.from', '注入时间不得为负数')
    if (fault.kind === 'slow') {
      if (dev?.kind === 'doser') valid(positive(fault.factor ?? 2), path + '.factor', '流量倍率的分母须大于 0')
      else if (dev?.kind === 'conveyor') valid(positive(fault.factor ?? 2), path + '.factor', '速度除数须大于 0')
      else if (dev?.kind === 'labeler') valid(finite(fault.factor ?? 2, 1), path + '.factor', '出标速度除数须不小于 1')
      else valid(finite(fault.factor ?? 2, 1), path + '.factor', '动作时间倍率须不小于 1')
    }
    if (fault.kind === 'defect_rate') valid(finite(fault.rate ?? NaN, 0, 1), path + '.rate', '故障不良率须在 0 至 1 之间')
    if (fault.alarmSteps?.some(n => !stepNos.has(n))) add('reference', path + '.alarmSteps', '报警步号须存在于所选逻辑')
  }

  const outgoing: CompiledVSim['outgoing'] = new Map()
  const missing = new Set<string>()
  const needSource = (refs: string[], what: string) => {
    for (const name of refs) {
      const key = keyOf(name)
      if (variables.get(key)?.dir === 'input' && !writers.has(key) && !spatialInputs.has(key) && !missing.has(key)) {
        missing.add(key)
        add('input_missing', 'variables.' + key, what + '使用的输入“' + name + '”没有设备或信号来源')
      }
    }
  }
  for (const t of seq.transitions) {
    const expr = sequenceCheck.parsed.get(t.id)
    if (!expr) continue
    const refs = [...identifiers(expr)]
    needSource(refs, '转移')
    const list = outgoing.get(t.from)
    const item = { ...t, expr, refs }
    if (list) list.push(item)
    else outgoing.set(t.from, [item])
  }
  for (const r of rulesOf(seq)) for (const part of ['on', 'off'] as const) {
    const expr = sequenceCheck.rules.get(r.id + ':' + part)
    if (expr) needSource([...identifiers(expr)], '常驻逻辑')
  }

  const errors = issues.filter(i => i.level === 'error').length
  return { issues, errors, warnings: issues.length - errors, sequenceCheck, writers, expressions, partConditions, quality, interlocks, outgoing }
}

export function checkVSim(vsim: VSim, seq: Sequence): CheckResult {
  const { issues, errors, warnings } = compileVSim(vsim, seq)
  return { issues, errors, warnings }
}
