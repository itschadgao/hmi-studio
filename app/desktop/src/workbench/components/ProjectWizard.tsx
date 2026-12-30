import { Dialog, TextField, Select, FileField, RadioField } from '../../ui-kit/index.tsx'
import { useMemo, useRef, useState, type FormEvent } from 'react'
import { IconCheckOutlineRegular } from '../../ui-primitives.ts'
import { nativePathFor, type HmiWorkspace, type createHmiApi } from '../api/hmiApi.ts'
import { blankProject, defaultMcgsResolution, industries, palettes, type Project, type ProjectDesign } from '../domain/model.ts'
import type { NativeImportInfo } from '../domain/live.ts'
import { readyPlatforms } from '../domain/platforms.ts'
import { createIndustryProject } from '../domain/industryTemplates.ts'
import { industryTemplates } from '../domain/industryCatalog.ts'
import { TemplateThumbnail } from './TemplateThumbnail.tsx'
import { ResolutionSelect } from './ResolutionSelect.tsx'
import styles from './Workbench.module.css'

interface Props {
  readonly workspace: HmiWorkspace
  readonly api: ReturnType<typeof createHmiApi>
  readonly weintekAvailable: boolean
  /** Start with this name on the Weintek platform, chosen on the new project page. */
  readonly weintekName?: string | undefined
  readonly onEnableWeintek: () => Promise<void>
  readonly onClose: () => void
  readonly onCreated: (project: Project, info?: NativeImportInfo) => void
}

const labels = ['工程与设备', '行业与风格', '确认创建']

export function ProjectWizard({ workspace, api, weintekAvailable, weintekName, onEnableWeintek, onClose, onCreated }: Props) {
  const [step, setStep] = useState(0)
  const [name, setName] = useState(weintekName ?? '')
  const [platform, setPlatform] = useState<NonNullable<Project['targetPlatform']>>(weintekName ? 'weintek' : 'mcgs')
  const [template, setTemplate] = useState('')
  const [mcgsScreen, setMcgsScreen] = useState(defaultMcgsResolution)
  const [templateScreen, setTemplateScreen] = useState(defaultMcgsResolution)
  const screen = platform === 'weintek' ? templateScreen : platform === 'flexem' ? { width: 1024, height: 600 } : mcgsScreen
  const selectedPlatform = readyPlatforms.find(item => item.id === platform)!
  const [design, setDesign] = useState<ProjectDesign>({ deviceModel: '', industry: 'general', style: 'light' })
  const [useIndustryTemplate, setUseIndustryTemplate] = useState(false)
  const previews = useMemo(() => industryTemplates.map(item => ({ ...item,
    project: createIndustryProject(item.name, { deviceModel: '', industry: item.id,
      style: useIndustryTemplate && design.industry === item.id ? design.style : item.defaultStyle }, screen, platform),
  })), [design.industry, design.style, useIndustryTemplate, screen.width, screen.height, platform])
  const chosenTemplate = useIndustryTemplate ? previews.find(item => item.id === design.industry) : undefined
  const generated = chosenTemplate?.project
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const palette = palettes[design.style]

  async function run(action: () => Promise<void>): Promise<void> {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function advance(event: FormEvent): void {
    event.preventDefault()
    void run(async () => {
      if (step === 0) {
        if (!name.trim()) throw new Error('请输入工程名称')
        if (platform === 'weintek' && !weintekAvailable) throw new Error('请先启用威纶通离线组件')
        if (platform === 'weintek') setTemplateScreen(await api.inspectTemplate(template.trim()))
        setStep(1)
      } else if (step === 1) {
        setStep(2)
      } else if (platform !== 'weintek') {
        onCreated(await api.createProject(generated ? { ...generated, name: name.trim(), design } : { ...blankProject(name.trim(), design, screen), targetPlatform: platform }))
      } else {
        const created = await api.createFromTemplate(template.trim(), {
          name: name.trim(), screen, design, background: palette.background,
          ...(generated ? { pages: generated.pages, variables: generated.variables } : {}),
        })
        onCreated(created.project, created.info)
      }
    })
  }

  return (
    <Dialog bare open title="新建工程" onOpenChange={open => { if (!open && !pending.current) onClose() }}>
      <form onSubmit={advance}>
        <header><h2 id="hmi-wizard-title">新建工程</h2><span>所属项目：{workspace.id === 'local' ? '本机项目' : workspace.name}</span></header>
        <ol className={styles.steps} aria-label="创建步骤">
          {labels.map((label, index) => <li key={label} aria-current={step === index ? 'step' : undefined}><i aria-hidden="true">{index + 1}</i>{label}</li>)}
        </ol>
        <div className={styles.wizardBody}>
          {step === 0 && <>
            <label>工程名称<TextField label="工程名称" required value={name} autoFocus maxLength={80} onChange={setName} /></label>
            <label>平台<Select label="平台" value={platform} onChange={value=>{const item=readyPlatforms.find(candidate=>candidate.id===value);if(item)setPlatform(item.id)}} options={readyPlatforms.map(item=>({value:item.id,label:`${item.name} · ${item.editor}`}))}/></label>
            <label>触摸屏型号（选填）<TextField label="触摸屏型号（选填）" value={design.deviceModel} maxLength={80} onChange={value => setDesign({ ...design, deviceModel: value })} /></label>
            {platform === 'siemens' && <p>离线保存画布草稿。连接博途 V21.0 并选择 Unified 设备及画面后，可以同步到工程。</p>}
            {platform === 'flexem' && <p>按 FE6370WE 系列官方示例设计，画面尺寸 1024 × 600。</p>}
            {platform !== 'weintek' ? platform !== 'flexem' && <label>工程分辨率<ResolutionSelect screen={screen} onChange={setMcgsScreen} /></label> : <>
              <FileField label="官方空白模板" accept=".emtp,.cmtp" disabled={busy} onSelect={file => {
                void run(async () => setTemplate(await nativePathFor(file)))
              }} />
              <label>模板路径<TextField label="模板路径" value={template} required placeholder="EasyBuilder Pro 空白模板的 .emtp 或 .cmtp 路径"
                onChange={setTemplate} /></label>
              <p>分辨率从模板读取。</p>
              {!weintekAvailable && <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => void run(onEnableWeintek)}>启用威纶通组件</button>}
            </>}
          </>}
          {step === 1 && <>
            <fieldset><legend>起始画面</legend>
              <div className={styles.templateChoices}>
                <label className={styles.blankChoice}>
                  <RadioField label="空白创建" value="blank" name="starting-page" checked={!useIndustryTemplate} onChange={() => setUseIndustryTemplate(false)} />
                  空白创建
                </label>
                {previews.map(({ id: industry, name: title, description, defaultStyle, project }) => <label key={industry} className={styles.templateChoice}>
                  <RadioField label={title} value={industry} name="starting-page" checked={useIndustryTemplate && design.industry === industry}
                    onChange={() => { setUseIndustryTemplate(true); setDesign({ ...design, industry, style: defaultStyle }) }} />
                  <strong>{title}</strong><span>{description}</span>
                  <IconCheckOutlineRegular size={16} className={styles.templateCheck} aria-hidden="true" />
                  <TemplateThumbnail project={project} />
                </label>)}
              </div>
            </fieldset>
            {platform === 'weintek' && useIndustryTemplate && <p>威纶通的数值和状态使用本地寄存器 LW / LB，并写入地址标签库；连接 PLC 后在 EasyBuilder Pro 中改为 PLC 地址即可。</p>}

            {!generated && <label>行业<Select label="行业" value={design.industry} onChange={value=>setDesign({...design,industry:value as ProjectDesign['industry']})} options={Object.entries(industries).map(([value,label])=>({value,label}))}/></label>}
            <fieldset><legend>画面风格</legend>
              <div className={styles.paletteChoices}>
                {Object.entries(palettes).map(([value, item]) => <label key={value} className={styles.paletteChoice}>
                  <RadioField label={item.name} value={value} name="palette" checked={design.style === value}
                    onChange={() => setDesign({ ...design, style: value as ProjectDesign['style'] })} />
                  <span className={styles.palettePreview} style={{ background: item.background, color: item.text }}>
                    <i style={{ background: item.accent }} aria-hidden="true" />{item.name}
                  </span>
                </label>)}
              </div>
            </fieldset>
          </>}
          {step === 2 && <dl className={styles.wizardSummary}>
            <dt>工程</dt><dd>{name.trim()}</dd><dt>项目</dt><dd>{workspace.name}</dd>
            <dt>平台</dt><dd>{selectedPlatform.editor}</dd>
            <dt>起始画面</dt><dd>{chosenTemplate ? `${chosenTemplate.name} · ${chosenTemplate.project.pages.length} 个画面` : '空白画面'}</dd>
            <dt>触摸屏型号</dt><dd>{design.deviceModel.trim() || '未填写'}</dd>
            <dt>分辨率</dt><dd>{screen.width} × {screen.height}</dd>
            <dt>行业</dt><dd>{industries[design.industry]}</dd><dt>风格</dt><dd>{palette.name}</dd>
          </dl>}
          {error && <p role="alert" className={`${styles.banner} ${styles.bannerErr}`}>{error}</p>}
        </div>
        <footer>
          <button type="button" className={styles.btnSecondary} disabled={busy} onClick={onClose}>取消</button>
          {step > 0 && <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => { setError(''); setStep(step - 1) }}>上一步</button>}
          <button type="submit" className={styles.btnPrimary} disabled={busy}>
            {busy ? '处理中…' : step === 2 ? '创建工程' : '下一步'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
