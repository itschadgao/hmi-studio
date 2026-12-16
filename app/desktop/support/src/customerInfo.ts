import { createNativeSelect } from './nativeSelect'
import { lineLabel } from './packSource'
import type { RecordMode } from './intakeRecord'
import type { PackInfoDto, PackLine } from './types'
import { showToast } from './ui'
import './styles/local-cases.css'

/** What the form already answers. Choosing a series is not a full model, so it never ticks the nameplate. */
export interface KnownInfo {
  fault: boolean
  load: boolean
  timing: boolean
  readings: boolean
  checked: boolean
}

interface Ask {
  /** Short name, used in the ticket's follow-up note. */
  name: string
  text: string
  known?: keyof KnownInfo
  /** Only worth asking for faults, or only for parameter questions. */
  only?: '故障' | '参数'
}

const common: Ask[] = [
  { name: '发生时机', text: '故障发生在上电、启动、运行、减速还是停机时，是否每次都出现', known: 'timing', only: '故障' },
  { name: '已做检查', text: '已经做过哪些检查或更换，结果如何', known: 'checked' },
  { name: '故障前的改动', text: '故障前是否改过参数、接线或程序，设备是新装还是已运行一段时间', only: '故障' },
]

const asks: Record<PackLine, Ask[]> = {
  vfd: [
    { name: '变频器铭牌', text: '变频器铭牌照片，要看清完整型号、功率、输入电压和序列号' },
    { name: '故障代码与记录', text: '键盘上显示的故障代码照片，以及最近几次的故障记录', known: 'fault', only: '故障' },
    { name: '故障时运行数据', text: '故障时的运行频率、输出电流和母线电压', known: 'readings', only: '故障' },
    { name: '电机铭牌', text: '电机铭牌照片，要看清功率、额定电压、额定电流和转速' },
    { name: '负载情况', text: '带的是什么负载，是否需要快速启停或低速大力矩', known: 'load' },
    { name: '启停与调速方式', text: '启停和调速方式：键盘、端子、模拟量还是通讯' },
    { name: '调试目标与当前参数', text: '想实现的效果，以及相关参数的编号和当前值', only: '参数' },
    { name: '参数清单', text: '改动过的参数清单，或参数备份文件' },
    { name: '接线照片', text: '主回路和控制端子的接线照片，电机电缆大约多长，是否接了制动电阻' },
  ],
  servo: [
    { name: '驱动器与电机铭牌', text: '驱动器和电机的铭牌照片，两边都要看清完整型号' },
    { name: '完整报警代码', text: '面板上显示的完整报警代码照片，含主码和子码，例如 Er02-0', known: 'fault', only: '故障' },
    { name: '报警时运行数据', text: '报警时的转速、转矩或负载率、母线电压', known: 'readings', only: '故障' },
    { name: '编码器与线缆', text: '编码器类型，编码器线和动力线的长度，是否走拖链、有没有中间接头' },
    { name: '控制方式与上位机', text: '控制方式：脉冲、模拟量还是总线；上位控制器的品牌和型号' },
    { name: '机械结构', text: '机械结构：丝杠、皮带或减速机，是否垂直轴，电机是否带抱闸' },
    { name: '调试目标与当前参数', text: '想实现的效果，以及相关参数的编号和当前值', only: '参数' },
    { name: '软件版本与参数文件', text: '驱动器软件版本，调试软件导出的参数文件，有条件时附波形截图' },
  ],
  plc: [
    { name: 'CPU 与模块型号', text: 'CPU 和扩展模块的铭牌照片，要看清完整型号和固件版本' },
    { name: '指示灯与错误码', text: '模块指示灯状态照片，以及编程软件里的错误码或诊断信息截图', known: 'fault', only: '故障' },
    { name: '编程软件版本', text: '编程软件的名称和版本' },
    { name: '通讯设置', text: '用到通讯时，对方设备、协议、地址和波特率等设置，以及接线方式' },
    { name: '相关变量数值', text: '异常时相关变量的期望值和实际值', known: 'readings' },
    { name: '功能与指令名称', text: '想实现的功能，以及用到的指令或功能块名称', only: '参数' },
    { name: '程序文件', text: '能复现问题的程序文件，或相关程序段截图' },
  ],
}

export function customerAsks(line: PackLine, mode: RecordMode): Ask[] {
  const skip = mode === '参数咨询' ? '故障' : '参数'
  return [...asks[line], ...common].filter(item => item.only !== skip)
}

/** The product line of a series, only when the loaded packs leave no doubt. */
export function lineOfSeries(pack: PackInfoDto | null, series: string): PackLine | undefined {
  if (series) {
    const lines = new Set(pack?.members?.filter(item => item.product_series.includes(series)).map(item => item.line))
    if (lines.size === 1) return [...lines][0]
  }
  if (pack?.filter && pack.filter !== 'all') return pack.filter
  return pack?.members?.length === 1 ? pack.members[0].line : undefined
}

export function customerMessage(items: readonly string[]): string {
  return ['您好，为了尽快判断问题，麻烦补充以下资料：', ...items.map((text, i) => i + 1 + '. ' + text),
    '照片请拍清楚文字，暂时没有的可以先说明。'].join('\n')
}

export function createCustomerInfo(onFollowUp: (text: string) => boolean) {
  const element = document.createElement('section')
  element.className = 'customer-info'
  const head = document.createElement('div')
  head.className = 'customer-info-head'
  const title = document.createElement('h2')
  title.textContent = '还要向客户索要'
  const choice = createNativeSelect()
  choice.setAttribute('aria-label', '索要资料的产品类型')
  for (const line of ['vfd', 'servo', 'plc'] as const) choice.append(new Option(lineLabel(line), line))
  head.append(title, choice)
  const list = document.createElement('ul')
  const foot = document.createElement('div')
  foot.className = 'customer-info-foot'
  function action(text: string, run: () => void) {
    const node = document.createElement('button')
    node.type = 'button'
    node.className = 'btn'
    node.textContent = text
    node.addEventListener('click', run)
    return node
  }
  const left = document.createElement('span')
  left.setAttribute('role', 'status')
  const copy = action('复制给客户', () => {
    navigator.clipboard.writeText(customerMessage(open().map(item => item.text)))
      .then(() => showToast('索要清单已复制，可直接发给客户', 'success'), () => showToast('复制失败，请重试', 'error'))
  })
  const follow = action('记入待跟进', () => {
    if (onFollowUp('待客户补充：' + open().map(item => item.name).join('、'))) showToast('已写入本工单的待跟进', 'success')
    else showToast('待跟进已写满，请先精简内容', 'info')
  })
  foot.append(copy, follow, left)
  element.append(head, list, foot)

  let mode: RecordMode = '故障排查'
  let known: Partial<KnownInfo> = {}
  // A tick by hand always wins over what the form suggests.
  const manual = new Map<string, boolean>()
  const items = () => customerAsks(choice.value as PackLine, mode)
  const isDone = (item: Ask) => manual.get(item.text) ?? !!(item.known && known[item.known])
  const open = () => items().filter(item => !isDone(item))
  let shown = ''

  function render() {
    const key = choice.value + mode
    if (key !== shown) {
      shown = key
      list.replaceChildren(...items().map(item => {
        const row = document.createElement('li')
        const label = document.createElement('label')
        const tick = document.createElement('input')
        tick.type = 'checkbox'
        tick.addEventListener('change', () => { manual.set(item.text, tick.checked); render() })
        const text = document.createElement('span')
        text.textContent = item.text
        label.append(tick, text)
        row.append(label)
        return row
      }))
    }
    items().forEach((item, i) => {
      const label = list.children[i].firstElementChild!
      const done = isDone(item)
      label.classList.toggle('is-done', done)
      label.querySelector('input')!.checked = done
    })
    const count = open().length
    left.textContent = count ? '还缺 ' + count + ' 项，已有的请勾选' : '资料已齐'
    copy.disabled = follow.disabled = !count
  }
  // This panel keeps its own state. Ticking a box must not mark the intake draft as edited.
  for (const type of ['input', 'change']) element.addEventListener(type, event => event.stopPropagation())
  choice.addEventListener('change', render)
  render()
  return {
    element,
    update(next: { mode?: RecordMode; known?: Partial<KnownInfo> }) {
      mode = next.mode ?? mode
      known = next.known ?? known
      render()
    },
    setLine(line?: PackLine) { if (line) { choice.value = line; render() } },
    clear() { manual.clear(); known = {}; render() },
  }
}
