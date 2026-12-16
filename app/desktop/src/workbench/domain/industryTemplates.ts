import { blankProject, newControl, uid, type Control, type Page, type Project, type ProjectDesign } from './model.ts'
import { isIndustryTemplate, stations } from './industryCatalog.ts'

export { industryTemplates, isIndustryTemplate, type IndustryTemplateId } from './industryCatalog.ts'

type Box = [x: number, y: number, w: number, h: number]
type Station = typeof stations.water

function colors(station: Station, style: ProjectDesign['style']) {
  return station[style]
}

/** Builds each page from independent, editable HMI controls in device pixels. */
export function createIndustryProject(name: string, design: ProjectDesign, screen: Project['screen'], targetPlatform?: Project['targetPlatform']): Project {
  const project = blankProject(name, design, screen)
  if (targetPlatform) project.targetPlatform = targetPlatform
  if (!isIndustryTemplate(design.industry)) return project

  const industry = design.industry
  const station = stations[industry]
  const theme = colors(station, design.style)
  const portrait = screen.height > screen.width
  const width = portrait ? 480 : 800
  const height = portrait ? 720 : 480
  const sx = screen.width / width
  const sy = screen.height / height
  const integerOnly = targetPlatform === 'flexem'
  // FStudio and EasyBuilder Pro local registers power up at zero; their projects start there too.
  const zeroInitial = integerOnly || targetPlatform === 'weintek'
  // Preserve tenths of an engineering unit in the FStudio integer register.
  const metrics = station.metrics.map(([measurement, setting, unit, sample, setpoint, maximum]) => {
    const tenths = !Number.isInteger(sample) || !Number.isInteger(setpoint)
    const registerScale = integerOnly && tenths ? 10 : 1
    return { measurement, setting, unit: registerScale === 10 ? '0.1 ' + unit : unit,
      sample, setpoint, maximum: maximum * registerScale, decimals: tenths && !integerOnly ? 1 : 0 }
  })
  const main: Page = { id: uid(), name: station.overview, background: theme.base, controls: [] }
  const detail: Page = { id: uid(), name: station.detail, background: theme.base, controls: [] }
  project.pages = [main, detail]
  const state = station.equipment + '运行'
  {
    for (const { measurement, setting, unit, sample, setpoint } of metrics) {
      for (const [key, value] of [[measurement, sample], [setting, setpoint]] as const) {
        project.variables.push({ id: uid(), name: key, type: 'number', initial: zeroInitial ? 0 : value, note: key + '（' + unit + '），工程本地变量' })
      }
    }
    project.variables.push({ id: uid(), name: state, type: 'switch', initial: zeroInitial ? 0 : 1, note: '机组运行反馈，工程本地位变量' })
  }

  function add(page: Page, kind: Control['kind'], name: string, [x, y, w, h]: Box, fields: Partial<Control>) {
    const left = Math.min(screen.width - 2, Math.round(x * sx))
    const top = Math.min(screen.height - 2, Math.round(y * sy))
    page.controls.push({
      ...newControl(kind, [], design.style), text: '', name, ...fields, x: left, y: top,
      w: Math.min(screen.width - left, Math.max(2, Math.round((x + w) * sx) - left)),
      h: Math.min(screen.height - top, Math.max(2, Math.round((y + h) * sy) - top)),
      fontSize: Math.max(10, Math.min(96, Math.round((fields.fontSize ?? 16) * Math.min(sx, sy)))),
    })
  }
  function rect(page: Page, name: string, box: Box, fill: string, border = fill) {
    add(page, 'rectangle', name, box, { fill, border })
  }
  function label(page: Page, text: string, box: Box, fill: string, color = theme.ink, fontSize = 17, align: Control['align'] = 'left') {
    add(page, 'label', text, box, { text, fill, border: fill, textColor: color, fontSize, align })
  }
  function number(page: Page, i: number, box: Box, fill: string, fontSize: number, editing = false) {
    const { measurement, setting, decimals, maximum } = metrics[i]!
    const binding = editing ? setting : measurement
    const kind = editing ? 'numeric-input' : 'numeric-display'
    add(page, kind, binding, box, {
      text: '', binding, fill, border: editing ? theme.pipe : fill,
      fontSize, textColor: theme.accent, align: editing ? 'center' : 'left', decimals, minimum: 0, maximum,
    })
  }
  function navigation(page: Page, other: Page) {
    const navWidth = portrait ? 122 : 134
    rect(page, '标题栏', [0, 0, width, 74], theme.header)
    rect(page, '标题强调线', [0, 72, width, 2], theme.accent)
    label(page, page === main ? station.overview : station.detail, [17, 6, width - navWidth - 42, 22], theme.header, theme.headerMuted, 14)
    label(page, station.title, [16, 28, width - navWidth - 40, 38], theme.header, theme.headerInk, 28)
    add(page, 'button', other.name, [width - navWidth - 18, 18, navWidth, 38], {
      text: other.name, fill: theme.buttonFill, border: theme.accent, textColor: theme.buttonInk, fontSize: 18,
      action: { kind: 'navigate', pageId: other.id, variable: '', value: 0 },
    })
  }
  function metric(page: Page, i: number, [x, y, w, h]: Box, fill = theme.paper) {
    const { measurement: title, unit } = metrics[i]!
    rect(page, title + '阴影', [x + 2, y + 2, w - 2, h - 2], theme.edge)
    rect(page, title + '读数区', [x, y, w - 2, h - 2], fill)
    rect(page, title + '强调线', [x, y, w - 2, 4], theme.accent)
    label(page, title + ' / ' + unit, [x + 6, y + 5, w - 12, 25], fill, theme.muted, 15)
    number(page, i, [x + 6, y + 31, w - 12, h - 36], fill, 30)
  }
  function rowOfMetrics(indices: number[], y: number, h: number, columns: number) {
    const w = (width - 32 - (columns - 1) * 8) / columns
    for (const [pos, i] of indices.entries()) metric(main, i, [16 + (pos % columns) * (w + 8), y + Math.floor(pos / columns) * (h + 8), w, h])
  }

  // The process drawing lives in its own coordinate space so a portrait page can reflow its instruments.
  function diagram([x, y, w, h]: Box, baseWidth: number, baseHeight: number) {
    const box = (a: number, b: number, c: number, d: number): Box => [x + a * w / baseWidth, y + b * h / baseHeight, c * w / baseWidth, d * h / baseHeight]
    return {
      shape: (name: string, a: number, b: number, c: number, d: number, fill: string, edge?: string) => rect(main, name, box(a, b, c, d), fill, edge),
      text: (text: string, a: number, b: number, c: number, d: number, fill: string, color: string, size: number, align: Control['align'] = 'center') =>
        label(main, text, box(a, b, c, d), fill, color, size, align),
    }
  }
  navigation(main, detail)
  navigation(detail, main)

  if (industry === 'water') {
    const canvasHeight = portrait ? 244 : 210
    rect(main, '工艺图区', [16, 88, width - 32, canvasHeight], theme.paper)
    rect(main, '工艺标题标记', [24, 96, 4, 24], theme.accent)
    label(main, station.circuit, [32, 96, width - 56, 24], theme.paper, theme.ink, 18)
    const g = diagram([23, 132, width - 46, canvasHeight - 51], 720, 140)
    g.shape('连通水管', 16, 48, 688, 8, theme.pipe)
    for (const [i, stage] of station.stages.entries()) {
      const x = 12 + i * 180
      g.shape(stage + '池壁', x, 18, 152, 80, theme.pipe)
      g.shape(stage + '内壁', x + 5, 19, 142, 73, theme.paper)
      g.shape(stage + '工艺示意', x + 6, 49, 140, 42, theme.tint)
      if (i === 1) {
        g.shape('搅拌轴', x + 74, 19, 5, 54, theme.pipe)
        g.shape('搅拌叶', x + 54, 71, 45, 5, theme.pipe)
      } else if (i === 2) {
        for (const dy of [53, 65, 77]) g.shape('滤层', x + 18, dy, 116, 4, theme.pipe)
      }
      g.text(stage, x - 3, 107, 158, 28, theme.paper, theme.ink, 17)
    }
    rowOfMetrics([0, 1, 2, 3], portrait ? 350 : 310, portrait ? 118 : 104, portrait ? 2 : 4)
  } else if (industry === 'manufacturing') {
    const w = (width - 40) / 2
    const h = portrait ? 239 : 157
    for (const [i, stage] of station.stages.entries()) {
      const x = 16 + (i % 2) * (w + 8)
      const y = 88 + Math.floor(i / 2) * (h + 8)
      const { measurement, unit } = metrics[i]!
      rect(main, stage + '工位看板', [x, y, w, h], theme.paper)
      label(main, 'OP ' + (i + 1) * 10, [x + 11, y + 12, 84, 25], theme.tint, theme.accent, 15, 'center')
      label(main, stage, [x + 7, y + 43, w - 14, 34], theme.paper, theme.ink, 23)
      rect(main, stage + '分隔', [x + 12, y + h - 65, w - 24, 2], theme.edge)
      label(main, measurement + ' / ' + unit, [x + 6, y + h - 52, w * 0.57, 40], theme.paper, theme.muted, 15)
      number(main, i, [x + w * 0.6, y + h - 59, w * 0.37, 50], theme.paper, 28)
    }
  } else if (industry === 'production') {
    const summary: Box = [16, 88, portrait ? width - 32 : 242, portrait ? 95 : 194]
    rect(main, '灌装量主读数', summary, theme.tint)
    label(main, '单瓶灌装量 / mL', [23, 97, 223, 28], theme.tint, theme.muted, 18)
    number(main, 0, portrait ? [251, 102, 183, 62] : [23, 145, 218, 80], theme.tint, 50)
    const panelX = portrait ? 16 : 270
    const panelY = portrait ? 198 : 88
    const panelW = width - 16 - panelX
    rect(main, '灌装线示意', [panelX, panelY, panelW, 194], theme.paper)
    rect(main, '工艺标题标记', [panelX + 8, panelY + 8, 4, 24], theme.accent)
    label(main, station.circuit, [panelX + 16, panelY + 8, panelW - 24, 24], theme.paper, theme.ink, 18)
    const g = diagram([panelX + 8, panelY + 40, panelW - 16, 145], 464, 133)
    g.shape('传送带', 8, 85, 448, 8, theme.pipe)
    for (const [i, stage] of station.stages.entries()) {
      const x = 22 + i * 115
      if (i === 3) {
        g.shape('成品纸箱', x, 37, 73, 46, theme.tint, theme.pipe)
        g.shape('箱体封条', x + 33, 38, 8, 21, theme.pipe)
      } else {
        g.shape(stage + '瓶身', x + 13, 32, 44, 51, theme.tint, theme.pipe)
        g.shape(stage + '瓶颈', x + 24, 19, 22, 16, theme.tint, theme.pipe)
        if (i === 1) {
          g.shape('灌装头', x + 20, 0, 31, 8, theme.pipe)
          g.shape('灌装嘴', x + 30, 6, 9, 13, theme.pipe)
        }
        if (i === 2) g.shape('瓶盖', x + 22, 16, 26, 8, theme.pipe)
      }
      g.text(stage, x - 17, 98, 111, 27, theme.paper, theme.ink, 15)
    }
    rowOfMetrics([1, 2, 3], portrait ? 410 : 298, portrait ? 119 : 116, 3)
  } else if (industry === 'power') {
    // Single-line diagram: one busbar feeding a breaker per bay.
    const canvasHeight = portrait ? 244 : 210
    rect(main, '单线图区', [16, 88, width - 32, canvasHeight], theme.paper)
    rect(main, '工艺标题标记', [24, 96, 4, 24], theme.accent)
    label(main, station.circuit, [32, 96, width - 56, 24], theme.paper, theme.ink, 18)
    const g = diagram([23, 132, width - 46, canvasHeight - 51], 720, 140)
    g.shape('I 段母线', 12, 22, 696, 9, theme.pipe)
    g.text('I 段母线', 12, 0, 160, 20, theme.paper, theme.muted, 13, 'left')
    for (const [i, stage] of station.stages.entries()) {
      const x = 30 + i * 176
      g.shape(stage + '上引线', x + 56, 31, 5, 25, theme.pipe)
      g.shape(stage + '断路器', x + 38, 56, 41, 34, theme.tint, theme.pipe)
      g.shape(stage + '下引线', x + 56, 90, 5, 14, theme.pipe)
      g.text(stage, x - 6, 108, 129, 28, theme.paper, theme.ink, 16)
    }
    rowOfMetrics([0, 1, 2, 3], portrait ? 350 : 310, portrait ? 118 : 104, portrait ? 2 : 4)
  } else if (industry === 'logistics') {
    // Top view of the main conveyor with stations along it, and the AGV lane below.
    const panelW = portrait ? width - 32 : 460
    const panelH = portrait ? 262 : 326
    rect(main, '输送平面图', [16, 88, panelW, panelH], theme.paper)
    rect(main, '工艺标题标记', [24, 96, 4, 24], theme.accent)
    label(main, station.circuit, [32, 96, panelW - 24, 24], theme.paper, theme.ink, 18)
    const g = diagram([22, 139, panelW - 12, panelH - 72], 425, 206)
    for (const [i, stage] of station.stages.entries()) {
      const x = 12 + i * 102
      g.shape(stage + '工位', x, 10, 92, 54, theme.tint, theme.pipe)
      g.text(stage, x + 4, 24, 84, 26, theme.tint, theme.ink, 14)
      g.shape(stage + '接驳', x + 44, 64, 5, 18, theme.pipe)
      g.shape('包裹', x + 32, 90, 28, 14, theme.accent)
    }
    g.shape('主输送线上沿', 8, 82, 409, 4, theme.pipe)
    g.shape('主输送线下沿', 8, 108, 409, 4, theme.pipe)
    g.text('输送方向 →', 8, 118, 200, 24, theme.paper, theme.muted, 14, 'left')
    g.shape('AGV 通道', 8, 152, 409, 40, theme.base, theme.edge)
    g.text('AGV 通道', 16, 160, 140, 24, theme.base, theme.muted, 14, 'left')
    g.shape('AGV 小车', 300, 160, 46, 24, theme.accent)
    if (portrait) rowOfMetrics([0, 1, 2, 3], 367, 106, 2)
    else for (let i = 0; i < 4; i++) metric(main, i, [488, 88 + i * 83, 296, 77])
  } else if (industry === 'batch') {
    // Vessels stacked on the left, recipe steps and readings on the right (ISA-88 batch view).
    const panelW = portrait ? width - 32 : 300
    const panelH = portrait ? 250 : 326
    rect(main, '配料流程图', [16, 88, panelW, panelH], theme.paper)
    rect(main, '工艺标题标记', [24, 96, 4, 24], theme.accent)
    label(main, station.circuit, [32, 96, panelW - 24, 24], theme.paper, theme.ink, 18)
    const g = portrait ? diagram([24, 128, panelW - 16, panelH - 46], 420, 200) : diagram([24, 128, panelW - 16, panelH - 46], 260, 280)
    if (portrait) {
      g.shape('原料仓', 10, 40, 110, 80, theme.tint, theme.pipe)
      g.text('原料仓', 20, 66, 90, 26, theme.tint, theme.ink, 15)
      g.shape('下料管', 120, 76, 40, 6, theme.pipe)
      g.shape('称重斗', 160, 50, 90, 60, theme.tint, theme.pipe)
      g.text('称重斗', 166, 66, 78, 26, theme.tint, theme.ink, 15)
      g.shape('投料管', 250, 76, 30, 6, theme.pipe)
      g.shape('搅拌罐', 280, 20, 130, 130, theme.tint, theme.pipe)
      g.shape('搅拌轴', 343, 14, 5, 100, theme.pipe)
      g.shape('搅拌叶', 310, 110, 70, 6, theme.pipe)
      g.text('搅拌罐', 286, 28, 52, 24, theme.tint, theme.ink, 13)
      g.shape('出料管', 343, 150, 5, 30, theme.pipe)
      g.text('出料', 300, 176, 90, 22, theme.paper, theme.muted, 13)
    } else {
      g.shape('原料仓', 60, 4, 140, 60, theme.tint, theme.pipe)
      g.text('原料仓', 70, 20, 120, 26, theme.tint, theme.ink, 15)
      g.shape('下料管', 127, 64, 6, 28, theme.pipe)
      g.shape('称重斗', 80, 92, 100, 50, theme.tint, theme.pipe)
      g.text('称重斗', 86, 104, 88, 26, theme.tint, theme.ink, 15)
      g.shape('投料管', 127, 142, 6, 24, theme.pipe)
      g.shape('搅拌罐', 50, 166, 160, 86, theme.tint, theme.pipe)
      g.shape('搅拌轴', 127, 160, 6, 72, theme.pipe)
      g.shape('搅拌叶', 95, 226, 70, 6, theme.pipe)
      g.text('搅拌罐', 56, 172, 64, 24, theme.tint, theme.ink, 13)
      g.shape('出料管', 127, 252, 6, 24, theme.pipe)
      g.text('出料', 140, 254, 80, 22, theme.paper, theme.muted, 13, 'left')
    }
    const stepsX = portrait ? 16 : 332
    const stepsY = portrait ? 346 : 88
    const stepsW = width - 16 - stepsX
    rect(main, '配方步骤表', [stepsX, stepsY, stepsW, 150], theme.paper)
    label(main, '配方步骤', [stepsX + 10, stepsY + 4, stepsW - 20, 24], theme.paper, theme.muted, 15)
    for (const [i, stage] of station.stages.entries()) {
      const y = stepsY + 30 + i * 29
      const current = i === 2
      const fill = current ? theme.tint : theme.paper
      rect(main, stage + '步骤行', [stepsX + 6, y, stepsW - 12, 27], fill)
      if (current) rect(main, '当前步骤标记', [stepsX + 6, y, 4, 27], theme.accent)
      label(main, (i + 1) + '. ' + stage, [stepsX + 16, y + 1, stepsW * .6, 25], fill, theme.ink, 15)
      label(main, i < 2 ? '已完成' : current ? '进行中' : '等待', [stepsX + stepsW * .7, y + 1, stepsW * .3 - 16, 25],
        fill, current ? theme.accent : theme.muted, 14, 'right')
    }
    if (portrait) rowOfMetrics([0, 1, 2, 3], 504, 77, 2)
    else {
      const w = (stepsW - 8) / 2
      for (let i = 0; i < 4; i++) metric(main, i, [stepsX + (i % 2) * (w + 8), 246 + Math.floor(i / 2) * 88, w, 80])
    }
  } else {
    const panelW = portrait ? width - 32 : 460
    const panelH = portrait ? 262 : 326
    rect(main, '空气处理机组', [16, 88, panelW, panelH], theme.paper)
    rect(main, '工艺标题标记', [24, 96, 4, 24], theme.accent)
    label(main, station.circuit, [32, 96, panelW - 24, 24], theme.paper, theme.ink, 18)
    const g = diagram([22, 139, panelW - 12, panelH - 72], 425, 206)
    g.shape('送风风道', 10, 45, 404, 13, theme.pipe)
    g.shape('回风立管', 35, 55, 7, 108, theme.pipe)
    g.shape('末端回风立管', 385, 56, 7, 107, theme.pipe)
    g.shape('回风风道', 35, 160, 357, 7, theme.pipe)
    g.text('新风', 1, 11, 63, 25, theme.paper, theme.muted, 15)
    g.text('送风', 357, 11, 63, 25, theme.paper, theme.muted, 15)
    for (const [i, title] of ['过滤段', '表冷段', '风机段'].entries()) {
      const x = 73 + i * 90
      g.shape(title, x, 25, 67, 55, theme.tint, theme.pipe)
      if (i < 2) {
        for (const offset of [13, 26, 39, 52]) g.shape(title + (i ? '盘管' : '滤芯'), x + offset, i ? 31 : 36, 4, i ? 42 : 32, theme.pipe)
        if (i === 1) g.shape('盘管集管', x + 12, 69, 44, 4, theme.pipe)
      } else {
        g.shape('叶轮水平轴', x + 13, 50, 40, 5, theme.pipe)
        g.shape('叶轮竖轴', x + 31, 34, 5, 35, theme.pipe)
      }
      g.text(title, x - 7, 88, 81, 30, theme.paper, theme.ink, 15)
    }
    g.text('回风', 159, 146, 104, 32, theme.paper, theme.muted, 16)
    if (portrait) rowOfMetrics([0, 1, 2, 3], 367, 106, 2)
    else for (let i = 0; i < 4; i++) metric(main, i, [488, 88 + i * 83, 296, 77])
  }

  const footerY = height - 46
  rect(main, '设备状态栏', [0, footerY, width, 46], theme.header)
  rect(main, '状态栏分隔线', [0, footerY, width, 2], theme.accent)
  label(main, station.equipment, [12, footerY + 7, 120, 31], theme.header, theme.headerInk, 17)
  add(main, 'status', state, [138, footerY + 7, width - 154, 31], {
    text: '', binding: state, fill: theme.header, border: theme.header,
    textColor: theme.headerInk, align: 'left', fontSize: 16,
  })

  const top = portrait ? 145 : 128
  const rowHeight = portrait ? 104 : 63
  rect(detail, '表头底色', [16, top - 40, width - 32, 32], theme.tint)
  label(detail, '设定工程', [20, top - 38, width * .40, 30], theme.base, theme.muted, 15)
  label(detail, '设定值', [width * .52, top - 38, width * .25, 30], theme.base, theme.muted, 15, 'center')
  label(detail, '单位', [width * .80, top - 38, width * .15, 30], theme.base, theme.muted, 15, 'center')
  for (const [i, { setting, unit }] of metrics.entries()) {
    const y = top + i * (rowHeight + 6)
    const fieldY = y + (rowHeight - 39) / 2
    rect(detail, setting + '行', [16, y, width - 32, rowHeight], i % 2 ? theme.tint : theme.paper)
    rect(detail, setting + '输入底色', [width * .52, fieldY, width * .25, 39], theme.tint)
    label(detail, setting, [23, fieldY, width * .45, 39], theme.paper, theme.ink, 18)
    number(detail, i, [width * .52, fieldY, width * .25, 39], theme.tint, 22, true)
    label(detail, unit, [width * .80, fieldY, width * .15, 39], theme.paper, theme.muted, 16, 'center')
  }
  label(detail, '参数使用工程本地变量', [16, footerY, width - 32, 38], theme.base, theme.muted, 15)
  return project
}

