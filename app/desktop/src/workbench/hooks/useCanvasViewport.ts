import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'

const PAD_X = 32
const PAD_Y = 32
export const zoomPresets = [25, 50, 75, 100, 125, 150, 200, 300]

export const boundedZoom = (value: number): number =>
  Math.round(Math.max(0.25, Math.min(3, value)) * 1000) / 1000

const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && Boolean(target.closest('input,textarea,select,[contenteditable="true"]'))

export function computeFitZoom(
  areaWidth: number,
  areaHeight: number,
  screenWidth: number,
  screenHeight: number,
): number {
  if (areaWidth <= 0 || areaHeight <= 0 || screenWidth <= 0 || screenHeight <= 0) return 1
  return Math.max(
    0.05,
    Math.floor(Math.min(1, (areaWidth - PAD_X * 2) / screenWidth, (areaHeight - PAD_Y * 2) / screenHeight) * 1000) / 1000,
  )
}

export function useCanvasViewport(
  areaRef: RefObject<HTMLElement | null>,
  resolution: { width: number; height: number },
) {
  const [zoom, setZoom] = useState(1)
  const [zoomMode, setZoomMode] = useState<'fit' | 'manual'>('fit')
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [spaceDown, setSpaceDown] = useState(false)
  const [panning, setPanning] = useState(false)

  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const zoomModeRef = useRef(zoomMode)
  zoomModeRef.current = zoomMode
  const resRef = useRef(resolution)
  resRef.current = resolution
  const sizeRef = useRef(size)
  sizeRef.current = size
  const suppressClickUntilRef = useRef(0)
  const panRef = useRef<{ x: number; y: number; left: number; top: number; pointer: number } | null>(null)
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null)

  const stage = useMemo(() => ({
    width: resolution.width * zoom + PAD_X * 2,
    height: resolution.height * zoom + PAD_Y * 2,
  }), [resolution.width, resolution.height, zoom])

  const zoomPercent = Number((zoom * 100).toFixed(1))

  useLayoutEffect(() => {
    const pending = pendingScrollRef.current
    const el = areaRef.current
    if (pending && el) {
      pendingScrollRef.current = null
      el.scrollLeft = pending.left
      el.scrollTop = pending.top
    }
  }, [stage.width, stage.height, size.width, size.height, zoom, areaRef])

  const fitCanvas = useCallback(() => {
    const el = areaRef.current
    if (!el) return
    const nextSize = { width: el.clientWidth, height: el.clientHeight }
    const nextZoom = computeFitZoom(nextSize.width, nextSize.height, resRef.current.width, resRef.current.height)
    setSize(nextSize)
    setZoomMode('fit')
    setZoom(nextZoom)
    pendingScrollRef.current = { left: 0, top: 0 }
  }, [areaRef])

  const zoomTo = useCallback((value: number, anchor?: { x: number; y: number }) => {
    const el = areaRef.current
    if (!el || !Number.isFinite(value)) return
    const canvas = el.querySelector<HTMLElement>('[data-hmi-canvas-wrap]')
    if (!canvas) return
    const viewport = el.getBoundingClientRect()
    const rect = canvas.getBoundingClientRect()
    const point = anchor ?? { x: viewport.left + el.clientWidth / 2, y: viewport.top + el.clientHeight / 2 }
    const scaleX = rect.width / resRef.current.width || zoomRef.current
    const scaleY = rect.height / resRef.current.height || zoomRef.current
    const local = { x: (point.x - rect.left) / scaleX, y: (point.y - rect.top) / scaleY }
    const nextZoom = boundedZoom(value)
    const nextStageW = Math.max(sizeRef.current.width, resRef.current.width * nextZoom + PAD_X * 2)
    const nextStageH = Math.max(sizeRef.current.height, resRef.current.height * nextZoom + PAD_Y * 2)
    setZoomMode('manual')
    setZoom(nextZoom)
    pendingScrollRef.current = {
      left: (nextStageW - resRef.current.width * nextZoom) / 2 + local.x * nextZoom - (point.x - viewport.left),
      top: (nextStageH - resRef.current.height * nextZoom) / 2 + local.y * nextZoom - (point.y - viewport.top),
    }
  }, [areaRef])

  const zoomStep = useCallback((direction: number) => {
    const percentage = zoomRef.current * 100
    const next = direction > 0
      ? zoomPresets.find(p => p > percentage + 0.1)
      : [...zoomPresets].reverse().find(p => p < percentage - 0.1)
    if (next !== undefined) zoomTo(next / 100)
  }, [zoomTo])

  const resizeViewport = useCallback(() => {
    const el = areaRef.current
    if (!el) return
    if (zoomModeRef.current === 'fit') {
      fitCanvas()
      return
    }
    const curZ = zoomRef.current
    const curStageW = Math.max(sizeRef.current.width, resRef.current.width * curZ + PAD_X * 2)
    const curStageH = Math.max(sizeRef.current.height, resRef.current.height * curZ + PAD_Y * 2)
    const local = {
      x: (el.scrollLeft + sizeRef.current.width / 2 - (curStageW - resRef.current.width * curZ) / 2) / curZ,
      y: (el.scrollTop + sizeRef.current.height / 2 - (curStageH - resRef.current.height * curZ) / 2) / curZ,
    }
    const nextSize = { width: el.clientWidth, height: el.clientHeight }
    const nextStageW = Math.max(nextSize.width, resRef.current.width * curZ + PAD_X * 2)
    const nextStageH = Math.max(nextSize.height, resRef.current.height * curZ + PAD_Y * 2)
    setSize(nextSize)
    pendingScrollRef.current = {
      left: (nextStageW - resRef.current.width * curZ) / 2 + local.x * curZ - nextSize.width / 2,
      top: (nextStageH - resRef.current.height * curZ) / 2 + local.y * curZ - nextSize.height / 2,
    }
  }, [areaRef, fitCanvas])

  const onWheel = useCallback((event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? areaRef.current?.clientHeight || 480 : 1)
    zoomTo(zoomRef.current * Math.exp(-delta * 0.002), { x: event.clientX, y: event.clientY })
  }, [areaRef, zoomTo])

  const panMove = useCallback((event: PointerEvent) => {
    const pan = panRef.current
    const el = areaRef.current
    if (!pan || !el || event.pointerId !== pan.pointer) return
    el.scrollLeft = pan.left - (event.clientX - pan.x)
    el.scrollTop = pan.top - (event.clientY - pan.y)
  }, [areaRef])

  const endPan = useCallback(() => {
    if (panRef.current) suppressClickUntilRef.current = performance.now() + 100
    panRef.current = null
    setPanning(false)
    window.removeEventListener('pointermove', panMove)
    window.removeEventListener('pointerup', endPan)
    window.removeEventListener('pointercancel', endPan)
  }, [panMove])

  const onPointerDownCapture = useCallback((event: React.PointerEvent) => {
    const el = areaRef.current
    if (!(event.button === 1 || (event.button === 0 && spaceDown)) || isEditableTarget(event.target) || !el) return
    event.preventDefault()
    event.stopPropagation()
    panRef.current = {
      x: event.clientX,
      y: event.clientY,
      left: el.scrollLeft,
      top: el.scrollTop,
      pointer: event.pointerId,
    }
    setPanning(true)
    window.addEventListener('pointermove', panMove)
    window.addEventListener('pointerup', endPan, { once: true })
    window.addEventListener('pointercancel', endPan, { once: true })
  }, [areaRef, spaceDown, panMove, endPan])

  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (panning || performance.now() < suppressClickUntilRef.current) {
      event.preventDefault()
      event.stopPropagation()
    }
  }, [panning])

  const handleKeyDown = useCallback((event: KeyboardEvent): boolean => {
    if (isEditableTarget(event.target)) return false
    if (event.code === 'Space' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      setSpaceDown(true)
      event.preventDefault()
      return true
    }
    if (!event.ctrlKey && !event.metaKey) return false
    if (['+', '=', '-', '_', '0', '1'].includes(event.key)) {
      event.preventDefault()
      if (event.key === '0') fitCanvas()
      else if (event.key === '1') zoomTo(1)
      else zoomStep(['+', '='].includes(event.key) ? 1 : -1)
      return true
    }
    return false
  }, [fitCanvas, zoomTo, zoomStep])

  useEffect(() => {
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space') setSpaceDown(false)
    }
    const onBlur = (): void => {
      setSpaceDown(false)
      endPan()
    }
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      endPan()
    }
  }, [endPan])

  return {
    zoom,
    zoomMode,
    zoomPercent,
    stage,
    spaceDown,
    panning,
    fitCanvas,
    zoomTo,
    zoomStep,
    resizeViewport,
    onWheel,
    onPointerDownCapture,
    onClickCapture,
    handleKeyDown,
  }
}
