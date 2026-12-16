import { Mesh, Vector3, type Material, type Object3D } from 'three'
import { keyOf, type SceneAxis } from '../kernel/model.ts'
import { axisVector, unitInterval } from '../kernel/sceneTransform.ts'
import type { PartPose } from './poses.ts'

interface FillLevel { object: Object3D; axis: 'x' | 'y' | 'z'; rest: number; full: number; attr: string }
interface LabelFace { object: Object3D; rest: Vector3; direction: Vector3 }
const labelAxes = new Set<string>(['X', 'Y', 'Z', '-X', '-Y', '-Z'])
export interface PartVisual {
  object: Object3D
  levels: FillLevel[]
  labels: LabelFace[]
  meshes: { object: Mesh; surface: Mesh['material']; marker: boolean }[]
}

export function clonePart(template: Object3D): PartVisual {
  const object = template.clone(), levels: FillLevel[] = [], labels: LabelFace[] = [], meshes: PartVisual['meshes'] = []
  object.traverse(node => {
    const { hmi_role: role, hmi_axis: axis, hmi_stroke: full, hmi_attr: attr, defect_indicator: marker } = node.userData
    if (role === 'fill_level' && (axis === 'X' || axis === 'Y' || axis === 'Z') && Number.isFinite(full) && full > 0) {
      const local = axis.toLowerCase() as FillLevel['axis']
      levels.push({ object: node, axis: local, rest: node.scale[local], full, attr: typeof attr === 'string' ? keyOf(attr) : 'fill' })
    }
    if (role === 'label') {
      const local = labelAxes.has(axis) ? axis as SceneAxis : 'X'
      const direction = new Vector3(...axisVector(local)).applyQuaternion(node.quaternion)
      labels.push({ object: node, rest: node.position.clone(), direction })
    }
    if (node instanceof Mesh) meshes.push({ object: node, surface: node.material, marker: marker === true })
  })
  return { object, levels, labels, meshes }
}

export function showPart(visual: PartVisual, pose: PartPose, defect: Material, rejectedQuality: Material) {
  for (const level of visual.levels) {
    const value = pose.attrs && Object.hasOwn(pose.attrs, level.attr) ? pose.attrs[level.attr] : undefined
    const portion = typeof value === 'number' ? unitInterval(value / level.full) : 0
    level.object.visible = portion > 0
    level.object.scale[level.axis] = level.rest * portion
  }
  for (const label of visual.labels) {
    const offset = pose.attrs?.labelOffset
    label.object.visible = pose.attrs?.labeled === true
    label.object.position.copy(label.rest).addScaledVector(label.direction, typeof offset === 'number' ? (10 - offset) / 1000 : 0)
  }
  for (const { object, surface, marker } of visual.meshes) {
    object.material = pose.quality ? rejectedQuality : marker && pose.attrs?.ok === false ? defect : surface
  }
}
