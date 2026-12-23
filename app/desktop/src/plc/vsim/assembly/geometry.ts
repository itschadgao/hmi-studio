import {
  Box3, BoxGeometry, CylinderGeometry, Group, LoadingManager, Mesh, MeshStandardMaterial, Scene, Vector3,
  type Object3D, type Texture,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { axisVector } from '../kernel/sceneTransform.ts'
import type { Device, SceneRole } from '../kernel/model.ts'
import { checkLayout, compatible, conveyorTrack, degrees, drive, matchInstrument, progress, round, type NodeInfo, type Part, type Vec } from './engine.ts'
import { modelUrl } from './files.ts'
import { beltSections, type BeltSection } from './placement.ts'
import { makeSpatial, trialReadings } from './sensing.ts'
import type { PhysicsOptions } from '../kernel/rigid.ts'

const metric = (v: Vec) => new Vector3(...v).multiplyScalar(.001)
export const primitive = (p: Part) => p.kind === 'round' || p.kind === 'box' || p.kind === 'profile'
export function releaseMesh(root: Object3D) {
  root.traverse(obj => {
    if (!(obj instanceof Mesh)) return
    obj.geometry.dispose()
    for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      for (const map of Object.values(m)) if ((map as Texture | null)?.isTexture) (map as Texture).dispose()
      m.dispose()
    }
  })
}

export class Assets {
  private readonly workspaceId: string
  constructor(workspaceId = 'local') { this.workspaceId = workspaceId }
  private cache = new Map<string, Promise<Group>>()
  private abort = new AbortController()
  load(p: Part) {
    const key = p.asset || p.kind
    if (!this.cache.has(key)) {
      const pending = this.read(p).catch(e => { this.cache.delete(key); throw e })
      this.cache.set(key, pending)
    }
    return this.cache.get(key)!
  }
  private async read(p: Part) {
    const response = await fetch(modelUrl(p.kind, p.asset, this.workspaceId), { signal: this.abort.signal })
    if (!response.ok) throw new Error('无法读取模型 ' + p.name)
    const manager = new LoadingManager()
    manager.setURLModifier(url => {
      if (url.startsWith('blob:') || url.startsWith('data:')) return url
      throw new Error('请将模型贴图嵌入 GLB。')
    })
    const { scene } = await new GLTFLoader(manager).parseAsync(await response.arrayBuffer(), '')
    let hasSkin = false
    scene.traverse(node => { if ('isSkinnedMesh' in node) hasSkin = true })
    if (hasSkin) { releaseMesh(scene); throw new Error('请导入拆分为刚性部件的静态 GLB。') }
    return scene
  }
  dispose() {
    this.abort.abort()
    this.abort = new AbortController()
    for (const promise of this.cache.values()) void promise.then(releaseMesh, () => {})
    this.cache.clear()
  }
}

function shape(p: Part) {
  const root = new Group()
  const [x,y,z] = metric(p.size).toArray()
  const mat = new MeshStandardMaterial({ color: p.color, metalness: p.kind === 'profile' ? .58 : .27, roughness: .36 })
  const solid = new Mesh(p.kind === 'round' ? new CylinderGeometry(x / 2, x / 2, y, 48) : new BoxGeometry(x, y, z), mat)
  if (p.kind === 'round') solid.scale.z = z / x
  solid.position.y = y / 2
  root.add(solid)
  if (p.kind === 'profile') {
    const channel = new MeshStandardMaterial({ color: '#2c3844', metalness: .4 })
    for (const sign of [-1,1]) {
      const side = new Mesh(new BoxGeometry(x, y*.17, z*.012), channel)
      side.position.set(0,y/2,sign*z/2)
      const top = new Mesh(new BoxGeometry(x,y*.012,z*.17), channel)
      top.position.set(0,(sign+1)*y/2,0)
      root.add(side,top)
    }
  }
  return root
}
function tag(obj: Object3D, device: string, role: SceneRole, opts: object = {}) {
  obj.userData = { hmi_device: device, hmi_role: role, ...opts }
}
const smallItem = { length: .04, side: .04 }
/** The box drawn for a workpiece, in metres. Its length is the configured one, the shortest when belts differ. */
function workpiece(sections: Map<string, BeltSection>, parts: Part[], devices: Device[]) {
  const used = new Set(parts.filter(p => sections.has(p.id)).map(p => p.device))
  const lengths = devices.flatMap(d => d.kind === 'conveyor' && used.has(d.id) && d.params.partLength ? [d.params.partLength / 1000] : [])
  if (!lengths.length) return smallItem
  const length = Math.min(...lengths)
  return { length, side: Math.min(length, .2) }
}
function setup(p: Part, parts: Part[], original: Group, devices: Device[], section?: BeltSection, item = smallItem) {
  const base = new Group(), joint = new Group(), other = new Group()
  const label = p.name.replace(/[^a-zA-Z0-9_\u3400-\u9fff-]/g,'_') + '_' + p.id
  base.name = label + '_Base'
  joint.name = label + '_Joint'
  other.name = label + '_Mirror'
  const names: NodeInfo[] = []
  let model = original.clone(true)
  if (p.kind === 'custom') {
    const excluded = new Set(p.excluded)
    const remove: Object3D[] = []
    model.traverse(node=>{
      if (excluded.has(node.name) || node.userData.hmi_hidden && node.userData.hmi_role === 'zone') remove.push(node)
    })
    remove.forEach(node=>node.removeFromParent())
    if (p.isolate) {
      const target = model.getObjectByName(p.isolate)
      if (!target) throw new Error('找不到已拆出的节点 ' + p.isolate)
      model = new Group()
      model.attach(target)
      target.position.set(0,0,0)
    }
    model.updateMatrixWorld(true)
    let total = 0
    const counts = new Map<Object3D,number>()
    model.traverse(o=>{
      if (!(o instanceof Mesh)) return
      total++
      for (let node: Object3D | null = o; node; node=node.parent) counts.set(node,(counts.get(node)??0)+1)
    })
    if (!total) throw new Error('模型中没有可用的静态网格。')
    model.traverse(o=>{
      if (o!==model && o.name && counts.has(o)) names.push({
        name:o.name, pivot:o.getWorldPosition(new Vector3()).multiplyScalar(1000).toArray().map(round) as Vec, split:counts.get(o)! < total,
      })
    })
  }
  model.scale.multiplyScalar(p.scale)
  const selected = p.moving ? model.getObjectByName(p.moving) : model
  if (p.joint !== 'fixed' && !selected) throw new Error('模型“' + p.name + '”没有指定的运动节点。')
  const mirror = p.kind === 'gripper' ? model.getObjectByName('Opposite') : null
  let n = 0
  model.traverse(o => {
    o.name = p.id + '_Mesh_' + n++
    o.userData = {}
    if (o instanceof Mesh) { o.castShadow = true; o.receiveShadow = true }
  })
  base.add(model, joint, other)
  if (p.joint !== 'fixed') {
    joint.position.copy(metric(p.pivot)).multiplyScalar(p.scale)
    if (selected) joint.attach(selected)
    if (mirror && selected !== model && selected !== mirror) {
      other.position.copy(joint.position)
      other.position.x *= -1
      other.attach(mirror)
    }
  }
  const { amount, driver } = drive(parts, p)
  const axis = new Vector3(...axisVector(p.axis))
  const rest = joint.position.clone(), reverse = other.position.clone()
  function move(seconds: number) {
    const value = amount * progress(driver, seconds)
    if (p.joint === 'translate') {
      joint.position.copy(rest).addScaledVector(axis, value / 1000)
      other.position.copy(reverse).addScaledVector(axis, -value / 1000)
    } else if (p.joint === 'rotate') {
      joint.quaternion.setFromAxisAngle(axis, value * Math.PI / 180)
      other.quaternion.setFromAxisAngle(axis, -value * Math.PI / 180)
    }
  }
  const device = devices.find(d => d.id === driver.device)
  const mapped = device && compatible(driver, device) ? device : null
  if (mapped) {
    const id = mapped.id
    const role = mapped.kind === 'axis' || mapped.kind === 'follower' ? 'carriage' : mapped.kind === 'gripper' ? 'finger_l'
      : mapped.kind === 'conveyor' ? 'belt' : 'rod'
    const stroke = p.joint === 'rotate' ? amount : amount / 1000
    const spec = { hmi_axis: p.axis, hmi_motion: p.joint, hmi_stroke: stroke }
    if (p.joint === 'fixed') tag(base, id, mapped.kind === 'sensor' || mapped.kind === 'signal' ? 'sensor' : 'body')
    else if (stroke !== 0) {
      tag(joint, id, role, spec)
      if (other.children.length) tag(other, id, role === 'finger_l' ? 'finger_r' : role, { ...spec, hmi_stroke: -stroke })
      if (mapped.kind === 'gripper' && driver === p) {
        const attach = new Group()
        attach.name = p.id + '_Attach'
        attach.position.y = .01 * p.scale
        tag(attach, id, 'attach')
        base.add(attach)
      }
    }
    const track = conveyorTrack(p)
    if (mapped.kind === 'conveyor' && section && track) {
      for (const i of [0, 1]) {
        const path = new Group()
        path.name = p.id + '_path_' + String(2*section.index + i).padStart(3, '0')
        // Half the height of the workpiece template, which rides on the belt.
        path.position.set((i ? .5 : -.5)*track.span,track.surface+item.side/2,0)
        tag(path, id, 'path')
        base.add(path)
      }
    }
  }
  const zones: Mesh[] = []
  const shapes: {node:string;min:Vec;max:Vec}[] = []
  if (!p.probe && (p.rigid&&p.rigid.mode!=='grip'||parts.some(item=>item.probe&&(item.probe.target===p.id||item.probe.target==='*')))) {
    base.updateMatrixWorld(true)
    for(const target of p.joint==='fixed' ? [base] : other.children.length ? [joint,other] : [joint]) {
      const bounds = new Box3().setFromObject(target)
      if(bounds.isEmpty()) continue
      const local = bounds.translate(target.position.clone().negate())
      const min=local.min.toArray(), max=local.max.toArray()
      for(const i of [0,1,2] as const) if(max[i]===min[i]) max[i]+=.0001
      shapes.push({ node:target.name, min,max })
    }
  }
  if (p.zone) {
    for (const target of p.joint === 'fixed' ? [base] : other.children.length ? [joint, other] : [joint]) {
      base.updateMatrixWorld(true)
      const bounds = new Box3().setFromObject(target)
      if (bounds.isEmpty()) continue
      const length = bounds.getSize(new Vector3())
      const zone = new Mesh(new BoxGeometry(Math.max(.0001,length.x),Math.max(.0001,length.y),Math.max(.0001,length.z)))
      zone.position.copy(target.worldToLocal(bounds.getCenter(new Vector3())))
      zone.name = label + '_Zone' + zones.length
      tag(zone, mapped?.id ?? '', 'zone', { hmi_hidden: true })
      zone.visible = false
      target.add(zone)
      zones.push(zone)
    }
  }
  base.position.copy(metric(p.position))
  base.rotation.copy(degrees(p.rotation))
  function dispose() {
    if (primitive(p)) releaseMesh(original)
    zones.forEach(releaseMesh)
  }
  return { base, joint, other, move, names, dispose, shapes }
}
export type Rig = ReturnType<typeof setup>
export async function assemble(parts: Part[], assets: Assets, devices: Device[],options?:PhysicsOptions) {
  checkLayout(parts)
  const models = await Promise.all(parts.map(p => primitive(p) ? null : assets.load(matchInstrument(p))))
  const scene = new Scene()
  const rigs = new Map<string, Rig>()
  function dispose() { rigs.forEach(r => r.dispose()) }
  try {
    const sections = beltSections(parts), item = workpiece(sections, parts, devices)
    parts.forEach((p, i) => rigs.set(p.id, setup(p, parts, models[i] ?? shape(p), devices, sections.get(p.id), item)))
    parts.forEach(p => (p.parent ? rigs.get(p.parent)!.joint : scene).add(rigs.get(p.id)!.base))
    const spatial=makeSpatial(parts,rigs,options,sections,item)
    const trial=spatial ? trialReadings(parts,rigs,spatial,devices) : null
    return { scene, rigs, dispose, spatial, trial, item }
  } catch (error) { dispose(); throw error }
}
export type AssemblyView = Awaited<ReturnType<typeof assemble>>
export async function exportGLB(parts: Part[], assets: Assets, devices: Device[], origin?:string,options?:PhysicsOptions) {
  if (!parts.length) throw new Error('请先添加部件。')
  const drawing = await assemble(parts, assets, devices,options)
  let template:Mesh|undefined
  try {
    // Preserve the design reference even when the station has no probes or rigid bodies.
    if (origin && /^[a-f0-9]{12}$/.test(origin)) drawing.scene.userData.studioAssembly = origin
    if(drawing.spatial) drawing.scene.userData.studioSpatial={...drawing.spatial,origin}
    // Without a template the viewer has nothing to draw for the workpieces on a belt.
    if(parts.some(p=>conveyorTrack(p)&&devices.some(d=>d.kind==='conveyor'&&d.id===p.device))) {
      template=new Mesh(new BoxGeometry(drawing.item.length,drawing.item.side,drawing.item.side),new MeshStandardMaterial({color:'#dc9942'}))
      template.name='Studio_Workpiece'
      template.userData={hmi_role:'part_template',hmi_hidden:true}
      drawing.scene.add(template)
    }
    const bytes = await new GLTFExporter().parseAsync(drawing.scene, { binary: true, onlyVisible: false, trs: true, maxTextureSize: 2048 })
    if (!(bytes instanceof ArrayBuffer)) throw new Error('GLB 生成失败。')
    return new Blob([bytes], { type: 'model/gltf-binary' })
  } finally { if(template)releaseMesh(template);drawing.dispose() }
}
