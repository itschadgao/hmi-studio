import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { useEffect, useRef, useState } from 'react'
import { KitButton } from './ui-kit/index.tsx'
import type { Management } from './ProjectManagement.tsx'
import type { Data, Device } from './deviceRegistry.ts'
import type { DeviceRoute } from '../support/src/types.ts'
import { deviceSource, readLink, verifySource, writeLink } from './deviceSupport.ts'
import { SupportEvidence } from './projectVariables/SupportEvidence.tsx'
import { createVSimApi, type VSimSummary, type StoredReport } from './plc/vsim/vsimApi.ts'
import styles from './DeviceSupport.module.css'

const verdict = { passed: '通过', alarm: '报警', deadlock: '卡死无报警', unaffected: '未受影响',
  collision: '干涉', interlock: '互锁违反', issues: '发现问题', incomplete: '未完成' }

export function reportSummary(item: VSimSummary, report: StoredReport) {
  if (item.sequenceId !== report.sequenceId || report.configUpdatedAt && report.configUpdatedAt !== item.updatedAt) {
    throw new Error('报告与当前仿真配置不一致，请重新运行后保存报告。')
  }
  const when = new Date(report.savedAt)
  if (!/^[a-f0-9]{12}$/.test(item.id) || !Number.isFinite(when.getTime()) || !Array.isArray(report.scenarios)) {
    throw new Error('报告信息不完整，不能附入工单。')
  }
  // Omit free-form scenario descriptions, project paths and live values.
  const sample = report.baseline
  const totals = report.scenarios.length
  const failed = report.scenarios.filter(row => !row.passed).length
  return [
    '虚拟调试 · 已保存报告 ' + item.id + ' · ' + when.toISOString(),
    '基准运行 ' + (sample ? verdict[sample.outcome] ?? '待核对' : '未执行') +
      '，场景 ' + totals + ' 个，未通过 ' + failed + ' 个。',
    '仿真历史快照，未验证当前步序及现场情况。设备关联由工程师确认。',
  ].join('\n')
}

function ReportAttachment({ workspaceId, change, confirmed }: {
  workspaceId: string; change(value: string): void; confirmed: boolean
}) {
  const [items, setItems] = useState<VSimSummary[]>()
  const [selected, select] = useState('')
  const [summary, setSummary] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void createVSimApi(workspaceId).list().then(result => {
      if (active) setItems(result.vsims)
    }).catch(reason => { if (active) setError(String(reason)) })
    return () => { active = false }
  }, [workspaceId])
  useEffect(() => {
    const target = items?.find(row => row.id === selected)
    if (!target) return
    const ac = new AbortController()
    void createVSimApi(workspaceId).report(target.id, ac.signal).then(report => {
      if (ac.signal.aborted) return
      if (!report) throw new Error('所选仿真还没有保存诊断报告。')
      setSummary(reportSummary(target, report))
    }).catch(reason => { if (!ac.signal.aborted) setError(String(reason)) })
    return () => ac.abort()
  }, [workspaceId, selected, items])
  return <div className={styles.report}>
    {items?.length ? <NativeSelect aria-label="选择虚拟调试报告" value={selected} onChange={e => {
      setError(''); change(''); setSummary(''); select(e.target.value)
    }}>
      <option value="">选择当前工程的仿真…</option>
      {items.map(row => <option key={row.id} value={row.id}>{row.name} · {row.id}</option>)}
    </NativeSelect> : !error && <small>{items ? '当前项目没有已保存的虚拟调试。' : '正在读取…'}</small>}
    {error && <span role="alert">{error}</span>}
    {summary && <><pre>{summary}</pre>
      <label><input type="checkbox" checked={confirmed} onChange={e => change(e.target.checked ? summary : '')} />
        已核对此报告与所选设备有关，附入内部记录</label></>}
  </div>
}

export function DeviceSupport({ hub, data, device, busy }: { hub: Management; data: Data; device: Device; busy: boolean }) {
  const { workspaceId } = data
  const projects = hub.rows.filter(row => !!row.supportId)
  const [linked, setLinked] = useState<string>()
  const [choice, setChoice] = useState('')
  const [error, setError] = useState('')
  const [clip, setClip] = useState('')
  const [report, setReport] = useState('')
  const [reportsOpen, showReports] = useState(false)
  const [request, setRequest] = useState(0)
  const live = useRef(false)
  const running = useRef(false)
  useEffect(() => {
    const ac = new AbortController()
    live.current = true
    setLinked(undefined)
    setError('')
    void readLink(workspaceId, ac.signal).then(id => {
      if (!ac.signal.aborted) { setLinked(id); setChoice(id) }
    }).catch(reason => { if (!ac.signal.aborted) setError(String(reason)) })
    return () => { live.current = false; ac.abort() }
  }, [workspaceId, request])
  const project = projects.find(row => row.supportId === linked)
  const valid = !!project?.available && choice === linked
  const disabled = busy || linked === undefined
  async function act(action: DeviceRoute['action'] | 'link') {
    if (disabled || running.current || linked === undefined) return
    running.current = true
    hub.setBusy(true)
    setError('')
    try {
      if (action === 'link') {
        await writeLink(workspaceId, linked, choice)
        if (live.current) { setLinked(choice); setClip(''); setReport(''); showReports(false) }
        return
      }
      if (!valid || !project || !hub.row) throw new Error('请先关联可用的技术支持项目。')
      const source = deviceSource(data, hub.row, device, [clip, report].filter(Boolean).join('\n\n'))
      await verifySource(source, linked)
      if (live.current) hub.setDeviceVisit({ project, route: { action, source } })
    } catch (reason) { if (live.current) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { running.current = false; hub.setBusy(false) }
  }
  return <section className={styles.group} aria-label="设备技术支持">
    <div className={styles.row}>
      <strong>技术支持</strong>
      <NativeSelect aria-label="关联技术支持项目" value={choice} disabled={disabled} onChange={e => {
        setChoice(e.target.value); setClip(''); setReport(''); showReports(false)
      }}>
        <option value="">{linked ? '解除工程关联' : '选择技术支持项目…'}</option>
        {linked && !project && <option value={linked} disabled>原项目未登记</option>}
        {projects.map(row => <option key={row.id} value={row.supportId} disabled={!row.available}>
          {row.name}{projects.some(other => other.id !== row.id && other.name === row.name) ? ' · ' + row.path : ''}{!row.available && '（不可用）'}
        </option>)}
      </NativeSelect>
      {choice !== linked && linked !== undefined && <KitButton className="desktop-button" disabled={busy}
        onClick={() => void act('link')}>{!choice ? '确认解除' : linked ? '更改关联' : '关联本工程'}</KitButton>}
    </div>
    {error && <div className={styles.row} role="alert"><span className="desktop-error">{error}</span>
      <KitButton className="desktop-button" disabled={busy} onClick={() => setRequest(n => n + 1)}>重读关联</KitButton></div>}
    {!projects.length && !linked ? <small>请先通过「新建项目 → 技术支持」建立受理工单的项目。</small>
      : !valid ? <small>{linked && !project?.available ? '原支持项目已移除或不可用。' : ''}
        关联适用于当前工程下的全部设备。更改关联不会迁移工单，重新关联原项目可查原记录。</small>
      : <>
        <div className={styles.actions}>
          <KitButton className="desktop-button" disabled={busy} onClick={() => void act('manual')}>查手册</KitButton>
          <KitButton className="desktop-button desktop-primary" disabled={busy} onClick={() => void act('new')}>受理工单</KitButton>
          <KitButton className="desktop-button" disabled={busy} onClick={() => void act('history')}>关联历史</KitButton>
        </div>
        <SupportEvidence workspaceId={workspaceId} onChange={setClip} />
        <details onToggle={e => { if (e.currentTarget.open) showReports(true) }}>
          <summary>附虚拟调试报告<span>{report ? '已确认' : '可选'}</span></summary>
          {reportsOpen && <ReportAttachment workspaceId={workspaceId} change={setReport} confirmed={!!report} />}
        </details>
      </>}
  </section>
}
