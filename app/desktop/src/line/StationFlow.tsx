import { useState } from 'react'
import { IconEllipsisOutlineRegular, Menu } from '../ui-primitives.ts'
import type { VSimSummary } from '../plc/vsim/vsimApi.ts'
import { runningPlan, type LineDoc, type LiveView } from './types.ts'
import styles from './StationFlow.module.css'

type Status = { text: string; tone?: 'on' | 'warn' | 'error' | 'off' }

/** What one station needs next, or what it is doing. */
export function stationStatus(station: VSimSummary, doc: LineDoc, live: LiveView | null, active: boolean): Status {
  const view = active ? live?.stations.find(item => item.id === station.id) : undefined
  if (view) {
    if (view.issues.length) return { text: view.issues.length + ' 个问题', tone: 'error' }
    return live!.paused ? { text: '已暂停', tone: 'warn' }
      : { text: '运行中' + (view.countable === false ? '' : ' · 完成 ' + view.cycles + ' 次'), tone: 'on' }
  }
  const joined = !!doc.plan && runningPlan(doc.plan).stations.some(item => item.vsimId === station.id)
  if (joined && doc.stationWarnings?.[station.id]?.length) return { text: '绑定需核对', tone: 'warn' }
  if (!joined) return { text: '未加入联合运行', tone: 'off' }
  return station.hasScene ? { text: '已就绪' } : { text: '缺 3D 场景', tone: 'warn' }
}

/** The stations of a project in the order parts pass them. */
export default function StationFlow({ stations, doc, live, active, locked, fixed, open, bind, arrange }: {
  stations: readonly VSimSummary[]; doc: LineDoc; live: LiveView | null; active: boolean
  /** Bindings cannot be switched now. */
  locked: boolean
  /** The order cannot be changed now. */
  fixed: boolean
  open(id: string): void; bind(id: string): void; arrange(order: string[]): void
}) {
  const [menu, setMenu] = useState('')
  const [dragged, setDragged] = useState('')
  const [over, setOver] = useState('')
  const [moved, setMoved] = useState('')
  const ids = stations.map(station => station.id)
  const move = (id: string, to: number) => {
    if (fixed || to < 0 || to >= ids.length || ids[to] === id) return
    const order = ids.filter(item => item !== id)
    order.splice(to, 0, id)
    setMoved(`「${stations.find(station => station.id === id)!.name}」已移到第 ${to + 1} 位。`)
    arrange(order)
  }
  const joined = new Set(doc.plan ? runningPlan(doc.plan).stations.map(item => item.vsimId) : [])
  return <div className={styles.root}>
    <ol className={styles.flow} aria-label="工站流程">{stations.map((station, index) => {
      const status = stationStatus(station, doc, live, active)
      return <li key={station.id} draggable={!fixed && stations.length > 1} data-dragged={dragged === station.id || undefined}
        data-over={over === station.id && dragged !== station.id ? (ids.indexOf(dragged) < index ? 'after' : 'before') : undefined}
        onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', station.name); setDragged(station.id) }}
        onDragOver={event => { if (dragged) { event.preventDefault(); setOver(station.id) } }}
        onDrop={event => { event.preventDefault(); if (dragged) move(dragged, index); setDragged(''); setOver('') }}
        onDragEnd={() => { setDragged(''); setOver('') }}>
        <div className={styles.card}>
          <button type="button" className={styles.open} title={'打开工站 ' + station.name} onClick={() => open(station.id)}>
            <i aria-hidden="true">{index + 1}</i>
            <span><strong>{station.name}</strong><small data-tone={status.tone}>{status.text}</small></span>
          </button>
          <Menu open={menu === station.id} onClose={() => setMenu('')} align="end" portal
            anchor={<button type="button" className={'desktop-icon-button ' + styles.more} aria-label={station.name + ' 更多操作'} aria-haspopup="menu"
              aria-expanded={menu === station.id} onClick={() => setMenu(value => value === station.id ? '' : station.id)}><IconEllipsisOutlineRegular size={16} /></button>}
            items={[
              { id: 'open', label: '打开工站' },
              { id: 'bind', label: joined.has(station.id) ? '设备绑定' : '加入联合运行…', disabled: locked },
              { type: 'separator' as const, id: 'order' },
              { id: 'before', label: '前移', disabled: fixed || !index },
              { id: 'after', label: '后移', disabled: fixed || index === stations.length - 1 },
            ]}
            onSelect={action => {
              setMenu('')
              if (action === 'open') open(station.id)
              else if (action === 'bind') bind(station.id)
              else move(station.id, index + (action === 'before' ? -1 : 1))
            }} />
        </div>
      </li>
    })}</ol>
    <span className={styles.status} role="status">{moved}</span>
  </div>
}
