import { expect, it } from 'vitest'
import type { PackInfoDto, PackLine, PackMember, Record as TicketRecord } from '../src/types'
import { canReuseModel, packMatches, packSummary, recordSourceText, sameChunkId } from '../src/packSource'

function member(line: PackLine): PackMember {
  return { line, pack_id: 'invt-' + line, title: '样本 ' + line, pack_version: '1', built_at: '2026-12-15',
    product_series: [line.toUpperCase()], demo: false, format_version: 3, sha256: 'sha-' + line }
}
const vfd = member('vfd'), servo = member('servo'), plc = member('plc')
const pack: PackInfoDto = { ...vfd, pack_id: 'multi-pack', title: '全部产品', pack_version: 'digest',
  members: [vfd, servo, plc], product_series: ['VFD', 'SERVO', 'PLC'], filter: 'all' }
function record(overrides: Partial<TicketRecord> = {}): TicketRecord {
  return { id: 1, created_at: '', symptom: '试验', mode: 'retrieval', rating: null, model: 'SERVO',
    load_type: null, fault_code: null, pack_id: 'multi-pack', pack_version: 'saved-digest',
    result_json: JSON.stringify({ pack_sources: [vfd, servo, plc],
      materials: [{ pack_source: servo }, { pack_source: vfd }, { pack_source: servo }] }), ...overrides }
}

it('distinguishes a filter from removal and validates the original line, edition and digest', () => {
  expect(packMatches({ ...pack, filter: 'plc' }, servo)).toBe(true)
  expect(packMatches({ ...pack, members: [vfd, plc] }, servo)).toBe(false)
  for (const change of [{ line: 'plc' as const }, { sha256: 'wrong' }, { pack_version: '2' }]) {
    expect(packMatches(pack, { ...servo, ...change })).toBe(false)
  }
  expect(packMatches(null, servo)).toBe(false)
  expect(packMatches(pack, { pack_id: 'invt-servo', pack_version: '1' })).toBe(true)
  expect(packMatches(pack, { pack_id: 'invt-servo', pack_version: null })).toBe(false)
})

it('keeps unrelated upgrades out of saved citations and suppresses internal aggregate digests', () => {
  const upgraded = { ...pack, members: [vfd, { ...servo, pack_version: '2' }, plc] }
  const text = recordSourceText(record(), upgraded)
  expect(text).toContain('invt-servo · v1')
  expect(text.match(/invt-servo/g)).toHaveLength(1)
  expect(text).toContain('invt-vfd')
  expect(text).not.toMatch(/PLC|plc|multi-pack|digest|v2/)
  expect(recordSourceText(record({ result_json: '{}' }))).toContain('无已匹配')
  expect(recordSourceText(record({ result_json: 'invalid', pack_id: 'invt-gd', pack_version: '2026.10.8' }))).toBe('invt-gd v2026.10.8')
  expect(packSummary(pack)).toBe('变频器 v1 / 伺服 v1 / PLC v1')
})

it('reuses a series only when the same edition is still in scope', () => {
  expect(canReuseModel({ ...pack, members: [servo, plc] }, record())).toBe(true)
  expect(canReuseModel({ ...pack, filter: 'plc' }, record())).toBe(false)
  expect(canReuseModel({ ...pack, members: [vfd, { ...servo, sha256: 'new' }] }, record())).toBe(false)
  expect(canReuseModel(pack, record({ model: 'OTHER' }))).toBe(false)
})

it('accepts raw legacy chunk IDs only for matching legacy VFD local IDs', () => {
  const encoded = 2 ** 32 + 17
  expect(sameChunkId(encoded, encoded, servo)).toBe(true)
  expect(sameChunkId(encoded, 17, { ...vfd, pack_id: 'invt-gd' })).toBe(true)
  expect(sameChunkId(encoded, 17, servo)).toBe(false)
  expect(sameChunkId(encoded, 17, vfd)).toBe(false)
  expect(sameChunkId(encoded, 18, { ...vfd, pack_id: 'invt-gd' })).toBe(false)
  expect(sameChunkId(encoded, 2 ** 33 + 17, { ...vfd, pack_id: 'invt-gd' })).toBe(false)
})
