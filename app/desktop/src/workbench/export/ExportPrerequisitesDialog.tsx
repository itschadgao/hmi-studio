import { Dialog, FileField, KitButton } from '../../ui-kit/index.tsx'
import { useState } from 'react'
import { nativePathFor } from '../api/hmiApi.ts'
import type { ExportPrerequisite } from './prerequisites.ts'
import styles from '../components/Workbench.module.css'
export interface PrerequisiteLabels { title: string; close: string; weintek: string; enable: string; flexem: string; license: string; retry: string; activate: string }
export function ExportPrerequisitesDialog({missing, labels, onClose, onEnableWeintek, onInstallFlexem, onRetry, onActivateLicense}: {
  missing: readonly ExportPrerequisite[]; labels: PrerequisiteLabels; onClose: () => void
  onEnableWeintek: () => Promise<void>; onInstallFlexem: (path: string) => Promise<void>; onRetry: () => void
  onActivateLicense: () => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('')
    try { await action() } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  return <Dialog bare open title={labels.title} onOpenChange={open=>{if(!open&&!busy)onClose()}}>

    <div className={styles.modalHeader}><h3>{labels.title}</h3><KitButton type="button" className={styles.btnSecondary} onClick={onClose}>{labels.close}</KitButton></div>
    <div className={styles.modalBody}>
      {missing.includes('weintek') && <div>{labels.weintek} <KitButton type="button" className={styles.btnSecondary} disabled={busy} onClick={() => void run(onEnableWeintek)}>{labels.enable}</KitButton></div>}
      {missing.includes('flexem') && <FileField label={labels.flexem} accept=".zip" disabled={busy} onSelect={file => {
        void run(async () => onInstallFlexem(await nativePathFor(file)))
      }} />}
      {missing.includes('license') && <p>{labels.license} <KitButton type="button" className={styles.btnSecondary} onClick={onActivateLicense}>{labels.activate}</KitButton></p>}
      {error && <p role="alert">{error}</p>}
      <KitButton type="button" className={styles.btnSecondary} disabled={busy} onClick={onRetry}>{labels.retry}</KitButton>
    </div>
  </Dialog>
}
