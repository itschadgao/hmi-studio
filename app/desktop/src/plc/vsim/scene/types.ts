import type { Binding, Keyframe, Values } from '../kernel/model.ts'

export interface SceneNode {
  name: string
  device?: string
  role?: string
  hidden?: boolean
  problems?: string[]
  suggested?: Binding
}

export interface SceneInfo {
  assemblyId?: string
  nodes: SceneNode[]
  size: number
  triangles: number
  warnings: string[]
  revision: string
}

export interface SceneFrame extends Keyframe {
  step: string
  cycles: number
  values: Values
}
