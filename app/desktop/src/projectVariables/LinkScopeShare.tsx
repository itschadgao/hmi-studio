import { memo, useId, useMemo, useRef, useState } from 'react'
import { IconCopyOutlineRegular, IconLinkOutlineRegular } from '../ui/icons/index.tsx'
import { Dialog, KitButton } from '../ui-kit/index.tsx'
import { typeNames, type Variable } from './model.ts'
import type { View } from './store.ts'
import styles from './LinkScopeShare.module.css'

const states = {
  waiting: '等待 LinkScope 连接',
  connected: '已连接',
  disconnected: '已断开，等待重连',
}

function ConnectionCode({ code }: { code: string }) {
  const field = useRef<HTMLInputElement>(null)
  const [feedback, setFeedback] = useState('')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setFeedback('已复制连接码')
    } catch {
      field.current?.focus()
      field.current?.select()
      setFeedback('已选中连接码，可按 Ctrl+C 复制')
    }
  }
  return <div className={styles.code}>
    <input ref={field} type="text" aria-label="LinkScope 连接码" value={code} readOnly spellCheck={false}
      autoComplete="off" onFocus={event => event.currentTarget.select()}/>
    <KitButton className="desktop-button" onClick={() => void copy()}>
      <IconCopyOutlineRegular size={15} aria-hidden="true"/>复制连接码
    </KitButton>
    {feedback && <small role="status">{feedback}</small>}
  </div>
}

export const LinkScopeShare = memo(function LinkScopeShare({ code, status, count, total, disabled, busy, sourceInUse, start, choose, stop }: {
  code: string | undefined
  status: NonNullable<View['share']>['status'] | undefined
  count: number
  total: number
  disabled: boolean
  busy: boolean
  sourceInUse: boolean
  start: () => void
  choose: () => void
  stop: () => void
}) {
  const heading = useId()
  const description = code
    ? status === 'disconnected' ? '连接已中断，远端值失效。LinkScope 可使用同一连接码重连。'
      : status === 'connected' ? '已共享的变量可双向读写。' : '在 LinkScope 输入此码，开始采集和写回。'
    : !total ? '创建变量后即可生成连接码。'
      : sourceInUse ? '请先在「数据源」结束只读连接，再生成双向共享的连接码。'
        : '一键共享全部或指定变量。已选变量均可由 LinkScope 读取和写回。'
  return <section className={styles.banner} aria-labelledby={heading}>
    <IconLinkOutlineRegular size={21} aria-hidden="true" />
    <div className={styles.content}>
      <div className={styles.heading}>
        <strong id={heading}>连接 LinkScope</strong>
        {code && <small>{count} 个共享变量</small>}
        {(status || busy) && <span className={styles.status} data-status={status} role="status">
          {busy ? code ? '正在停止共享…' : '正在生成连接码…' : status && states[status]}
        </span>}
      </div>
      <small>{description}</small>
      {code && <ConnectionCode key={code} code={code}/>}
    </div>
    <div className={styles.actions}>
      {code ? <KitButton className="desktop-button" disabled={busy} onClick={stop}>停止共享</KitButton> : <>
        <KitButton className="desktop-button desktop-primary" disabled={disabled || busy || !total} onClick={start}>生成连接码</KitButton>
        <KitButton className="desktop-button" disabled={disabled || busy || !total} onClick={choose}>选择共享变量</KitButton>
      </>}
    </div>
  </section>
})

const pageSize = 60

export const LinkScopeSharePicker = memo(function LinkScopeSharePicker({ variables, disabled, busy, error, close, start }: {
  variables: Variable[]
  disabled: boolean
  busy: boolean
  error: string
  close: () => void
  start: (ids: string[]) => Promise<boolean>
}) {
  const [query, search] = useState('')
  const [page, go] = useState(0)
  const [selected, pick] = useState(() => new Set(variables.map(v => v.id)))
  const list = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? variables.filter(v => [v.name, v.unit, typeNames[v.type]].join(' ').toLowerCase().includes(q)) : variables
  }, [query, variables])
  const ids = variables.filter(v => selected.has(v.id)).map(v => v.id)
  const visiblePage = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1))
  const from = visiblePage * pageSize
  const allChosen = rows.every(v => selected.has(v.id))
  const showPage = (next: number) => {
    go(next)
    if (list.current) list.current.scrollTop = 0
  }

  return <Dialog bare open title="选择 LinkScope 共享变量" onOpenChange={open => { if (!open && !busy) close() }}>
    <form className={styles.picker} onSubmit={event => {
      event.preventDefault()
      if (!disabled && !busy && ids.length) void start(ids).then(ok => { if (ok) close() })
    }}>
      <header>
        <h2>选择 LinkScope 共享变量</h2>
        <p>默认共享全部变量。LinkScope 可以读取和写回已选变量。</p>
      </header>
      <div className={styles.filters}>
        <input type="search" aria-label="搜索共享变量" placeholder="搜索名称、类型或单位" value={query} autoFocus
          onChange={event => { search(event.target.value); showPage(0) }}/>
        <KitButton className="desktop-button" disabled={busy || allChosen}
          onClick={() => pick(new Set([...selected, ...rows.map(v => v.id)]))}>全选结果</KitButton>
        <KitButton className="desktop-button" disabled={busy || !ids.length} onClick={() => pick(new Set())}>清空选择</KitButton>
      </div>
      <div ref={list} className={styles.list} role="group" aria-label="可共享变量">
        {rows.slice(from, from + pageSize).map(v => <label key={v.id} className={styles.option}>
          <input type="checkbox" checked={selected.has(v.id)} disabled={busy} onChange={event => {
            const next = new Set(selected)
            if (event.target.checked) next.add(v.id)
            else next.delete(v.id)
            pick(next)
          }}/>
          <span>{v.name}</span><small>{typeNames[v.type]}{v.unit && ` · ${v.unit}`}</small>
        </label>)}
        {!rows.length && <p>没有匹配的项目变量。</p>}
      </div>
      <div className={styles.move}>
        <small>已选 {ids.length} / {variables.length} 个变量</small>
        {rows.length > pageSize && <div aria-label="共享变量分页" role="group" className={styles.filters}>
          <KitButton className="desktop-button" disabled={busy || !visiblePage} onClick={() => showPage(visiblePage - 1)}>上一页</KitButton>
          <small>{from + 1}–{Math.min(from + pageSize, rows.length)} / {rows.length}</small>
          <KitButton className="desktop-button" disabled={busy || from + pageSize >= rows.length} onClick={() => showPage(visiblePage + 1)}>下一页</KitButton>
        </div>}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <footer>
        <KitButton disabled={busy} onClick={close}>取消</KitButton>
        <KitButton type="submit" disabled={disabled || busy || !ids.length}>{busy ? '正在生成…' : '生成连接码'}</KitButton>
      </footer>
    </form>
  </Dialog>
})
