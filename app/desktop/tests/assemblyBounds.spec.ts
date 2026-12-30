import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { Box3, Mesh, Vector3, type Object3D } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import catalog from '../../../hmi/backend/assembly_catalog.json'

type BoundsMm = { min: number[]; max: number[] }
type Model = { joint?: string; boundsMm?: BoundsMm; movingBoundsMm?: BoundsMm; ports?: Port[] }
type Port = { id: string; posMm: number[]; normal: number[]; diameterMm: number }

const models: Record<string, Model> = catalog.models
const directory = new URL('../src/plc/vsim/assembly/models/', import.meta.url)

function toBoundsMm(box: Box3): BoundsMm {
  const vertices = [...box.min.toArray(), ...box.max.toArray()]
  expect(vertices.every(Number.isFinite) && !box.isEmpty()).toBe(true)
  const mm = vertices.map(m => {
    const rounded = Math.round(m * 1_000_000) / 1000
    return rounded === 0 ? 0 : rounded
  })
  return { min: mm.slice(0, 3), max: mm.slice(3) }
}

function nodeBounds(node: Object3D) {
  return new Box3().setFromObject(node, true)
}

it('indexes every shipped GLB', () => {
  const files = readdirSync(directory).filter(name => name.endsWith('.glb')).sort()
  expect(files).toHaveLength(101)
  expect(Object.keys(models).map(kind => `${kind}.glb`).sort()).toEqual(files)
})

it.each(Object.entries(models))('%s reflects its GLB zero-position bounds', async (kind, model) => {
  const buffer = readFileSync(new URL(`${kind}.glb`, directory))
  const bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  const { scene } = await new GLTFLoader().parseAsync(bytes, '')

  // Resolve ancestors before measuring individual subtrees in GLB origin coordinates.
  scene.updateMatrixWorld(true)
  const drive = scene.getObjectByName('Drive')
  const opposite = scene.getObjectByName('Opposite')
  expect(Boolean(drive)).toBe(Boolean(model.joint && model.joint !== 'fixed'))
  expect(Boolean(opposite)).toBe(kind === 'gripper')

  const boundsMm = toBoundsMm(nodeBounds(scene))
  let movingBoundsMm: BoundsMm | undefined
  if (drive) {
    const moving = nodeBounds(drive)
    if (opposite) moving.union(nodeBounds(opposite))
    movingBoundsMm = toBoundsMm(moving)
  }

  // On a model change, the assertion prints the catalog replacement values.
  expect({ boundsMm: model.boundsMm, movingBoundsMm: model.movingBoundsMm },
    `${kind}: ${JSON.stringify({ boundsMm, movingBoundsMm })}`,
  ).toStrictEqual({ boundsMm, movingBoundsMm })
})

it.each(Object.entries(models).filter(([, model]) => model.ports))('%s has a face at every pipe connection', async (kind, model) => {
  const buffer = readFileSync(new URL(`${kind}.glb`, directory))
  const bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  const { scene } = await new GLTFLoader().parseAsync(bytes, '')
  scene.updateMatrixWorld(true)
  const vertices: Vector3[] = []
  scene.traverse(node => {
    if (!(node instanceof Mesh)) return
    const points = node.geometry.getAttribute('position')
    for (let i = 0; i < points.count; i++) {
      vertices.push(new Vector3().fromBufferAttribute(points, i).applyMatrix4(node.matrixWorld).multiplyScalar(1000))
    }
  })
  expect(new Set(model.ports!.map(p => p.id)).size).toBe(model.ports!.length)
  for (const port of model.ports!) {
    const normal = new Vector3().fromArray(port.normal), center = new Vector3().fromArray(port.posMm)
    // The part ends in a sealing face here, and the flange just behind it has the stated outer diameter.
    const near = vertices.map(v => v.clone().sub(center)).filter(v => v.length() < port.diameterMm)
    expect(near.some(v => Math.abs(v.dot(normal)) < .1), port.id).toBe(true)
    const radii = near.filter(v => v.dot(normal) < .1 && v.dot(normal) > -7)
      .map(v => v.projectOnPlane(normal).length()).filter(r => r < port.diameterMm / 2 + 1)
    expect(Math.max(...radii), port.id).toBeGreaterThan(port.diameterMm / 2 - 2)
  }
})
