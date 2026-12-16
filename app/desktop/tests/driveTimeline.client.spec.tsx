// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import DriveTimeline from '../src/linkscope/DriveTimeline.tsx'
import type { Frame } from '../src/linkscope/source.ts'

const firstTime = 1797120000000
const frames: Frame[] = [0, 10, 70, 200].map((time, index) => ({
  seq: [100, 111, 120, 121][index]!, timeMs: firstTime + time, values: {},
}))
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name, exact: true }))
const slider = () => screen.getByRole('slider', { name: '采样回放时间' })

function fixture(selected = 0) {
  const changed = vi.fn()
  function Example() {
    const [index, setIndex] = useState(selected)
    return <DriveTimeline frames={frames} index={index} onIndex={value => { changed(value); setIndex(value) }} />
  }
  return { changed, view: render(<Example />) }
}

function animationClock() {
  let now = 0, handle = 0
  const callbacks = new Map<number, FrameRequestCallback>()
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
    callbacks.set(++handle, callback)
    return handle
  }))
  const cancel = vi.fn((id: number) => { callbacks.delete(id) })
  vi.stubGlobal('cancelAnimationFrame', cancel)
  function tick(at: number) {
    now = at
    const next = [...callbacks.values()]
    callbacks.clear()
    act(() => next.forEach(callback => callback(now)))
  }
  return { tick, cancel }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('starts stopped, honors irregular timestamps, stops at the end, and replays from the first frame', () => {
  const { tick } = animationClock()
  const { changed } = fixture()
  tick(100)
  expect(changed).not.toHaveBeenCalled()
  click('播放')
  tick(109)
  expect(changed).not.toHaveBeenCalled()
  tick(110)
  expect(changed).toHaveBeenLastCalledWith(1)
  tick(169)
  expect(changed).toHaveBeenCalledTimes(1)
  tick(170)
  expect(changed).toHaveBeenLastCalledWith(2)
  expect(slider().getAttribute('aria-valuetext')).toContain('0.070 s')
  tick(300)
  expect(changed).toHaveBeenLastCalledWith(3)
  expect(screen.getByRole('button', { name: '重播' })).toBeTruthy()
  click('重播')
  expect(changed).toHaveBeenLastCalledWith(0)
  tick(310)
  expect(changed).toHaveBeenLastCalledWith(1)
})

it('changes rate mid-interval without discarding elapsed time and stops when paused', () => {
  const { tick } = animationClock()
  const { changed } = fixture()
  click('播放')
  tick(10)
  expect(changed).toHaveBeenLastCalledWith(1)
  tick(40)
  fireEvent.change(screen.getByRole('combobox', { name: '播放速度' }), { target: { value: '2' } })
  tick(54)
  expect(changed).toHaveBeenCalledTimes(1)
  tick(55)
  expect(changed).toHaveBeenLastCalledWith(2)
  click('暂停')
  tick(500)
  expect(changed).toHaveBeenCalledTimes(2)
  fireEvent.change(screen.getByRole('combobox', { name: '播放速度' }), { target: { value: '0.5' } })
  click('播放')
  tick(759)
  expect(changed).toHaveBeenCalledTimes(2)
  tick(760)
  expect(changed).toHaveBeenLastCalledWith(3)
})

it('scrubs by relative time, steps one actual frame with mouse and keyboard, and pauses on seek', () => {
  animationClock()
  const { changed } = fixture()
  click('播放')
  fireEvent.change(slider(), { target: { value: '65' } })
  expect(changed).toHaveBeenLastCalledWith(2)
  expect(screen.getByRole('button', { name: '播放' })).toBeTruthy()
  click('前一帧')
  expect(changed).toHaveBeenLastCalledWith(1)
  click('后一帧')
  expect(changed).toHaveBeenLastCalledWith(2)
  fireEvent.keyDown(slider(), { key: 'ArrowLeft' })
  expect(changed).toHaveBeenLastCalledWith(1)
  fireEvent.keyDown(slider(), { key: 'End' })
  expect(changed).toHaveBeenLastCalledWith(3)
  fireEvent.keyDown(slider(), { key: 'Home' })
  expect(changed).toHaveBeenLastCalledWith(0)
})

it('cancels a queued animation frame when leaving the timeline', () => {
  const { tick, cancel } = animationClock()
  const { changed, view } = fixture()
  click('播放')
  tick(10)
  expect(changed).toHaveBeenCalledOnce()
  view.unmount()
  expect(cancel).toHaveBeenCalled()
  tick(200)
  expect(changed).toHaveBeenCalledOnce()
})

it('makes empty or single-frame data safe to display', () => {
  const changed = vi.fn()
  const view = render(<DriveTimeline frames={[]} index={0} onIndex={changed} />)
  expect(screen.getByText('没有可回放的采样帧。')).toBeTruthy()
  view.rerender(<DriveTimeline frames={[frames[0]!]} index={100} onIndex={changed} />)
  expect((screen.getByRole('button', { name: '播放' }) as HTMLButtonElement).disabled).toBe(true)
  expect((slider() as HTMLInputElement).disabled).toBe(true)
  expect(changed).not.toHaveBeenCalled()
})
