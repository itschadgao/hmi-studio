import { NativeSelect } from './ui-kit/NativeSelect.tsx'
import { useState } from 'react'
import { canAddEngineering, itemTypes, rowLabel, type EngineeringKind } from './projectTree.ts'
import type { Management } from './ProjectManagement.tsx'
import { usePlcLicenceState } from './plc/PlcModule.tsx'
import { IconPid } from './plc/pid/PidModule.tsx'
import { IconTimingChart } from './plc/timing/TimingModule.tsx'
import { IconStepSequence } from './plc/sequence/SequenceModule.tsx'
import { IconMotionPath, motionTabs, type MotionTab } from './plc/motion/MotionModule.tsx'
import { IconCamCurve } from './plc/cam/CamModule.tsx'
import { KitButton, TextField } from './ui-kit/index.tsx'
import styles from './EngineeringCreate.module.css'

const choices = [
  ['sim', '搭建三维场景，联动步序和设备信号', null],
  ['pid', '建立控制回路，仿真响应并整定参数', IconPid],
  ['timing', '安排机构动作，检查节拍和干涉', IconTimingChart],
  ['sequence', '定义工步、动作、转移条件与变量', IconStepSequence],
  ['cam', '编辑电子凸轮，分析运动与负载', IconCamCurve],
  ['motion', '规划点到点运动、平面轨迹和多轴协同', IconMotionPath],
] as const

export function EngineeringCreate({ hub, initial = 'sim' }: { hub: Management; initial?: EngineeringKind }) {
  const group = hub.tree.selected
  const choicesHere = group.projects.filter(canAddEngineering)
  const current = !hub.tree.browsing && !hub.projectOnly && choicesHere.find(p => p.id === hub.row?.id)
  const [target, setTarget] = useState(() => current ? current.id : choicesHere.length === 1 ? choicesHere[0]!.id : choicesHere.length ? '' : 'new')
  const [kind, choose] = useState<EngineeringKind>(initial)
  const [motionTab, chooseMotion] = useState<MotionTab>('point')
  const [name, setName] = useState('')
  const [parent, setParent] = useState('')
  const [error, setError] = useState('')
  const { locked, checked } = usePlcLicenceState()
  const selected = choicesHere.find(p => p.id === target)
  const separate = target === 'new'
  const opensMotion = kind === 'motion' && motionTab !== 'point'
  const ready = !hub.busy && (opensMotion || (checked && !locked)) && (separate ? !!name.trim() : !!selected)
  const directory = group.path || parent
  const scene = kind === 'sim' || kind === 'design'
  const submit = () => {
    if (!ready) return
    const target = separate ? { name: name.trim(), parent: directory } : selected && { row: selected }
    if (target) hub.startEngineering(kind, target, kind === 'motion' ? motionTab : undefined)
  }
  return <div className={styles.create} aria-label="调试与仿真" role="region">
    <div className={styles.fields}>
      <label className={styles.field}>所属项目
        <NativeSelect disabled={hub.busy} value={selected || separate ? target : ''} onChange={e => setTarget(e.target.value)}>
          {!selected && !separate && <option value="">选择已有项目</option>}
          {choicesHere.map(row => <option key={row.id} value={row.id}>{rowLabel(row)}</option>)}
          <option value="new">新建独立项目…</option>
        </NativeSelect>
      </label>
      {separate && <div className={styles.field}><span>项目名称</span>
        <TextField label="独立项目名称" value={name} onChange={setName} maxLength={64} placeholder="例如 包装线调试" />
      </div>}
    </div>
    {separate && <div className={styles.path}>
      <span>保存位置　{directory ? directory.replace(/[\\/]+$/, '') : '默认数据目录\\workspaces'}\{name.trim() || '项目名称'}</span>
      {!group.path && <KitButton className="desktop-button" disabled={hub.busy} onClick={() => {
        setError('')
        void window.hmiDesktop.pickWorkspace().then(path => { if (path) setParent(path) }).catch(reason => setError(String(reason)))
      }}>更改目录…</KitButton>}
    </div>}
    <p className={styles.hint}>{separate ? '新项目拥有自己的变量中心，可随后添加画面和 PLC 工程。'
      : selected ? '与「' + rowLabel(selected) + '」共用变量中心、设备台账和步序。' : '选择已启用画面与 PLC 的项目，或新建独立项目。'}</p>
    <div role="group" aria-label="调试类型" className={styles.choices}>
      {choices.map(([id, detail, Icon]) => <button type="button" key={id} aria-label={itemTypes[id]} aria-description={detail} aria-pressed={kind === id || (scene && id === 'sim')}
        disabled={hub.busy} onClick={() => choose(id)}>
        <span className={styles.icon}>{Icon ? <Icon size={20} /> : <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
          <path d="m10 1.7 7.3 4.1v8.4L10 18.3l-7.3-4.1V5.8L10 1.7Zm0 16.6V10m-7.3-4.2L10 10l7.3-4.2" /></svg>}</span>
        <span><strong>{itemTypes[id]}</strong><small>{detail}</small></span>
      </button>)}
    </div>
    {scene && <div className={styles.mode} role="group" aria-label="3D 起点">
      <label><input type="radio" name="scene-start" checked={kind === 'sim'} onChange={() => choose('sim')} />新建仿真工位</label>
      <label><input type="radio" name="scene-start" checked={kind === 'design'} onChange={() => choose('design')} />从空白装配开始</label>
    </div>}
    {kind === 'motion' && <div className={styles.mode} role="group" aria-label="运动规划起点">
      {(Object.keys(motionTabs) as MotionTab[]).map(tab => <label key={tab}>
        <input type="radio" name="motion-start" checked={motionTab === tab} disabled={hub.busy} onChange={() => chooseMotion(tab)} />
        {motionTabs[tab]}
      </label>)}
    </div>}
    {error && <p role="alert">{error}</p>}
    {locked && !opensMotion && <p role="status">{locked}。新建调试文件需要 IO 点表授权。</p>}
    <div className={styles.submit}>
      <KitButton className="desktop-button desktop-primary" disabled={!ready} onClick={submit}>
        {separate ? '创建项目并继续' : opensMotion ? '打开' + motionTabs[motionTab]
          : kind === 'design' ? '开始 3D 搭建' : (kind === 'pid' || kind === 'sim' ? '新建 ' : '新建') + itemTypes[kind]}
      </KitButton>
    </div>
  </div>
}
