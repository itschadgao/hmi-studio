import React, { useRef } from 'react'
import {
  TextField as AriaTextField,
  NumberField as AriaNumberField,
  Input,
  TextArea,
  Label,
  Select as AriaSelect,
  SelectValue,
  Button,
  Popover,
  ListBox,
  ListBoxItem,
  Dialog as AriaDialog,
  DialogTrigger,
  Modal,
  Heading,
  ColorPicker,
  ColorSwatch,
  ColorArea,
  ColorSlider,
  ColorThumb,
  SliderTrack,
  parseColor,
  Table,
  TableHeader,
  TableBody,
  Column,
  Row,
  Cell,
  Tabs as AriaTabs,
  TabList,
  Tab,
  TabPanel,
  Tooltip as AriaTooltip,
  TooltipTrigger,
} from 'react-aria-components'
import { kitText } from './locale.ts'
import './style.css'
import './dropdown.css'

type Common = { label: string; disabled?: boolean | undefined }
export function TextField({
  label,
  value,
  onChange,
  disabled,
  placeholder,
  autoFocus,
  maxLength,
  onBlur,
  required,
  onKeyDown,
  describedBy,
}: Common & {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  autoFocus?: boolean
  maxLength?: number
  onBlur?: () => void
  required?: boolean
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>
  describedBy?: string | undefined
}) {
  return (
    <AriaTextField
      aria-label={label}
      value={value}
      onChange={onChange}
      isDisabled={!!disabled}
      isRequired={!!required}
    >
      <Input
        className="hmi-field"
        {...(describedBy ? { 'aria-describedby': describedBy } : {})}
        {...(placeholder !== undefined ? { placeholder } : {})}
        autoFocus={!!autoFocus}
        {...(maxLength !== undefined ? { maxLength } : {})}
        {...(onBlur ? { onBlur } : {})}
        {...(onKeyDown ? { onKeyDown } : {})}
      />
    </AriaTextField>
  )
}
export function NumberField({
  label,
  value,
  onChange,
  step = 1,
  unit,
  mixed,
  disabled,
  min,
  max,
  onCommit,
}: Common & {
  value: number
  onChange: (v: number) => void
  step?: number
  unit?: string
  mixed?: boolean
  min?: number
  max?: number
  onCommit?: () => void
}) {
  const start = useRef<{ x: number; value: number; next: number } | null>(null)
  const [dragValue, setDragValue] = React.useState<number | null>(null)
  const clamp = (current: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, current))
  const finish = (commit: boolean) => {
    const drag = start.current
    start.current = null
    setDragValue(null)
    if (commit && drag && drag.next !== drag.value) onChange(drag.next)
  }
  return (
    <AriaNumberField
      aria-label={label}
      value={dragValue ?? (mixed ? NaN : value)}
      onChange={onChange}
      step={step}
      {...(min !== undefined ? { minValue: min } : {})}
      {...(max !== undefined ? { maxValue: max } : {})}
      isDisabled={!!disabled}
    >
      <span className="hmi-number">
        <Label
          className="hmi-drag"
          onPointerDown={(e) => {
            if (disabled || e.button !== 0) return
            start.current = { x: e.clientX, value, next: value }
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (start.current) {
              start.current.next = clamp(
                start.current.value +
                  Math.round((e.clientX - start.current.x) / 4) * step * (e.shiftKey ? 10 : 1),
              )
              setDragValue(start.current.next)
            }
          }}
          onPointerUp={() => finish(true)}
          onPointerCancel={() => finish(false)}
        >
          {label}
        </Label>
        <Input
          className="hmi-field"
          {...(mixed ? { placeholder: '—' } : {})}
          {...(onCommit ? { onBlur: onCommit } : {})}
          onKeyDown={(e) => {
            if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              e.preventDefault()
              onChange(clamp(value + (e.key === 'ArrowUp' ? 1 : -1) * step * 10))
            }
          }}
        />
        {unit && <span>{unit}</span>}
      </span>
    </AriaNumberField>
  )
}
export type Option = { value: string; label: string; icon?: React.ReactNode }
export function Select({
  label,
  value,
  onChange,
  options,
  disabled,
}: Common & { value: string; onChange: (v: string) => void; options: Option[] }) {
  return (
    <AriaSelect
      aria-label={label}
      selectedKey={value}
      onSelectionChange={(key) => {
        if (key != null) onChange(String(key))
      }}
      isDisabled={!!disabled}
    >
      <Button className="hmi-field hmi-select-trigger">
        <SelectValue className="hmi-select-value">
          {({ selectedText, defaultChildren }) => <span title={selectedText}>{defaultChildren}</span>}
        </SelectValue>
        <span className="hmi-select-arrow" aria-hidden="true" />
      </Button>
      <Popover className="hmi-popover hmi-option-menu" placement="bottom start" offset={4} containerPadding={8}>
        <ListBox>
          {options.map((o) => (
            <ListBoxItem key={o.value} id={o.value} textValue={o.label}>
              <span>{o.label}</span>
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </AriaSelect>
  )
}
export function ColorField({
  label,
  value,
  onChange,
  disabled,
  projectColors = [],
  recentColors,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  disabled?: boolean
  projectColors?: string[]
  recentColors?: string[]
}) {
  const [draft, setDraft] = React.useState(value)
  const [remembered, remember] = React.useState<string[]>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem('hmi-studio:kit:recent-colors') ?? '[]')
      return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string' && /^#[0-9a-f]{6}$/i.test(item)).slice(0, 8) : []
    } catch { return [] }
  })
  React.useEffect(() => setDraft(value), [value])
  let color
  try {
    color = parseColor(value)
  } catch {
    color = parseColor('#000000')
  }
  const commit = (v: string) => {
    setDraft(v)
    if (!/^#[0-9a-f]{6}$/i.test(v)) return
    onChange(v)
    const next = [v, ...remembered.filter(item => item.toLowerCase() !== v.toLowerCase())].slice(0, 8)
    remember(next)
    try { localStorage.setItem('hmi-studio:kit:recent-colors', JSON.stringify(next)) } catch { /* Keep the in-memory color history. */ }
  }
  const swatches = (title: string, colors: readonly string[]) => {
    const valid = [...new Set(colors)].filter(item => /^#[0-9a-f]{6}$/i.test(item))
    return valid.length > 0 && <section className="hmi-color-palette" aria-label={title}>
      <small>{title}</small>
      <div>{valid.map(c => <Button key={c} aria-label={c} onPress={() => commit(c)}>
        <ColorSwatch color={parseColor(c)} />
      </Button>)}</div>
    </section>
  }
  return (
    <div className="hmi-color">
      <ColorPicker value={color} onChange={(c) => commit(c.toString('hex'))}>
        <DialogTrigger>
          <Button className="hmi-color-trigger" aria-label={label} isDisabled={!!disabled}>
            <ColorSwatch className="hmi-color-swatch" color={color} />
          </Button>
          <Popover className="hmi-popover">
            <AriaDialog aria-label={label}>
              <ColorArea className="hmi-color-area" aria-label={kitText.colorArea} colorSpace="hsb" xChannel="saturation" yChannel="brightness">
                <ColorThumb className="hmi-color-thumb" />
              </ColorArea>
              <ColorSlider className="hmi-color-slider" aria-label={kitText.hue} colorSpace="hsb" channel="hue">
                <SliderTrack className="hmi-color-track"><ColorThumb className="hmi-color-thumb" /></SliderTrack>
              </ColorSlider>
              {swatches(kitText.palette, projectColors)}
              {swatches(kitText.recent, recentColors ?? remembered)}
            </AriaDialog>
          </Popover>
        </DialogTrigger>
      </ColorPicker>
      <TextField
        label={`${label} HEX`}
        value={draft}
        onChange={commit}
        disabled={disabled}
        onBlur={() => {
          if (!/^#[0-9a-f]{6}$/i.test(draft)) setDraft(value)
        }}
      />
    </div>
  )
}
export function Dialog({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  cancelLabel,
  onConfirm,
  hideActions,
  bare,
  danger,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: React.ReactNode
  danger?: boolean
  confirmLabel?: string
  cancelLabel?: string
  onConfirm?: () => void
  hideActions?: boolean
  bare?: boolean
}) {
  return (
    <Modal isOpen={open} onOpenChange={onOpenChange} isDismissable className="hmi-modal">
      <AriaDialog className="hmi-dialog" {...(bare ? { 'aria-label': title } : {})}>
        {!bare && <Heading slot="title">{title}</Heading>}
        <div>{children}</div>
        {!hideActions && !bare && (
          <footer>
            <Button onPress={() => onOpenChange(false)}>{cancelLabel ?? '取消'}</Button>
            {onConfirm && <Button onPress={onConfirm} {...(danger ? { 'data-danger': true } : {})}>{confirmLabel ?? '确定'}</Button>}
          </footer>
        )}
      </AriaDialog>
    </Modal>
  )
}
export function AlertDialog(props: Parameters<typeof Dialog>[0]) {
  return (
    <Modal isOpen={props.open} onOpenChange={props.onOpenChange} className="hmi-modal">
      <AriaDialog role="alertdialog" className="hmi-dialog">
        <Heading slot="title">{props.title}</Heading>
        <div>{props.children}</div>
        <footer>
          <Button onPress={() => props.onOpenChange(false)}>{props.cancelLabel ?? '取消'}</Button>
          {props.onConfirm && <Button onPress={props.onConfirm}>{props.confirmLabel ?? '确定'}</Button>}
        </footer>
      </AriaDialog>
    </Modal>
  )
}
export type TableColumn<T> = {
  key: string
  label: React.ReactNode
  render?: (row: T) => React.ReactNode
  allowsSorting?: boolean
}
export type SortDescriptor = { column: string | number; direction: 'ascending' | 'descending' }
export function DataTable<T extends { id: string }>({
  ariaLabel,
  columns,
  rows,
  selectedKey,
  onSelectionChange,
  onRowAction,
  sortDescriptor,
  onSortChange,
  rowHeader,
  className,
}: {
  ariaLabel: string
  columns: TableColumn<T>[]
  rows: T[]
  selectedKey?: string | undefined
  onSelectionChange?: (key: string) => void
  onRowAction?: (key: string) => void
  sortDescriptor?: SortDescriptor
  onSortChange?: (descriptor: SortDescriptor) => void
  /** Column that names each row for assistive technology; defaults to the first column. */
  rowHeader?: string | undefined
  className?: string | undefined
}) {
  const header = rowHeader ?? columns[0]?.key
  return (
    <Table
      className={className ? 'hmi-data-table ' + className : 'hmi-data-table'}
      aria-label={ariaLabel}
      selectionMode="single"
      selectedKeys={selectedKey ? [selectedKey] : []}
      {...(onRowAction ? { onRowAction: (key: React.Key) => onRowAction(String(key)) } : {})}
      {...(sortDescriptor ? { sortDescriptor } : {})}
      {...(onSortChange ? { onSortChange } : {})}
      onSelectionChange={(keys) => {
        if (keys !== 'all') {
          const key = Array.from(keys)[0]
          if (key != null) onSelectionChange?.(String(key))
        }
      }}
    >
      <TableHeader columns={columns}>
        {(column) => (
          <Column
            id={column.key}
            allowsSorting={!!column.allowsSorting}
            isRowHeader={column.key === header}
          >
            {({ allowsSorting, sortDirection }) => (
              <span className="hmi-column-label">
                {column.label}
                {allowsSorting && (
                  <span className="hmi-sort" data-direction={sortDirection ?? 'none'} aria-hidden="true">
                    <svg viewBox="0 0 10 10" width="10" height="10">
                      <path d={sortDirection === 'descending' ? 'M2 3.5 5 6.5 8 3.5' : 'M2 6.5 5 3.5 8 6.5'}
                        fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                )}
              </span>
            )}
          </Column>
        )}
      </TableHeader>
      <TableBody items={rows}>
        {(row) => (
          <Row
            id={row.id}
            columns={columns}
            textValue={String((row as Record<string, unknown>).name ?? row.id)}
          >
            {(column) => (
              <Cell>{column.render?.(row) ?? String((row as Record<string, unknown>)[column.key] ?? '')}</Cell>
            )}
          </Row>
        )}
      </TableBody>
    </Table>
  )
}
export function Tabs({
  label,
  items,
  selectedKey,
  onSelectionChange,
}: {
  label?: string
  items: { key: string; label: React.ReactNode; content: React.ReactNode }[]
  selectedKey: string
  onSelectionChange: (key: string) => void
}) {
  return (
    <AriaTabs className="hmi-tabs" selectedKey={selectedKey} onSelectionChange={(k) => onSelectionChange(String(k))}>
      <TabList {...(label ? { 'aria-label': label } : {})}>
        {items.map((i) => (
          <Tab key={i.key} id={i.key}>
            {i.label}
          </Tab>
        ))}
      </TabList>
      {items.map((i) => (
        <TabPanel key={i.key} id={i.key}>
          {i.content}
        </TabPanel>
      ))}
    </AriaTabs>
  )
}
export function Tooltip({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <TooltipTrigger>
      {children}
      <AriaTooltip>{label}</AriaTooltip>
    </TooltipTrigger>
  )
}
export function PropertyRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="hmi-property">
      <span>{label}</span>
      {children}
    </div>
  )
}
import { TextSearchIndex } from '../ui/text-search.ts'
import {
  ComboBox as AriaComboBox,
  Header,
  ListBoxSection,
  Disclosure as AriaDisclosure,
  DisclosurePanel,
  Tree as AriaTree,
  TreeItem,
  TreeItemContent,
  useDragAndDrop,
} from 'react-aria-components'

export type ComboOption = Option & { section?: string | undefined }

export function ComboBox({
  label,
  value,
  onChange,
  options,
  disabled,
  emptyText,
}: Common & { value: string; onChange: (value: string) => void; options: ComboOption[]; emptyText?: string | undefined }) {
  // null means nobody is searching, so the field shows the current choice and the list stays complete.
  const [query, setQuery] = React.useState<string | null>(null)
  const current = options.find((o) => o.value === value)?.label ?? value
  const filtered = React.useMemo(
    () => query === null ? options : new TextSearchIndex(options, (o) => ({ fuzzy: [o.label, o.value] })).search(query),
    [options, query],
  )
  const sections = Array.from(new Set(filtered.map((o) => o.section ?? '')))
  const row = (item: ComboOption) => (
    <ListBoxItem key={item.value} id={item.value} textValue={item.label}>
      <span>{item.label}</span>
    </ListBoxItem>
  )
  return (
    <AriaComboBox
      aria-label={label}
      selectedKey={value || null}
      onSelectionChange={(key) => {
        setQuery(null)
        if (key != null && key !== value) onChange(String(key))
      }}
      inputValue={query ?? current}
      onInputChange={(text) => setQuery(text === current ? null : text)}
      onOpenChange={(open) => { if (!open) setQuery(null) }}
      onBlur={() => setQuery(null)}
      allowsEmptyCollection
      isDisabled={!!disabled}
    >
      <Input className="hmi-field" />
      <Button className="hmi-combo-toggle" aria-label={`${label}列表`}><span className="hmi-select-arrow" aria-hidden="true" /></Button>
      <Popover className="hmi-popover hmi-option-menu" placement="bottom start" offset={4} containerPadding={8}>
        <ListBox renderEmptyState={() => <p className="hmi-option-empty">{query ? kitText.noMatch : emptyText ?? kitText.noOptions}</p>}>
          {sections.map((section) => {
            const rows = filtered.filter((o) => (o.section ?? '') === section).map(row)
            return section ? (
              <ListBoxSection key={section} id={'section:' + section}>
                <Header className="hmi-option-section">{section}</Header>
                {rows}
              </ListBoxSection>
            ) : rows
          })}
        </ListBox>
      </Popover>
    </AriaComboBox>
  )
}

export function VariablePicker({
  label,
  value,
  onChange,
  variables,
  type,
  disabled,
  emptyText,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  variables: readonly { id: string; name: string; type: string; section?: string | undefined }[]
  type?: string
  disabled?: boolean | undefined
  emptyText?: string | undefined
}) {
  return (
    <ComboBox
      label={label}
      value={value}
      onChange={onChange}
      disabled={disabled}
      emptyText={emptyText}
      options={variables.filter((v) => !type || v.type === type).map((v) => ({ value: v.id, label: v.name, section: v.section }))}
    />
  )
}
export function Disclosure({
  title,
  children,
  defaultExpanded = false,
  expanded,
  onExpandedChange,
}: {
  title: string
  children: React.ReactNode
  defaultExpanded?: boolean
  expanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
}) {
  return (
    <AriaDisclosure
      className="hmi-disclosure"
      defaultExpanded={defaultExpanded}
      {...(expanded !== undefined ? { isExpanded: expanded } : {})}
      {...(onExpandedChange ? { onExpandedChange } : {})}
    >
      <Heading>
        <Button className="hmi-disclosure-trigger" slot="trigger">{title}</Button>
      </Heading>
      <DisclosurePanel className="hmi-disclosure-content">{children}</DisclosurePanel>
    </AriaDisclosure>
  )
}
export function Toolbar({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)'))
        const current = buttons.indexOf(document.activeElement as HTMLElement)
        if (buttons.length) {
          e.preventDefault()
          buttons[(current + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
        }
      }}
    >
      {children}
    </div>
  )
}
export function ToggleButtonGroup({
  disabled = false,
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: Option[]
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}) {
  return (
    <Toolbar label={label}>
      {options.map((o) => (
        <Button className="hmi-kit-button" key={o.value} aria-label={o.label} isDisabled={disabled} aria-pressed={value === o.value} onPress={() => onChange(o.value)}>
          {o.icon ?? o.label}
        </Button>
      ))}
    </Toolbar>
  )
}
export type TreeNode = { id: string; label: string; children?: TreeNode[] }
export function Tree({
  label,
  items,
  selectedKey,
  onSelectionChange,
  renderItem,
  onReorder,
}: {
  label: string
  items: TreeNode[]
  selectedKey?: string
  onSelectionChange?: (id: string) => void
  renderItem?: (item: TreeNode) => React.ReactNode
  onReorder?: (ids: readonly string[], targetId: string, position: 'before' | 'after') => void
}) {
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => Array.from(keys).map((key) => ({ 'text/plain': String(key) })),
    onReorder: (e) => {
      if (e.target.type === 'item' && (e.target.dropPosition === 'before' || e.target.dropPosition === 'after'))
        onReorder?.(Array.from(e.keys, String), String(e.target.key), e.target.dropPosition)
    },
  })
  const render = (item: TreeNode): React.ReactNode => (
    <TreeItem key={item.id} id={item.id} textValue={item.label}>
      <TreeItemContent>
        {onReorder && (
          <Button slot="drag" aria-label={`拖动 ${item.label}`}>
            ⋮
          </Button>
        )}
        {renderItem ? renderItem(item) : item.label}
      </TreeItemContent>
      {item.children?.map(render)}
    </TreeItem>
  )
  return (
    <AriaTree
      key={onReorder ? 'reorderable' : 'fixed-order'}
      className="hmi-tree"
      aria-label={label}
      {...(onReorder ? { dragAndDropHooks } : {})}
      selectionMode="single"
      selectedKeys={selectedKey ? [selectedKey] : []}
      onSelectionChange={(keys) => {
        if (keys !== 'all') {
          const key = Array.from(keys)[0]
          if (key != null) onSelectionChange?.(String(key))
        }
      }}
    >
      {items.map(render)}
    </AriaTree>
  )
}

export function FileField({
  label,
  onSelect,
  accept,
  disabled,
}: {
  label: string
  onSelect: (file: File) => void
  accept?: string
  disabled?: boolean | undefined
}) {
  const [name, setName] = React.useState('')
  // The native input stays (for keyboard, drag and the system picker) but is
  // drawn as a regular push button followed by the chosen file's name.
  return (
    <label className="hmi-file-field" data-disabled={disabled || undefined}>
      <input
        aria-label={label}
        type="file"
        accept={accept}
        disabled={disabled}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          if (file) { setName(file.name); onSelect(file) }
        }}
      />
      <span className="hmi-file-button" aria-hidden="true">{label}…</span>
      <span className="hmi-file-name" aria-hidden="true">{name || '未选择文件'}</span>
    </label>
  )
}
export function RadioField({
  label,
  name,
  value,
  checked,
  onChange,
  disabled,
}: {
  label: string
  name: string
  value: string
  checked: boolean
  onChange: () => void
  disabled?: boolean | undefined
}) {
  return <input aria-label={label} type="radio" name={name} value={value} checked={checked} onChange={onChange} disabled={disabled} />
}
export function KitButton({
  children,
  onClick,
  disabled,
  type = 'button',
  ...props
}: {
  children: React.ReactNode
  onClick?: () => void
  disabled?: boolean
  type?: 'button' | 'submit' | 'reset'
  'aria-label'?: string | undefined
  'aria-pressed'?: boolean | undefined
  'aria-current'?: 'page' | undefined
  onPress?: React.ComponentProps<typeof Button>['onPress']
  className?: string | undefined
  title?: string | undefined
}) {
  return (
    <Button
      {...Object.fromEntries(Object.entries(props).filter(([, v]) => v !== undefined))}
      type={type}
      isDisabled={!!disabled}
      {...(onClick ? { onPress: onClick } : {})}
    >
      {children}
    </Button>
  )
}

export function MultilineField({
  label,
  value,
  onChange,
  disabled,
  placeholder,
  rows,
  required,
}: Common & {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  rows?: number
  required?: boolean
}) {
  return (
    <AriaTextField
      aria-label={label}
      value={value}
      onChange={onChange}
      isDisabled={!!disabled}
      isRequired={!!required}
    >
      <TextArea
        className="hmi-field"
        {...(placeholder !== undefined ? { placeholder } : {})}
        {...(rows !== undefined ? { rows } : {})}
      />
    </AriaTextField>
  )
}
