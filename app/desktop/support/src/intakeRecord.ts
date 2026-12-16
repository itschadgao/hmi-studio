import { createNativeSelect, replaceSelectOptions } from './nativeSelect'
import './styles/intake-record.css'

export const recordModes = {
  '故障排查': {
    topic: '典型现象', first: '现场现象', hint: '补充设备表现、发生条件或报警原文',
    choices: ['上电无显示', '无法启动', '启动后跳停', '运行中停机', '运行无输出', '反馈异常', '通信中断', '定位偏差', '输入输出异常', '报警无法复位'],
  },
  '参数咨询': {
    topic: '咨询事项', first: '调试目标', hint: '补充参数号、希望实现的功能或当前设置',
    choices: ['核对参数含义', '确认设定范围', '查询默认值', '设置未生效', '参数无法修改', '参数掉电丢失', '核对通信地址'],
  },
  '通话纪要': {
    topic: '沟通事项', first: '通话记录', hint: '补充对方确认的现象、变化或业务诉求',
    choices: ['首次报障', '补充现场情况', '复测反馈', '使用咨询', '进度回访', '申请现场支持'],
  },
} as const

/** What a ticket says about the fault, without internal follow-up plans and conditions nobody confirmed. */
export function confirmedSymptom(symptom: string): string {
  return symptom.split(/\r?\n/).filter(line => !line.startsWith('待跟进：'))
    .map(line => /^发生阶段：.*　出现规律：/.test(line)
      ? line.split('　').filter(part => !part.endsWith('：待确认')).join('　') : line)
    .filter(Boolean).join('\n').trim()
}

export type RecordMode = keyof typeof recordModes

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const node = document.createElement(tag)
  node.className = cls
  if (text) node.textContent = text
  return node
}

function field(title: string, control: HTMLElement, cls = '') {
  const node = el('label', 'record-field ' + cls)
  node.append(el('span', '', title), control)
  return node
}

function choice(placeholder: string, choices: readonly string[]) {
  const node = createNativeSelect()
  replaceSelectOptions(node, new Option(placeholder, ''), ...choices.map(text => new Option(text, text)))
  return node
}

function line(placeholder: string, length = 240) {
  const node = el('input', 'input')
  node.placeholder = placeholder
  node.maxLength = length
  node.autocomplete = 'off'
  return node
}

let nextId = 0
export function createIntakeRecord() {
  const root = el('section', 'intake-record')
  const head = el('div', 'record-head')
  const heading = el('h2', '', '现场现象与工况')
  const preview = el('details', 'record-preview')
  const summary = el('summary', '', '预览标准记录')
  const display = el('pre')
  preview.append(summary, display)
  head.append(heading, el('span', 'record-hint', '选一个常见项，或填写简述'))

  const main = el('div', 'record-fields')
  const topic = choice('选择常见项', [])
  const topicField = field('典型现象', topic, 'record-topic')
  const stage = choice('待确认', ['上电', '初始化', '启动', '加速', '稳定运行', '减速', '停机', '复位', '调试', '参数写入', '通信建立'])
  const repeat = choice('待确认', ['每次出现', '间歇出现', '持续存在', '仅出现一次', '暂未复现'])
  main.append(topicField, field('发生阶段', stage), field('出现规律', repeat))

  const detail = el('textarea', 'textarea ticket-description')
  detail.rows = 2
  detail.maxLength = 12000
  const detailField = field('现场简述', detail, 'record-detail')
  const counter = el('span', 'record-count')
  detailField.append(counter)
  const extra = el('details', 'record-extra')
  const extraTitle = el('summary', '', '数据对比与检查记录')
  const extraIndicator = el('span')
  extraTitle.append(extraIndicator)
  const item = line('如输出频率、P00.00', 100)
  const expected = line('给定值', 100)
  const observed = line('反馈值', 100)
  const unit = line('选填', 32)
  const list = el('datalist')
  list.id = 'record-units-' + ++nextId
  for (const u of ['Hz', 'V', 'A', 'kW', 'r/min', 'ms', 's', '%', '℃', 'mm', '脉冲']) list.append(new Option(u, u))
  unit.setAttribute('list', list.id)
  const readings = el('div', 'record-readings')
  readings.append(field('信号或参数', item), field('期望值', expected), field('实际值', observed), field('单位', unit))
  const checked = line('填写已完成的检查及结果', 1000)
  const next = line('填写待确认事项或下一步', 1000)
  const more = el('div', 'record-more')
  more.append(readings, list, field('已检查及结果', checked), field('待跟进', next))
  extra.append(extraTitle, more)
  const bottom = el('div', 'record-bottom')
  bottom.append(extra, preview)
  root.append(head, main, detailField, bottom)

  let mode: RecordMode = '故障排查'
  const fields = [topic, stage, repeat, detail, item, expected, observed, unit, checked, next]
  const measurement = [item, expected, observed, unit]
  function read() {
    const scene = recordModes[mode]
    const raw = detail.value.trim()
    const description = [topic.value, raw].filter(Boolean).join(' · ')
    const first = description.split(/\r?\n/)[0]
    const evidence = measurement.some(c => c.value.trim())
    const lines = [
      scene.first + '：' + (description || '待补充'),
      '发生阶段：' + (stage.value || '待确认') + '　出现规律：' + (repeat.value || '待确认'),
    ]
    if (evidence) {
      const suffix = unit.value.trim() ? ' ' + unit.value.trim() : ''
      const value = (v: string) => v.trim() ? v.trim() + suffix : '待确认'
      lines.push('数据对比：' + (item.value.trim() || '待补充') + '　期望 ' + value(expected.value) + '　实际 ' + value(observed.value))
    }
    if (checked.value.trim()) lines.push('已检查及结果：' + checked.value.trim())
    if (next.value.trim()) lines.push('待跟进：' + next.value.trim())
    const text = lines.join('\n')
    // Template headings, follow-up plans and tool output are not search terms.
    const search = raw.split('【常用工具计算结果】')[0].trim()
    const searchSymptom = search || topic.value
    let error = ''
    let focus: HTMLElement = detail
    if (!searchSymptom || (!topic.value && !search.split(/\r?\n/).some(l => l.trim() && !l.trim().endsWith('：')))) {
      error = '请填写简述或选择一个' + scene.topic + '。'
    } else if (evidence && !item.value.trim()) {
      error = '请填写对比的信号或参数。'
      focus = item
    } else if (evidence && !expected.value.trim() && !observed.value.trim()) {
      error = '期望值和实际值至少填写一项。'
      focus = observed
    } else if (text.length > 12000) {
      error = '标准记录超过 12,000 字，请精简后再提交。'
    }
    return { text, searchSymptom, title: first || searchSymptom, error,
      focus() { if (extra.contains(focus)) extra.open = true; focus.focus() } }
  }
  function refresh() {
    const record = read()
    display.textContent = record.text
    counter.textContent = record.text.length.toLocaleString() + ' / 12,000'
    counter.classList.toggle('is-error', record.text.length > 12000)
    const count = [...measurement, checked, next].filter(input => input.value.trim()).length
    extraIndicator.textContent = count ? '已填 ' + count + ' 项' : '选填'
  }
  function changeMode(value: RecordMode) {
    const last = topic.value
    mode = value
    const scene = recordModes[mode]
    heading.textContent = mode === '故障排查' ? '现场现象与工况' : mode === '参数咨询' ? '调试目标与工况' : '通话记录与工况'
    topicField.firstElementChild!.textContent = scene.topic
    replaceSelectOptions(topic, new Option('选择常见项', ''), ...scene.choices.map(c => new Option(c, c)))
    // Never silently discard a confirmed observation when switching the intake scenario.
    if (last && !Array.from(topic.options).some(o => o.value === last)) topic.add(new Option(last, last))
    topic.value = last
    detail.placeholder = scene.hint
    refresh()
  }
  function clear() {
    for (const input of fields) input.value = ''
    preview.open = extra.open = false
    changeMode('故障排查')
  }
  root.addEventListener('input', refresh)
  root.addEventListener('change', refresh)
  changeMode(mode)
  return {
    element: root, detail, read, clear, changeMode, refresh,
    dirty: () => fields.some(c => c.value.trim()),
    known: () => ({
      timing: !!(stage.value && repeat.value),
      checked: !!checked.value.trim(),
      readings: !!(item.value.trim() && observed.value.trim()),
    }),
    /** Replaces the last customer request and keeps other plans. False when the field has no room left. */
    followUp(text: string) {
      const kept = next.value.split(/；?待客户补充：/)[0].trim()
      const value = [kept, text].filter(Boolean).join('；')
      if (value.length > next.maxLength) return false
      next.value = value
      extra.open = true
      next.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    },
    disable(value: boolean) { for (const input of fields) input.disabled = value },
  }
}
