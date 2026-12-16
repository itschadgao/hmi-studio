import type { DeviceSource, SessionDetail } from './types'
import { getRecord } from './api'
import { deviceCaption, el } from './devicePage'
import { showToast } from './ui'

export function deviceHandoff(source: DeviceSource, detail: SessionDetail) {
  const panel = el('details', 'device-handoff')
  const heading = el('summary', '', '设备与内部交接 · ' + source.code + ' · ' + source.name)
  const body = el('div', 'device-handoff-body')
  const review = el('div', 'device-muted', '仅供内部交接，复制前请由工程师核对。不会自动带入客户答复。')
  const copy = el('button', 'btn', '复制内部交接摘要')
  copy.type = 'button'
  const lines = [
    '工单 #' + detail.session.id + ' · 内部交接 · 须由工程师核对',
    source.code + ' · ' + source.name,
    deviceCaption(source),
    '台账版本 ' + source.revision,
    '选定出处\n' + (source.reference || '未选用手册出处'),
    '内部证据\n' + (source.evidence || '未附加证据'),
  ]
  body.append(review, el('div', 'device-original', lines.slice(1).join('\n\n')), copy)
  panel.append(heading, body)
  copy.addEventListener('click', async () => {
    if (copy.disabled) return
    copy.disabled = true
    try {
      const snapshot = detail.turns.length
      const turns = detail.turns.filter(turn => turn.kind === 'troubleshoot' && turn.record_id !== null)
      const last = turns.at(-1)
      const latest = last?.record_id ? await getRecord(last.record_id) : null
      if (!panel.isConnected) return
      if (snapshot !== detail.turns.length) throw new Error('记录已更新，请重新核对')
      const summary = [...lines, '工单标题\n' + detail.session.title,
        latest ? '最近记录 ' + latest.created_at + '\n' + latest.symptom : '未读取到最新记录']
      await navigator.clipboard.writeText(summary.join('\n\n'))
      showToast('已复制内部交接摘要，请勿直接对外发送。', 'success')
    } catch (reason) {
      showToast('复制失败，' + String(reason), 'error')
    } finally { copy.disabled = false }
  })
  return panel
}
