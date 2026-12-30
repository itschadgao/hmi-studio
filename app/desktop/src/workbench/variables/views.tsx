import { useState, useRef, type ReactNode } from 'react'
import { IconFolderOpenOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular, IconTrashOutlineRegular } from '../../ui-primitives.ts'
import type { Observable, HookProps } from '../../snapshot.ts'
import { TextSearchIndex } from '../../ui/text-search.ts'
import { AlertDialog, DataTable, TextField, Select, KitButton } from '../../ui-kit/index.tsx'
import type { HmiWorkbenchService, WorkbenchState } from '../service.ts'
import { renameReferences, uid, type Project, type Variable } from '../domain/model.ts'
import { buildVariableReferences } from './references.ts'
import { createHmiApi, nativePathFor } from '../api/hmiApi.ts'
import { applyPlcImport, mcgsVariableImport, parsePlcPoints, parsePlcPointsData, planPlcImport, VARIABLE_LIMIT, type PlcPointsImport } from '../domain/plcPoints.ts'
import { createPlcApi, createPlcProjectsApi, type PlcProject, type WorkfileSummary } from '../../plc/api.ts'
import { variableText as t } from '../locale.ts'
import styles from './Variables.module.css'
interface Face {
  hooks: { workbench: Observable<WorkbenchState>; variable: Observable<string> }
  selectVariable(id: string): void
  mutate: HmiWorkbenchService['mutateProject']
  locate: HmiWorkbenchService['locate']
}
export type VariableViewProps = HookProps<Face>
type Props = VariableViewProps
export type EditableKey = 'name' | 'type' | 'initial' | 'note' | 'address'

/** Why a proposed variable name cannot be used, or '' when it can. */
export function nameProblem(variables: readonly Variable[], id: string, raw: string): string {
  const value = raw.trim()
  if (!value) return t.nameEmpty
  return variables.some((x) => x.id !== id && x.name === value) ? t.nameTaken(value) : ''
}

/** Apply one field edit to a variable inside a project draft, keeping references and value types consistent. */
export function applyVariableEdit(p: Project, id: string, key: EditableKey, value: string): void {
  const target = p.variables.find((x) => x.id === id)
  if (!target) return
  if (key === 'name') {
    if (nameProblem(p.variables, id, value)) return
    renameReferences(p, target.name, value.trim())
    target.name = value.trim()
  } else if (key === 'type') {
    target.type = value as Variable['type']
    target.initial = value === 'string' ? String(target.initial) : Number(target.initial) || 0
  } else if (key === 'initial') {
    target.initial = target.type === 'string' ? value : Number(value) || 0
  } else if (key === 'address') {
    target.address = value.trim().slice(0, 64)
  } else target.note = value
}
type PlcChoice = { project: PlcProject & { plc_linked?: boolean }; workfiles: WorkfileSummary[] }

/** PLC projects of the workspace that have point tables, each with its tables. */
async function loadPlcChoices(workspaceId: string): Promise<PlcChoice[]> {
  const { projects } = await createPlcProjectsApi(workspaceId).list()
  const withTables = projects.filter((p) => p.workfiles > 0)
  return Promise.all(withTables.map(async (project) => ({
    project, workfiles: (await createPlcApi(workspaceId, project.id).list()).workfiles,
  })))
}
export function Variables({ useWorkbench, useVariable, selectVariable, mutate }: Props) {
  const project = useWorkbench((s) => s.project),
    selected = useVariable((s) => s)
  const [filter, setFilter] = useState(''),
    [deleting, setDeleting] = useState(''),
    [importing, setImporting] = useState<{
      result?: PlcPointsImport; error?: string; choices?: PlcChoice[] | null
      /** The PLC project the points came from; importing links the HMI project to it. */
      source?: string
      /** Reading a vendor project file instead of a PLC point table. */
      mcgs?: 'pick' | 'reading' | 'read'
    } | null>(null),
    [mcgsPath, setMcgsPath] = useState('')
  const workspaceId = useWorkbench((s) => s.workspaceId)
  const fileInput = useRef<HTMLInputElement>(null)
  const mcgsInput = useRef<HTMLInputElement>(null)
  const [sort, setSort] = useState<{ column: string; direction: 'ascending' | 'descending' }>({
    column: 'name',
    direction: 'ascending',
  })
  if (!project) return null
  const references = buildVariableReferences(project),
    grouped = new Map<string, typeof references>()
  for (const ref of references) grouped.set(ref.variableId, [...(grouped.get(ref.variableId) ?? []), ref])
  const rows = new TextSearchIndex(project.variables, (v) => ({
    fuzzy: [v.name, v.type, String(v.initial), v.note, v.address ?? ''],
  }))
    .search(filter)
    .slice()
    .sort(
      (a, b) =>
        (sort.direction === 'ascending' ? 1 : -1) *
        String(
          sort.column === 'count' ? (grouped.get(a.id)?.length ?? 0) : (a[sort.column as keyof Variable] ?? ''),
        ).localeCompare(
          String(sort.column === 'count' ? (grouped.get(b.id)?.length ?? 0) : (b[sort.column as keyof Variable] ?? '')),
          undefined,
          { numeric: true },
        ),
    )
  const edit = (v: Variable, key: EditableKey, value: string) => {
    if (key === 'name' && nameProblem(project.variables, v.id, value)) return
    mutate((p) => applyVariableEdit(p, v.id, key, value))
  }
  const remove = () => {
    mutate((p) => {
      const v = p.variables.find((v) => v.id === deleting)
      p.variables = p.variables.filter((v) => v.id !== deleting)
      for (const page of p.pages)
        for (const c of page.controls) {
          if (c.binding === deleting || c.binding === v?.name) c.binding = ''
          if (c.action.variable === deleting || c.action.variable === v?.name)
            c.action = { ...c.action, kind: 'none', variable: '' }
        }
    })
    setDeleting('')
  }
  const order = new Map(project.variables.map((v, i) => [v.id, i + 1]))
  // Scripts and animations of an imported MCGS project are not read, so a count of 0 does not mean "unused".
  const native = project.nativeSource === 'mcgs-pro'
  const unused = native ? 0 : project.variables.filter((v) => !grouped.get(v.id)?.length).length
  const add = () =>
    mutate((p) => {
      let n = p.variables.length + 1
      while (p.variables.some((v) => v.name === 'Variable' + n)) n++
      const id = uid()
      p.variables.push({ id, name: 'Variable' + n, type: 'number', initial: 0, note: '' })
      queueMicrotask(() => selectVariable(id))
    })
  const pickPoints = async (file: File | undefined) => {
    if (!file) return
    try {
      setImporting({ result: parsePlcPoints(await file.text()) })
    } catch (error) {
      setImporting({ error: error instanceof Error ? error.message : String(error) })
    }
  }
  const choose = () => {
    setImporting({ choices: null })
    const linked = new Set(project.plcProjects ?? [])
    loadPlcChoices(workspaceId).then(
      (found) => {
        const choices = found.map((c) => ({ ...c, project: { ...c.project, plc_linked: linked.has(c.project.id) } }))
        setImporting((current) => (current && 'choices' in current ? { choices } : current))
      },
      () => setImporting((current) => (current && 'choices' in current ? { choices: [] } : current)),
    )
  }
  const pickWorkfile = async (project: string, name: string) => {
    try {
      setImporting({ result: parsePlcPointsData(await createPlcApi(workspaceId, project).get(name)), source: project })
    } catch (error) {
      setImporting({ error: error instanceof Error ? error.message : String(error) })
    }
  }
  const readMcgs = async (source: string) => {
    setImporting({ mcgs: 'reading' })
    let next: NonNullable<typeof importing>
    try {
      next = { mcgs: 'read', result: mcgsVariableImport(await createHmiApi(workspaceId).readMcgsVariables(source), project) }
    } catch (error) {
      next = { mcgs: 'pick', error: error instanceof Error ? error.message : String(error) }
    }
    setImporting((current) => (current?.mcgs === 'reading' ? next : current))
  }
  const pickMcgs = async (file: File | undefined) => {
    if (!file) return
    const path = await nativePathFor(file)
    if (path) { setMcgsPath(path); await readMcgs(path) }
    else setImporting({ mcgs: 'pick', error: '无法取得文件的完整路径，请直接填写。' })
  }
  const mcgs = importing?.mcgs
  const located = importing?.result?.variables.filter((v) => v.address).length ?? 0
  const plan = importing?.result ? planPlcImport(project, importing.result) : null
  const confirmImport = () => {
    const result = importing?.result
    const source = importing?.source
    if (result) mutate((p) => {
      applyPlcImport(p, result)
      if (source && !p.plcProjects?.includes(source)) p.plcProjects = [...(p.plcProjects ?? []), source]
    })
    setImporting(null)
  }
  const typeOptions = (['number', 'switch', 'string'] as const).map((value) => ({ value, label: t[value] }))
  return (
    <section className={styles.editor}>
      <header className={styles.header}>
        <div className={styles.heading}>
          <h2>{t.title}</h2>
          <span>
            {t.total(project.variables.length)}
            {unused > 0 && ' · ' + t.unused(unused)}
          </span>
        </div>
        <div className={styles.toolbar}>
          <div className={styles.search}>
            <IconSearchOutlineRegular />
            <TextField label={t.filter} placeholder={t.filter} value={filter} onChange={setFilter} />
          </div>
          {!native && <KitButton className={styles.secondaryButton} onClick={choose}>
            <IconFolderOpenOutlineRegular />
            {t.importPlc}
          </KitButton>}
          {/* An imported vendor project already carries its own table, and it must stay as it is. */}
          {!project.nativeSource && <KitButton className={styles.secondaryButton} onClick={() => setImporting({ mcgs: 'pick' })}>
            <IconFolderOpenOutlineRegular />
            {t.importMcgs}
          </KitButton>}
          <input
            ref={mcgsInput}
            type="file"
            accept=".mcp"
            hidden
            aria-label={t.importMcgs}
            onChange={(e) => {
              void pickMcgs(e.currentTarget.files?.[0])
              e.currentTarget.value = ''
            }}
          />
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            aria-label={t.importPlc}
            onChange={(e) => {
              void pickPoints(e.currentTarget.files?.[0])
              e.currentTarget.value = ''
            }}
          />
          {!native && <KitButton className={styles.addButton} onClick={add}>
            <IconPlusOutlineRegular />
            {t.add}
          </KitButton>}
        </div>
      </header>
      <div className={styles.card}>
        <DataTable
          className={styles.table}
          sortDescriptor={sort}
          onSortChange={(value) => setSort({ column: String(value.column), direction: value.direction })}
          ariaLabel={t.title}
          rows={rows}
          rowHeader="name"
          selectedKey={selected}
          onSelectionChange={selectVariable}
          columns={[
            {
              key: 'index',
              label: t.index,
              render: (v: Variable) => <span className={styles.index}>{order.get(v.id)}</span>,
            },
            ...(['name', 'type', 'address', 'initial', 'note'] as const).map((key) => ({
              key,
              label: t[key],
              allowsSorting: true,
              render: (v: Variable) => native ? (
                key === 'type' ? <span className={styles.type} data-type={v.type}>{t[v.type]}</span> : <span>{String(v[key] ?? '') || '—'}</span>
              ) : (
                <Editable
                  value={String(v[key] ?? '')}
                  label={v.name + ' ' + t[key]}
                  kind={key}
                  options={key === 'type' ? typeOptions : undefined}
                  display={
                    key === 'type' ? (
                      <span className={styles.type} data-type={v.type}>
                        {t[v.type]}
                      </span>
                    ) : undefined
                  }
                  commit={(value) => edit(v, key, value)}
                />
              ),
            })),
            {
              key: 'count',
              label: t.count,
              allowsSorting: true,
              render: (v: Variable) => {
                const n = grouped.get(v.id)?.length ?? 0
                return <span className={styles.count} data-zero={n === 0 || undefined}>{n === 0 && native ? '—' : n}</span>
              },
            },
            ...(native ? [] : [{
              key: 'remove',
              label: <span className={styles.hidden}>{t.remove}</span>,
              render: (v: Variable) => (
                <KitButton className={styles.removeButton} aria-label={t.remove + ' ' + v.name} onClick={() => setDeleting(v.id)}>
                  <IconTrashOutlineRegular />
                </KitButton>
              ),
            }]),
          ]}
        />
        {rows.length === 0 && (
          <div className={styles.empty}>
            {project.variables.length === 0 ? (
              <>
                <strong>{t.emptyTitle}</strong>
                {!native && <span>{t.emptyBody}</span>}
                {!native && <KitButton className={styles.addButton} onClick={add}>
                  <IconPlusOutlineRegular />
                  {t.add}
                </KitButton>}
              </>
            ) : (
              <span>{t.noMatch(filter.trim())}</span>
            )}
          </div>
        )}
      </div>
      <footer className={styles.footer}>
        <span>{filter.trim() ? t.shown(rows.length) : ''}</span>
        <span>{native ? t.nativeReadonly : t.hint}</span>
      </footer>
      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting('')
        }}
        title={t.confirm}
        confirmLabel={t.remove}
        cancelLabel={t.cancel}
        onConfirm={remove}
      >
        <p>{t.rebind}</p>
        {grouped.get(deleting)?.map((r) => (
          <p key={r.pageId + r.controlId + r.kind}>
            {r.pageName} / {r.controlName} · {r.kind === 'binding' ? t.binding : t.actionVariable}
          </p>
        ))}
      </AlertDialog>
      <AlertDialog
        open={importing !== null}
        onOpenChange={(open) => {
          if (!open) setImporting(null)
        }}
        title={mcgs ? t.importMcgsTitle : t.importTitle}
        confirmLabel={t.importConfirm}
        cancelLabel={t.cancel}
        {...(plan && !plan.overLimit && importing?.result?.variables.length ? { onConfirm: confirmImport } : {})}
      >
        {mcgs === 'pick' ? (
          <>
            {importing?.error && <p role="alert">{importing.error}</p>}
            <p>{t.importMcgsPath}</p>
            <div className={styles.pathRow}>
              <TextField label={t.importMcgsPath} placeholder={t.importMcgsExample} value={mcgsPath} onChange={setMcgsPath}
                onKeyDown={(e) => { if (e.key === 'Enter' && mcgsPath.trim()) { e.preventDefault(); void readMcgs(mcgsPath.trim()) } }} />
              <KitButton className={styles.secondaryButton} disabled={!mcgsPath.trim()} onClick={() => void readMcgs(mcgsPath.trim())}>
                {t.importMcgsRead}
              </KitButton>
            </div>
            <KitButton className={styles.secondaryButton} onClick={() => mcgsInput.current?.click()}>
              <IconFolderOpenOutlineRegular />
              {t.importFile}
            </KitButton>
          </>
        ) : mcgs === 'reading' ? (
          <p role="status">{t.importMcgsReading}</p>
        ) : importing && 'choices' in importing ? (
          <>
            <p>{t.importChoose}</p>
            {importing.choices === null ? (
              <p role="status">{t.importLoading}</p>
            ) : importing.choices.length === 0 ? (
              <p>{t.importNone}</p>
            ) : (
              <div className={styles.choiceGroups}>
                {importing.choices.map(({ project, workfiles }) => (
                  <section key={project.id} aria-label={project.name}>
                    <h3>{project.name}{project.plc_linked ? <span>{t.importLinked}</span> : null}</h3>
                    <ul className={styles.choices} aria-label={project.name + ' ' + t.importChoose}>
                      {workfiles.map((w) => (
                        <li key={w.filename}>
                          <button type="button" onClick={() => void pickWorkfile(project.id, w.filename)}>
                            <strong>{w.filename.replace(/\.points\.json$/, '')}</strong>
                            <span>{t.importPoints(w.points_count, w.pending_count)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
            <KitButton className={styles.secondaryButton} onClick={() => fileInput.current?.click()}>
              <IconFolderOpenOutlineRegular />
              {t.importFile}
            </KitButton>
          </>
        ) : importing?.error ? (
          <p role="alert">{importing.error}</p>
        ) : plan && importing?.result ? (
          <>
            {importing.result.variables.length === 0 && <p>{mcgs ? t.importMcgsNothing : t.importNothing}</p>}
            {plan.added.length > 0 && <p>{t.importAdded(plan.added.length)}</p>}
            {plan.updated.length > 0 && <p>{t.importUpdated(plan.updated.length)}</p>}
            {mcgs && located > 0 && <p>{t.importMcgsLinked(located)}</p>}
            {plan.overLimit && <p role="alert">{(mcgs ? t.importMcgsOverLimit : t.importOverLimit)(VARIABLE_LIMIT)}</p>}
            {importing.result.skipped.length > 0 && (
              <>
                <p>{(mcgs ? t.importMcgsSkipped : t.importSkipped)(importing.result.skipped.length)}</p>
                <ul className={styles.skipped}>
                  {importing.result.skipped.slice(0, 8).map((s, i) => (
                    <li key={i}>
                      {s.label} · {s.reason}
                    </li>
                  ))}
                  {importing.result.skipped.length > 8 && <li>{t.importMore(importing.result.skipped.length - 8)}</li>}
                </ul>
              </>
            )}
          </>
        ) : null}
        <p className={styles.importHint}>{mcgs ? t.importMcgsHint : t.importHint}</p>
      </AlertDialog>
    </section>
  )
}
function Editable({
  value,
  label,
  commit,
  options,
  kind,
  display,
}: {
  value: string
  label: string
  commit(value: string): void
  options?: { value: string; label: string }[] | undefined
  kind?: string
  display?: ReactNode
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  const move = (element: HTMLElement, back = false) => {
    const table = element.closest('table')
    const current = element.closest('td')
    if (!table || !current) return
    const cells = Array.from(table.querySelectorAll('td')).filter((cell) =>
      cell.querySelector('[data-editable]'),
    )
    const next = cells[cells.indexOf(current) + (back ? -1 : 1)]
    next?.querySelector<HTMLElement>('[data-editable]')?.focus()
  }
  return (
    <div
      data-editable
      tabIndex={0}
      aria-label={label}
      className={styles.cell}
      data-kind={kind}
      data-editing={draft !== null || undefined}
      onFocus={(e) => {
        if (e.target === e.currentTarget) {
          cancelled.current = false
          setDraft(value)
        }
      }}
      onDoubleClick={() => setDraft(value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          cancelled.current = true
          setDraft(null)
        } else if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault()
          e.stopPropagation()
          if (draft !== null) commit(draft)
          cancelled.current = true
          setDraft(null)
          move(e.currentTarget, e.shiftKey)
        }
      }}
    >
      {draft === null ? (
        display ?? (
          <span className={styles.value} data-empty={!value || undefined}>
            {(options?.find((o) => o.value === value)?.label ?? value) || '—'}
          </span>
        )
      ) : options ? (
        <Select
          label={label}
          value={draft}
          onChange={(v) => {
            commit(v)
            setDraft(null)
          }}
          options={options}
        />
      ) : (
        <TextField
          autoFocus
          label={label}
          value={draft}
          onChange={setDraft}
          onBlur={() => {
            if (draft !== null && !cancelled.current) commit(draft)
            setDraft(null)
          }}
        />
      )}
    </div>
  )
}
/** Every use of the variables in scope: those of the selected controls or table row, or the whole project when nothing is selected. */
export function References({ useWorkbench, useVariable, locate }: Props) {
  const state = useWorkbench((s) => s),
    variable = useVariable((s) => s)
  const project = state.project
  if (!project) return null
  const all = buildVariableReferences(project)
  const inTable = state.editor.key === 'variables'
  const picked = inTable && project.variables.some((v) => v.id === variable)
  const scoped = inTable ? picked : state.selectedIds.length > 0
  const wanted = new Set(
    picked ? [variable] : all.filter((r) => state.selectedIds.includes(r.controlId)).map((r) => r.variableId),
  )
  const groups = new Map<string, typeof all[number][]>()
  for (const ref of all) {
    if (scoped && !wanted.has(ref.variableId)) continue
    groups.set(ref.variableId, [...(groups.get(ref.variableId) ?? []), ref])
  }
  if (!groups.size) return <p className={styles.referencesEmpty}>{!scoped ? t.refsNone : inTable ? t.notUsed : t.refsControlNone}</p>
  const scope = { workspaceId: state.workspaceId, projectId: project.id }
  return (
    <div className={styles.references}>
      <p>{!scoped ? t.refsAll(groups.size) : inTable ? t.refsVariable : t.refsControl}</p>
      {[...groups].map(([id, refs]) => {
        const name = project.variables.find((v) => v.id === id)?.name ?? id
        return (
          <section key={id} aria-label={name}>
            <h4>
              <span title={name}>{name}</span>
              <small>{t.usedBy(refs.length)}</small>
            </h4>
            <ul>
              {refs.map((r) => (
                <li key={r.controlId + r.kind}>
                  <button
                    type="button"
                    aria-current={(!inTable && state.selectedIds.includes(r.controlId)) || undefined}
                    onClick={() => locate(scope, r.pageId, r.controlId)}
                  >
                    <span>
                      {r.pageName} / {r.controlName}
                    </span>
                    <small>{r.kind === 'binding' ? t.binding : t.actionVariable}</small>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
export function variableViewBindings(service: HmiWorkbenchService): Face {
  let selected = ''
  const listeners = new Set<() => void>()
  return {
    hooks: {
      workbench: service,
      variable: {
        getSnapshot: () => selected,
        subscribe: (fn) => {
          listeners.add(fn)
          return () => {
            listeners.delete(fn)
          }
        },
      },
    },
    selectVariable: (id) => {
      selected = id
      listeners.forEach((fn) => fn())
    },
    mutate: service.mutateProject,
    locate: service.locate,
  }
}

export function registerVariableViews(service: HmiWorkbenchService): () => void {
  const disposers = [
    service.registerTreeItem({
      id: 'hmi.variables', section: 'data', title: t.title, icon: 'variables',
      badge: { getSnapshot: () => service.getSnapshot().project?.variables.length, subscribe: service.subscribe },
      open: { editor: 'variables', documentId: 'project', title: t.title },
    }),
    service.registerView({ slot: 'hmi.workbench.editor', key: 'variables', title: t.title, icon: 'variables', order: 20 }),
    service.registerView({ slot: 'hmi.workbench.panel', key: 'references', title: t.references, icon: 'reference', order: 30 }),
  ]
  return () => disposers.reverse().forEach(dispose => dispose())
}
