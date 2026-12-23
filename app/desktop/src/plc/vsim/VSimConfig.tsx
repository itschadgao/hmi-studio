import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Dialog, KitButton, NumberField, Select, TextField } from '../../ui-kit/index.tsx'
import { IconChevronRightOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular } from '../../ui-primitives.ts'
import { createPlcApi, createPlcProjectsApi, errorText, type PlcProject, type WorkfileSummary } from '../api.ts'
import type { Sequence } from '../sequence/engine.ts'
import type { SequenceSummary } from '../sequence/sequenceApi.ts'
import plc from '../Plc.module.css'
import cam from '../cam/Cam.module.css'
import styles from './VSim.module.css'
import { ports } from './kernel/config.ts'
import { DEFAULT_RELEASE_AT, deviceNames, faultNames, issueNames, keyOf, partSpawn, type CheckIssue, type CheckResult, type Device, type DeviceKind, type Fault, type Interlock, type VSim } from './kernel/model.ts'
import { inferCylinders, newDevice, unusedId } from './deviceDefaults.ts'
import { nameSignals, signalName, takenNames } from './deviceSignals.ts'
import { VSimCamPicker } from './VSimCamPicker.tsx'
import { BindingEditor, reviewBindings } from './scene/BindingEditor.tsx'
import type { SceneInfo } from './scene/types.ts'
import type { Selection } from './scene/SceneViewport.tsx'

type Choice = { value: string; label: string }
type Props = {
  config: VSim; sequence: Sequence | null; sequences: SequenceSummary[]; checked: CheckResult | null; workspaceId: string
  change(config: VSim): void; disabled: boolean
  /** Reports signal names made up here. They join the step sequence when the station is saved. */
  generate?: ((names: string[]) => void) | undefined
  place: ConfigPlace; setPlace(place: ConfigPlace): void
  sceneInfo?: SceneInfo | undefined
  /** The 3D scene between the list and the settings. Picking a part selects its device. */
  scene?: ((selection: Selection | null, pick: (selection: Selection | null) => void) => ReactNode) | undefined
}
type Section = 'devices' | 'quality' | 'interlocks' | 'faults'
/** What the settings page shows. The station keeps it while other tabs are open. */
export type ConfigPlace = { section: Section; index: number }
const sectionNames: Record<Section, string> = { devices: '设备', quality: '质量规则', interlocks: '互锁', faults: '故障' }
const emptyHints: Record<Section, string> = {
  devices: '选择设备类型后添加，输入输出信号会自动生成，保存时加到逻辑。逻辑里已有信号时，可在设备中改选，或按点名识别气缸。',
  quality: '按工件属性判定出口质量，例如 Part.fill >= 495 AND Part.fill <= 505。',
  interlocks: '填写禁止成立的表达式，例如 CylX.moving AND CylZ.pos > 0.05。互斥输出可写作 Y_Ext AND Y_Ret。',
  faults: '保存故障后，可在运行时单独注入，也可执行故障扫描。',
}

const blank = { value: '', label: '请选择' }
const kinds = Object.entries(deviceNames).map(([value, label]) => ({ value, label }))
const variant = <T extends string>(choice: string, _captions: Record<T, string>): T => choice as T
const options = <T extends string>(captions: Record<T, string>) => Object.entries<string>(captions).map(([value, label]) => ({ value, label }))
const valves = { single: '单电控', double: '双电控' } as const
const pushes = { reject: '剔除不良品', sort: '分拣' } as const
const jaws = { jaw: '夹爪', vacuum: '吸盘' } as const
const ends = { remove: '移出带面', stop: '停在末端' } as const
const presses = { switch: '保持', button: '按下后自动松开' } as const
const modes = { manual: '手动', pulse: '定时脉冲', follow: '表达式跟随' } as const
const expects = { alarm: '必须报警', any: '允许正常完成' } as const
const portNames: Record<string, string> = {
  extend: '伸出输出', retract: '缩回输出', extended: '伸出到位输入', retracted: '缩回到位输入',
  close: '夹紧输出', open: '张开输出', closed: '夹紧到位输入', opened: '张开到位输入', part: '有料输入',
  run: '运行输出', reverse: '反向输出', start: '启动输出', target: '目标位置变量', home: '回零输出',
  done: '完成输入', busy: '忙碌输入', actual: '实际位置输入', input: '写入的逻辑输入',
  valve: '主阀输出', fine: '慢加阀输出', full: '到量输入', amount: '已灌量输入 (Real)',
  engage: '耦合输出', inSync: '同步输入',
  dispense: '出标输出', gap: '间隙检测输入', low: '标签将尽输入', ready: '就绪输入',
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className={cam.field}><span>{label}</span>{children}</label>
}
function Text({ label, value, put, max = 64, placeholder, disabled }: {
  label: string; value: string; put(v: string): void; max?: number; placeholder?: string; disabled: boolean
}) {
  return <Field label={label}><TextField label={label} value={value} onChange={put} maxLength={max} disabled={disabled}
    {...(placeholder ? { placeholder } : {})} /></Field>
}
function Numeric({ label, value, put, disabled, step = .01 }: { label: string; value: number; put(v: number): void; disabled: boolean; step?: number }) {
  return <div className={styles.numberField}><NumberField label={label} value={value} onChange={put} step={step} disabled={disabled} /></div>
}
function Picker({ label, value, put, choices, disabled }: {
  label: string; value: string; put(v: string): void; choices: Choice[]; disabled: boolean
}) {
  const current = choices.find(c => keyOf(c.value) === keyOf(value))
  return <Field label={label}><Select label={label} value={current?.value ?? value} onChange={put}
    options={current || !value ? choices : [{ value, label: value + '（未匹配）' }, ...choices]} disabled={disabled} /></Field>
}

export function VSimConfig({ config, sequence, sequences, checked, change, disabled, workspaceId, generate, place, setPlace, sceneInfo, scene }: Props) {
  const taken = useMemo(() => takenNames(config, sequence), [config, sequence])
  const [kind, setKind] = useState<DeviceKind>('cylinder')
  const [infer, setInfer] = useState(false)
  const [more, setMore] = useState(false)
  const unlinked = !sequences.some(row => row.id === config.sequenceId)
  const settings = more || unlinked
  const [node, setNode] = useState<string>()
  const [binding, setBinding] = useState(false)
  const [checks, setChecks] = useState(false)
  const current = useRef<HTMLButtonElement>(null)
  const { section } = place
  const lists = { devices: config.devices, quality: config.quality ?? [], interlocks: config.interlocks, faults: config.faults }
  const rows = lists[section]
  const index = Math.min(place.index, rows.length - 1)
  const row = rows[index]
  useEffect(() => { current.current?.scrollIntoView?.({ block: 'nearest' }) }, [section, index])

  const show = (next: Section, at = 0) => { setNode(undefined); setPlace({ section: next, index: at }) }
  const replace = <T,>(list: T[], value: T) => list.map((old, i) => i === index ? value : old)
  const add = () => {
    if (section === 'devices') {
      const { device, names } = nameSignals(newDevice(kind, config.devices), generate ? taken : new Set())
      generate?.(names)
      change({ ...config, devices: [...config.devices, generate ? device : newDevice(kind, config.devices)] })
    } else if (section === 'quality') {
      change({ ...config, quality: [...lists.quality, { id: unusedId('quality', lists.quality), name: '新质量规则', expr: '' }] })
    } else if (section === 'interlocks') {
      change({ ...config, interlocks: [...config.interlocks, { id: unusedId('lock', config.interlocks), name: '新互锁', never: 'FALSE' }] })
    } else {
      change({ ...config, faults: [...config.faults, { id: unusedId('fault', config.faults), name: '新故障', kind: 'stuck_off', target: '', expect: 'alarm' }] })
    }
    show(section, rows.length)
  }
  const removeRow = () => {
    change({ ...config, [section]: rows.filter((_, i) => i !== index) })
    show(section, Math.max(0, Math.min(index, rows.length - 2)))
  }
  const issuesOf = (part: Section, id: string) => (checked?.issues ?? []).filter(issue =>
    issue.path?.startsWith(part + '.' + id + '.') || issue.path === part + '.' + id
      || part === 'devices' && !!issue.device && !/^(quality|interlocks|faults)\./.test(issue.path ?? '') && keyOf(issue.device) === keyOf(id))
  const locate = (issue: CheckIssue): (() => void) | undefined => {
    for (const part of Object.keys(sectionNames) as Section[]) {
      const at = lists[part].findIndex(item => issuesOf(part, item.id).includes(issue))
      if (at >= 0) return () => show(part, at)
    }
    return undefined
  }
  const item = (at: number, title: string, note: string) => {
    const problems = issuesOf(section, rows[at]!.id)
    const level = problems.some(issue => issue.level === 'error') ? 'error' : problems.length ? 'warn' : undefined
    return <li key={at}><button type="button" ref={at === index ? current : undefined} aria-current={at === index || undefined} onClick={() => show(section, at)}>
      <strong>{title}</strong>{level && <i data-level={level} role="img" aria-label={level === 'error' ? '有错误' : '有提醒'} />}<small>{note}</small>
    </button></li>
  }
  const problems = row ? issuesOf(section, row.id) : []
  const device = section === 'devices' ? config.devices[index] : undefined
  const quality = section === 'quality' ? lists.quality[index] : undefined
  const interlock = section === 'interlocks' ? config.interlocks[index] : undefined
  const fault = section === 'faults' ? config.faults[index] : undefined

  const showBinding = binding && !!sceneInfo
  const bindingIssues = sceneInfo ? reviewBindings(sceneInfo, config).diagnostics.length : 0
  const selection: Selection | null = device ? { device: device.id, ...(node ? { node } : {}) } : null
  const pick = (next: Selection | null) => {
    if (!next) { setNode(undefined); return }
    const at = config.devices.findIndex(item => keyOf(item.id) === keyOf(next.device))
    if (at >= 0) setPlace({ section: 'devices', index: at })
    setNode(next.node)
  }

  return <div className={styles.configTab}>
    <div className={styles.workspace}>
      <div className={styles.configBar}>
        <div className={plc.segmented} role="group" aria-label="配置内容">
          {(Object.keys(sectionNames) as Section[]).map(key => <button type="button" key={key} aria-pressed={section === key} onClick={() => { if (section !== key) show(key) }}>
            {sectionNames[key]}{lists[key].length > 0 && <b className={styles.count}>{lists[key].length}</b>}</button>)}
        </div>
        <div className={plc.toolbar}>
          {section === 'devices' && <>
            <KitButton className={plc.button} disabled={disabled || !sequence} onClick={() => setInfer(true)}>识别气缸…</KitButton>
            <Select label="添加设备类型" value={kind} onChange={v => setKind(v as DeviceKind)} options={kinds} disabled={disabled} />
          </>}
          <KitButton className={plc.button} disabled={disabled || rows.length >= 128} onClick={add}>
            <IconPlusOutlineRegular size={14} />{'添加' + sectionNames[section]}</KitButton>
          <KitButton className={plc.button} aria-expanded={settings} disabled={unlinked} onClick={() => setMore(!more)}>工站设置</KitButton>
        </div>
      </div>
      {settings && <div className={styles.station}>
        <Text label="工站名称" value={config.name} put={name => change({ ...config, name })} disabled={disabled} />
        <Picker label="关联逻辑" value={config.sequenceId} put={sequenceId => change({ ...config, sequenceId })} disabled={disabled}
          choices={sequences.map(s => ({ value: s.id, label: s.name }))} />
        <Text label="说明" value={config.description} put={description => change({ ...config, description })} disabled={disabled} max={500} />
        <Numeric label="随机种子" step={1} value={config.seed} put={seed => change({ ...config, seed })} disabled={disabled} />
      </div>}
      <div className={styles.configBody} data-scene={!!scene || undefined}>
        <nav className={styles.configList} aria-label={sectionNames[section] + '列表'}>
          {!row && <p>{emptyHints[section]}</p>}
          {section === 'devices' ? kinds.map(({ value, label }) => {
            const group = config.devices.map((d, at) => ({ d, at })).filter(entry => entry.d.kind === value)
            return group.length > 0 && <section key={value} aria-label={label}><h4>{label} <small>{group.length}</small></h4>
              <ul>{group.map(({ d, at }) => item(at, d.name || '未命名设备', d.id))}</ul></section>
          }) : <ul>{section === 'faults' ? config.faults.map((f, at) => item(at, f.name || '未命名故障', faultNames[f.kind]))
            : (section === 'quality' ? lists.quality : config.interlocks).map((r, at) => item(at, r.name || '未命名', ''))}</ul>}
        </nav>
        {scene && <div className={styles.configScene}>{scene(selection, pick)}</div>}
        <section className={styles.configDetail} aria-label={showBinding ? '场景绑定' : sectionNames[section] + '参数'}>
          {sceneInfo && <div className={plc.segmented + ' ' + styles.detailViews} role="group" aria-label="右侧内容">
            <button type="button" aria-pressed={!showBinding} onClick={() => setBinding(false)}>参数</button>
            <button type="button" aria-pressed={showBinding} onClick={() => setBinding(true)}>场景绑定
              {bindingIssues > 0 && <b className={styles.count} aria-label={bindingIssues + ' 项需检查'}>{bindingIssues}</b>}</button>
          </div>}
          {showBinding ? <BindingEditor key={sceneInfo.revision} info={sceneInfo} draft={config} disabled={disabled} change={change}
            picked={node ?? config.scene.bindings.find(item => keyOf(item.device) === keyOf(device?.id ?? ''))?.node} />
          : !row ? <p className={plc.muted}>{section === 'devices' && scene ? '添加设备后在这里设置参数。' : '添加后在这里填写。'}</p> : <>
          <div className={styles.sectionHead}>
            <h3>{row.name || '未命名'}{device && <small>{deviceNames[device.kind]}</small>}</h3>
            <KitButton className={plc.button} disabled={disabled} onClick={removeRow}><IconTrashOutlineRegular size={14} />{'移除' + sectionNames[section]}</KitButton>
          </div>
          {problems.length > 0 && <ul className={styles.checks + ' ' + styles.rowChecks} aria-label="当前项的检查结果">{problems.map((issue, i) =>
            <li key={i} data-error={issue.level === 'error' || undefined}><strong>{issueNames[issue.kind]}</strong><span>{issue.text}</span></li>)}</ul>}
          <div className={styles.recordBody} key={section + index}>
            {device && <DeviceFields device={device} all={config.devices} sequence={sequence} disabled={disabled} workspaceId={workspaceId} taken={taken} generate={generate}
              change={value => change({ ...config, devices: replace(config.devices, value) })} />}
            {quality && <div className={styles.expression}>
              <Text label="规则名称" value={quality.name} put={name => change({ ...config, quality: replace(lists.quality, { ...quality, name }) })} disabled={disabled} />
              <Text label="合格条件" value={quality.expr} put={expr => change({ ...config, quality: replace(lists.quality, { ...quality, expr }) })}
                disabled={disabled} max={1000} placeholder="Part.ok" />
            </div>}
            {interlock && <div className={styles.expression}><InterlockFields row={interlock} disabled={disabled}
              change={value => change({ ...config, interlocks: replace(config.interlocks, value) })} /></div>}
            {fault && <FaultFields key={fault.id} row={fault} config={config} sequence={sequence} disabled={disabled}
              change={value => change({ ...config, faults: replace(config.faults, value) })} />}
            {(quality || interlock) && <p className={cam.hint}>{emptyHints[section]}</p>}
          </div></>}
        </section>
      </div>
      <section className={styles.waves} aria-label="配置检查">
        <div className={styles.wavesHead}>
          <button type="button" aria-expanded={checks} disabled={!checked?.issues.length} onClick={() => setChecks(!checks)}>
            {!!checked?.issues.length && <IconChevronRightOutlineRegular size={14} />}
            <span className={checked?.errors ? plc.error : undefined}>{!checked ? '选择一个已保存的逻辑开始检查'
              : checked.issues.length ? checked.errors + ' 个错误，' + checked.warnings + ' 个提醒' : '配置通过'}</span></button>
        </div>
        {checks && !!checked?.issues.length && <ul className={styles.checks + ' ' + styles.checkList}>{checked.issues.map((issue, k) => {
          const go = locate(issue)
          const text = <><strong>{issueNames[issue.kind]}</strong><span>{issue.device ? issue.device + ' · ' : ''}{issue.text}</span></>
          return <li key={k} data-error={issue.level === 'error' || undefined}>
            {go ? <button type="button" className={styles.issueButton} onClick={go}>{text}</button> : text}</li>
        })}</ul>}
      </section>
    </div>
    {infer && sequence && <InferDialog sequence={sequence} devices={config.devices} workspaceId={workspaceId} close={() => setInfer(false)}
      accept={found => {
        change({ ...config, devices: [...config.devices, ...found].slice(0, 128) }); setInfer(false)
        if (found.length) show('devices', config.devices.length)
      }} />}
  </div>
}

function DeviceFields({ device: d, all, sequence, change, disabled, workspaceId, taken, generate }: {
  device: Device; all: Device[]; sequence: Sequence | null; change(d: Device): void; disabled: boolean; workspaceId: string
  taken: Set<string>; generate: Props['generate']
}) {
  const ref = (field: string, name: string | undefined, choices: Choice[]) =>
    <Picker key={field} label={portNames[field] ?? field} value={name ?? ''} put={value => { note(value); change({ ...d, [field]: value }) }}
      choices={choices} disabled={disabled} />
  // A port without a signal offers to create one.
  const fresh = (port: string, name: string | undefined): Choice[] => {
    if (name || !generate) return []
    const value = signalName(d, port, taken)
    return [{ value, label: '新建 ' + value }]
  }
  const note = (value: string) => { if (value && !taken.has(keyOf(value))) generate?.([value]) }
  const refs = ports(d).filter(p => !p.path.startsWith('params.') && !(d.kind === 'cylinder' && p.path === 'retract' && d.params.solenoid === 'single'))
  const available = (write: boolean, types: readonly string[]) => (sequence?.variables ?? [])
    .filter(v => (v.dir === 'input') === write && types.includes(v.type)).map(v => ({ value: v.name, label: v.name }))
  const choice = (device: Device): Choice => ({ value: device.id, label: device.name + ' · ' + device.id })
  const conveyors = all.filter(d => d.kind === 'conveyor')
  const belts = conveyors.map(choice)
  const number = (label: string, value: number, put: (v: number) => void, step = .01) => <Numeric key={label} label={label} value={value} put={put} disabled={disabled} step={step} />
  const pick = (label: string, value: string, choices: Choice[], put: (v: string) => void) =>
    <Picker key={label} label={label} value={value} choices={choices} put={put} disabled={disabled} />

  function parameters() {
    switch (d.kind) {
      case 'cylinder': {
        const p = d.params, set = (patch: Partial<typeof p>) => change({ ...d, params: { ...p, ...patch } })
        const { reject, cut, ...base } = p
        return <>
          {pick('电控方式', p.solenoid, options(valves), v => set({ solenoid: variant(v, valves) }))}
          {number('伸出 (ms)', p.tExtend, tExtend => set({ tExtend }))}{number('缩回 (ms)', p.tRetract, tRetract => set({ tRetract }))}
          {number('行程 (mm)', p.stroke, stroke => set({ stroke }))}{number('到位端区比例', p.sensorBand ?? .02, sensorBand => set({ sensorBand }))}
          {pick('推出工件的输送带', reject?.conveyor ?? '', [{ value: '', label: '无' }, ...belts], conveyor => {
            if (conveyor) set({ reject: { ...reject, at: reject?.at ?? 0, tolerance: reject?.tolerance ?? 20, conveyor } })
            else change({ ...d, params: { ...base, ...(cut ? { cut } : {}) } })
          })}
          {reject && <>{pick('推出用途', reject.use ?? 'reject', options(pushes), use => {
              const { use: _, ...site } = reject
              set({ reject: use === 'sort' ? { ...site, use } : site })
            })}
            {number('推出位置 (mm)', reject.at, at => set({ reject: { ...reject, at } }))}
            {number('推出公差 (mm)', reject.tolerance, tolerance => set({ reject: { ...reject, tolerance } }))}</>}
          {pick('切断材料线', cut?.strip ?? '', [{ value: '', label: '无' },
            ...conveyors.filter(belt => belt.params.spawn?.mode === 'strip').map(choice)], strip => {
            if (strip) set({ cut: { ...cut, strip, at: cut?.at ?? 0 } })
            else change({ ...d, params: { ...base, ...(reject ? { reject } : {}) } })
          })}
          {cut && <>
            {number('切点 (mm)', cut.at, at => set({ cut: { ...cut, at } }))}
            {pick('承载跟随轴', cut.carriage ?? '', [{ value: '', label: '固定切刀' }, ...all.filter(d => d.kind === 'follower').map(choice)],
              carriage => set({ cut: { strip: cut.strip, at: cut.at, ...(carriage ? { carriage } : {}) } }))}
          </>}
        </>
      }
      case 'gripper': {
        const p = d.params, set = (patch: Partial<typeof p>) => change({ ...d, params: { ...p, ...patch } })
        const { pickFrom, dropTo, ...base } = p
        return <>
          {pick('夹持方式', p.kind, options(jaws), v => set({ kind: variant(v, jaws) }))}
          {number('闭合 (ms)', p.tClose, tClose => set({ tClose }))}{number('张开 (ms)', p.tOpen, tOpen => set({ tOpen }))}
          {number('放料张开比例', p.releaseAt ?? DEFAULT_RELEASE_AT, releaseAt => set({ releaseAt }))}
          {pick('拾取输送带', pickFrom?.device ?? '', [{ value: '', label: '无' }, ...belts], device => {
            if (device) set({ pickFrom: { device, at: 0, tolerance: pickFrom?.tolerance ?? 50 } })
            else change({ ...d, params: { ...base, ...(dropTo ? { dropTo } : {}) } })
          })}
          {pickFrom && <>{number('拾取位置 (mm)', pickFrom.at, at => set({ pickFrom: { ...pickFrom, at } }))}
            {number('拾取公差 (mm)', pickFrom.tolerance, tolerance => set({ pickFrom: { ...pickFrom, tolerance } }))}</>}
          {pick('放料输送带', dropTo?.device ?? '', [{ value: '', label: '独立出料位' }, ...belts], device => {
            if (device) set({ dropTo: { device, at: 0 } })
            else change({ ...d, params: { ...base, ...(pickFrom ? { pickFrom } : {}) } })
          })}
          {dropTo && number('放料位置 (mm)', dropTo.at, at => set({ dropTo: { ...dropTo, at } }))}
        </>
      }
      case 'conveyor': {
        const p = d.params, set = (patch: Partial<typeof p>) => change({ ...d, params: { ...p, ...patch } })
        const spawn = partSpawn(p.spawn), strip = p.spawn?.mode === 'strip' ? p.spawn : undefined
        const defects = spawn?.defects ?? []
        return <>
          {number('带长 (mm)', p.length, length => set({ length }))}{number('带速 (mm/s)', p.speed, speed => set({ speed }))}
          {number('工件长度 (mm)', p.partLength ?? 50, partLength => set({ partLength }))}
          {pick('带末端处理', p.exit, options(ends), v => set({ exit: variant(v, ends) }))}
          {pick('来料方式', strip ? 'strip' : spawn ? 'parts' : 'none',
            [{ value: 'none', label: '无自动来料' }, { value: 'parts', label: '离散工件' }, { value: 'strip', label: '连续料' }],
            v => set({ spawn: v === 'strip' ? strip ?? { mode: 'strip' } : v === 'parts' ? spawn ?? { interval: 2000, jitter: 0, maxParts: 8 } : null }))}
          {strip && pick('成品输送带', strip.outfeed ?? '', [{ value: '', label: '本带出料' },
            ...conveyors.filter(belt => belt.params.spawn?.mode !== 'strip').map(choice)],
            outfeed => set({ spawn: { mode: 'strip', ...(outfeed ? { outfeed } : {}) } }))}
          {spawn && <>
            {number('来料间隔 (ms)', spawn.interval, interval => set({ spawn: { ...spawn, interval } }))}
            {number('来料抖动 (ms)', spawn.jitter, jitter => set({ spawn: { ...spawn, jitter } }))}
            {number('带上数量上限', spawn.maxParts, maxParts => set({ spawn: { ...spawn, maxParts } }), 1)}
            <div className={styles.full}>
              <div className={styles.sectionHead}><h4>来料不良</h4><KitButton className={plc.button} disabled={disabled}
                onClick={() => {
                  const attr = defects.length ? unusedId('ok', defects.map(item => ({ id: item.attr }))) : 'ok'
                  set({ spawn: { ...spawn, defects: [...defects, { attr, rate: .1 }] } })
                }}>添加不良属性</KitButton></div>
              {defects.map((defect, index) => {
                const update = (patch: Partial<typeof defect>) => set({ spawn: {
                  ...spawn, defects: defects.map((row, i) => i === index ? { ...row, ...patch } : row),
                } })
                return <div className={styles.inlineRow} key={index}>
                  <Text label="属性名" value={defect.attr} put={attr => update({ attr })} disabled={disabled} />
                  {number('不良比例 (0–1)', defect.rate, rate => update({ rate }))}
                  <KitButton className={plc.iconAction} aria-label={'移除不良属性 ' + defect.attr} disabled={disabled}
                    onClick={() => {
                      const { defects: _removed, ...base } = spawn
                      const remaining = defects.filter((_, i) => i !== index)
                      set({ spawn: remaining.length ? { ...base, defects: remaining } : base })
                    }}>
                    <IconTrashOutlineRegular size={14} />
                  </KitButton>
                </div>
              })}
            </div>
          </>}
          <div className={styles.full}>
            <div className={styles.sectionHead}><h4>光电</h4><KitButton className={plc.button} disabled={disabled || p.sensors.length >= 128}
              onClick={() => {
                const id = unusedId('PE', p.sensors), input = generate ? signalName(d, id, taken) : ''
                note(input)
                set({ sensors: [...p.sensors, { id, at: 0, input }] })
              }}>添加光电</KitButton></div>
            {p.sensors.map((s, index) => {
              const update = (patch: Partial<typeof s>) => set({ sensors: p.sensors.map((row, i) => i === index ? { ...row, ...patch } : row) })
              return <div className={styles.inlineRow} key={index}>
                <Text label="光电 ID" value={s.id} put={id => update({ id })} disabled={disabled} />
                {number('位置 (mm)', s.at, at => update({ at }))}
                {pick('光电输入', s.input, [blank, ...fresh(s.id, s.input), ...available(true, ['Bool'])], input => { note(input); update({ input }) })}
                <KitButton className={plc.iconAction} aria-label={'移除光电 ' + s.id} disabled={disabled}
                  onClick={() => set({ sensors: p.sensors.filter((_, i) => i !== index) })}><IconTrashOutlineRegular size={14} /></KitButton>
                <div className={styles.full}><Text label="工件条件" value={s.when ?? ''} put={when => {
                  if (when) update({ when })
                  else {
                    const { when: _removed, ...base } = s
                    set({ sensors: p.sensors.map((row, i) => i === index ? base : row) })
                  }
                }}
                  placeholder="Part.ok" disabled={disabled} max={1000} /></div>
              </div>
            })}
          </div>
        </>
      }
      case 'axis': {
        const p = d.params
        const fields = { min: '下限 (mm)', max: '上限 (mm)', v: '速度 (mm/s)', a: '加速度 (mm/s²)', d: '减速度 (mm/s²)', j: '跃度 (mm/s³)' } as const
        return (Object.keys(fields) as (keyof typeof p)[]).map(k => number(fields[k], p[k], value => change({ ...d, params: { ...p, [k]: value } })))
      }
      case 'follower': {
        const p = d.params, set = (patch: Partial<typeof p>) => change({ ...d, params: { ...p, ...patch } })
        const { master, coupling } = p
        return <>
          {pick('主轴来源', 'conveyor' in master ? 'belt' : 'virtual',
            [{ value: 'belt', label: '输送带' }, { value: 'virtual', label: '虚拟主轴' }], mode => {
              set({ master: mode === 'belt' ? { conveyor: '' } : { virtual: { speed: 500 } } })
            })}
          {'conveyor' in master ? pick('主轴输送带', master.conveyor, [blank, ...belts], conveyor => set({ master: { conveyor } }))
            : number('主轴速度 (mm/s)', master.virtual.speed, speed => set({ master: { virtual: { speed } } }))}
          {pick('耦合方式', coupling.mode, [{ value: 'gear', label: '电子齿轮' }, { value: 'cam', label: '电子凸轮' }],
            mode => set({ coupling: mode === 'cam' ? { mode, masterCycle: 1000, cam: null } : { mode: 'gear', ratio: 1 } }))}
          {coupling.mode === 'gear' ? number('齿轮比', coupling.ratio, ratio => set({ coupling: { ...coupling, ratio } }))
            : number('主轴周期走长 (mm)', coupling.masterCycle, masterCycle => set({ coupling: { ...coupling, masterCycle } }))}
          {number('同步速度容差 (%)', p.syncTol, syncTol => set({ syncTol }))}
          {number('回零速度 (mm/s)', p.v, v => set({ v }))}
          {number('加速度 (mm/s²)', p.a, a => set({ a }))}
          {number('下限 (mm)', p.min, min => set({ min }))}
          {number('上限 (mm)', p.max, max => set({ max }))}
          {coupling.mode === 'cam' && <VSimCamPicker key={workspaceId + ':' + d.id} workspaceId={workspaceId} snapshot={coupling.cam}
            change={cam => set({ coupling: { ...coupling, cam } })} disabled={disabled} />}
        </>
      }
      case 'doser': {
        const p = d.params, set = (patch: Partial<typeof p>) => change({ ...d, params: { ...p, ...patch } })
        return <>
          {pick('灌装输送带', p.conveyor, [blank, ...belts], conveyor => set({ conveyor }))}
          {number('灌装位置 (mm)', p.at, at => set({ at }))}
          {number('灌装公差 (mm)', p.tolerance, tolerance => set({ tolerance }))}
          {number('主阀流量 (单位/s)', p.flow, flow => set({ flow }))}
          {d.fine && number('慢加流量 (单位/s)', p.fineFlow ?? 0, fineFlow => set({ fineFlow }))}
          {number('到量设定', p.fullAt, fullAt => set({ fullAt }))}
          {number('关阀余量', p.afterflow, afterflow => set({ afterflow }))}
          {number('流量和余量波动 (%)', p.jitter, jitter => set({ jitter }))}
          <Text label="计量属性名" value={p.attr ?? ''} put={attr => {
            if (attr) set({ attr })
            else {
              const { attr: _removed, ...base } = p
              change({ ...d, params: base })
            }
          }} placeholder="fill" disabled={disabled} />
        </>
      }
      case 'labeler': {
        const p = d.params, set = (patch: Partial<typeof p>) => change({ ...d, params: { ...p, ...patch } })
        const speed = p.speed
        return <>
          {pick('贴标输送带', p.conveyor, [blank, ...belts], conveyor => set({ conveyor }))}
          {number('剥标板位置 (mm)', p.at, at => set({ at }))}
          {number('标签长度 (mm)', p.labelLength, labelLength => set({ labelLength }))}
          {pick('出标速度模式', 'follow' in speed ? 'follow' : 'fixed',
            [{ value: 'follow', label: '跟随输送带' }, { value: 'fixed', label: '固定速度' }],
            mode => set({ speed: mode === 'follow' ? { follow: 1 } : { fixed: 125 } }))}
          {'follow' in speed ? number('跟随比例', speed.follow, follow => set({ speed: { follow } }))
            : number('出标速度 (mm/s)', speed.fixed, fixed => set({ speed: { fixed } }))}
          {number('出标加速度 (mm/s²)', p.a, a => set({ a }))}
          {number('标签张数（0 为不限）', p.stock, stock => set({ stock }), 1)}
          {number('将尽阈值（张）', p.lowAt, lowAt => set({ lowAt }), 1)}
          {number('速度匹配容差 (%)', p.speedTol, speedTol => set({ speedTol }))}
        </>
      }
      case 'signal': {
        const p = d.params
        return <>
          {pick('信号模式', p.mode, options(modes), mode => change({ ...d, params: mode === 'pulse' ? { mode, at: 0, width: 100, every: 0 }
            : mode === 'follow' ? { mode, expr: 'FALSE', delay: 0 } : { mode: 'manual' } }))}
          {p.mode === 'manual' && <>
            {pick('操作方式', p.release ? 'button' : 'switch', options(presses), v =>
              change({ ...d, params: v === 'button' ? { mode: 'manual', release: 500 } : { mode: 'manual' } }))}
            {!!p.release && number('松开时间 (ms)', p.release, release => change({ ...d, params: { mode: 'manual', release } }))}
          </>}
          {p.mode === 'pulse' && <>
            {number('开始 (ms)', p.at, at => change({ ...d, params: { ...p, at } }))}
            {number('脉宽 (ms)', p.width, width => change({ ...d, params: { ...p, width } }))}
            {number('周期 (ms)', p.every, every => change({ ...d, params: { ...p, every } }))}
          </>}
          {p.mode === 'follow' && <>
            <Text label="跟随条件" value={p.expr} put={expr => change({ ...d, params: { ...p, expr } })} disabled={disabled} max={1000} />
            {number('延时 (ms)', p.delay, delay => change({ ...d, params: { ...p, delay } }))}
          </>}
        </>
      }
      case 'sensor': return <Text label="感应条件" value={d.params.expr} put={expr => change({ ...d, params: { expr } })} disabled={disabled} max={1000} />
    }
  }
  return <><div className={styles.form}>
    <Text label="设备名称" value={d.name} put={name => change({ ...d, name })} disabled={disabled} />
    <Text label="设备 ID" value={d.id} put={id => change({ ...d, id })} disabled={disabled} />
  </div>
  <h4>信号</h4>
  <div className={styles.form}>
    {refs.map(p => ref(p.path, p.name, [{ value: '', label: p.optional ? '未绑定' : blank.label }, ...fresh(p.path, p.name), ...available(p.dir === 'write', p.types)]))}
  </div>
  <h4>参数</h4>
  <div className={styles.form}>{parameters()}</div></>
}

function InterlockFields({ row, change, disabled }: { row: Interlock; change(row: Interlock): void; disabled: boolean }) {
  return <>
    <Text label="互锁名称" value={row.name} put={name => change({ ...row, name })} disabled={disabled} />
    <Text label="禁止成立的条件" value={row.never} put={never => change({ ...row, never })} disabled={disabled} max={1000} />
  </>
}

function FaultFields({ row, config, sequence, change, disabled }: {
  row: Fault; config: VSim; sequence: Sequence | null; change(row: Fault): void; disabled: boolean
}) {
  const [alarmText, setAlarmText] = useState(row.alarmSteps?.join(', ') ?? '')
  const inputChoices = (sequence?.variables ?? []).filter(v => v.dir === 'input' && v.type === 'Bool').map(v => ({ value: v.name, label: v.name }))
  const devices = config.devices.filter(d => {
    if (row.kind === 'no_label') return d.kind === 'labeler'
    if (row.kind === 'no_part') return d.kind === 'conveyor' && d.params.spawn?.mode !== 'strip'
    if (row.kind === 'defect_rate') return d.kind === 'conveyor' && !!partSpawn(d.params.spawn)?.defects?.length
    if (row.kind === 'never') return d.kind === 'signal'
    return row.kind === 'slow' && (d.kind === 'doser' || d.kind === 'labeler') || ['axis', 'cylinder', 'gripper', 'conveyor'].includes(d.kind)
  }).map(d => ({ value: d.id, label: d.name + ' · ' + d.id }))
  const targetDevice = config.devices.find(d => keyOf(d.id) === keyOf(row.target))
  const defects = targetDevice?.kind === 'conveyor' ? partSpawn(targetDevice.params.spawn)?.defects ?? [] : []
  const targets = row.kind === 'stuck_off' || row.kind === 'stuck_on' ? inputChoices
    : row.kind === 'never' ? [...devices, ...inputChoices.filter(c => !devices.some(d => keyOf(d.value) === keyOf(c.value)))] : devices
  return <div className={styles.form}>
    <Text label="故障名称" value={row.name} put={name => change({ ...row, name })} disabled={disabled} />
    <Picker label="故障类型" value={row.kind} put={kind => {
      const { attr: _attr, rate: _rate, ...base } = row
      change({ ...base, kind: kind as Fault['kind'], target: '', ...(kind === 'defect_rate' ? { rate: .5 } : {}) })
    }} choices={options(faultNames)} disabled={disabled} />
    <Picker label="故障目标" value={row.target} put={target => {
      const { attr: _attr, ...base } = row
      change({ ...base, target })
    }} choices={[blank, ...targets]} disabled={disabled} />
    <Numeric label="注入时刻 (ms)" value={row.from ?? 0} put={from => change({ ...row, from })} disabled={disabled} />
    {row.kind === 'slow' && <Numeric label={targetDevice?.kind === 'labeler' ? '出标速度除数' : targetDevice?.kind === 'doser' ? '流量除数' :
      targetDevice?.kind === 'conveyor' ? '速度除数' : '动作时间倍率'}
      value={row.factor ?? 2} put={factor => change({ ...row, factor })} disabled={disabled} />}
    {row.kind === 'defect_rate' && <>
      <Picker label="来料属性" value={row.attr ?? ''} put={attr => change({ ...row, attr })} disabled={disabled}
        choices={[blank, ...defects.map(defect => ({ value: defect.attr, label: defect.attr }))]} />
      <Numeric label="故障不良比例 (0–1)" value={row.rate ?? .5} put={rate => change({ ...row, rate })} disabled={disabled} />
    </>}
    <Picker label="预期结果" value={row.expect} put={expect => change({ ...row, expect: variant(expect, expects) })} choices={options(expects)} disabled={disabled} />
    <Text label="报警步号" value={alarmText} put={text => {
      setAlarmText(text)
      change({ ...row, alarmSteps: text.trim() ? text.trim().split(/[,，\s]+/).filter(Boolean).map(s => Number(s) || 0) : [] })
    }} max={500} placeholder="多个步号用逗号分隔" disabled={disabled} />
  </div>
}

function InferDialog({ sequence, devices, workspaceId, close, accept }: {
  sequence: Sequence; devices: Device[]; workspaceId: string; close(): void; accept(rows: Device[]): void
}) {
  const [source, setSource] = useState<'sequence' | 'points'>('sequence')
  const [projects, setProjects] = useState<PlcProject[]>([]), [project, setProject] = useState('')
  const [files, setFiles] = useState<WorkfileSummary[]>([]), [file, setFile] = useState('')
  const [points, setPoints] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  useEffect(() => {
    if (source !== 'points') return
    let active = true
    void createPlcProjectsApi(workspaceId).list().then(r => { if (active) setProjects(r.projects) }, e => { if (active) setError(errorText(e)) })
    return () => { active = false }
  }, [source, workspaceId])
  useEffect(() => {
    if (!project) return
    let active = true
    void createPlcApi(workspaceId, project).list().then(r => { if (active) setFiles(r.workfiles) }, e => { if (active) setError(errorText(e)) })
    return () => { active = false }
  }, [project, workspaceId])
  useEffect(() => {
    if (!project || !file) return
    let active = true
    void createPlcApi(workspaceId, project).get(file).then(r => {
      if (active) setPoints(new Set(r.points.filter(p => !p.spare && p.name).map(p => keyOf(p.name!))))
    }, e => { if (active) setError(errorText(e)) })
    return () => { active = false }
  }, [project, file, workspaceId])
  const rows = useMemo(() => inferCylinders(sequence, devices, source === 'points' ? points : undefined), [sequence, devices, source, points])
  return <Dialog open title="识别气缸" confirmLabel={'添加 ' + rows.length + ' 台'} onOpenChange={open => { if (!open) close() }}
    {...(rows.length ? { onConfirm: () => accept(rows) } : {})}>
    <div className={styles.stack}>
      <Picker label="信号来源" value={source} put={v => setSource(v as typeof source)} disabled={false}
        choices={[{ value: 'sequence', label: '已选逻辑变量' }, { value: 'points', label: '当前工作区的点表' }]} />
      {source === 'points' && <div className={styles.form}>
        <Picker label="PLC 工程" value={project} put={value => { setProject(value); setFile(''); setFiles([]); setPoints(new Set()); setError('') }}
          choices={[blank, ...projects.map(p => ({ value: p.id, label: p.name }))]} disabled={false} />
        <Picker label="点表" value={file} put={value => { setFile(value); setPoints(new Set()); setError('') }}
          choices={[blank, ...files.map(f => ({ value: f.filename, label: f.filename.replace(/\.points\.json$/, '') }))]} disabled={!project} />
      </div>}
      <p className={cam.hint}>按 Y_名称_Ext 和 X_名称_Ext 配对，具备缩回成对信号时识别为双电控。点表变量须先带入关联逻辑。</p>
      {error && <p className={plc.error} role="alert">{error}</p>}
      {rows.length ? <ul className={styles.checks}>{rows.map(d => <li key={d.id}><strong>{d.name} · {valves[d.params.solenoid]}</strong>
        <code>{d.extend} → {d.extended}{d.retract ? ' / ' + d.retract + ' → ' + d.retracted : ''}</code></li>)}</ul>
        : <p className={cam.hint}>没有可添加的配对。</p>}
    </div>
  </Dialog>
}
