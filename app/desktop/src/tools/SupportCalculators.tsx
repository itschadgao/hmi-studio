import { useState } from 'react'
import { Select, TextField } from '../ui-kit/index.tsx'
import plc from '../plc/Plc.module.css'
import styles from './Tools.module.css'
import { hex, parseToolNumber, trimNumber } from './convert.ts'
import { rtuRegisterRequest } from './modbus.ts'
import { CopyToolResult } from './CopyToolResult.tsx'

const decimal = (text: string) => /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(text.trim())
  ? parseToolNumber(text) : NaN

function Input({ label, value, onChange, maxLength }: { label: string; value: string; onChange(value: string): void; maxLength?: number }) {
  return <label className={styles.field}><span>{label}</span>
    <TextField label={label} value={value} onChange={onChange} {...(maxLength === undefined ? {} : { maxLength })} />
  </label>
}

function Choice({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange(value: string): void }) {
  return <label className={styles.field}><span>{label}</span>
    <Select label={label} value={value} options={options} onChange={onChange} />
  </label>
}

function Results({ items }: { items: readonly (readonly [label: string, value: string, unit?: string])[] }) {
  return <dl className={`${styles.facts} ${styles.referenceFacts}`}>
    {items.map(([label, value, unit]) => <div key={label}><dt>{label}</dt><dd>{value}{unit && <small> {unit}</small>}</dd></div>)}
  </dl>
}

const motorVoltages = [220, 380, 660].map(value => ({ value: String(value), label: `${value} V` }))
const poleChoices = [2, 4, 6, 8].map(value => ({ value: String(value), label: `${value} 极` }))

export function MotorTool() {
  const [power, setPower] = useState('15')
  const [voltage, setVoltage] = useState('380')
  const [poles, setPoles] = useState('4')
  const [factor, setFactor] = useState('0.85')
  const [efficiency, setEfficiency] = useState('0.90')
  const [frequency, setFrequency] = useState('50')
  const kw = decimal(power), hz = decimal(frequency)
  const cos = decimal(factor), eta = decimal(efficiency)
  const current = kw * 1000 / (Math.sqrt(3) * Number(voltage) * cos * eta)
  const rpm50 = trimNumber(6000 / Number(poles), 2)
  const rpm = 120 * hz / Number(poles)
  const valid = kw > 0 && hz >= 0 && cos > 0 && cos <= 1 && eta > 0 && eta <= 1 && Number.isFinite(current) && Number.isFinite(rpm)
  const amp = current.toFixed(1)
  const summary = valid ? `三相电机换算（估算）。额定功率 ${kw} kW，线电压 ${voltage} V，${poles} 极，cosφ ${cos}，效率 ${eta}。`
    + `估算额定电流 ${amp} A，50 Hz 同步转速 ${rpm50} rpm，${hz} Hz 同步转速 ${trimNumber(rpm, 2)} rpm。` : ''

  return <section className={styles.tool} aria-labelledby="tools-motor-title">
    <div className={styles.toolHead}>
      <h2 id="tools-motor-title">三相电机换算</h2>
      <span>电流按铭牌额定条件估算。异步电机实际转速受转差影响。</span>
    </div>
    <div className={styles.inputs}>
      <Input label="额定功率（kW）" value={power} onChange={setPower} />
      <Choice label="线电压" value={voltage} options={motorVoltages} onChange={setVoltage} />
      <Choice label="极数" value={poles} options={poleChoices} onChange={setPoles} />
      <Input label="功率因数 cosφ（0–1）" value={factor} onChange={setFactor} />
      <Input label="效率 η（0–1）" value={efficiency} onChange={setEfficiency} />
      <Input label="运行频率（Hz）" value={frequency} onChange={setFrequency} />
    </div>
    {valid ? <Results items={[
      ['估算额定电流', amp, 'A'], ['50 Hz 同步转速', rpm50, 'rpm'], ['当前频率同步转速', trimNumber(rpm, 2), 'rpm'],
    ]} />
      : <p className={plc.error} role="alert">请填写大于零的功率。功率因数和效率须在 (0, 1] 内，频率不得为负，计算结果须在可表示范围内。</p>}
    <CopyToolResult text={summary} />
  </section>
}

const brakeVoltages = motorVoltages.filter(option => option.value !== '660')
const brakeNotice = '工程参考估算，最终选型务必核对对应机型手册的制动组件选型表。'

export function BrakeTool() {
  const [power, setPower] = useState('15')
  const [voltage, setVoltage] = useState('380')
  const [duty, setDuty] = useState('10')
  const kw = decimal(power), pct = decimal(duty)
  // Reference conditions from the Danfoss VLT 2800 manual MG.27.E3.02.
  const dc = voltage === '380' ? 770 : 385
  const peak100 = kw * 1000 * 0.98 * 0.90
  const peak160 = peak100 * 1.60
  const min = dc ** 2 / peak160, max = dc ** 2 / peak100
  const mean = peak160 * (pct / 100)
  const valid = kw > 0 && pct > 0 && pct <= 100 && [min, max, mean, peak160].every(Number.isFinite)
  const resistance = `${trimNumber(min, 2)} – ${trimNumber(max, 2)}`
  const watts = trimNumber(mean, 2)
  const summary = valid ? `制动电阻参考估算。${kw} kW，${voltage} V 等级，制动使用率 ${pct}%，示例导通电压 ${dc} V DC。`
    + `额定转速下，100–160% 转矩参考阻值 ${resistance} Ω，160% 工况平均耗散功率 ${watts} W。${brakeNotice}` : ''

  return <section className={styles.tool} aria-labelledby="tools-brake-title">
    <div className={styles.toolHead}>
      <h2 id="tools-brake-title">制动电阻参考估算</h2>
      <span>使用率＝制动时间 ÷ 周期时间。采用 Danfoss VLT 2800 手册示例的制动电压与效率，比较额定转速下 100% 与 160% 制动转矩。</span>
    </div>
    <div className={styles.inputs}>
      <Input label="电机额定功率（kW）" value={power} onChange={setPower} />
      <Choice label="电压等级" value={voltage} options={brakeVoltages} onChange={setVoltage} />
      <Input label="制动使用率（%）" value={duty} onChange={setDuty} />
    </div>
    <p className={styles.toolWarning}>{brakeNotice} 实际最小允许阻值、峰值功率和热负荷须按机型校核。</p>
    {valid ? <Results items={[
      ['参考阻值区间', resistance, 'Ω'], ['平均耗散功率参考（160% 工况）', watts, 'W'], ['示例制动导通电压', String(dc), 'V DC'],
    ]} /> : <p className={plc.error} role="alert">请填写大于零的功率和 (0, 100] 内的制动使用率，计算结果须在可表示范围内。</p>}
    <CopyToolResult text={summary} />
  </section>
}

const functions = [{ value: '3', label: '03 读保持寄存器' }, { value: '6', label: '06 写单个寄存器' }]

export function RtuTool() {
  const [station, setStation] = useState('1')
  const [fn, setFn] = useState('3')
  const [address, setAddress] = useState('0000')
  const [data, setData] = useState('1')
  const read = fn === '3'
  const result = rtuRegisterRequest(decimal(station), read ? 3 : 6, address, decimal(data))
  const bytes = result.bytes?.map(byte => hex(byte, 2))
  const frame = bytes?.join(' ') ?? ''
  const summary = frame ? `Modbus RTU 离线报文（${read ? '03 读保持寄存器' : '06 写单个寄存器'}）。`
    + `${frame}。寄存器地址为零基偏移，CRC-16 低字节在前。` : ''

  return <section className={styles.tool} aria-labelledby="tools-rtu-title">
    <div className={styles.toolHead}>
      <h2 id="tools-rtu-title">Modbus RTU 报文与 CRC-16</h2>
      <span>寄存器地址填写零基十六进制偏移，例如保持寄存器 40001 填 0000。报文仅供离线核对。</span>
    </div>
    <div className={styles.inputs}>
      <Input label="从站地址（1–247）" value={station} onChange={setStation} />
      <Choice label="功能码" value={fn} options={functions} onChange={setFn} />
      <Input label="寄存器地址（4 位 Hex）" value={address} onChange={setAddress} maxLength={4} />
      <Input label={read ? '寄存器个数（Dec）' : '写入数值（Dec）'} value={data} onChange={setData} />
    </div>
    {bytes ? <>
      <pre className={styles.rtuFrame} aria-label="完整 RTU 报文">{frame}</pre>
      <Results items={[
        ['从站', bytes[0]!], ['功能码', bytes[1]!], ['寄存器地址', bytes.slice(2, 4).join(' ')],
        [read ? '个数' : '数值', bytes.slice(4, 6).join(' ')], ['CRC-16（低字节在前）', bytes.slice(6).join(' ')],
      ]} />
    </> : <p className={plc.error} role="alert">{result.error}</p>}
    <div className={styles.copyActions}>
      <CopyToolResult label="复制报文" text={frame} />
      <CopyToolResult text={summary} />
    </div>
  </section>
}
