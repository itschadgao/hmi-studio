import { useEffect, useState } from 'react'
import { KitButton, NumberField, Select as Choice } from '../../../ui-kit/index.tsx'
import plc from '../../Plc.module.css'
import cam from '../../cam/Cam.module.css'
import { newDevice } from '../deviceDefaults.ts'
import { deviceNames, keyOf, type Binding, type Device, type SceneAxis, type SceneRole, type VSim } from '../kernel/model.ts'
import { axes, bindingProblems, inferKind, movingRoles, roles, sensorInput } from './bindings.ts'
import type { SceneInfo } from './types.ts'
import styles from './Scene.module.css'

/** A select with its caption above it. */
const Select = (props: Parameters<typeof Choice>[0]) => <label className={cam.field}><span>{props.label}</span><Choice {...props} /></label>

/** Compares the bindings with the devices and with the nodes found in the scene. */
export function reviewBindings(info: SceneInfo, { devices, scene }: VSim) {
  const byDevice = new Map(devices.map(device => [keyOf(device.id), device]))
  const byNode = new Map(scene.bindings.map(binding => [binding.node, binding]))
  const nodeNames = new Set(info.nodes.map(node => node.name))
  const unknown = new Map<string, Binding[]>()
  const diagnostics: string[] = []
  for (const node of info.nodes) {
    if (!byNode.has(node.name) && node.problems) diagnostics.push(node.name + ' · ' + node.problems.join('、'))
    const tag = node.suggested
    if (!tag || byDevice.has(keyOf(tag.device)) || byNode.has(node.name)) continue
    const rows = unknown.get(keyOf(tag.device)) ?? []
    rows.push(tag); unknown.set(keyOf(tag.device), rows)
  }
  const unbound: Device[] = []
  for (const device of devices) {
    const bindings = scene.bindings.filter(binding => keyOf(binding.device) === keyOf(device.id) && nodeNames.has(binding.node))
    if (!bindings.length) unbound.push(device)
    for (const tip of bindingProblems(device, bindings)) diagnostics.push(device.name + ' · ' + tip)
  }
  for (const binding of scene.bindings) {
    const device = byDevice.get(keyOf(binding.device))
    if (!nodeNames.has(binding.node)) diagnostics.push(binding.node + ' · 场景中找不到节点')
    else if (!device) diagnostics.push(binding.node + ' · 配置中找不到设备 ' + binding.device)
    else if (binding.role === 'sensor' && !sensorInput(device, binding.node)) diagnostics.push(binding.node + ' · 节点名未指定输入端口')
    if (movingRoles.has(binding.role) && !binding.stroke) diagnostics.push(binding.node + ' · 运动量为 0')
  }
  return { byDevice, byNode, unknown, unbound, diagnostics }
}

export function BindingEditor({ info, draft, disabled, change, picked }: {
  info: SceneInfo; draft: VSim; disabled: boolean; change(config: VSim): void
  /** The node picked in the viewport. */
  picked?: string | undefined
}) {
  const [nodeName, setNodeName] = useState(picked ?? '')
  useEffect(() => { if (picked) setNodeName(picked) }, [picked])
  const { devices, scene } = draft
  const { byDevice, byNode, unknown, unbound, diagnostics } = reviewBindings(info, draft)
  const node = info.nodes.find(item => item.name === nodeName)
  const binding = byNode.get(nodeName)
  const editable = !disabled && !!node && !['part_template', 'fill_level', 'label'].includes(node.role ?? '')
  const selectedDevice = binding && byDevice.get(keyOf(binding.device))
  const changeBinding = (patch: Partial<Binding>) => {
    if (!node) return
    const previous: Binding = binding ?? node.suggested ?? {
      node: node.name, device: '', role: 'body', axis: 'X', stroke: 0, motion: 'translate',
    }
    change({ ...draft, scene: { ...scene, bindings: [...scene.bindings.filter(row => row.node !== nodeName), { ...previous, ...patch }] } })
  }
  return <div className={styles.bindingBody}>
      <p>{scene.bindings.length} 个绑定 · {info.nodes.length} 个具名节点</p>
      {info.warnings.length > 0 && <ul className={styles.diagnostics} aria-label="场景规模提醒">
        {info.warnings.map(warning => <li key={warning}>{warning}</li>)}
      </ul>}
      <div className={styles.bindingGroups}>
        <section><h4>需检查的绑定</h4>
          {diagnostics.length ? <ul>{diagnostics.map((issue, i) => <li key={i}>{issue}</li>)}</ul> : <p>无</p>}
        </section>
      </div>
      {!!info.nodes.length && <section className={styles.bindingForm}>
        <h4>手工绑定</h4>
        <div className={styles.bindingFields}>
          <Select label="场景节点" value={nodeName} onChange={setNodeName}
            options={[{ value: '', label: '选择节点' }, ...info.nodes.map(item => ({ value: item.name, label: item.name }))]} />
          <Select label="绑定设备" value={binding?.device ?? ''} disabled={!editable}
            options={[{ value: '', label: '未绑定' }, ...devices.map(d => ({ value: d.id, label: d.name + ' · ' + d.id }))]}
            onChange={device => device ? changeBinding({ device }) : change({
              ...draft, scene: { ...scene, bindings: scene.bindings.filter(row => row.node !== nodeName) },
            })} />
          {binding && <>
            <Select label="绑定角色" value={binding.role} disabled={!editable} onChange={role => changeBinding(role === 'spin'
              ? { role, motion: 'rotate', stroke: 360 } : { role: role as SceneRole })}
              options={Object.entries(roles).map(([value, label]) => ({ value, label }))} />
            <Select label="局部轴向" value={binding.axis} disabled={!editable} onChange={axis => changeBinding({ axis: axis as SceneAxis })}
              options={axes.map(axis => ({ value: axis, label: axis }))} />
            <Select label="运动方式" value={binding.motion} disabled={!editable || binding.role === 'spin'}
              onChange={motion => changeBinding({ motion: motion === 'rotate' ? 'rotate' : 'translate' })}
              options={[{ value: 'translate', label: '平移' }, { value: 'rotate', label: '旋转' }]} />
            <NumberField label={binding.motion === 'rotate' ? '运动量 (°)' : '运动量 (m)'} value={binding.stroke}
              disabled={!editable} step={.01} onChange={stroke => changeBinding({ stroke })} />
            {(selectedDevice?.kind === 'axis' || selectedDevice?.kind === 'follower') && binding.role === 'carriage' && <NumberField label="行程比例 (/mm)"
              value={binding.scale ?? 1 / (selectedDevice.params.max - selectedDevice.params.min || 1)}
              disabled={!editable} step={.001} onChange={scale => changeBinding({ scale })} />}
          </>}
        </div>
        {node?.role === 'part_template' && <p>此节点用作工件模板，由仿真自动克隆。</p>}
        {node?.role === 'label' && <p>此节点随工件模板生成，由贴标状态和位置驱动。</p>}
      </section>}
      <div className={styles.bindingGroups}>
        <section><h4>场景中未建设备</h4>
          {unknown.size ? <ul>{[...unknown.values()].map(rows => {
            const id = rows[0]!.device
            const kind = inferKind(rows)
            return <li key={id}><code>{id}</code>
              {kind && <KitButton className={plc.button} disabled={disabled || devices.length >= 128} onClick={() => {
                const device = { ...newDevice(kind, devices), id, name: id }
                change({ ...draft, devices: [...devices, device],
                  scene: { ...scene, bindings: [...scene.bindings, ...rows.map(row => ({ ...row, device: id }))] } })
              }}>新建{deviceNames[kind]}</KitButton>}</li>
          })}</ul> : <p>无</p>}
        </section>
        <section><h4>仅在二维显示</h4>
          {unbound.length ? <ul>{unbound.map(device => <li key={device.id}>{device.name}</li>)}</ul> : <p>无</p>}
        </section>
      </div>
  </div>
}
