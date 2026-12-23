import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createAssistantApi, type Finding, type Review, type Target } from './assistantApi.ts'
import type { Management } from './ProjectManagement.tsx'
import { Dialog, KitButton } from './ui-kit/index.tsx'
import {
  IconChecklistOutlineRegular, IconChevronRightOutlineRegular,
  IconCopyOutlineRegular, IconLinkOutlineRegular, IconListPenOutlineRegular, IconSearchOutlineRegular,
} from './ui/icons/index.tsx'
import styles from './EngineeringAssistant.module.css'

const levels = { error: '严重', warning: '需核对', info: '提示' }
const coverage = {
  controllers: 'PLC 工程', points: 'IO 点', screens: '画面工程', devices: '台账设备',
  sequences: '逻辑', simulations: '工站', assemblies: '3D 场景', reports: '仿真报告', frameworks: '程序框架',
}
const localTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' })
const pageSize = 60
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
type CopyKind = 'prompt' | 'draft'
type ManualCopy = { kind: CopyKind; text: string }

function timeLabel(checkedAt: string) {
  const timestamp = new Date(checkedAt)
  return Number.isNaN(timestamp.getTime()) ? checkedAt : localTime.format(timestamp)
}

function DraftPreview({ draft }: { draft: string }) {
  return <div className={styles.document} aria-label="交接草稿正文" role="region" tabIndex={0}>
    {draft.trim().split(/(?=^##[ \t]+)/m).map((block, index) => {
      const [heading, ...lines] = block.trim().split(/\r?\n/)
      return heading?.startsWith('##') ? <section key={index}>
        <h3>{heading.replace(/^##\s+/, '')}</h3>
        <p>{lines.join('\n').trim()}</p>
      </section> : <p className={styles.documentTitle} key={index}>{block.trim().replace(/^# /, '')}</p>
    })}
  </div>
}

function Severity({ level }: { level: Finding['level'] }) {
  return <span className={styles.severity} data-level={level}>{levels[level]}</span>
}

function FindingDetail({ finding, areas, disabled, open }: {
  finding: Finding; areas: Review['areas']; disabled: boolean; open(target: Target): void
}) {
  return <>
    <header className={styles.detailHeader}>
      <div className={styles.detailMeta}><Severity level={finding.level} /><span>{areas[finding.area] ?? finding.area}</span></div>
      <h3>{finding.title}</h3>
      {finding.where && <p>{finding.where}</p>}
    </header>
    {finding.targets.length > 0 && <section className={styles.locations}>
      <h4>定位来源</h4>
      <div>{finding.targets.map(target => <KitButton key={`${target.kind}:${target.id}:${target.step ?? target.part ?? ''}`}
        className={styles.location} disabled={disabled} onClick={() => open(target)}>
        <IconLinkOutlineRegular size={15} aria-hidden="true" />{target.label}<IconChevronRightOutlineRegular size={14} aria-hidden="true" />
      </KitButton>)}</div>
    </section>}
    <section className={styles.evidence}><h4>证据</h4><p>{finding.evidence}</p></section>
    <section className={styles.retest}><h4>复测方法</h4><p>{finding.advice}</p></section>
  </>
}

export default function EngineeringAssistant(props: { hub: Management; workspaceId: string }) {
  return <Assistant key={props.workspaceId} {...props} />
}

function Assistant({ hub, workspaceId }: { hub: Management; workspaceId: string }) {
  const api = useMemo(() => createAssistantApi(workspaceId), [workspaceId])
  const [review, setReview] = useState<Review>()
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [level, setLevel] = useState('')
  const [area, setArea] = useState('')
  const [selection, select] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const [showDraft, setShowDraft] = useState(false)
  const [pending, setPending] = useState<CopyKind | 'locate'>()
  const [manualCopy, setManualCopy] = useState<ManualCopy>()
  const request = useRef<AbortController | undefined>(undefined)
  const details = useRef<HTMLDivElement>(null)
  const ids = useId()

  useEffect(() => {
    const abort = new AbortController()
    request.current = abort
    setLoading(true)
    setPending(undefined)
    setReadError('')
    setActionError('')
    setNotice('')
    setShowDraft(false)
    setManualCopy(undefined)
    void api.read(abort.signal).then(result => {
      if (abort.signal.aborted) return
      if (result.workspaceId !== workspaceId) throw new Error('检查结果不属于当前项目。')
      setReview(result)
    }).catch(error => {
      if (!abort.signal.aborted) setReadError(messageOf(error))
    }).finally(() => {
      if (!abort.signal.aborted) {
        request.current = undefined
        setLoading(false)
      }
    })
    return () => request.current?.abort()
  }, [api, workspaceId, hub.refreshKey])

  const search = query.trim().toLowerCase()
  const findings = review?.findings ?? []
  const matched = findings.filter(finding => (!level || finding.level === level) && (!area || finding.area === area)
    && (!search || [
      finding.title, finding.where, finding.evidence, finding.advice, finding.id,
      review?.areas[finding.area], ...finding.targets.map(target => target.label),
    ].join(' ').toLowerCase().includes(search)))
  const shown = matched.slice(0, limit)
  const selected = shown.find(finding => finding.id === selection) ?? shown[0]
  const actionable = !!review && !loading && !readError && !hub.busy
  const hasSavedObjects = review && Object.values(review.counts).some(count => count > 0)
  useEffect(() => { details.current?.scrollTo?.(0, 0) }, [selected?.id])

  async function verifyAndRun(action: CopyKind | Target) {
    if (!review || !actionable || request.current) return
    const abort = new AbortController()
    request.current = abort
    const kind = typeof action === 'string' ? action : 'locate'
    setPending(kind)
    setActionError('')
    setNotice('')
    try {
      const verified = await api.verify(review.revision, abort.signal)
      if (abort.signal.aborted) return
      if (verified.workspaceId !== workspaceId) throw new Error('检查结果不属于当前项目。')
      if (verified.revision !== review.revision) {
        setReview(verified)
        setShowDraft(false)
        setManualCopy(undefined)
        setNotice('工程内容已变化，已更新检查结果。请重新核对后' + (kind === 'locate' ? '定位。' : '复制。'))
        return
      }
      if (typeof action !== 'string') {
        hub.openFinding(workspaceId, action)
        return
      }
      const payload = kind === 'draft' ? review.draft : review.prompt + (selected ? '\n优先检查问题编号 ' + selected.id : '')
      try {
        await navigator.clipboard.writeText(payload)
        if (!abort.signal.aborted) setNotice(kind === 'draft' ? '已复制交接草稿。' : '已复制 Agent 提示。')
      } catch {
        if (!abort.signal.aborted) setManualCopy({ kind: action, text: payload })
      }
    } catch (error) {
      if (!abort.signal.aborted) setActionError(messageOf(error))
    } finally {
      if (!abort.signal.aborted) {
        request.current = undefined
        setPending(undefined)
      }
    }
  }

  function closeDialog() {
    if (pending) return
    setShowDraft(false)
    setManualCopy(undefined)
    setActionError('')
  }

  const draftDialog = showDraft || manualCopy?.kind === 'draft'
  const dialogOpen = draftDialog || manualCopy?.kind === 'prompt'
  return <div className={styles.assistant} aria-busy={loading || !!pending}>
    <div className={styles.summary}>
      <div className={styles.check}>
        <IconChecklistOutlineRegular aria-hidden="true" size={23} />
        <div>
          <strong>{review?.name ?? '项目检查'}</strong>
          <small>{loading ? '正在检查已保存内容…' : review ? <>
            {readError ? '上次检查时间' : '检查时间'} <time dateTime={review.checkedAt}>{timeLabel(review.checkedAt)}</time>
          </> : '当前项目的已保存内容'}</small>
        </div>
      </div>
      {review?.summary && <div className={styles.totals} role="group" aria-label="按问题级别筛选">
        {(Object.keys(levels) as Finding['level'][]).map(key =>
          <button type="button" key={key} data-level={key} className={styles.severity}
            aria-pressed={level === key} onClick={() => { setLevel(level === key ? '' : key); setLimit(pageSize) }}>
            {levels[key]} <b>{review.summary[key]}</b>
          </button>)}
      </div>}
      <div className={styles.actions}>
        <KitButton className="desktop-button" disabled={!actionable || !!pending || !review?.prompt} onClick={() => void verifyAndRun('prompt')}>
          <IconCopyOutlineRegular size={15} aria-hidden="true" />复制 Agent 提示</KitButton>
        <KitButton className="desktop-button desktop-primary" disabled={!actionable || !!pending || !review?.draft}
          onClick={() => { setNotice(''); setActionError(''); setShowDraft(true) }}>
          <IconListPenOutlineRegular size={16} aria-hidden="true" />预览交接草稿</KitButton>
      </div>
    </div>
    {review && <div className={styles.coverage}>
      <p>{review.basis || '检查范围为当前项目的已保存内容。'}</p>
      <dl aria-label="检查范围">{Object.entries(coverage).map(([key, label]) => <div key={key}>
        <dt>{label}</dt><dd>{review.counts[key] ?? '—'}</dd>
      </div>)}</dl>
    </div>}
    {(readError || (!dialogOpen && actionError)) && <p className={styles.error} role="alert">{readError || actionError}</p>}
    {!dialogOpen && notice && <p className={styles.notice} role="status">{notice}</p>}
    {review && <>
      <div className={styles.filters}>
        <div className={styles.search}>
          <IconSearchOutlineRegular aria-hidden="true" size={16} />
          <input type="search" aria-label="搜索问题" placeholder="搜索问题、对象或证据" value={query}
            onChange={event => { setQuery(event.target.value); setLimit(pageSize) }} />
        </div>
        <NativeSelect aria-label="问题级别" value={level} onChange={event => { setLevel(event.target.value); setLimit(pageSize) }}>
          <option value="">全部级别</option>
          {Object.entries(levels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="问题分类" value={area} onChange={event => { setArea(event.target.value); setLimit(pageSize) }}>
          <option value="">全部分类</option>
          {Object.entries(review.areas).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </NativeSelect>
      </div>
      <div className={styles.panes}>
        <div className={styles.listPane} role="region" aria-label="问题列表">
          <div className={styles.listHeader}><h4>检查发现</h4><span>{matched.length} / {findings.length} 项</span></div>
          <ul key={`${area}-${level}-${query}`} className={styles.list}>
            {shown.map(finding => <li key={finding.id}>
              <button type="button" className={styles.row} aria-label={finding.title} aria-pressed={selected?.id === finding.id}
                aria-describedby={ids + '-' + finding.id} aria-controls={ids + '-detail'} onClick={() => select(finding.id)}>
                <span className={styles.rowTitle}>{finding.title}</span>
                <span id={ids + '-' + finding.id} className={styles.rowMeta}>
                  <Severity level={finding.level} />
                  <span title={finding.where}>{finding.where || review.areas[finding.area] || finding.area}</span>
                </span>
              </button>
            </li>)}
            {!shown.length && <li className={styles.listEmpty}>{findings.length ? '没有匹配的问题' : '没有检查发现'}</li>}
            {matched.length > limit && <li><KitButton className={styles.more} onClick={() => setLimit(limit + pageSize)}>显示更多</KitButton></li>}
          </ul>
        </div>
        <div className={styles.detail} ref={details} role="region" id={ids + '-detail'} aria-label="问题详情">
          {selected ? <FindingDetail finding={selected} areas={review.areas} disabled={!actionable || !!pending}
            open={target => void verifyAndRun(target)} /> : <div className={styles.empty}>
            {findings.length ? <IconSearchOutlineRegular aria-hidden="true" size={24} /> : <IconChecklistOutlineRegular aria-hidden="true" size={24} />}
            <strong>{findings.length ? '没有符合筛选条件的问题' : hasSavedObjects
              ? '已保存内容未发现此范围内的问题' : '当前项目没有可检查的已保存对象'}</strong>
            {findings.length ? <p>可调整搜索词、问题级别或分类。</p>
              : hasSavedObjects && <p>实际工程状态和现场测试结果仍需核对。</p>}
          </div>}
        </div>
      </div>
    </>}
    {dialogOpen && review && <Dialog bare open title={draftDialog ? '交接草稿' : 'Agent 提示'}
      onOpenChange={open => { if (!open) closeDialog() }}>
      <div className={styles.preview}>
        <header className={styles.previewHeader}>
          <h2>{draftDialog ? '交接草稿' : 'Agent 提示'}</h2>
          <p>{review.name}</p>
        </header>
        {manualCopy ? <div className={styles.manual}>
          <label htmlFor={ids + '-manual'}>无法写入剪贴板，可手动复制以下文本。</label>
          <textarea id={ids + '-manual'} aria-label="手动复制文本" readOnly autoFocus value={manualCopy.text}
            onFocus={event => event.currentTarget.select()} />
        </div> : <DraftPreview draft={review.draft} />}
        {actionError && <p className={styles.error} role="alert">{actionError}</p>}
        {notice && <p className={styles.notice} role="status">{notice}</p>}
        <footer className={styles.previewActions}>
          <KitButton disabled={!!pending} onClick={closeDialog}>关闭</KitButton>
          {draftDialog && !manualCopy && <KitButton disabled={!actionable || !!pending} onClick={() => void verifyAndRun('draft')}>复制交接草稿</KitButton>}
        </footer>
      </div>
    </Dialog>}
  </div>
}
