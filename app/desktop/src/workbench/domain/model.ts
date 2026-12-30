export type Kind =
  | 'label'
  | 'rectangle'
  | 'line'
  | 'button'
  | 'numeric-display'
  | 'numeric-input'
  | 'status'

export interface Variable {
  id: string
  name: string
  type: 'number' | 'switch' | 'string'
  initial: number | string
  note: string
  /** PLC address this variable mirrors, e.g. %I0.0 or %MW10; empty when it lives only in the HMI. */
  address?: string
  /** PLC data type as written in the source point table, e.g. Bool, Int, Real. */
  plcType?: string
}

export interface Action {
  kind: 'none' | 'set' | 'navigate'
  variable: string
  value: number
  pageId: string
}

export interface Control {
  id: string
  kind: Kind
  name: string
  x: number
  y: number
  w: number
  h: number
  text: string
  fill: string
  border: string
  textColor: string
  fontSize: number
  align: 'left' | 'center' | 'right'
  binding: string
  unit: string
  decimals: number
  minimum: number
  maximum: number
  action: Action
  /** Only in an imported MCGS project: how the original draws the control. The colour fields are then not used. */
  noFill?: boolean
  noBorder?: boolean
  shape?: 'ellipse' | 'round'
}

export interface Page {
  id: string
  name: string
  background: string
  controls: Control[]
  /** Size of an imported window that differs from the panel, such as a popup. */
  screen?: { width: number; height: number }
}

export interface Project {
  schemaVersion: 1
  targetPlatform?: 'mcgs' | 'weintek' | 'siemens' | 'flexem'
  nativeSource?: 'mcgs-pro' | 'weintek-ebpro' | null
  id: string
  revision: number
  name: string
  design?: ProjectDesign
  /** PLC projects in the same workspace this project takes variables from. */
  plcProjects?: string[]
  screen: { width: number; height: number }
  variables: Variable[]
  pages: Page[]
}

export const industries = {
  general: '通用', manufacturing: '设备制造', production: '产线监控', water: '水处理', hvac: '楼宇暖通', power: '配电储能', logistics: '仓储物流', batch: '配料批次', other: '其他',
}

export const palettes = {
  light: { name: '浅色简洁', background: '#edf2f7', surface: '#ffffff', accent: '#1769c0', text: '#172b4d', border: '#d5deea' },
  dark: { name: '深色工业', background: '#181818', surface: '#272727', accent: '#117c75', text: '#e1f1ef', border: '#575757' },
  contrast: { name: '高对比', background: '#131209', surface: '#272727', accent: '#916000', text: '#ffffff', border: '#f3c940' },
}

export interface ProjectDesign {
  deviceModel: string
  industry: keyof typeof industries
  style: keyof typeof palettes
}

export interface Job {
  id: string
  projectId: string
  projectName: string
  revision: number
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  error?: string
  download?: string
  /** Copy in the project's 工程 folder. */
  saved?: string
  savedError?: string
  validation?: {
    native_controls?: number
    changed_controls?: number
    import_mode?: boolean
    pages: number
    business_variables?: number
    tables_checked?: number
    platform?: 'weintek'
    extension?: '.emtp' | '.cmtp'
    sha256: string
    host_validation: string
    byte_roundtrip: boolean
  }
}

export const uid = (): string => crypto.randomUUID().replaceAll('-', '')

export const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

export const kinds: { kind: Kind; label: string }[] = [
  { kind: 'label', label: '文字' },
  { kind: 'button', label: '按钮' },
  { kind: 'numeric-display', label: '数值显示' },
  { kind: 'numeric-input', label: '数值输入' },
  { kind: 'status', label: '状态指示' },
  { kind: 'rectangle', label: '矩形' },
  { kind: 'line', label: '直线' },
]

export const controlKindLabel = (kind: Kind): string => kinds.find(k => k.kind === kind)?.label || kind

export function newControl(kind: Kind, variables: Variable[], style: keyof typeof palettes = 'light'): Control {
  const name = controlKindLabel(kind)
  const palette = palettes[style]
  return {
    id: uid(),
    kind,
    name,
    x: 60,
    y: 100,
    w: kind === 'line' ? 240 : kind === 'status' ? 160 : 180,
    h: kind === 'line' ? 2 : kind === 'rectangle' ? 100 : 52,
    text: kind === 'button' ? '新按钮' : kind === 'label' ? '新建文字' : '',
    fill: kind === 'button' ? palette.accent : palette.surface,
    border: kind === 'button' ? palette.accent : palette.border,
    textColor: kind === 'button' ? '#ffffff' : palette.text,
    fontSize: kind === 'numeric-display' ? 32 : 22,
    align: 'center',
    binding: ['numeric-display', 'numeric-input', 'status'].includes(kind)
      ? variables.find(v => (kind === 'status' ? v.type === 'switch' : v.type !== 'string'))?.name || ''
      : '',
    unit: '',
    decimals: 1,
    minimum: 0,
    maximum: 100,
    action: { kind: 'none', variable: '', value: 1, pageId: '' },
  }
}

export const defaultMcgsResolution = { width: 800, height: 480 }

export const mcgsResolutions: readonly Project['screen'][] = [
  { width: 480, height: 272 },
  { width: 640, height: 480 },
  defaultMcgsResolution,
  { width: 800, height: 600 },
  { width: 1024, height: 600 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
]

export function blankProject(name: string = '未命名工程', design?: ProjectDesign, screen = defaultMcgsResolution): Project {
  return {
    schemaVersion: 1,
    id: '',
    revision: 0,
    name,
    ...(design ? { design } : {}),
    screen: { ...screen },
    variables: [],
    pages: [{ id: uid(), name: '主画面', background: palettes[design?.style ?? 'light'].background, controls: [] }],
  }
}

export function renameReferences(project: Project, before: string, after: string): void {
  for (const page of project.pages) {
    for (const c of page.controls) {
      if (['numeric-display', 'numeric-input', 'status'].includes(c.kind) && c.binding === before) {
        c.binding = after
      }
      if (c.kind === 'button' && c.action.kind === 'set' && c.action.variable === before) {
        c.action.variable = after
      }
    }
  }
}

export interface WorkbenchIssue {
  readonly id: string
  readonly message: string
  readonly pageId: string
  readonly controlId: string
}

export function describeProjectIssues(project: Readonly<Project> | null): WorkbenchIssue[] {
  const out: WorkbenchIssue[] = []
  if (!project) return out
  for (const p of project.pages) {
    for (const c of p.controls) {
      const add = (kind: string, message: string): void => {
        out.push({ id: p.id + ':' + c.id + ':' + kind, message, pageId: p.id, controlId: c.id })
      }
      if (['numeric-display', 'numeric-input', 'status'].includes(c.kind)
        && !project.variables.some(v => v.name === c.binding)) {
        add('binding', `${p.name} / ${c.name} 尚未绑定变量`)
      }
      if (c.action.kind === 'set' && !project.variables.some(v => v.name === c.action.variable)) {
        add('action-variable', `${c.name} 的动作需要选择变量`)
      }
      if (c.action.kind === 'navigate' && !project.pages.some(pg => pg.id === c.action.pageId)) {
        add('action-page', `${c.name} 的动作需要选择页面`)
      }
    }
  }
  return out
}

export function projectIssues(project: Project | null): string[] {
  return describeProjectIssues(project).map(issue => issue.message)
}

export const projectFingerprint = (p: Project): string => JSON.stringify({ ...p, revision: 0 })
