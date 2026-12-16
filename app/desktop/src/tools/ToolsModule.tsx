import { useWorkbenchFocus } from '../WorkbenchContext.tsx'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { KitButton, Select, TextField } from '../ui-kit/index.tsx'
import { CodeBlock } from './CodeBlock.tsx'
import plc from '../plc/Plc.module.css'
import styles from './Tools.module.css'
import {
  bytesOfRegisters, dataTypes, formatReal, fromWire, gainOffset, hex, interpret, mapSpan, orders, parseRegister, parseValue,
  parseToolNumber, percentOf, rawPresets, rawZone, realFields, registersOf, scaleCode, signalPresets, toWire, trimNumber, widthOf,
  type DataType, type Preset, type Span,
} from './convert.ts'
import { BeltTool, CylinderTool } from './MechTools.tsx'
import { ModbusTool, StopTool } from './SimTools.tsx'
import { WinderTool } from './WinderTool.tsx'
import { CutTool } from './MotionTools.tsx'
import { ProcessView, useProcessTools, type ProcessKey } from './process/ProcessTools.tsx'
import { BrakeTool, MotorTool, RtuTool } from './SupportCalculators.tsx'
import { WiringGuide } from './wiring/WiringGuide.tsx'
import { CopyToolResult } from './CopyToolResult.tsx'

/** A sidebar glyph for the tools module: a small calculator. */
export function IconTools({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="2.75" y="1.75" width="10.5" height="12.5" rx="2" stroke="currentColor" strokeWidth="1.3" />
    <rect x="5" y="4" width="6" height="2.5" rx=".6" fill="currentColor" opacity=".55" />
    <circle cx="5.6" cy="9" r=".8" fill="currentColor" /><circle cx="8" cy="9" r=".8" fill="currentColor" /><circle cx="10.4" cy="9" r=".8" fill="currentColor" />
    <circle cx="5.6" cy="11.6" r=".8" fill="currentColor" /><circle cx="8" cy="11.6" r=".8" fill="currentColor" /><circle cx="10.4" cy="11.6" r=".8" fill="currentColor" />
  </svg>
}

type ToolKey = 'scale' | 'bytes' | 'belt' | 'cylinder' | 'motor' | 'brake' | 'winder' | 'cut' | 'stop' | 'modbus' | 'wiring' | ProcessKey
const tools: { key: ToolKey; title: string; hint: string; group: string }[] = [
  { key: 'scale', title: '量程换算', hint: '信号、原始值、工程量', group: '换算' },
  { key: 'bytes', title: '数据与字节序', hint: 'Real、DInt、十六进制', group: '换算' },
  { key: 'wiring', title: '接线指导', hint: 'PNP、差分脉冲、机型识图', group: '接线' },
  { key: 'belt', title: '皮带与滚筒', hint: '线速度、转速、频率', group: '机械' },
  { key: 'cylinder', title: '气缸', hint: '出力、动作时间、耗气', group: '机械' },
  { key: 'motor', title: '三相电机换算', hint: '额定电流、同步转速', group: '电机与制动' },
  { key: 'brake', title: '制动电阻参考估算', hint: '参考阻值、耗散功率', group: '电机与制动' },
  { key: 'winder', title: '收放卷与张力', hint: '卷径、转矩、电机校核', group: '运控' },
  { key: 'cut', title: '定长切断', hint: '旋切、追剪、凸轮表', group: '运控' },
  { key: 'marks', title: '色标纠偏', hint: '漂移、漏标、相位补偿', group: '工艺仿真' },
  { key: 'tension', title: '张力闭环', hint: '测力、浮辊、转矩前馈', group: '工艺仿真' },
  { key: 'stop', title: '停车精度', hint: '延时链、超程、重复精度', group: '调试' },
  { key: 'modbus', title: 'Modbus 通讯周期', hint: 'RTU 报文与 CRC、轮询时间', group: '调试' },
]
const groups = [...new Set(tools.map(t => t.group))]
const views: Record<Exclude<ToolKey, ProcessKey | 'winder' | 'cut' | 'wiring'>, () => ReactNode> = {
  scale: () => <ScaleTool />, bytes: () => <BytesTool />, belt: () => <BeltTool />, cylinder: () => <CylinderTool />,
  motor: () => <MotorTool />, brake: () => <BrakeTool />,
  stop: () => <StopTool />, modbus: () => <ModbusTools />,
}

/** Everyday conversions for commissioning and programming; everything is computed locally. */
export function ToolsModule({ returnToSupport }: {
  returnToSupport?: (() => void) | undefined
} = {}) {
  const [tool, setTool] = useState<ToolKey>('scale')
  useWorkbenchFocus({ tab: tool })
  const content = useRef<HTMLDivElement>(null)
  const open = (key: ToolKey) => {
    setTool(key)
    if (content.current) content.current.scrollTop = 0
  }
  const process = useProcessTools(open)
  return <section className={`${plc.page} ${styles.page}`} aria-labelledby="tools-title">
    <header className={plc.header}>
      <div className={plc.heading}>
        <h1 id="tools-title">常用工具</h1>
        <span>换算、机械、运控、工艺仿真、调试估算与接线指导，全部在本机完成。</span>
      </div>
      {returnToSupport && <KitButton className="desktop-button" onClick={returnToSupport}>返回技术支持</KitButton>}
    </header>
    <div className={styles.shell}>
      <nav className={`${plc.libraryNav} ${styles.nav}`} aria-label="工具列表">
        {groups.map(g => <div key={g} className={styles.navGroup}>
          <h2 id={`tools-${g}`}>{g}</h2>
          <ul aria-labelledby={`tools-${g}`}>{tools.filter(t => t.group === g).map(t => <li key={t.key}>
            <button type="button" aria-current={t.key === tool || undefined} onClick={() => open(t.key)}>
              <span className={styles.navText}><span>{t.title}</span><small>{t.hint}</small></span>
            </button>
          </li>)}</ul>
        </div>)}
      </nav>
      <div className={styles.content} data-fill={tool === 'wiring' || undefined} ref={content}>
        <div className={`${plc.segmented} ${styles.narrowTabs}`} role="group" aria-label="工具">
          {tools.map(t => <button key={t.key} type="button" aria-pressed={t.key === tool} onClick={() => open(t.key)}>
            {t.key === 'modbus' ? 'Modbus 通讯周期 / RTU 报文' : t.title}</button>)}
        </div>
        {tool === 'winder' ? <WinderTool onSimulate={process.fromRoll} initial={process.roll} />
          : tool === 'cut' ? <CutTool onSimulate={process.fromCut} initial={process.cutter} />
          : tool === 'marks' || tool === 'tension' ? <ProcessView key={tool} form={process.forms[tool]} />
          : tool === 'wiring' ? <WiringGuide />
          : views[tool]()}
      </div>
    </div>
  </section>
}

// ---------- Analog scaling ----------

type Col = 'signal' | 'raw' | 'eng'
type SpanText = { key: string; lo: string; hi: string }
const spanOf = (s: SpanText): Span | null => {
  const lo = parseToolNumber(s.lo), hi = parseToolNumber(s.hi)
  return Number.isFinite(hi - lo) && lo !== hi ? { lo, hi } : null
}
const fromPreset = (p: Preset): SpanText => ({ key: p.key, lo: String(p.lo), hi: String(p.hi) })
const digitsOf: Record<Col, number> = { signal: 3, raw: 0, eng: 4 }

function ScaleTool() {
  const [signal, setSignal] = useState<SpanText>(() => fromPreset(signalPresets[0]!))
  const [raw, setRaw] = useState<SpanText>(() => fromPreset(rawPresets[0]!))
  const [eng, setEng] = useState<SpanText>({ key: 'custom', lo: '0', hi: '100' })
  const [unit, setUnit] = useState('')
  const [anchor, setAnchor] = useState<{ col: Col; text: string }>({ col: 'signal', text: '12' })

  const spans = { signal: spanOf(signal), raw: spanOf(raw), eng: spanOf(eng) }
  const anchorSpan = spans[anchor.col], anchorValue = parseToolNumber(anchor.text)
  const pct = anchorSpan && Number.isFinite(anchorValue) ? percentOf(anchorValue, anchorSpan) : NaN
  const valueAt = (col: Col) => {
    const span = spans[col]
    if (!span || !Number.isFinite(pct)) return NaN
    return col === anchor.col ? anchorValue : mapSpan(pct, { lo: 0, hi: 100 }, span)
  }
  const shown = (col: Col) => anchor.col === col ? anchor.text : (Number.isFinite(valueAt(col)) ? trimNumber(valueAt(col), digitsOf[col]) : '')
  const rawPreset = rawPresets.find(p => p.key === raw.key)
  const bad = (['signal', 'raw', 'eng'] as const).filter(col => !spans[col])
  const colName = { signal: '信号', raw: 'PLC 原始值', eng: '工程量' }
  const signalUnit = signalPresets.find(p => p.key === signal.key)?.unit ?? ''
  const reading = valueAt('signal'), rawReading = valueAt('raw'), engineering = valueAt('eng')
  const valid = bad.length === 0 && [pct, reading, rawReading, engineering].every(Number.isFinite)
  const zone = valid ? rawZone(rawReading, { ...spans.raw!, s7: rawPreset?.s7 }) : null
  const hint = !valid ? '' : signal.key === '4-20mA' && reading < 3.6
    ? '疑似断线：电流低于 3.6 mA，请核对回路及设备的故障电流定义。'
    : pct < 0 || pct > 100 ? '超出标度范围，结果为线性外推。' : ''
  const rangeText = (span: Span, suffix: string) => `${span.lo} 至 ${span.hi}${suffix ? ` ${suffix}` : ''}`
  const levelText = (value: number, suffix: string, digits: number) => `${trimNumber(value, digits)}${suffix ? ` ${suffix}` : ''}`
  const summary = valid ? `模拟量标度。信号量程 ${rangeText(spans.signal!, signalUnit)}，PLC 原始量程 ${rangeText(spans.raw!, '')}，工程量程 ${rangeText(spans.eng!, unit)}。`
    + `信号 ${levelText(reading, signalUnit, digitsOf.signal)}，PLC 原始值 ${trimNumber(rawReading, 2)}，工程量 ${levelText(engineering, unit, digitsOf.eng)}，量程位置 ${trimNumber(pct, 2)}%。`
    + (zone ? `${zone.text}。` : '') + hint : ''

  return <div className={styles.tool}>
    <div className={styles.toolHead}>
      <h2>量程换算</h2>
      <span>在任意一栏输入当前值，另外两栏按线性比例换算。</span>
    </div>
    <div className={styles.linked} role="group" aria-label="量程">
      <ScaleColumn title="信号" presets={signalPresets} span={signal} setSpan={setSignal} unit={signalUnit}
        value={shown('signal')} active={anchor.col === 'signal'} onValue={text => setAnchor({ col: 'signal', text })} />
      <span className={styles.link} aria-hidden="true">⇄</span>
      <ScaleColumn title="PLC 原始值" presets={rawPresets} span={raw} setSpan={setRaw}
        value={shown('raw')} active={anchor.col === 'raw'} onValue={text => setAnchor({ col: 'raw', text })}
        note={anchor.col !== 'raw' && Number.isFinite(valueAt('raw')) && !Number.isInteger(Number(valueAt('raw').toFixed(6)))
          ? `精确值 ${trimNumber(valueAt('raw'), 2)}` : undefined} />
      <span className={styles.link} aria-hidden="true">⇄</span>
      <ScaleColumn title="工程量" span={eng} setSpan={setEng} unit={unit}
        value={shown('eng')} active={anchor.col === 'eng'} onValue={text => setAnchor({ col: 'eng', text })}
        extra={<label className={styles.field}><span>单位</span>
          <TextField label="工程量单位" value={unit} maxLength={12} placeholder="如 MPa、℃" onChange={setUnit} /></label>} />
    </div>
    {bad.length > 0 ? <p className={plc.error} role="alert">{bad.map(c => colName[c]).join('、')}的上下限需要是两个不同的数字。</p>
      : !Number.isFinite(anchorValue) ? <p className={plc.error} role="alert">{colName[anchor.col]}的当前值不是有效数字。</p>
      : !valid ? <p className={plc.error} role="alert">换算结果超出可表示范围。</p>
      : <p className={styles.status} data-level={zone?.level} role="status">
        <strong>{trimNumber(pct, 2)} %</strong><span>量程</span>
        {zone && <span>{rawPreset?.s7 ? '西门子模拟量：' : ''}{zone.text}</span>}
      </p>}
    {hint && <p className={styles.toolWarning}>{hint}</p>}
    <div className={styles.copyActions}>
      <label className={`${styles.field} ${styles.scaleRange}`}><span>量程位置（%）</span>
        <input type="range" min={0} max={100} step={0.1} disabled={bad.length > 0}
          value={Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0}
          onChange={event => setAnchor({ col: 'signal', text: String(mapSpan(event.currentTarget.valueAsNumber, { lo: 0, hi: 100 }, spans.signal!)) })} />
      </label>
      <CopyToolResult text={summary} />
    </div>
    {bad.length === 0 && <>
      <KeyPoints spans={spans as Record<Col, Span>} units={{ signal: signalUnit, eng: unit }}
        onPick={p => setAnchor({ col: 'raw', text: trimNumber(mapSpan(p, { lo: 0, hi: 100 }, spans.raw!), 0) })} />
      <ScaleCodePanel raw={spans.raw!} eng={spans.eng!} unit={unit} />
    </>}
  </div>
}

function ModbusTools() {
  const [tab, setTab] = useState<'cycle' | 'rtu'>('cycle')
  return <div className={styles.tool}>
    <div className={plc.segmented} role="group" aria-label="Modbus 工具">
      <button type="button" aria-pressed={tab === 'cycle'} onClick={() => setTab('cycle')}>通讯周期</button>
      <button type="button" aria-pressed={tab === 'rtu'} onClick={() => setTab('rtu')}>RTU 报文与 CRC</button>
    </div>
    <div hidden={tab !== 'cycle'}><ModbusTool /></div>
    <div hidden={tab !== 'rtu'}><RtuTool /></div>
  </div>
}

function ScaleColumn({ title, presets, span, setSpan, unit, value, active, onValue, note, extra }: {
  title: string; presets?: Preset[]; span: SpanText; setSpan(next: SpanText): void; unit?: string | undefined
  value: string; active: boolean; onValue(text: string): void; note?: string | undefined; extra?: ReactNode
}) {
  const options = presets && [...presets.map(p => ({ value: p.key, label: p.label })), { value: 'custom', label: '自定义' }]
  return <div className={styles.column} data-active={active || undefined}>
    <h3>{title}</h3>
    {options && <label className={styles.field}><span>量程</span>
      <Select label={title + '量程'} value={span.key} options={options}
        onChange={key => { const p = presets!.find(item => item.key === key); setSpan(p ? fromPreset(p) : { ...span, key: 'custom' }) }} /></label>}
    {extra}
    <div className={styles.pair}>
      <label className={styles.field}><span>下限</span>
        <TextField label={title + '下限'} value={span.lo} onChange={lo => setSpan({ key: 'custom', lo, hi: span.hi })} /></label>
      <label className={styles.field}><span>上限</span>
        <TextField label={title + '上限'} value={span.hi} onChange={hi => setSpan({ key: 'custom', lo: span.lo, hi })} /></label>
    </div>
    <label className={`${styles.field} ${styles.current}`}><span>当前值</span>
      <span className={styles.fieldInput}>
        <TextField label={title + '当前值'} value={value} onChange={onValue} />
        {unit && <small>{unit}</small>}
      </span>
    </label>
    <small className={styles.note}>{note ?? '\u00a0'}</small>
  </div>
}

function KeyPoints({ spans, units, onPick }: { spans: Record<Col, Span>; units: { signal: string; eng: string }; onPick(pct: number): void }) {
  const points = [0, 25, 50, 75, 100]
  const { gain, offset } = gainOffset(spans.raw, spans.eng)
  return <section className={styles.panel} aria-labelledby="scale-points">
    <div className={styles.panelHead}>
      <h3 id="scale-points">对照表</h3>
      <span>工程量 = 原始值 × {formatReal(gain)} {offset < 0 ? '−' : '+'} {formatReal(Math.abs(offset))}　点击一行设为当前值</span>
    </div>
    <div className={`${plc.card} ${styles.points}`}>
      <table className={plc.table} aria-labelledby="scale-points">
        <thead><tr><th className={plc.num}>量程</th><th className={plc.num}>信号{units.signal && ` ${units.signal}`}</th>
          <th className={plc.num}>原始值</th><th className={plc.num}>工程量{units.eng && ` ${units.eng}`}</th></tr></thead>
        <tbody>{points.map(p => <tr key={p} tabIndex={0} className={plc.clickable} onClick={() => onPick(p)}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPick(p) } }}>
          <td className={plc.num}>{p} %</td>
          <td className={plc.num}>{trimNumber(mapSpan(p, { lo: 0, hi: 100 }, spans.signal), 3)}</td>
          <td className={plc.num}>{trimNumber(mapSpan(p, { lo: 0, hi: 100 }, spans.raw), 0)}</td>
          <td className={plc.num}>{trimNumber(mapSpan(p, { lo: 0, hi: 100 }, spans.eng), 4)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>
}

function ScaleCodePanel({ raw, eng, unit }: { raw: Span; eng: Span; unit: string }) {
  const [lang, setLang] = useState<'scl' | 'st'>('scl')
  const [direction, setDirection] = useState<'in' | 'out'>('in')
  const [rawName, setRawName] = useState('AI_Raw')
  const [engName, setEngName] = useState('Value')
  const code = scaleCode(lang, direction, raw, eng, { raw: rawName, eng: engName })
  return <section className={styles.panel} aria-labelledby="scale-code">
    <div className={styles.panelHead}>
      <h3 id="scale-code">程序</h3>
      <span>{lang === 'scl' ? '博途 SCL，用 NORM_X / SCALE_X；#tmpNorm 是 Real 临时变量。' : 'IEC ST，按增益和偏移计算，适用于 CODESYS 等。'}
        {direction === 'out' && '输出先限幅，避免写出超量程的值。'}{unit && ` 工程量单位 ${unit}。`}</span>
    </div>
    <div className={styles.codeTools}>
      <div className={plc.segmented} role="group" aria-label="语言">
        <button type="button" aria-pressed={lang === 'scl'} onClick={() => setLang('scl')}>博途 SCL</button>
        <button type="button" aria-pressed={lang === 'st'} onClick={() => setLang('st')}>ST 通用</button>
      </div>
      <div className={plc.segmented} role="group" aria-label="方向">
        <button type="button" aria-pressed={direction === 'in'} onClick={() => setDirection('in')}>输入 AI</button>
        <button type="button" aria-pressed={direction === 'out'} onClick={() => setDirection('out')}>输出 AO</button>
      </div>
      <label className={styles.inline}><span>原始值变量</span><TextField label="原始值变量" value={rawName} maxLength={64} onChange={setRawName} /></label>
      <label className={styles.inline}><span>工程量变量</span><TextField label="工程量变量" value={engName} maxLength={64} onChange={setEngName} /></label>
    </div>
    <CodeBlock code={code} label="量程换算程序" />
  </section>
}

// ---------- Data types and byte order ----------

const signed16 = (r: number) => r >= 0x8000 ? r - 0x10000 : r
function RegisterCell({ value }: { value: number }) {
  const s = signed16(value)
  return <td className={plc.num}><span className={plc.mono}>16#{hex(value, 4)}</span>
    <span className={plc.sub}>{value}{s !== value && `（Int ${s}）`}</span></td>
}

function BytesTool() {
  const [mode, setMode] = useState<'value' | 'regs'>('value')
  return <div className={styles.tool}>
    <div className={styles.toolHead}>
      <h2>数据与字节序</h2>
      <span>触摸屏和 PLC 字节序不一致时，读到的浮点数会变成极大、极小或乱值。</span>
    </div>
    <div className={plc.segmented} role="group" aria-label="换算方向">
      <button type="button" aria-pressed={mode === 'value'} onClick={() => setMode('value')}>从数值算寄存器</button>
      <button type="button" aria-pressed={mode === 'regs'} onClick={() => setMode('regs')}>从寄存器反查数值</button>
    </div>
    {mode === 'value' ? <ValueMode /> : <RegisterMode />}
  </div>
}

function ValueMode() {
  const [type, setType] = useState<DataType>('Real')
  const [text, setText] = useState('123.456')
  const parsed = useMemo(() => parseValue(type, text), [type, text])
  const width = widthOf(type)
  const reading = 'bytes' in parsed ? interpret(parsed.bytes) : null
  const bits = 'bytes' in parsed && type === 'Real' ? realFields(parsed.bytes) : null
  return <>
    <div className={styles.inputs}>
      <label className={styles.field}><span>数据类型</span>
        <Select label="数据类型" value={type} options={dataTypes.map(t => ({ value: t.key, label: t.label }))} onChange={v => setType(v as DataType)} /></label>
      <label className={`${styles.field} ${styles.grow}`}><span>数值</span>
        <TextField label="数值" value={text} onChange={setText}
          placeholder={type === 'DWord' || type === 'Word' ? '如 16#3F80_0000' : '十进制，或 16# 开头的十六进制'} /></label>
    </div>
    {'error' in parsed ? <p className={plc.error} role="alert">{parsed.error}</p> : reading && <>
      {parsed.note && <p className={plc.warn} role="status">{parsed.note}</p>}
      <dl className={styles.facts}>
        <div><dt>十六进制</dt><dd className={plc.mono}>{reading.hex}</dd></div>
        {width === 4 ? <>
          <div><dt>按 Real</dt><dd>{formatReal(reading.real!)}</dd></div>
          <div><dt>按 DInt</dt><dd>{reading.dint}</dd></div>
          <div><dt>按 UDInt</dt><dd>{reading.udint}</dd></div>
        </> : <>
          <div><dt>按 Int</dt><dd>{reading.int}</dd></div>
          <div><dt>按 UInt</dt><dd>{reading.uint}</dd></div>
        </>}
      </dl>
      {bits && <p className={styles.bits} aria-label="Real 位结构">
        <span data-part="sign" title="符号位">{bits.sign}</span>
        <span data-part="exponent" title={`指数，2^${bits.unbiased}`}>{bits.exponent}</span>
        <span data-part="mantissa" title="尾数">{bits.mantissa}</span>
        <small>符号 · 指数（2^{bits.unbiased}）· 尾数</small>
      </p>}
      <section className={styles.panel} aria-labelledby="bytes-orders">
        <div className={styles.panelHead}>
          <h3 id="bytes-orders">各字节序下的寄存器</h3>
          <span>寄存器 1 是低地址，例如 40001；寄存器 2 是下一个地址。</span>
        </div>
        <div className={`${plc.card} ${styles.orders}`}>
          <table className={plc.table} aria-labelledby="bytes-orders">
            <thead><tr><th>字节序</th><th>说明</th><th>字节</th><th className={plc.num}>寄存器 1</th>{width === 4 && <th className={plc.num}>寄存器 2</th>}</tr></thead>
            <tbody>{orders[width].map(order => {
              const wire = toWire(parsed.bytes, order), regs = registersOf(wire)
              return <tr key={order.key}>
                <td><strong>{order.key}</strong><span className={plc.sub}>{order.name}</span></td>
                <td className={styles.hint}>{order.hint}</td>
                <td className={plc.mono}>{wire.map(b => hex(b, 2)).join(' ')}</td>
                {regs.map((r, i) => <RegisterCell key={i} value={r} />)}
              </tr>
            })}</tbody>
          </table>
        </div>
      </section>
    </>}
  </>
}

function RegisterMode() {
  const [width, setWidth] = useState<2 | 4>(4)
  const [first, setFirst] = useState('16#E979')
  const [second, setSecond] = useState('16#42F6')
  const regs = (width === 4 ? [first, second] : [first]).map(parseRegister)
  const valid = regs.every(r => r !== null)
  const wire = valid ? bytesOfRegisters(regs as number[]) : null
  const rows = wire ? orders[width].map(order => ({ order, reading: interpret(fromWire(wire, order)) })) : []
  const likely = width === 4 ? rows.filter(r => r.reading.plausible) : []
  return <>
    <div className={styles.inputs}>
      <div className={styles.field}><span>寄存器个数</span>
        <div className={plc.segmented} role="group" aria-label="寄存器个数">
          <button type="button" aria-pressed={width === 4} onClick={() => setWidth(4)}>2 个（32 位）</button>
          <button type="button" aria-pressed={width === 2} onClick={() => setWidth(2)}>1 个（16 位）</button>
        </div>
      </div>
      <label className={styles.field}><span>寄存器 1</span><TextField label="寄存器 1" value={first} onChange={setFirst} placeholder="十进制或 16#…" /></label>
      {width === 4 && <label className={styles.field}><span>寄存器 2</span><TextField label="寄存器 2" value={second} onChange={setSecond} placeholder="十进制或 16#…" /></label>}
    </div>
    {!valid ? <p className={plc.error} role="alert">寄存器要填 −32768 到 65535 的十进制，或 16#、0x 开头的十六进制。</p> : <>
      {width === 4 && <p className={styles.verdict} role="status">
        {likely.length === 1 ? <>最像正常数值的是 <strong>{likely[0]!.order.key}（{likely[0]!.order.name}）</strong>：{formatReal(likely[0]!.reading.real!)}</>
          : likely.length === 0 ? '没有哪种字节序得到常见范围内的浮点数，数据可能是整数，或寄存器地址错位。'
          : `有 ${likely.length} 种字节序都得到常见范围内的浮点数，请结合现场数值判断。`}
      </p>}
      <section className={styles.panel} aria-labelledby="regs-orders">
        <div className={styles.panelHead}>
          <h3 id="regs-orders">按各字节序解读</h3>
          <span>先把寄存器按字节序还原成 PLC 中的顺序（ABCD），再按类型解读。</span>
        </div>
        <div className={`${plc.card} ${styles.orders}`}>
          <table className={plc.table} aria-labelledby="regs-orders">
            <thead><tr><th>字节序</th>
              {width === 4 ? <><th className={plc.num}>Real</th><th className={plc.num}>DInt</th><th className={plc.num}>UDInt</th></>
                : <><th className={plc.num}>Int</th><th className={plc.num}>UInt</th></>}
              <th className={plc.num}>十六进制</th></tr></thead>
            <tbody>{rows.map(({ order, reading }) => <tr key={order.key} data-likely={(width === 4 && reading.plausible) || undefined}>
              <td><strong>{order.key}</strong><span className={plc.sub}>{order.name} · {order.hint}</span></td>
              {width === 4 ? <>
                <td className={plc.num}>{formatReal(reading.real!)}{reading.denormal && <span className={plc.sub}>非规格化数</span>}</td>
                <td className={plc.num}>{reading.dint}</td><td className={plc.num}>{reading.udint}</td>
              </> : <><td className={plc.num}>{reading.int}</td><td className={plc.num}>{reading.uint}</td></>}
              <td className={`${plc.num} ${plc.mono}`}>{reading.hex}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>
    </>}
  </>
}
