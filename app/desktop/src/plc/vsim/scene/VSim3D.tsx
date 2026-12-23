import { NativeSelect } from '../../../ui-kit/NativeSelect.tsx'
import { useProjectApi, useWorkbenchFocus } from '../../../WorkbenchContext.tsx'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, KitButton, Select } from '../../../ui-kit/index.tsx'
import { nativePathFor } from '../../../workbench/api/hmiApi.ts'
import { errorText } from '../../api.ts'
import plc from '../../Plc.module.css'
import { initSim, stepLabel } from '../../sequence/engine.ts'
import { ports } from '../kernel/config.ts'
import { compileSpace, sensorTypes } from '../kernel/spatial.ts'
import { length } from '../kernel/rigid.ts'
import { issueNames, keyOf, type CameraPose, type RunIssue, type ScenePlacement, type VSim } from '../kernel/model.ts'
import { DeviceReadout, runState, RunWorkspace, seconds, valueLabel, type RunControlsProps, type RunPane, type RunViewProps } from '../VSimRun.tsx'
import type { Replay } from '../workerMessages.ts'
import { createVSimApi, type StoredVSim } from '../vsimApi.ts'
import { BindingEditor, reviewBindings } from './BindingEditor.tsx'
import { ScenePicker } from './ScenePicker.tsx'
import { issueDevice } from './bindings.ts'
import { prepareReplay } from './replay.ts'
import type { CameraCommand, Selection } from './SceneViewport.tsx'
import type { SceneFrame } from './types.ts'
import { inspectWebGL2, type SceneQuality } from './webgl.ts'
import styles from './Scene.module.css'

const SceneViewport = lazy(() => import('./SceneViewport.tsx'))
const issueKey = (issue: RunIssue) => JSON.stringify([issue.t, issue.step, issue.kind, issue.text, issue.device, issue.path, issue.collision?.nodes])
const qualityKey = 'hmi-studio:vsim-3d-quality'

function readQuality(): SceneQuality | null {
  try {
    const value = localStorage.getItem(qualityKey)
    if (value === 'high' || value === 'standard') return value
  } catch { /* Storage may be unavailable. */ }
  return null
}

export default function VSim3D({ config, draft, controls, placements, replay, allowEdit, allowImport, importScene, saveCamera, change, openRun, openStep,
  view = 'scene', useDesign, usedBy, build, wave, manual }: {
  wave: RunViewProps['wave']; manual: RunViewProps['manual']
  /** `scene` chooses and binds the scene. `run` plays the simulation in it. */
  view?: 'scene' | 'run'
  useDesign?: ((id: string) => Promise<void>) | undefined; usedBy?: ((id: string) => string) | undefined; build?: (() => void) | undefined
  config: StoredVSim; draft: VSim; controls: RunControlsProps | null; placements: ScenePlacement[]; replay: Replay | null
  allowEdit: boolean; allowImport: boolean; importScene(path: string): Promise<void>; saveCamera(pose: CameraPose): void
  change(config: VSim): void; openRun(): void; openStep?: ((id: string) => void) | undefined
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const viewer = useRef<HTMLDialogElement>(null)
  const nativeFullScreen = useRef(false)
  const changingScreen = useRef(false)
  const [fileError, setFileError] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [replacePath, setReplacePath] = useState('')
  const [picking, setPicking] = useState(false)
  const running = view === 'run'
  const [pane, setPane] = useState<RunPane>('steps')
  const [selection, setSelection] = useState<Selection | null>(null)
  const [binding, setBinding] = useState(false)
  useWorkbenchFocus({ selectedDeviceId: selection?.device, selectedNode: selection?.node })
  const [command, setCommand] = useState<CameraCommand | null>(null)
  const [viewportReady, setViewportReady] = useState(false)
  const [fullScreen, setFullScreen] = useState(false)
  const [screenError, setScreenError] = useState('')
  const [seek, setSeek] = useState<number | null>(null)
  const [problem, setProblem] = useState<RunIssue | null>(null)
  const [pendingProblem, setPendingProblem] = useState<RunIssue | null>(null)
  const [preferredQuality, setPreferredQuality] = useState(readQuality)
  const cameraReader = useRef<(() => CameraPose) | null>(null)
  const sequence = controls?.sequence
  const status = controls?.status
  const playing = controls?.playing ?? false
  const fault = config.faults.find(item => item.id === controls?.settings.faultId)
  const hasScene = !!config.scene.file
  const webgl = useMemo(() => hasScene ? inspectWebGL2() : null, [hasScene])
  const quality = preferredQuality ?? (webgl?.highQuality ? 'high' : 'standard')
  const initial = useMemo<SceneFrame>(() => ({ t: 0, states: {}, parts: [], step: sequence?.initial ?? '', cycles: 0,
    values: sequence ? initSim(sequence).values : {} }), [sequence])
  const prepared = useMemo(() => replay ? prepareReplay(replay, initial.step, placements) : null, [replay, initial.step, placements])
  const canSeek = !playing && !!prepared && prepared.end === status?.t
  const sample = canSeek && seek !== null ? prepared.at(seek) : status ?? initial
  const frame = useMemo<SceneFrame>(()=>{
    const layout=draft.scene.spatial
    if(!layout||sample!==initial&&sample===status)return sample
    // Rebuild beam endpoints at the displayed pose, retaining discrete scan results for IO and faults.
    const projected=compileSpace(layout,draft.scene.bindings,draft.devices).sample(sample.t,id=>sample.states[id],sample.parts,sample.rigid)
    const readings=projected.map((r,i)=>{
      const previous=sample.readings?.[i]
      if(!previous)return r
      return {...previous,start:r.start,end:r.end,right:r.right,direction:r.direction}
    })
    return {...sample,readings}
  },[draft,sample,status,initial])
  const collisions = problem?.collision ? [problem.collision] : frame.collisions ?? []
  const issues = canSeek ? prepared.issues : status?.issues ?? []
  const visibleIssues = canSeek ? issues.filter(issue => issue.t >= prepared.start) : issues
  const selectedProblem = problem ? issueKey(problem) : ''
  const selectedIndex = selectedProblem ? visibleIssues.findIndex(issue => issueKey(issue) === selectedProblem) : -1
  const nextIssue = selectedIndex >= 0 ? visibleIssues[(selectedIndex + 1) % visibleIssues.length]
    : visibleIssues.find(issue => issue.t > frame.t) ?? visibleIssues[0]
  const selectedDevice = draft.devices.find(device => keyOf(device.id) === keyOf(selection?.device ?? ''))
  const represented = new Set(draft.scene.bindings.map(binding => keyOf(binding.device)))
  const available = draft.devices.filter(device => represented.has(keyOf(device.id)))

  useEffect(() => () => {
    if (nativeFullScreen.current) void window.hmiDesktop?.windowControl?.('exit-fullscreen').catch(() => {})
  }, [])

  async function toggleFullScreen(enter: boolean) {
    const surface = viewer.current
    if (!surface || changingScreen.current || enter === fullScreen) return
    changingScreen.current = true
    setScreenError('')
    const control = window.hmiDesktop?.windowControl
    try {
      if (enter) {
        // Older shells can still expand the viewer within the current window.
        if (control) {
          try { await control('enter-fullscreen'); nativeFullScreen.current = true }
          catch { nativeFullScreen.current = false }
        }
        if (!surface.isConnected) {
          if (nativeFullScreen.current) await control?.('exit-fullscreen')
          nativeFullScreen.current = false
          return
        }
        surface.close()
        surface.showModal()
      } else {
        if (nativeFullScreen.current) await control?.('exit-fullscreen')
        nativeFullScreen.current = false
        surface.close()
        surface.show()
      }
      setFullScreen(enter)
    } catch {
      if (enter && nativeFullScreen.current) {
        void control?.('exit-fullscreen').catch(() => {})
        nativeFullScreen.current = false
      }
      if (!surface.open && surface.isConnected) surface.show()
      setScreenError('无法切换全屏，请在当前窗口继续查看。')
    } finally { changingScreen.current = false }
  }

  const select = useCallback((item: Selection | null) => { setSelection(item); setProblem(null); if (item) setPane('devices') }, [])
  const focus = useCallback((item: Selection) => {
    select(item)
    setCommand(previous => ({ number: (previous?.number ?? 0) + 1, selection: item }))
  }, [select])
  const locate = (issue: RunIssue) => {
    if (playing) controls?.action({ type: 'pause' })
    setSeek(issue.t)
    setPendingProblem(issue)
  }
  useEffect(() => {
    if (!pendingProblem || playing || !canSeek) return
    const issue = pendingProblem
    const collision = issue.collision
    const device = collision
      ? collision.devices.map(id => draft.devices.find(item => keyOf(id) === keyOf(item.id))).find(Boolean)
      : issueDevice(issue, draft.devices, draft.scene.bindings, draft.interlocks, fault)
    const selected = device ? { device: device.id } : null
    setProblem(issue)
    setSelection(selected)
    if (collision || selected) setCommand(previous => ({ number: (previous?.number ?? 0) + 1,
      ...(selected ? { selection: selected } : {}), ...(collision ? { collision } : {}) }))
    setPendingProblem(null)
  }, [pendingProblem, playing, canSeek, draft, fault])

  const clearReplay = useCallback(() => { setSeek(null); setProblem(null); setPendingProblem(null) }, [])
  useEffect(() => { if (playing) clearReplay() }, [playing, clearReplay])
  const upload = async (path: string) => {
    setChoosing(true)
    try {
      await importScene(path)
      clearReplay()
      select(null)
      setCommand(null)
    } catch (reason) { setFileError(errorText(reason)) }
    finally { setChoosing(false) }
  }
  const choose = async (file?: File) => {
    if (!file || !allowImport || choosing) return
    setFileError('')
    setChoosing(true)
    try {
      const path = await nativePathFor(file)
      if (!path) throw new Error('无法读取本机路径，请在 HMI Studio 窗口选择 GLB。')
      setPicking(false)
      if (hasScene) setReplacePath(path)
      else await upload(path)
    } catch (reason) { setFileError(errorText(reason)) }
    finally { setChoosing(false) }
  }
  const importButton = <KitButton className={plc.button} disabled={!allowImport || choosing}
    onClick={() => fileInput.current?.click()}>{choosing ? '正在导入…' : hasScene ? '更换 GLB' : '导入 GLB'}</KitButton>
  const assemblyId = config.scene.spatial?.origin ?? config.sceneInfo?.assemblyId
  const picker = useDesign && build ? <ScenePicker usedBy={usedBy} disabled={!allowImport || choosing} current={hasScene ? assemblyId : undefined} create={build}
    use={design => {
      setPicking(false); setFileError(''); setChoosing(true)
      void useDesign(design.id).catch(reason => setFileError(errorText(reason))).finally(() => setChoosing(false))
    }}>{importButton}</ScenePicker> : importButton
  const step = sequence?.steps.find(item => item.id === frame.step)
  const speed = controls?.settings.speed
  const vsimApi = useProjectApi(createVSimApi)
  const url = vsimApi.sceneUrl(config.id, config.sceneInfo?.revision)

  const viewerPane = <dialog open ref={viewer} className={styles.viewer} aria-label="3D 场景"
          role={fullScreen ? 'dialog' : 'region'} onCancel={event => {
            if (fullScreen) { event.preventDefault(); void toggleFullScreen(false) }
          }}>
          {!running && <div className={styles.viewToolbar}>
            <div className={plc.toolbar}>
              <KitButton className={plc.button} disabled={!viewportReady} onClick={() => {
                setCommand(previous => ({ number: (previous?.number ?? 0) + 1 }))
              }}>适合全部</KitButton>
              <KitButton className={plc.button} disabled={!viewportReady || !allowEdit} onClick={() => {
                const pose = cameraReader.current?.()
                if (pose) saveCamera(pose)
              }}>保存相机视角</KitButton>
              <KitButton className={plc.button} disabled={!viewportReady} onClick={() => void toggleFullScreen(!fullScreen)}>
                {fullScreen ? '退出全屏' : '全屏'}
              </KitButton>
              {webgl?.available && <label className={styles.quality}>画质
                <NativeSelect value={quality} onChange={event => {
                  const value = event.currentTarget.value === 'high' ? 'high' : 'standard'
                  setPreferredQuality(value)
                  try { localStorage.setItem(qualityKey, value) } catch { /* Keep the selection for this view. */ }
                }}>
                  <option value="standard">标准</option>
                  <option value="high">高</option>
                </NativeSelect>
              </label>}
            </div>
          </div>}
          {screenError && <p className={styles.sceneNotice + ' ' + plc.error} role="alert">{screenError}</p>}
          {!running && !config.scene.zones?.length && <p className={styles.sceneNotice}>{config.scene.spatial?.physics
              ?'已启用刚体接触。未配置独立的干涉报警区域。':'场景中没有干涉区域，未做干涉检测。'}</p>}
          <div className={styles.viewport} role="region" aria-label="3D 场景视口">
            {running && <div className={styles.viewTools}>
              <KitButton className={plc.button} disabled={!viewportReady} onClick={() => setCommand(previous => ({ number: (previous?.number ?? 0) + 1 }))}>适合全部</KitButton>
              <KitButton className={plc.button} disabled={!viewportReady} onClick={() => void toggleFullScreen(!fullScreen)}>{fullScreen ? '退出全屏' : '全屏'}</KitButton>
            </div>}
            {/* The run bar sits outside the dialog, so its readings move here in full screen. */}
            {running && (fullScreen || collisions.length > 0) && <dl className={styles.overlay} data-compact={!fullScreen || undefined}>
              {fullScreen && <>
                <div><dt>状态</dt><dd>{canSeek && seek !== null ? '回放' : runState(status, playing)}</dd></div>
                <div><dt>当前步</dt><dd>{stepLabel(step)}</dd></div>
                <div><dt>仿真时间</dt><dd>{seconds(frame.t, 3)} s</dd></div>
                <div><dt>循环</dt><dd>{frame.cycles} <small>/ {controls?.settings.cycles ?? '—'}</small></dd></div>
              </>}
              {collisions.length > 0 && <div className={styles.collisionState}>
                <dt>干涉</dt><dd>{collisions.length === 1 ? collisions[0]!.devices.join(' × ') : collisions.length + ' 组干涉'}</dd>
              </div>}
            </dl>}
            {!webgl?.available ? <div className={styles.viewportMessage}>
              <strong>此窗口无法使用 WebGL 2</strong>
              <p>二维视图仍可运行同一份仿真。</p>
              {!running && <KitButton className={plc.button} onClick={openRun}>打开二维运行</KitButton>}
            </div> : <Suspense fallback={<p role="status" className={styles.viewportMessage}>正在加载 3D 查看器…</p>}>
              <SceneViewport key={url} url={url} info={config.sceneInfo} frame={frame} placements={placements}
                ground={!!config.scene.spatial?.physics?.floor}
                bindings={draft.scene.bindings} devices={draft.devices} camera={draft.scene.camera} command={command}
                selection={problem?.collision ? null : selection} problem={problem} select={select} focus={focus} cameraReader={cameraReader} ready={setViewportReady}
                collisions={collisions} quality={quality} playing={playing && speed !== 'fast'} />
            </Suspense>}
          </div>
          {running && <div className={styles.timeline}>
            <span title="拖动回放历史状态，暂停后可用">回放</span>
            <input type="range" aria-label="回放时间" aria-valuetext={seconds(frame.t, 3) + ' 秒'} disabled={!canSeek}
              min={prepared?.start ?? 0} max={prepared?.end ?? Math.max(frame.t, 1)} step={1}
              value={frame.t} onChange={event => {
                setSeek(event.currentTarget.valueAsNumber); setProblem(null); setPendingProblem(null)
              }} />
            <span data-testid="vsim-scene-clock">{seconds(frame.t)} / {seconds((canSeek ? prepared.end : status?.t) ?? 0)} s</span>
            <KitButton className={plc.button} disabled={!nextIssue || !status?.scans} onClick={() => { if (nextIssue) { setPane('issues'); locate(nextIssue) } }}>下一条问题</KitButton>
          </div>}
        </dialog>
  const readings = <>
          {running&&draft.scene.spatial?.physics&&<section className={styles.inspectorSection} aria-label="刚体物理">
            <h3>刚体物理 <small>重力 {draft.scene.spatial.physics.gravity} m/s²</small></h3>
            {!frame.rigid&&<p>运行后显示工件高度、速度和接触状态。</p>}
            {frame.rigid?.map(body=><div className={styles.probe} key={body.id}>
              <div><strong>{body.name}</strong><b data-on={!!body.heldBy||!!body.contacts.length}>
                {body.heldBy?'夹持中':body.sleeping?'静止':body.contacts.length?'接触':body.velocity[1]<-.001?'下落':'自由'}</b></div>
              <div><small>质心高度</small><span>{+(body.center[1]*1000).toFixed(2)} mm</span></div>
              <div><small>速度</small><span>{+(length(body.velocity)*1000).toFixed(1)} mm/s</span></div>
              <small>{body.heldBy?'夹持 · '+body.heldBy:'接触 · '+(body.contacts.join('、')||'无')}</small>
            </div>)}
          </section>}
          {!!frame.readings?.length&&<section className={styles.inspectorSection} aria-label="空间传感器">
            <h3>空间传感器 <small>{frame.t?'扫描反馈':'零位预览'}</small></h3>
            {frame.readings.map(r=>{
              const signal=frame.t&&r.input?frame.values[keyOf(r.input)]:r.active
              const number=frame.t&&r.analog?frame.values[keyOf(r.analog)]:r.value
              const target=r.kind==='encoder'?(r.raw?'运动':'静止'):r.kind==='vision'&&r.hit&&!r.raw?'不合格':r.hit?'命中':'未命中'
              return <div key={r.id} className={styles.probe}>
                <div><strong title={sensorTypes[r.kind]}>{r.name}</strong><b data-on={r.raw}>{target}</b></div>
                {r.hit&&<small>{r.hit}</small>}
                {r.input&&<div><code>{r.input}</code><span>{valueLabel(signal)}</span></div>}
                <div><code>{r.analog||'读数'}</code><span>{valueLabel(number)} {r.unit}</span></div>
                {r.input&&r.active!==signal&&<small>检测输出 {valueLabel(r.active)}，输入已被强制。</small>}
              </div>
            })}
          </section>}
  </>
  if (running && hasScene && controls) return <RunWorkspace controls={{ ...controls, action: action => {
    if (action.type === 'run' || action.type === 'scan' || action.type === 'step') clearReplay()
    controls.action(action)
  }, reset: () => { controls.reset(); clearReplay() } }} wave={wave} manual={manual} openStep={openStep} stage={viewerPane}
    frame={frame} replaying={canSeek && seek !== null} selected={selection?.device ?? ''} onSelect={device => select(device ? { device } : null)}
    focusDevice={viewportReady ? device => focus({ device }) : undefined} readings={readings} pane={pane} setPane={setPane} issueCount={issues.length}
    issues={<div className={styles.runIssues}>
            {issues.length ? <ul className={styles.issues} aria-label="3D 运行问题">{issues.map((issue, i) => {
              const active = selectedProblem === issueKey(issue)
              return <li key={i}><button type="button" aria-pressed={active} data-error={issue.level === 'error' || undefined}
                disabled={canSeek && issue.t < prepared.start} onClick={() => locate(issue)}>
                <strong>{issueNames[issue.kind]}{issue.stepNo > 0 && ` · 第 ${issue.stepNo} 步`}</strong>
                <span>{seconds(issue.t, 3)} s · {issue.text}</span>
                {issue.collision && <code>{issue.collision.nodes.join(' × ')}</code>}
                {active && issue.collision && <span className={styles.collisionPosition}>
                  交叠中心 <code>{issue.collision.position.map(value => value.toFixed(3)).join(' / ')} m</code>
                </span>}
                {issue.waiting?.flatMap(item => item.variables).length ? <code>{[...new Set(issue.waiting.flatMap(item => item.variables))].join('、')}</code> : null}
              </button>
                {openStep && issue.step && issue.stepNo > 0 && <KitButton className={plc.button} onClick={() => openStep(issue.step)}
                  aria-label={`查看第 ${issue.stepNo} 步`}>查看此步</KitButton>}
              </li>
            })}</ul> : <p>{status?.stop ? '本次运行未发现问题。' : '检查结果随扫描更新。'}</p>}
            {problem && !problem.collision && !selectedDevice && <p>该问题未关联到可聚焦的部件。</p>}
      {!config.scene.zones?.length && <p>{config.scene.spatial?.physics ? '已启用刚体接触。未配置独立的干涉报警区域。' : '场景中没有干涉区域，未做干涉检测。'}</p>}
    </div>} />
  const showBinding = binding && !!config.sceneInfo
  const bindingIssues = config.sceneInfo ? reviewBindings(config.sceneInfo, draft).diagnostics.length : 0
  return <div className={styles.page}>
    <input ref={fileInput} type="file" hidden accept=".glb,model/gltf-binary" aria-label="选择本机 GLB 文件"
      onChange={event => { void choose(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />
    {fileError && <p className={plc.error} role="alert">{fileError}</p>}
    {!hasScene ? <section className={styles.empty} aria-labelledby="vsim-scene-empty">
      <h3 id="vsim-scene-empty">暂无 3D 场景</h3>
      <p>选择一个 3D 场景，部件会按编号和名称自动绑定到设备。没有场景也可以运行，只是看不到 3D 画面。</p>
      {choosing && <p role="status">正在生成场景…</p>}
      {!allowImport && allowEdit && <p>保存当前配置后即可选择。</p>}
      {picker}
    </section> : <>
      <div className={styles.workbench}><div className={styles.sourceBar}>
        <span><strong>{assemblyId ? '项目 3D 场景' : '来自 GLB 文件'}</strong>
          <small>{choosing ? '正在生成场景…' : `${config.scene.bindings.length} 个绑定。${assemblyId ? '编辑后保存即生效，已调整的绑定和视角会保留。' : '更换场景会重建绑定并重置视角。'}`}</small></span>
        <div className={plc.toolbar}>
          {build && !!assemblyId && <KitButton className={plc.button} disabled={!allowImport || choosing} onClick={build}>编辑场景</KitButton>}
          {useDesign ? <KitButton className={plc.button} disabled={!allowImport || choosing} onClick={() => setPicking(true)}>更换场景…</KitButton> : importButton}
        </div>
      </div>
      <div className={styles.sceneBody}>
        <div className={styles.stage}>{viewerPane}</div>
        <aside className={styles.inspector} aria-label="场景检查">
          <div className={styles.inspectorHead}><div className={plc.segmented} role="group" aria-label="场景信息内容">
            <button type="button" aria-pressed={!showBinding} onClick={() => setBinding(false)}>部件与 IO</button>
            <button type="button" aria-pressed={showBinding} disabled={!config.sceneInfo} onClick={() => setBinding(true)}>场景绑定
              {bindingIssues > 0 && <b className={styles.count} aria-label={bindingIssues + ' 项需检查'}>{bindingIssues}</b>}</button>
          </div></div>
          <div className={styles.inspectorScroll}>
          {showBinding && config.sceneInfo ? <BindingEditor key={config.sceneInfo.revision} info={config.sceneInfo} draft={draft} disabled={!allowEdit} change={change} picked={selection?.node} /> : <>
          {readings}
          <section className={styles.inspectorSection}>
            {available.length > 0 ? <>
              <Select label="查看设备" value={selectedDevice?.id ?? ''} options={[{ value: '', label: '选择设备' },
                ...available.map(device => ({ value: device.id, label: device.name }))]}
                onChange={device => select(device ? { device } : null)} />
              {selectedDevice ? <>
                <div className={styles.selectedDevice}>
                  <DeviceReadout device={selectedDevice} status={frame} />
                  {selection?.node && <code title={selection.node}>{selection.node}</code>}
                </div>
                <div className={plc.toolbar}><KitButton className={plc.button} disabled={!viewportReady}
                  onClick={() => focus({ device: selectedDevice.id })}>聚焦设备</KitButton></div>
                <dl className={styles.io}>{ports(selectedDevice).filter(port => port.name).map(port => <div key={port.path}>
                  <dt title={port.name}><code>{port.name}</code><small>{port.dir === 'write' ? '输入' : '输出'}</small></dt>
                  <dd data-on={frame.values[keyOf(port.name!)] === true || undefined}>{valueLabel(frame.values[keyOf(port.name!)])}</dd>
                </div>)}</dl>
              </> : <p>点选视口中的部件，或从列表选择设备。</p>}
            </> : <p>到「场景绑定」中关联设备。</p>}
          </section></>}
          </div>
        </aside>
      </div></div>
    </>}
    {picking && <Dialog open title="更换 3D 场景" onOpenChange={open => { if (!open) setPicking(false) }}>{picker}</Dialog>}
    {!!replacePath && <Dialog open title="更换当前 GLB？" confirmLabel="更换" onOpenChange={open => { if (!open) setReplacePath('') }}
      onConfirm={() => { const path = replacePath; setReplacePath(''); void upload(path) }}>
      <p>导入后会按新文件的标签重建绑定，并恢复默认视角。</p>
    </Dialog>}
  </div>
}
