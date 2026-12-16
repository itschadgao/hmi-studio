import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Dialog, KitButton, Tabs } from './ui-kit/index.tsx'
import {
  IconChevronLeftOutlineRegular, IconCloseOutlineRegular, IconLinkOutlineRegular,
  IconListPenOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular,
  IconTrashOutlineRegular, IconWarningTriangleOutlineRegular,
} from './ui/icons/index.tsx'
import type { Data, Device, Draft, Source } from './deviceRegistry.ts'
import styles from './DeviceEditor.module.css'

type Binding = Draft['bindings'][number]
type Parameter = Draft['parameters'][number]
type ParameterRow = Parameter & { key: number }
type EditorDraft = Omit<Draft, 'parameters'> & { parameters: ParameterRow[] }
type Field = Exclude<keyof Draft, 'parameters' | 'bindings'>
type Section = 'general' | 'parameters' | 'bindings'
type Issue = { section: Section; field: string; text: string }
type View = { kind: 'pick' } | { kind: 'review'; id: string } | { kind: 'discard' }

const parametersMax = 32
const bindingsMax = 48
const pageSize = 60
const exclusiveKinds = new Set(['equipment', 'sim', 'part', 'probe', 'servo', 'axis'])
const categories = ['气缸', '伺服轴', '电机', '输送设备', '传感器', 'PLC', '触摸屏', '变频器', '仪表']
const protocols = ['Modbus TCP', 'Modbus RTU', 'PROFINET', 'EtherNet/IP', 'EtherCAT', 'OPC UA', 'CANopen']
const fields: { key: Field; label: string; placeholder?: string; required?: boolean }[] = [
  { key: 'code', label: '设备编号', placeholder: '如 CYL-01', required: true },
  { key: 'name', label: '设备名称', placeholder: '如 上料夹紧气缸', required: true },
  { key: 'category', label: '设备类型', placeholder: '选择或输入类型', required: true },
  { key: 'location', label: '安装位置', placeholder: '如 上料工位' },
  { key: 'brand', label: '品牌' },
  { key: 'model', label: '型号' },
  { key: 'protocol', label: '通讯协议', placeholder: '选择或输入协议' },
  { key: 'network', label: '网段/总线', placeholder: '如 产线控制网、RS-485' },
  { key: 'address', label: '通讯地址', placeholder: '如 192.168.1.20、站号 3' },
  { key: 'notes', label: '备注', placeholder: '记录安装、检修或现场调试信息' },
]
const sections: Section[] = ['general', 'parameters', 'bindings']
const folded = (value: string) => value.trim().toLowerCase()
const stateLabels = { ok: '已映射', changed: '来源有变更', missing: '来源不可用' }

function validate(draft: EditorDraft, data: Data, device?: Device): Issue | undefined {
  for (const field of fields) {
    if (field.required && !draft[field.key].trim()) {
      return { section: 'general', field: field.key, text: `请输入${field.label}。` }
    }
  }
  if (data.devices.some(other => other.id !== device?.id && folded(other.code) === folded(draft.code))) {
    return { section: 'general', field: 'code', text: '当前项目已使用此设备编号。' }
  }
  const names = new Set<string>()
  for (const parameter of draft.parameters) {
    const name = folded(parameter.name)
    if (!name || names.has(name)) {
      return {
        section: 'parameters', field: `parameter-${parameter.key}`,
        text: name ? `设备参数名称“${parameter.name.trim()}”重复。` : '请输入参数名称。',
      }
    }
    names.add(name)
  }
  return undefined
}

function hasChanges(draft: EditorDraft, initial: Draft) {
  return fields.some(({ key }) => draft[key] !== initial[key])
    || draft.parameters.length !== initial.parameters.length
    || draft.parameters.some(({ name, value, unit }, index) => {
      const original = initial.parameters[index]
      return !original || name !== original.name || value !== original.value || unit !== original.unit
    })
    || draft.bindings.length !== initial.bindings.length
    || draft.bindings.some(({ id, stamp, role }, index) => {
      const original = initial.bindings[index]
      return !original || id !== original.id || stamp !== original.stamp || role !== original.role
    })
}

function SourceInfo({ source, kinds }: { source: Source; kinds: Data['kinds'] }) {
  return <span className={styles.sourceInfo}>
    <strong>{source.name}</strong>
    <small><span className={styles.kind}>{kinds[source.kind] ?? source.kind}</span>{source.scope}</small>
    {source.detail && <small>{source.detail}</small>}
  </span>
}

function SourcePicker({ data, draft, owners, onAdd, onClose }: {
  data: Data; draft: EditorDraft; owners: Map<string, string>; onAdd(sources: Source[]): void; onClose(): void
}) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [showSelected, setShowSelected] = useState(false)
  const optionsId = useId()
  const remaining = bindingsMax - draft.bindings.length
  const { options, kinds, related } = useMemo(() => {
    const attached = new Set(draft.bindings.map(binding => binding.id))
    const related = new Set<string>()
    const options: Source[] = []
    for (const source of data.objects) {
      if (attached.has(source.id)) {
        for (const link of source.links) if (link.mode !== 'suggestion') related.add(link.id)
      } else {
        options.push(source)
        if (source.links.some(link => link.mode !== 'suggestion' && attached.has(link.id))) related.add(source.id)
      }
    }
    const kinds = new Set(options.map(source => source.kind))
    return { options, kinds, related }
  }, [data.objects, draft.bindings])
  const search = folded(query)
  const matches = options.filter(source => showSelected ? selected.has(source.id) : (!kind || kind === source.kind)
    && (!search || folded([source.name, source.scope, source.owner, source.detail, source.model, data.kinds[source.kind]].join(' ')).includes(search)))
  const direct = matches.filter(source => related.has(source.id))
  const other = matches.filter(source => !related.has(source.id))
  const selectedSources = options.filter(source => selected.has(source.id) && !source.disabled && !owners.has(source.id))

  function toggle(id: string) {
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else if (next.size < remaining) next.add(id)
      return next
    })
  }

  function renderOption(source: Source) {
    const owner = owners.get(source.id)
    const checked = selected.has(source.id)
    const description = `${optionsId}-${source.id}`
    return <label className={styles.option} data-selected={checked} key={source.id}>
      <input type="checkbox" aria-label={source.name} aria-describedby={description} checked={checked} onChange={() => toggle(source.id)}
        disabled={!!owner || !!source.disabled || (!checked && selected.size >= remaining)} />
      <span id={description} className={styles.optionInfo}>
        <SourceInfo source={source} kinds={data.kinds} />
      </span>
      {owner ? <span className={styles.state}>已登记到 {owner}</span>
        : source.disabled && <span className={styles.state}>来源不可用</span>}
    </label>
  }

  return <>
    <div className={styles.pickerBody}>
      <div className={styles.filters}>
        <div className={styles.search}>
          <IconSearchOutlineRegular size={17} aria-hidden="true" />
          <input type="search" aria-label="搜索可映射对象" placeholder="搜索名称、地址或所属工程" value={query}
            autoFocus disabled={showSelected} onChange={event => { setQuery(event.target.value); setLimit(pageSize) }} />
        </div>
        <NativeSelect aria-label="对象类型" value={kind} disabled={showSelected}
          onChange={event => { setKind(event.target.value); setLimit(pageSize) }}>
          <option value="">全部类型</option>
          {[...kinds].map(key => <option key={key} value={key}>{data.kinds[key] ?? key}</option>)}
        </NativeSelect>
      </div>
      <div className={styles.resultsBar}>
        <span>{matches.length} 个{showSelected ? '已选对象' : '对象'}</span>
        <label><input type="checkbox" aria-controls={optionsId} checked={showSelected}
          onChange={event => { setShowSelected(event.target.checked); setLimit(pageSize) }} />仅看已选</label>
      </div>
      <div key={`${query}-${kind}-${showSelected}`} id={optionsId} className={styles.options} role="group" aria-label="可映射对象">
        {direct.length > 0 && <><h3>直接关联</h3>{direct.slice(0, limit).map(renderOption)}</>}
        {other.length > 0 && direct.length > 0 && direct.length < limit && <h3>其他项目对象</h3>}
        {other.slice(0, Math.max(0, limit - direct.length)).map(renderOption)}
        {!matches.length && <div className={styles.empty}>
          <IconSearchOutlineRegular size={22} aria-hidden="true" />
          <strong>{showSelected ? '还没有选择对象' : options.length ? '没有找到匹配对象' : '没有可添加的项目对象'}</strong>
          {search && !showSelected && <p>可缩短搜索词或切换对象类型。</p>}
        </div>}
        {matches.length > limit && <KitButton className={styles.more} onClick={() => setLimit(limit + pageSize)}>继续显示</KitButton>}
      </div>
    </div>
    <footer className={styles.actions}>
      <span className={styles.actionText} role="status">已选 {selectedSources.length} 个，可添加 {remaining} 个</span>
      <KitButton onClick={onClose}>返回</KitButton>
      <KitButton disabled={!selectedSources.length} onClick={() => onAdd(selectedSources)}>添加所选对象</KitButton>
    </footer>
  </>
}

export default function DeviceEditor({ data, initial, device, busy, error, onSave, onClose }: {
  data: Data; initial: Draft; device?: Device | undefined; busy: boolean; error: string
  onSave(draft: Draft): void
  onClose(): void
}) {
  const [draft, setDraft] = useState<EditorDraft>(() => ({
    ...initial, parameters: initial.parameters.map((parameter, key) => ({ ...parameter, key })),
  }))
  const [section, setSection] = useState<Section>('general')
  const [view, setView] = useState<View>()
  const [issue, setIssue] = useState<Issue>()
  const nextParameter = useRef(initial.parameters.length)
  const newParameterFocus = useRef<number>(undefined)
  const editor = useRef<HTMLFormElement>(null)
  const returnFocus = useRef<string>(undefined)
  const inputIds = useId()
  const current = useMemo(() => new Map(data.objects.map(source => [source.id, source])), [data.objects])
  const saved = useMemo(() => new Map(device?.bindings.map(binding => [binding.id, binding])), [device])
  const owners = useMemo(() => {
    const occupied = new Map<string, string>()
    for (const other of data.devices) {
      if (other.id === device?.id) continue
      for (const binding of other.bindings) if (exclusiveKinds.has(binding.kind)) occupied.set(binding.id, other.name)
    }
    return occupied
  }, [data.devices, device?.id])
  const selectedReview = view?.kind === 'review' ? current.get(view.id) : undefined
  const title = view?.kind === 'pick' ? '添加对象映射' : view?.kind === 'review' ? '核对对象映射'
    : view?.kind === 'discard' ? '放弃修改？' : device ? '编辑设备' : '新建设备'
  const seeded = !device && (initial.bindings.length || initial.parameters.length || fields.some(({ key }) => !!initial[key]))

  useEffect(() => {
    if (issue?.section === section && !view) editor.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [issue, section, view])

  useEffect(() => {
    if (!view && returnFocus.current) {
      const previous = document.getElementById(returnFocus.current)
      const fallback = document.getElementById(inputIds + '-add-mapping')
      if (previous instanceof HTMLButtonElement && !previous.disabled) previous.focus()
      else if (fallback instanceof HTMLButtonElement && !fallback.disabled) fallback.focus()
      returnFocus.current = undefined
    }
  }, [view, inputIds])

  useEffect(() => {
    if (newParameterFocus.current !== undefined) {
      document.getElementById(`${inputIds}-parameter-${newParameterFocus.current}`)?.focus()
      newParameterFocus.current = undefined
    }
  }, [draft.parameters.length, inputIds])

  function updateField(key: Field, value: string) {
    setDraft(previous => ({ ...previous, [key]: value }))
    if (issue?.field === key) setIssue(undefined)
  }

  function updateParameter(key: number, value: Partial<Parameter>) {
    setDraft(previous => ({
      ...previous, parameters: previous.parameters.map(parameter => parameter.key === key ? { ...parameter, ...value } : parameter),
    }))
    if (issue?.field === `parameter-${key}`) setIssue(undefined)
  }

  function removeParameter(key: number) {
    setDraft(previous => ({ ...previous, parameters: previous.parameters.filter(parameter => parameter.key !== key) }))
    if (issue?.field === `parameter-${key}`) setIssue(undefined)
  }

  function changeBinding(id: string, updater: (binding: Binding) => Binding) {
    setDraft(previous => ({ ...previous, bindings: previous.bindings.map(binding => binding.id === id ? updater(binding) : binding) }))
  }

  function close() {
    if (busy) return
    if (view) setView(undefined)
    else if (seeded || hasChanges(draft, initial)) setView({ kind: 'discard' })
    else onClose()
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const result = validate(draft, data, device)
    setIssue(result)
    if (result) {
      setSection(result.section)
      return
    }
    const clean = Object.fromEntries(fields.map(({ key }) => [key, draft[key].trim()])) as Pick<Draft, Field>
    onSave({
      ...clean,
      parameters: draft.parameters.map(({ name, value, unit }) => ({ name: name.trim(), value: value.trim(), unit: unit.trim() })),
      bindings: draft.bindings.map(({ id, stamp, role }) => ({ id, stamp, role: role.trim() })),
    })
  }

  function general() {
    return <div className={styles.general}>
      <datalist id={inputIds + '-category'}>{categories.map(value => <option key={value} value={value} />)}</datalist>
      <datalist id={inputIds + '-protocol'}>{protocols.map(value => <option key={value} value={value} />)}</datalist>
      {fields.map(({ key, label, placeholder, required }) => <label key={key} className={styles.field}
        data-full={key === 'notes'}>
        <span>{label}{required && <span className={styles.required} aria-hidden="true"> *</span>}</span>
        {key === 'notes' ? <textarea rows={3} value={draft.notes} placeholder={placeholder} maxLength={1000}
          disabled={busy} onChange={event => updateField(key, event.target.value)} />
          : <input value={draft[key]} placeholder={placeholder} maxLength={key === 'name' ? 120 : 80}
            list={key === 'category' || key === 'protocol' ? inputIds + '-' + key : undefined}
            required={required} disabled={busy} aria-invalid={issue?.field === key || undefined}
            onChange={event => updateField(key, event.target.value)} />}
      </label>)}
    </div>
  }

  function parameters() {
    return <>
      <div className={styles.sectionBar}>
        <p>记录行程、额定值、响应时间等设备参数。</p>
        <KitButton className={styles.add} disabled={busy || draft.parameters.length >= parametersMax} onClick={() => {
          const key = nextParameter.current++
          newParameterFocus.current = key
          setDraft(previous => ({ ...previous, parameters: [...previous.parameters, { name: '', value: '', unit: '', key }] }))
        }}><IconPlusOutlineRegular size={17} aria-hidden="true" />添加参数</KitButton>
      </div>
      {!draft.parameters.length ? <div className={styles.empty}>
        <IconListPenOutlineRegular size={23} aria-hidden="true" /><strong>尚未登记设备参数</strong>
      </div> : <div aria-label="设备参数" className={styles.parameters}>
        <div className={styles.parameterHeader} aria-hidden="true"><span>参数名称 *</span><span>参数值</span><span>单位</span></div>
        {draft.parameters.map((parameter, index) => <div className={styles.parameterRow} key={parameter.key}>
          <input id={`${inputIds}-parameter-${parameter.key}`} aria-label={`参数名称 ${index + 1}`}
            value={parameter.name} placeholder="如 行程" maxLength={80} required
            aria-invalid={issue?.field === `parameter-${parameter.key}` || undefined}
            disabled={busy} onChange={event => updateParameter(parameter.key, { name: event.target.value })} />
          <input aria-label={`参数值 ${index + 1}`} value={parameter.value} placeholder="如 100" maxLength={160}
            disabled={busy} onChange={event => updateParameter(parameter.key, { value: event.target.value })} />
          <input aria-label={`单位 ${index + 1}`} value={parameter.unit} placeholder="如 mm" maxLength={32}
            disabled={busy} onChange={event => updateParameter(parameter.key, { unit: event.target.value })} />
          <KitButton className={styles.remove} aria-label={`删除参数 ${index + 1}`} title="删除参数" disabled={busy}
            onClick={() => removeParameter(parameter.key)}><IconTrashOutlineRegular size={17} aria-hidden="true" /></KitButton>
        </div>)}
      </div>}
    </>
  }

  function bindings() {
    return <>
      <div className={styles.sectionBar}>
        <p>选择此设备对应的工程对象及信号，填写它们的用途。</p>
        <button type="button" className={styles.add} id={inputIds + '-add-mapping'}
          disabled={busy || draft.bindings.length >= bindingsMax} onClick={event => {
            returnFocus.current = event.currentTarget.id
            setView({ kind: 'pick' })
          }}><IconPlusOutlineRegular size={17} aria-hidden="true" />添加映射</button>
      </div>
      {!draft.bindings.length ? <div className={styles.empty}>
        <IconLinkOutlineRegular size={23} aria-hidden="true" /><strong>尚未添加对象映射</strong>
      </div> : <ul className={styles.bindings} aria-label="已添加的映射">
        {draft.bindings.map(binding => {
          const source = current.get(binding.id)
          const original = saved.get(binding.id)
          const state = original?.stamp === binding.stamp ? original.state
            : !source ? 'missing' : source.disabled || source.stamp !== binding.stamp ? 'changed' : 'ok'
          const label = state !== 'ok' && original ? original.label : source?.name ?? binding.id
          return <li className={styles.binding} key={binding.id}>
            <div className={styles.bindingName}>
              {state === 'ok' && source ? <SourceInfo source={source} kinds={data.kinds} /> : <span className={styles.sourceInfo}>
                <strong>{label}</strong>
                <small className={styles.problem}>{stateLabels[state]}</small>
              </span>}
              {state === 'changed' && source && !source.disabled && !owners.has(binding.id) && <button type="button" className={styles.reconfirm}
                id={`${inputIds}-review-${binding.id}`} disabled={busy} onClick={event => {
                  returnFocus.current = event.currentTarget.id
                  setView({ kind: 'review', id: binding.id })
                }}>核对来源</button>}
            </div>
            <label className={styles.role}><span>用途</span>
              <input aria-label={`${label}的映射用途`} value={binding.role} placeholder="如 夹紧到位、速度反馈" maxLength={80}
                disabled={busy} onChange={event => changeBinding(binding.id, item => ({ ...item, role: event.target.value }))} />
            </label>
            <KitButton className={styles.remove} aria-label={`移除映射 ${label}`} title="移除映射" disabled={busy}
              onClick={() => setDraft(previous => ({ ...previous, bindings: previous.bindings.filter(item => item.id !== binding.id) }))}>
              <IconTrashOutlineRegular size={17} aria-hidden="true" />
            </KitButton>
          </li>
        })}
      </ul>}
    </>
  }

  return <Dialog bare open title={title} onOpenChange={open => { if (!open) close() }}>
    {view ? <div className={styles.editor} data-compact={view.kind === 'discard'}>
      <header className={styles.header}>
        {view.kind !== 'discard' && <KitButton className={styles.back} aria-label="返回编辑设备" onClick={() => setView(undefined)}>
          <IconChevronLeftOutlineRegular size={18} aria-hidden="true" />
        </KitButton>}
        <h2>{title}</h2>
      </header>
      {view.kind === 'pick' && <SourcePicker data={data} draft={draft} owners={owners} onClose={() => setView(undefined)}
        onAdd={sources => {
          setDraft(previous => ({
            ...previous, bindings: [...previous.bindings, ...sources.map(({ id, stamp }) => ({ id, stamp, role: '' }))],
          }))
          setView(undefined)
        }} />}
      {view.kind === 'review' && <>
        <div className={styles.review}>
          <p className={styles.problem}><IconWarningTriangleOutlineRegular size={17} aria-hidden="true" />
            请核对当前对象是否仍对应此设备。</p>
          <dl>
            <dt>原映射</dt><dd>{saved.get(view.id)?.label ?? view.id}</dd>
            <dt>当前来源</dt><dd>{selectedReview ? <SourceInfo source={selectedReview} kinds={data.kinds} /> : '来源不可用'}</dd>
          </dl>
          {!!selectedReview?.suggestion?.parameters?.length && <div className={styles.comparison}>
            <p>确认只更新映射版本。台账中的参数会保留。如需调整，请在「设备参数」修改。</p>
            <table aria-label="来源参数对照"><thead><tr><th>参数</th><th>台账当前值</th><th>来源当前值</th></tr></thead>
              <tbody>{selectedReview.suggestion.parameters.map(p => {
                const recorded = draft.parameters.find(item => folded(item.name) === folded(p.name))
                return <tr key={p.name}><td>{p.name}</td>
                  <td>{recorded ? [recorded.value, recorded.unit].join(' ').trim() || '—' : '未登记'}</td>
                  <td>{p.value} {p.unit}</td></tr>
              })}</tbody>
            </table>
          </div>}
        </div>
        <footer className={styles.actions}>
          <KitButton onClick={() => setView(undefined)}>返回</KitButton>
          <KitButton disabled={!selectedReview || !!selectedReview.disabled || owners.has(view.id)} onClick={() => {
            if (!selectedReview) return
            changeBinding(view.id, binding => ({ ...binding, stamp: selectedReview.stamp }))
            setView(undefined)
          }}>确认当前对象</KitButton>
        </footer>
      </>}
      {view.kind === 'discard' && <>
        <p className={styles.discard}>未保存的设备信息、参数和映射将丢失。</p>
        <footer className={styles.actions}>
          <KitButton onClick={onClose}>放弃修改</KitButton>
          <KitButton onClick={() => setView(undefined)}>继续编辑</KitButton>
        </footer>
      </>}
    </div> : <form className={styles.editor} ref={editor} onSubmit={submit} noValidate aria-busy={busy}>
      <header className={styles.header}>
        <div><h2>{title}</h2>{device && <p>{device.code} · {device.name}</p>}</div>
        <KitButton className={styles.back} aria-label="关闭设备编辑" disabled={busy} onClick={close}>
          <IconCloseOutlineRegular size={18} aria-hidden="true" />
        </KitButton>
      </header>
      <Tabs items={[
        { key: 'general', label: '基本信息', content: general() },
        { key: 'parameters', label: '设备参数', content: parameters() },
        { key: 'bindings', label: '对象映射', content: bindings() },
      ]} selectedKey={section} onSelectionChange={key => {
        const next = sections.find(item => item === key)
        if (next) setSection(next)
      }} />
      {(issue || error) && <p role="alert" className={styles.error}>{issue?.text || error}</p>}
      <footer className={styles.actions}>
        <KitButton onClick={close} disabled={busy}>取消</KitButton>
        <KitButton type="submit" disabled={busy}>{busy ? '正在保存…' : device ? '保存修改' : '创建设备'}</KitButton>
      </footer>
    </form>}
  </Dialog>
}
