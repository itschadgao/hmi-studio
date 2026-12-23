// Refresh measured geometry in assembly_catalog.json from the shipped GLBs.
// Usage: node scripts/blender/measure-catalog.mjs [kind ...]   Without kinds, every model is measured.
// Declared strokes, axes and names stay as written. Pivots follow the Drive node of the named kinds.
import { readFileSync, writeFileSync } from 'node:fs'
import { Box3, Vector3 } from '../../app/desktop/node_modules/three/build/three.module.js'
import { GLTFLoader } from '../../app/desktop/node_modules/three/examples/jsm/loaders/GLTFLoader.js'

const catalogFile = new URL('../../hmi/backend/assembly_catalog.json', import.meta.url)
const folder = new URL('../../app/desktop/src/plc/vsim/assembly/models/', import.meta.url)
const catalog = JSON.parse(readFileSync(catalogFile, 'utf8'))
const kinds = process.argv.slice(2)
const millimeters = values => values.map(m => Math.round(m * 1e6) / 1000 || 0)
const bounds = box => ({ min: millimeters(box.min.toArray()), max: millimeters(box.max.toArray()) })

for (const [kind, model] of Object.entries(catalog.models)) {
  if (kinds.length && !kinds.includes(kind)) continue
  const file = readFileSync(new URL(kind + '.glb', folder))
  const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)
  const { scene } = await new GLTFLoader().parseAsync(bytes, '')
  scene.updateMatrixWorld(true)
  const whole = new Box3().setFromObject(scene, true)
  const drive = scene.getObjectByName('Drive')
  if (!!drive !== !!(model.joint && model.joint !== 'fixed')) throw new Error(kind + ': joint and Drive node disagree')
  model.boundsMm = bounds(whole)
  if (drive) {
    const moving = new Box3().setFromObject(drive, true)
    const opposite = scene.getObjectByName('Opposite')
    if (opposite) moving.union(new Box3().setFromObject(opposite, true))
    model.movingBoundsMm = bounds(moving)
  }
  if (!kinds.includes(kind)) continue
  model.size = whole.getSize(new Vector3()).toArray().map(m => Math.ceil(m * 1000 - .001))
  if (drive) model.pivot = drive.getWorldPosition(new Vector3()).toArray().map(m => Math.round(m * 1e4) / 10 || 0)
}
// Vectors, bounds and aliases stay on one line, as in the hand-edited file.
const text = JSON.stringify(catalog, null, 2)
  .replace(/\[\s+([^\[\]{}]*?)\s+\]/g, (_, list) => '[' + list.replace(/,\n\s+/g, ', ') + ']')
  .replace(/\{\s+("(?:min|span)": [^{}]*?)\s+\}/g, (_, fields) => '{' + fields.replace(/,\n\s+/g, ', ') + '}')
writeFileSync(catalogFile, (text + '\n').replaceAll('\n', '\r\n'))
