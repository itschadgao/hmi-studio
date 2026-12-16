import type { PackInfoDto, PackLine, PackSource, Record as TicketRecord, RetrievalResult } from './types'

const labels = { vfd: '变频器', servo: '伺服', plc: 'PLC' }
export function lineLabel(line: PackLine): string { return labels[line] }
export function lineForId(id: string): PackLine | undefined {
  if (id === 'invt-gd' || id === 'invt-vfd') return 'vfd'
  if (id === 'invt-servo') return 'servo'
  if (id === 'invt-plc') return 'plc'
  return undefined
}

export function sourceLabel(source?: PackSource | null): string {
  return source ? lineLabel(source.line) + ' · 包 v' + source.pack_version : ''
}

export function packSummary(pack: PackInfoDto): string {
  if (pack.pack_id !== 'multi-pack') return [pack.title, pack.pack_version].filter(Boolean).join(' · ')
  return pack.members?.map(m => lineLabel(m.line) + ' v' + m.pack_version).join(' / ') || '全部产品'
}

export function packMatches(pack: PackInfoDto | null, source?: {
  pack_id?: string | null; pack_version?: string | null; line?: PackLine; sha256?: string
}): boolean {
  if (!pack || !source?.pack_id || !source.pack_version) return false
  if (source.pack_id === 'multi-pack') return pack.pack_id === source.pack_id && pack.pack_version === source.pack_version
  if (!pack.members?.length) return pack.pack_id === source.pack_id && pack.pack_version === source.pack_version && !source.sha256
  return pack.members.some(member => member.pack_id === source.pack_id && member.pack_version === source.pack_version &&
    (!source.line || member.line === source.line) && (!source.sha256 || member.sha256 === source.sha256))
}

export function sourcesOf(result: Partial<RetrievalResult>): PackSource[] {
  const unique = new Map<string, PackSource>()
  for (const row of [...(result.fault_codes ?? []), ...(result.materials ?? []), ...(result.similar_cases ?? [])]) {
    const source = row.pack_source
    if (source?.pack_id) unique.set([source.line, source.pack_id, source.pack_version, source.sha256].join(':'), source)
  }
  return [...unique.values()]
}

function savedResult(record: TicketRecord): Partial<RetrievalResult> {
  try {
    return JSON.parse(record.result_json) || {}
  } catch { return {} }
}

// A report cites the actual matching editions, even if another line has since been updated.
export function recordSourceText(record: TicketRecord | null, pack?: PackInfoDto | null): string {
  if (!record) return ''
  const result = savedResult(record)
  let sources: PackSource[] = []
  try { sources = sourcesOf(result) } catch { /* Fall back to the original record fields. */ }
  if (sources.length) return sources.map(item =>
    [item.title || lineLabel(item.line), item.pack_id, 'v' + item.pack_version].join(' · ')
  ).join(' / ')
  if (record.pack_id === 'multi-pack') return '跨包检索（无已匹配的手册出处）'
  const name = pack && packMatches(pack, record)
    ? pack.members?.find(member => member.pack_id === record.pack_id)?.title || pack.title
    : record.pack_id
  return [name, record.pack_version ? 'v' + record.pack_version : ''].filter(Boolean).join(' ')
}

export function canReuseModel(pack: PackInfoDto | null, record: TicketRecord): boolean {
  if (!pack || !record.model || !pack.product_series.includes(record.model)) return false
  const sources = savedResult(record).pack_sources
  const inScope = (line: PackLine) => !pack.filter || pack.filter === 'all' || pack.filter === line
  if (!Array.isArray(sources) || !sources.length) {
    return packMatches(pack, record) && (!pack.filter || pack.filter === 'all' || pack.pack_id === record.pack_id)
  }
  return sources.some(source => inScope(source.line) && packMatches(pack, source) &&
    pack.members?.some(member => member.line === source.line && member.product_series.includes(record.model!)))
}

export function sameChunkId(current: number, saved: number, source?: PackSource): boolean {
  if (current === saved) return true
  // Only the legacy single-pack reader persisted raw local IDs.
  const stride = 2 ** 32
  return saved > 0 && saved < stride && current >= stride && current % stride === saved &&
    source?.line === 'vfd' && source.pack_id !== 'invt-vfd'
}
