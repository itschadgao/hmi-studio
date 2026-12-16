import { Component, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Canvas, useFrame, useStore, useThree, type ThreeEvent } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import {
  AgXToneMapping, Box3, Box3Helper, Color, Group, LineBasicMaterial, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  PerspectiveCamera, Quaternion, SRGBColorSpace, Vector3,
  type Material, type Object3D, type Texture,
} from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { keyOf, type Binding, type CameraPose, type Collision, type Device, type RunIssue, type ScenePlacement } from '../kernel/model.ts'
import { clonePart, showPart, type PartVisual } from './partAppearance.ts'
import { activeSensors, createPartPoses, createRig, type RigNode, type Transform } from './poses.ts'
import { SceneLighting } from './SceneLighting.tsx'
import type { SceneFrame, SceneInfo } from './types.ts'
import { ProbeVisuals } from './ProbeVisuals.ts'
import type { SceneQuality } from './webgl.ts'
import styles from './Scene.module.css'

export interface Selection { device: string; node?: string }
export interface CameraCommand { number: number; selection?: Selection; collision?: Collision }
export interface ViewportProps {
  url: string; info: SceneInfo | undefined; bindings: Binding[]; devices: Device[]
  frame: SceneFrame; placements: ScenePlacement[]; camera: CameraPose | undefined; command: CameraCommand | null
  selection: Selection | null; problem: RunIssue | null; select(selection: Selection | null): void; focus(selection: Selection): void
  cameraReader: { current: (() => CameraPose) | null }; ready(ready: boolean): void
  collisions: readonly Collision[]; quality: SceneQuality; playing: boolean
  ground?:boolean
}

interface Model {
  root: Group
  nodes: Map<number, Object3D>
  parts: Map<string, PartVisual>
  rig: RigNode[]
  names: Map<number, string>
  materials: Map<number, Mesh['material']>
  template: Object3D | undefined
  templateBasis: { rotation: Quaternion; scale: Vector3; length?: number }
  bounds: Box3
  grid: { size: number; y: number; x: number; z: number }
}

function prepareModel(gltf: GLTF, info: SceneInfo | undefined,ground=false): Model {
  const root = gltf.scene
  const tags = new Map(info?.nodes.map(node => [node.name, node]))
  const nodes = new Map<number, Object3D>()
  const names = new Map<number, string>()
  const materials = new Map<number, Mesh['material']>()
  const rig: RigNode[] = []
  let template: Object3D | undefined
  root.traverse(object => {
    const index = gltf.parser.associations.get(object)?.nodes
    const name: string | undefined = index === undefined ? undefined : gltf.parser.json.nodes[index]?.name
    const tag = name ? tags.get(name) : undefined
    if (name) names.set(object.id, name)
    if (tag?.role === 'part_template') template = object
    if (tag?.hidden || tag?.role === 'part_template') object.visible = false
    if (object instanceof Mesh) {
      materials.set(object.id, object.material)
      object.castShadow = true
      object.receiveShadow = true
    }
    nodes.set(object.id, object)
    rig.push({ id: object.id, parent: object.parent?.id ?? null, ...(name ? { name } : {}),
      ...(object.userData.hmi_strip === true || object.userData.hmi_strip === 1 ? { strip: true } : {}),
      rest: { position: object.position.clone(), rotation: object.quaternion.clone(), scale: object.scale.clone() } })
  })
  root.updateMatrixWorld(true)
  const rotation = template?.getWorldQuaternion(new Quaternion()) ?? new Quaternion()
  const scale = template?.getWorldScale(new Vector3()) ?? new Vector3(1, 1, 1)
  const box = sceneBounds(root)
  if(ground&&!box.isEmpty())box.min.y=Math.min(box.min.y,0)
  const center = box.getCenter(new Vector3()), span = box.getSize(new Vector3())
  const length = (template as Object3D | undefined)?.userData.hmi_length
  return { root, nodes, rig, names, materials, template, parts: new Map(), bounds: box,
    templateBasis: { rotation, scale, ...(typeof length === 'number' && Number.isFinite(length) && length > 0 ? { length } : {}) },
    grid: { size: Math.max(span.x, span.z, 0.1) * 2.3, y: box.isEmpty() ? 0 : box.min.y - .002, x: center.x, z: center.z } }
}

function disposeScene(root: Group) {
  const materials = new Set<Material>(), textures = new Set<Texture>()
  root.traverse(object => {
    if (!(object instanceof Mesh)) return
    object.geometry.dispose()
    for (const material of ([] as Material[]).concat(object.material)) {
      materials.add(material)
      for (const value of Object.values(material)) {
        if (value?.isTexture) textures.add(value)
      }
    }
  })
  for (const material of materials) material.dispose()
  for (const texture of textures) {
    const source = texture.source.data
    if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) source.close()
    texture.dispose()
  }
}

function walkVisible(node: Object3D, visit: (node: Object3D) => void) {
  if (!node.visible) return
  visit(node)
  for (const child of node.children) walkVisible(child, visit)
}

function sceneBounds(root: Object3D, include: (node: Object3D) => boolean = () => true): Box3 {
  const result = new Box3()
  walkVisible(root, object => {
    if (!(object instanceof Mesh) || !include(object)) return
    const geometry = object.geometry
    if (!geometry.boundingBox) geometry.computeBoundingBox()
    if (geometry.boundingBox) result.union(geometry.boundingBox.clone().applyMatrix4(object.matrixWorld))
  })
  return result
}

function usePalette() {
  const read = () => {
    const body = getComputedStyle(document.body)
    return {
      accent: body.getPropertyValue('--studio-specific-hmi-accent').trim(),
      danger: body.getPropertyValue('--studio-specific-hmi-danger').trim(),
      grid: body.getPropertyValue('--studio-alias-border-l4').trim().replace(/^rgba\((.*),\s*[\d.]+\)$/, 'rgb($1)'),
    }
  }
  const [palette, update] = useState(read)
  useEffect(() => {
    const observer = new MutationObserver(() => update(read()))
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-studio-dark-theme'] })
    return () => observer.disconnect()
  }, [])
  return palette
}

function selectionFor(object: Object3D, model: Model, bindings: ReadonlyMap<string, Binding>): Selection | null {
  let current: Object3D | null = object
  while (current) {
    const name = model.names.get(current.id)
    const binding = name ? bindings.get(name) : undefined
    if (binding) return { device: binding.device, node: binding.node }
    current = current.parent
  }
  return null
}

interface LitMesh { mesh: Mesh; original: Mesh['material']; active: Material[] }

function useSensorMeshes(model: Model, bindings: ReadonlyMap<string, Binding>, accent: string) {
  return useMemo(() => {
    const candidates = new Map<string, Mesh[]>()
    walkVisible(model.root, object => {
      if (!(object instanceof Mesh) || !model.materials.has(object.id)) return
      const selection = selectionFor(object, model, bindings)
      if (!selection?.node || bindings.get(selection.node)?.role !== 'sensor') return
      const meshes = candidates.get(selection.node) ?? []
      meshes.push(object)
      candidates.set(selection.node, meshes)
    })
    const sensors = new Map<string, LitMesh[]>()
    for (const [name, meshes] of candidates) {
      const indicators = meshes.filter(mesh => mesh.userData.sensor_indicator === true)
      sensors.set(name, (indicators.length ? indicators : meshes).map(mesh => {
        const original = model.materials.get(mesh.id)!
        const active = ([] as Material[]).concat(original).map(material => {
          if (material instanceof MeshStandardMaterial) {
            const copy = material.clone()
            copy.emissive.set(indicators.length ? '#3fea8e' : accent)
            copy.emissiveIntensity = indicators.length ? 1.55 : 2
            return copy
          }
          return new MeshBasicMaterial({ color: accent, side: material.side, toneMapped: false })
        })
        return { mesh, original, active }
      }))
    }
    return sensors
  }, [model, bindings, accent])
}

interface Motion { object: Object3D; from: Transform; to: Transform }

function applyTransform(object: Object3D, transform: Transform, motions?: Motion[]) {
  if (motions && (!object.position.equals(transform.position) || !object.quaternion.equals(transform.rotation)
    || !object.scale.equals(transform.scale))) {
    motions.push({ object, from: { position: object.position.clone(), rotation: object.quaternion.clone(), scale: object.scale.clone() },
      to: transform })
    return
  }
  object.position.copy(transform.position)
  object.quaternion.copy(transform.rotation)
  object.scale.copy(transform.scale)
}

function Stage({ model, bindings, devices, frame, placements, selection, problem, camera, command, select, focus,
  cameraReader, ready, collisions, quality, playing, ground }: Omit<ViewportProps, 'url' | 'info'> & { model: Model }) {
  const store = useStore()
  // Fiber has already resized the buffer and updated the camera. Draw before the
  // browser can present the cleared canvas, without advancing the simulation.
  useLayoutEffect(() => store.subscribe((state, previous) => {
    const { width, height } = state.size
    if (width <= 0 || height <= 0 || !state.internal.active) return
    if (width !== previous.size.width || height !== previous.size.height || state.viewport.dpr !== previous.viewport.dpr) {
      state.gl.render(state.scene, state.camera)
    }
  }), [store])
  const invalidate = useThree(state => state.invalidate)
  const shadowMap = useThree(state => state.gl.shadowMap)
  const view = useThree(state => state.camera) as PerspectiveCamera
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const { accent, danger, grid } = usePalette()
  const names = useMemo(() => new Map(bindings.map(binding => [binding.node, binding])), [bindings])
  const sceneNodes = useMemo(() => new Map([...model.names].map(([id, name]) => [name, model.nodes.get(id)!])), [model])
  const rig = useMemo(() => createRig(model.rig, bindings, devices), [model.rig, bindings, devices])
  const partPoses = useMemo(() => createPartPoses(rig, model.templateBasis, placements), [rig, model.templateBasis, placements])
  const sensors = useSensorMeshes(model, names, accent)
  const target = useRef<{ position: Vector3; target: Vector3 } | null>(null)
  const initialCamera = useRef(camera)
  const lastCommand = useRef<number>(0)
  const lastSample = useRef<{ t: number; time: number; playing: boolean } | null>(null)
  const motion = useRef<{ started: number; duration: number; entries: Motion[] } | null>(null)
  const bounds = useMemo(() => new Box3(), [])
  const outline = useMemo(() => {
    const helper = new Box3Helper(bounds, new Color())
    helper.renderOrder = 2
    if (helper.material instanceof LineBasicMaterial) {
      helper.material.depthTest = false
      helper.material.toneMapped = false
    }
    return helper
  }, [bounds])
  const collisionMaterial = useMemo(() => new MeshBasicMaterial({ color: danger, toneMapped: false }), [danger])
  const defectMaterial = useMemo(() => new MeshStandardMaterial({ color: '#bb432e', roughness: .47 }), [])
  const redMeshes = useRef(new Set<Mesh>())
  const zoneOutlines = useRef(new Map<string, Box3Helper>())
  const collisionHelpers = useMemo(() => new Group(), [])
  const probes = useMemo(() => new ProbeVisuals(), [])
  useEffect(() => () => probes.dispose(), [probes])
  useLayoutEffect(() => {
    probes.update(frame.readings??[])
    invalidate()
  },[probes,frame.readings,invalidate])

  useEffect(() => () => outline.dispose(), [outline])
  useEffect(() => () => defectMaterial.dispose(), [defectMaterial])
  useLayoutEffect(() => () => {
    for (const mesh of redMeshes.current) mesh.material = model.materials.get(mesh.id)!
    redMeshes.current.clear()
    collisionMaterial.dispose()
  }, [model, collisionMaterial])
  useEffect(() => () => {
    for (const helper of zoneOutlines.current.values()) helper.dispose()
    zoneOutlines.current.clear()
    collisionHelpers.clear()
  }, [collisionHelpers])
  useLayoutEffect(() => () => {
    for (const meshes of sensors.values()) {
      for (const { mesh, original, active } of meshes) {
        mesh.material = original
        for (const material of active) material.dispose()
      }
    }
  }, [sensors])
  useLayoutEffect(() => () => {
    for (const part of model.parts.values()) part.object.removeFromParent()
    model.parts.clear()
  }, [model])

  function boundsFor(chosen?: Selection) {
    return sceneBounds(model.root, object => {
      if (!chosen) return true
      const selected = selectionFor(object, model, names)
      return !!selected && keyOf(selected.device) === keyOf(chosen.device) && (!chosen.node || selected.node === chosen.node)
    })
  }

  function updateOutline() {
    if (selection) bounds.copy(boundsFor(selection))
    else bounds.makeEmpty()
    outline.visible = !bounds.isEmpty()
  }

  function fit(chosen?: Selection, instant = false, collision?: Collision) {
    const orbit = controls.current
    if (!orbit) return
    const point = collision ? new Vector3(...collision.position) : null
    const span = model.grid.size * .20
    let box = point ? new Box3().setFromCenterAndSize(point, new Vector3(span, span, span)) : boundsFor(chosen)
    if(ground&&!chosen&&!point)box.union(model.bounds)
    if (box.isEmpty() && chosen?.node) box = boundsFor({ device: chosen.device })
    if (box.isEmpty()) {
      if (chosen) return
      box.set(new Vector3(-.1, 0, -.1), new Vector3(.1, .2, .1))
    }
    const center = box.getCenter(new Vector3())
    const direction = chosen || collision ? view.position.clone().sub(orbit.target).normalize() : new Vector3(1.05, .78, 1.38).normalize()
    const right = new Vector3().crossVectors(view.up, direction).normalize()
    const up = new Vector3().crossVectors(direction, right).normalize()
    const tangent = Math.tan(view.fov * Math.PI / 360)
    let distance = .01
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      const relative = new Vector3(x, y, z).sub(center)
      const horizontal = Math.abs(relative.dot(right)) / (tangent * view.aspect)
      const vertical = Math.abs(relative.dot(up)) / tangent
      distance = Math.max(distance, relative.dot(direction) + 1.12 * Math.max(horizontal, vertical))
    }
    const position = center.clone().addScaledVector(direction, distance)
    view.near = Math.max(.00005, distance * .001)
    view.far = Math.max(10, distance * 300, model.grid.size * 20)
    view.updateProjectionMatrix()
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      target.current = null
      view.position.copy(position); orbit.target.copy(center); orbit.update()
    } else target.current = { position, target: center }
    invalidate()
  }

  useLayoutEffect(() => {
    const time = performance.now()
    const previous = lastSample.current
    const entries: Motion[] | undefined = playing && previous?.playing && frame.t > previous.t && !collisions.length ? [] : undefined
    lastSample.current = { t: frame.t, time, playing }
    const pose = rig.pose(frame.states)
    for(const body of frame.rigid??[]) {
      const node=sceneNodes.get(body.node)
      if(node)pose.local.set(node.id,{position:new Vector3(...body.position),rotation:new Quaternion(...body.rotation),scale:node.scale.clone()})
    }
    for (const node of model.rig) {
      const transform = pose.local.get(node.id)
      applyTransform(model.nodes.get(node.id)!, transform ?? node.rest, transform ? entries : undefined)
    }
    const poses = partPoses(frame, pose)
    for (const [id, part] of model.parts) {
      if (!poses.has(id)) { part.object.removeFromParent(); model.parts.delete(id) }
    }
    if (model.template) for (const [id, partPose] of poses) {
      const visual = model.parts.get(id) ?? clonePart(model.template)
      const part = visual.object
      model.parts.set(id, visual)
      part.visible = true
      showPart(visual, partPose, defectMaterial, collisionMaterial)
      const parent = partPose.parent === null ? model.root : model.nodes.get(partPose.parent)!
      const sameParent = part.parent === parent
      if (!sameParent) parent.add(part)
      const transform = { position: new Vector3(), rotation: new Quaternion(), scale: new Vector3() }
      partPose.matrix.decompose(transform.position, transform.rotation, transform.scale)
      applyTransform(part, transform, sameParent ? entries : undefined)
    }
    // Smooth the displayed poses between worker updates. The simulation and replay keep their exact snapshots.
    const duration = Math.min(40, Math.max(16, time - (previous?.time ?? time)))
    motion.current = entries?.length ? { started: time, duration, entries } : null
    model.root.updateMatrixWorld(true)
    if (quality === 'high') shadowMap.needsUpdate = true
    invalidate()
  }, [model, rig, frame, partPoses, playing, collisions.length, quality, shadowMap, invalidate, defectMaterial, collisionMaterial])

  useLayoutEffect(() => {
    for (const mesh of redMeshes.current) mesh.material = model.materials.get(mesh.id)!
    redMeshes.current.clear()
    const glowing = activeSensors(bindings, devices, frame.values)
    for (const [name, meshes] of sensors) {
      for (const { mesh, original, active } of meshes) {
        mesh.material = glowing.has(name) ? (Array.isArray(original) ? active : active[0]!) : original
      }
    }
    const activeNames = new Set(collisions.flatMap(item => item.nodes))
    const highlight = (owner: Object3D) => walkVisible(owner, object => {
      if (object instanceof Mesh && model.materials.has(object.id) && (!(owner instanceof Mesh) || object === owner)) {
        object.material = collisionMaterial
        redMeshes.current.add(object)
      }
    })
    for (const [name, helper] of zoneOutlines.current) {
      if (!activeNames.has(name)) {
        collisionHelpers.remove(helper)
        zoneOutlines.current.delete(name)
        helper.dispose()
      }
    }
    for (const name of activeNames) {
      const zone = sceneNodes.get(name)
      if (!zone) continue
      let helper = zoneOutlines.current.get(name)
      if (!helper) {
        helper = new Box3Helper(new Box3(), new Color(danger))
        helper.renderOrder = 3
        if (helper.material instanceof LineBasicMaterial) {
          helper.material.depthTest = false
          helper.material.toneMapped = false
        }
        zoneOutlines.current.set(name, helper)
        collisionHelpers.add(helper)
      }
      helper.box.setFromObject(zone)
      if (helper.material instanceof LineBasicMaterial) helper.material.color.set(danger)
      const owner = zone.visible ? zone : zone.parent !== model.root ? zone.parent : null
      if (owner) highlight(owner)
    }
    const affectedNodes = new Set<string>()
    for (const device of devices) {
      const state = frame.states[device.id]
      if (device.kind === 'labeler' && (state?.kind === 'labeler' && state.missed || problem?.kind === 'label_miss' && problem.device === device.id)) {
        for (const binding of bindings) {
          if ((binding.role === 'body' || binding.role === 'spin') && keyOf(binding.device) === keyOf(device.id)) affectedNodes.add(binding.node)
        }
        continue
      }
      if (device.kind !== 'cylinder' || !device.params.cut) continue
      if (!(state?.kind === 'cylinder' && state.syncError) && !(problem?.kind === 'sync' && problem.device === device.id)) continue
      const carriage = device.params.cut.carriage
      for (const binding of bindings) {
        if (binding.role === 'spin' && keyOf(binding.device) === keyOf(device.id) ||
            binding.role === 'carriage' && carriage && keyOf(binding.device) === keyOf(carriage)) affectedNodes.add(binding.node)
      }
    }
    for (const name of affectedNodes) {
      const node = sceneNodes.get(name)
      if (node) highlight(node)
    }
    updateOutline()
    if (outline.material instanceof LineBasicMaterial) outline.material.color.set(problem ? danger : accent)
    invalidate()
  })

  useLayoutEffect(() => {
    const orbit = controls.current
    if (!orbit) return
    fit(undefined, true)
    const stored = initialCamera.current
    if (stored) {
      view.position.fromArray(stored.position); orbit.target.fromArray(stored.target); orbit.update(); invalidate()
    }
    cameraReader.current = () => ({ position: view.position.toArray(), target: orbit.target.toArray() })
    ready(true)
    return () => { cameraReader.current = null; ready(false) }
  // Start from the saved camera when the model mounts. Saving it must not move an open view.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, view, invalidate, cameraReader, ready])

  useLayoutEffect(() => {
    if (!command || command.number === lastCommand.current) return
    lastCommand.current = command.number
    fit(command.selection, false, command.collision)
  })

  useFrame((_, delta) => {
    const sample = motion.current
    if (sample) {
      const ratio = Math.min(1, (performance.now() - sample.started) / sample.duration)
      for (const { object, from, to } of sample.entries) {
        object.position.lerpVectors(from.position, to.position, ratio)
        object.quaternion.slerpQuaternions(from.rotation, to.rotation, ratio)
        object.scale.lerpVectors(from.scale, to.scale, ratio)
      }
      model.root.updateMatrixWorld(true)
      if (selection) updateOutline()
      if (quality === 'high') shadowMap.needsUpdate = true
      if (ratio === 1) motion.current = null
    }
    if (playing) invalidate()
    const destination = target.current, orbit = controls.current
    if (!destination || !orbit) return
    const progress = 1 - Math.exp(-10 * delta)
    view.position.lerp(destination.position, progress)
    orbit.target.lerp(destination.target, progress)
    if (view.position.distanceTo(destination.position) + orbit.target.distanceTo(destination.target) < .0005) {
      view.position.copy(destination.position)
      orbit.target.copy(destination.target)
      target.current = null
    }
    orbit.update()
    invalidate()
  })

  const pick = (event: ThreeEvent<MouseEvent>, zoom: boolean) => {
    const chosen = selectionFor(event.object, model, names)
    if (!chosen) return
    event.stopPropagation()
    if (zoom) focus(chosen)
    else select(chosen)
  }
  const marker = Math.max(.004, model.grid.size * .006)
  return <>
    <SceneLighting bounds={model.bounds} floor={model.grid.y - .001} quality={quality} />
    <gridHelper args={[model.grid.size, 18, grid, grid]} position={[model.grid.x, model.grid.y, model.grid.z]}
      material-transparent material-opacity={.16} />
    <primitive object={model.root} onClick={(event: ThreeEvent<MouseEvent>) => pick(event, false)}
      onDoubleClick={(event: ThreeEvent<MouseEvent>) => pick(event, true)} dispose={null} />
    <primitive object={outline} />
    <primitive object={collisionHelpers} />
        <primitive object={probes.root} />
    {collisions.map(item => <group key={JSON.stringify(item.nodes)} position={item.position}>
      <mesh renderOrder={4}><sphereGeometry args={[marker, 16, 10]} />
        <meshBasicMaterial color="#fff6f3" depthTest={false} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh renderOrder={5}><sphereGeometry args={[marker * .69, 16, 10]} />
        <meshBasicMaterial color={danger} depthTest={false} depthWrite={false} toneMapped={false} />
      </mesh>
    </group>)}
    <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={.14} onStart={() => { target.current = null }} />
  </>
}

class RendererBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed ? <p className={styles.viewportMessage} role="alert">3D 渲染已中断。重新打开 3D 页可重试，也可以继续使用二维运行页。</p> : this.props.children
  }
}

export default function SceneViewport({ url, info, ready, ...props }: ViewportProps) {
  const [model, setModel] = useState<Model | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    let loaded: Group | undefined
    const abort = new AbortController()
    const loader = new GLTFLoader()
    void (async () => {
      try {
        const response = await fetch(url, { signal: abort.signal })
        if (!response.ok) throw new Error('场景文件无法读取（' + response.status + '）')
        const bytes = await response.arrayBuffer()
        if (!live) return
        const gltf = await loader.parseAsync(bytes, '')
        loaded = gltf.scene
        if (live) setModel(prepareModel(gltf, info,props.ground))
        else disposeScene(gltf.scene)
      } catch (reason) {
        if (live) setError(reason instanceof Error ? reason.message : String(reason))
      }
    })()
    return () => {
      live = false
      abort.abort()
      if (loaded) disposeScene(loaded)
    }
  // The asset revision is carried in the URL and the viewport is keyed by it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])
  if (error) return <p className={styles.viewportMessage} role="alert">无法打开 GLB。{error}</p>
  if (!model) return <p className={styles.viewportMessage} role="status">正在读取场景…</p>
  const high = props.quality === 'high'
  return <RendererBoundary>
    <Canvas camera={{ position: [2, 1.6, 2], fov: 38 }} dpr={high ? [1, 1.5] : 1} frameloop="demand"
      shadows={high ? 'percentage' : false}
      gl={{ antialias: true, alpha: true, outputColorSpace: SRGBColorSpace, toneMapping: AgXToneMapping }}
      onPointerMissed={() => props.select(null)}
      fallback={<p className={styles.viewportMessage} role="status">此窗口无法使用 WebGL 2。可继续在「运行」页查看二维调试。</p>}>
      <Stage {...props} model={model} ready={ready} />
    </Canvas>
  </RendererBoundary>
}
