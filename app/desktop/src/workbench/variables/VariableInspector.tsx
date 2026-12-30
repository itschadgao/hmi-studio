import { useState } from 'react'
import { Disclosure, KitButton, Select, TextField, ToggleButtonGroup } from '../../ui-kit/index.tsx'
import { IconCopyOutlineRegular } from '../../ui-primitives.ts'
import type { Project, Variable } from '../domain/model.ts'
import { ControlKindIcon } from '../components/icons.tsx'
import { variableText as t } from '../locale.ts'
import { buildVariableReferences, type VariableReference } from './references.ts'
import { hmiProjectValueHint, useHmiProjectVariables } from './projectSimulation.ts'
import { applyVariableEdit, nameProblem, type EditableKey, type VariableViewProps } from './views.tsx'
import styles from './Variables.module.css'

const types = ['number', 'switch', 'string'] as const

/** Text input that commits on blur or Enter, shows why a value was refused, and reverts on Escape. */
function Field({ label, value, commit, check, mono }: {
  label: string
  value: string
  commit(value: string): void
  check?: (value: string) => string
  mono?: boolean
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const problem = draft !== null && check ? check(draft) : ''
  const finish = () => {
    if (draft !== null && draft !== value && !problem) commit(draft)
    setDraft(null)
  }
  return <div className={styles.field} data-mono={mono || undefined} data-invalid={problem ? true : undefined}>
    <span>{label}</span>
    <TextField label={label} value={draft ?? value} onChange={setDraft} onBlur={finish}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); finish(); (event.target as HTMLInputElement).blur() }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(null) }
      }} />
    {problem && <small role="alert">{problem}</small>}
  </div>
}

function Overview({ variables, referenced, native, select }: {
  variables: readonly Variable[]
  referenced: ReadonlySet<string>
  /** An imported MCGS project keeps its scripts and animations out of sight, so "unused" cannot be told. */
  native: boolean
  select(id: string): void
}) {
  const unused = native ? [] : variables.filter(v => !referenced.has(v.id))
  return <div className={styles.inspector}>
    <div className={styles.inspectorHead}>
      <strong>{t.overview}</strong>
      <span>{t.total(variables.length)}{unused.length > 0 && ' · ' + t.unused(unused.length)}</span>
    </div>
    <div className={styles.stats} aria-label={t.overview}>
      {types.map(type => <div key={type} className={styles.stat}>
        <span className={styles.type} data-type={type}>{t[type]}</span>
        <strong>{variables.filter(v => v.type === type).length}</strong>
      </div>)}
    </div>
    {native ? <p className={styles.inspectorNote}>{t.nativeRefs}</p> : <Disclosure title={`${t.unusedList}（${unused.length}）`} defaultExpanded>
      {unused.length
        ? <ul className={styles.refList}>{unused.map(v => <li key={v.id}>
          <button type="button" className={styles.refRow} onClick={() => select(v.id)}>
            <span className={styles.type} data-type={v.type} aria-hidden="true" />
            <span className={styles.refName}>{v.name}</span>
            <span className={styles.refMeta}>{v.note}</span>
          </button>
        </li>)}</ul>
        : <p className={styles.inspectorNote}>{t.allUsed}</p>}
    </Disclosure>}
    <p className={styles.inspectorNote}>{t.pick}</p>
  </div>
}

function ProjectVariableHint({ project, workspaceId, name }: { project: Readonly<Project>; workspaceId: string; name: string }) {
  const { values } = useHmiProjectVariables(workspaceId, project, true)
  const binding = values.get(name)
  return binding ? <p className={styles.inspectorNote}>项目变量 · {hmiProjectValueHint(binding)}</p> : null
}

/** Right-hand inspector while the variable table is open: details of the selected variable and where it is used. */
export function VariableInspector({ useWorkbench, useVariable, selectVariable, mutate, locate }: VariableViewProps) {
  const project = useWorkbench(s => s.project)
  const workspaceId = useWorkbench(s => s.workspaceId)
  const selected = useVariable(s => s)
  if (!project) return null
  const references = buildVariableReferences(project)
  const variable = project.variables.find(v => v.id === selected)
  if (!variable) {
    return <Overview variables={project.variables} referenced={new Set(references.map(r => r.variableId))} native={project.nativeSource === 'mcgs-pro'} select={selectVariable} />
  }
  const refs = references.filter(r => r.variableId === variable.id)
  const pages = new Map<string, VariableReference[]>()
  for (const ref of refs) pages.set(ref.pageId, [...(pages.get(ref.pageId) ?? []), ref])
  const kindOf = (ref: VariableReference) =>
    project.pages.find(p => p.id === ref.pageId)?.controls.find(c => c.id === ref.controlId)?.kind
  const native = project.nativeSource === 'mcgs-pro'
  const edit = (key: EditableKey, value: string) => mutate(p => applyVariableEdit(p, variable.id, key, value))

  return <div className={styles.inspector} key={variable.id}>
    <div className={styles.inspectorHead}>
      <div className={styles.identity}>
        <strong title={variable.name}>{variable.name}</strong>
        <KitButton className={styles.iconButton} aria-label={t.copyName} title={t.copyName}
          onClick={() => { void navigator.clipboard?.writeText(variable.name).catch(() => {}) }}>
          <IconCopyOutlineRegular size={14} />
        </KitButton>
      </div>
      <span>
        <span className={styles.type} data-type={variable.type}>{t[variable.type]}</span>
        {refs.length ? t.usedBy(refs.length) : native ? '' : t.notUsed}
      </span>
    </div>

    <ProjectVariableHint project={project} workspaceId={workspaceId} name={variable.name} />

    {native ? <Disclosure title={t.general} defaultExpanded>
      {([[t.initial, String(variable.initial)], [t.note, variable.note], [t.address, variable.address], [t.plcType, variable.plcType]] as const)
        .map(([label, value]) => <div key={label} className={styles.field}><span>{label}</span><span className={styles.readonly}>{value || '—'}</span></div>)}
      <p className={styles.inspectorNote}>{t.nativeReadonly}</p>
    </Disclosure> : <>
    <Disclosure title={t.general} defaultExpanded>
      <Field label={t.name} value={variable.name} commit={value => edit('name', value)}
        check={value => nameProblem(project.variables, variable.id, value)} />
      <div className={styles.field}>
        <span>{t.type}</span>
        <ToggleButtonGroup label={t.type} value={variable.type}
          options={types.map(type => ({ value: type, label: t[type] }))} onChange={value => edit('type', value)} />
      </div>
      {variable.type === 'switch'
        ? <div className={styles.field}>
          <span>{t.initial}</span>
          <Select label={t.initial} value={String(Number(variable.initial) ? 1 : 0)}
            options={[{ value: '0', label: t.off }, { value: '1', label: t.on }]} onChange={value => edit('initial', value)} />
        </div>
        : <Field label={t.initial} value={String(variable.initial)} mono={variable.type === 'number'}
          commit={value => edit('initial', value)} />}
      <Field label={t.note} value={variable.note} commit={value => edit('note', value)} />
    </Disclosure>

    <Disclosure title={t.plc} defaultExpanded={Boolean(variable.address || variable.plcType)}>
      <Field label={t.address} value={variable.address ?? ''} mono commit={value => edit('address', value)}
        check={value => value.trim().length > 64 ? '最多 64 个字符' : ''} />
      {variable.plcType && <div className={styles.field}>
        <span>{t.plcType}</span>
        <span className={styles.readonly}>{variable.plcType}</span>
      </div>}
    </Disclosure>
    </>}

    <Disclosure title={`${t.references}（${refs.length}）`} defaultExpanded>
      {refs.length ? <>
        {[...pages.values()].map(group => <section key={group[0]!.pageId} className={styles.refGroup}>
          <h4>{group[0]!.pageName}</h4>
          <ul className={styles.refList}>{group.map(ref => {
            const kind = kindOf(ref)
            return <li key={ref.controlId + ref.kind}>
              <button type="button" className={styles.refRow}
                onClick={() => locate({ workspaceId, projectId: project.id }, ref.pageId, ref.controlId)}>
                {kind ? <ControlKindIcon kind={kind} /> : <span />}
                <span className={styles.refName}>{ref.controlName}</span>
                <span className={styles.refKind}>{ref.kind === 'binding' ? t.binding : t.actionVariable}</span>
              </button>
            </li>
          })}</ul>
        </section>)}
        <p className={styles.inspectorNote}>{t.usedHint}</p>
      </> : <p className={styles.inspectorNote}>{native ? t.nativeRefs : t.noRefs}</p>}
    </Disclosure>
  </div>
}

