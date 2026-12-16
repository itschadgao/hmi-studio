import { trimNumber } from '../convert.ts'
import { simulateMarks, type Registration } from './registration.ts'
import { simulateTension, type Tension } from './tension.ts'
import { simulateAxes, type Coordination } from './coordination.ts'

export type Cell = string | number | null
export interface Plot { title: string; keys: string[]; tolerance?: number }
export interface Report {
  summary: string; warnings: string[]; facts: [string, string][]
  columns: Record<string, [string, string]>; rows: Record<string, Cell>[]
  x: string; focus: number; plots: Plot[]; event?: [number, number, string]
}

export const fmt = (v: number, digits = 2) => v !== 0 && Math.abs(v) < 10 ** -digits ? v.toExponential(2) : trimNumber(v, digits)
const time = (ms: number | null) => ms === null ? '未恢复' : fmt(ms, 1) + ' ms'

export function markReport(c: Registration): Report {
  const r = simulateMarks(c)
  const warnings: string[] = []
  if (r.lost) warnings.push(r.lost + ' 件超出捕获窗口，已冻结对应修正。')
  if (r.missed) warnings.push('漏标 ' + r.missed + ' 件，仿真保留真实偏差，测量值留空。')
  if (c.changeAt > c.count || (c.missing && c.missAt > c.count)) warnings.push('部分扰动起点在生产件数以外，本次未触发。')
  if (c.delay !== c.compensate) warnings.push('延时补偿与检测延时不同，升降速会改变测量偏差。')
  const later = r.rows.slice(c.changeAt - 1).find(row => row.bad)
  return {
    summary: '限幅纠偏超差 ' + r.bad + ' 件，整量纠偏超差 ' + r.directBad + ' 件，不纠偏超差 ' + r.openBad + ' 件。',
    warnings, facts: [['限幅纠偏合格率', fmt((c.count - r.bad) / c.count * 100, 1) + '%'], ['最大绝对偏差', fmt(r.peak, 3) + ' mm'],
      ['漏标 / 窗口外', r.missed + ' / ' + r.lost + ' 件'], ['扰动后持续合格', c.changeAt > c.count ? '未触发' : r.recovery === null ? '未恢复' : r.recovery + ' 件后']],
    x: 'piece', focus: (later?.piece ?? r.rows.find(row => row.bad)?.piece ?? 1) - 1,
    ...(c.changeAt <= c.count ? { event: [c.changeAt, c.changeAt, '接料 / 变速'] as [number, number, string] } : {}),
    columns: { piece: ['件号', '件'], error: ['限幅纠偏', 'mm'], directError: ['整量纠偏', 'mm'], raw: ['不纠偏', 'mm'],
      state: ['检测', ''], measured: ['测得残差', 'mm'], delta: ['下件修正', 'mm'], correction: ['已补相位', 'mm'],
      speed: ['线速度', 'm/min'], quality: ['限幅判定', ''] },
    rows: r.rows.map(({ bad, ...row }) => ({ ...row, quality: bad ? '超差' : '合格' })),
    plots: [{ title: '实际偏差', keys: ['error', 'directError', 'raw'], tolerance: c.tolerance },
      { title: '纠偏量', keys: ['delta', 'measured', 'correction'] }],
  }
}

export function tensionReport(c: Tension): Report {
  const { closed: r, open, disturbance, release } = simulateTension(c)
  const warnings: string[] = []
  if (r.low === 0) warnings.push('闭环张力降至零，出现松料。')
  if (r.atStop) warnings.push('浮辊已到行程边界，位置反馈受限。')
  if (r.limitedMs) warnings.push('电机转矩限幅累计 ' + fmt(r.limitedMs, 1) + ' ms。')
  if (r.peakRpm > c.maxSpeed) warnings.push('峰值转速 ' + fmt(r.peakRpm, 0) + ' rpm 超过所填最高转速。')
  if (r.worst > open.worst + 1e-6) warnings.push('闭环最大偏差大于仅前馈，可比较不同增益和滞后时间。')
  const issues = [open.low === 0 && '松料', open.limitedMs > 0 && '转矩限幅', open.atStop && '浮辊触限', open.peakRpm > c.maxSpeed && '超速'].filter(Boolean)
  if (issues.length) warnings.push('仅前馈对照组出现' + issues.join('、') + '。')
  const focus = r.rows.reduce((index, row, i, rows) =>
    Math.abs(row.force - row.target) > Math.abs(rows[index]!.force - rows[index]!.target) ? i : index, 0)
  return {
    summary: '闭环最大偏差 ' + fmt(r.worst) + ' N，仅前馈时为 ' + fmt(open.worst) + ' N。' +
      (c.load ? '撤除扰动后保持在 ±5% 内至匀速结束，至少 50 ms，计为恢复。' : ''),
    warnings, facts: [['张力范围 N', fmt(r.low, 1) + ' – ' + fmt(r.peak, 1)], ['扰动后恢复', c.load === 0 ? '无扰动' : time(r.recoveryMs)],
      ['末端卷径', fmt(r.rows.at(-1)!.diameter) + ' mm'], c.feedback ? ['浮辊最大偏移', fmt(r.maxPosition) + ' mm'] : ['限幅时间', time(r.limitedMs)]],
    x: 'time', focus, ...(c.load ? { event: [disturbance, release, '转矩扰动'] as [number, number, string] } : {}),
    columns: { time: ['时间', 's'], force: ['闭环张力', 'N'], open: ['仅前馈', 'N'], target: ['张力给定', 'N'],
      torque: ['电机转矩', 'N·m'], baseTorque: ['前馈组转矩', 'N·m'], rpm: ['电机转速', 'rpm'], diameter: ['卷径', 'mm'],
      speed: ['线速度', 'm/min'], x: ['浮辊位置', 'mm'], limit: ['闭环限幅', ''] },
    rows: r.rows.map(({ limited, ...row }, i) => ({ ...row, open: open.rows[i]!.force, baseTorque: open.rows[i]!.torque, limit: limited ? '是' : '否' })),
    plots: [{ title: '张力', keys: ['force', 'open', 'target'] }, { title: '电机转矩', keys: ['torque', 'baseTorque'] },
      ...(c.feedback ? [{ title: '浮辊位置', keys: ['x'], tolerance: c.travel }] : []),
      { title: '卷径', keys: ['diameter'] }, { title: '电机转速', keys: ['rpm'] }],
  }
}

export function axisReport(c: Coordination): Report {
  const { coupled: r, independent: base, masterTime } = simulateAxes(c)
  const warnings: string[] = []
  if (r.slack) warnings.push('有料段张力降至零，请检查前后辊速差。')
  for (const a of r.rollers) {
    if (a.limitMs) warnings.push(a.id + ' 轴指令限幅 ' + a.limitMs + ' ms。')
    if (a.peakSpeed > a.maxV + 1e-6) warnings.push(a.id + ' 轴被负载带动，实际峰值 ' + fmt(a.peakSpeed) + ' mm/s 超过指令上限。')
  }
  if (r.peak > base.peak + 1e-6) warnings.push('耦合后峰值偏差增大，请比较轴间增益和各轴延时。')
  const err = (x: number) => fmt(x < 1e-9 ? 0 : x, 3)
  const steps = Math.ceil(masterTime * 1000)
  return {
    summary: (r.peak > c.tolerance ? '轴间位置差超出公差。' : '轴间位置差在公差内。') +
      '耦合峰值 ' + err(r.peak) + ' mm，独立跟随 ' + err(base.peak) + ' mm，均折算到料带侧。',
    warnings, facts: [['最大位置差', err(r.peak) + ' mm'], ['轴间超差累计', r.outMs + ' ms'],
      ['停车后恢复同步', time(r.recoveryMs)], ['料段最大张力', fmt(r.maxTension) + ' N']],
    x: 'time', focus: r.peakAt, ...(c.drag ? { event: [steps * 0.0004, steps * 0.0006, '中辊阻力'] as [number, number, string] } : {}),
    columns: { time: ['时间', 's'], spread: ['耦合轴间差', 'mm'], base: ['独立轴间差', 'mm'],
      a: ['A 跟随误差', 'mm'], b: ['B 跟随误差', 'mm'], c: ['C 跟随误差', 'mm'],
      ab: ['A–B 张力', 'N'], bc: ['B–C 张力', 'N'], va: ['A 轴速度', 'mm/s'], vb: ['B 轴速度', 'mm/s'],
      vc: ['C 轴速度', 'mm/s'], speed: ['主轴速度', 'mm/s'], master: ['主轴位置', 'mm'] },
    rows: r.rows.map((row, i) => ({ ...row, base: base.rows[i]!.spread })),
    plots: [{ title: '同步偏差', keys: ['spread', 'base'], tolerance: c.tolerance },
      { title: '跟随误差', keys: ['a', 'b', 'c'] }, { title: '料段张力', keys: ['ab', 'bc'] },
      { title: '轴速度', keys: ['va', 'vb', 'vc', 'speed'] }],
  }
}

export function reportCsv(r: Report) {
  const keys = Object.keys(r.columns)
  const header = keys.map(k => {
    const [label, unit] = r.columns[k]!
    return unit ? label + ' (' + unit + ')' : label
  })
  // Headers and state names are fixed strings. User input only reaches numeric cells.
  return [header.join(','), ...r.rows.map(row => keys.map(k => {
    const cell = row[k]
    return typeof cell === 'number' ? String(+cell.toPrecision(12)) : cell ?? ''
  }).join(','))].join('\r\n')
}
