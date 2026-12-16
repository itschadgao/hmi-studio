import { useState } from 'react'
import { KitButton, Select, TextField } from '../ui-kit/index.tsx'
import { IconPlusOutlineRegular, IconTrashOutlineRegular } from '../ui-primitives.ts'
import plc from '../plc/Plc.module.css'
import styles from './Tools.module.css'
import { usePlotWidth } from './usePlotWidth.ts'
import { trimNumber } from './convert.ts'
import { histogram, scenarios, simulateStops, slowdownDistance, stopIssue, stopRange, type Response, type StopSetup } from './stopping.ts'
import {
  alternatives, charBits, linkIssue, pollCycle, totalOf, type FrameTime, type Link, type Parity, type Protocol, type Station,
} from './modbus.ts'

const num = (text: string) => {
  const t = text.trim().replace(',', '.')
  return t === '' ? NaN : Number(t)
}

function NumField({ label, value, onChange, unit }: { label: string; value: string; onChange(text: string): void; unit?: string }) {
  return <label className={styles.field}><span>{label}</span>
    <span className={styles.fieldInput}>
      <TextField label={label} value={value} onChange={onChange} />
      {unit && <small>{unit}</small>}
    </span></label>
}

function Cell({ label, value, onChange }: { label: string; value: string; onChange(text: string): void }) {
  return <span className={styles.cellInput}><TextField label={label} value={value} onChange={onChange} /></span>
}

// ---------- Stop accuracy ----------

type DelayText = { key: string; name: string; min: string; max: string }
const methods = {
  vfd: { label: '变频器减速停车', actuator: { name: '变频器端子响应', min: '2', max: '8' }, decel: '0.1', spread: '3' },
  brake: { label: '接触器断电 + 抱闸', actuator: { name: '接触器释放 + 抱闸动作', min: '40', max: '80' }, decel: '0.05', spread: '15' },
  servo: { label: '伺服快速停止', actuator: { name: '伺服输入响应', min: '0.5', max: '2' }, decel: '0.05', spread: '1' },
} as const
type Method = keyof typeof methods

export function StopTool() {
  const [speed, setSpeed] = useState('30')
  const [unit, setUnit] = useState<'m/min' | 'mm/s'>('m/min')
  const [method, setMethod] = useState<Method>('vfd')
  const [delays, setDelays] = useState<DelayText[]>([
    { key: 'sensor', name: '传感器响应', min: '0.5', max: '1' },
    { key: 'filter', name: 'PLC 输入滤波', min: '6.4', max: '6.4' },
    { key: 'output', name: '输出模块（晶体管）', min: '0.1', max: '0.5' },
    { key: 'actuator', ...methods.vfd.actuator },
  ])
  const [response, setResponse] = useState<Response>('cyclic')
  const [cycle, setCycle] = useState('10')
  const [decel, setDecel] = useState<string>(methods.vfd.decel)
  const [spread, setSpread] = useState<string>(methods.vfd.spread)
  const [target, setTarget] = useState('2')
  const [creep, setCreep] = useState('20')

  const chooseMethod = (m: Method) => {
    setMethod(m)
    setDecel(methods[m].decel); setSpread(methods[m].spread)
    setDelays(list => list.map(d => d.key === 'actuator' ? { key: 'actuator', ...methods[m].actuator } : d))
  }
  const setup: StopSetup = {
    speed: num(speed) * (unit === 'm/min' ? 1000 / 60 : 1), cycle: num(cycle), response, decel: num(decel), spread: num(spread),
    delays: delays.map(d => ({ key: d.key, name: d.name, min: num(d.min), max: num(d.max) })),
  }
  const issue = stopIssue(setup)
  const result = issue ? null : stopRange(setup)
  const sim = issue ? null : simulateStops(setup)
  const tol = num(target)
  const ok = (repeat: number) => Number.isFinite(tol) && tol > 0 ? repeat <= tol : null
  const verdict = result ? ok(result.repeat) : null
  const creepPct = num(creep)

  return <div className={styles.tool}>
    <div className={styles.toolHead}>
      <h2>停车精度</h2>
      <span>传感器触发停车时，从信号到电机停下的每一段延时都会变成多走的距离；延时的波动决定停车位置的重复精度。</span>
    </div>
    <div className={styles.inputs}>
      <NumField label="运行速度" value={speed} onChange={setSpeed} unit={unit} />
      <label className={styles.field}><span>速度单位</span>
        <Select label="速度单位" value={unit} options={[{ value: 'm/min', label: 'm/min' }, { value: 'mm/s', label: 'mm/s' }]}
          onChange={u => { const v = num(speed); setUnit(u as typeof unit); if (Number.isFinite(v)) setSpeed(trimNumber(u === 'mm/s' ? v * 1000 / 60 : v * 60 / 1000, 4)) }} /></label>
      <label className={styles.field}><span>停车方式</span>
        <Select label="停车方式" value={method} options={Object.entries(methods).map(([value, m]) => ({ value, label: m.label }))} onChange={v => chooseMethod(v as Method)} /></label>
      <NumField label="减速时间" value={decel} onChange={setDecel} unit="s" />
      <NumField label="制动距离波动" value={spread} onChange={setSpread} unit="± %" />
    </div>
    <div className={styles.inputs}>
      <div className={styles.field}><span>PLC 响应</span>
        <div className={plc.segmented} role="group" aria-label="PLC 响应">
          <button type="button" aria-pressed={response === 'cyclic'} onClick={() => setResponse('cyclic')}>循环扫描</button>
          <button type="button" aria-pressed={response === 'interrupt'} onClick={() => setResponse('interrupt')}>硬件中断</button>
        </div>
      </div>
      {response === 'cyclic' && <NumField label="扫描周期" value={cycle} onChange={setCycle} unit="ms" />}
      <NumField label="要求停车精度" value={target} onChange={setTarget} unit="± mm" />
    </div>

    {issue ? <p className={plc.error} role="alert">{issue}</p> : result && sim && <>
      <p className={styles.status} data-level={verdict === false ? 'error' : 'ok'} role="status">
        <strong>± {trimNumber(result.repeat, 2)} mm</strong>
        <span>重复精度；停在传感器后 {trimNumber(result.min, 1)}–{trimNumber(result.max, 1)} mm</span>
        {verdict !== null && <span>{verdict ? `满足 ± ${trimNumber(tol, 2)} mm` : `超出要求的 ± ${trimNumber(tol, 2)} mm`}</span>}
      </p>
      <dl className={styles.facts}>
        <div><dt>平均超程</dt><dd>{trimNumber(result.nominal, 1)} mm</dd></div>
        <div><dt>其中制动距离</dt><dd>{trimNumber(result.braking, 1)} mm</dd></div>
        <div><dt>仿真 2000 次标准差</dt><dd>{trimNumber(sim.sd, 2)} mm</dd></div>
        <div><dt>最大波动来源</dt><dd>{[...result.contributions].sort((a, b) => b.share - a.share)[0]!.name}</dd></div>
      </dl>
      <StopHistogram stops={sim.stops} min={result.min} max={result.max} nominal={result.nominal} tol={tol} />
      <section className={styles.panel} aria-labelledby="stop-chain">
        <div className={styles.panelHead}>
          <h3 id="stop-chain">延时链</h3>
          <span>每段延时按运行速度折算成距离；条形是该段占总波动的比例。可直接修改各段的最小和最大值。</span>
        </div>
        <div className={`${plc.card} ${styles.points}`}>
          <table className={plc.table} aria-labelledby="stop-chain">
            <thead><tr><th>环节</th><th className={plc.num}>最小 ms</th><th className={plc.num}>最大 ms</th><th className={plc.num}>距离 mm</th><th>占波动</th></tr></thead>
            <tbody>{result.contributions.map(c => {
              const editable = delays.find(d => d.key === c.key)
              const set = (patch: Partial<DelayText>) => setDelays(list => list.map(d => d.key === c.key ? { ...d, ...patch } : d))
              return <tr key={c.key}>
                <td>{c.name}</td>
                <td className={plc.num}>{editable ? <Cell label={`${c.name}最小`} value={editable.min} onChange={min => set({ min })} /> : Number.isFinite(c.min) ? trimNumber(c.min, 2) : '—'}</td>
                <td className={plc.num}>{editable ? <Cell label={`${c.name}最大`} value={editable.max} onChange={max => set({ max })} /> : Number.isFinite(c.max) ? trimNumber(c.max, 2) : '—'}</td>
                <td className={plc.num}>{trimNumber(c.travelMin, 2)}{c.travelMax - c.travelMin > 1e-9 && `–${trimNumber(c.travelMax, 2)}`}</td>
                <td><span className={styles.share}><span style={{ width: `${Math.round(c.share * 100)}%` }} />{trimNumber(c.share * 100, 0)}%</span></td>
              </tr>
            })}</tbody>
          </table>
        </div>
      </section>
      <section className={styles.panel} aria-labelledby="stop-fix">
        <div className={styles.panelHead}>
          <h3 id="stop-fix">改进方案</h3>
          <span>平均超程是固定偏移，可以把传感器提前或在程序里补偿；重复精度只能靠减少延时波动或降低停车时的速度。</span>
        </div>
        <div className={styles.inputs}><NumField label="爬行速度" value={creep} onChange={setCreep} unit="% 运行速度" /></div>
        <div className={`${plc.card} ${styles.points}`}>
          <table className={plc.table} aria-labelledby="stop-fix">
            <thead><tr><th>方案</th><th className={plc.num}>平均超程 mm</th><th className={plc.num}>重复精度</th><th>结论</th></tr></thead>
            <tbody>{scenarios(setup, creepPct).map(s => {
              const r = stopRange(s.setup), pass = ok(r.repeat)
              return <tr key={s.key} data-likely={s.key === 'now' || undefined}>
                <td>{s.label}</td><td className={plc.num}>{trimNumber(r.nominal, 1)}</td><td className={plc.num}>± {trimNumber(r.repeat, 2)} mm</td>
                <td data-level={pass === false ? 'error' : 'ok'}>{pass === null ? '—' : pass ? '满足' : '不满足'}</td>
              </tr>
            })}</tbody>
          </table>
        </div>
        {creepPct > 0 && creepPct < 100 && <p className={styles.hint}>
          爬行方案需要两个传感器：在停车点前至少 {trimNumber(slowdownDistance(setup, creepPct), 0)} mm 处先降速（按同样的减速度），再由停车传感器停下；降速段还要留出稳定的时间。
        </p>}
      </section>
    </>}
  </div>
}

function StopHistogram({ stops, min, max, nominal, tol }: { stops: number[]; min: number; max: number; nominal: number; tol: number }) {
  const pad = Math.max((max - min) * 0.15, 0.5)
  const lo = Math.min(min, Number.isFinite(tol) ? nominal - tol : min) - pad, hi = Math.max(max, Number.isFinite(tol) ? nominal + tol : max) + pad
  const { counts } = histogram(stops, lo, hi, 40)
  const top = Math.max(...counts, 1)
  const { ref, width: W } = usePlotWidth(720)
  const H = 150, L = 8, R = 8, T = 10, B = 26
  const x = (v: number) => L + (v - lo) / (hi - lo) * (W - L - R)
  const bw = (W - L - R) / counts.length
  return <section className={styles.panel} aria-labelledby="stop-hist">
    <div className={styles.panelHead}>
      <h3 id="stop-hist">停车位置分布</h3>
      <span>按各段延时在最小和最大之间随机、扫描等待在一个周期内随机，仿真 2000 次停车；绿色带是以平均位置为中心的要求精度。</span>
    </div>
    <svg ref={ref} className={styles.hist} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`停车位置分布，${trimNumber(min, 1)} 到 ${trimNumber(max, 1)} mm`}>
      {Number.isFinite(tol) && tol > 0 && <rect className={styles.histTol} x={x(nominal - tol)} y={T} width={x(nominal + tol) - x(nominal - tol)} height={H - T - B} />}
      {counts.map((c, i) => <rect key={i} className={styles.histBar} x={L + i * bw + 0.5} y={H - B - c / top * (H - T - B)} width={Math.max(0, bw - 1)} height={c / top * (H - T - B)} />)}
      {[min, max].map((v, i) => <line key={i} className={styles.histEdge} x1={x(v)} x2={x(v)} y1={T} y2={H - B} />)}
      <line className={styles.histAxis} x1={L} x2={W - R} y1={H - B} y2={H - B} />
      {[lo, (lo + hi) / 2, hi, min, max].map((v, i) => <text key={i} x={x(v)} y={H - 8} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}
        data-edge={i > 2 || undefined}>{trimNumber(v, 1)}</text>)}
    </svg>
  </section>
}

// ---------- Modbus polling ----------

const bauds = [2400, 4800, 9600, 19200, 38400, 57600, 115200]
type StationText = { id: string; name: string; regs: string; regBlocks: string; bits: string; bitBlocks: string; writes: string; offline: boolean }
const station = (id: string, name: string, regs: number, regBlocks: number, bits: number, bitBlocks: number, writes: number): StationText =>
  ({ id, name, regs: String(regs), regBlocks: String(regBlocks), bits: String(bits), bitBlocks: String(bitBlocks), writes: String(writes), offline: false })
const parts: { key: keyof FrameTime; label: string }[] = [
  { key: 'send', label: '发送' }, { key: 'gap', label: '帧间隔 / 网络' }, { key: 'slave', label: '从站处理' },
  { key: 'receive', label: '接收' }, { key: 'poll', label: '通讯间隔' }, { key: 'timeout', label: '超时' },
]

export function ModbusTool() {
  const [protocol, setProtocol] = useState<Protocol>('rtu')
  const [baud, setBaud] = useState('9600')
  const [parity, setParity] = useState<Parity>('none')
  const [stopBits, setStopBits] = useState<1 | 2>(1)
  const [slaveDelay, setSlaveDelay] = useState('10')
  const [pollGap, setPollGap] = useState('5')
  const [timeout, setTimeoutMs] = useState('500')
  const [retries, setRetries] = useState('1')
  const [maxRegs, setMaxRegs] = useState('120')
  const [tcpLatency, setTcpLatency] = useState('1')
  const [target, setTarget] = useState('500')
  const [rows, setRows] = useState<StationText[]>([
    station('s1', '变频器 1', 6, 2, 0, 0, 2), station('s2', '变频器 2', 6, 2, 0, 0, 2), station('s3', '变频器 3', 6, 2, 0, 0, 2),
    station('s4', '温控表', 4, 1, 0, 0, 0), station('s5', '电表', 20, 4, 0, 0, 0),
  ])
  const link: Link = {
    protocol, baud: num(baud), parity, stopBits, slaveDelay: num(slaveDelay), pollGap: num(pollGap), timeout: num(timeout),
    retries: num(retries), maxRegs: num(maxRegs), tcpLatency: num(tcpLatency),
  }
  const stations: Station[] = rows.map(r => ({
    id: r.id, name: r.name, regs: num(r.regs), regBlocks: num(r.regBlocks), bits: num(r.bits), bitBlocks: num(r.bitBlocks), writes: num(r.writes), offline: r.offline,
  }))
  const issue = linkIssue(link, stations)
  const cycle = issue ? null : pollCycle(stations, link)
  const limit = num(target)
  const pass = cycle && limit > 0 ? cycle.total <= limit : null
  const set = (id: string, patch: Partial<StationText>) => setRows(list => list.map(r => r.id === id ? { ...r, ...patch } : r))
  const add = () => setRows(list => {
    let n = list.length + 1
    while (list.some(r => r.id === `s${n}`)) n++
    return [...list, station(`s${n}`, `站 ${n}`, 10, 1, 0, 0, 0)]
  })
  const slowest = cycle ? [...cycle.stations].sort((a, b) => b.total - a.total)[0] : null

  return <div className={styles.tool}>
    <div className={styles.toolHead}>
      <h2>Modbus 通讯周期</h2>
      <span>主站（触摸屏或 PLC）逐站逐帧轮询。通讯周期按最不利分段估算，累计每帧的发送、等待和接收时间。</span>
    </div>
    <div className={styles.inputs}>
      <div className={styles.field}><span>协议</span>
        <div className={plc.segmented} role="group" aria-label="协议">
          <button type="button" aria-pressed={protocol === 'rtu'} onClick={() => setProtocol('rtu')}>RTU（串口）</button>
          <button type="button" aria-pressed={protocol === 'tcp'} onClick={() => setProtocol('tcp')}>TCP</button>
        </div>
      </div>
      {protocol === 'rtu' ? <>
        <label className={styles.field}><span>波特率</span>
          <Select label="波特率" value={baud} options={bauds.map(b => ({ value: String(b), label: String(b) }))} onChange={setBaud} /></label>
        <label className={styles.field}><span>校验</span>
          <Select label="校验" value={parity} options={[{ value: 'none', label: '无校验' }, { value: 'even', label: '偶校验' }, { value: 'odd', label: '奇校验' }]} onChange={v => setParity(v as Parity)} /></label>
        <label className={styles.field}><span>停止位</span>
          <Select label="停止位" value={String(stopBits)} options={[{ value: '1', label: '1' }, { value: '2', label: '2' }]} onChange={v => setStopBits(v === '2' ? 2 : 1)} /></label>
      </> : <NumField label="网络往返" value={tcpLatency} onChange={setTcpLatency} unit="ms" />}
      <NumField label="要求刷新周期" value={target} onChange={setTarget} unit="ms" />
    </div>
    <div className={styles.inputs}>
      <NumField label="从站响应时间" value={slaveDelay} onChange={setSlaveDelay} unit="ms" />
      <NumField label="通讯间隔" value={pollGap} onChange={setPollGap} unit="ms" />
      <NumField label="超时" value={timeout} onChange={setTimeoutMs} unit="ms" />
      <NumField label="重试次数" value={retries} onChange={setRetries} unit="次" />
      <NumField label="每帧最多字数" value={maxRegs} onChange={setMaxRegs} unit="字" />
    </div>

    <section className={styles.panel} aria-labelledby="mb-stations">
      <div className={styles.panelHead}>
        <h3 id="mb-stations">从站</h3>
        <span>“段数”是这些地址分成几段不连续的区域，每段至少一帧。写寄存器按每轮都写一次计；只在变化时写的不用填。</span>
      </div>
      <div className={`${plc.card} ${styles.stations}`}>
        <table className={plc.table} aria-labelledby="mb-stations">
          <thead><tr><th>站</th><th className={plc.num}>读寄存器</th><th className={plc.num}>段数</th><th className={plc.num}>读线圈 / 输入位</th><th className={plc.num}>段数</th>
            <th className={plc.num}>每轮写寄存器</th><th>离线</th><th className={plc.num}>帧</th><th className={plc.num}>时间 ms</th><th /></tr></thead>
          <tbody>{rows.map((r, i) => {
            const t = cycle?.stations[i]
            return <tr key={r.id} data-offline={r.offline || undefined}>
              <td><span className={styles.nameInput}><TextField label={`站名 ${i + 1}`} value={r.name} maxLength={24} onChange={name => set(r.id, { name })} /></span></td>
              <td className={plc.num}><Cell label={`${r.name} 读寄存器`} value={r.regs} onChange={regs => set(r.id, { regs })} /></td>
              <td className={plc.num}><Cell label={`${r.name} 寄存器段数`} value={r.regBlocks} onChange={regBlocks => set(r.id, { regBlocks })} /></td>
              <td className={plc.num}><Cell label={`${r.name} 读位`} value={r.bits} onChange={bits => set(r.id, { bits })} /></td>
              <td className={plc.num}><Cell label={`${r.name} 位段数`} value={r.bitBlocks} onChange={bitBlocks => set(r.id, { bitBlocks })} /></td>
              <td className={plc.num}><Cell label={`${r.name} 写寄存器`} value={r.writes} onChange={writes => set(r.id, { writes })} /></td>
              <td><input type="checkbox" aria-label={`${r.name} 离线`} checked={r.offline} onChange={event => set(r.id, { offline: event.target.checked })} /></td>
              <td className={plc.num}>{t ? t.frames : '—'}</td>
              <td className={plc.num}>{t ? trimNumber(t.total, 1) : '—'}</td>
              <td><KitButton className={plc.iconAction} aria-label={`删除 ${r.name}`} disabled={rows.length <= 1}
                onClick={() => setRows(list => list.filter(x => x.id !== r.id))}><IconTrashOutlineRegular size={14} /></KitButton></td>
            </tr>
          })}</tbody>
        </table>
      </div>
      <div><KitButton className={plc.button} disabled={rows.length >= 32} onClick={add}><IconPlusOutlineRegular size={14} />添加站</KitButton></div>
    </section>

    {issue ? <p className={plc.error} role="alert">{issue}</p> : cycle && <>
      <p className={styles.status} data-level={pass === false ? 'error' : 'ok'} role="status">
        <strong>{trimNumber(cycle.total, 1)} ms</strong><span>一轮轮询</span>
        {pass !== null && <span>{pass ? `满足 ${trimNumber(limit, 0)} ms 的刷新要求` : `超过要求的 ${trimNumber(limit, 0)} ms`}</span>}
      </p>
      <dl className={styles.facts}>
        <div><dt>每轮帧数</dt><dd>{cycle.frames}</dd></div>
        <div><dt>每秒轮数</dt><dd>{trimNumber(1000 / cycle.total, 2)}</dd></div>
        <div><dt>{protocol === 'rtu' ? '线路实际传数据' : '有效传输占比'}</dt><dd>{trimNumber(cycle.busy * 100, 1)} %</dd></div>
        <div><dt>最慢的站</dt><dd>{slowest ? `${slowest.name} ${trimNumber(slowest.total, 0)} ms` : '—'}</dd></div>
      </dl>
      <section className={styles.panel} aria-labelledby="mb-timeline">
        <div className={styles.panelHead}>
          <h3 id="mb-timeline">一轮的时间构成</h3>
          <span>{protocol === 'rtu' ? `每字节 ${charBits(link)} 位，按 ${baud} 波特率；帧间隔为 3.5 个字符（19200 以上固定 1.75 ms）。` : '按顺序轮询计；TCP 的报文传输时间可以忽略，主要是网络往返和从站处理。'}
            离线站按每轮试一帧、每次都等到超时计。</span>
        </div>
        <div className={styles.legendRow} aria-hidden="true">{parts.map(p => <span key={p.key} data-part={p.key}>{p.label}</span>)}</div>
        <div className={styles.timeline} role="list" aria-label="各站时间构成">
          {cycle.stations.map(s => <div key={s.id} className={styles.timelineRow} role="listitem">
            <span className={styles.timelineName}>{s.name}</span>
            <span className={styles.timelineBar} style={{ width: `${s.total / cycle.total * 100}%` }} title={`${s.name} ${trimNumber(s.total, 1)} ms`}>
              {parts.map(p => s.parts[p.key] > 0 && <span key={p.key} data-part={p.key} style={{ flexGrow: s.parts[p.key] }} />)}
            </span>
            <span className={styles.timelineValue}>{trimNumber(s.total, 1)} ms</span>
          </div>)}
        </div>
      </section>
      <section className={styles.panel} aria-labelledby="mb-alt">
        <div className={styles.panelHead}><h3 id="mb-alt">改进方案</h3><span>每项单独应用到当前设置上。</span></div>
        <div className={`${plc.card} ${styles.points}`}>
          <table className={plc.table} aria-labelledby="mb-alt">
            <thead><tr><th>方案</th><th className={plc.num}>一轮 ms</th><th className={plc.num}>节省</th><th>结论</th></tr></thead>
            <tbody>{alternatives(stations, link).map(a => <tr key={a.key}>
              <td>{a.label}</td><td className={plc.num}>{trimNumber(a.cycle, 1)}</td>
              <td className={plc.num}>{trimNumber((1 - a.cycle / cycle.total) * 100, 0)} %</td>
              <td data-level={limit > 0 && a.cycle > limit ? 'error' : 'ok'}>{limit > 0 ? (a.cycle <= limit ? '满足' : '不满足') : '—'}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <p className={styles.hint}>
          {stations.some(s => s.offline) && `一个离线站每轮要多等 ${trimNumber(totalOf({ send: 0, gap: 0, slave: 0, receive: 0, poll: 0, timeout: link.timeout * (1 + link.retries) }), 0)} ms：超时和重试次数不宜设得过大，或让主站暂停轮询离线站。`}
          把同一站要读的数据在从站里排成连续地址，通常比提高波特率更有效。不同触摸屏对离线站、写入时机和打包方式的处理不同，结果按顺序轮询估算。
        </p>
      </section>
    </>}
  </div>
}
