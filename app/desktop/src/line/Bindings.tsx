import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { slotFor } from '../closedLoop/types.ts'
import { createSequenceApi } from '../plc/sequence/sequenceApi.ts'
import { createVSimApi, type VSimSummary } from '../plc/vsim/vsimApi.ts'
import { typeNames, type Variable } from '../projectVariables/model.ts'
import { useVariables, VariableContext } from '../projectVariables/useVariables.ts'
import { Dialog } from '../ui-kit/index.tsx'
import { ApiError, hmiFetch } from '../workbench/api/hmiApi.ts'
import { defaultLinePeriod, findLineBindings, linePeriods, maxStations, plannedStation, portKey, sameKind, sameScene, sameSignals, sameStamp,
  savedChoices, scenePorts, sceneStamp, stationChoices, unboundCommands, type Choices } from './binding.ts'
import { pathFor, warningsFor, type LineDoc, type Model, type Plan, type Station } from './types.ts'
import { validateLine } from './validate.ts'
import type { PlantPort } from '../closedLoop/plant.ts'
import styles from './Bindings.module.css'

type Props = {
  workspaceId: string
  /** On a station page only that station, `preferredId`, is shown. Bindings of other stations are kept. */
  single?: boolean
  doc: LineDoc
  preferredId: string
  locked: boolean
  onSaved: (doc: LineDoc) => void
  onDirty: (dirty: boolean) => void
  openVariables: () => void
}

type Preview = ReturnType<typeof findLineBindings> & { revision: string; plan: Plan }
type Confirmation = { kind: 'fill'; preview: Preview } | { kind: 'clear' } | { kind: 'add' } | { kind: 'remove'; id: string }
type LoadedModel = { model: Model | null; error: string }
type Draft = { id: string; choices: Choices; stamp: ReturnType<typeof sceneStamp> | null }
const noVariables: Variable[] = []
const noChoices: Choices = new Map()
const maxVariables = 2000
const pageSize = 16
const roleText = { command: '机构命令', feedback: '机构反馈' }
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

const savedDraft = (station: Station): Draft => ({ id: station.vsimId, choices: stationChoices(station), stamp: station })
const shownStations = (doc: LineDoc, single: boolean, id: string) =>
  doc.plan?.stations.filter(station => single ? station.vsimId === id : station.inLine !== false) ?? []

function initialDrafts(doc: LineDoc, preferredId: string, locked: boolean, single: boolean): Draft[] {
  const drafts = shownStations(doc, single, preferredId).map(savedDraft)
  if (!preferredId || locked || drafts.length >= maxStations || drafts.some(item => item.id === preferredId)) return drafts
  const apart = doc.plan?.stations.find(station => station.vsimId === preferredId)
  return [...drafts, apart ? savedDraft(apart) : { id: preferredId, choices: noChoices, stamp: null }]
}

export default function Bindings(props: Props) {
  return <BindingEditor key={JSON.stringify([props.workspaceId, props.doc.revision, props.preferredId])} {...props} />
}

function BindingEditor({ workspaceId, single = false, doc, preferredId, locked, onSaved, onDirty, openVariables }: Props) {
  const { state: vars, actions } = useVariables(workspaceId)
  const store = useContext(VariableContext)
  const [drafts, setDrafts] = useState(() => initialDrafts(doc, preferredId, locked, single))
  const [selectedId, select] = useState(() => drafts.find(draft => draft.id === preferredId)?.id ?? drafts[0]?.id ?? '')
  const [period, setPeriod] = useState(doc.plan?.periodMs ?? defaultLinePeriod)
  const [list, setList] = useState<VSimSummary[] | null>(null)
  const [listError, setListError] = useState('')
  const [loaded, setLoaded] = useState<ReadonlyMap<string, LoadedModel>>(() => new Map())
  const [busy, setBusy] = useState(false)
  const [operation, setOperation] = useState<{ error?: string; message?: string }>({})
  const [confirmation, confirm] = useState<Confirmation | null>(null)
  const [addition, setAddition] = useState('')
  const [query, setQuery] = useState('')
  const [requestedPage, setPage] = useState(0)
  const currentAction = useRef<AbortController | null>(null)
  const vsims = useMemo(() => createVSimApi(workspaceId), [workspaceId])
  const sequences = useMemo(() => createSequenceApi(workspaceId), [workspaceId])

  const getModel = useMemo(() => async (id: string, signal: AbortSignal): Promise<Model> => {
    const config = await vsims.get(id, signal)
    const sequence = await sequences.get(config.sequenceId, signal)
    if (config.id !== id || sequence.id !== config.sequenceId) throw Error('仿真与步序来源不一致，请重新核对。')
    return { config, sequence }
  }, [vsims, sequences])

  const readModels = useMemo(() => async (ids: string[], signal: AbortSignal) => {
    const results = await Promise.all(ids.map(async (id): Promise<[string, LoadedModel]> => {
      try { return [id, { model: await getModel(id, signal), error: '' }] }
      catch (error) { return [id, { model: null, error: errorText(error) }] }
    }))
    return new Map(results)
  }, [getModel])

  useEffect(() => {
    let active = true
    void vsims.list().then(data => {
      if (!active) return
      setList(data.vsims)
    }).catch(error => { if (active) setListError(errorText(error)) })
    return () => { active = false }
  }, [vsims])

  const idKey = drafts.map(draft => draft.id).join(',')
  useEffect(() => {
    if (!idKey) return
    const controller = new AbortController()
    void readModels(idKey.split(','), controller.signal).then(result => {
      if (!controller.signal.aborted) setLoaded(result)
    })
    return () => controller.abort()
  }, [idKey, readModels])

  useEffect(() => () => currentAction.current?.abort(), [])

  const catalogs = useMemo(() => new Map([...loaded].map(([id, data]) => [id, scenePorts(data.model)])), [loaded])
  const stations = useMemo(() => drafts.map(draft => {
    const current = loaded.get(draft.id), model = current?.model ?? null
    const catalog = catalogs.get(draft.id)
    const name = model?.config.name ?? list?.find(sim => sim.id === draft.id)?.name ?? '工站 ' + draft.id
    const ports = catalog?.ports ?? []
    return { ...draft, choices: draft.stamp ? savedChoices(draft.choices, ports) : draft.choices, model, name, ports, loading: !current, error: current?.error || catalog?.error || '',
      changed: !!(model && draft.stamp && !sameScene(draft.stamp, model)) }
  }), [drafts, loaded, catalogs, list])
  const active = stations.find(station => station.id === selectedId)
  const choices = active?.choices ?? noChoices
  // Commands need a variable, so they come first. Buttons of the model rarely do.
  const rank = (port: PlantPort) => port.direction === 'command' ? 0 : port.manual ? 2 : 1
  const ports = [...active?.ports ?? []].sort((a, b) => rank(a) - rank(b))
  const variables = vars?.variables ?? noVariables
  const proposed = useMemo(() => findLineBindings(stations, variables), [stations, variables])
  const activeBindings = proposed.bindings.get(selectedId)
  const removedPorts = active?.model && !active.error ? [...choices.values()].flatMap(slot =>
    slot && !ports.some(port => portKey(port.port) === portKey(slot.port)) ? [slot.port] : []) : []
  const missing = stations.flatMap(station => unboundCommands(station.ports, proposed.bindings.get(station.id)?.signals)
    .map(port => (stations.length > 1 ? station.name + ' / ' : '') + port.port))
  const incomplete = !!missing.length || stations.some(station => !proposed.bindings.get(station.id)?.signals.length)
  const loading = stations.some(station => station.loading)
  const editable = !locked && !busy && !vars?.busy && !!vars?.ready && !vars.history
  const canChangeCatalog = editable && !vars?.share && !vars?.sharing && !vars?.loop
  const canSave = editable && !loading && !stations.some(station => station.changed || !!station.error)
  const savedStations = shownStations(doc, single, preferredId)
  const shared = single && (doc.plan?.stations.length ?? 0) > savedStations.length
  const dirty = drafts.length !== savedStations.length || !!drafts.length && period !== (doc.plan?.periodMs ?? defaultLinePeriod) ||
    stations.some((station, index) => {
      const saved = savedStations[index], binding = proposed.bindings.get(station.id)
      return saved?.vsimId !== station.id || !!(station.model && binding &&
        (!sameScene(saved, station.model) || !sameSignals(saved.signals, binding.signals)))
    })
  // An edit elsewhere makes the bindings outdated. That is not an unsaved change on this page.
  const pristine = drafts.length === savedStations.length && period === (doc.plan?.periodMs ?? defaultLinePeriod) && drafts.every((draft, index) => {
    const saved = savedStations[index]!, choices = stationChoices(saved)
    return saved.vsimId === draft.id && !!draft.stamp && sameStamp(saved, draft.stamp) && draft.choices.size === choices.size &&
      [...draft.choices].every(([port, slot]) => choices.get(port)?.id === slot?.id)
  })
  const outdated = pristine && stations.some(station => station.changed)
  // Looking at a station that has no plan yet changes nothing.
  const untouched = single && !savedStations.length && period === (doc.plan?.periodMs ?? defaultLinePeriod) && drafts.every(draft => !draft.choices.size)
  useEffect(() => onDirty(dirty && !untouched && !outdated || busy), [dirty, untouched, outdated, busy, onDirty])

  const availableStations = list?.filter(sim => !drafts.some(draft => draft.id === sim.id)) ?? []

  function choose(id: string) {
    select(id)
    setQuery('')
    setPage(0)
  }

  function addStation(id: string) {
    if (!editable || drafts.length >= maxStations || !availableStations.some(sim => sim.id === id)) return
    const apart = doc.plan?.stations.find(station => station.vsimId === id)
    setDrafts(previous => [...previous, apart ? savedDraft(apart) : { id, choices: noChoices, stamp: null }])
    choose(id)
    confirm(null)
  }

  function removeStation(id: string) {
    if (!editable) return
    const index = drafts.findIndex(draft => draft.id === id)
    const remaining = drafts.filter(draft => draft.id !== id)
    setDrafts(remaining)
    setLoaded(previous => {
      const next = new Map(previous)
      next.delete(id)
      return next
    })
    choose(remaining[index]?.id ?? remaining[index - 1]?.id ?? '')
    confirm(null)
  }

  function planFor(bindings: ReturnType<typeof findLineBindings>): Plan {
    return { periodMs: period, stations: stations.flatMap(station => station.model
      ? [plannedStation(station.model, bindings.bindings.get(station.id)?.signals ?? [])] : []) }
  }

  /** The whole plan to store: the stations edited here plus the saved ones this page does not show. */
  function wholePlan(plan: Plan | null): Plan | null {
    const edited = new Map(plan?.stations.map(station => [station.vsimId, station]))
    const saved = doc.plan?.stations ?? []
    const joined = saved.some(station => station.inLine !== false && !edited.has(station.vsimId))
    const rows: Station[] = saved.flatMap((station): Station[] => {
      const next = edited.get(station.vsimId)
      edited.delete(station.vsimId)
      if (single) return next ? [{ ...next, ...(station.inLine === false ? { inLine: false } : {}) }] : station.vsimId === preferredId ? [] : [station]
      // A station removed from the line keeps its bindings and still runs on its own page.
      return [next ?? { ...station, inLine: false }]
    })
    // A station joins an existing line only from the line page.
    rows.push(...[...edited.values()].map(station => single && joined ? { ...station, inLine: false as const } : station))
    return rows.length ? { periodMs: period, stations: rows } : null
  }

  function chooseVariable(key: string, variable: Variable | undefined, port: typeof ports[number]) {
    const selected = variable ? slotFor(variable, port.port, port.direction) : null
    setDrafts(previous => previous.map(draft => {
      if (draft.id === selectedId) return { ...draft, choices: new Map(draft.choices).set(key, selected) }
      // Choosing a point already shown at another station confirms that connection, including any suggested peer.
      const peer = selected && proposed.bindings.get(draft.id)?.signals.find(signal => signal.id === selected.id)
      return peer ? { ...draft, choices: new Map(draft.choices).set(portKey(peer.port), peer) } : draft
    }))
  }

  function run(task: (signal: AbortSignal) => Promise<void>) {
    if (currentAction.current) return
    const controller = new AbortController()
    currentAction.current = controller
    setBusy(true)
    setOperation({})
    void task(controller.signal).catch(error => {
      if (!controller.signal.aborted) setOperation({ error: errorText(error) })
    }).finally(() => {
      if (currentAction.current === controller) currentAction.current = null
      if (!controller.signal.aborted) setBusy(false)
    })
  }

  function recheck() {
    run(async signal => {
      const [data, fresh] = await Promise.all([vsims.list(), readModels(drafts.map(draft => draft.id), signal)])
      if (signal.aborted) return
      setList(data.vsims)
      setListError('')
      if (!vars?.busy) await actions?.refresh()
      if (signal.aborted) return
      setLoaded(fresh)
      setDrafts(previous => previous.map(draft => {
        const model = fresh.get(draft.id)?.model
        if (!model) return draft
        const latest = scenePorts(model)
        const keys = new Set(latest.ports.map(port => portKey(port.port)))
        const choices = latest.error ? draft.choices : new Map([...draft.choices].filter(([key]) => keys.has(key)))
        return { ...draft, stamp: sceneStamp(model), choices }
      }))
      if (fresh.size && [...fresh.values()].every(result => result.model && !scenePorts(result.model).error)) {
        setOperation({ message: '已读取当前仿真和步序，请核对端口后保存。' })
      }
    })
  }

  async function verifyScenes(plan: Plan, signal: AbortSignal) {
    const fresh = await readModels(plan.stations.map(station => station.vsimId), signal)
    if (signal.aborted) return []
    const models: Model[] = []
    const changed = new Set<string>()
    for (const station of plan.stations) {
      const model = fresh.get(station.vsimId)?.model
      if (model) models.push(model)
      if (!model || !sameScene(station, model)) changed.add(station.vsimId)
    }
    if (!changed.size) return models
    setLoaded(fresh)
    setDrafts(previous => previous.map(draft => {
      const old = plan.stations.find(station => station.vsimId === draft.id)
      return old && changed.has(draft.id) ? { ...draft, stamp: old } : draft
    }))
    const names = stations.filter(station => changed.has(station.id)).map(station => station.name)
    throw Error(`${names.join('、')} · 设备、3D 场景或关联步序已更新或无法读取，请重新核对设备绑定。`)
  }

  function currentVariables() {
    const latest = store?.workspaceId === workspaceId ? store.snapshot() : null
    if (!latest?.ready || latest.history) throw Error('项目变量尚未就绪，请刷新后重试。')
    return latest
  }

  const post = (plan: Plan | null, revision: string, signal: AbortSignal) => send(wholePlan(plan), revision, signal)
  async function send(plan: Plan | null, revision: string, signal: AbortSignal) {
    const saved = await hmiFetch<LineDoc>(pathFor(workspaceId), 'POST', { revision: doc.revision, variablesRevision: revision, plan }, signal)
    if (signal.aborted) return
    if (saved.workspaceId !== workspaceId) throw Error('绑定与当前项目不一致，请重新打开。')
    onDirty(false)
    onSaved(saved)
  }

  function openPreview() {
    if (!vars || !stations.length || !canSave) return
    const proposal = findLineBindings(stations, variables, true)
    confirm({ kind: 'fill', preview: { ...proposal, revision: vars.revision, plan: planFor(proposal) } })
  }

  function save(plan: Plan | null, preview?: Preview) {
    if ((!canSave && plan) || !editable) return
    if (preview?.add.length && !canChangeCatalog) return
    confirm(null)
    run(async signal => {
      let addedCount = 0
      try {
        const models = plan ? await verifyScenes(plan, signal) : []
        if (signal.aborted) return
        let latest = currentVariables()
        if (latest.revision !== (preview?.revision ?? vars?.revision)) throw Error('项目变量表已更新，请重新核对后保存。')
        if (plan) validateLine(plan, models, [...latest.variables, ...(preview?.add ?? [])])
        if (preview?.add.length) {
          // Check the binding revision before making the first of the two saves.
          const savedLine = await hmiFetch<LineDoc>(pathFor(workspaceId), 'GET', undefined, signal)
          if (signal.aborted) return
          if (savedLine.workspaceId !== workspaceId || savedLine.revision !== doc.revision) throw Error('设备绑定已在其他窗口修改，请重新打开页面。')
          if (latest.variables.length + preview.add.length > maxVariables) throw Error('项目变量将超过 2,000 个，请复用已有变量。')
          if (!actions || !(await actions.save([...latest.variables, ...preview.add], latest.routes, latest.revision))) {
            throw Error(currentVariables().error || '项目变量暂时无法保存，请重试。')
          }
          if (signal.aborted) return
          addedCount = preview.add.length
          latest = currentVariables()
          const byId = new Map(latest.variables.map(variable => [variable.id, variable]))
          if (preview.add.some(variable => byId.get(variable.id)?.name !== variable.name)) throw Error('新增变量与预览不一致，请在变量中心核对。')
          const added = new Map(preview.plan.stations.map(station => [station.vsimId, stationChoices(station)]))
          setDrafts(previous => previous.map(draft => ({ ...draft, choices: added.get(draft.id) ?? draft.choices })))
        }
        await post(plan, latest.revision, signal)
      } catch (error) {
        const message = error instanceof ApiError && error.status === 409
          ? `配置已更新。${error.message} 请重新打开页面核对。` : errorText(error)
        throw Error(addedCount ? `已新建 ${addedCount} 个项目变量。设备绑定保存失败，${message}` : message)
      }
    })
  }

  function clear() {
    if (!editable) return
    confirm(null)
    run(async signal => {
      const shownIds = new Set(savedStations.map(station => station.vsimId))
      const rest = doc.plan?.stations.filter(station => !shownIds.has(station.vsimId)) ?? []
      await send(rest.length ? { periodMs: doc.plan!.periodMs, stations: rest } : null, currentVariables().revision, signal)
    })
  }

  const terms = query.trim().toLowerCase().split(/\s+/)
  const filtered = ports.filter(port => {
    const key = portKey(port.port)
    const binding = activeBindings?.bound.get(key) ?? choices.get(key)
    return terms.every(term => [key, roleText[port.direction], binding?.name.toLowerCase() ?? ''].some(value => value.includes(term)))
  })
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const page = Math.min(requestedPage, pages - 1)
  const preview = confirmation?.kind === 'fill' ? confirmation.preview : null
  const previewFull = !!(preview && variables.length + preview.add.length > maxVariables)
  const allowFill = canSave && (!preview?.add.length || canChangeCatalog && !previewFull)
  const previewNew = new Set(preview?.add.map(item => item.id))
  const previewCount = new Set(preview?.plan.stations.flatMap(station => station.signals.map(slot => slot.id))).size
  const sceneChoices = stations.length ? stations : availableStations
  const removalName = confirmation?.kind === 'remove' ? stations.find(station => station.id === confirmation.id)?.name : ''

  return <section className={styles.root} aria-label="设备绑定配置">
    <div className={styles.settings}>
      {!single && <label className={styles.scene}>工站
        <NativeSelect value={selectedId} disabled={busy || !sceneChoices.length || !stations.length && !editable}
          onChange={event => stations.length ? choose(event.currentTarget.value) : addStation(event.currentTarget.value)}>
          {!stations.length && <option value="">请选择工站</option>}
          {sceneChoices.map((item, index) => <option value={item.id} key={item.id + item.name}>
            {stations.length > 1 ? `${index + 1}. ${item.name}` : item.name}
          </option>)}
        </NativeSelect>
      </label>}
      <label title={shared ? '项目内所有工站共用' : undefined}>模型周期
        <NativeSelect value={period} disabled={!editable || !stations.length} onChange={event => setPeriod(Number(event.currentTarget.value))}>
          {linePeriods.map(ms => <option key={ms} value={ms}>{ms} ms</option>)}
        </NativeSelect>
      </label>
      {!single && <button type="button" disabled={!editable || !availableStations.length || drafts.length >= maxStations} onClick={() => {
        setAddition(availableStations.length === 1 ? availableStations[0]!.id : '')
        confirm({ kind: 'add' })
      }}>添加工站</button>}
      {!single && active && <button type="button" disabled={!editable} onClick={() => confirm({ kind: 'remove', id: active.id })}>移除当前工站</button>}
      <button type="button" disabled={busy || loading} onClick={recheck}>重新核对</button>
      {!single && <button type="button" disabled={busy} onClick={openVariables}>打开变量中心</button>}
    </div>

    {list && !list.length && <p className={styles.note}>还没有工站。请先新建工站，再重新核对。</p>}
    {drafts.length >= maxStations && <p className={styles.note}>已加入 8 个工站。</p>}
    {loading && <p role="status" className={styles.note}>正在读取仿真与关联步序…</p>}
    {(!vars?.ready || vars.history) && <p className={styles.note}>{vars?.error || (vars?.history ? '请先退出回放再编辑绑定。' : '正在读取项目变量。')}</p>}
    {listError && <p role="alert" className={styles.warning}>{listError}</p>}
    {stations.map(station => {
      const problem = station.error || (station.changed ? '设备、3D 场景或关联步序已更新，请点击「重新核对」。' : '')
      return problem && <p role="alert" key={station.id} className={styles.warning}>
        {stations.length > 1 && `${station.name} · `}{problem}
      </p>
    })}
    {!!removedPorts.length && <p className={styles.warning}>原绑定端口已移除：{removedPorts.join('、')}。保存后将更新端口列表。</p>}
    {!(single && active?.changed) && warningsFor(doc, drafts.map(draft => draft.id)).map((message, index) => <p role="alert" key={index} className={styles.warning}>{message}</p>)}
    {operation.error && <p role="alert" className={styles.warning}>{operation.error}</p>}
    {operation.message && <p role="status" className={styles.note}>{operation.message}</p>}

    {!!proposed.connections.length && <ul className={styles.connections} aria-label="工站握手">
      {proposed.connections.map(({ from, to }) => <li key={`${to.stationId}:${to.slot.port}`}>
        {from.name} / <code>{from.slot.port}</code> → {to.name} / <code>{to.slot.port}</code>
        <small> · {to.slot.name}</small>
      </li>)}
    </ul>}
    {!!ports.length && <>
      <div className={styles.tableTools}>
        <input type="search" aria-label="搜索设备端口" placeholder="搜索端口或绑定变量" value={query}
          onChange={event => { setQuery(event.currentTarget.value); setPage(0) }} />
        <span className={styles.note} role="status">本工站已绑定 {activeBindings?.signals.length ?? 0} / {ports.length}{ports.some(port => port.direction === 'feedback') && '，反馈可以不绑定'}</span>
      </div>
      <table className={styles.table} aria-label="机构端口与项目变量">
        <thead><tr><th scope="col">机构端口</th><th scope="col">项目变量</th></tr></thead>
        <tbody>{filtered.slice(page * pageSize, (page + 1) * pageSize).map(port => {
          const key = portKey(port.port), saved = choices.get(key), binding = activeBindings?.bound.get(key)
          const otherSource = (id: string) => {
            const producer = proposed.feedback.get(id)
            return producer && producer.stationId !== selectedId ? producer : undefined
          }
          const available = variables.filter(variable => sameKind(port, variable) &&
            (!activeBindings?.used.has(variable.id) || binding?.id === variable.id) && (port.direction === 'command' || !otherSource(variable.id)))
          const cross = available.filter(item => otherSource(item.id))
          const local = available.filter(item => !otherSource(item.id))
          const stale = !!saved && !binding
          const value = binding?.id ?? (stale ? 'stale' : '')
          return <tr key={key}>
            <th scope="row"><code>{port.port}</code><small>{[port.manual ? '手动信号' : roleText[port.direction], typeNames[port.type], port.unit].filter(Boolean).join(' · ')}</small></th>
            <td><NativeSelect aria-label={port.port + ' 项目变量'} aria-invalid={stale} value={value} disabled={!editable}
              onChange={event => {
                const variable = available.find(item => item.id === event.currentTarget.value)
                chooseVariable(key, variable, port)
              }}>
              <option value="">{port.direction === 'feedback' ? '不绑定' : '请选择'}</option>
              {stale && <option value="stale" disabled>{saved.name}（需核对）</option>}
              {!!cross.length && <optgroup label="其他工站反馈">{cross.map(variable => {
                const source = otherSource(variable.id)!
                return <option value={variable.id} key={variable.id}>{variable.name} · {source.name} / {source.slot.port}</option>
              })}</optgroup>}
              {local.map(variable => <option value={variable.id} key={variable.id}>{variable.name}</option>)}
            </NativeSelect>{!available.length && <small>缺少同类型、同单位的变量</small>}</td>
          </tr>
        })}</tbody>
      </table>
      {!filtered.length && <p className={styles.note}>没有匹配的设备端口。</p>}
      {pages > 1 && <nav className={styles.pages} aria-label="设备端口分页">
        <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
        <span className={styles.note}>第 {page + 1} / {pages} 页</span>
        <button type="button" disabled={page === pages - 1} onClick={() => setPage(page + 1)}>下一页</button>
      </nav>}
    </>}
    {!loading && canSave && !!missing.length && <p className={styles.note}>还有命令端口没有绑定：{missing.slice(0, 6).join('、')}{missing.length > 6 && ' 等 ' + missing.length + ' 个'}。</p>}
    {(!!stations.length || !!savedStations.length) && <div className={styles.actions}>
      {!!stations.length && <button type="button" disabled={!canSave} onClick={openPreview}>补齐项目变量</button>}
      <button className={styles.primary} type="button" disabled={!canSave || incomplete || !dirty}
        onClick={() => save(stations.length ? planFor(proposed) : null)}>保存绑定</button>
      {!!savedStations.length && !(!single && !stations.length) && <button type="button" disabled={!editable} onClick={() => confirm({ kind: 'clear' })}>清除绑定</button>}
    </div>}

    {preview && <Dialog open title="补齐项目变量" onOpenChange={open => { if (!open) confirm(null) }} hideActions>
      <p>复用 {previewCount - preview.add.length} 个已有变量，新建 {preview.add.length} 个变量。确认后保存设备绑定。</p>
      {preview.add.length > 0 && <p>新增变量使用手动赋值，初始值为关或 0。</p>}
      {previewFull && <p role="alert">项目变量将超过 2,000 个，请复用已有变量。</p>}
      {preview.add.length > 0 && !canChangeCatalog && !busy && <p role="alert">请在变量中心结束共享或退出回放，再新增项目变量。</p>}
      <div className={styles.preview}>{preview.plan.stations.map(station => <section key={station.vsimId}>
        {stations.length > 1 && <strong>{preview.bindings.get(station.vsimId)?.name}</strong>}
        <ul>{station.signals.map(slot => <li key={slot.port}>
          <code>{slot.port}</code> → {slot.name} <small>（{previewNew.has(slot.id) ? '新建' : '复用'} · {typeNames[slot.type]}{slot.unit && ' · ' + slot.unit}）</small>
        </li>)}</ul>
      </section>)}</div>
      <footer className={styles.actions}>
        <button type="button" onClick={() => confirm(null)}>取消</button>
        <button className={styles.primary} type="button" disabled={!allowFill} onClick={() => save(preview.plan, preview)}>确认并保存绑定</button>
      </footer>
    </Dialog>}
    {confirmation?.kind === 'clear' && <Dialog open title="清除设备绑定" onOpenChange={open => { if (!open) confirm(null) }}
      confirmLabel="确认清除绑定" onConfirm={clear}><p>{single || stations.length === 1 ? '清除后可重新选择项目变量。' : '产线内全部工站的绑定都会清除。'}已创建的项目变量将保留。</p></Dialog>}
    {confirmation?.kind === 'add' && <Dialog open title="添加工站" onOpenChange={open => { if (!open) confirm(null) }} hideActions>
      <label className={styles.picker}>要添加的工站<NativeSelect value={addition} onChange={event => setAddition(event.currentTarget.value)}>
        <option value="">请选择工站</option>
        {availableStations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </NativeSelect></label>
      <footer className={styles.actions}>
        <button type="button" onClick={() => confirm(null)}>取消</button>
        <button className={styles.primary} type="button" disabled={!addition || !editable} onClick={() => addStation(addition)}>确认添加工站</button>
      </footer>
    </Dialog>}
    {confirmation?.kind === 'remove' && <Dialog open title="移除工站" onOpenChange={open => { if (!open) confirm(null) }}
      confirmLabel="确认移除工站" onConfirm={() => removeStation(confirmation.id)}>
      <p>保存绑定后，「{removalName}」退出产线。已保存的绑定会保留，仍可在工站页单独运行。</p>
      {proposed.connections.some(({ from }) => from.stationId === confirmation.id) && <p>其他工站将继续读取已选变量，该工站停止产生反馈后，请核对这些变量的来源。</p>}
    </Dialog>}
  </section>
}
