import { uid, type Project, type Variable } from './model.ts'

/**
 * Import of PLC Studio IO point workfiles (*.points.json) into project variables.
 *
 * A point keeps its canonical tag name, its PLC address and data type, and its
 * Chinese description as the variable note, so HMI controls can bind to the same
 * names the PLC program uses.
 */

export const VARIABLE_LIMIT = 1000
const NAME = /^[A-Za-z_一-鿿][A-Za-z0-9_一-鿿]{0,31}$/
/** MCGS Pro accepts longer names than the other platforms. */
const LONG_NAME = /^[A-Za-z_一-鿿][A-Za-z0-9_一-鿿]{0,127}$/
const NUMERIC = new Set(['byte', 'word', 'dword', 'lword', 'sint', 'usint', 'int', 'uint', 'dint', 'udint',
  'lint', 'ulint', 'real', 'lreal'])

export interface ImportedVariable {
  name: string
  type: Variable['type']
  /** Starting value from the source; a PLC point has none and starts at 0. */
  initial?: number | string
  address: string
  plcType: string
  note: string
}

export interface SkippedPoint { label: string; reason: string }

export interface PlcPointsImport {
  variables: ImportedVariable[]
  skipped: SkippedPoint[]
}

interface PointAddress { area?: unknown; width?: unknown; byte?: unknown; bit?: unknown; raw?: unknown }

/** Format a point address the way TIA Portal writes it (%I0.0, %IW64, %MD10); IEC text already in the file is kept. */
export function formatAddress(address: PointAddress | null | undefined): string {
  if (!address) return ''
  const raw = typeof address.raw === 'string' ? address.raw.trim() : ''
  if (raw.startsWith('%')) return raw.slice(0, 32)
  const { area, width, byte, bit } = address
  // S7-200 SMART writes its own areas without a percent sign (VW100, AIW16).
  if (typeof area === 'string' && /^(V|AI|AQ)$/.test(area) && Number.isInteger(byte) && (byte as number) >= 0) {
    if (width === 'X') return Number.isInteger(bit) && (bit as number) >= 0 && (bit as number) <= 7 ? `${area}${byte}.${bit}` : ''
    return typeof width === 'string' && /^[BWD]$/.test(width) ? `${area}${width}${byte}` : ''
  }
  if (typeof area !== 'string' || !/^[IQM]$/.test(area) || !Number.isInteger(byte) || (byte as number) < 0) return ''
  if (width === 'X') return Number.isInteger(bit) && (bit as number) >= 0 && (bit as number) <= 7 ? `%${area}${byte}.${bit}` : ''
  return typeof width === 'string' && /^[BWD]$/.test(width) ? `%${area}${width}${byte}` : ''
}

function variableType(dataType: string, signal: unknown): 'number' | 'switch' | null {
  const key = dataType.toLowerCase()
  if (key === 'bool') return 'switch'
  if (NUMERIC.has(key)) return 'number'
  if (key) return null
  if (signal === 'DI' || signal === 'DO') return 'switch'
  if (signal === 'AI' || signal === 'AO') return 'number'
  return null
}

/** Parse the text of a PLC Studio points workfile. Throws an Error with a user-facing message when it is not one. */
export function parsePlcPoints(text: string): PlcPointsImport {
  let data: unknown
  try { data = JSON.parse(text) } catch { throw new Error('文件不是有效的 JSON。') }
  return parsePlcPointsData(data)
}

/** Same as parsePlcPoints, for a workfile already read as JSON (e.g. from the IO point table module). */
export function parsePlcPointsData(data: unknown): PlcPointsImport {
  const points = (data as { points?: unknown } | null)?.points
  if (!Array.isArray(points)) throw new Error('文件里没有 points 列表，请选择 PLC Studio 保存的 .points.json 点表。')
  const variables: ImportedVariable[] = [], skipped: SkippedPoint[] = [], seen = new Set<string>()
  for (const point of points as Record<string, unknown>[]) {
    if (!point || typeof point !== 'object') continue
    const name = typeof point.name === 'string' ? point.name.trim() : ''
    const label = name || String(point.id ?? '') || '未命名点'
    if (point.spare) { skipped.push({ label, reason: '备用点' }); continue }
    if (!name) { skipped.push({ label, reason: '还没有命名' }); continue }
    if (!NAME.test(name)) { skipped.push({ label, reason: '名称不符合变量名规则' }); continue }
    if (seen.has(name.toLowerCase())) { skipped.push({ label, reason: '名称重复' }); continue }
    const plcType = typeof point.data_type === 'string' ? point.data_type.trim() : ''
    const type = variableType(plcType, point.signal)
    if (!type) { skipped.push({ label, reason: `类型 ${plcType || '未知'} 暂不支持` }); continue }
    seen.add(name.toLowerCase())
    variables.push({
      name, type, plcType: plcType.slice(0, 16),
      address: formatAddress(point.address as PointAddress | null),
      note: (typeof point.description === 'string' ? point.description.trim() : '').slice(0, 240),
    })
  }
  return { variables, skipped }
}

export interface McgsVariableTable {
  filename: string
  variables: { name: string; type: Variable['type']; initial: number | string; note: string; address?: string; plcType?: string }[]
  skipped: { name: string; reason: string }[]
}

/** Variables read from an MCGS project file, checked against the names the target platform accepts. */
export function mcgsVariableImport(table: McgsVariableTable, project: Pick<Project, 'targetPlatform'>): PlcPointsImport {
  const mcgs = (project.targetPlatform ?? 'mcgs') === 'mcgs'
  const result: PlcPointsImport = { variables: [], skipped: table.skipped.map(({ name, reason }) => ({ label: name, reason })) }
  for (const { name, type, initial, note, address = '', plcType = '' } of table.variables) {
    if ((mcgs ? LONG_NAME : NAME).test(name)) result.variables.push({ name, type, initial, note, address, plcType })
    else result.skipped.push({ label: name, reason: mcgs ? '名称不符合变量名规则' : '名称超过 32 字，目标平台不支持' })
  }
  return result
}

/** How an import would change the project: names that are new and names that already exist. */
export function planPlcImport(project: Pick<Project, 'variables'>, imported: PlcPointsImport) {
  const existing = new Set(project.variables.map(v => v.name.toLowerCase()))
  const added = imported.variables.filter(v => !existing.has(v.name.toLowerCase()))
  const updated = imported.variables.filter(v => existing.has(v.name.toLowerCase()))
  return { added, updated, overLimit: project.variables.length + added.length > VARIABLE_LIMIT }
}

/**
 * Merge imported points into a project draft. New names become variables; existing names take the
 * point's address, PLC type and description. A changed value type resets the initial value to 0.
 */
export function applyPlcImport(project: Project, imported: PlcPointsImport): void {
  if (planPlcImport(project, imported).overLimit) throw new Error(`变量总数不能超过 ${VARIABLE_LIMIT} 个。`)
  for (const item of imported.variables) {
    const target = project.variables.find(v => v.name.toLowerCase() === item.name.toLowerCase())
    if (!target) {
      const variable: Variable = { id: uid(), name: item.name, type: item.type, initial: item.initial ?? 0, note: item.note,
        address: item.address, plcType: item.plcType }
      project.variables.push(variable)
      continue
    }
    if (target.type !== item.type) { target.type = item.type; target.initial = item.initial ?? 0 }
    target.address = item.address
    target.plcType = item.plcType
    if (item.note) target.note = item.note
  }
}
