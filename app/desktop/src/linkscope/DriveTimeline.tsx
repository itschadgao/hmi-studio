import { NativeSelect } from '../ui-kit/NativeSelect.tsx'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { KitButton } from '../ui-kit/index.tsx'
import {
  IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconPauseOutlineRegular, IconPlayOutlineRegular,
} from '../ui/icons/index.tsx'
import type { Frame } from './source.ts'
import styles from './DriveTimeline.module.css'

type Rate = 0.5 | 1 | 2
type Clock = { frames: readonly Frame[]; index: number; sourceMs: number; wallMs: number }
const seconds = (ms: number) => (ms / 1000).toFixed(3) + ' s'
const sampleAt = (clock: Clock, wallMs: number, rate: Rate) => clock.sourceMs + Math.max(0, wallMs - clock.wallMs) * rate

function preceding(frames: readonly Frame[], timeMs: number): number {
  let left = 0, right = frames.length
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (frames[middle]!.timeMs <= timeMs) left = middle + 1
    else right = middle
  }
  return Math.max(0, left - 1)
}

function nearest(frames: readonly Frame[], timeMs: number): number {
  const index = preceding(frames, timeMs)
  const before = frames[index], after = frames[index + 1]
  return before && after && timeMs - before.timeMs > after.timeMs - timeMs ? index + 1 : index
}

export default function DriveTimeline({ frames, index, onIndex }: {
  frames: readonly Frame[]; index: number; onIndex(index: number): void
}) {
  const [playing, setPlaying] = useState(false)
  const [rate, setRate] = useState<Rate>(1)
  const rateRef = useRef<Rate>(1)
  const clock = useRef<Clock | undefined>(undefined)
  const changeIndex = useRef(onIndex)
  changeIndex.current = onIndex

  const end = Math.max(0, frames.length - 1)
  const selected = Math.min(end, Math.max(0, Number.isFinite(index) ? Math.trunc(index) : 0))
  const startMs = frames[0]?.timeMs ?? 0
  const endMs = frames[end]?.timeMs ?? startMs
  const elapsed = (frames[selected]?.timeMs ?? startMs) - startMs
  const hasDuration = end > 0 && endMs > startMs

  useEffect(() => {
    if (!playing) return
    if (!hasDuration || clock.current?.frames !== frames) {
      clock.current = undefined
      setPlaying(false)
      return
    }
    let disposed = false
    let pending = requestAnimationFrame(advance)
    function advance(wallMs: number) {
      const current = clock.current
      if (disposed || !current || current.frames !== frames) return
      const timeMs = sampleAt(current, wallMs, rateRef.current)
      const next = preceding(frames, timeMs)
      if (current.index !== next) {
        current.index = next
        changeIndex.current(next)
      }
      if (disposed) return
      if (timeMs >= endMs) {
        clock.current = undefined
        setPlaying(false)
      } else pending = requestAnimationFrame(advance)
    }
    return () => {
      disposed = true
      cancelAnimationFrame(pending)
    }
  }, [playing, frames, hasDuration, endMs])

  useEffect(() => {
    const current = clock.current
    const frame = frames[selected]
    if (!current || current.frames !== frames || current.index === selected || !frame) return
    current.index = selected
    current.sourceMs = frame.timeMs
    current.wallMs = performance.now()
  }, [frames, selected])

  function pause() {
    if (!playing) return
    const current = clock.current
    if (current) {
      const now = performance.now()
      current.sourceMs = sampleAt(current, now, rateRef.current)
      current.wallMs = now
    }
    setPlaying(false)
  }

  function play() {
    if (!hasDuration) return
    const next = selected === end ? 0 : selected
    const current = clock.current
    const sourceMs = current?.frames === frames && current.index === next && selected !== end
      ? current.sourceMs : frames[next]!.timeMs
    clock.current = { frames, index: next, sourceMs, wallMs: performance.now() }
    if (next !== selected) onIndex(next)
    setPlaying(true)
  }

  function seek(next: number) {
    clock.current = undefined
    setPlaying(false)
    const chosen = Math.max(0, Math.min(end, next))
    if (chosen !== selected) onIndex(chosen)
  }

  function adjustRate(next: Rate) {
    const current = clock.current
    if (playing && current) {
      const now = performance.now()
      current.sourceMs = sampleAt(current, now, rateRef.current)
      current.wallMs = now
    }
    rateRef.current = next
    setRate(next)
  }

  function seekKey(event: KeyboardEvent<HTMLInputElement>) {
    let next: number
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowDown': next = selected - 1; break
      case 'ArrowRight': case 'ArrowUp': next = selected + 1; break
      case 'Home': next = 0; break
      case 'End': next = end; break
      default: return
    }
    event.preventDefault()
    seek(next)
  }

  return <div className={styles.timeline} role="group" aria-label="采样回放控制">
    {!frames.length ? <span className={styles.empty}>没有可回放的采样帧。</span> : <div className={styles.controls}>
      <div className={styles.transport}>
        <KitButton className={styles.iconButton} disabled={selected === 0} aria-label="前一帧" title="前一帧" onClick={() => seek(selected - 1)}>
          <IconChevronLeftOutlineRegular size={16} aria-hidden="true" />
        </KitButton>
        <KitButton className={styles.play} disabled={!hasDuration} onClick={playing ? pause : play}>
          {playing ? <IconPauseOutlineRegular size={15} aria-hidden="true" /> : <IconPlayOutlineRegular size={15} aria-hidden="true" />}
          {playing ? '暂停' : hasDuration && selected === end ? '重播' : '播放'}
        </KitButton>
        <KitButton className={styles.iconButton} disabled={selected === end} aria-label="后一帧" title="后一帧" onClick={() => seek(selected + 1)}>
          <IconChevronRightOutlineRegular size={16} aria-hidden="true" />
        </KitButton>
      </div>
      <div className={styles.seek}>
        <input type="range" aria-label="采样回放时间" aria-valuetext={`${seconds(elapsed)}，第 ${selected + 1} 帧，共 ${frames.length} 帧`}
          min={0} max={hasDuration ? endMs - startMs : 1} step={1} value={elapsed} disabled={!hasDuration}
          onChange={event => seek(nearest(frames, startMs + event.currentTarget.valueAsNumber))}
          onPointerDown={pause} onKeyDown={seekKey} />
        <span className={styles.time}>{seconds(elapsed)} <span>/ {seconds(endMs - startMs)}</span></span>
      </div>
      <div className={styles.meta}>
        <small title={'来源帧 #' + frames[selected]?.seq}>第 {selected + 1} / {frames.length} 帧</small>
        <NativeSelect aria-label="播放速度" disabled={!hasDuration} value={rate} onChange={event => {
          const next = Number(event.target.value)
          if (next === 0.5 || next === 1 || next === 2) adjustRate(next)
        }}><option value={0.5}>0.5 倍</option><option value={1}>1 倍</option><option value={2}>2 倍</option></NativeSelect>
      </div>
    </div>}
  </div>
}
