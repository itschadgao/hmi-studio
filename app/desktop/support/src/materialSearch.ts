import { searchMaterials } from './api'
import type { ChunkHit, PackLine } from './types'

const documentTypes: Record<string, string> = {
  manual: '手册', faq: '常见问题', app_note: '应用说明', fault_table: '故障代码表',
}

export function referenceType(type: string): string {
  return Object.hasOwn(documentTypes, type) ? documentTypes[type]! : '资料'
}

// The native query handles exact codes, scope and ranking. Keep the same source
// policy in intake, device lookup and the full-text reader. Cases have a separate review flow.
export async function searchReferences(query: string, series: string | null, limit: number, line?: PackLine | null): Promise<ChunkHit[]> {
  const text = query.trim()
  if (!text || limit <= 0) return []
  const candidates = line ? await searchMaterials(text, null, series, 50, line) : await searchMaterials(text, null, series, 50)
  return candidates.filter(hit => Object.hasOwn(documentTypes, hit.doc_type) && hit.kind !== 'note' &&
    (!line || hit.pack_source?.line === line) && (!series || hit.product_series === series)).slice(0, limit)
}
