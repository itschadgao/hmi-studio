// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanvasProps } from '@react-three/fiber'
import { emptyVSim } from '../src/plc/vsim/kernel/config.ts'
import ScenePage from '../src/plc/vsim/scene/VSim3D.tsx'
import type { StoredVSim } from '../src/plc/vsim/vsimApi.ts'

const { nativePath, webgl } = vi.hoisted(() => ({ nativePath: vi.fn(), webgl: vi.fn() }))
vi.mock('../src/workbench/api/hmiApi.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/workbench/api/hmiApi.ts')>(), nativePathFor: nativePath,
}))
vi.mock('../src/plc/vsim/scene/webgl.ts', () => ({ inspectWebGL2: webgl }))
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ dpr }: CanvasProps) => <canvas aria-label="WebGL 画布" data-dpr={JSON.stringify(dpr)} />,
}))
vi.mock('@react-three/drei', () => ({ OrbitControls: () => null }))
vi.mock('three/addons/loaders/GLTFLoader.js', async () => {
  const { Group } = await import('three')
  return { GLTFLoader: class {
    async parseAsync() { return { scene: new Group(), parser: { associations: new Map() } } }
  } }
})

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })

function mockSceneRequest() {
  const request = vi.fn(async () => new Response(new ArrayBuffer(0)))
  vi.stubGlobal('fetch', request)
  return request
}

function open(file: 'scene.glb' | null = null) {
  const config: StoredVSim = { ...emptyVSim('aaaabbbbcccc'), id: '0123456789ab', updatedAt: '2026-12-11',
    scene: { file, bindings: [] } }
  const importScene = vi.fn(async () => {})
  const openRun = vi.fn(), change = vi.fn()
  render(<ScenePage config={config} draft={config} controls={null} placements={[]} replay={null} allowEdit allowImport
    importScene={importScene} saveCamera={vi.fn()} change={change} openRun={openRun} />)
  return { importScene, openRun, change }
}

describe('3D page', () => {
  it('shows the import entry without instantiating WebGL when there is no scene', () => {
    open()
    expect(screen.getByRole('heading', { name: '暂无 3D 场景' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '导入 GLB' })).toBeTruthy()
    expect(webgl).not.toHaveBeenCalled()
  })

  it('uses the native picker path for a local GLB', async () => {
    const { importScene } = open()
    nativePath.mockResolvedValue('C:\\工程\\机构.glb')
    const file = new File(['glTF'], '机构.glb')
    fireEvent.change(screen.getByLabelText('选择本机 GLB 文件'), { target: { files: [file] } })
    await waitFor(() => expect(importScene).toHaveBeenCalledWith('C:\\工程\\机构.glb'))
    expect(nativePath).toHaveBeenCalledWith(file)
  })

  it('keeps the 2D entry available when WebGL2 is unavailable', () => {
    webgl.mockReturnValue({ available: false, highQuality: false })
    const { openRun } = open('scene.glb')
    expect(screen.getByText('此窗口无法使用 WebGL 2')).toBeTruthy()
    expect(screen.getByText('场景中没有干涉区域，未做干涉检测。')).toBeTruthy()
    expect(screen.queryByLabelText('WebGL 画布')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '打开二维运行' }))
    expect(openRun).toHaveBeenCalledOnce()
  })

  it('defaults a limited GPU to standard and remembers quality independently of the project', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) })
    mockSceneRequest()
    webgl.mockReturnValue({ available: true, highQuality: false })
    const { change } = open('scene.glb')
    const quality = screen.getByRole<HTMLSelectElement>('combobox', { name: '画质' })
    expect(quality.value).toBe('standard')
    fireEvent.change(quality, { target: { value: 'high' } })
    expect(change).not.toHaveBeenCalled()
    cleanup()
    open('scene.glb')
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: '画质' }).value).toBe('high')
    await screen.findByLabelText('WebGL 画布')
  })

  it('passes a higher pixel ratio to Canvas in high quality without reloading the model', async () => {
    const request = mockSceneRequest()
    webgl.mockReturnValue({ available: true, highQuality: true })
    open('scene.glb')
    const canvas = await screen.findByLabelText('WebGL 画布')
    const quality = screen.getByRole('combobox', { name: '画质' })
    expect(canvas.getAttribute('data-dpr')).toBe('[1,1.5]')
    fireEvent.change(quality, { target: { value: 'standard' } })
    expect(canvas.getAttribute('data-dpr')).toBe('1')
    fireEvent.change(quality, { target: { value: 'high' } })
    expect(canvas.getAttribute('data-dpr')).toBe('[1,1.5]')
    expect(screen.getByLabelText('WebGL 画布')).toBe(canvas)
    expect(request).toHaveBeenCalledOnce()
  })

  it('keeps bindings in the panel beside the scene and counts what needs a look', () => {
    webgl.mockReturnValue({ available: false, highQuality: false })
    const config: StoredVSim = { ...emptyVSim('aaaabbbbcccc'), id: '0123456789ab', updatedAt: '2026-12-11',
      scene: { file: 'scene.glb', bindings: [{ node: 'gone', device: 'nobody', role: 'body', axis: 'X', stroke: 0, motion: 'translate' }] },
      sceneInfo: { revision: 'r1', nodes: [], warnings: [] } as unknown as StoredVSim['sceneInfo'] }
    render(<ScenePage config={config} draft={config} controls={null} placements={[]} replay={null} allowEdit allowImport
      importScene={vi.fn()} saveCamera={vi.fn()} change={vi.fn()} openRun={vi.fn()} wave={undefined as never} manual={{}} />)
    const panel = within(screen.getByRole('complementary', { name: '场景检查' }))
    expect(panel.queryByText('需检查的绑定')).toBeNull()
    expect(panel.getByLabelText('1 项需检查')).toBeTruthy()
    fireEvent.click(panel.getByRole('button', { name: /场景绑定/ }))
    expect(panel.getByText('gone · 场景中找不到节点')).toBeTruthy()
  })
})
