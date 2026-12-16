import { useCallback, useEffect, useMemo, useState } from 'react'
import { KitButton, Select, TextField } from '../../ui-kit/index.tsx'
import { IconCheckCircleOutlineRegular, IconFolderOpenOutlineRegular, IconWorkspaceTreeOutlineRegular } from '../../ui-primitives.ts'
import { createPlcApi, errorText, type WorkfileSummary } from '../api.ts'
import plc from '../Plc.module.css'
import {
  createFrameworkApi, defaults, platformText, type FrameworkRecord, type IoOptions, type IoSummary, type Platform,
} from './frameworkApi.ts'
import { CheckSummary, ParamFields, SourcePane, StructureList, usePreview } from './FrameworkView.tsx'
import { useTemplates } from './TemplateModule.tsx'
import styles from './Framework.module.css'

const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** The "程序框架" item of a PLC project: pick a template, fill parameters, check and generate into the project folder. */
export function ProjectFramework({ workspaceId, projectId, platform, locked, changed }: {
  workspaceId: string; projectId: string; platform: Platform; locked: string; changed?(): void
}) {
  const api = useMemo(() => createFrameworkApi(workspaceId, projectId), [workspaceId, projectId])
  const templates = useTemplates()
  const [templateId, setTemplateId] = useState('standard')
  const [values, setValues] = useState<Record<string, string>>({})
  const [history, setHistory] = useState<FrameworkRecord[] | null>(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<FrameworkRecord | null>(null)
  const [error, setError] = useState('')
  const [tables, setTables] = useState<WorkfileSummary[]>([])
  const [ioTables, setIoTables] = useState<string[]>([])
  const [alarms, setAlarms] = useState(false)
  const [fullScale, setFullScale] = useState('27648')
  const scale = Number(fullScale)
  const io: IoOptions = { io_workfiles: ioTables, alarms, full_scale: Number.isInteger(scale) && scale >= 1 && scale <= 65535 ? scale : 27648 }
  const template = templates?.find(t => t.id === templateId) ?? templates?.[0]
  const { preview, error: previewError } = usePreview(template?.id ?? '', platform, values, 0,
    (id, v) => api.preview(id, v, io), JSON.stringify(io))
  const summary = preview?.io && 'inputs' in preview.io ? preview.io as IoSummary : null
  useEffect(() => {
    createPlcApi(workspaceId, projectId).list().then(data => setTables(data.workfiles)).catch(() => setTables([]))
  }, [workspaceId, projectId])

  const load = useCallback(async () => {
    try { setHistory((await api.list()).frameworks) } catch (reason) { setError(errorText(reason)); setHistory([]) }
  }, [api])
  useEffect(() => { void load() }, [load])
  useEffect(() => { if (template) { setValues(defaults(template)); setSelected('') } }, [template?.id])

  const generate = async () => {
    if (!template) return
    setBusy(true); setError(''); setResult(null)
    try {
      setResult(await api.generate(template.id, values, io))
      await load()
      changed?.()
    } catch (reason) { setError(errorText(reason)) } finally { setBusy(false) }
  }
  const reveal = (folder?: string) => void api.reveal(folder).catch(reason => setError(errorText(reason)))

  return <section className={`${plc.detailPane} ${styles.projectPane}`} aria-labelledby="plc-framework-title">
    <header className={plc.inspectorHead}>
      <div className={plc.inspectorTitle}>
        <h2 id="plc-framework-title">程序框架</h2>
        <span>按程序模板生成{platformText[platform]}源文件到工程文件夹；平台取自“工程信息”</span>
      </div>
      <div className={plc.toolbar}>
        <KitButton className={plc.button} onClick={() => reveal()}><IconFolderOpenOutlineRegular size={14} />打开文件夹</KitButton>
        <KitButton className={plc.primary} disabled={!!locked || busy || !preview?.ok} onClick={() => void generate()}>
          <IconWorkspaceTreeOutlineRegular size={14} />{busy ? '正在生成…' : '生成'}
        </KitButton>
      </div>
    </header>
    <div className={styles.projectBody}>
      <div className={styles.projectMain}>
        {locked && <p className={plc.licence} role="status">{locked}。可以预览，生成文件需要含 IO 点表的授权。</p>}
        {error && <p className={plc.error} role="alert">{error}</p>}
        {result && <p className={styles.done} role="status"><IconCheckCircleOutlineRegular size={14} />
          已生成 {result.files} 个文件到 {result.folder}
          <KitButton className={plc.button} onClick={() => reveal(result.folder)}><IconFolderOpenOutlineRegular size={14} />打开</KitButton></p>}
        <div className={styles.controls}>
          <label className={styles.field}><span>模板</span>
            <Select label="程序模板" value={template?.id ?? ''} onChange={setTemplateId}
              options={(templates ?? []).map(t => ({ value: t.id, label: (t.builtin ? '' : '我的 · ') + t.name }))} /></label>
          {template && <ParamFields parameters={template.parameters} values={values} onChange={setValues} />}
        </div>
        {template?.description && <p className={styles.description}>{template.description}</p>}
        <div className={styles.io} role="group" aria-label="IO 映射与报警">
          <fieldset><legend>按点表写 IO 映射</legend>
            {tables.length === 0 ? <span className={plc.muted}>工程里还没有点表</span> : tables.map(t => <label key={t.filename} className={plc.check}>
              <input type="checkbox" checked={ioTables.includes(t.filename)}
                onChange={() => setIoTables(list => list.includes(t.filename) ? list.filter(n => n !== t.filename) : [...list, t.filename])} />
              {t.filename.replace(/\.points\.json$/, '')}<small>{t.points_count} 点</small>
            </label>)}
          </fieldset>
          <fieldset><legend>报警</legend>
            <label className={plc.check}><input type="checkbox" checked={alarms} onChange={() => setAlarms(on => !on)} />
              按故障信号生成报警<small>{ioTables.length ? '取自所选点表' : '取自全部点表'}</small></label>
          </fieldset>
          {ioTables.length > 0 && <label className={styles.field}><span>模拟量满量程<small>西门子 27648</small></span>
            <TextField label="模拟量满量程" value={fullScale} onChange={setFullScale} /></label>}
        </div>
        {summary && <IoReport summary={summary} />}
        <CheckSummary preview={preview} error={previewError} />
        {preview && <StructureList preview={preview} selected={selected} onSelect={setSelected} />}
        <section className={styles.history} aria-labelledby="plc-framework-history">
          <h3 id="plc-framework-history">已生成{history?.length ? `（${history.length}）` : ''}</h3>
          {!history?.length ? <p className={plc.muted}>还没有生成过。生成后文件在工程文件夹的 frameworks 下，每次一个子文件夹，附“导入说明.txt”。</p>
            : <table className={plc.table} aria-label="已生成的程序框架">
              <thead><tr><th>时间</th><th>模板</th><th>参数</th><th className={plc.num}>块</th><th aria-label="操作" /></tr></thead>
              <tbody>{history.map(h => <tr key={h.folder}>
                <td>{when(h.created_at)}</td>
                <td>{h.template_name} <small className={plc.muted}>{platformText[h.platform]}</small></td>
                <td className={plc.muted}>{Object.entries(h.values).map(([k, v]) => `${k}=${v || '空'}`).join(' ')}
                  {h.io && <small> · IO 映射 {h.io.inputs + h.io.outputs} 点{h.io.alarms ? `、报警 ${h.io.alarms} 条` : ''}</small>}</td>
                <td className={plc.num}>{h.blocks}</td>
                <td><KitButton className={styles.mini} aria-label={`打开 ${when(h.created_at)} 生成的文件夹`} onClick={() => reveal(h.folder)}>
                  <IconFolderOpenOutlineRegular size={14} /></KitButton></td>
              </tr>)}</tbody>
            </table>}
        </section>
      </div>
      <aside className={styles.projectSource} aria-label="源码预览">
        <SourcePane preview={preview} name={selected} empty={<span>选择结构中的块查看源码。</span>} />
      </aside>
    </div>
  </section>
}

/** What the point tables added: mapped points, scaling, points left out and the alarms found. */
function IoReport({ summary }: { summary: IoSummary }) {
  return <div className={styles.ioReport} aria-label="IO 映射与报警结果">
    {summary.mapping && <p>IO 映射：输入 {summary.inputs} 点、输出 {summary.outputs} 点；模拟量按量程换算 {summary.scaled} 点{summary.raw ? `，${summary.raw} 点没有量程按原始值` : ''}
      {summary.skipped_count > 0 && <>；<span className={styles.warn}>{summary.skipped_count} 点未写入</span></>}。</p>}
    {summary.skipped_count > 0 && <details><summary>未写入的点</summary>
      <ul>{summary.skipped.map(s => <li key={s.workfile + s.point + s.address}>{s.address} {s.point}：{s.reason}</li>)}</ul></details>}
    {summary.alarms.length > 0 && <details><summary>报警 {summary.alarms.length} 条（生成时附报警清单.csv）</summary>
      <table className={plc.table} aria-label="生成的报警">
        <thead><tr><th className={plc.num}>编号</th><th>报警文本</th><th>类别</th><th>触发</th><th>点</th></tr></thead>
        <tbody>{summary.alarms.map(a => <tr key={a.no}>
          <td className={plc.num}>{a.no}</td><td>{a.text}</td><td>{a.class}</td><td className={plc.mono}>{a.word}.{a.bit}</td>
          <td className={plc.mono}>{a.address} {a.point}</td></tr>)}</tbody>
      </table></details>}
  </div>
}
