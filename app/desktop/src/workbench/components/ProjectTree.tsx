import { KitButton, Tree } from '../../ui-kit/index.tsx'
import { IconEllipsisOutlineRegular, IconPlusOutlineRegular, Tooltip } from '../../ui-primitives.ts'
import type { EditorIdentity, WorkbenchTreeItem } from '../service.ts'
import type { Page } from '../domain/model.ts'
import { hmiText } from '../locale.ts'
import { WorkbenchIcon, type IconView } from './WorkbenchIcon.tsx'
import styles from './Workbench.module.css'

interface Props {
  pages: readonly Page[]
  editor: EditorIdentity
  items: readonly WorkbenchTreeItem[]
  badges: Readonly<Record<string, number | undefined>>
  icons: IconView
  editable: boolean
  onOpenPage(id: string): void
  onAddPage(): void
  onRenamePage(id: string): void
  onPageMenu(id: string, x: number, y: number): void
  onReorderPages(ids: readonly string[], target: string, position: 'before' | 'after'): void
  onOpenItem(entry: WorkbenchTreeItem): void
}

export function ProjectTree({ pages, editor, items, badges, icons, editable, onOpenPage, onAddPage, onRenamePage, onPageMenu,
  onReorderPages, onOpenItem }: Props) {
  const t = hmiText.shell
  const selectedKey = editor.key === 'screen' ? editor.documentId : undefined
  const renderItems = (section: WorkbenchTreeItem['section']) => items.filter(item => item.section === section).map(item => {
    const active = editor.key === item.open.editor && editor.documentId === item.open.documentId
    return <KitButton type="button" key={item.id} className={styles.treeLink} aria-current={active ? 'page' : undefined}
      onClick={() => onOpenItem(item)} title={item.title}>
      <WorkbenchIcon view={icons} name={item.icon} size={15} /><span>{item.title}</span>
      {badges[item.id] !== undefined && <small>{badges[item.id]}</small>}
    </KitButton>
  })
  const extensions = renderItems('extensions')
  return <nav className={styles.engineeringTree} aria-label={t.projectTree}>
    <section aria-label={t.pages}>
      <div className={styles.treeHeading}><h3>{t.pages}</h3>
        <Tooltip label={hmiText.commands.newPage}>
          <KitButton className={styles.ghostIcon} aria-label={hmiText.commands.newPage} disabled={!editable} onClick={onAddPage}>
            <IconPlusOutlineRegular size={15} />
          </KitButton>
        </Tooltip>
      </div>
      <Tree label={t.pageTree} items={pages.map(page => ({ id: page.id, label: page.name }))}
        {...(selectedKey ? { selectedKey } : {})}
        onSelectionChange={onOpenPage} {...(editable ? { onReorder: onReorderPages } : {})}
        renderItem={item => <div className={styles.pageTreeRow} title={item.label}
          onContextMenu={event => { event.preventDefault(); onPageMenu(item.id, event.clientX, event.clientY) }}>
          <WorkbenchIcon view={icons} name="screen" size={15} />
          <span>{item.label}</span>
          {editable && <div className={styles.pageTreeActions}>
            <KitButton className={styles.ghostIcon} aria-label={hmiText.commands.renamePage} title={hmiText.commands.renamePage}
              onClick={() => onRenamePage(item.id)}><WorkbenchIcon view={icons} name="edit" size={14} /></KitButton>
            <KitButton className={styles.ghostIcon} aria-label={t.pageActions} title={t.pageActions}
              onPress={event => { const rect = event.target.getBoundingClientRect(); onPageMenu(item.id, rect.right, rect.bottom) }}>
              <IconEllipsisOutlineRegular size={15} />
            </KitButton>
          </div>}
        </div>} />
      {renderItems('pages')}
    </section>
    <section aria-label={t.data}>
      <div className={styles.treeHeading}><h3>{t.data}</h3></div>
      {renderItems('data')}
    </section>
    {!!extensions.length && <section aria-label={t.extensions}>
      <div className={styles.treeHeading}><h3>{t.extensions}</h3></div>
      {extensions}
    </section>}
  </nav>
}
