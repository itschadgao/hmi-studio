import { useSyncExternalStore } from 'react'
import { KitButton } from '../ui-kit/index.tsx'
import type { LineStore } from './controller.ts'

/** A running line stays visible from every page, because an agent may have started it. */
export function LineBanner({ line, byAgent, open }: { line: LineStore; byAgent(): boolean; open(): void }) {
  const { active, busy, live, models, watched } = useSyncExternalStore(line.subscribe, line.snapshot)
  if (!active || watched) return null
  const names = models.map(m => m.config.name).join('、')
  return <div className="desktop-banner desktop-line-banner" role="status" aria-label="仿真运行状态">
    <span data-paused={live?.paused || undefined}><strong>{(byAgent() ? 'Agent 启动的' : '') + (models.length > 1 ? '联合仿真' : '仿真')}{live?.paused ? '已暂停' : '正在运行'}</strong>
      <small>{names} · 由外部程序控制设备，内部逻辑不执行</small></span>
    <span className="desktop-line-actions">
      <KitButton className="desktop-button" onClick={open}>查看运行画面</KitButton>
      <KitButton className="desktop-button" disabled={busy} onClick={() => void line.actions.stop()}>停止</KitButton>
    </span>
  </div>
}
