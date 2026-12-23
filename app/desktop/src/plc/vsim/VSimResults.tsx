import { useState, type ReactNode } from 'react'
import { KitButton, Select } from '../../ui-kit/index.tsx'
import { IconDownloadOutlineRegular, IconPlayOutlineRegular } from '../../ui-primitives.ts'
import cam from '../cam/Cam.module.css'
import plc from '../Plc.module.css'
import { outcomeNames, type CycleTimeline, type DebugReport, type Scenario, type Segment } from './kernel/analysis.ts'
import { issueNames, type QualityReport, type Waiting } from './kernel/model.ts'
import { seconds, valueLabel } from './VSimRun.tsx'
import styles from './VSim.module.css'

const fmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const empty = '—'

export function VSimTiming({ report, openStep }: { report: DebugReport | null; openStep?: ((id: string) => void) | undefined }) {
  const [number, setNumber] = useState('')
  const timing = report?.timing
  if (!report || !timing) return <p className={styles.blank}>完成一次正常运行或故障扫描后查看节拍。</p>
  const cycle = timing.cycles.find(c => String(c.number) === number) ?? timing.cycles[0]
  const deviceNames = new Map(report.devices.map(d => [d.id, d.name]))
  return <div className={styles.stack}>
    <dl className={styles.metrics}>
      <div><dt>平均节拍</dt><dd data-testid="vsim-cycle-mean">{timing.cycle.count ? seconds(timing.cycle.mean) + ' s' : empty}</dd></div>
      <div><dt>最大节拍</dt><dd>{timing.cycle.count ? seconds(timing.cycle.max) + ' s' : empty}</dd></div>
      <div><dt>每小时产能</dt><dd>{timing.hourly ? fmt.format(timing.hourly) + ' 循环' : empty}</dd></div>
      <div><dt>样本</dt><dd>{timing.cycle.count} 个循环</dd></div>
    </dl>
    {report.baseline?.quality && <QualitySection quality={report.baseline.quality} />}
    <section className={styles.section}>
      <div className={styles.sectionHead}><h3>设备甘特图</h3>
        {cycle && <Select label="显示循环" value={String(cycle.number)} options={timing.cycles.map(c => ({ value: String(c.number), label: '第 ' + c.number + ' 循环' }))}
          onChange={setNumber} />}
      </div>
      {cycle ? <Gantt cycle={cycle} names={deviceNames} steps={report.stepLabels} /> : <p className={cam.hint}>没有可显示的完整循环。</p>}
    </section>
    <section className={styles.section}>
      <h3>每步耗时</h3>
      {!timing.steps.length ? <p className={cam.hint}>暂无已完成的步。</p> : <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="每步耗时">
        <table className={plc.table}>
          <thead><tr><th>步</th><th>样本</th><th>最短 (s)</th><th>平均 (s)</th><th>最长 (s)</th><th>等待原因</th>
            {openStep && <th>逻辑</th>}</tr></thead>
          <tbody>{timing.steps.map(step => <tr key={step.id}>
            <td><strong>{step.no} {step.name}</strong></td><td>{step.count}</td><td>{seconds(step.min)}</td>
            <td>{seconds(step.mean)}</td><td>{seconds(step.max)}</td>
            <td>{step.reason?.variables.length ? <>
              <code>{step.reason.variables.join('、')}</code>
              {step.reason.devices.length ? <small className={plc.sub}>{step.reason.devices.map(d => deviceNames.get(d) ?? d).join('、')}</small> : null}
            </> : <span title={step.reason?.condition}>{step.reason?.condition || empty}</span>}</td>
            {openStep && <td><KitButton className={plc.button} onClick={() => openStep(step.id)}
              aria-label={`查看第 ${step.no} 步`}>查看此步</KitButton></td>}
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
    {!!timing.bottlenecks.length && <section className={styles.section}><h3>耗时较长的步</h3>
      <ul className={styles.checks}>{timing.bottlenecks.map(step => <li key={step.step}><strong>{step.step}</strong>
        {step.parallel && <span>该步其他设备空闲，可考虑并行。</span>}</li>)}</ul>
    </section>}
  </div>
}

function Gantt({ cycle, names, steps }: { cycle: CycleTimeline; names: Map<string, string>; steps: Record<string, string> }) {
  const slice = (span: Segment, label: string, index: number, step = false) =>
    <span key={index} title={label + ' · ' + seconds(span.start) + '–' + seconds(span.end) + ' s'} className={styles.ganttBar} data-step={step || undefined}
      style={{ left: (span.start / cycle.time * 100) + '%', width: ((span.end - span.start) / cycle.time * 100) + '%' }} role="listitem"
      aria-label={label + '，' + seconds(span.start) + ' 至 ' + seconds(span.end) + ' 秒'}>{step ? steps[span.id]?.split(' ')[0] : ''}</span>
  return <div className={styles.gantt} role="region" aria-label={'第 ' + cycle.number + ' 循环甘特图'} tabIndex={0}>
    <div className={styles.axisTicks}>{[0, .25, .5, .75, 1].map(f => <span key={f}>{seconds(cycle.time * f)} s</span>)}</div>
    <div className={styles.ganttLine}><strong>步区间</strong><div className={styles.track} role="list" aria-label="步区间">
      {cycle.steps.map((s, i) => slice(s, steps[s.id] ?? s.id, i, true))}
    </div></div>
    {[...names].map(([id, name]) => <div className={styles.ganttLine} key={id}><span title={name}>{name}</span>
      <div className={styles.track} role="list" aria-label={name + '动作区间'}>
        {cycle.steps.slice(1).map((s, i) => <span key={i} className={styles.stepMarker} style={{ left: (100 * s.start / cycle.time) + '%' }} />)}
        {cycle.motion.filter(s => s.id === id).map((s, i) => slice(s, name, i))}
      </div></div>)}
  </div>
}

export function VSimReport({ report, ready, canExport, active, runBatch, cancel, exporting, exportFile, exportedPath, saveState }: {
  report: DebugReport | null; ready: boolean; canExport: boolean; active: { done: number; total: number } | null
  runBatch(): void; cancel(): void; exporting: boolean; exportFile(): void; exportedPath: string; saveState: string
}) {
  const [copied, setCopied] = useState('')
  const [qualityCase, setQualityCase] = useState('baseline')
  const scenarioRows = report ? [report.baseline, ...report.scenarios].filter((s): s is Scenario => !!s) : []
  const measured = scenarioRows.filter(s => s.quality)
  const shown = measured.find(s => (s.id ?? 'baseline') === qualityCase) ?? measured[0]
  return <div className={styles.stack}>
    <section className={styles.section}>
      <div className={styles.sectionHead}><h3>故障扫描</h3><div className={plc.toolbar}>
        {active ? <KitButton className={plc.button} onClick={cancel}>取消扫描</KitButton>
          : <KitButton className={plc.primary} disabled={!ready} onClick={runBatch}><IconPlayOutlineRegular size={14} />运行故障扫描</KitButton>}
        <KitButton className={plc.button} disabled={!canExport || !report || !!active || exporting} onClick={exportFile}>
          <IconDownloadOutlineRegular size={14} />{exporting ? '正在导出…' : '导出 Excel'}
        </KitButton>
      </div></div>
      {active && <label className={styles.progress}><span role="status">已完成 {active.done} / {active.total} 个场景</span>
        <progress value={active.done} max={active.total} /></label>}
      {saveState && <p className={cam.hint} role="status">{saveState}</p>}
      {!scenarioRows.length ? <p className={cam.hint}>故障扫描会先运行正常场景，再从复位状态逐个注入已保存的故障。</p> : <div className={styles.tableWrap}
        tabIndex={0} role="region" aria-label="故障扫描结果">
        <table className={plc.table}>
          <thead><tr><th>场景</th><th>结果</th><th>结束步</th><th>时间 (s)</th><th>说明</th></tr></thead>
          <tbody>{scenarioRows.map(s => <tr key={s.id ?? 'baseline'}>
            <td><strong>{s.name}</strong></td>
            <td><span className={styles.verdict} data-pass={s.passed}>{outcomeNames[s.outcome]}</span></td>
            <td>{report?.stepLabels[s.step] ?? s.stepNo}</td><td>{seconds(s.t)}</td>
            <td>{s.outcome === 'collision' ? s.issues.find(issue => issue.kind === 'collision')?.text ?? '运行中发现干涉'
              : s.injected === false ? '结束前尚未到达注入时刻' : s.outcome === 'passed' || s.outcome === 'unaffected' ? '完成 ' + s.cycles + ' 个循环 · ' + seconds(s.cycleMs) + ' s / 循环'
              : (s.issues.find(issue => issue.kind === 'sync' || issue.kind === 'label_miss') ??
                s.issues.find(issue => issue.kind === 'quality' || issue.kind === 'spill'))?.text
                ?? (s.waiting.length ? <WaitList values={s.waiting} /> : s.issues.at(-1)?.text ?? (s.outcome === 'alarm' ? '到达用户指定的报警步' : '未完成循环'))}</td>
          </tr>)}</tbody>
        </table></div>}
      {exportedPath && <div className={styles.exported}>
        <label className={cam.field}><span>报告文件</span><input className="hmi-field" readOnly value={exportedPath} /></label>
        <KitButton className={plc.button} onClick={() => {
          void navigator.clipboard?.writeText(exportedPath).then(() => setCopied(exportedPath), () => setCopied(''))
        }}>{copied === exportedPath ? '已复制' : '复制路径'}</KitButton>
      </div>}
    </section>
    {shown?.quality && <QualitySection key={shown.id ?? 'baseline'} quality={shown.quality} picker={measured.length > 1 &&
      <Select label="质量场景" value={shown.id ?? 'baseline'} options={measured.map(s => ({ value: s.id ?? 'baseline', label: s.name }))}
        onChange={setQualityCase} />} />}
    {report && <>
      <section className={styles.section}><h3>覆盖率</h3>
        <p className={cam.hint}>步 {report.coverage.steps.length} / {report.coverage.steps.length + report.coverage.missedSteps.length} · 转移 {report.coverage.transitions.length} / {report.coverage.transitions.length + report.coverage.missedTransitions.length}</p>
        {!!report.coverage.missedSteps.length && <div><strong>未覆盖步</strong><ul className={styles.checks}>
          {report.coverage.missedSteps.map(id => <li key={id}>{report.stepLabels[id] ?? id}</li>)}
        </ul></div>}
        {!!report.coverage.missedTransitions.length && <div><strong>未触发转移</strong><ul className={styles.checks}>
          {report.coverage.missedTransitions.map(id => <li key={id}><code>{report.transitionLabels[id] ?? id}</code></li>)}
        </ul></div>}
        {!!report.traceDropped && <p className={plc.warn}>已裁剪最早的 {report.traceDropped.toLocaleString()} 条时间轴事件。</p>}
      </section>
      {scenarioRows.some(s => s.issues.length > 0) && <section className={styles.section}><h3>诊断明细</h3>
        {scenarioRows.filter(s => s.issues.length > 0).map(s => <details className={styles.record} key={s.id ?? 'baseline'}>
          <summary><strong>{s.name}</strong><span>{s.issues.length} 条</span></summary>
          <ul className={styles.checks}>{s.issues.map((i, index) => <li key={index} data-error={i.level === 'error' || undefined}>
            <strong>{seconds(i.t)} s · 第 {i.stepNo} 步 · {issueNames[i.kind]}</strong><span>{i.text}</span>
            {!!i.waiting?.length && <WaitList values={i.waiting} />}
          </li>)}</ul>
        </details>)}
      </section>}
    </>}
  </div>
}

function QualitySection({ quality, picker }: { quality: QualityReport; picker?: ReactNode }) {
  const [page, setPage] = useState(0)
  const size = 50, pages = Math.ceil(quality.rows.length / size), current = Math.max(0, Math.min(page, pages - 1))
  const attrs = Object.entries(quality.attributes)
  const ruleNames = new Map(quality.rules.map(rule => [rule.id, rule.name]))
  return <section className={styles.section}>
    <div className={styles.sectionHead}><h3>质量</h3>{picker}</div>
    <dl className={styles.metrics}>
      <div><dt>产出</dt><dd>{quality.produced} 件</dd></div>
      <div><dt>合格</dt><dd>{quality.qualified} 件</dd></div>
      <div><dt>剔除</dt><dd>{quality.rejected} 件</dd></div>
      <div><dt>误剔除</dt><dd>{quality.falseRejected} 件</dd></div>
    </dl>
    {quality.summary && <p className={cam.hint}>{quality.summary}</p>}
    {quality.produced + quality.rejected > quality.rows.length && <p className={plc.warn}>明细已截断 · 汇总含全部工件</p>}
    {quality.rules.length > 0 && <ul className={styles.checks}>
      {quality.rules.map(rule => <li key={rule.id} data-error={rule.failures > 0 || undefined}>
        <strong>{rule.name}</strong><span>{rule.failures} 件不合格</span>
      </li>)}
    </ul>}
    {attrs.length > 0 && <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="工件属性统计">
      <table className={plc.table}>
        <thead><tr><th>数值属性</th><th>样本</th><th>最小</th><th>平均</th><th>最大</th></tr></thead>
        <tbody>{attrs.map(([attr, stats]) => <tr key={attr}><td><code>{attr}</code></td><td>{stats.count}</td>
          <td>{valueLabel(stats.min)}</td><td>{valueLabel(stats.mean)}</td><td>{valueLabel(stats.max)}</td></tr>)}</tbody>
      </table>
    </div>}
    {quality.rows.length === 0 ? <p className={cam.hint}>暂无到达出口或剔除位的工件。</p> : <>
      <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="逐件质量判定">
        <table className={plc.table}>
          <thead><tr><th>工件</th><th>时间 (s)</th><th>出口</th><th>属性</th><th>判定</th></tr></thead>
          <tbody>{quality.rows.slice(current * size, (current + 1) * size).map(row => <tr key={row.part}>
            <td><code>{row.part}</code></td><td>{seconds(row.t, 3)}</td><td>{row.exit === 'reject' ? '剔除位' : row.exit === 'sort' ? '分拣口' : '出料口'}</td>
            <td>{Object.entries(row.attrs).map(([attr, value]) =>
              attr + ' = ' + (typeof value === 'boolean' ? value ? '是' : '否' : valueLabel(value))).join(' · ') || empty}</td>
            <td>{row.exit === 'reject' ? row.falseReject ? '误剔除' : '剔除' : <span className={styles.verdict} data-pass={!row.failed.length}>
              {row.failed.length ? '不合格：' + row.failed.map(id => ruleNames.get(id) ?? id).join('、') : '合格'}</span>}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {pages > 1 && <div className={plc.toolbar}>
        <KitButton className={plc.button} disabled={current === 0} onClick={() => setPage(current - 1)}>上一页</KitButton>
        <span>{current + 1} / {pages} 页</span>
        <KitButton className={plc.button} disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>下一页</KitButton>
      </div>}
    </>}
  </section>
}

function WaitList({ values }: { values: Waiting[] }) {
  return <ul className={styles.waitList}>{values.map(v => <li key={v.transition}><code>{v.condition}</code>
    {v.variables.length > 0 && <span> 等待 {v.variables.join('、')}</span>}</li>)}</ul>
}
