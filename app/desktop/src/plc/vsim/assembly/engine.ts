import { Euler, Matrix4, MathUtils, Quaternion, Vector3 } from 'three'
import { evalLaw } from '../../cam/engine.ts'
import { axisVector } from '../kernel/sceneTransform.ts'
import type { SceneAxis, SceneVector, Device } from '../kernel/model.ts'
import { validProbe, type Probe, type ProbeKind } from '../kernel/spatial.ts'
import { validRigid, type RigidSpec, type PhysicsOptions } from '../kernel/rigid.ts'
import catalog from '../../../../../../hmi/backend/assembly_catalog.json'

export type Vec = SceneVector
export type Joint = 'fixed' | 'translate' | 'rotate'
type BuiltinKind = keyof typeof catalog.models
export type Kind = BuiltinKind | 'box' | 'round' | 'profile' | 'custom'
export interface Part {
  id: string; name: string; kind: Kind; asset: string; parent: string
  isolate: string; excluded: string[]
  position: Vec; rotation: Vec; size: Vec; scale: number; color: string
  joint: Joint; axis: SceneAxis; pivot: Vec; moving: string; stroke: number
  source: string; ratio: number; duration: number; delay: number; curve: 'quintic' | 'linear' | 'cycloidal'
  device: string; zone: boolean
  probe?: Probe | null; mass?: number
  rigid?: RigidSpec | null
}
export interface Layout { id: string; name: string; revision: string; parts: Part[]; physics?:PhysicsOptions }
interface Template {
  title: string; size: Vec; joint?: Joint; axis?: SceneAxis; pivot?: Vec; stroke?: number; color?: string
  detection?: ProbeKind
  boundsMm?: { min: Vec; max: Vec }
  movingBoundsMm?: { min: Vec; max: Vec }
  shaftEndMm?: Vec
  trackMm?: { span: number; surface: number }
}
type CatalogCategory = keyof typeof catalog.categories
type Industry = keyof typeof catalog.industries
interface BuiltinTemplate extends Template {
  category: CatalogCategory; englishName: string; aliases: string[]; use: string
  /** Absent on general components that belong to every industry. */
  industries?: Industry[]
}
const models = catalog.models as unknown as Record<BuiltinKind, BuiltinTemplate>
const partDefaults = {
  ...catalog.partDefaults,
  position: catalog.partDefaults.position as Vec,
  rotation: catalog.partDefaults.rotation as Vec,
  pivot: catalog.partDefaults.pivot as Vec,
  joint: catalog.partDefaults.joint as Joint,
  axis: catalog.partDefaults.axis as SceneAxis,
  curve: catalog.partDefaults.curve as Part['curve'],
}
const probeDefaults = catalog.probeDefaults as Omit<Probe, 'kind'>
const probeOverrides = catalog.probeOverrides as Partial<Record<ProbeKind, Partial<Probe>>>
export const library: Record<Kind, Template> = {
  ...models,
  box: { title: '长方体', size: [140, 80, 100], color: '#5083af' },
  round: { title: '圆柱体', size: [80, 140, 80], color: '#d99039' },
  profile: { title: '铝型材', size: [400, 40, 40], color: '#aebdc9' },
  custom: { title: '自定义模型', size: [100, 100, 100] },
}
const modelKinds = Object.keys(models) as BuiltinKind[]
export const builtins: readonly Kind[] = modelKinds
export const catalogGroups = Object.entries(catalog.categories).map(([category, title]) => ({
  title, kinds: modelKinds.filter(kind => models[kind].category === category),
}))
export const industryGroups: readonly { title: string; kinds: readonly Kind[] }[] = Object.entries(catalog.industries).map(([industry, title]) => ({
  title, kinds: modelKinds.filter(kind => models[kind].industries?.includes(industry as Industry)),
}))
const searchText = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
export function catalogMatches(kind: Kind, query: string) {
  const model = models[kind as BuiltinKind]
  const terms = searchText(query).split(' ')
  const words = model ? [kind, model.title, model.englishName, ...model.aliases, model.use,
    model.category, catalog.categories[model.category]] : [kind, library[kind].title]
  const fields = words.map(searchText)
  return terms.every(term => fields.some(field => field.includes(term)))
}
export const limit = 128
// Old assemblies can use the photoelectric housing for any detector.
const instruments = Object.fromEntries(modelKinds.flatMap(kind => {
  const detection = models[kind].detection
  return detection ? [[detection, kind]] : []
})) as Record<ProbeKind, BuiltinKind>
export function instrumentProbe(mode:ProbeKind):Probe {
  const probe = { ...probeDefaults, ...probeOverrides[mode], kind: mode }
  return { ...probe, offset: [...probe.offset] }
}
export function conveyorTrack(p:Part) {
  const track=library[p.kind].trackMm
  if (!track) return undefined
  return { span:track.span/1000*p.scale, surface:track.surface/1000*p.scale }
}
// Never replace a user-supplied housing.
export function matchInstrument(p: Part):Part {
  if(!library[p.kind].detection||!p.probe)return p
  const mode=p.probe.kind
  const kind=instruments[mode]
  if(kind===p.kind)return p
  const title=library[p.kind].title
  const name=p.name===title||p.name.startsWith(title+' ')&&/^ [0-9]+$/.test(p.name.slice(title.length))
    ?library[kind].title+p.name.slice(title.length):p.name
  return {...p,kind,name,size:[...library[kind].size]}
}
export const caption = (p: Part) => p.name + ' · ' + p.id.slice(1, 5).toUpperCase()
export const uid = () => 'p' + crypto.randomUUID().replaceAll('-', '').slice(0, 12)
export function createPart(kind: Kind, position: Vec = [...partDefaults.position], changes: Partial<Part> = {}): Part {
  const t = library[kind]
  const joint = t.joint ?? partDefaults.joint
  return { ...partDefaults, id: uid(), name: t.title, kind, excluded: [...partDefaults.excluded], position,
    rotation: [...partDefaults.rotation], size: [...t.size], color: t.color ?? partDefaults.color, joint,
    axis: t.axis ?? partDefaults.axis, pivot: [...(t.pivot ?? partDefaults.pivot)],
    moving: joint === 'fixed' ? partDefaults.moving : 'Drive', stroke: t.stroke ?? partDefaults.stroke, ...changes }
}
export function empty(name = '未命名场景'): Layout { return { name, id: '', revision: '', parts: [] } }
export function showroom(): Layout {
  const p = (kind: Kind, x: number, z: number, changes?: Partial<Part>) => createPart(kind, [x, 0, z], changes)
  return { ...empty('工业设备陈列台'), parts: [
    p('servo', -315, 239, { scale: 1.28 }), p('inverter', -458, -222, { scale: 1.27 }),
    p('cylinder', -18, 247, { scale: 1.26, stroke:126 }), p('motor', -174, -217),
    p('plc', 123, -206, { scale: 1.32 }), p('turntable', 411, 106),
    p('slide', -205, 45), p('gripper', 332, 348, { scale: 1.45 }),
    p('sensor', -154, 364, { scale: 1.5 }), p('laser', 2, 364, { scale: 1.45 }), p('encoder', 173, 364, { scale: 1.45 }),
    p('conveyor', 485, -249, { scale: .68 }),
  ] }
}
export function station(): Layout {
  const base = createPart('turntable', [0, 0, 0], { stroke: 90, duration: 3 })
  const beam = createPart('profile', [150, 28, 0], { name: '旋臂', size: [540, 44, 62], parent: base.id })
  const slide = createPart('slide', [106, 72, 0], { parent: base.id, duration: 2, delay: 1.2, stroke: 210 })
  const motor = createPart('servo', [437, 77.8, 0], { parent: base.id, rotation: [0, 180, 0], scale: .8, duration: 2, delay: 1.2, stroke: 3780 })
  const mount = createPart('box', [378,72,0], { name: '电机安装板', size:[12,82,81], color:'#687e91', parent: base.id })
  slide.source = motor.id
  slide.ratio = 20
  const grip = createPart('gripper', [0, 117, 0], { rotation: [180, 0, 0], parent: slide.id, duration: .6, delay: 3.2 })
  return { ...empty('转台与丝杠联动'), parts: [base, beam, mount, motor, slide, grip] }
}
/** Two planar revolute joints, a vertical slide, wrist rotation and jaws. All links remain editable. */
export function robot(): Layout {
  const pedestal = createPart('round',[-175,0,0],{name:'底座',size:[224,30,224],color:'#374a60'})
  const column = createPart('round',[0,30,0],{name:'立柱',size:[126,270,126],parent:pedestal.id,color:'#acbbc9'})
  const revolute = (name:string, parent:Part, position:Vec, diameter:number, height:number, stroke:number, delay:number) =>
    createPart('round',position,{name,parent:parent.id,size:[diameter,height,diameter],color:'#145389',
      joint:'rotate',axis:'Y',stroke,delay,duration:1.6})
  const shoulder=revolute('J1 · 肩关节',column,[0,270,0],126,66,64,0)
  const upper=createPart('box',[130,9,0],{name:'大臂',parent:shoulder.id,size:[260,48,88],color:'#e3e9eb'})
  const elbow=revolute('J2 · 肘关节',shoulder,[260,0,0],98,129,-110,.2)
  const forearm=createPart('box',[110,75,0],{name:'小臂',parent:elbow.id,size:[220,43,72],color:'#e3e9eb'})
  const bearing=createPart('round',[220,52,0],{name:'导向套',parent:elbow.id,size:[88,86,88],color:'#36495b'})
  const shaft=createPart('round',[220,-33,0],{name:'J3 · 升降轴',parent:elbow.id,size:[32,305,32],color:'#bac5cd',
    joint:'translate',axis:'-Y',stroke:110,delay:1.8,duration:.9})
  const wrist=revolute('J4 · 腕关节',shaft,[0,-24,0],78,24,90,.9)
  const grip=createPart('gripper',[0,-104,0],{parent:wrist.id,scale:.8,stroke:14,delay:2.7,duration:.45})
  return {...empty('四轴水平关节机械手'),parts:[pedestal,column,shoulder,upper,elbow,forearm,bearing,shaft,wrist,grip]}
}
/** Six revolute joints chained at the link origins published in the catalog. */
export function sixAxisRobot(): Part[] {
  const joint = (kind: Kind, name: string, position: Vec, parent: Part | null, changes: Partial<Part> = {}) =>
    createPart(kind, position, { name, parent: parent?.id ?? '', duration: 1.6, ...changes })
  const base = joint('robotbase', 'J1 · 底座回转', [0, 0, 0], null)
  const arm = joint('robotarm', 'J2 · 大臂', [100, 170, 0], base, { delay: .4 })
  const forearm = joint('robotforearm', 'J3 · 小臂', [0, 600, 0], arm, { delay: .6 })
  const wrist = joint('robotwrist', 'J4 · 腕部回转', [330, 60, 0], forearm, { delay: 1 })
  const hand = joint('robothand', 'J5 · 腕部摆动', [310, 0, 0], wrist, { delay: 1.2 })
  return [base, arm, forearm, wrist, hand, joint('robotflange', 'J6 · 法兰', [95, 0, 0], hand, { delay: 1.4 })]
}
/** Linked equipment placed with one click. The first part is the mounting base. */
export const kits = [{
  id: 'kit-robot6', title: '六轴机器人整机', group: catalog.categories.machine, count: 6, make: sixAxisRobot,
  like: 'robotbase' as Kind, words: ['六轴机器人', '工业机器人', '关节机器人', '机械臂', '机械手', 'six-axis robot', 'articulated robot arm'].map(searchText),
}]
export function kitMatches(kit: typeof kits[number], query: string) {
  return searchText(query).split(' ').every(term => [searchText(kit.title), ...kit.words].some(word => word.includes(term)))
}
export function chain(parts: Part[], p: Part, key: 'parent' | 'source') {
  const path = [p]
  while (path.at(-1)![key]) {
    const next = parts.find(item => item.id === path.at(-1)![key])
    if (!next || path.includes(next) || path.length >= 32) throw new Error('装配或传动引用缺失、循环或超过 32 层。')
    path.push(next)
  }
  return path
}
// A rotating parent also rotates the base. Pure transmission only moves the slide.
export function rotatingMount(parts: Part[], p: Part) {
  if (p.joint !== 'translate' || !p.source) return undefined
  const sources = chain(parts, p, 'source')
  return chain(parts, p, 'parent').find(q => q.joint === 'rotate' && sources.includes(q))
}
export function checkLayout(parts: Part[]) {
  if (parts.length > limit) throw new Error('每个场景最多 128 个部件。')
  if(parts.filter(p=>p.probe).length>32) throw new Error('空间传感器最多 32 个。')
  for(const mode of ['dynamic','grip'])if(parts.filter(p=>p.rigid?.mode===mode).length>32)
    throw new Error('动态工件和夹持区各最多 32 个。')
  if (new Set(parts.map(p => p.id)).size !== parts.length) throw new Error('部件编号重复。')
  for (const p of parts) {
    if (!p.name.trim()) throw new Error('请填写部件名称。')
    if(p.mass!==undefined && !(p.mass>=0&&p.mass<=1e6)) throw new Error('质量须在 0 至 1000000 kg 之间。')
    if(p.rigid) {
      if(!validRigid(p.rigid)||p.probe)throw new Error('请检查物理参数，传感器不能兼作刚体。')
      if(p.rigid.mode==='dynamic'&&(p.joint!=='fixed'||p.parent||p.device||(p.mass??1)<.001))
        throw new Error('动态工件需要安装在世界坐标，解除设备和关节绑定，质量至少为 0.001 kg。')
      if(p.rigid.mode==='grip'&&(p.kind!=='gripper'||p.joint!=='translate'||p.moving!=='Drive'||p.source||!p.stroke))
        throw new Error('夹持区须使用独立驱动的平行夹爪和非零直线行程。')
      if(chain(parts,p,'parent').some(t=>t!==p&&t.rigid?.mode==='dynamic'))
        throw new Error('动态工件下不能再安装刚体或夹持区。')
    }
    if(p.probe) {
      const q=p.probe
      if(!validProbe(q)||p.joint!=='fixed'||q.target===p.id||q.target&&q.target!=='*'&&!parts.some(t=>t.id===q.target))
        throw new Error('请检查传感器参数和目标。要移动传感器，请把它装到运动件上。')
    }
    if ((p.kind==='custom')!==!!p.asset || (p.asset && !/^[a-f0-9]{64}$/.test(p.asset))) throw new Error('外部模型引用无效。')
    if (!p.asset && (p.isolate || p.excluded.length)) throw new Error('仅自制模型支持拆分。')
    if (![...p.position, ...p.rotation, ...p.size, ...p.pivot, p.stroke, p.ratio].every(x => Number.isFinite(x) && Math.abs(x) <= 1e6)
      || !(p.scale >= .001 && p.scale <= 1000 && Math.min(...p.size) > 0 && p.duration >= .05 && p.duration <= 600 && p.delay >= 0 && p.delay <= 600))
      throw new Error('请核对尺寸、位置、比例和运动时间。')
    chain(parts, p, 'parent')
    const path = chain(parts, p, 'source')
    if (path.length > 1 && path.some(item => item.joint === 'fixed')) throw new Error('请先解除相关传动，再固定该部件。')
    const value = drive(parts, p).amount
    if (!Number.isFinite(value) || Math.abs(value) > 1e6) throw new Error('传动后的行程或转角超出范围。')
  }
}
export function drive(parts: Part[], p: Part) {
  const path = chain(parts, p, 'source')
  const driver = path.at(-1)!
  let amount = driver.joint === 'fixed' ? 0 : driver.stroke
  for (let i = path.length - 2; i >= 0; i--) {
    const driven = path[i]!
    amount *= driven.ratio / (path[i+1]!.joint === 'rotate' && driven.joint === 'translate' ? 360 : 1)
  }
  return { driver, amount }
}
export function totalTime(parts: Part[]) {
  const rigid=parts.some(p=>p.rigid?.mode==='dynamic')
  return Math.max(rigid?3:.05, ...parts.filter(p => p.joint !== 'fixed' && !p.source).map(p =>
    p.delay+p.duration+(p.rigid?.mode==='grip'?p.rigid.hold+p.duration:0)+(rigid?1:0)))
}
export function progress(p: Part, seconds: number) {
  let elapsed=seconds-p.delay
  if(p.rigid?.mode==='grip'&&elapsed>p.duration+p.rigid.hold)elapsed=2*p.duration+p.rigid.hold-elapsed
  const t = Math.min(1, Math.max(0, elapsed / p.duration))
  return evalLaw(p.curve, t)[0]
}
export const degrees = (v: Vec) => new Euler(...v.map(MathUtils.degToRad) as Vec, 'XYZ')
export function pose(parts: Part[], p: Part, seconds = 0) {
  const world = new Matrix4()
  for (const item of chain(parts, p, 'parent').reverse()) {
    world.multiply(new Matrix4().makeTranslation(...item.position))
    world.multiply(new Matrix4().makeRotationFromEuler(degrees(item.rotation)))
    if (item.joint === 'fixed') continue
    world.multiply(new Matrix4().makeTranslation(...item.pivot.map(n => n * item.scale) as Vec))
    const { driver, amount } = drive(parts, item)
    const d = amount * progress(driver, seconds)
    const axis = new Vector3(...axisVector(item.axis))
    if (item.joint === 'translate') world.multiply(new Matrix4().makeTranslation(axis.multiplyScalar(d)))
    if (item.joint === 'rotate') world.multiply(new Matrix4().makeRotationAxis(axis, MathUtils.degToRad(d)))
  }
  return world
}
export const round = (x: number) => Math.round(x * 1e6) / 1e6
export function angles(q: Quaternion): Vec {
  const e = new Euler().setFromQuaternion(q, 'XYZ')
  return [e.x, e.y, e.z].map(v => round(MathUtils.radToDeg(v))) as Vec
}
export function reparent(parts: Part[], p: Part, parent: string): Part {
  const old = p.parent && parts.find(a => a.id === p.parent)
  const next = parent && parts.find(a => a.id === parent)
  if (next && chain(parts, next, 'parent').includes(p)) throw new Error('不能把部件装到自身或下级部件上。')
  const m = next ? pose(parts, next).invert() : new Matrix4()
  if (old) m.multiply(pose(parts, old))
  m.multiply(new Matrix4().makeTranslation(...p.position)).multiply(new Matrix4().makeRotationFromEuler(degrees(p.rotation)))
  return { ...p, parent, position: new Vector3().setFromMatrixPosition(m).toArray().map(round) as Vec, rotation: angles(new Quaternion().setFromRotationMatrix(m)) }
}
export function branch(parts: Part[], id: string) {
  return parts.filter(item => chain(parts, item, 'parent').some(node => node.id === id))
}
export type NodeInfo = { name: string; pivot: Vec; split: boolean }
export function splitNode(parts: Part[], p: Part, node: NodeInfo) {
  if (p.kind !== 'custom' || !node.split || p.joint !== 'fixed' || !node.name || p.excluded.includes(node.name) || p.excluded.length >= 128)
    throw new Error('只能拆出固定模型内的独立部件，并须保留主体。')
  const detached = createPart('custom', node.pivot.map(v=>round(v*p.scale)) as Vec, {
    name: node.name.slice(0,64), parent: p.id, asset: p.asset, scale:p.scale,
    isolate: node.name, excluded: [...p.excluded],
  })
  const residual = { ...p, moving:'', pivot:[0,0,0] as Vec, excluded:[...p.excluded,node.name] }
  return { parts:[...parts.map(q=>q===p?residual:q),detached], selected:detached.id }
}
export function duplicate(parts: Part[], id: string, count: number, step: Vec) {
  const group = branch(parts, id)
  if (!(count >= 1 && count <= 32 && Number.isInteger(count)) || parts.length + group.length * count > limit)
    throw new Error('复制数量须为 1 至 32，场景总数最多 128 个。')
  const added: Part[] = []
  let selected = id
  for (let n = 1; n <= count; n++) {
    const ids = new Map(group.map(p => [p.id, uid()]))
    for (const p of group) added.push({ ...p, id: ids.get(p.id)!, parent: ids.get(p.parent) ?? p.parent,
      source: ids.get(p.source) ?? p.source, device: '', name: (p.name.slice(0, 56) + ' ' + (n + 1)),
      ...(p.probe ? {probe:{...p.probe,target:ids.get(p.probe.target)??p.probe.target,input:'',analog:'',replace:false}} : {}),
      position: p.id === id ? p.position.map((x, i) => x + step[i]! * n) as Vec : p.position })
    selected = ids.get(id)!
  }
  return { parts: [...parts, ...added], selected }
}
export function removeBranch(parts: Part[], id: string) {
  const drop = new Set(branch(parts, id).map(p => p.id))
  return parts.filter(p => !drop.has(p.id)).map(p => ({
    ...p,...(drop.has(p.source)?{source:'',stroke:drive(parts,p).amount}:{}),
    ...(p.probe&&drop.has(p.probe.target)?{probe:{...p.probe,target:'',items:false}}:{}),
  }))
}
export function compatible(p: Part, d: Device) {
  // Workpieces need the track, not the drive shaft, so a fixed belt section still belongs to its conveyor.
  if (p.joint === 'fixed') return d.kind === 'conveyor' && !!conveyorTrack(p) || d.kind === 'sensor' || d.kind === 'signal' || d.kind === 'doser' || d.kind === 'labeler'
  if (d.kind === 'gripper') return p.kind === 'gripper'
  return ['axis', 'follower', 'cylinder', 'conveyor'].includes(d.kind)
}
