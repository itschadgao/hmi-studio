import { Dialog, Select, TextField, FileField, KitButton } from '../../ui-kit/index.tsx'
import { IconCloseOutlineRegular } from '../../ui-primitives.ts'
import { useState, type DragEvent } from 'react'
import type { ComponentStatus, WeintekMode } from '../domain/live.ts'
import styles from './Workbench.module.css'

export interface ImportExportModalsProps {
  readonly modal: 'none' | 'import'
  readonly importBusy: boolean
  readonly weintekStatus: ComponentStatus | undefined
  readonly onClose: () => void
  readonly onEnableWeintek: () => Promise<void>
  readonly onImportMcgsPath: (path: string) => Promise<void>
  readonly onImportMcgsFile: (file: File) => Promise<void>
  readonly onImportWeintekPath: (path: string, mode: WeintekMode) => Promise<void>
  readonly onImportWeintekFile: (file: File, mode: WeintekMode) => Promise<void>
}

export function ImportExportModals({
  modal,
  importBusy,
  weintekStatus,
  onClose,
  onEnableWeintek,
  onImportMcgsPath,
  onImportMcgsFile,
  onImportWeintekPath,
  onImportWeintekFile,
}: ImportExportModalsProps) {
  const [importPlatform, setImportPlatform] = useState<'mcgs' | 'weintek'>('mcgs')
  const [sourcePath, setSourcePath] = useState('')
  const [weintekMode, setWeintekMode] = useState<WeintekMode>('import')

  if (modal === 'none') return null

  const onDropFile = async (e: DragEvent<HTMLDivElement>): Promise<void> => {
    e.preventDefault()
    const file = e.dataTransfer.files?.[0]
    if (!file) return
    if (importPlatform === 'mcgs') await onImportMcgsFile(file)
    else await onImportWeintekFile(file, weintekMode)
  }

  return (
    <Dialog bare open title="导入原生工程" onOpenChange={open => { if (!open) onClose() }}>
      <div className={styles.modal} data-testid={`hmi-modal-${modal}`}>
        <div className={styles.modalHeader}>
          <h3 id="hmi-modal-title">导入原生工程</h3>
          <KitButton type="button" className={styles.btnIcon ?? ''} aria-label="关闭" title="关闭" onClick={onClose}><IconCloseOutlineRegular /></KitButton>
        </div>

        {modal === 'import' && (
          <div className={styles.modalBody}>
            <div className={styles.formBlock}>
              <label>来源平台</label>
              <Select label="来源平台" value={importPlatform} onChange={value=>setImportPlatform(value as 'mcgs'|'weintek')} options={[{value:'mcgs',label:'昆仑通态 MCGS Pro (.mcp)'},{value:'weintek',label:'威纶通 EasyBuilder Pro (.emtp / .cmtp)'}]}/>

            </div>

            {importPlatform === 'weintek' && !weintekStatus?.available && (
              <div className={`${styles.banner} ${styles.bannerWarn}`}>
                <span>威纶通组件尚未安装：{weintekStatus?.reason || '未启用'}</span>
                <KitButton type="button" className={styles.btnSecondary ?? ''} disabled={importBusy} onClick={() => void onEnableWeintek()}>
                  立即启用
                </KitButton>
              </div>
            )}

            {importPlatform === 'weintek' && (
              <div className={styles.formBlock}>
                <label>导入模式</label>
                <Select label="导入模式" value={weintekMode} onChange={value=>setWeintekMode(value as WeintekMode)} options={[{value:'import',label:'完整工程导入（编辑已识别文字/矩形）'},{value:'template',label:'作为模板新建'}]}/>

              </div>
            )}

            <div className={styles.formBlock}>
              <label>本机工程完整路径</label>
              <div className={styles.modalRow}>
                <TextField label="本机工程完整路径"
                  
                  placeholder={importPlatform === 'mcgs' ? '例如：D:\\Projects\\Demo.mcp' : '例如：D:\\Projects\\Demo.emtp'}
                  value={sourcePath}
                  onChange={setSourcePath}
                />
                <KitButton
                  type="button"
                  className={styles.btnPrimary ?? ''}
                  disabled={importBusy || !sourcePath.trim()}
                  onClick={() =>
                    void (importPlatform === 'mcgs'
                      ? onImportMcgsPath(sourcePath.trim())
                      : onImportWeintekPath(sourcePath.trim(), weintekMode))
                  }
                >
                  导入路径
                </KitButton>
              </div>
            </div>

            <div
              className={styles.dropZone}
              onDragOver={e => e.preventDefault()}
              onDrop={e => void onDropFile(e)}
            >
              <span>或将 {importPlatform === 'mcgs' ? '.mcp' : '.emtp / .cmtp'} 文件拖入此处，或手动选择</span>
              <FileField label="选择工程文件"
                accept={importPlatform === 'mcgs' ? '.mcp' : '.emtp,.cmtp'}
                disabled={importBusy}
                onSelect={file => {
                  void (importPlatform === 'mcgs' ? onImportMcgsFile(file) : onImportWeintekFile(file, weintekMode))
                }}
              />
            </div>
          </div>
        )}

      </div>
    </Dialog>
  )
}
