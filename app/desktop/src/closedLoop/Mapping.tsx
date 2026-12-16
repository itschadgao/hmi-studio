import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useId, useMemo, useState } from 'react'
import type { StoredSequence } from '../plc/sequence/sequenceApi.ts'
import type { StoredVSim } from '../plc/vsim/vsimApi.ts'
import { sourceNames, typeNames, type Variable } from '../projectVariables/model.ts'
import { plantPorts, type PlantPort } from './plant.ts'
import { slotFor, type Setup, type Slot } from './types.ts'
import styles from './Mapping.module.css'

type Direction = Slot['direction']
type Editor = { setup: Setup; variables: Variable[]; disabled: boolean; onChange: (next: Slot[]) => void }
type Props = Editor & { config: StoredVSim | null; sequence: StoredSequence | null }
const PAGE_SIZE = 16
const DIRECTION_LIMIT = 1000
const TOTAL_LIMIT = DIRECTION_LIMIT * 2
const PORT_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,95}$/
const directionLabel = { command: '命令', feedback: '反馈' }
const sceneDirection = { command: '命令 · 软 PLC → 模型', feedback: '反馈 · 模型 → 软 PLC' }
const genericDirection = { command: '命令 · 软 PLC → HMI', feedback: '反馈 · HMI → 软 PLC' }
const allowsFeedback = (variable: Variable) => variable.source === 'manual' || variable.source === 'simulation'
const sameVariable = (slot: Slot, variable: Variable | undefined) =>
  !!variable && slot.id === variable.id && slot.name === variable.name && slot.type === variable.type && slot.unit === variable.unit
const kindLabel = (type: Variable['type'], unit: string) => [typeNames[type], unit].filter(Boolean).join(' · ')

const counts = (slots: Slot[]) => {
  const command = slots.filter(slot => slot.direction === 'command').length
  return { command, feedback: slots.length - command }
}
const free = (slots: Slot[], direction: Direction) =>
  Math.max(0, Math.min(TOTAL_LIMIT - slots.length, DIRECTION_LIMIT - counts(slots)[direction]))

function groupSlots(slots: Slot[], keyOf: (slot: Slot) => string) {
  const groups = new Map<string, Slot[]>()
  for (const slot of slots) {
    const key = keyOf(slot), group = groups.get(key)
    if (group) group.push(slot)
    else groups.set(key, [slot])
  }
  return groups
}

function usePage() {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const terms = query.trim().toLowerCase().split(/\s+/)
  return {
    query, page, setPage,
    search: (value: string) => { setQuery(value); setPage(0) },
    matches: (...values: string[]) => terms.every(term => values.some(value => value.toLowerCase().includes(term))),
  }
}

function pageOf<T>(items: T[], requested: number) {
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const page = Math.min(requested, pages - 1)
  return { page, pages, rows: items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) }
}

function Pager({ page, pages, change }: { page: number; pages: number; change: (page: number) => void }) {
  if (pages === 1) return null
  return <nav className={styles.pager} aria-label="映射分页">
    <button type="button" disabled={page === 0} onClick={() => change(page - 1)}>上一页</button>
    <span aria-live="polite">第 {page + 1} / {pages} 页</span>
    <button type="button" disabled={page === pages - 1} onClick={() => change(page + 1)}>下一页</button>
  </nav>
}

function SharedCount({ slots }: { slots: Slot[] }) {
  const { command, feedback } = counts(slots)
  return <p className={styles.count} role="status" aria-label="共享点数">已共享 <b>{slots.length}</b> 项 · 命令 {command} · 反馈 {feedback}</p>
}

function SceneMapping({ setup, variables, disabled, onChange, config, sequence }: Editor & { config: StoredVSim; sequence: StoredSequence | null }) {
  const paging = usePage()
  const model = useMemo(() => {
    if (!sequence) return null
    try { return { ports: plantPorts(config, sequence), error: '' } }
    catch (error) { return { ports: [], error: error instanceof Error ? error.message : String(error) } }
  }, [config, sequence])
  if (!model) return <p className={styles.note}>正在读取关联步序。</p>
  if (model.error) return <p role="alert" className={styles.note}>{model.error}</p>

  const slots = setup.signals
  const byPort = groupSlots(slots, slot => slot.port.toLowerCase())
  const uses = groupSlots(slots, slot => slot.id)
  const ports = new Set(model.ports.map(port => port.port.toLowerCase()))
  const unmapped = [...byPort].flatMap(([key, group]) => !ports.has(key) && group[0] ? [group[0]] : [])
  const hasMissing = model.ports.some(port => !(byPort.get(port.port.toLowerCase())?.length))
  const items = [
    ...model.ports.map(port => ({ type: 'port' as const, port })),
    ...unmapped.map(slot => ({ type: 'orphan' as const, slot })),
  ].filter(item => item.type === 'port'
    ? paging.matches(item.port.port, sceneDirection[item.port.direction], ...(byPort.get(item.port.port.toLowerCase()) ?? []).map(slot => slot.name))
    : paging.matches(item.slot.port, item.slot.name, '端口失效'))
  const { rows, page, pages } = pageOf(items, paging.page)

  function choose(port: PlantPort, id: string) {
    const key = port.port.toLowerCase()
    const index = slots.findIndex(slot => slot.port.toLowerCase() === key)
    const next = slots.filter(slot => slot.port.toLowerCase() !== key)
    if (id) {
      const variable = variables.find(item => item.id === id && item.type === port.type && item.unit === port.unit)
      if (!variable || next.some(slot => slot.id === id) || !free(next, port.direction)) return
      next.splice(index < 0 ? next.length : index, 0, slotFor(variable, port.port, port.direction))
    }
    onChange(next)
  }

  return <section className={styles.editor} aria-label="场景端口映射">
    <div className={styles.toolbar}>
      <input type="search" aria-label="搜索场景端口" placeholder="搜索端口或已绑定变量" value={paging.query}
        onChange={event => paging.search(event.currentTarget.value)} />
      <SharedCount slots={slots} />
    </div>
    {hasMissing && <p className={styles.note}>场景端口需绑定同类型、同单位的项目变量。缺少变量时，可点「补齐场景变量」。</p>}
    <table className={styles.table} aria-label="场景端口列表">
      <thead><tr><th scope="col">场景端口</th><th scope="col">交换方向</th><th scope="col">项目变量</th></tr></thead>
      <tbody>{rows.map(item => {
        if (item.type === 'orphan') {
          const { slot } = item
          return <tr key={JSON.stringify(['orphan', slot.port, slot.id])}>
            <th scope="row"><code>{slot.port}</code><small>{slot.name}</small></th>
            <td>{sceneDirection[slot.direction]}</td>
            <td><small className={styles.warning}>端口已失效</small>
              <button type="button" disabled={disabled} aria-label={'移除失效端口 ' + slot.port}
                onClick={() => onChange(slots.filter(entry => entry.port.toLowerCase() !== slot.port.toLowerCase()))}>移除</button></td>
          </tr>
        }
        const { port } = item
        const key = port.port.toLowerCase(), bindings = byPort.get(key) ?? [], bound = bindings[0]
        const candidates = variables.filter(variable => variable.type === port.type && variable.unit === port.unit &&
          !uses.get(variable.id)?.some(slot => slot.port.toLowerCase() !== key))
        const valid = bindings.length === 1 && bound?.direction === port.direction && bound.port === port.port &&
          sameVariable(bound, candidates.find(variable => variable.id === bound.id))
        const remaining = slots.filter(slot => slot.port.toLowerCase() !== key)
        const canAdd = free(remaining, port.direction) > 0
        return <tr key={key}>
          <th scope="row"><code>{port.port}</code><small>{kindLabel(port.type, port.unit)}</small></th>
          <td>{sceneDirection[port.direction]}</td>
          <td><NativeSelect aria-label={port.port + ' 项目变量'} value={valid ? bound!.id : bound ? 'stale' : ''}
            aria-invalid={!!bound && !valid} disabled={disabled || !bound && (!candidates.length || !canAdd)}
            onChange={event => choose(port, event.currentTarget.value)}>
            <option value="">未绑定</option>
            {bound && !valid && <option value="stale" disabled>{bound.name}（需核对）</option>}
            {candidates.map(variable => <option key={variable.id} value={variable.id} disabled={!canAdd}>{variable.name}</option>)}
          </NativeSelect>
          {!candidates.length && <small className={styles.note}>缺少匹配变量，可点「补齐场景变量」。</small>}
          {!canAdd && <small className={styles.note}>已达到共享点数上限</small>}</td>
        </tr>
      })}</tbody>
    </table>
    {!rows.length && <p className={styles.note}>没有匹配的场景端口。</p>}
    <Pager page={page} pages={pages} change={paging.setPage} />
  </section>
}

function suggestedPort(variable: Variable, used: Set<string>) {
  let base = variable.name.trim().replace(/[^A-Za-z0-9_]+/g, '_')
  if (!/[A-Za-z0-9]/.test(base)) base = 'V_' + variable.id
  if (/^[0-9]/.test(base)) base = 'V_' + base
  let port = base.slice(0, 96)
  for (let suffix = 2; used.has(port.toLowerCase()); suffix++) {
    const ending = '_' + suffix
    port = base.slice(0, 96 - ending.length) + ending
  }
  used.add(port.toLowerCase())
  return port
}

function PortInput({ slot, slots, disabled, change }: { slot: Slot; slots: Slot[]; disabled: boolean; change: (port: string) => void }) {
  const errorId = useId()
  const [edit, setEdit] = useState<{ before: string; value: string; error: string } | null>(null)
  const current = edit?.before === slot.port ? edit : null
  const value = current?.value ?? slot.port
  const validate = (name: string) => !PORT_NAME.test(name)
    ? '请输入 1–96 个字符，以英文字母或下划线开头，只含英文字母、数字和下划线。'
    : slots.some(other => other.id !== slot.id && other.port.toLowerCase() === name.toLowerCase()) ? '端口名已被占用。' : ''
  const error = current ? current.error : validate(slot.port)
  function commit() {
    if (disabled || !current) return
    const problem = validate(value)
    if (problem) { setEdit({ before: slot.port, value, error: problem }); return }
    setEdit(null)
    if (value !== slot.port) change(value)
  }
  return <>
    <input aria-label={slot.name + ' 端口名'} aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
      spellCheck={false} maxLength={96} value={value} disabled={disabled} onBlur={commit}
      onChange={event => setEdit({ before: slot.port, value: event.currentTarget.value, error: '' })}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); commit() }
        if (event.key === 'Escape') { event.preventDefault(); setEdit(null) }
      }} />
    {error && <small id={errorId} role="status" className={styles.warning}>
      {error}{current && ` 已保留端口 ${slot.port}。`}
    </small>}
  </>
}

function GenericMapping({ setup, variables, disabled, onChange }: Editor) {
  const paging = usePage()
  const [scope, setScope] = useState('all')
  const [direction, setDirection] = useState<Direction>('command')
  const [notice, setNotice] = useState('')
  const slots = setup.signals, occupied = counts(slots)
  const byId = groupSlots(slots, slot => slot.id)
  const ids = new Set(variables.map(variable => variable.id))
  const items = [
    ...variables.map(variable => ({ id: variable.id, name: variable.name, variable })),
    ...Array.from(byId.values()).flatMap(group => group[0] && !ids.has(group[0].id)
      ? [{ id: group[0].id, name: group[0].name, variable: undefined }] : []),
  ].filter(item => {
    const slot = byId.get(item.id)?.[0]
    if (scope === 'shared' && !slot || scope === 'unshared' && slot) return false
    return paging.matches(item.name, slot?.port ?? '', item.id, slot?.unit ?? item.variable?.unit ?? '',
      item.variable ? sourceNames[item.variable.source] : '变量已删除')
  })
  const { rows, page, pages } = pageOf(items, paging.page)
  const pending = items.flatMap(({ variable }) => variable && !byId.has(variable.id) ? [variable] : [])
  const eligible = pending.filter(variable => direction === 'command' || allowsFeedback(variable))
  const removeIds = new Set(items.filter(item => byId.has(item.id)).map(item => item.id))

  function add(selected: Variable[], nextDirection: Direction) {
    const available = free(slots, nextDirection)
    const names = new Set(slots.map(slot => slot.port.toLowerCase()))
    const next = selected.slice(0, available).map(variable => slotFor(variable, suggestedPort(variable, names), nextDirection))
    if (next.length) onChange([...slots, ...next])
    setNotice(`已添加 ${next.length} 项` + (next.length < selected.length ? `，${selected.length - next.length} 项达到共享上限` : ''))
  }
  function replace(old: Slot, next: Slot) {
    onChange(slots.flatMap(slot => slot === old ? [next] : slot.id === old.id ? [] : [slot]))
    setNotice('')
  }
  function remove(selected: Set<string>) {
    onChange(slots.filter(slot => !selected.has(slot.id)))
    setNotice(`已移除 ${selected.size} 项`)
  }

  return <section className={styles.editor} aria-label="通用变量共享">
    <div className={styles.toolbar}>
      <input type="search" aria-label="搜索共享变量" placeholder="搜索变量或端口" value={paging.query}
        onChange={event => { paging.search(event.currentTarget.value); setNotice('') }} />
      <NativeSelect aria-label="共享状态" value={scope} onChange={event => {
        setScope(event.currentTarget.value); paging.setPage(0); setNotice('')
      }}>
        <option value="all">全部变量</option><option value="shared">已共享</option><option value="unshared">未共享</option>
      </NativeSelect>
      <SharedCount slots={slots} />
    </div>
    <div className={styles.toolbar}>
      <NativeSelect aria-label="添加方向" value={direction} disabled={disabled}
        onChange={event => { setDirection(event.currentTarget.value === 'feedback' ? 'feedback' : 'command'); setNotice('') }}>
        <option value="command">添加为命令</option><option value="feedback">添加为反馈</option>
      </NativeSelect>
      <button type="button" disabled={disabled || !eligible.length || !free(slots, direction)}
        onClick={() => add(eligible, direction)}>添加筛选结果（{eligible.length}）</button>
      <button type="button" disabled={disabled || !removeIds.size} onClick={() => remove(removeIds)}>移除筛选结果（{removeIds.size}）</button>
      <span className={styles.note} role="status">{notice}</span>
    </div>
    <p className={styles.note}>反馈可使用手动赋值或内部仿真。每个方向最多 {DIRECTION_LIMIT} 项。</p>
    <table className={styles.table} aria-label="项目变量共享列表">
      <thead><tr><th scope="col">共享变量</th><th scope="col">端口名</th><th scope="col">交换方向</th></tr></thead>
      <tbody>{rows.map(item => {
        const { variable } = item, existing = byId.get(item.id) ?? [], slot = existing[0]
        const canSend = !!variable && allowsFeedback(variable)
        const eligible = direction === 'command' || canSend
        const stale = !!slot && !sameVariable(slot, variable)
        return <tr key={item.id}>
          <th scope="row">
            <label className={styles.variable}><input type="checkbox" aria-label={'共享 ' + item.name} checked={!!slot}
              disabled={disabled || !slot && (!eligible || !free(slots, direction))}
              title={!slot && !eligible ? '此变量只能添加为命令' : undefined}
              onChange={() => slot ? remove(new Set([item.id])) : variable && add([variable], direction)} />
              <span>{item.name}
                {variable && <small>{kindLabel(variable.type, variable.unit)} · {sourceNames[variable.source]}</small>}</span>
            </label>
            {stale && <small className={styles.warning}>{variable ? '变量信息已变化' : '变量已删除，可取消共享'}</small>}
            {stale && variable && slot && <button type="button" disabled={disabled} onClick={() => replace(slot, slotFor(variable, slot.port, slot.direction))}>
              重新核对
            </button>}
            {existing.length > 1 && <small className={styles.warning}>变量重复共享，可取消后重新勾选</small>}
          </th>
          <td>{slot && (variable ? <PortInput slot={slot} slots={slots} disabled={disabled} change={port => replace(slot, { ...slot, port })} />
            : <code>{slot.port}</code>)}</td>
          <td>{slot && (variable ? <>
            <NativeSelect aria-label={item.name + ' 交换方向'} value={slot.direction} disabled={disabled}
              onChange={event => {
                const next: Direction = event.currentTarget.value === 'feedback' ? 'feedback' : 'command'
                if (next !== slot.direction && occupied[next] < DIRECTION_LIMIT && (next === 'command' || canSend))
                  replace(slot, { ...slot, direction: next })
              }}>
              <option value="command" disabled={slot.direction !== 'command' && occupied.command >= DIRECTION_LIMIT}>{genericDirection.command}</option>
              <option value="feedback" disabled={!canSend || slot.direction !== 'feedback' && occupied.feedback >= DIRECTION_LIMIT}>{genericDirection.feedback}</option>
            </NativeSelect>
            {slot.direction === 'feedback' && !canSend && <small className={styles.warning}>来源不能用作反馈</small>}
          </> : <span>{directionLabel[slot.direction]}</span>)}</td>
        </tr>
      })}</tbody>
    </table>
    {!rows.length && <p className={styles.note}>没有符合筛选条件的项目变量。</p>}
    <Pager page={page} pages={pages} change={paging.setPage} />
  </section>
}

export default function Mapping(props: Props) {
  const { config, sequence, ...editor } = props
  return config ? <SceneMapping {...editor} config={config} sequence={sequence} /> : <GenericMapping {...editor} />
}
