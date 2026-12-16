import type { ProjectDesign } from './model.ts'

export type IndustryTemplateId = 'water' | 'manufacturing' | 'production' | 'hvac' | 'power' | 'logistics' | 'batch'

export const industryTemplates = [
  { id: 'water', name: '市政水处理', description: '水池流程与出水水质', defaultStyle: 'light' },
  { id: 'manufacturing', name: '离散制造', description: '工位矩阵与生产节拍', defaultStyle: 'dark' },
  { id: 'production', name: '食品灌装', description: '灌装线与批次配方', defaultStyle: 'light' },
  { id: 'hvac', name: '楼宇暖通', description: '送回风回路与温湿度', defaultStyle: 'light' },
  // The last three come from the PLC Studio style packs power-navy, logistics-flow and batch-recipe.
  { id: 'power', name: '配电储能', description: '母线单线图与电量', defaultStyle: 'dark' },
  { id: 'logistics', name: '仓储物流', description: '输送分拣与库位', defaultStyle: 'light' },
  { id: 'batch', name: '配料批次', description: '料仓称重与配方步骤', defaultStyle: 'light' },
] as const satisfies ReadonlyArray<{ id: IndustryTemplateId; name: string; description: string; defaultStyle: ProjectDesign['style'] }>

export function isIndustryTemplate(industry: string): industry is IndustryTemplateId {
  return industryTemplates.some(template => template.id === industry)
}

export type Palette = { base: string; header: string; ink: string; accent: string; tint: string; pipe: string; paper: string; edge: string; muted: string; headerInk: string; headerMuted: string; buttonFill: string; buttonInk: string }

type Metric = readonly [measurement: string, setting: string, unit: string, sample: number, setpoint: number, maximum: number]
interface Station {
  title: string
  overview: string
  detail: string
  equipment: string
  circuit: string
  stages: readonly string[]
  metrics: readonly Metric[]
  light: Palette
  dark: Palette
  contrast: Palette
}

export const stations: Record<IndustryTemplateId, Station> = {
  water: {
    title: '净水处理站', overview: '净水总览', detail: '水质设定', equipment: '提升泵', circuit: '净水处理流程',
    stages: ['原水池', '混凝池', '滤池', '清水池'],
    metrics: [['进水流量', '目标进水流量', 'm³/h', 128, 130, 1200], ['出水浊度', '浊度上限', 'NTU', 0.6, 1, 50],
      ['清水液位', '液位上限', '%', 72, 85, 100], ['出水余氯', '目标余氯', 'mg/L', 0.4, 0.5, 10]],
    light: { base: '#e8f2f5', header: '#153e50', ink: '#173f4a', accent: '#096a80', tint: '#cbe8ef', pipe: '#509bab', paper: '#ffffff', edge: '#bac9c9', muted: '#435b60', headerInk: '#ffffff', headerMuted: '#cddbdd', buttonFill: '#153e50', buttonInk: '#ffffff' }, dark: { base: '#20252c', header: '#151a21', ink: '#f0f3f6', accent: '#7cd7e4', tint: '#363f4b', pipe: '#7cd7e4', paper: '#24343b', edge: '#536f78', muted: '#c2d8dc', headerInk: '#ffffff', headerMuted: '#b8d5dc', buttonFill: '#151a21', buttonInk: '#ffffff' }, contrast: { base: '#101211', header: '#181a18', ink: '#ffffff', accent: '#55e5f2', tint: '#30312c', pipe: '#55e5f2', paper: '#172e33', edge: '#93dae4', muted: '#daf7fa', headerInk: '#ffffff', headerMuted: '#bbf5fa', buttonFill: '#181a18', buttonInk: '#ffffff' },
  },
  manufacturing: {
    title: '柔性制造单元', overview: '工位总览', detail: '工单设定', equipment: '工作单元', circuit: '工位节拍',
    stages: ['自动上料', '数控加工', '视觉检测', '成品缓存'],
    metrics: [['上料节拍', '目标上料节拍', 's', 16, 18, 600], ['加工节拍', '目标加工节拍', 's', 24, 25, 600],
      ['合格率', '目标合格率', '%', 98, 99, 100], ['完成件数', '工单计划量', '件', 248, 600, 9999]],
    light: { base: '#eeedf5', header: '#30334f', ink: '#292d47', accent: '#515297', tint: '#e2e0f3', pipe: '#8788ba', paper: '#ffffff', edge: '#c4c2d5', muted: '#51516a', headerInk: '#ffffff', headerMuted: '#d3d1ea', buttonFill: '#30334f', buttonInk: '#ffffff' }, dark: { base: '#20252c', header: '#151a21', ink: '#f0f3f6', accent: '#b8b8ff', tint: '#363f4b', pipe: '#b8b8ff', paper: '#302f40', edge: '#676480', muted: '#d0cde1', headerInk: '#ffffff', headerMuted: '#d3d0ed', buttonFill: '#151a21', buttonInk: '#ffffff' }, contrast: { base: '#101211', header: '#181a18', ink: '#ffffff', accent: '#d6c6ff', tint: '#30312c', pipe: '#d6c6ff', paper: '#282137', edge: '#c6b4ef', muted: '#eee5ff', headerInk: '#ffffff', headerMuted: '#e7dcff', buttonFill: '#181a18', buttonInk: '#ffffff' },
  },
  production: {
    title: '饮品灌装线', overview: '灌装总览', detail: '批次配方', equipment: '灌装机', circuit: '瓶装工序',
    stages: ['理瓶', '定量灌装', '旋盖', '装箱'],
    metrics: [['单瓶灌装量', '目标容量', 'mL', 498, 500, 5000], ['产线速度', '额定产速', '瓶/min', 126, 130, 1200],
      ['料罐液位', '补料液位', '%', 76, 24, 100], ['料液温度', '目标料温', '℃', 23, 24, 100]],
    light: { base: '#f6f0e5', header: '#4b3b2a', ink: '#4a3824', accent: '#93501d', tint: '#f4dfbc', pipe: '#bd8650', paper: '#ffffff', edge: '#d6c4aa', muted: '#695342', headerInk: '#ffffff', headerMuted: '#ead8c6', buttonFill: '#4b3b2a', buttonInk: '#ffffff' }, dark: { base: '#20252c', header: '#151a21', ink: '#f0f3f6', accent: '#efc084', tint: '#363f4b', pipe: '#efc084', paper: '#3d322a', edge: '#806a54', muted: '#e2d1bd', headerInk: '#ffffff', headerMuted: '#ead4b9', buttonFill: '#151a21', buttonInk: '#ffffff' }, contrast: { base: '#101211', header: '#181a18', ink: '#ffffff', accent: '#ffd079', tint: '#30312c', pipe: '#ffd079', paper: '#35281a', edge: '#e6c385', muted: '#fff0d8', headerInk: '#ffffff', headerMuted: '#ffebc6', buttonFill: '#181a18', buttonInk: '#ffffff' },
  },
  hvac: {
    title: '空调机组 AHU-01', overview: '送回风总览', detail: '机组设定', equipment: '送风机', circuit: '送回风回路',
    stages: ['新风', '过滤', '表冷', '送风'],
    metrics: [['送风温度', '目标送风温度', '℃', 18, 18, 60], ['室内湿度', '目标湿度', '%RH', 52, 50, 100],
      ['风道静压', '静压设定', 'Pa', 186, 200, 4000], ['回风温度', '回风温度上限', '℃', 26, 28, 65]],
    light: { base: '#e9f2ee', header: '#1d473e', ink: '#193f36', accent: '#226c52', tint: '#d5e9dc', pipe: '#69a289', paper: '#ffffff', edge: '#b7cec2', muted: '#435f50', headerInk: '#ffffff', headerMuted: '#c7ddd1', buttonFill: '#1d473e', buttonInk: '#ffffff' }, dark: { base: '#20252c', header: '#151a21', ink: '#f0f3f6', accent: '#9be1bd', tint: '#363f4b', pipe: '#9be1bd', paper: '#293b33', edge: '#5c806d', muted: '#c9dfd2', headerInk: '#ffffff', headerMuted: '#c0ddcb', buttonFill: '#151a21', buttonInk: '#ffffff' }, contrast: { base: '#101211', header: '#181a18', ink: '#ffffff', accent: '#9df3bc', tint: '#30312c', pipe: '#9df3bc', paper: '#1d3024', edge: '#98d7ad', muted: '#e2f9e9', headerInk: '#ffffff', headerMuted: '#c8f4d5', buttonFill: '#181a18', buttonInk: '#ffffff' },
  },
  power: {
    title: '10kV 配电室', overview: '配电总览', detail: '保护设定', equipment: '进线断路器', circuit: '10kV 单线图',
    stages: ['1#进线', '1#变压器', '母联', '馈线柜'],
    metrics: [['母线电压', '电压上限', 'kV', 10.2, 10.5, 12], ['进线电流', '电流上限', 'A', 312, 400, 2000],
      ['有功功率', '功率上限', 'kW', 4860, 6000, 20000], ['变压器温度', '温度报警值', '℃', 68, 95, 150]],
    light: { base: '#e8edf4', header: '#14284a', ink: '#13223a', accent: '#0b6a85', tint: '#d3e0ee', pipe: '#4a6d96', paper: '#ffffff', edge: '#b6c4d6', muted: '#40516a', headerInk: '#ffffff', headerMuted: '#c6d3e4', buttonFill: '#14284a', buttonInk: '#ffffff' }, dark: { base: '#0a1628', header: '#0d1c33', ink: '#e6eef7', accent: '#22d3ee', tint: '#1b2f4c', pipe: '#5b85b5', paper: '#12233b', edge: '#2c4566', muted: '#a9bdd3', headerInk: '#ffffff', headerMuted: '#b8c9dc', buttonFill: '#0d1c33', buttonInk: '#ffffff' }, contrast: { base: '#101211', header: '#181a18', ink: '#ffffff', accent: '#5fe8ff', tint: '#30312c', pipe: '#5fe8ff', paper: '#14263a', edge: '#8fc6e6', muted: '#dcf2ff', headerInk: '#ffffff', headerMuted: '#c4ecff', buttonFill: '#181a18', buttonInk: '#ffffff' },
  },
  logistics: {
    title: '配送中心 DC-01', overview: '输送总览', detail: '分拣设定', equipment: '主输送线', circuit: '入库到出库',
    stages: ['入库扫码', '交叉带分拣', '立体库', '出库月台'],
    metrics: [['输送速度', '目标速度', 'm/min', 90, 90, 180], ['分拣效率', '目标效率', '件/h', 4200, 4500, 9999],
      ['库位占用', '占用上限', '%', 73, 90, 100], ['待出库订单', '订单预警值', '单', 36, 80, 999]],
    light: { base: '#eef2ec', header: '#1f3d2b', ink: '#1d2620', accent: '#1a6e40', tint: '#dbe8dc', pipe: '#6f8574', paper: '#ffffff', edge: '#c1ccc2', muted: '#4c5e50', headerInk: '#ffffff', headerMuted: '#cfe0d3', buttonFill: '#1f3d2b', buttonInk: '#ffffff' }, dark: { base: '#20252c', header: '#151a21', ink: '#f0f3f6', accent: '#8fdcaa', tint: '#363f4b', pipe: '#8fdcaa', paper: '#26362c', edge: '#5b7a64', muted: '#c8dccd', headerInk: '#ffffff', headerMuted: '#c2dcc9', buttonFill: '#151a21', buttonInk: '#ffffff' }, contrast: { base: '#101211', header: '#181a18', ink: '#ffffff', accent: '#8ff0b0', tint: '#30312c', pipe: '#8ff0b0', paper: '#1a2e21', edge: '#93d6a8', muted: '#e0f8e6', headerInk: '#ffffff', headerMuted: '#c6f2d3', buttonFill: '#181a18', buttonInk: '#ffffff' },
  },
  batch: {
    title: '配料系统 BATCH-01', overview: '批次总览', detail: '配方设定', equipment: '搅拌罐', circuit: '配料流程',
    stages: ['原料加料', '称重配料', '搅拌保温', '出料'],
    metrics: [['称重重量', '目标重量', 'kg', 248.5, 250, 1000], ['搅拌转速', '目标转速', 'rpm', 60, 60, 300],
      ['罐内温度', '目标温度', '℃', 45, 45, 120], ['批次进度', '完成阈值', '%', 62, 100, 100]],
    light: { base: '#f0ede8', header: '#4a3f55', ink: '#241f18', accent: '#6d32d6', tint: '#e8e0f3', pipe: '#8a7f70', paper: '#ffffff', edge: '#d3cbbf', muted: '#5e554b', headerInk: '#ffffff', headerMuted: '#ddd3e8', buttonFill: '#4a3f55', buttonInk: '#ffffff' }, dark: { base: '#20252c', header: '#151a21', ink: '#f0f3f6', accent: '#c9b2ff', tint: '#363f4b', pipe: '#c9b2ff', paper: '#322c3d', edge: '#6c6180', muted: '#d8cfe6', headerInk: '#ffffff', headerMuted: '#d6cbea', buttonFill: '#151a21', buttonInk: '#ffffff' }, contrast: { base: '#101211', header: '#181a18', ink: '#ffffff', accent: '#dccbff', tint: '#30312c', pipe: '#dccbff', paper: '#271f36', edge: '#c3b2ec', muted: '#f0e8ff', headerInk: '#ffffff', headerMuted: '#e6dcff', buttonFill: '#181a18', buttonInk: '#ffffff' },
  },
}
