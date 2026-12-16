import { sectionName } from './sectionTitle'
import type { DeviceSource, DocumentInfo, FaultCodeHit, PackInfoDto, PackSource, ParamHit, ChunkHit } from './types'
import { formatPageLabel } from './pageLabel'
import { normalizeText } from './highlight'

export interface ManualEntry {
  kind: '参数' | '故障码' | '相关代码' | '全文'
  code: string
  match: string
  documentId?: number
  chunkId?: number
  docType?: string
  pdfPage?: number
  document: string
  series: string
  version: string
  section: string
  pages: string
  text: string
  origin: string
  recommended: boolean
  packSource?: PackSource
}

function normalize(value: string) {
  return value.normalize('NFKC').toUpperCase().replace(/GOODRIVE/g, 'GD').replace(/\s/g, '')
}

// Only a positive brand and model match can change the order. Never select a series for the engineer.
export function matchesDevice(device: DeviceSource, pack: PackInfoDto, doc?: DocumentInfo) {
  if (!doc || !device.brand?.trim() || !device.model?.trim()) return false
  const brand = normalize(device.brand)
  const actual = doc.pack_source
  const family = normalize((actual?.title ?? (pack.pack_id === 'multi-pack' ? '' : pack.title)) + ' ' + doc.title)
  const invt = /英威腾|INVT/.test(brand) && (/英威腾|INVT/.test(family) || /^invt-/i.test(actual?.pack_id ?? (pack.pack_id === 'multi-pack' ? '' : pack.pack_id)))
  if (!invt && (brand.length < 2 || !family.includes(brand))) return false
  const model = normalize(device.model)
  const title = doc.title.normalize('NFKC').toUpperCase().replace(/GOODRIVE/g, 'GD')
  const series = normalize(doc.product_series || '').replace(/系列$/, '')
  // A document such as GD350A-S can share its series with other GD350A models.
  const familyCode = (s: string) => s.match(/(?<![A-Z0-9])(?:GD\d+[A-Z]*(?:-[A-Z]+)?|DA\d+[A-Z]*|TS\d+[A-Z]*|AX(?:\d+[A-Z]*)?|IVC\d+[A-Z]*)(?![A-Z0-9])/)?.[0]
  const candidate = familyCode(title) || familyCode(series)
  if (candidate) return familyCode(model) === candidate
  return model.length >= 3 && (model === series || title.split(/[^A-Z0-9-]+/).includes(model))
}

export function entries(device: DeviceSource | null, pack: PackInfoDto, docs: DocumentInfo[], query: string,
    params: ParamHit[], faults: FaultCodeHit[], chunks: ChunkHit[]): ManualEntry[] {
  const byId = new Map(docs.map(doc => [doc.document_id, doc]))
  const result: ManualEntry[] = []
  function add(hit: ParamHit | FaultCodeHit | ChunkHit, kind: ManualEntry['kind'], code: string, name: string, text: string) {
    const doc = hit.document_id == null ? undefined : byId.get(hit.document_id)
    const pages = 'page_start' in hit ? formatPageLabel(hit.page_start, hit.page_end, hit.print_page_start, hit.print_page_end)
      : formatPageLabel(hit.page, hit.page, hit.print_page, hit.print_page)
    const source = doc?.source_class ?? ('source_class' in hit && hit.source_class)
    const demo = source === 'demo' || (pack.pack_id !== 'multi-pack' && pack.demo)
    const packSource = hit.pack_source ?? doc?.pack_source
    result.push({
      kind, code, match: [code, name].filter(Boolean).join(' · '),
      documentId: hit.document_id ?? undefined,
      chunkId: 'chunk_id' in hit ? hit.chunk_id : undefined,
      docType: doc?.doc_type || ('doc_type' in hit ? hit.doc_type : undefined),
      pdfPage: ('page_start' in hit ? hit.page_start : hit.page) ?? undefined,
      document: hit.document_title || doc?.title || '文档名称待核对',
      series: hit.product_series || doc?.product_series || '系列待核对',
      version: doc?.doc_version || ('doc_version' in hit && hit.doc_version) || '版本待核对',
      section: ('group_name' in hit ? hit.group_name : 'text' in hit ? sectionName(hit.section, hit.text) : hit.section) || '',
      pages: pages || '页码待核对', text,
      origin: demo ? '演示 · 仅供演示' : source === 'public' ? '公开资料' : source === 'internal' ? '内部资料' : '来源待核对',
      recommended: !!device && !demo && matchesDevice(device, pack, doc),
      packSource,
    })
  }
  for (const hit of params) {
    const detail = [
      hit.default_value && '缺省值 ' + hit.default_value,
      hit.change_mark && '更改 ' + hit.change_mark,
      hit.description || hit.setting_range,
    ].filter(Boolean).join('\n')
    add(hit, '参数', hit.code, hit.name, detail)
  }
  for (const hit of faults) {
    const exact = hit.code.trim().toUpperCase() === query.toUpperCase()
    add(hit, exact ? '故障码' : '相关代码', hit.code, hit.name || '', hit.description || '')
  }
  // A structured hit and its own FTS chunk describe a single reference.
  const paramChunks = new Set(params.map(hit => hit.chunk_id).filter(id => id != null))
  for (const hit of chunks) {
    if (hit.kind === 'note' || hit.doc_type === 'case' || paramChunks.has(hit.chunk_id)) continue
    const heading = sectionName(hit.section, hit.text) || (hit.doc_type === 'faq' ? '常见问题' : hit.document_title)
    const pos = query.trim() ? normalizeText(hit.text).indexOf(normalizeText(query.trim())) : -1
    const literal = pos >= 0 ? hit.text.slice(pos, pos + query.trim().length) : ''
    add(hit, '全文', '', [literal, heading].filter(Boolean).join(' · '), hit.text)
  }
  const rank = (entry: ManualEntry) => Number(entry.recommended) * 4
    + (entry.kind === '全文' ? 0 : entry.kind === '相关代码' ? 1 : 2)
  return result.sort((a, b) => rank(b) - rank(a))
}

export function reference(pack: PackInfoDto, hit: ManualEntry): string {
  const actual = hit.packSource
  const packIdentity = actual ? [actual.title, actual.pack_id, actual.pack_version, actual.sha256 ? 'SHA-256 ' + actual.sha256 : ''].filter(Boolean) : pack.pack_id !== 'multi-pack' ? [pack.title, pack.pack_id, pack.pack_version] : ['来源待核对']
  const lines = [
    [hit.origin, ...packIdentity].join(' · '),
    [hit.series, hit.document, hit.version, hit.pages].join(' · '),
    [hit.kind, hit.match, hit.section && hit.section !== hit.match ? hit.section : ''].filter(Boolean).join(' · '),
    hit.text,
  ].join('\n')
  if (lines.length <= 2200) return lines
  const excerpt = lines.slice(0, 2180).replace(/[\uD800-\uDBFF]$/, '')
  return excerpt + '\n（节选，请核对完整原文）'
}
