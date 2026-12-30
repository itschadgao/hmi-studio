import type { HmiCommand, HmiCommandContext } from '../commands.ts'
import { CommandContextMenu, type CommandUiAccess, type MenuTarget } from '../commandUi.tsx'
import type { IconView } from './WorkbenchIcon.tsx'
import { hmiText } from '../locale.ts'
import { Menu, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconPlusOutlineRegular } from '../../ui-primitives.ts'
import { CanvasIcon, ControlKindIcon } from './icons.tsx'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { kinds, type Control, type Kind, type Page, type Project } from '../domain/model.ts'
import { useCanvasViewport, zoomPresets } from '../hooks/useCanvasViewport.ts'
import { hmiProjectValueHint, type HmiProjectValue } from '../variables/projectSimulation.ts'
import styles from './Workbench.module.css'

export interface CanvasEditorProps {
  readonly registerCommand?: (command: HmiCommand) => () => void
  readonly runCommand?: (id: string, context?: HmiCommandContext) => unknown
  readonly commandAccess?: CommandUiAccess
  readonly iconView?: IconView
  readonly shellToolbar?: boolean
  readonly publishZoom?: (percent: number, fit: boolean) => void
  readonly onUndo?: () => void
  readonly onRedo?: () => void
  readonly canUndo?: boolean
  readonly canRedo?: boolean
  readonly project: Project
  readonly page: Page | undefined
  readonly selectedId: string
  readonly selectedIds?: readonly string[]
  readonly showPageTabs?: boolean
  readonly importedNative: boolean
  readonly isWeintek: boolean
  readonly fromTemplate: boolean
  readonly preview: boolean
  /** Controls a draft adds or changes, outlined while previewing it; `focusId` is the one located from the change list. */
  readonly highlightIds?: ReadonlySet<string>
  readonly focusId?: string
  readonly grid: boolean
  readonly snap: boolean
  readonly values: Record<string, number | string>
  readonly projectValues?: ReadonlyMap<string, HmiProjectValue>
  readonly projectValuesError?: string
  readonly resolution: { width: number; height: number }
  readonly dragActiveRef: { current: boolean }
  readonly onFinishDrag?: () => void
  readonly onSelectPage: (pageId: string) => void
  readonly onSelectControl: (controlId: string) => void
  readonly onSelectControls?: (ids: readonly string[]) => void
  readonly onAddPage: () => void
  readonly onCopyPage: () => void
  readonly onRemovePage: () => void
  readonly onAddControl: (kind: Kind) => void
  readonly onMutateControl: (id: string, mutate: (c: Control) => void) => void
  readonly onMutatePage: (mutate: (page: Page) => void) => void
  readonly onSnapshot: () => void
  readonly onToggleGrid: () => void
  readonly onToggleSnap: () => void
  readonly onResetValues: () => void
  readonly onTriggerValueChange: (name: string, val: number | string) => void
}

export function CanvasEditor({
  registerCommand, runCommand, commandAccess, iconView, shellToolbar = false, publishZoom, onUndo, onRedo, canUndo, canRedo,
  project,
  page,
  selectedId, selectedIds, showPageTabs = true,
  importedNative,
  isWeintek,
  fromTemplate,
  preview,
  highlightIds, focusId,
  grid,
  snap,
  values,
  projectValues,
  projectValuesError,
  resolution,
  dragActiveRef,
  onFinishDrag,
  onSelectPage,
  onSelectControl, onSelectControls,
  onAddControl,
  onMutateControl,
  onMutatePage,
  onSnapshot,
  onToggleGrid,
  onToggleSnap,
  onResetValues,
  onTriggerValueChange,
}: CanvasEditorProps) {
  const [popup, setPopup] = useState<'pages' | 'zoom' | null>(null)
  const clipboard = useRef<Control[]>([])
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const command = (action: string, context?: HmiCommandContext): void => {
    setMenu(null)
    if (preview || importedNative || !page) return
    const target = context?.controlId
    if (context?.pageId && context.pageId !== page.id) return
    const ids = target && !selection.includes(target) ? [target] : selection.length ? selection : [selectedId]
    if (action === 'copy') { clipboard.current = structuredClone(page.controls.filter(c => ids.includes(c.id))); return }
    if (action === 'undo') { onUndo?.(); return }
    if (action === 'redo') { onRedo?.(); return }
    if (action === 'paste' && !clipboard.current.length) return
    if (action === 'paste' && (clipboard.current.length + page.controls.length > 300 ||
      clipboard.current.some(c => c.w > resolution.width || c.h > resolution.height ||
        (c.binding && !project.variables.some(v => v.name === c.binding)) ||
        (c.action.kind === 'set' && !project.variables.some(v => v.name === c.action.variable)) ||
        (c.action.kind === 'navigate' && !project.pages.some(p => p.id === c.action.pageId))))) return
    if (action !== 'paste' && !page.controls.some(c => ids.includes(c.id))) return
    const copies = action === 'paste' ? structuredClone(clipboard.current).map(c => ({ ...c, id: crypto.randomUUID(),
      x: Math.min(resolution.width - c.w, c.x + 16), y: Math.min(resolution.height - c.h, c.y + 16) })) : []
    onSnapshot()
    onMutatePage(draft => {
      if (action === 'paste') draft.controls.push(...copies)
      else if (action === 'delete') draft.controls = draft.controls.filter(c => !ids.includes(c.id))
      else for (const c of draft.controls.filter(c => ids.includes(c.id))) {
        const [direction, amount] = action.split(':')
        const step = Number(amount) || 1
        if (direction === 'ArrowLeft') c.x = Math.max(0, c.x - step)
        if (direction === 'ArrowRight') c.x = Math.min(resolution.width-c.w, c.x+step)
        if (direction === 'ArrowUp') c.y = Math.max(0, c.y - step)
        if (direction === 'ArrowDown') c.y = Math.min(resolution.height-c.h, c.y+step)
      }
    })
    if (action === 'paste' || action === 'delete') setSelection(copies.map(c => c.id))
  }
  const boxSelected = useRef(false)
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [localSelection, setLocalSelection] = useState<readonly string[]>([])
  const selection = selectedIds ?? localSelection
  const setSelection = (ids: readonly string[]): void => {
    if (onSelectControls) onSelectControls(ids)
    else { setLocalSelection(ids); onSelectControl(ids[0] ?? '') }
  }
  useEffect(() => { if (!onSelectControls) setLocalSelection([]) }, [page?.id, onSelectControls])
  useEffect(() => {
    if (!onSelectControls) setLocalSelection(current => selectedId && current.includes(selectedId) ? current : selectedId ? [selectedId] : [])
  }, [selectedId, onSelectControls])
  const selectControl = (id: string, additive = false): void => {
    setSelection(additive ? selection.includes(id) ? selection.filter(item => item !== id) : [...selection, id] : [id])
  }
  const arrange = (mode: 'left' | 'right' | 'center' | 'top' | 'bottom' | 'middle' | 'horizontal' | 'vertical'): void => {
    const items = page?.controls.filter(item => selection.includes(item.id)) ?? []
    if (preview || importedNative || items.length < 2) return
    const horizontal = mode === 'horizontal'
    const ordered = [...items].sort((a, b) => horizontal ? a.x - b.x : a.y - b.y)
    const first = ordered[0]!
    const last = ordered[ordered.length - 1]!
    const start = horizontal ? first.x : first.y
    const end = horizontal ? last.x + last.w : last.y + last.h
    const gap = (end - start - items.reduce((total, item) => total + (horizontal ? item.w : item.h), 0)) / (items.length - 1)
    let position = start
    onSnapshot()
    onMutatePage(draft => {
    for (const item of ordered) {
      const next = position
      const control = draft.controls.find(value => value.id === item.id)!
      {
        if (mode === 'left') control.x = Math.min(...items.map(value => value.x))
        else if (mode === 'right') control.x = Math.max(...items.map(value => value.x + value.w)) - control.w
        else if (mode === 'center') control.x = (Math.min(...items.map(value => value.x)) + Math.max(...items.map(value => value.x + value.w)) - control.w) / 2
        else if (mode === 'bottom') control.y = Math.max(...items.map(value => value.y + value.h)) - control.h
        else if (mode === 'middle') control.y = (Math.min(...items.map(value => value.y)) + Math.max(...items.map(value => value.y + value.h)) - control.h) / 2
        else if (mode === 'top') control.y = Math.min(...items.map(value => value.y))
        else if (horizontal) control.x = Math.round(next)
        else control.y = Math.round(next)
        control.x = Math.round(control.x)
        control.y = Math.round(control.y)
      }
      position += (horizontal ? item.w : item.h) + gap
    }
    })
  }
  const areaRef = useRef<HTMLDivElement | null>(null)
  const vp = useCanvasViewport(areaRef, resolution)
  const dispatch = (id: string, fallback: () => void): void => { if (runCommand) runCommand(id); else fallback() }
  const addControl = (kind: Kind): void => dispatch('hmi.insert.' + kind, () => onAddControl(kind))
  const titles = hmiText.commands
  const cats = hmiText.categories
  const editable = () => !preview && !importedNative && Boolean(page)
  const focused = () => Boolean(areaRef.current?.contains(document.activeElement))
  const entries: HmiCommand[] = [
    ...kinds.map(item => ({ id: 'hmi.insert.' + item.kind, title: titles.insert + ' · ' + item.label, category: cats.screen, icon: 'plus',
      when: () => editable() && (!isWeintek || fromTemplate),
      run: () => onAddControl(item.kind) })),
    ...(['left', 'center', 'right', 'top', 'middle', 'bottom', 'horizontal', 'vertical'] as const).map((mode, index) => ({
      id: 'hmi.arrange.' + mode, title: titles[mode], category: cats.edit, icon: 'align-' + mode, contexts: ['control'] as const,
      when: () => editable() && selection.length >= (index > 5 ? 3 : 2), run: () => arrange(mode) })),
    { id: 'hmi.copy', title: titles.clipboardCopy, category: cats.edit, icon: 'copy', shortcut: 'Ctrl+C',
      when: () => editable() && focused() && Boolean(selection.length || selectedId), run: () => command('copy') },
    { id: 'hmi.paste', title: titles.paste, category: cats.edit, icon: 'copy', shortcut: 'Ctrl+V',
      when: () => editable() && focused() && clipboard.current.length > 0, run: () => command('paste') },
    { id: 'hmi.zoom.out', title: titles.zoomOut, category: cats.view, icon: 'minus', shortcut: 'Ctrl+-', run: () => vp.zoomStep(-1) },
    { id: 'hmi.zoom.in', title: titles.zoomIn, category: cats.view, icon: 'plus', shortcut: 'Ctrl+=', run: () => vp.zoomStep(1) },
    { id: 'hmi.zoom.fit', title: titles.zoomFit, category: cats.view, icon: 'zoom', shortcut: 'Ctrl+0', contexts: ['canvas'], run: () => vp.fitCanvas() },
    { id: 'hmi.reset-simulation', title: titles.resetValues, category: cats.project, icon: 'redo', when: () => preview, run: onResetValues },
    ...zoomPresets.map(percent => ({ id: 'hmi.zoom.' + percent, title: percent + '%', category: cats.view, icon: 'zoom', run: () => vp.zoomTo(percent / 100) })),
    { id: 'hmi.pan', title: titles.pan, category: cats.view, icon: 'inspect', shortcut: 'Space', when: focused,
      run: () => vp.handleKeyDown(new KeyboardEvent('keydown', { key: ' ', code: 'Space' })) },
    ...(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] as const).flatMap(key => [1, 10].map(step => ({
      id: 'hmi.nudge.' + key + '.' + step, title: hmiText.nudge[key] + ' ' + step + ' px', category: cats.edit, icon: 'align',
      shortcut: (step === 10 ? 'Shift+' : '') + key, when: () => editable() && focused() && Boolean(selection.length || selectedId),
      run: () => command(key + ':' + step),
    }))),
  ]
  const currentEntries = useRef(entries)
  currentEntries.current = entries
  useEffect(() => {
    if (!registerCommand) return
    const disposers = currentEntries.current.map(entry => registerCommand({
      ...entry,
      when: (state, context) => {
        const current = currentEntries.current.find(value => value.id === entry.id)
        return current !== undefined && (current.when?.(state, context) ?? true)
      },
      run: context => currentEntries.current.find(value => value.id === entry.id)?.run(context),
    }))
    return () => { for (const dispose of disposers.reverse()) dispose() }
  }, [registerCommand])
  const { zoomPercent } = vp
  useEffect(() => publishZoom?.(zoomPercent, vp.zoomMode === 'fit'), [publishZoom, zoomPercent, vp.zoomMode])
  const pixelRatio = window.devicePixelRatio || 1
  const pixel = (value: number): number => Math.round(value * vp.zoom * pixelRatio) / pixelRatio
  const minimumPixel = 1 / pixelRatio
  const displayWidth = pixel(resolution.width)
  const displayHeight = pixel(resolution.height)
  const dragRef = useRef<{
    id: string
    mode: 'move' | 'br'
    startX: number
    startY: number
    origX: number
    origY: number
    origW: number
    origH: number
    recorded: boolean
  } | null>(null)

  const onWheel = vp.onWheel
  useEffect(() => {
    const area = areaRef.current
    if (!area) return
    area.addEventListener('wheel', onWheel, { passive: false })
    return () => area.removeEventListener('wheel', onWheel)
  }, [onWheel])

  useEffect(() => {
    const el = areaRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    vp.fitCanvas()
    const observer = new ResizeObserver(() => {
      vp.resizeViewport()
    })
    observer.observe(el)
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, resolution.width, resolution.height])

  useEffect(() => {
    if (shellToolbar) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!areaRef.current?.contains(document.activeElement) || (event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable="true"]')) return
      vp.handleKeyDown(event)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [vp, shellToolbar])


  const controlsAt = (clientX: number, clientY: number): Control[] => {
    const bounds = areaRef.current?.querySelector('[data-hmi-screen]')?.getBoundingClientRect()
    if (!bounds) return []
    const x = (clientX - bounds.left) / vp.zoom
    const y = (clientY - bounds.top) / vp.zoom
    return [...(page?.controls ?? [])].reverse().filter(c => x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h)
  }
  const snapStep = (v: number): number => (snap ? Math.round(v / 8) * 8 : Math.round(v))

  const beginDrag = (e: ReactPointerEvent, c: Control, mode: 'move' | 'br'): void => {
    if (e.altKey) { e.stopPropagation(); return }
    if (preview || importedNative || vp.spaceDown || e.button !== 0) return
    e.stopPropagation()
    if (e.shiftKey || e.ctrlKey || e.metaKey) { selectControl(c.id, true); return }
    selectControl(c.id)
    dragActiveRef.current = true
    dragRef.current = {
      id: c.id,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      origX: c.x,
      origY: c.y,
      origW: c.w,
      origH: c.h,
      recorded: false,
    }
    const onMove = (ev: PointerEvent): void => {
      const st = dragRef.current
      if (!st) return
      const dx = (ev.clientX - st.startX) / vp.zoom
      const dy = (ev.clientY - st.startY) / vp.zoom
      // A click that selects without moving is not an edit: record the undo step on the first real movement.
      if (!st.recorded) {
        if (dx === 0 && dy === 0) return
        onSnapshot()
        st.recorded = true
      }
      onMutateControl(st.id, (ctrl) => {
        if (st.mode === 'move') {
          ctrl.x = Math.max(0, Math.min(resolution.width-ctrl.w, snapStep(st.origX + dx)))
          ctrl.y = Math.max(0, Math.min(resolution.height-ctrl.h, snapStep(st.origY + dy)))
        } else {
          ctrl.w = Math.min(resolution.width-ctrl.x, Math.max(12, snapStep(st.origW + dx)))
          ctrl.h = Math.min(resolution.height-ctrl.y, Math.max(ctrl.kind === 'line' ? 2 : 12, snapStep(st.origH + dy)))
        }
      })
    }
    const onUp = (): void => {
      if (onFinishDrag) onFinishDrag()
      else dragActiveRef.current = false
      dragRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('blur', onUp)
  }

  const displayControlText = (c: Control, projectValue?: HmiProjectValue): string => {
    if (projectValue?.value === null && c.kind !== 'button') return '—'
    const raw = projectValue?.value ?? (c.binding ? values[c.binding] : undefined)
    if (c.kind === 'numeric-display' || c.kind === 'numeric-input') {
      const val = raw !== undefined ? Number(raw) : 0
      const numText = Number.isFinite(val) ? val.toFixed(c.decimals ?? 1) : String(raw ?? '0')
      return `${numText}${c.unit ? ` ${c.unit}` : ''}`
    }
    if (c.kind === 'status') {
      const on = Boolean(c.binding && Number(raw) > 0)
      return `${on ? '● 运行' : '○ 停止'}${c.binding ? ` (${c.binding})` : ''}`
    }
    return c.text
  }

  const onControlPreviewClick = (c: Control, projectReadOnly: boolean): void => {
    if (!preview || projectReadOnly) return
    if (c.kind === 'button') {
      if (c.action.kind === 'set' && c.action.variable) onTriggerValueChange(c.action.variable, c.action.value)
      else if (c.action.kind === 'navigate' && c.action.pageId) onSelectPage(c.action.pageId)
    } else if (c.kind === 'numeric-input' && c.binding) {
      const cur = Number(values[c.binding] ?? 0)
      const next = cur >= c.maximum ? c.minimum : cur + 1
      onTriggerValueChange(c.binding, next)
    } else if (c.kind === 'status' && c.binding) {
      onTriggerValueChange(c.binding, Number(values[c.binding]) > 0 ? 0 : 1)
    }
  }

  const linked = preview && projectValues ? [...projectValues.values()] : []
  const unavailable = linked.filter(row => row.value === null).length
  const sources = [...new Set(linked.map(row => row.source))]
  const projectStatus = preview && (projectValuesError ? '项目变量读取失败'
    : linked.length > 0 && [
      `${linked.length} 个项目变量 · 只读`,
      unavailable > 0 && `${unavailable} 项数据不可用`,
      sources.length === 1 ? sources[0] : linked.some(row=>row.source.includes('演示')) ? '含演示点' : '混合来源',
    ].filter(Boolean).join(' · '))

  return (
    <>
      <main className={styles.canvasColumn}>
        {showPageTabs && <div className={styles.pageHeader}>
          <div className={styles.pageTabs} role="tablist" aria-label="工程画面">
            {project.pages.map(item => <button type="button" role="tab" key={item.id}
              aria-selected={page?.id === item.id} className={styles.pageTab} onClick={() => onSelectPage(item.id)}
              onContextMenu={event => {
                if (!commandAccess) return
                event.preventDefault()
                setMenu({ name: 'page-tab', context: { pageId: item.id, projectId: project.id }, x: event.clientX, y: event.clientY })
              }}>{item.name}</button>)}
          </div>
        </div>}
        {!shellToolbar && <><div className={styles.canvasToolbar}>
          <div className={styles.actions}>
            <button type="button" className={styles.btnIcon} disabled={!canUndo || preview} onClick={onUndo} aria-label="撤销" title="撤销 Ctrl+Z"><CanvasIcon name="undo" /></button>
            <button type="button" className={styles.btnIcon} disabled={!canRedo || preview} onClick={onRedo} aria-label="重做" title="重做 Ctrl+Shift+Z"><CanvasIcon name="redo" /></button>
            {!importedNative && !preview && <CanvasInsertMenu fromTemplate={fromTemplate} isWeintek={isWeintek} onAddControl={addControl} />}
            {preview && (
              <button type="button" className={styles.btnSecondary} onClick={onResetValues}>复位变量</button>
            )}
          </div>
        {selection.length > 1 && !preview && <div className={styles.selectionTools}><span>已选 {selection.length} 项</span>{!importedNative && <>{(['left', 'center', 'right', 'top', 'middle', 'bottom', 'horizontal', 'vertical'] as const).map((mode, index) => <button type="button" className={styles.btnIcon} key={mode} disabled={index > 5 && selection.length < 3} aria-label={['左对齐', '水平居中', '右对齐', '顶对齐', '垂直居中', '底对齐', '水平分布', '垂直分布'][index]} title={['左对齐', '水平居中', '右对齐', '顶对齐', '垂直居中', '底对齐', '水平分布', '垂直分布'][index]} onClick={() => dispatch('hmi.arrange.' + mode, () => arrange(mode))}><CanvasIcon name={mode} /></button>)}</>}</div>}
        </div>
        <div className={styles.canvasBottomBar}><span>{resolution.width} × {resolution.height} · {page?.name}</span>
          <div className={styles.actions}>
            <button type="button" className={styles.btnIcon} aria-label="网格" title="网格" aria-pressed={grid} onClick={() => dispatch('hmi.grid', onToggleGrid)}><CanvasIcon name="grid" /></button>
            <button type="button" className={styles.btnIcon} aria-label="吸附 8px" title="吸附 8px" aria-pressed={snap} onClick={() => dispatch('hmi.snap', onToggleSnap)}><CanvasIcon name="snap" /></button>
            <button type="button" className={styles.btnIcon} title="缩小画布" aria-label="缩小画布" onClick={() => dispatch('hmi.zoom.out', () => vp.zoomStep(-1))}><CanvasIcon name="minus" /></button>
            <Menu portal compact open={popup === 'zoom'} onClose={() => setPopup(null)}
              anchor={<button type="button" className={`${styles.btnSecondary} ${styles.zoomTrigger}`}
                aria-label="画布缩放" title="画布缩放" onClick={() => setPopup(popup === 'zoom' ? null : 'zoom')}>
                {vp.zoomMode === 'fit' ? `适合窗口 · ${zoomPercent}%` : `${zoomPercent}%`}<IconChevronDownOutlineRegular size={12} />
              </button>}
              items={[
                { id: 'fit', label: '适合窗口', icon: vp.zoomMode === 'fit' ? <IconCheckOutlineRegular size={14} /> : undefined },
                ...zoomPresets.map(percent => ({ id: String(percent), label: `${percent}%`, icon: vp.zoomMode === 'manual' && zoomPercent === percent ? <IconCheckOutlineRegular size={14} /> : undefined })),
              ]}
              onSelect={id => { setPopup(null); dispatch('hmi.zoom.' + id, () => { if (id === 'fit') vp.fitCanvas(); else vp.zoomTo(Number(id) / 100) }) }} />
            <button type="button" className={styles.btnIcon} title="放大画布" aria-label="放大画布" onClick={() => dispatch('hmi.zoom.in', () => vp.zoomStep(1))}><CanvasIcon name="plus" /></button>
          </div>
        </div></>}

        <div
          ref={areaRef}
          tabIndex={0}
          aria-label="画布编辑区"
          onKeyDown={event => {
            if ((event.target as HTMLElement).closest('input,textarea,select,[contenteditable="true"]') || preview || importedNative) return
            const mod = event.ctrlKey || event.metaKey
            const key = event.key.toLowerCase()
            const action = mod && key === 'c' ? 'copy' : mod && key === 'v' ? 'paste' : mod && key === 'z' ? (event.shiftKey ? 'redo' : 'undo') : mod && key === 'y' ? 'redo' : event.key === 'Delete' || event.key === 'Backspace' ? 'delete' : event.key.startsWith('Arrow') ? `${event.key}:${event.shiftKey ? 10 : 1}` : ''
            if (action && !shellToolbar) { event.preventDefault(); event.stopPropagation(); command(action) }
            if (event.key === 'Escape') setMenu(null)
          }}
          onContextMenu={event => {
            if (preview || importedNative) return
            event.preventDefault()
            areaRef.current?.focus()
            const id = (event.target as HTMLElement).closest('[data-control-id]')?.getAttribute('data-control-id')
            if (id && !selection.includes(id)) selectControl(id)
            setMenu({ name: id ? 'control' : 'canvas', context: { projectId: project.id, controlIds: controlsAt(event.clientX, event.clientY).map(control => control.id), ...(page ? { pageId: page.id } : {}), ...(id ? { controlId: id } : {}) }, x: event.clientX, y: event.clientY })
          }}
          className={styles.canvasArea}
          data-hmi-canvas-viewport
          style={{ cursor: vp.panning ? 'grabbing' : vp.spaceDown ? 'grab' : 'default' }}
          onPointerDown={event => {
            if (preview || vp.spaceDown || event.button !== 0 || (event.target as HTMLElement).closest('[data-control-id]')) return
            const canvas = areaRef.current?.querySelector('[data-hmi-canvas-wrap]')
            if (!canvas) return
            const bounds = canvas.getBoundingClientRect()
            const startX = (event.clientX - bounds.left) / vp.zoom
            const startY = (event.clientY - bounds.top) / vp.zoom
            const move = (pointer: PointerEvent): void => { const x = (pointer.clientX - bounds.left) / vp.zoom; const y = (pointer.clientY - bounds.top) / vp.zoom; setMarquee({ x: Math.min(startX, x), y: Math.min(startY, y), w: Math.abs(x - startX), h: Math.abs(y - startY) }) }; window.addEventListener('pointermove', move)
            const finish = (end: PointerEvent): void => {
              window.removeEventListener('pointerup', finish)
              window.removeEventListener('pointermove', move)
              setMarquee(null)
              if (Math.abs(end.clientX - event.clientX) + Math.abs(end.clientY - event.clientY) < 6) return
              const x = (end.clientX - bounds.left) / vp.zoom
              const y = (end.clientY - bounds.top) / vp.zoom
              boxSelected.current = true
              setSelection(page?.controls.filter(item => item.x >= Math.min(startX, x) && item.y >= Math.min(startY, y) && item.x + item.w <= Math.max(startX, x) && item.y + item.h <= Math.max(startY, y)).map(item => item.id) ?? [])
            }
            window.addEventListener('pointerup', finish, { once: true })
          }}
          onPointerDownCapture={event => { areaRef.current?.focus(); setMenu(null); vp.onPointerDownCapture(event) }}
          onClickCapture={vp.onClickCapture}
          onClick={() => { if (boxSelected.current) { boxSelected.current = false; return }; setSelection([]) }}
        >
          <CommandContextMenu target={menu} access={commandAccess} icon={iconView} onClose={() => setMenu(null)} />
          <div className={styles.canvasStage} style={vp.zoomMode === 'fit'
            ? { width: '100%', height: '100%' }
            : { width: vp.stage.width, height: vp.stage.height }}>
            <div
              data-hmi-canvas-wrap
              className={styles.canvasWrap}
              style={{ width: displayWidth, height: displayHeight }}
            >
              <div className={styles.resolutionLabel}>
                <span>{page?.name ?? '主画面'}</span>
                {projectStatus && <span className={styles.projectValueStatus} role="status"
                  title={projectValuesError || linked.map(hmiProjectValueHint).join('\n')}> · {projectStatus}</span>}
              </div>
              <div
                data-hmi-screen
                className={`${styles.screen} ${grid && !preview ? styles.screenGrid : ''}`}
                style={{
                  width: displayWidth,
                  height: displayHeight,
                  backgroundColor: page?.background || '#edf2f7',
                  backgroundSize: `${Math.max(minimumPixel, pixel(16))}px ${Math.max(minimumPixel, pixel(16))}px`,
                }}
              >
                {marquee && <div className={styles.marquee} style={{ left: pixel(marquee.x), top: pixel(marquee.y), width: pixel(marquee.w), height: pixel(marquee.h) }} />}
                {(page?.controls ?? []).map((c) => {
                  const chosen = !preview && (selection.includes(c.id) || c.id === selectedId)
                  const changed = preview && highlightIds?.has(c.id) ? (c.id === focusId ? styles.controlFocused : styles.controlChanged) : ''
                  const input = c.kind === 'numeric-input' || c.kind === 'status'
                  const binding = input || c.kind === 'numeric-display' ? c.binding : ''
                  const actionVariable = c.kind === 'button' && c.action.kind === 'set' ? c.action.variable : ''
                  const projectValue = preview ? projectValues?.get(actionVariable || binding) : undefined
                  const projectReadOnly = (input || Boolean(actionVariable)) && Boolean(projectValue)
                  const left = pixel(c.x)
                  const top = pixel(c.y)
                  return (
                    <div
                      key={c.id}
                      data-control-id={c.id}
                      aria-disabled={projectReadOnly || undefined}
                      data-project-value-unavailable={projectValue?.value === null || undefined}
                      title={projectValue ? hmiProjectValueHint(projectValue) : undefined}
                      className={`${styles.control} ${chosen ? styles.controlChosen : ''} ${changed}`}
                      {...(changed ? { 'data-changed': c.id === focusId ? 'focus' : 'true' } : {})}
                      style={{
                        left,
                        top,
                        width: Math.max(minimumPixel, pixel(c.x + c.w) - left),
                        height: Math.max(minimumPixel, pixel(c.y + c.h) - top),
                        backgroundColor: c.noFill ? 'transparent' : c.fill || '#ffffff',
                        ...(c.shape ? { borderRadius: c.shape === 'ellipse' ? '50%' : pixel(Math.min(c.w, c.h) / 5) } : {}),
                        color: c.textColor || '#172b4d',
                        fontSize: (c.fontSize || 16) * vp.zoom,
                        boxShadow: c.noBorder ? 'none' : `inset 0 0 0 ${Math.max(minimumPixel, pixel(1))}px ${c.border || '#d5deea'}`,
                        // The vendor draws text up to the edge of the control, so an extra inset would cut it off.
                        paddingInline: pixel(importedNative ? 1 : 6),
                        justifyContent: c.align === 'left' ? 'flex-start' : c.align === 'right' ? 'flex-end' : 'center',
                      }}
                      onPointerDown={e => beginDrag(e, c, 'move')}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (preview) onControlPreviewClick(c, projectReadOnly)
                        else if (e.altKey) {
                          const hit = controlsAt(e.clientX, e.clientY)
                          const current = hit.findIndex(item => item.id === selectedId)
                          const next = hit[(current + 1) % hit.length]
                          if (next) setSelection([next.id])
                        }
                        else if (!e.shiftKey && !e.ctrlKey && !e.metaKey) selectControl(c.id)
                      }}
                    >
                      <span className={styles.controlText} data-native={importedNative || undefined}>
                        {displayControlText(c, projectValue)}
                      </span>
                      {chosen && (
                        <div className={styles.handleBr} onPointerDown={e => beginDrag(e, c, 'br')} />
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      </main>
    </>
  )
}


export function CanvasInsertMenu({fromTemplate, isWeintek, onAddControl, controlledOpen, onOpenChange, disabled = false}: Pick<CanvasEditorProps, 'fromTemplate' | 'isWeintek' | 'onAddControl'>
  & { controlledOpen?: boolean; onOpenChange?: (open: boolean) => void; disabled?: boolean }) {
  const [localOpen,setLocalOpen] = useState(false)
  const open = controlledOpen ?? localOpen
  const setOpen = onOpenChange ?? setLocalOpen
  const [paletteSearch,setPaletteSearch] = useState('')
  const paletteKinds = fromTemplate ? kinds.filter(item => ['label','rectangle','line','button'].includes(item.kind)) : kinds
  return <Menu portal open={open} onClose={() => setOpen(false)}
              anchor={<button type="button" className={styles.btnSecondary} disabled={disabled} onClick={() => setOpen(!open)}><IconPlusOutlineRegular />插入控件</button>}
              search={{ label: '搜索控件', value: paletteSearch, onChange: setPaletteSearch, emptyMessage: '没有匹配的控件' }}
              items={['基础图形', '数据显示', '输入与操作'].flatMap(group => {
                const items = paletteKinds.filter(item => {
                  const category = ['label', 'rectangle', 'line'].includes(item.kind) ? '基础图形' : ['status', 'numeric-display'].includes(item.kind) ? '数据显示' : '输入与操作'
                  return category === group && item.label.includes(paletteSearch.trim())
                })
                return items.length ? [{ type: 'label' as const, id: group, text: group }, ...items.map(item => ({ id: item.kind, label: item.label, icon: <ControlKindIcon kind={item.kind} />, disabled: isWeintek && !fromTemplate }))] : []
              })}
              onSelect={id => { onAddControl(id as Kind); setPaletteSearch(''); setOpen(false) }} />
}
