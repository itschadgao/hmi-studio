import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton, Select, TextField } from '../../ui-kit/index.tsx'
import {
  IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular, IconCopyOutlineRegular,
  IconPlusOutlineRegular, IconTrashOutlineRegular, IconWorkspaceTreeOutlineRegular,
} from '../../ui-primitives.ts'
import { errorText } from '../api.ts'
import { libraryApi } from '../libraryApi.ts'
import { usePlcLicence } from '../PlcModule.tsx'
import plc from '../Plc.module.css'
import {
  defaults, entryText, platformText, templateApi, templateBody,
  type EntryKind, type Platform, type ProgramTemplate, type TemplateBlock, type TemplateBody, type TemplateEntry,
  type TemplateInstance, type TemplateMember, type TemplateParameter,
} from './frameworkApi.ts'
import { CheckSummary, ParamFields, SourcePane, StructureList, usePreview } from './FrameworkView.tsx'
import styles from './Framework.module.css'

type SaveState = 'saved' | 'dirty' | 'saving' | 'failed'

/** Program structure templates: built-in and the user's own, previewed for TIA Portal or CODESYS. */
export function TemplateModule() {
  const locked = usePlcLicence()
  const [templates, setTemplates] = useState<ProgramTemplate[] | null>(null)
  const [openId, setOpenId] = useState('')
  const [body, setBody] = useState<TemplateBody | null>(null)
  const [platform, setPlatform] = useState<Platform>('tia')
  const [values, setValues] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState('')
  const [tab, setTab] = useState<'source' | 'edit' | 'guide'>('source')
  const [save, setSave] = useState<SaveState>('saved')
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
  const pending = useRef<{ id: string; body: TemplateBody } | null>(null)

  const refresh = useCallback(async (select?: string) => {
    try {
      const list = (await templateApi.list()).templates
      setTemplates(list)
      setOpenId(current => select ?? (list.some(t => t.id === current) ? current : list.find(t => t.id === 'standard')?.id ?? list[0]?.id ?? ''))
    } catch (reason) { setError(errorText(reason)); setTemplates([]) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  const flush = useCallback(async () => {
    const job = pending.current
    if (!job) return
    pending.current = null
    setSave('saving')
    try {
      const saved = await templateApi.save(job.id, job.body)
      setSave(pending.current ? 'dirty' : 'saved')
      setTemplates(list => list?.map(t => t.id === saved.id ? saved : t) ?? list)
      setRevision(r => r + 1)
      setError('')
    } catch (reason) { setSave('failed'); setError('保存失败：' + errorText(reason)) }
  }, [])
  useEffect(() => {
    if (!pending.current) return
    const timer = window.setTimeout(() => void flush(), 600)
    return () => window.clearTimeout(timer)
  }, [body, flush])
  useEffect(() => () => { void flush() }, [flush])

  const current = templates?.find(t => t.id === openId)
  useEffect(() => {
    if (!current) { setBody(null); return }
    void flush()
    setBody(templateBody(current))
    setValues(defaults(current))
    setSelected('')
    setSave('saved')
    if (current.builtin && tab === 'edit') setTab('source')
    // Only a different template resets the page; saving the same one keeps the inputs.
  }, [current?.id])

  const editable = !!current && !current.builtin && !locked
  const edit = (next: TemplateBody) => {
    if (!editable || !current) return
    pending.current = { id: current.id, body: next }
    setBody(next)
    setSave('dirty')
  }
  const { preview, error: previewError } = usePreview(openId, platform, values, revision)

  const copy = async (source: TemplateBody, basedOn: string, name: string) => {
    setError('')
    try {
      const created = await templateApi.create({ ...source, name }, basedOn)
      await refresh(created.id)
      setTab('edit')
    } catch (reason) { setError(errorText(reason)) }
  }

  const builtins = templates?.filter(t => t.builtin) ?? []
  const mine = templates?.filter(t => !t.builtin) ?? []
  const saveText = { saved: '已保存', dirty: '有改动', saving: '正在保存…', failed: '保存失败' }[save]
  const blank = templates?.find(t => t.id === 'blank')

  return <section className={`${plc.page} ${styles.page}`} aria-labelledby="tpl-title">
    <header className={plc.header}>
      <div className={plc.heading}>
        <h1 id="tpl-title">程序模板</h1>
        <span>按模板生成 OB 或任务入口、FC、数据块和数据类型的结构与调用顺序，可引用功能块库中的块；不生成控制逻辑。到 PLC 工程的“程序框架”中生成文件。</span>
      </div>
      <div className={plc.toolbar}>
        <KitButton className={plc.primary} disabled={!!locked || !blank} onClick={() => blank && void copy(templateBody(blank), 'blank', '新模板')}>
          <IconPlusOutlineRegular size={14} />新建模板
        </KitButton>
      </div>
    </header>
    {locked && <p className={plc.licence} role="status">{locked}。模板可以查看和预览，新建、修改模板和生成文件需要在“设置 › 授权”中激活含 IO 点表的授权。</p>}
    {error && <p className={plc.error} role="alert">{error}</p>}
    {templates === null ? <p className={plc.muted} role="status">正在读取程序模板…</p> : <div className={styles.shell}>
      <nav className={`${plc.libraryNav} ${styles.nav}`} aria-label="程序模板列表">
        <h2 id="tpl-builtin">内置</h2>
        <ul aria-labelledby="tpl-builtin">{builtins.map(t => <TemplateItem key={t.id} t={t} current={t.id === openId} open={setOpenId} />)}</ul>
        <h2 id="tpl-mine">我的模板{mine.length ? `（${mine.length}）` : ''}</h2>
        {mine.length ? <ul aria-labelledby="tpl-mine">{mine.map(t => <TemplateItem key={t.id} t={t} current={t.id === openId} open={setOpenId} />)}</ul>
          : <p className={plc.navNote}>复制内置模板后可以按公司习惯修改。</p>}
      </nav>
      {current && body ? <>
        <div className={styles.main}>
          <div className={styles.mainHead}>
            <div className={styles.title}>
              <h2>{body.name}</h2>
              <span>{current.builtin ? '内置模板' : `我的模板${current.based_on ? ' · 基于' + (templates.find(t => t.id === current.based_on)?.name ?? current.based_on) : ''}`}
                {' · '}{body.blocks.length} 个块 · {body.instances.length} 组实例 · {body.entries.length} 个入口
                {!current.builtin && <span className={styles.saveState} data-state={save}>{saveText}</span>}</span>
            </div>
            <div className={plc.toolbar}>
              {!current.builtin && <KitButton className={plc.iconAction} aria-label="删除模板" disabled={!!locked} onClick={() => setRemoving(true)}>
                <IconTrashOutlineRegular size={15} /></KitButton>}
              <KitButton className={plc.button} disabled={!!locked} onClick={() => void copy(body, current.id, body.name + ' 副本')}>
                <IconCopyOutlineRegular size={14} />{current.builtin ? '复制为我的模板' : '复制'}
              </KitButton>
            </div>
          </div>
          <div className={styles.scroll}>
            {body.description && <p className={styles.description}>{body.description}</p>}
            <div className={styles.controls}>
              <ParamFields parameters={body.parameters} values={values} onChange={setValues} />
              <label className={styles.field}><span>预览平台</span>
                <div className={plc.segmented} role="group" aria-label="预览平台">
                  {(['tia', 'codesys'] as const).map(p => <button key={p} type="button" aria-pressed={platform === p} onClick={() => setPlatform(p)}>{platformText[p]}</button>)}
                </div>
              </label>
            </div>
            <CheckSummary preview={preview} error={previewError} />
            {preview && <StructureList preview={preview} selected={selected} onSelect={name => { setSelected(name); setTab('source') }} />}
          </div>
        </div>
        <aside className={styles.inspector} aria-label="模板详情">
          <div className={styles.inspectorTabs}>
            <div className={plc.segmented} role="tablist" aria-label="详情">
              {([['source', '源码'], ['edit', '编辑'], ['guide', '导入说明']] as const).map(([key, label]) =>
                <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}
            </div>
          </div>
          <div className={styles.inspectorBody}>
            {tab === 'source' ? <SourcePane preview={preview} name={selected}
              empty={<><IconWorkspaceTreeOutlineRegular size={24} /><span>在左侧结构中选择一个块，查看{platformText[platform]}源码。</span></>} />
              : tab === 'guide' ? (preview?.guide ? <pre className={`${plc.source} ${styles.guide}`} aria-label="导入说明">{preview.guide}</pre>
                : <div className={styles.paneNote}>模板有错误时没有导入说明。</div>)
              : current.builtin ? <div className={styles.paneNote}>
                <span>内置模板不能修改。复制为我的模板后，可以改参数、块、实例和入口。</span>
                <KitButton className={plc.button} disabled={!!locked} onClick={() => void copy(body, current.id, body.name + ' 副本')}>
                  <IconCopyOutlineRegular size={14} />复制为我的模板</KitButton>
              </div>
              : <TemplateEditor body={body} locked={!!locked} edit={edit} />}
          </div>
        </aside>
      </> : <p className={`${plc.muted} ${styles.loading}`}>选择一个模板。</p>}
    </div>}
    {removing && current && <Dialog open title={`删除“${current.name}”？`} confirmLabel="删除" onOpenChange={value => { if (!value) setRemoving(false) }}
      onConfirm={() => {
        setRemoving(false)
        pending.current = null
        void templateApi.remove(current.id).then(() => refresh('standard')).catch(reason => setError(errorText(reason)))
      }}>
      <p>模板会移到数据目录 plc\templates 下的回收文件夹（.trash），已经生成的程序框架不受影响。</p>
    </Dialog>}
  </section>
}

function TemplateItem({ t, current, open }: { t: ProgramTemplate; current: boolean; open(id: string): void }) {
  return <li><button type="button" aria-current={current || undefined} onClick={() => open(t.id)}>
    <IconWorkspaceTreeOutlineRegular size={16} />
    <span className={styles.navText}><span>{t.name}</span><small>{t.blocks.length} 块 · {t.entries.length} 入口</small></span>
  </button></li>
}

// ---------------------------------------------------------------- editor

const ENTRY_KINDS: EntryKind[] = ['main', 'cyclic', 'startup', 'diagnostic']
const nextId = (prefix: string, taken: string[]) => {
  let n = 1
  while (taken.includes(`${prefix}${n}`)) n += 1
  return `${prefix}${n}`
}

export function formatMembers(members: TemplateMember[]): string {
  return members.map(m => `${m.name} : ${m.type}${m.default ? ' := ' + m.default : ''}${m.comment ? ' // ' + m.comment : ''}`).join('\n')
}

export function parseMembers(text: string): TemplateMember[] {
  return text.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const [decl, ...rest] = line.split('//')
    const comment = rest.join('//').trim()
    const [head, def] = decl!.split(':=')
    const colon = head!.indexOf(':')
    const name = (colon < 0 ? head! : head!.slice(0, colon)).trim()
    const type = (colon < 0 ? 'Bool' : head!.slice(colon + 1)).trim() || 'Bool'
    return { name, type, default: (def ?? '').trim(), comment }
  })
}

/** A text area that commits on blur, so the template is not reparsed on every keystroke. */
function LinesField({ label, value, onCommit, disabled, rows = 4, placeholder }: {
  label: string; value: string; onCommit(text: string): void; disabled?: boolean; rows?: number; placeholder?: string
}) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return <label className={styles.field}><span>{label}</span>
    <textarea className="hmi-field" aria-label={label} value={text} rows={rows} disabled={disabled} placeholder={placeholder} spellCheck={false}
      onChange={event => setText(event.currentTarget.value)} onBlur={() => { if (text !== value) onCommit(text) }} />
  </label>
}

function Field({ label, value, onChange, disabled, placeholder }: {
  label: string; value: string; onChange(value: string): void; disabled?: boolean; placeholder?: string
}) {
  return <label className={styles.field}><span>{label}</span>
    <TextField label={label} value={value} disabled={!!disabled} {...(placeholder !== undefined ? { placeholder } : {})} onChange={onChange} />
  </label>
}

/** Ordered calls: move up or down, remove, add one of the template's FCs. */
function CallsField({ label, calls, fcs, onChange, disabled }: {
  label: string; calls: string[]; fcs: TemplateBlock[]; onChange(calls: string[]): void; disabled?: boolean
}) {
  const title = (id: string) => { const b = fcs.find(f => f.id === id); return b ? (b.title || b.name) : `${id}（不存在）` }
  const free = fcs.filter(f => !calls.includes(f.id))
  const move = (i: number, d: number) => { const next = [...calls]; const [x] = next.splice(i, 1); next.splice(i + d, 0, x!); onChange(next) }
  return <div className={styles.field}><span>{label}</span>
    <ol className={styles.calls} aria-label={label}>
      {calls.map((id, i) => <li key={id + i}>
        <span>{title(id)}</span>
        <KitButton className={styles.mini} aria-label={`上移 ${title(id)}`} disabled={!!disabled || i === 0} onClick={() => move(i, -1)}><IconChevronUpOutlineRegular size={12} /></KitButton>
        <KitButton className={styles.mini} aria-label={`下移 ${title(id)}`} disabled={!!disabled || i === calls.length - 1} onClick={() => move(i, 1)}><IconChevronDownOutlineRegular size={12} /></KitButton>
        <KitButton className={styles.mini} aria-label={`移除 ${title(id)}`} disabled={!!disabled} onClick={() => onChange(calls.filter((_, j) => j !== i))}><IconCloseOutlineRegular size={12} /></KitButton>
      </li>)}
      {calls.length === 0 && <li className={plc.muted}>不调用其他块</li>}
    </ol>
    {free.length > 0 && !disabled && <Select label={`${label}：添加`} value="" onChange={id => onChange([...calls, id])}
      options={[{ value: '', label: '添加调用…' }, ...free.map(f => ({ value: f.id, label: f.title || f.name }))]} />}
  </div>
}

function TemplateEditor({ body, locked, edit }: { body: TemplateBody; locked: boolean; edit(next: TemplateBody): void }) {
  const [fbs, setFbs] = useState<string[]>([])
  useEffect(() => { void libraryApi.list().then(data => setFbs(data.blocks.filter(b => b.kind === 'FB').map(b => b.name))).catch(() => setFbs([])) }, [])
  const ids = [...body.blocks.map(b => b.id), ...body.entries.map(e => e.id), ...body.instances.map(i => i.id)]
  const fcs = body.blocks.filter(b => b.kind === 'FC')
  const dbs = body.blocks.filter(b => b.kind === 'DB')
  const intParams = body.parameters.filter(p => p.kind === 'int')
  const set = <K extends keyof TemplateBody>(key: K, value: TemplateBody[K]) => edit({ ...body, [key]: value })
  const patch = <T,>(list: T[], i: number, value: Partial<T>) => list.map((x, j) => j === i ? { ...x, ...value } : x)
  const used = (id: string) => body.entries.some(e => e.calls.includes(id)) || body.blocks.some(b => b.calls.includes(id))
    || body.instances.some(g => g.caller === id || g.db === id)
  const [name, setName] = useState(body.name)
  const [description, setDescription] = useState(body.description)
  useEffect(() => { setName(body.name); setDescription(body.description) }, [body.name, body.description])
  const removeBlock = (i: number) => {
    const id = body.blocks[i]!.id
    edit({ ...body, blocks: body.blocks.filter((_, j) => j !== i).map(b => ({ ...b, calls: b.calls.filter(c => c !== id) })),
      entries: body.entries.map(e => ({ ...e, calls: e.calls.filter(c => c !== id) })),
      instances: body.instances.filter(g => g.caller !== id && g.db !== id) })
  }

  return <div className={styles.editor}>
    <section aria-label="基本信息" className={styles.group}>
      <label className={styles.field}><span>名称</span>
        <TextField label="模板名称" value={name} maxLength={64} disabled={locked} onChange={setName}
          onBlur={() => { if (name.trim() && name.trim() !== body.name) set('name', name.trim()); else setName(body.name) }} /></label>
      <label className={styles.field}><span>说明</span>
        <TextField label="模板说明" value={description} maxLength={500} disabled={locked} onChange={setDescription}
          onBlur={() => { if (description !== body.description) set('description', description) }} /></label>
    </section>

    <details open className={styles.group}>
      <summary>参数（{body.parameters.length}）</summary>
      <p className={styles.hint}>在块名、标题和数量中用 ${'{'}key{'}'} 引用参数；按参数重复的块用 ${'{'}i{'}'} 表示序号，实例用 ${'{'}n{'}'}。</p>
      {body.parameters.map((p, i) => <div key={i} className={styles.item}>
        <div className={styles.itemHead}><code>${'{'}{p.key}{'}'}</code><span>{p.label}</span>
          <KitButton className={styles.mini} aria-label={`删除参数 ${p.label}`} disabled={locked} onClick={() => set('parameters', body.parameters.filter((_, j) => j !== i))}><IconTrashOutlineRegular size={12} /></KitButton></div>
        <div className={styles.grid2}>
          <Field label="名称" value={p.label} disabled={locked} onChange={v => set('parameters', patch<TemplateParameter>(body.parameters, i, { label: v }))} />
          <Field label="默认值" value={String(p.default)} disabled={locked} onChange={v => set('parameters', patch<TemplateParameter>(body.parameters, i, { default: p.kind === 'int' ? Number(v) || 0 : v }))} />
          {p.kind === 'int' && <>
            <Field label="最小" value={p.min == null ? '' : String(p.min)} disabled={locked} onChange={v => set('parameters', patch<TemplateParameter>(body.parameters, i, { min: v === '' ? null : Number(v) || 0 }))} />
            <Field label="最大" value={p.max == null ? '' : String(p.max)} disabled={locked} onChange={v => set('parameters', patch<TemplateParameter>(body.parameters, i, { max: v === '' ? null : Number(v) || 0 }))} />
          </>}
        </div>
      </div>)}
      <div className={plc.toolbar}>
        <KitButton className={plc.button} disabled={locked || body.parameters.length >= 16} onClick={() => {
          const key = nextId('count', body.parameters.map(p => p.key))
          set('parameters', [...body.parameters, { key, label: '数量', kind: 'int', default: 1, min: 0, max: 64, help: '' }])
        }}><IconPlusOutlineRegular size={14} />数量参数</KitButton>
        <KitButton className={plc.button} disabled={locked || body.parameters.length >= 16} onClick={() => {
          const key = nextId('text', body.parameters.map(p => p.key))
          set('parameters', [...body.parameters, { key, label: '名称', kind: 'text', default: '', help: '' }])
        }}><IconPlusOutlineRegular size={14} />文字参数</KitButton>
      </div>
    </details>

    <details open className={styles.group}>
      <summary>入口（{body.entries.length}）</summary>
      {body.entries.map((e, i) => <div key={e.id} className={styles.item}>
        <div className={styles.itemHead}><span className={plc.kind} data-kind="OB">入口</span><span>{e.title || e.name}</span>
          <KitButton className={styles.mini} aria-label={`删除入口 ${e.title || e.name}`} disabled={locked} onClick={() => set('entries', body.entries.filter((_, j) => j !== i))}><IconTrashOutlineRegular size={12} /></KitButton></div>
        <div className={styles.grid2}>
          <label className={styles.field}><span>类型</span>
            <Select label="入口类型" value={e.kind} disabled={locked} onChange={v => set('entries', patch<TemplateEntry>(body.entries, i, { kind: v as EntryKind }))}
              options={ENTRY_KINDS.map(k => ({ value: k, label: entryText[k] }))} /></label>
          <Field label="标题" value={e.title} disabled={locked} onChange={v => set('entries', patch<TemplateEntry>(body.entries, i, { title: v }))} />
          <Field label="块名" value={e.name} disabled={locked} onChange={v => set('entries', patch<TemplateEntry>(body.entries, i, { name: v }))} />
          {e.kind === 'cyclic' && <Field label="周期 ms" value={e.interval} placeholder="100 或 ${cycle_ms}" disabled={locked}
            onChange={v => set('entries', patch<TemplateEntry>(body.entries, i, { interval: v }))} />}
        </div>
        <CallsField label="调用顺序" calls={e.calls} fcs={fcs} disabled={locked} onChange={calls => set('entries', patch<TemplateEntry>(body.entries, i, { calls }))} />
      </div>)}
      <KitButton className={plc.button} disabled={locked || body.entries.length >= 8} onClick={() => {
        const id = nextId('entry', ids)
        set('entries', [...body.entries, { id, kind: 'cyclic', name: '${prefix}Cyclic' + id.replace('entry', ''), title: '循环中断', interval: '100', calls: [] }])
      }}><IconPlusOutlineRegular size={14} />添加入口</KitButton>
    </details>

    <details open className={styles.group}>
      <summary>块（{body.blocks.length}）</summary>
      {body.blocks.map((b, i) => <details key={b.id} className={styles.item}>
        <summary className={styles.itemHead}><span className={plc.kind} data-kind={b.kind}>{b.kind}</span><span>{b.title || b.name}</span>
          <code>{b.name}</code></summary>
        <div className={styles.grid2}>
          <Field label="块名" value={b.name} disabled={locked} onChange={v => set('blocks', patch<TemplateBlock>(body.blocks, i, { name: v }))} />
          <Field label="标题" value={b.title} disabled={locked} onChange={v => set('blocks', patch<TemplateBlock>(body.blocks, i, { title: v }))} />
          <Field label="文件夹" value={b.folder} disabled={locked} onChange={v => set('blocks', patch<TemplateBlock>(body.blocks, i, { folder: v }))} />
          <label className={styles.field}><span>按参数重复</span>
            <Select label="按参数重复" value={b.repeat ?? ''} disabled={locked} onChange={v => set('blocks', patch<TemplateBlock>(body.blocks, i, { repeat: v || null }))}
              options={[{ value: '', label: '不重复' }, ...intParams.map(p => ({ value: p.key, label: p.label }))]} /></label>
        </div>
        {b.kind === 'FC' && <>
          <LinesField label="区域（每行一个）" value={b.regions.join('\n')} disabled={locked} rows={3}
            onCommit={text => set('blocks', patch<TemplateBlock>(body.blocks, i, { regions: text.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 20) }))} />
          <CallsField label="调用" calls={b.calls} fcs={fcs.filter(f => f.id !== b.id)} disabled={locked}
            onChange={calls => set('blocks', patch<TemplateBlock>(body.blocks, i, { calls }))} />
        </>}
        {b.kind !== 'FC' && <LinesField label="变量（每行：名称 : 类型 := 初值 // 注释）" value={formatMembers(b.members)} disabled={locked} rows={5}
          placeholder={'Speed : Real // 速度\nMode : @mode_type'}
          onCommit={text => set('blocks', patch<TemplateBlock>(body.blocks, i, { members: parseMembers(text).slice(0, 200) }))} />}
        {b.kind === 'DB' && <label className={styles.check}><input type="checkbox" checked={!!b.retain} disabled={locked}
          onChange={event => set('blocks', patch<TemplateBlock>(body.blocks, i, { retain: event.currentTarget.checked }))} />断电保持</label>}
        <div className={plc.toolbar}>
          <span className={styles.hint}>编号 {b.id}{b.kind === 'UDT' ? `，在变量类型中写 @${b.id} 引用` : ''}</span>
          <KitButton className={plc.button} disabled={locked} onClick={() => removeBlock(i)}>
            <IconTrashOutlineRegular size={14} />{used(b.id) ? '删除并移除引用' : '删除'}</KitButton>
        </div>
      </details>)}
      <div className={plc.toolbar}>
        {(['FC', 'DB', 'UDT'] as const).map(kind => <KitButton key={kind} className={plc.button} disabled={locked || body.blocks.length >= 100} onClick={() => {
          const id = nextId(kind.toLowerCase(), ids)
          const title = { FC: '新程序', DB: '新数据块', UDT: '新数据类型' }[kind]
          set('blocks', [...body.blocks, { id, kind, name: '${prefix}' + { FC: 'Program', DB: 'Data', UDT: 'Type' }[kind] + id.replace(/\D/g, ''), title,
            folder: '', repeat: null, regions: kind === 'FC' ? ['逻辑'] : [], members: kind === 'FC' ? [] : [{ name: 'Value', type: 'Int', default: '', comment: '' }], calls: [], retain: false }])
        }}><IconPlusOutlineRegular size={14} />{kind}</KitButton>)}
      </div>
    </details>

    <details open className={styles.group}>
      <summary>功能块实例（{body.instances.length}）</summary>
      <p className={styles.hint}>实例由所选 FC 调用；FB 的输入输出参数（InOut）在所选数据块中生成同名变量并接好。博途中每个实例一个实例数据块，CODESYS 中实例放在数据块对应的全局变量列表。</p>
      {body.instances.map((g, i) => <div key={g.id} className={styles.item}>
        <div className={styles.itemHead}><span className={plc.kind} data-kind="FB">FB</span><span>{g.comment || g.name}</span>
          <KitButton className={styles.mini} aria-label={`删除实例 ${g.name}`} disabled={locked} onClick={() => set('instances', body.instances.filter((_, j) => j !== i))}><IconTrashOutlineRegular size={12} /></KitButton></div>
        <div className={styles.grid2}>
          <label className={styles.field}><span>功能块</span>
            <Select label="功能块" value={g.block} disabled={locked} onChange={v => set('instances', patch<TemplateInstance>(body.instances, i, { block: v }))}
              options={[...new Set([g.block, ...fbs])].map(n => ({ value: n, label: fbs.includes(n) ? n : `${n}（库中没有）` }))} /></label>
          <Field label="实例名" value={g.name} disabled={locked} onChange={v => set('instances', patch<TemplateInstance>(body.instances, i, { name: v }))} />
          <Field label="数量" value={g.count} placeholder="2 或 ${motors}" disabled={locked} onChange={v => set('instances', patch<TemplateInstance>(body.instances, i, { count: v }))} />
          <Field label="说明" value={g.comment} disabled={locked} onChange={v => set('instances', patch<TemplateInstance>(body.instances, i, { comment: v }))} />
          <label className={styles.field}><span>调用它的 FC</span>
            <Select label="调用它的 FC" value={g.caller} disabled={locked} onChange={v => set('instances', patch<TemplateInstance>(body.instances, i, { caller: v }))}
              options={fcs.map(f => ({ value: f.id, label: f.title || f.name }))} /></label>
          <label className={styles.field}><span>数据块</span>
            <Select label="数据块" value={g.db} disabled={locked} onChange={v => set('instances', patch<TemplateInstance>(body.instances, i, { db: v }))}
              options={dbs.map(f => ({ value: f.id, label: f.title || f.name }))} /></label>
        </div>
      </div>)}
      <KitButton className={plc.button} disabled={locked || !fcs.length || !dbs.length || !fbs.length || body.instances.length >= 50} onClick={() => {
        const id = nextId('inst', ids)
        set('instances', [...body.instances, { id, block: fbs[0]!, name: '${prefix}Device${n}', count: '1', caller: fcs[0]!.id, db: dbs[0]!.id, comment: '' }])
      }}><IconPlusOutlineRegular size={14} />添加实例</KitButton>
      {(!fcs.length || !dbs.length) && <p className={styles.hint}>先添加一个 FC 和一个 DB，实例才有调用者和数据块。</p>}
    </details>
  </div>
}

export function useTemplates() {
  const [templates, setTemplates] = useState<ProgramTemplate[] | null>(null)
  useEffect(() => { void templateApi.list().then(data => setTemplates(data.templates)).catch(() => setTemplates([])) }, [])
  return useMemo(() => templates, [templates])
}
