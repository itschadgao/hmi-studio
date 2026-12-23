import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useSignalFeed } from '../projectVariables/SignalFeed.tsx'
import { useId, useMemo, useState } from 'react'
import { useWorkspaceId } from '../WorkbenchContext.tsx'
import { KitButton } from '../ui-kit/index.tsx'
import cam from '../plc/cam/Cam.module.css'
import plc from '../plc/Plc.module.css'
import { expiryMs, type Frame, type Profile, type Signal } from './source.ts'

type Props = { onImport: (text: string) => void; unit: string; disabled: boolean }

const minSamples = 10
const timestamp = (value: number) => Number.isSafeInteger(value) && value >= 0
const aliases = new Map([['℃', '°C'], ['℉', '°F'], ['％', '%'], ['μm', 'µm']])
const unitOf = (value: string) => {
  const key = value.trim().replace(/\s+/g, '')
  return aliases.get(key) ?? key
}

function preparePv(frames: readonly Frame[], signal: Signal, unit: string, periodMs: number) {
  if (unitOf(unit) !== unitOf(signal.unit)) {
    return { error: `信号单位 ${signal.unit || '未注明'} 与回路单位 ${unit || '未注明'} 不符，请先核对。` }
  }
  if (!Number.isSafeInteger(periodMs) || periodMs < 1 || periodMs > 60000) return { error: '标称采样周期无效。' }

  const rows: { timeMs: number; value: number }[] = []
  const gapMs = 3 * periodMs
  let previous: Frame | undefined
  for (const frame of frames) {
    if (!Number.isSafeInteger(frame.seq) || frame.seq <= 0 || !timestamp(frame.timeMs)
        || previous && (frame.seq <= previous.seq || frame.timeMs <= previous.timeMs)) {
      return { error: '片段有重复帧、序号或帧时间回退，请换一段连续的记录。' }
    }
    if (previous && frame.seq !== previous.seq + 1) return { error: '片段有缺帧，请换一段连续的记录。' }
    if (previous && frame.timeMs - previous.timeMs > gapMs) {
      return { error: `片段帧间隔超过 ${gapMs} ms，请换一段连续的记录。` }
    }
    previous = frame

    const sample = Object.hasOwn(frame.values, signal.key) ? frame.values[signal.key] : undefined
    if (!sample) return { error: '片段有缺失的 PV 样本，请换一段连续的记录。' }
    if (sample.q === 'stale' || frame.timeMs - sample.timeMs > expiryMs(periodMs)) {
      return { error: '片段有过期的 PV 样本，请换一段连续的记录。' }
    }
    if (sample.q !== 'good' || typeof sample.value !== 'number' || !Number.isFinite(sample.value)
        || signal.type === 'int' && !Number.isSafeInteger(sample.value)) {
      return { error: '片段有无效的 PV 数值，请换一段连续的记录。' }
    }
    if (!timestamp(sample.timeMs) || sample.timeMs > frame.timeMs) return { error: '片段有无效的 PV 采样时间。' }
    const last = rows.at(-1)
    if (last) {
      if (sample.timeMs < last.timeMs) return { error: 'PV 采样时间回退，请换一段连续的记录。' }
      if (sample.timeMs === last.timeMs) {
        if (sample.value !== last.value) return { error: '同一 PV 采样时刻出现不同值，请核对来源。' }
        continue
      }
      if (sample.timeMs - last.timeMs > gapMs) return { error: `PV 采样间隔超过 ${gapMs} ms，请换一段连续的记录。` }
    }
    rows.push({ timeMs: sample.timeMs, value: sample.value })
  }
  if (rows.length < minSamples) return { error: `目前有 ${rows.length} 个不同的有效 PV 样本，辨识至少需要 ${minSamples} 个。` }
  const firstMs = rows[0]!.timeMs
  const text = rows.map(({ timeMs, value }) => `${(timeMs - firstMs) / 1000},${Object.is(value, -0) ? '-0' : value}`).join('\n')
  return { text, count: rows.length, seconds: (rows.at(-1)!.timeMs - firstMs) / 1000 }
}

function Selection({ frames, profile, signals, capture, unit, disabled, onImport }: Props & {
  frames: readonly Frame[]; profile: Profile; signals: Signal[]; capture: string | null
}) {
  const field = useId()
  const [key, setKey] = useState(() => {
    const mapped = profile.bindings['pid:pv']
    return signals.find(signal => signal.key === mapped)?.key
      ?? (profile.info.mode === 'demo' ? signals.find(signal => signal.key === 'ProcessValue')?.key : undefined) ?? ''
  })
  const selected = signals.find(signal => signal.key === key)
  const preview = useMemo(() => selected ? preparePv(frames, selected, unit, profile.info.periodMs) : null,
    [frames, selected, unit, profile.info.periodMs])
  const [imported, setImported] = useState(0)

  function importSelection() {
    if (disabled || !preview || !('text' in preview) || preview.text === undefined) return
    onImport(preview.text)
    setImported(preview.count)
  }

  return <details className={cam.field}>
    <summary>{profile.info.sourceId==='project-variables'?'从项目变量导入 PV':'从 LinkScope 导入 PV'}</summary>
    <div className={cam.segmentActions}>
      <label className={cam.field} htmlFor={field}><span>{capture ? `留存回放 · ${capture}` : `当前采样 · ${profile.info.name}`}</span>
        <NativeSelect id={field} className="hmi-field" aria-label="PV 信号" value={selected?.key ?? ''} disabled={disabled}
          onChange={event => { setKey(event.target.value); setImported(0) }}>
          <option value="">选择数值点</option>
          {signals.map(signal => <option key={signal.key} value={signal.key}>
            {signal.name || signal.key}{signal.name && signal.name !== signal.key ? ` · ${signal.key}` : ''} · {signal.unit || '未注明单位'}
          </option>)}
        </NativeSelect>
      </label>
      <KitButton className="desktop-button" disabled={disabled || !preview?.text} onClick={importSelection}>导入到试验数据</KitButton>
    </div>
    <p className={cam.hint}>仅用于开环阶跃试验。导入后请手动核对阶跃时刻和输出变化量，再决定是否套用辨识模型。</p>
    {profile.info.mode === 'demo' && <p className={cam.hint}>当前来源为演示数据。</p>}
    {selected && !unitOf(unit) && !unitOf(selected.unit) && <p className={cam.hint}>回路和信号均未注明单位，请确认过程量一致。</p>}
    {preview?.error && <p className={plc.error}>{preview.error}</p>}
    {preview?.text && <p className={cam.hint}>{preview.count} 个有效采样 · 0–{preview.seconds} s</p>}
    {!!imported && <p className={cam.hint} role="status">已将 {imported} 行填入试验数据。</p>}
  </details>
}

export default function PvImport(props: Props) {
  const workspaceId = useWorkspaceId('unassigned')
  const {source:{state},picker}=useSignalFeed(workspaceId)
  const { active, frames, replay, status } = state
  if (state.workspaceId !== workspaceId || !active || !frames.length || !['live', 'offline', 'replay'].includes(status)) return picker
  const signals = active.signals.filter(signal => signal.type === 'real' || signal.type === 'int')
  if (!signals.length) return picker
  const { sourceId, revision, mode } = active.info
  const scope = JSON.stringify([workspaceId, sourceId, revision, mode, replay?.id ?? null])
  return <>{picker}<Selection key={scope} profile={active} signals={signals} frames={frames} capture={replay?.name ?? null} {...props} /></>
}
