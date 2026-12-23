import type { Frame, Reading } from '../linkscope/source.ts'
import { goodValue, qualityNames, typeNames, type Recording, type Variable } from './model.ts'

// Stored captures contain binding metadata and arbitrary text. Never serialize a
// capture into a ticket. Only the selected readings and reviewed labels belong there.
const sensitive = /LS\d+[\s_-]|[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]|[\\:@=]|(?:\d{1,3}\.){3}\d{1,3}|\d{7}|客户|联系人|电话|手机|地址|账号|口令|令牌|密码|密钥|连接码|配对码|token|password|secret|api[_-]?key/i

export function safeLabel(text: string, replacement: string) {
  const normalized = text.normalize('NFKC')
  return sensitive.test(normalized) || !text.trim() || text.length > 80 ? replacement : text.trim()
}

export function signalLabel(variable: Variable) {
  const label = safeLabel(variable.name, '')
  return label && !label.includes('/') ? label : '信号 #' + variable.id
}

export function unitLabel(variable: Variable) {
  if (variable.type === 'bool') return ''
  if (!variable.unit.trim()) return '单位未记录'
  return /^[\p{L}\p{N}°℃%％Ω/·^²³*+.−\s-]{1,24}$/u.test(variable.unit)
    ? safeLabel(variable.unit, '单位已隐去') : '单位已隐去'
}

export function sourceLabel(clip: Recording, variable: Variable) {
  const loop = clip.loop?.signals.find(s => s.id === variable.id)
  if (loop) return loop.direction === 'command' ? '闭环仿真命令' : '闭环仿真反馈'
  switch (variable.source) {
    case 'linkscope':
      return variable.signal?.mode === 'demo' ? 'LinkScope 演示'
        : variable.signal?.mode === 'live' ? 'LinkScope 采集配置' : 'LinkScope 模式待核对'
    case 'replay': return variable.signal?.mode === 'demo' ? '演示数据回放' : '历史回放'
    case 'simulation': return '测试波形'
    case 'sequence': return '逻辑模拟输出'
    case 'station': return '工站运行'
    case 'manual': return '手动赋值'
    default: return '来源待核对'
  }
}

export function sampleTime(time: number) {
  const date = new Date(time)
  const two = (n: number) => String(n).padStart(2, '0')
  return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate()) + ' ' +
    two(date.getHours()) + ':' + two(date.getMinutes()) + ':' + two(date.getSeconds()) + '.' +
    String(date.getMilliseconds()).padStart(3, '0')
}

function zone(time: number) {
  const offset = -new Date(time).getTimezoneOffset()
  return 'UTC' + (offset < 0 ? '-' : '+') + String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0') +
    ':' + String(Math.abs(offset) % 60).padStart(2, '0')
}

function point(frame: Frame, variable: Variable): Reading | undefined {
  const value = frame.values[variable.id]
  if (!value || !Number.isSafeInteger(value.timeMs) || value.timeMs < 0 || value.timeMs > frame.timeMs) return
  if (value.q === 'bad' || value.q === 'stale') return { ...value, value: null }
  if (value.q === 'good' && goodValue(variable.type, value.value)) return value
}

function describeSignal(clip: Recording, frames: Frame[], variable: Variable) {
  const counts = { good: 0, bad: 0, stale: 0, missing: 0 }
  const points = frames.map(frame => point(frame, variable))
  const shown = new Set([0, frames.length - 1])
  let min = Infinity, max = -Infinity, low = -1, high = -1, changes = 0
  points.forEach((value, i) => {
    const quality = value?.q ?? 'missing'
    if (++counts[quality] === 1 && quality !== 'good') shown.add(i)
    const prev = points[i - 1]
    if (i && (prev?.q !== value?.q || prev?.value !== value?.value) && ++changes === 1) shown.add(i)
    if (typeof value?.value === 'number') {
      if (value.value < min) { min = value.value; low = i }
      if (value.value > max) { max = value.value; high = i }
    }
  })
  if (low >= 0) { shown.add(low); shown.add(high) }
  const unit = unitLabel(variable)
  const label = [signalLabel(variable), typeNames[variable.type], unit, '配置来源 ' + sourceLabel(clip, variable)].filter(Boolean)
  const quality = Object.entries(counts).filter(([, n]) => n).map(([q, n]) =>
    qualityNames[q as keyof typeof counts] + ' ' + n + ' 帧')
  const readings = [...shown].sort((a, b) => a - b).map(index => {
    const frame = frames[index]!
    const p = points[index]
    const value = p?.value == null ? '—' : typeof p.value === 'boolean' ? p.value ? '开' : '关'
      : String(p.value) + (unit && variable.unit ? ' ' + unit : '')
    const age = !p?.timeMs ? '，点时间未知' : p.timeMs === frame.timeMs ? '' : '，点时间早 ' + (frame.timeMs - p.timeMs) + ' ms'
    return '+' + (frame.timeMs - frames[0]!.timeMs) + ' ms ' + value + '（' + qualityNames[p?.q ?? 'missing'] + age + '）'
  })
  return label.join(' · ') + '\n' + quality.join('，') + '，值或质量变化 ' + changes + ' 次\n' + readings.join(' → ')
}

export const scenes = ['待核对', '仿真', '手动测试', '历史回放', '现场采集'] as const
export const forces = ['待核对', '含强制值', '人工核对未强制'] as const

export function evidenceText(clip: Recording, variables: Variable[], start: number, end: number,
  scene: typeof scenes[number], force: typeof forces[number]) {
  const frames = clip.frames.slice(start, end + 1)
  const from = frames[0]!.timeMs, to = frames[frames.length - 1]!.timeMs
  return [
    '内部证据 · 变量中心已存片段 #' + clip.summary.id,
    sampleTime(from) + ' ' + zone(from) + ' 至 ' + sampleTime(to) + ' ' + zone(to) + '，共 ' + frames.length + ' 帧',
    '人工标注 · 采样场景 ' + scene + ' · 强制状态 ' + force,
    '片段未记录逐点写入者和强制状态。配置来源和有效值不能证明现场实测。',
    '以下为相对所选起点的首末帧、首次变化、数值极值和各异常质量的首帧。',
    ...variables.map(variable => describeSignal(clip, frames, variable)),
  ].join('\n')
}
