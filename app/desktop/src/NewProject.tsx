import { useRef, useState } from 'react'
import type { Management } from './ProjectManagement.tsx'
import { SupportIcon, useLocation } from './SupportProject.tsx'
import type { PlcPlatform } from './plc/api.ts'
import { cpuHint, plcPlatforms } from './plc/PlcProjects.tsx'
import { KitButton, Select, TextField } from './ui-kit/index.tsx'
import { ResolutionSelect } from './workbench/components/ResolutionSelect.tsx'
import { defaultMcgsResolution, type Project } from './workbench/domain/model.ts'
import { readyPlatforms } from './workbench/domain/platforms.ts'
import styles from './SupportProject.module.css'

type HmiPlatform = NonNullable<Project['targetPlatform']>
/** The first engineering files of a new project. */
export interface ProjectStart {
  hmi?: { platform: HmiPlatform; screen: Project['screen'] }
  plc?: { platform: PlcPlatform; cpu: string }
}

export type NewKind = 'hmi' | 'plc' | 'both' | 'blank' | 'support' | 'templates'
const kinds: [NewKind, string][] = [
  ['hmi', 'HMI 项目'], ['plc', 'PLC 项目'], ['both', 'HMI + PLC 项目'], ['blank', '空白项目'], ['support', '技术支持'], ['templates', '其他模板'],
]

export function NewProjectKinds({ kind, choose, disabled }: { kind: NewKind; choose(kind: NewKind): void; disabled: boolean }) {
  return <div className={styles.category} role="group" aria-label="项目用途">
    {kinds.map(([key, label]) => <button key={key} type="button" disabled={disabled} aria-pressed={kind === key} onClick={() => choose(key)}>
      {key === 'support' && <SupportIcon />}{label}
    </button>)}
  </div>
}

type FormKind = Extract<NewKind, 'hmi' | 'plc' | 'both' | 'blank'>
const texts: Record<FormKind, { title: string; note: string; example: string }> = {
  hmi: { title: '新建 HMI 项目', note: '建好后直接打开画面工程。以后需要 PLC 时，右键该项目，从「添加工程」加入。', example: '例如 包装机触摸屏' },
  plc: { title: '新建 PLC 项目', note: '建好后直接打开 PLC 工程，可以导入点表、编写逻辑。以后需要画面时，右键该项目，从「添加工程」加入。', example: '例如 供水泵站' },
  both: { title: '新建 HMI + PLC 项目', note: '画面工程和 PLC 工程一起建好，画面可以直接导入 PLC 点表的变量。', example: '例如 输送线' },
  blank: { title: '新建空白项目', note: '项目有自己的变量中心和设备台账。建好后右键该项目，从「添加工程」加入触摸屏、PLC 和工站。', example: '例如 包装线调试' },
}

/** A plain project folder, with its first screen and PLC engineering files when the kind asks for them. */
export function NewProjectForm({ hub, kind }: { hub: Management; kind: FormKind }) {
  const [name, setName] = useState('')
  const [parent, setLocation] = useLocation()
  const [error, setError] = useState('')
  const [brand, setBrand] = useState<HmiPlatform>('mcgs')
  const [screen, setScreen] = useState(defaultMcgsResolution)
  const [platform, setPlatform] = useState<PlcPlatform>('tia')
  const [cpu, setCpu] = useState('')
  const field = useRef<HTMLDivElement>(null)
  const text = texts[kind]
  const hmi = kind === 'hmi' || kind === 'both'
  const plc = kind === 'plc' || kind === 'both'
  return <form className={styles.form} aria-label={text.title} onSubmit={event => {
    event.preventDefault()
    if (hub.busy) return
    if (!name.trim()) {
      setError('请填写项目名称。')
      field.current?.querySelector('input')?.focus()
      return
    }
    setError('')
    hub.createProject(name.trim(), parent, {
      ...(hmi ? { hmi: { platform: brand, screen: brand === 'flexem' ? { width: 1024, height: 600 } : screen } } : {}),
      ...(plc ? { plc: { platform, cpu: cpu.trim() } } : {}),
    })
  }}>
    <p>{text.note}</p>
    <div className={styles.field} ref={field}>
      <strong>项目名称</strong>
      <TextField label="项目名称" autoFocus maxLength={64} value={name} onChange={setName} placeholder={text.example} />
    </div>
    {hmi && <div className={styles.pair}>
      <div className={styles.field}>
        <strong>触摸屏</strong>
        <Select label="触摸屏" value={brand} onChange={value => setBrand(value as HmiPlatform)}
          options={readyPlatforms.map(item => ({ value: item.id, label: `${item.name} · ${item.editor}` }))} />
      </div>
      <div className={styles.field}>
        <strong>分辨率</strong>
        {brand === 'weintek' ? <p>下一步选择 EasyBuilder Pro 空白模板，分辨率从模板读取。</p>
          : brand === 'flexem' ? <p>1024 × 600（FE6370WE 系列）</p>
            : <ResolutionSelect screen={screen} onChange={setScreen} />}
      </div>
    </div>}
    {plc && <div className={styles.pair}>
      <div className={styles.field}>
        <strong>PLC 平台</strong>
        <Select label="PLC 平台" value={platform} onChange={value => setPlatform(value as PlcPlatform)} options={plcPlatforms} />
      </div>
      <div className={styles.field}>
        <strong>CPU（选填）</strong>
        <TextField label="CPU" maxLength={64} value={cpu} onChange={setCpu} placeholder={cpuHint[platform]} />
      </div>
    </div>}
    {plc && platform === 's7_200_smart' && <p>可以使用点表、符号表导出、逻辑和工站仿真。它不支持 SCL 和 ST，因此不能使用功能块库和程序框架，也不能导出 SCL、ST。</p>}
    <div className={styles.field}>
      <strong>项目位置</strong>
      <div className={styles.location}>
        <span>{parent ? parent.replace(/[\\/]+$/, '') : '画面工坊数据目录下的 workspaces'}{name.trim() ? '\\' + name.trim() : ''}</span>
        {parent && <KitButton className="desktop-button" disabled={hub.busy} onClick={() => setLocation('')}>默认位置</KitButton>}
        <KitButton className="desktop-button" disabled={hub.busy} onClick={() => {
          setError('')
          void window.hmiDesktop.pickWorkspace().then(folder => { if (folder) setLocation(folder) })
            .catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))
        }}>更改…</KitButton>
      </div>
    </div>
    {error && <div role="alert" className="desktop-error">{error}</div>}
    <KitButton disabled={hub.busy} className="desktop-button desktop-primary" type="submit">{hub.busy ? '正在创建…' : '创建并打开'}</KitButton>
  </form>
}
