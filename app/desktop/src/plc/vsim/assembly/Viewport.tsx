import { useEffect, useRef, useState } from 'react'
import {
  AgXToneMapping, Box3, Box3Helper, Color, DirectionalLight, GridHelper, HemisphereLight, LineBasicMaterial,
  Mesh, PerspectiveCamera, Plane, PlaneGeometry, PMREMGenerator, Raycaster, Scene, ShadowMaterial, Vector2,
  Vector3, WebGLRenderer, type Object3D,
} from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import type { Device } from '../kernel/model.ts'
import type { Reading } from '../kernel/spatial.ts'
import { ProbeVisuals } from '../scene/ProbeVisuals.ts'
import { length, type BodyPose, type PhysicsOptions } from '../kernel/rigid.ts'
import { trialData } from './rigidTrial.ts'
import { angles, round, type Kind, type NodeInfo, type Part, type Vec } from './engine.ts'
import { assemble, type Assets, type AssemblyView } from './geometry.ts'
import styles from './Assembly.module.css'

export type Tool = 'translate' | 'rotate' | 'view'
export type CameraView = 'all' | 'top' | 'front' | 'side' | 'focus'
interface Props {
  assets: Assets; parts: Part[]; devices: Device[]; selected: string; tool: Tool; snap: number
  time: number; playing: boolean; blocked: boolean; grid: boolean; camera: { view: CameraView }
  select(id: string): void; edit(patch: Partial<Part>): void; drop(kind: Kind, position: Vec): void
  loaded(names: Map<string, NodeInfo[]>): void
  physics:PhysicsOptions
}

function viewport(canvas: HTMLCanvasElement, latest: () => Props, show:(readings:Reading[])=>void,
  display:(poses:BodyPose[])=>void, fail:(text:string)=>void) {
  const gl = new WebGLRenderer({ canvas, antialias: true, alpha: true })
  gl.shadowMap.enabled = true
  gl.shadowMap.autoUpdate = false
  gl.toneMapping = AgXToneMapping
  const scene = new Scene()
  const probes=new ProbeVisuals()
  scene.add(probes.root)
  const capture=new Box3Helper(new Box3(),new Color('#08be98'))
  ;(capture.material as LineBasicMaterial).depthTest=false
  capture.visible=false
  capture.renderOrder=6
  scene.add(capture)
  const camera = new PerspectiveCamera(36, 1, .001, 500)
  camera.position.set(1.2, .9, 1.65)
  const orbit = new OrbitControls(camera, canvas)
  orbit.minDistance = .025
  orbit.maxDistance = 5000
  const gizmo = new TransformControls(camera, canvas)
  gizmo.setSize(.69)
  const grid = new GridHelper(4, 80, '#8596a9', '#96a2ab')
  grid.position.y = -.001
  grid.material.transparent = true
  grid.material.opacity = .32
  const floor = new Mesh(new PlaneGeometry(8, 8), new ShadowMaterial({ opacity: .21 }))
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -.0007
  floor.receiveShadow = true
  const sun = new DirectionalLight(0xfff9ef, 2.5)
  sun.castShadow = true
  sun.shadow.mapSize.set(1536,1536)
  sun.shadow.bias = -.0002
  const fill = new DirectionalLight(0xdceafa, 1.2)
  fill.position.set(2,2,4)
  const selection = new Box3Helper(new Box3(), new Color('#268aff'))
  ;(selection.material as LineBasicMaterial).depthTest = false
  selection.renderOrder = 5
  selection.visible = false
  scene.add(gizmo.getHelper(), grid, floor, selection, sun, sun.target, fill, new HemisphereLight(0xffffff,0xc1cbd7,.6))
  const pmrem = new PMREMGenerator(gl)
  const room = new RoomEnvironment()
  const env = gl.extensions.has('EXT_color_buffer_float') ? pmrem.fromScene(room, 0, .1, 100, { size: 128 }) : null
  scene.environment = env?.texture ?? null
  scene.environmentIntensity = .7
  room.dispose(); pmrem.dispose()

  let current: AssemblyView | undefined, frame = 0, alive = true
  const pointer = new Vector2(), ray = new Raycaster(), floorPlane = new Plane(new Vector3(0,1,0),0)
  function pointerAt(x: number, y: number) {
    const b = canvas.getBoundingClientRect()
    pointer.set((x-b.left)*2/b.width-1, 1-(y-b.top)*2/b.height)
    ray.setFromCamera(pointer, camera)
  }
  let bounds = new Box3()
  // Frame the full trial rather than clipping an extended rod at the end of its stroke.
  function envelope(value: AssemblyView) {
    const result = new Box3()
    if (value.rigs.size) {
      const end = Math.max(0,...latest().parts.filter(p=>p.joint!=='fixed'&&!p.source).map(p=>p.delay+p.duration))
      for (let i=0;i<=(end ? 12 : 0);i++) {
        value.rigs.forEach(item=>item.move(end*i/12))
        result.expandByObject(value.scene)
      }
      value.rigs.forEach(item=>item.move(latest().time))
      if(value.spatial?.physics?.floor&&!result.isEmpty())result.min.y=Math.min(0,result.min.y)
    }
    return result.isEmpty() ? new Box3(new Vector3(-.45,0,-.35), new Vector3(.45,.2,.35)) : result
  }
  function light() {
    const b = bounds, size = Math.max(.3, b.getSize(new Vector3()).length())
    const center = b.getCenter(new Vector3())
    sun.target.position.copy(center)
    sun.position.copy(center).addScaledVector(new Vector3(-1.2,2,1.2), size)
    Object.assign(sun.shadow.camera, { left: -size, right: size, top: size, bottom: -size, near: size*.1, far: size*6 })
    sun.shadow.camera.updateProjectionMatrix()
    sun.shadow.normalBias = .0008*size
    floor.position.set(center.x, Math.min(0,b.min.y)-.0007, center.z)
    floor.scale.setScalar(Math.max(1,size))
  }
  let width = 0, height = 0, pixelRatio = 0, resizePending = false
  function request(shadows = true) {
    if (!alive) return
    if (shadows) gl.shadowMap.needsUpdate = true
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0
      const p = latest()
      const obj = current?.rigs.get(p.selected)?.base
      selection.visible = !!obj && !p.playing && !gizmo.dragging
      if (obj && selection.visible) {
        obj.updateWorldMatrix(true, false)
        selection.box.setFromObject(obj)
      }
      // Resizing clears the back buffer. Always replace it in this same frame.
      if (resizePending) {
        gl.setDrawingBufferSize(width, height, pixelRatio)
        resizePending = false
      }
      gl.render(scene, camera)
    })
  }
  function fit(view: CameraView) {
    const obj = view === 'focus' ? current?.rigs.get(latest().selected)?.base : null
    obj?.updateWorldMatrix(true, false)
    const b = obj ? new Box3().setFromObject(obj) : bounds
    const radius = Math.max(.025,b.getSize(new Vector3()).length()/2)
    const dist = radius * 1.08 / Math.sin(Math.atan(Math.tan(camera.fov * Math.PI / 360)*Math.min(1,camera.aspect)))
    const line = view === 'front' ? new Vector3(0,0,1) : view === 'side' ? new Vector3(1,0,0)
      : view === 'top' ? new Vector3(0,1,.00001) : new Vector3(.7,.77,1.15)
    b.getCenter(orbit.target)
    camera.position.copy(orbit.target).addScaledVector(line.normalize(), dist)
    camera.near = Math.max(.0001,dist/5000)
    camera.far = Math.max(1000,dist*15)
    camera.updateProjectionMatrix()
    orbit.update()
    request()
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    if (!w || !h || (w === width && h === height && dpr === pixelRatio)) return
    width = w; height = h; pixelRatio = dpr; resizePending = true
    camera.aspect=w/h; camera.updateProjectionMatrix()
    request(false)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  window.addEventListener('resize', resize)
  resize()
  let worker:Worker|undefined,requested=-1
  function preview(p:Props) {
    const spatial=current?.spatial
    if(!current||!spatial?.physics?.bodies.some(b=>b.mode==='dynamic'))return
    const step=Math.round(p.time*100)
    if(step===requested)return
    requested=step
    if(step===0) {
      for(const body of spatial.physics.bodies)if(body.mode==='dynamic'){
        const rest=spatial.links.find(l=>l.node===body.node)!
        const base=current.rigs.get(body.id)!.base
        base.position.fromArray(rest.position);base.quaternion.fromArray(rest.rotation)
      }
      display([])
      return
    }
    if(!worker) {
      const w=worker=new Worker(new URL('./rigidTrial.worker.ts',import.meta.url),{type:'module'})
      w.onerror=()=>{if(worker===w)fail('物理试动工作线程未能启动。')}
      w.onmessage=(event:MessageEvent<{frame:number;poses:BodyPose[];error?:string}>)=>{
        if(!alive||worker!==w||!current)return
        if(event.data.error){fail(event.data.error);return}
        if(!requested||event.data.frame!==requested&&!latest().playing)return
        for(const body of event.data.poses) {
          const base=current.rigs.get(body.id)!.base
          base.position.fromArray(body.position);base.quaternion.fromArray(body.rotation)
        }
        display(event.data.poses)
        sample();request()
      }
      w.postMessage(trialData(spatial,current.rigs,p.parts,p.devices))
    }
    worker.postMessage(step)
  }
  function sample() {
    const g=current?.spatial?.physics?.grips.find(item=>item.id===latest().selected)
    capture.visible=!!g
    if(g){
      const base=current!.rigs.get(g.id)!.base
      base.updateWorldMatrix(true,false)
      capture.box.setFromCenterAndSize(new Vector3(...g.offset).applyMatrix4(base.matrixWorld),new Vector3(...g.reach))
      base.getWorldQuaternion(capture.quaternion)
    }
    const readings=current?.trial?.(latest().time)??[]
    probes.update(readings)
    show(readings)
  }
  function refresh() {
    const p = latest()
    grid.visible = p.grid
    const rig = current?.rigs.get(p.selected)
    if (rig && p.tool !== 'view' && !p.playing && !p.time && !p.blocked) {
      gizmo.setMode(p.tool)
      gizmo.setTranslationSnap(p.snap ? p.snap/1000 : null)
      gizmo.setRotationSnap(p.snap ? Math.PI/12 : null)
      gizmo.attach(rig.base)
    } else gizmo.detach()
    current?.rigs.forEach(item => item.move(p.time))
    preview(p)
    sample()
    request()
  }
  let down: Vector2 | null = null
  gizmo.addEventListener('dragging-changed', e => {
    orbit.enabled = !e.value
    down = null
    const o = gizmo.object
    if (!e.value && o && current?.rigs.get(latest().selected)?.base === o) {
      latest().edit({ position: o.position.toArray().map(x => round(x*1000)) as Vec, rotation: angles(o.quaternion) })
    }
    request()
  })
  gizmo.addEventListener('change', () => request())
  gizmo.addEventListener('objectChange',sample)
  orbit.addEventListener('change', () => request(false))
  const begin = (e: PointerEvent) => {
    down = !gizmo.dragging && e.button === 0 ? new Vector2(e.clientX,e.clientY) : null
  }
  const finish = (e: PointerEvent) => {
    if (!current || !down || down.distanceTo(new Vector2(e.clientX,e.clientY)) > 4 || latest().blocked) return
    down = null
    pointerAt(e.clientX,e.clientY)
    const hit = ray.intersectObject(current.scene,true).find(i => i.object.visible && i.object instanceof Mesh)
    let node: Object3D | null = hit?.object ?? null
    while (node) {
      for (const [id,rig] of current.rigs) if (rig.base === node) { latest().select(id); return }
      node = node.parent
    }
    latest().select('')
  }
  canvas.addEventListener('pointerdown',begin)
  canvas.addEventListener('pointerup',finish)
  const focus = () => fit('focus')
  canvas.addEventListener('dblclick',focus)
  let first = true
  return {
    refresh, fit,
    replace(value: AssemblyView) {
      worker?.terminate();worker=undefined;requested=-1;display([])
      const wasEmpty = !current?.rigs.size
      if (current) { scene.remove(current.scene); current.dispose() }
      current = value
      scene.add(value.scene)
      bounds = envelope(value)
      light(); refresh()
      if (first || wasEmpty) fit('all')
      first = false
    },
    locate(x: number,y: number): Vec {
      pointerAt(x,y)
      const pos = ray.ray.intersectPlane(floorPlane,new Vector3())
      const snap = latest().snap || 1
      if (!pos || pos.length()>100) return [0,0,0]
      return pos.toArray().map(v=>Math.round(v*1000/snap)*snap) as Vec
    },
    dispose() {
      alive=false; cancelAnimationFrame(frame); observer.disconnect()
      window.removeEventListener('resize', resize)
      canvas.removeEventListener('pointerdown',begin); canvas.removeEventListener('pointerup',finish)
      canvas.removeEventListener('dblclick',focus)
      worker?.terminate(); capture.dispose()
      current?.dispose(); probes.dispose(); gizmo.dispose(); orbit.dispose(); selection.dispose(); grid.dispose()
      floor.geometry.dispose(); floor.material.dispose(); sun.shadow.dispose(); env?.dispose(); gl.dispose()
    },
  }
}

export default function Viewport(props: Props) {
  const canvas = useRef<HTMLCanvasElement>(null), stage = useRef<ReturnType<typeof viewport> | null>(null)
  const latest = useRef(props)
  latest.current = props
  const [error,setError] = useState(''), [loading,setLoading] = useState(true)
  const [readings,show]=useState<Reading[]>([])
  const [poses,display]=useState<BodyPose[]>([])
  const [folded,fold]=useState(false)
  useEffect(() => {
    try { stage.current=viewport(canvas.current!,()=>latest.current,show,display,setError) }
    catch { setError('无法创建 WebGL 2 视口，请检查显卡与驱动。') }
    return () => { stage.current?.dispose(); stage.current=null }
  }, [])
  useEffect(() => {
    let live=true
    if (!stage.current) return
    setLoading(true); setError('')
    void assemble(props.parts, props.assets, props.devices,props.physics).then(value=>{
      if (!live) { value.dispose(); return }
      stage.current?.replace(value)
      latest.current.loaded(new Map([...value.rigs].map(([k,v])=>[k,v.names])))
      setLoading(false)
    }).catch(e=>{ if (live) { setLoading(false); setError(e.message || '模型加载失败') } })
    return ()=>{ live=false }
  }, [props.parts, props.assets, props.devices, props.physics])
  useEffect(()=>stage.current?.refresh(),[props.time,props.playing,props.selected,props.tool,props.snap,props.grid,props.blocked])
  useEffect(()=>stage.current?.fit(props.camera.view),[props.camera])
  return <div className={styles.viewport} onDragOver={e=>e.preventDefault()} onDrop={e=>{
    e.preventDefault()
    const kind=e.dataTransfer.getData('application/x-hmi-part')
    if (kind && stage.current && !props.blocked) props.drop(kind as Kind,stage.current.locate(e.clientX,e.clientY))
  }}>
    <canvas aria-label="三维装配视口" ref={canvas} />
    {!!(readings.length+poses.length)&&!error&&<div className={styles.probes} aria-label="试动检测">
      <button aria-expanded={!folded} onClick={()=>fold(!folded)}>{poses.length?'物理试动':'原始检测'} · {readings.length+poses.length} <span>{folded?'展开':'收起'}</span></button>
      {!folded&&poses.map(b=><button key={b.id} data-hit={!!b.heldBy||!!b.contacts.length} aria-pressed={props.selected===b.id}
        onClick={()=>props.select(b.id)} title={b.name+' · '+(b.heldBy||b.contacts.join('、')||'自由运动')+' · '+(length(b.velocity)*1000).toFixed(1)+' mm/s'}>
        <span>{b.name}</span><b>{b.heldBy?'夹持':b.contacts.length?'接触':b.velocity[1]<-.001?'下落':'自由'} · {+(b.center[1]*1000).toFixed(1)} mm</b>
      </button>)}
      {!folded&&readings.map(r=><button key={r.id} title={r.hit||r.name} data-hit={r.raw} aria-pressed={props.selected===r.id} onClick={()=>props.select(r.id)}>
        <span>{r.name}</span><b>{r.kind==='encoder'||r.hit||r.kind==='weight'?+r.value.toFixed(2)+' '+r.unit:'未命中'}</b>
      </button>)}
    </div>}
    {error ? <p role="alert">{error}</p> : loading ? <span className={styles.loading}>读取模型…</span> : null}
  </div>
}
