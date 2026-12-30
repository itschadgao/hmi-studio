import { useState, type ReactNode } from 'react'
import { ColorField, Disclosure, KitButton, NumberField, Select, Tabs, TextField, ToggleButtonGroup, VariablePicker } from '../../ui-kit/index.tsx'
import { IconChevronUpOutlineRegular, IconChevronDownOutlineRegular, IconCopyOutlineRegular, IconTrashOutlineRegular } from '../../ui-primitives.ts'
import { controlKindLabel, type Action, type Control, type Page, type Project } from '../domain/model.ts'
import type { NativeImportInfo } from '../domain/live.ts'
import type { ProjectVariableChoices } from '../variables/linkVariable.ts'
import { fieldCompatibility } from '../platformCapabilities.ts'
import { inspectorText as t } from '../locale.ts'
import { CanvasIcon, ControlKindIcon } from './icons.tsx'
import { ResolutionSelect } from './ResolutionSelect.tsx'
import styles from './Workbench.module.css'
import inspectorStyles from './PropertyInspector.module.css'

export interface PropertyInspectorProps {
  readonly project: Project
  readonly page: Page | undefined
  readonly selected: Control | undefined
  readonly selectedControls?: readonly Control[]
  readonly importedNative: boolean
  readonly isWeintek: boolean
  readonly fromTemplate: boolean
  readonly importInfo: NativeImportInfo | null
  readonly preview: boolean
  readonly onUpdatePage: (patch: Partial<Pick<Page, 'name' | 'background'>>) => void
  readonly onResizeScreen?: (size: Project['screen']) => void
  readonly onUpdateControl: (id: string, mutate: (c: Control) => void) => void
  readonly onUpdateSelection?: (ids: readonly string[], mutate: (c: Control) => void) => void
  readonly onDuplicateControl: (id: string) => void
  readonly onRemoveControl: (id: string) => void
  readonly onLayerControl: (id: string, dir: 1 | -1) => void
  readonly onSnapshot: () => void
  /** Variables of the project's variable centre; picking one the screen lacks adds and links it. */
  readonly projectVariables?: ProjectVariableChoices
}

function SavedGroup({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const key = 'hmi-studio:inspector:' + id
  const [expanded, setExpanded] = useState(() => {
    try { return localStorage.getItem(key) !== 'closed' } catch { return true }
  })
  return <Disclosure title={title} expanded={expanded} onExpandedChange={value => {
    setExpanded(value)
    try { localStorage.setItem(key, value ? 'open' : 'closed') } catch { /* Preferences can be read-only. */ }
  }}>{children}</Disclosure>
}

function CommitText({ label, value, commit, disabled, mixed }: { label: string; value: string; commit(value: string): void; disabled: boolean; mixed?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  return <div className={inspectorStyles.textField}>
    <span>{label}</span>
    <TextField label={label} value={draft ?? (mixed ? '' : value)} disabled={disabled}
      {...(mixed ? { placeholder: '—' } : {})}
      onChange={setDraft} onBlur={() => { if (draft !== null && draft !== value) commit(draft); setDraft(null) }} />
  </div>
}

const geometry = [
  { field: 'x', label: 'X' }, { field: 'y', label: 'Y' },
  { field: 'w', label: 'W' }, { field: 'h', label: 'H' },
] as const
const typographyKinds = new Set<Control['kind']>(['label', 'button', 'numeric-display', 'numeric-input', 'status'])
const bindingKinds = new Set<Control['kind']>(['numeric-display', 'numeric-input', 'status'])
const alignments = [{ value: 'left', label: t.alignLeft }, { value: 'center', label: t.alignCenter }, { value: 'right', label: t.alignRight }]

export function PropertyInspector(props: PropertyInspectorProps) {
  const { project, page, selected, importInfo, importedNative, fromTemplate, preview } = props
  const controls = props.selectedControls?.length ? props.selectedControls : selected ? [selected] : []
  const identity = controls.map(control => control.id).join(':')
  const first = controls[0]
  const multi = controls.length > 1
  const [ratioLocked, lockRatio] = useState(false)
  const [tab, setTab] = useState('properties')
  const editable = (field: keyof Control): boolean => !preview && controls.every(control =>
    !importedNative || fromTemplate || !!importInfo?.controls?.[control.id]?.fields.includes(field))
  const update = (mutate: (control: Control) => void): void => {
    if (props.onUpdateSelection) props.onUpdateSelection(controls.map(control => control.id), mutate)
    else if (first) { props.onSnapshot(); props.onUpdateControl(first.id, mutate) }
  }
  const change = <K extends keyof Control>(key: K, value: Control[K]): void => {
    if (editable(key)) update(control => { control[key] = value })
  }
  const mixed = <K extends keyof Control>(key: K): boolean => !!first && controls.some(control => control[key] !== first[key])
  const hint = (field: keyof Control) => {
    const message = fieldCompatibility(project, controls, field)
    return message ? <small className={styles.compatibilityHint}>{message}</small> : null
  }
  const color = (field: 'fill' | 'border' | 'textColor', label: string) => first && <div className={styles.inspectorField}>
    <span>{label}{mixed(field) ? ' · —' : ''}</span>
    {(field === 'fill' && first.noFill) || (field === 'border' && first.noBorder) ? <span className={styles.fieldLabel}>{t.noColour}</span>
      : <ColorField label={label} value={first[field]} disabled={!editable(field)} onChange={value => change(field, value)}
      projectColors={Array.from(new Set([page?.background ?? first.fill, ...controls.flatMap(control => [control.fill, control.textColor])])).slice(0, 12)} />}
    {hint(field)}
  </div>
  const updateGeometry = (field: typeof geometry[number]['field'], raw: number): void => {
    if (!editable(field) || !Number.isFinite(raw)) return
    update(control => {
      const value = Math.round(raw)
      const size = page?.screen ?? project.screen
      if (field === 'x') control.x = Math.max(0, Math.min(size.width - control.w, value))
      if (field === 'y') control.y = Math.max(0, Math.min(size.height - control.h, value))
      if (field === 'w' || field === 'h') {
        const maxW = size.width - control.x
        const maxH = size.height - control.y
        const lock = ratioLocked && editable(field === 'w' ? 'h' : 'w')
        if (lock) {
          const scale = Math.min(maxW / control.w, maxH / control.h, value / control[field])
          control.w = Math.max(2, Math.round(control.w * scale))
          control.h = Math.max(2, Math.round(control.h * scale))
        } else control[field] = Math.max(2, Math.min(field === 'w' ? maxW : maxH, value))
      }
    })
  }
  const canBind = !!first && controls.every(control => bindingKinds.has(control.kind))
  const hasAction = !!first && controls.every(control => control.kind === 'button')
  const hasTypography = !!first && controls.every(control => typographyKinds.has(control.kind))
  const bindingType = controls.every(control => control.kind === 'status') ? 'switch'
    : controls.every(control => control.kind !== 'status') ? 'number' : undefined
  const shared = props.projectVariables
  const inCenter = new Map(shared?.linked)
  const own = project.variables.map(variable => {
    const name = inCenter.get(variable.name)
    return { id: variable.name, name: name && name !== variable.name ? `${variable.name}（${name}）` : variable.name, type: variable.type,
      section: name ? t.projectVariables : shared ? t.screenVariables : undefined }
  })
  const values = [
    ...own.filter(item => item.section === t.projectVariables),
    ...(shared?.available ?? []).map(item => ({ ...item, section: t.projectVariables })),
    ...own.filter(item => item.section !== t.projectVariables),
  ]
  // A screen variable is used directly; a project variable is added to the screen in the same undo step.
  const pickVariable = (value: string, assign: (control: Control, name: string) => void): void => {
    if (shared?.available.some(item => item.id === value)) {
      const ids = new Set(controls.map(control => control.id))
      void shared.link(value, (draft, name) => {
        for (const item of draft.pages.find(candidate => candidate.id === page?.id)?.controls ?? []) if (ids.has(item.id)) assign(item, name)
      })
    } else update(control => assign(control, value))
  }
  const variableHint = shared && (shared.busy || shared.message) &&
    <small className={styles.compatibilityHint} role="status">{shared.busy ? t.linkingVariable : shared.message}</small>
  const updateAction = (transform: (action: Action) => Action): void => {
    if (editable('action')) update(control => { control.action = transform(control.action) })
  }

  const general = first && <>
    <SavedGroup id="general" title={t.general}>
      <CommitText key={identity + ':name'} label={t.controlName} value={first.name} commit={value => {
        if (value.trim()) change('name', value.trim())
      }} disabled={!editable('name') || multi} />
    </SavedGroup>
    <SavedGroup id="geometry" title={t.geometry}>
      <div className={inspectorStyles.geometry}>{geometry.map(({ field, label }) => <div key={field} className={field === 'w' ? inspectorStyles.width : field === 'h' ? inspectorStyles.height : undefined}>
        <NumberField key={field} label={label} value={first[field]} mixed={mixed(field)}
          disabled={!editable(field)} min={field === 'x' || field === 'y' ? 0 : 2} unit="px"
          onChange={value => updateGeometry(field, value)} /></div>)}
      <KitButton className={inspectorStyles.ratio} aria-label={t.lockRatio} title={t.lockRatio} onClick={() => lockRatio(value => !value)} aria-pressed={ratioLocked} disabled={preview}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d={ratioLocked ? "M8 10V6a4 4 0 0 1 8 0v4" : "M8 10V6a4 4 0 0 1 8 0"}/></svg></KitButton></div>
    </SavedGroup>
    <SavedGroup id="appearance" title={t.appearance}>
      {color('fill', t.fill)}{color('border', t.border)}{hasTypography && color('textColor', t.textColor)}
    </SavedGroup>
    {hasTypography && <SavedGroup id="text" title={t.typography}>
      {controls.every(control => control.kind === 'label' || control.kind === 'button') &&
        <CommitText key={identity + ':text'} label={t.displayText} value={first.text} mixed={mixed('text')}
          disabled={!editable('text')} commit={value => change('text', value)} />}
      <NumberField label={t.fontSize} value={first.fontSize} mixed={mixed('fontSize')} disabled={!editable('fontSize')}
        min={10} max={96} onChange={value => change('fontSize', Math.max(10, Math.min(96, Math.round(value))))} />
      {hint('fontSize')}
      <ToggleButtonGroup label={t.alignment} value={mixed('align') ? '' : first.align} options={alignments.map(item => ({ ...item, icon: <CanvasIcon name={item.value} /> }))} disabled={!editable('align')}
        onChange={value => change('align', value as Control['align'])} />
      {hint('align')}
    </SavedGroup>}
  </>
  const bindings = first && <>
    {canBind && <SavedGroup id="bindings" title={t.bindings}>
      <div className={inspectorStyles.textField}><span>{t.boundVariable}</span>
        <VariablePicker label={t.boundVariable} value={mixed('binding') ? '' : first.binding}
          variables={values} {...(bindingType ? { type: bindingType } : {})} emptyText={t.noProjectVariables}
          disabled={!editable('binding') || bindingType === undefined || shared?.busy}
          onChange={value => { if (editable('binding')) pickVariable(value, (control, name) => { control.binding = name }) }} /></div>
      {variableHint}
      {controls.every(control => control.kind !== 'status') && <>
        <CommitText key={identity + ':unit'} label={t.unit} value={first.unit} mixed={mixed('unit')}
          disabled={!editable('unit')} commit={value => change('unit', value)} />
        <NumberField label={t.decimals} value={first.decimals} mixed={mixed('decimals')}
          disabled={!editable('decimals')} min={0} max={6} onChange={value => change('decimals', Math.max(0, Math.min(6, Math.round(value))))} />
      </>}
      {controls.every(control => control.kind === 'numeric-input') && <div className={styles.geomGrid}>
        <NumberField label={t.minimum} value={first.minimum} mixed={mixed('minimum')} disabled={!editable('minimum')}
          onChange={value => change('minimum', value)} />
        <NumberField label={t.maximum} value={first.maximum} mixed={mixed('maximum')} disabled={!editable('maximum')}
          onChange={value => change('maximum', value)} />
      </div>}
    </SavedGroup>}
    {hasAction && <SavedGroup id="actions" title={t.actions}>
      <Select label={t.actionType} value={controls.some(control => control.action.kind !== first.action.kind) ? '' : first.action.kind}
        disabled={!editable('action')} options={[
          { value: 'none', label: t.noAction }, { value: 'navigate', label: t.navigate }, { value: 'set', label: t.assign },
        ]} onChange={value => updateAction(action => ({ ...action, kind: value as Action['kind'],
          pageId: value === 'navigate' ? action.pageId || project.pages[0]?.id || '' : action.pageId }))} />
      {controls.every(control => control.action.kind === 'navigate') && <Select label={t.targetPage}
        value={first.action.pageId} options={project.pages.map(item => ({ value: item.id, label: item.name }))}
        disabled={!editable('action')} onChange={value => updateAction(action => ({ ...action, pageId: value }))} />}
      {controls.every(control => control.action.kind === 'set') && <>
        <div className={inspectorStyles.textField}><span>{t.actionVariable}</span>
          <VariablePicker label={t.actionVariable} value={first.action.variable} emptyText={t.noProjectVariables}
            variables={values.filter(variable => variable.type !== 'string')} disabled={!editable('action') || shared?.busy}
            onChange={value => { if (editable('action')) pickVariable(value, (control, name) => { control.action = { ...control.action, variable: name } }) }} /></div>
        {variableHint}
        <NumberField label={t.actionValue} value={first.action.value} disabled={!editable('action')}
          onChange={value => updateAction(action => ({ ...action, value }))} />
      </>}
    </SavedGroup>}
    {!canBind && !hasAction && <p className={styles.panelEmpty}>{t.noBindings}</p>}
  </>

  return <aside className={styles.rightPanel} data-testid="hmi-property-inspector">
    <div className={styles.panelHeading}>
      <div className={styles.inspectorIdentity}>
        {first && <ControlKindIcon kind={first.kind} />}
        <span>{multi ? controls.length + ' ' + t.selected : first ? first.name : t.pageProperties}</span>
      </div>

    </div>
    {first && !multi && <div className={inspectorStyles.identity}>
      <small>{controlKindLabel(first.kind)}</small>
      <code title={first.id}>{first.id}</code>
      <KitButton className={styles.ghostIcon} aria-label={t.copyId} onClick={() => { void navigator.clipboard?.writeText(first.id).catch(() => {}) }}>
        <IconCopyOutlineRegular size={14} />
      </KitButton>
    </div>}
    {(preview || importedNative) && <p className={styles.inspectorReadonlyReason}>{preview ? t.previewOnly : t.nativeRestriction}</p>}
    {!first && page && <div className={styles.inspectorFields}>
      <CommitText key={page.id} label={t.pageName} value={page.name} disabled={preview || importedNative}
        commit={name => { props.onSnapshot(); props.onUpdatePage({ name }) }} />
      <div className={inspectorStyles.textField}>
        <span>{t.background}</span>
        <ColorField label={t.background} value={page.background} disabled={preview || importedNative}
          onChange={background => { props.onSnapshot(); props.onUpdatePage({ background }) }} />
      </div>
      {!preview && !project.nativeSource && props.onResizeScreen
        ? <div className={inspectorStyles.textField}>
          <span>{t.resolution}</span>
          <ResolutionSelect screen={project.screen} onChange={props.onResizeScreen} />
        </div>
        : <div className={styles.fieldLabel}>{page.screen ? t.windowSize : t.resolution} {(page.screen ?? project.screen).width} × {(page.screen ?? project.screen).height}</div>}
    </div>}
    {first && <Tabs items={[
      { key: 'properties', label: t.properties, content: general },
      { key: 'bindings', label: t.bindingActions, content: bindings },
    ]} selectedKey={tab} onSelectionChange={setTab} />}
    {first && !multi && !importedNative && <div className={styles.inspectorTools}>
      <KitButton className={styles.ghostIcon} disabled={preview} aria-label={t.up} onClick={() => props.onLayerControl(first.id, 1)}><IconChevronUpOutlineRegular size={16} /></KitButton>
      <KitButton className={styles.ghostIcon} disabled={preview} aria-label={t.down} onClick={() => props.onLayerControl(first.id, -1)}><IconChevronDownOutlineRegular size={16} /></KitButton>
      <KitButton className={styles.ghostIcon} disabled={preview} aria-label={t.duplicate} onClick={() => props.onDuplicateControl(first.id)}><IconCopyOutlineRegular size={16} /></KitButton>
      <KitButton className={styles.ghostIcon} disabled={preview} aria-label={t.remove} onClick={() => props.onRemoveControl(first.id)}><IconTrashOutlineRegular size={16} /></KitButton>
    </div>}
  </aside>
}
