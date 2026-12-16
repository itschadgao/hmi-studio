// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('keeps the selected public manual after a follow-up and excludes engineering evidence and general search hits', async () => {
  let basis: string | undefined = 'Goodrive350 · V2.1 · P00.00 · 第 75 页（PDF 第 85 页）'
  vi.stubGlobal('hmiSupport', { invoke: async (_frame: Window, command: string, args: { id: number }) => {
    if (command === 'get_session') return { session: { kind: 'troubleshoot' }, turns: [1,2].map(seq => ({ seq, record_id: seq, kind: 'troubleshoot' })) }
    if (command === 'get_record') return { id: args.id, mode: 'retrieval', symptom: args.id === 1 ? '建单样例' : '跟进样例',
      pack_id: 'test', pack_version: 'v1', result_json: JSON.stringify({
        materials: [{ document_title: '其他机型' }], fault_codes: [],
      }) }
    if (command === 'ticket_source') return { model: 'GD350', workspaceName: '隐去工程', evidence: '隐去内部证据', reference: '隐去摘录', basis }
    if (command === 'get_settings') return {}
    throw Error(command)
  } })
  const { readStudioTicket } = await import('../src/reportStudio')
  const ticket = await readStudioTicket(1, null, null)
  expect(ticket.record?.model).toBe('GD350')
  expect(ticket.record?.symptom).toContain('建单样例')
  expect(ticket.record?.symptom).toContain('跟进样例')
  expect(ticket.basis).toEqual([basis])
  expect(JSON.stringify(ticket)).not.toContain('隐去')
  basis = undefined
  expect((await readStudioTicket(1, null, null)).basis).toEqual([])
})

it('keeps same-title hits separate by saved edition after the active library changes', async () => {
  const hits = ['servo', 'plc'].map(line => ({ document_title: '同名手册', section: '同号', page_start: 7, page_end: 7,
    pack_source: { line, title: line, pack_id: 'invt-' + line, pack_version: '1', sha256: 'old-' + line } }))
  vi.stubGlobal('hmiSupport', { invoke: async (_frame: Window, command: string) => {
    if (command === 'get_session') return { session: { kind: 'troubleshoot' }, turns: [{ kind: 'troubleshoot', seq: 1, record_id: 1 }] }
    if (command === 'get_record') return { id: 1, mode: 'retrieval', symptom: '同号样例', pack_id: 'multi-pack',
      pack_version: 'old-digest', result_json: JSON.stringify({ materials: hits, fault_codes: [] }) }
    if (command === 'ticket_source') return null
    if (command === 'get_settings') return {}
    throw Error(command)
  } })
  const { readStudioTicket } = await import('../src/reportStudio')
  const ticket = await readStudioTicket(1, null, null)
  expect(ticket.basis).toHaveLength(2)
  expect(ticket.basis[0]).toContain('伺服 · 包 v1')
  expect(ticket.basis[1]).toContain('PLC · 包 v1')
  expect(ticket.packLine).toContain('invt-servo')
  expect(ticket.packLine).toContain('invt-plc')
  expect(ticket.packLine).not.toMatch(/digest|multi-pack/)
})
