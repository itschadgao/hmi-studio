/** PLC texts and tables generated from a cam profile. Pure, like the engine: the backend only writes the result to disk. */
import { couplingOf, platformValues, tappetWindow } from './coupling.ts'
import { curveMeta, evaluate, round, segments, unitText, type CamProfile } from './engine.ts'

export type ExportFormat = 'siemens_scl' | 'codesys_st' | 'twincat_csv' | 'mitsubishi_csv' | 'omron_csv' | 'points_csv' | 'coupling_csv' | 'vdi_report' | 'json'
export const exportFormats: { key: ExportFormat; label: string; vendor: string }[] = [
  { key: 'siemens_scl', label: '博途 SCL 数据块', vendor: '西门子 S7-1500 / S7-1200' },
  { key: 'codesys_st', label: 'CODESYS ST', vendor: 'CODESYS、汇川 InoProShop' },
  { key: 'twincat_csv', label: 'TwinCAT 凸轮表', vendor: '倍福 TwinCAT 3 NC' },
  { key: 'mitsubishi_csv', label: '三菱凸轮数据', vendor: '三菱 GX Works3 Simple Motion' },
  { key: 'omron_csv', label: '欧姆龙凸轮表', vendor: '欧姆龙 Sysmac Studio' },
  { key: 'points_csv', label: '采样点 CSV', vendor: '通用：主轴相位与从轴位置' },
  { key: 'coupling_csv', label: '耦合参数与挺杆表', vendor: 'CODESYS、西门子、倍福参数对照' },
  { key: 'vdi_report', label: 'VDI 2143 分段表', vendor: '工程归档，Excel 可打开' },
  { key: 'json', label: '凸轮工程 JSON', vendor: '可在本工具或 PLC Studio 凸轮编辑器导入' },
]

/** Identifier-safe name for PLC blocks: letters, digits and underscores, not starting with a digit. */
export function plcIdent(name: string): string {
  const ascii = name.normalize('NFKD').replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
  return /^[A-Za-z]/.test(ascii) ? ascii.slice(0, 40) : ('Cam_' + ascii).replace(/_$/, '').slice(0, 40)
}
const fileName = (name: string) => name.replace(/[\\/:*?"<>|]/g, '_')

export function generate(p: CamProfile, format: ExportFormat, now = new Date()): { filename: string; content: string; help: string } {
  const safe = fileName(p.name)
  const id = plcIdent(p.name)
  const count = p.sampleCount
  const rows = Array.from({ length: count }, (_, i) => {
    const x = (p.cycle * i) / (count - 1)
    return { x, ...evaluate(p, x) }
  })
  const f = (v: number, d: number) => round(v, d).toFixed(d)
  const values = platformValues(p), coupling = couplingOf(p)
  const stamp = now.toLocaleString('zh-CN', { hour12: false })
  switch (format) {
    case 'siemens_scl': return {
      filename: `${safe}_TIA_Cam.scl`,
      help: '博途：项目树 › PLC › 外部源文件 › 添加新的外部源文件，选中此文件后右键“从源生成块”。生成 UDT 和数据块，可供 TO_Cam 或自定义功能块使用。' + (p.tappets?.length ? '挺杆由 FB_CamTappet 功能块输出，在循环任务中调用。' : ''),
      content: [
        `// 电子凸轮数据块（HMI Studio 凸轮曲线生成）`,
        `// 曲线：${p.name}  主轴周期：${p.cycle}  转速：${p.rpm} rpm  从轴单位：${p.unit}  点数：${count}  生成：${stamp}`,
        ...(p.coupling ? siemensNotes(p) : []),
        ``,
        `TYPE "UDT_CamPoint_${id}"`, `VERSION : 0.1`, `   STRUCT`,
        `      Master : LReal;   // 主轴相位`, `      Slave : LReal;   // 从轴位置（${p.unit}）`,
        `   END_STRUCT;`, `END_TYPE`, ``,
        `DATA_BLOCK "DB_Cam_${id}"`, `{ S7_Optimized_Access := 'TRUE' }`, `VERSION : 0.1`, `NON_RETAIN`, `   VAR`,
        `      PointCount : Int;`, `      MasterCycle : LReal;`,
        `      Points : Array[0..${count - 1}] of "UDT_CamPoint_${id}";`, `   END_VAR`, ``, `BEGIN`,
        `   PointCount := ${count};`, `   MasterCycle := ${f(p.cycle, 4)};`,
        ...rows.map((r, i) => `   Points[${i}].Master := ${f(r.x, 4)}; Points[${i}].Slave := ${f(r.s, 4)};`),
        `END_DATA_BLOCK`, ``,
        ...tappetBlock(p, id, true),
      ].join('\r\n'),
    }
    case 'codesys_st': return {
      filename: `${safe}_CODESYS.st`,
      help: 'CODESYS / 汇川：把 VAR_GLOBAL CONSTANT 部分粘贴到 GVL，程序模板粘贴到 PRG，再把 Axis_Master、Axis_Slave 换成实际轴，配合 MC_CamTableSelect 和 MC_CamIn 使用。',
      content: [
        `(* 电子凸轮数据与控制模板（HMI Studio 凸轮曲线生成）`,
        `   曲线：${p.name}  主轴周期：${f(p.cycle, 4)}  点数：${count}  生成：${stamp} *)`, ``,
        `VAR_GLOBAL CONSTANT`,
        `    CAM_${id}_COUNT : UINT := ${count};`,
        `    CAM_${id}_CYCLE : LREAL := ${f(p.cycle, 6)};`,
        `    CAM_${id}_MASTER : ARRAY[0..${count - 1}] OF LREAL := [`,
        '        ' + rows.map(r => f(r.x, 6)).join(',\r\n        '), `    ];`,
        `    CAM_${id}_SLAVE : ARRAY[0..${count - 1}] OF LREAL := [`,
        '        ' + rows.map(r => f(r.s, 6)).join(',\r\n        '), `    ];`,
        `END_VAR`, ``,
        `PROGRAM PRG_Cam_${id}`, `VAR`,
        `    fbCamTableSelect : MC_CamTableSelect;`, `    fbCamIn : MC_CamIn;`, `    fbCamOut : MC_CamOut;`,
        `    bSelect : BOOL := TRUE;`, `    bCamIn : BOOL;`, `    bCamOut : BOOL;`,
        `    bInSync : BOOL;`, `    bError : BOOL;`, `    nErrorID : UDINT;`, `END_VAR`, ``,
        `(* SoftMotion 的 CamTable 输入是 MC_CAM_REF：可把上面的点表导入 CODESYS 凸轮编辑器生成凸轮对象，`,
        `   或按控制器手册把 MASTER / SLAVE 数组填入 MC_CAM_REF 后再选择。下面以凸轮对象 Cam_${id} 为例。 *)`,
        ...(p.coupling ? [
          `(* 耦合时的位置：主轴 ${coupling.masterStart}，从轴 ${coupling.slaveStart} ${p.unit}。应先把两轴移到该位置再触发 bCamIn。`,
          `   从轴位置 = SlaveScaling * CAM(MasterScaling * 主轴位置 + MasterOffset) + SlaveOffset。`,
          `   偏移和缩放在重新触发 Execute 后才生效，运行中调相位请用 MC_Phasing。 *)`] : []),
        `fbCamTableSelect(Execute := bSelect, Periodic := ${bool(values.codesys.periodic)}, MasterAbsolute := ${bool(values.codesys.masterAbsolute)}, SlaveAbsolute := ${bool(values.codesys.slaveAbsolute)},`,
        `    Master := Axis_Master, Slave := Axis_Slave, CamTable := Cam_${id});`,
        `fbCamIn(Execute := bCamIn, Master := Axis_Master, Slave := Axis_Slave,`,
        ...(p.coupling ? [`    MasterOffset := ${num(values.codesys.masterOffset)}, SlaveOffset := ${num(values.codesys.slaveOffset)}, MasterScaling := ${num(values.codesys.masterScaling)}, SlaveScaling := ${num(values.codesys.slaveScaling)},`,
          `    StartMode := MC_STARTMODE.${values.codesys.startMode},`] : []),
        `    CamTableID := fbCamTableSelect.CamTableID, InSync => bInSync, Error => bError, ErrorID => nErrorID);`,
        `fbCamOut(Execute := bCamOut, Slave := Axis_Slave);`,
        ...(p.tappets?.length ? [`(* 挺杆：声明 fbTappet : FB_CamTappet_${id}，在同一任务中调用。 *)`,
          `(* fbTappet(Enable := bInSync, MasterPosition := Axis_Master.fActPosition, MasterVelocity := Axis_Master.fActVelocity, MasterStart := 耦合时的主轴位置); *)`] : []), ``,
        ...tappetBlock(p, id, false),
      ].join('\r\n'),
    }
    case 'twincat_csv': return {
      filename: `${safe}_TwinCAT_Cam.csv`,
      help: 'TwinCAT 3：MOTION › Tables 中添加 Cam Table，从 CSV 导入点表。',
      content: [`Master,Slave,SlaveV,SlaveA`, ...rows.map(r => `${f(r.x, 6)},${f(r.s, 6)},${f(r.v, 6)},${f(r.a, 6)}`)].join('\r\n'),
    }
    case 'mitsubishi_csv': return {
      filename: `${safe}_Mitsubishi_Cam.csv`,
      help: '三菱 GX Works3：Simple Motion 模块设置 › 凸轮数据 › 导入 CSV。',
      content: [`"Cam Point No.","Master Angle(deg)","Stroke(${p.unit})"`, ...rows.map((r, i) => `${i + 1},${f(r.x, 4)},${f(r.s, 4)}`)].join('\r\n'),
    }
    case 'omron_csv': return {
      filename: `${safe}_Sysmac_Cam.csv`,
      help: '欧姆龙 Sysmac Studio：配置和设置 › 运动控制设置 › 凸轮数据，添加凸轮表后导入。',
      content: [`Index,Phase,Displacement`, ...rows.map((r, i) => `${i},${f(r.x, 4)},${f(r.s, 4)}`)].join('\r\n'),
    }
    case 'points_csv': return {
      filename: `${safe}_points.csv`,
      help: '每行一个采样点：主轴相位与从轴位置，可在 Excel 或其他工具中使用。',
      content: [`MasterAngle,SlavePosition_${p.unit}`, ...rows.map(r => `${round(r.x, 6)},${round(r.s, 6)}`)].join('\r\n'),
    }
    case 'coupling_csv': return {
      filename: `${safe}_耦合与挺杆.csv`,
      help: '各平台 MC_CamIn 参数的换算结果和挺杆表。三家对主轴偏移和缩放的定义不同，请按所在列填写。',
      content: couplingTable(p).map(row => row.map(cell => /[",\r\n]/.test(String(cell)) ? `"${String(cell).replaceAll('"', '""')}"` : cell).join(',')).join('\r\n'),
    }
    case 'vdi_report': return {
      filename: `${safe}_VDI2143.csv`,
      help: '各分段的运动规律、起止相位、行程、时长、峰值速度和加速度，可作为工程交底归档。',
      content: [
        '分段,运动规律,起始相位,结束相位,跨度,起始位置,结束位置,行程,时长_ms,峰值速度,峰值加速度,连续性',
        ...segments(p).map(s => [s.index + 1, `"${curveMeta[s.law].name}"`, f(s.start, 2), f(s.end, 2), f(s.span, 2), f(s.from, 2), f(s.to, 2),
          f(s.stroke, 2), f(s.durationMs, 1), f(s.vMax, 2), f(s.aMax, 2), `"${curveMeta[s.law].tag}"`].join(',')),
      ].join('\r\n'),
    }
    case 'json': return {
      filename: `${safe}.json`,
      help: '凸轮工程文件，包含全部节点、运动规律和参数。',
      content: JSON.stringify({ version: 2, ...p }, null, 2),
    }
  }
}

const bool = (value: boolean) => value ? 'TRUE' : 'FALSE'
/** A floating-point literal: 0 becomes 0.0. */
const num = (value: number) => {
  const text = round(value, 6).toFixed(6).replace(/0+$/, '')
  return text.endsWith('.') ? text + '0' : text
}
const comment = (text: string) => text.replace(/\(\*|\*\)|[\r\n]/g, ' ')

function siemensNotes(p: CamProfile): string[] {
  const v = platformValues(p).siemens, c = couplingOf(p)
  return [
    `// MC_CamIn（S7-1500T）：MasterOffset := ${num(v.masterOffset)}, MasterScaling := ${num(v.masterScaling)}, SlaveOffset := ${num(v.slaveOffset)}, SlaveScaling := ${num(v.slaveScaling)}, ApplicationMode := ${v.applicationMode}`,
    `// 从轴位置 = f((主轴位置 - MasterOffset) / MasterScaling) * SlaveScaling + SlaveOffset`,
    ...(c.masterMode === 'relative' ? [`// 主轴相对：MasterOffset 已含主轴起始位置 ${c.masterStart}，实际耦合位置不同时须在程序中重新计算`] : []),
    ...(c.slaveMode === 'relative' ? [`// 从轴相对：SlaveOffset 已含从轴起始位置 ${c.slaveStart}，实际耦合位置不同时须在程序中重新计算`] : []),
  ]
}

/** A function block that switches the tappet tracks from the master position. The same logic in SCL and ST. */
function tappetBlock(p: CamProfile, id: string, scl: boolean): string[] {
  const tappets = p.tappets ?? []
  if (!tappets.length) return []
  const c = couplingOf(p), name = scl ? `"FB_CamTappet_${id}"` : `FB_CamTappet_${id}`
  const v = (text: string) => scl ? '#' + text : text
  const cycle = num(p.cycle)
  const tracks = [...new Set(tappets.map(t => t.track))].sort((a, b) => a - b)
  const type = (st: string, tia: string) => scl ? tia : st
  // LREAL has no MOD on every controller, so whole cycles are taken off by rounding.
  const fold = (target: string, value: string) => [
    `    ${v(target)} := ${value};`,
    `    ${v(target)} := ${v(target)} - DINT_TO_LREAL(LREAL_TO_DINT(${v(target)} / ${cycle})) * ${cycle};`,
    `    IF ${v(target)} < 0.0 THEN ${v(target)} := ${v(target)} + ${cycle}; END_IF;`,
  ]
  const distance = (target: string, value: string) => c.periodic ? fold(target, value) : [`    ${v(target)} := ${value};`]
  const body = tappets.flatMap((t, i) => {
    const n = i + 1, on = `${num(t.on)}${t.leadOn ? ` - ${v('speed')} * ${num(t.leadOn / 1000)}` : ''}`
    const from = distance('dist', `${v('phase')} - (${on})`)
    if (t.mode === 'time') return [
      `    // 挺杆 ${n} ${comment(t.name)}：${t.on}° 起接通 ${t.duration} ms`, ...from,
      `    ${v('trigger')} := ${v('Enable')} AND ${v('wasEnabled')} AND ${v('step')} > 0.0 AND ${v('step')} < ${num(p.cycle / 2)} AND ${v('dist')} >= 0.0 AND ${v('dist')} < ${v('step')};`,
      `    ${v(`pulse${n}`)}(IN := ${v('trigger')}, PT := T#${Math.round(t.duration)}ms);`,
      `    ${v(`on${n}`)} := ${v('Enable')} AND ${v(`pulse${n}`)}.Q;`,
    ]
    const width = Math.abs(t.off - t.on) >= p.cycle ? p.cycle : t.off < t.on ? t.off - t.on + p.cycle : t.off - t.on
    const lead = (t.leadOn - t.leadOff) / 1000
    return [
      `    // 挺杆 ${n} ${comment(t.name)}：${t.on}° 至 ${t.off}°`, ...from,
      `    ${v(`on${n}`)} := ${v('Enable')} AND ${v('dist')} >= 0.0 AND ${v('dist')} < ${num(width)}${lead ? ` ${lead < 0 ? '-' : '+'} ${v('speed')} * ${num(Math.abs(lead))}` : ''};`,
    ]
  })
  return [
    `// 凸轮挺杆：按主轴位置切换输出，提前时间按当前速度换算成相位。只按主轴正转计算。`,
    `FUNCTION_BLOCK ${name}`, ...(scl ? [`{ S7_Optimized_Access := 'TRUE' }`, `VERSION : 0.1`] : []),
    `VAR_INPUT`, `    Enable : ${type('BOOL', 'Bool')};   // 凸轮已同步`, `    MasterPosition : ${type('LREAL', 'LReal')};   // 主轴位置，跨周期时须连续或按整周期取模`,
    `    MasterVelocity : ${type('LREAL', 'LReal')};   // 主轴速度，单位/s`, `    MasterStart : ${type('LREAL', 'LReal')};   // 耦合时的主轴位置，仅主轴相对时使用`, `END_VAR`,
    `VAR_OUTPUT`, ...tracks.map(track => `    Track${track} : ${type('BOOL', 'Bool')};   // ${comment(tappets.filter(t => t.track === track).map(t => t.name).filter(Boolean).join('、')) || '挺杆轨道 ' + track}`), `END_VAR`,
    `VAR`, ...['phase', 'lastPhase', 'speed', 'step', 'dist'].map(n => `    ${n} : ${type('LREAL', 'LReal')};`),
    ...['wasEnabled', 'trigger', ...tappets.map((_, i) => `on${i + 1}`)].map(n => `    ${n} : ${type('BOOL', 'Bool')};`),
    ...tappets.flatMap((t, i) => t.mode === 'time' ? [`    pulse${i + 1} : ${type('TP', 'TP_TIME')};`] : []), `END_VAR`,
    ...(scl ? ['BEGIN'] : []),
    ...distance('phase', `${num(c.masterScale)} * ${c.masterMode === 'relative' ? `(${v('MasterPosition')} - ${v('MasterStart')})` : v('MasterPosition')} + ${num(c.phaseOffset)}`.replace('+ -', '- ')),
    `    ${v('speed')} := ${num(c.masterScale)} * ${v('MasterVelocity')};`,
    ...distance('step', `${v('phase')} - ${v('lastPhase')}`),
    ...body,
    ...tracks.map(track => `    ${v(`Track${track}`)} := ${tappets.flatMap((t, i) => t.track === track ? [v(`on${i + 1}`)] : []).join(' OR ')};`),
    `    ${v('lastPhase')} := ${v('phase')};`, `    ${v('wasEnabled')} := ${v('Enable')};`,
    `END_FUNCTION_BLOCK`, ``,
  ]
}

function couplingTable(p: CamProfile): (string | number)[][] {
  const c = couplingOf(p), v = platformValues(p), u = unitText[p.unit]
  const word = (mode: string) => mode === 'relative' ? '相对' : '绝对'
  return [
    ['参数', '本软件', 'CODESYS / 汇川', '西门子 S7-1500T', '倍福 TwinCAT'],
    ['主轴方式', word(c.masterMode), `MasterAbsolute=${bool(v.codesys.masterAbsolute)}`, c.masterMode === 'relative' ? '起始位置计入 MasterOffset' : '绝对', v.beckhoff.startMode],
    ['从轴方式', word(c.slaveMode), `SlaveAbsolute=${bool(v.codesys.slaveAbsolute)}；StartMode=${v.codesys.startMode}`, c.slaveMode === 'relative' ? '起始位置计入 SlaveOffset' : '绝对', v.beckhoff.startMode],
    ['运行方式', c.periodic ? '循环' : '单次', `Periodic=${bool(v.codesys.periodic)}`, `ApplicationMode=${v.siemens.applicationMode}`, '在凸轮表属性中设置'],
    ['相位偏移 / MasterOffset', c.phaseOffset, v.codesys.masterOffset, v.siemens.masterOffset, v.beckhoff.masterOffset],
    ['主轴缩放 / MasterScaling', c.masterScale, v.codesys.masterScaling, v.siemens.masterScaling, v.beckhoff.masterScaling],
    [`从轴偏移（${u}） / SlaveOffset`, c.slaveOffset, v.codesys.slaveOffset, v.siemens.slaveOffset, v.beckhoff.slaveOffset],
    ['从轴缩放 / SlaveScaling', c.slaveScale, v.codesys.slaveScaling, v.siemens.slaveScaling, v.beckhoff.slaveScaling],
    ['主轴起始位置', c.masterStart, '', '', ''], [`从轴起始位置（${u}）`, c.slaveStart, '', '', ''],
    ...(p.tappets?.length ? [[],
      ['挺杆', '轨道', '名称', '方式', '接通相位', '断开相位', '时长_ms', '接通提前_ms', '断开提前_ms', '额定转速下实际接通相位', '额定转速下接通时长_ms'],
      ...p.tappets.map((t, i) => {
        const w = tappetWindow(p, t)
        return [i + 1, t.track, t.name, t.mode === 'time' ? '定时' : '相位', t.on, t.mode === 'time' ? '' : t.off, t.mode === 'time' ? t.duration : '',
          t.leadOn, t.mode === 'time' ? '' : t.leadOff, round(((w.on % p.cycle) + p.cycle) % p.cycle, 3), round(w.ms, 2)]
      })] : []),
  ]
}
