import { NativeSelect } from '../../../ui-kit/NativeSelect.tsx'
import { useEffect, useState } from 'react'
import type { Sequence } from '../../sequence/engine.ts'
import { keyOf, type Device, type SceneAxis } from '../kernel/model.ts'
import { ports } from '../kernel/config.ts'
import { defaultRigid, type RigidSpec, type PhysicsOptions } from '../kernel/rigid.ts'
import { sensorTypes, type Probe, type ProbeKind } from '../kernel/spatial.ts'
import { axes } from '../scene/bindings.ts'
import { caption, chain, compatible, conveyorTrack, drive, instrumentProbe, library, matchInstrument, progress, reparent, rotatingMount, type NodeInfo, type Part, type Vec } from './engine.ts'
import { primitive } from './geometry.ts'
import { anchors, anchorNames, placePart, worldPoint, type Anchor } from './placement.ts'
import s from './Assembly.module.css'

export function Numeric({ label, value, set, min=-1e6, max=1e6, step=1 }: {
  label: string; value: number; set(n: number): void; min?: number; max?: number; step?: number
}) {
  const [text,show] = useState(String(value))
  useEffect(()=>show(String(value)),[value])
  const commit = () => {
    const n = Number(text)
    if (!text.trim() || !Number.isFinite(n)) { show(String(value)); return }
    const valid = Math.max(min, Math.min(max, n))
    show(String(valid))
    if (valid !== value) set(valid)
  }
  return <input type="number" aria-label={label} step={step} min={min} max={max} value={text}
    onChange={e=>show(e.target.value)} onBlur={commit} onKeyDown={e=>{
      if (e.key === 'Enter') e.currentTarget.blur()
      if (e.key === 'Escape') show(String(value))
    }} />
}

export function VectorInputs({ label, value, set, positive=false, min, max=1e6 }: {
  label: string; value: Vec; set(v: Vec): void; positive?: boolean; min?:number; max?:number
}) {
  return <div className={s.vectors}>
    {(['X','Y','Z'] as const).map((axis,i)=><label key={axis}><span>{axis}</span>
      <Numeric label={label+' '+axis} value={value[i]!} min={min??(positive ? .01 : -1e6)} max={max} set={v=>{
        const next: Vec = [...value]; next[i]=v; set(next)
      }} />
    </label>)}
  </div>
}

function AnchorPlacement({part,parts,targets,edit}: {
  part:Part; parts:Part[]; targets:Part[]; edit(patch:Partial<Part>):void
}) {
  const [targetId,select]=useState(part.parent)
  const [own,chooseOwn]=useState<Anchor>('bottom')
  const [ref,chooseRef]=useState<Anchor|null>(null)
  const [offset,setOffset]=useState<Vec>([0,0,0])
  const target=targets.find(q=>q.id===targetId)
  const ownPoints=anchors(part), refPoints=target ? anchors(target) : {}
  const anchor=ownPoints[own] ? own : 'origin'
  const targetAnchor=ref && refPoints[ref] ? ref : refPoints.surface ? 'surface'
    : refPoints.movingTop && target?.id===part.parent ? 'movingTop' : refPoints.top ? 'top' : 'origin'
  const options=(points:ReturnType<typeof anchors>)=>(Object.keys(points) as Anchor[]).map(key=>
    <option key={key} value={key}>{anchorNames[key]}</option>)
  const position=placePart(parts,part,anchor,target,targetAnchor,offset)
  const invalid=position.some(x=>!Number.isFinite(x)||Math.abs(x)>1e6)
  const point=worldPoint(parts,part,anchor)
  return <details className={s.locator}>
    <summary>按基准点定位</summary>
    <div>
      <label>本件基准<NativeSelect aria-label="本件基准" value={anchor} onChange={e=>chooseOwn(e.target.value as Anchor)}>
        {options(ownPoints)}
      </NativeSelect></label>
      <label>参考部件<NativeSelect aria-label="参考部件" title={target ? caption(target) : '世界坐标'} value={target?.id ?? ''}
        onChange={e=>{select(e.target.value);chooseRef(null)}}>
        <option value="">世界坐标</option>{targets.map(t=><option key={t.id} value={t.id}>{caption(t)}</option>)}
      </NativeSelect></label>
      {target&&<label>参考基准<NativeSelect aria-label="参考基准" value={targetAnchor} onChange={e=>chooseRef(e.target.value as Anchor)}>
        {options(refPoints)}
      </NativeSelect></label>}
      <span>{target?'沿参考部件局部轴偏移':'目标世界坐标'} · mm</span>
      <VectorInputs label="基准偏移" value={offset} set={setOffset}/>
      <small>本件基准当前世界坐标（零位）<br/>{point.map(x=>+x.toFixed(3)).join(' / ')} mm</small>
      <small>只改变零位位置。基准面随模型旋转，要随动请另设「安装到」。</small>
      {invalid&&<small role="alert">定位结果超出范围。</small>}
      <button type="button" className={s.applyPosition} disabled={invalid} onClick={()=>edit({position})}>应用定位</button>
    </div>
  </details>
}

type DetectionProps = {
  part: Part; parts: Part[]; devices: Device[]; variables: Sequence['variables']; edit(patch: Partial<Part>): void
}

const hints = {
  photo:'光束被挡时接通，返回最近表面距离。',
  proximity:'按球心到目标表面的最短距离检测。',
  laser:'沿光轴测量最近表面距离，超量程返回 −1。',
  limit:'目标进入检测盒时接通，返回中心在轴向的投影，限于量程。',
  encoder:'轴运动时接通，读数保留方向。设备绑定决定运行时的位移。',
  weight:'累计检测盒内相交目标的设定质量，单位 kg。',
  vision:'识别框内最近的目标中心，合格时接通，返回横向偏差。普通部件视为合格。',
}
function Detection({part:p,parts,devices,variables,edit}:DetectionProps) {
  const spec=p.probe
  const targets=parts.filter(t=>!t.probe&&t!==p)
  const encoder=spec?.kind==='encoder'
  const options=targets.filter(t=>!encoder||t.joint!=='fixed')
  const target=options.find(t=>t.id===spec?.target)
  const set=(change:Partial<Probe>)=>{ if(spec)edit({probe:{...spec,...change}}) }
  const writers=new Map(devices.flatMap(d=>ports(d).filter(port=>port.dir==='write'&&port.name).map(port=>[keyOf(port.name!),d.name] as const)))
  const used=new Set(parts.flatMap(t=>t!==p&&t.probe?[keyOf(t.probe.input),keyOf(t.probe.analog)]:[]))
  const conflicts=spec?[spec.input,spec.analog].filter(v=>v&&writers.has(keyOf(v))):[]
  return <>
    <h3>空间传感器</h3>
    <label className={s.line}>检测方式<NativeSelect aria-label="检测方式" value={spec?.kind??''} onChange={e=>{
      const kind=e.target.value as ProbeKind|''
      if(!kind) {edit({probe:null});return}
      const probe=instrumentProbe(kind)
      if(!library[p.kind].detection)probe.offset=[0,0,0]
      if(spec) {
        const prior=instrumentProbe(spec.kind)
        if(!library[p.kind].detection||prior.offset.some((v,i)=>v!==spec.offset[i]))probe.offset=spec.offset
        if(!library[p.kind].detection||prior.axis!==spec.axis)probe.axis=spec.axis
        if(kind!=='encoder'||target&&target.joint!=='fixed')probe.target=spec.target
      }
      edit(matchInstrument({...p,probe,device:''}))
    }}>
      <option value="">不检测</option>
      {Object.entries(sensorTypes).map(([id,title])=><option key={id} value={id}>{title}</option>)}
    </NativeSelect></label>
    {spec&&<>
      <label>检测目标<NativeSelect aria-label="检测目标" title={target?.name} value={spec.target} onChange={e=>set({target:e.target.value,items:false})}>
        <option value="">选择{encoder?'运动轴':'部件'}</option>
        {!encoder&&<option value="*">全部非传感器部件</option>}
        {spec.target&&!target&&(encoder||spec.target!=='*')&&<option value={spec.target}>目标已失效</option>}
        {options.map(t=><option key={t.id} value={t.id}>{caption(t)}</option>)}
      </NativeSelect></label>
      {!encoder&&target&&conveyorTrack(target)&&<label className={s.check}><input type="checkbox" checked={spec.items} onChange={e=>set({items:e.target.checked})}/>检测带上工件</label>}
      {spec.items&&<small>应用后按绑定输送机的在带工件检测。搭建试动不生成工件。</small>}
      {encoder?<div className={s.line}>读数<NativeSelect aria-label="编码器读数" value={spec.measure} onChange={e=>set({measure:e.target.value as Probe['measure']})}>
        <option value="position">位置</option><option value="speed">速度</option><option value="pulses">累计脉冲</option>
      </NativeSelect></div>:<>
        {spec.kind!=='proximity'&&<div className={s.line}>检测方向<NativeSelect aria-label="检测方向" value={spec.axis} onChange={e=>set({axis:e.target.value as SceneAxis})}>
          {axes.map(axis=><option key={axis} value={axis}>{axis}</option>)}</NativeSelect></div>}
        <div className={s.line}>{spec.kind==='proximity'?'半径':'量程'} · mm<Numeric label="检测量程" value={spec.range} set={range=>set({range})} min={.001}/></div>
        {['weight','limit','vision'].includes(spec.kind)&&<div className={s.pairs}>
          <label>宽度 · mm<Numeric label="检测宽度" value={spec.width} set={width=>set({width})} min={.001}/></label>
          <label>高度 · mm<Numeric label="检测高度" value={spec.height} set={height=>set({height})} min={.001}/></label>
        </div>}
        <div>检测原点 · 模型局部 mm</div>
        <VectorInputs label="检测原点" value={spec.offset} set={offset=>set({offset})} />
      </>}
      {encoder&&spec.measure==='pulses'&&<div className={s.line}>脉冲 / {target?.joint==='rotate'?'转':'mm'}
        <Numeric label="脉冲当量" value={spec.count} set={count=>set({count:Math.round(count)})} min={1}/></div>}
      <small>{hints[spec.kind]}</small>
      <h3>步序输入</h3>
      {(['input','analog'] as const).map(field=>{
        const type=field==='input'?'Bool':'Real', name=spec[field]
        const inputs=variables.filter(v=>v.type===type&&v.dir==='input')
        const label=field==='input'?'开关量':'数值'
        return <label key={field}>{label} · {type}
          <NativeSelect aria-label={label+'输入'} value={name} onChange={e=>set({[field]:e.target.value,replace:false})}>
            <option value="">仅显示</option>
            {name&&!inputs.some(v=>v.name===name)&&<option value={name}>{name} · 待匹配</option>}
            {inputs.map(v=><option key={v.name} value={v.name} disabled={used.has(keyOf(v.name))}>
              {v.name}{used.has(keyOf(v.name))?' · 已占用':writers.has(keyOf(v.name))?' · 设备反馈':''}
            </option>)}
          </NativeSelect>
        </label>
      })}
      {!variables.length&&<small>从关联步序的仿真进入搭建，可选择输入变量。</small>}
      {!!conflicts.length&&<>
        <label className={s.check}><input type="checkbox" checked={spec.replace} onChange={e=>set({replace:e.target.checked})}/>接替原反馈</label>
        <small>{conflicts.map(v=>v+' 已由 '+writers.get(keyOf(v))+' 写入').join('，')}。应用前请确认或改选变量。</small>
      </>}
      <label className={s.check}><input type="checkbox" checked={spec.normallyClosed} onChange={e=>set({normallyClosed:e.target.checked})}/>常闭（开关量取反）</label>
      <div className={s.line}>防抖 · ms<Numeric label="防抖时间" value={spec.delay} set={delay=>set({delay:Math.round(delay)})} min={0} max={60000}/></div>
      <small>试动显示原始检测。正式扫描时开关量经防抖和常闭处理，数值同步采样。</small>
    </>}
  </>
}

type PhysicsFields={physics:PhysicsOptions;setPhysics(options:PhysicsOptions):void}
function PhysicsEditor({part:p,edit,physics,setPhysics}:PhysicsFields&Pick<DetectionProps,'part'|'edit'>) {
  const r=p.rigid
  const set=(delta:Partial<RigidSpec>)=>{if(r)edit({rigid:{...r,...delta}})}
  const free=p.joint==='fixed'&&!p.parent&&!p.device
  const jaw=p.kind==='gripper'&&p.joint==='translate'&&p.moving==='Drive'&&!p.source&&!!p.stroke
  return <>
    <h3>刚体物理</h3>
    <label className={s.line}>物理角色<NativeSelect aria-label="物理角色" value={r?.mode??''} onChange={e=>{
      const mode=e.target.value as RigidSpec['mode']|''
      if(!mode){edit({rigid:null});return}
      const rigid=defaultRigid(mode,p.kind==='round')
      if(r){rigid.friction=r.friction;rigid.bounce=r.bounce;rigid.shape=r.shape}
      edit({rigid,...(mode==='dynamic'&&!p.mass?{mass:1}:{})})
    }}>
      <option value="">不参与</option>
      <option value="dynamic" disabled={!free}>动态工件</option>
      <option value="surface">碰撞面</option>
      {p.kind==='gripper'&&<option value="grip" disabled={!jaw}>夹持区</option>}
    </NativeSelect></label>
    {!r&&!free&&<small>动态工件需安装在世界坐标，关节设为固定并解除设备绑定。</small>}
    {r?.mode==='grip'&&<>
      <div>夹持中心 · 模型局部 mm</div>
      <VectorInputs label="夹持中心" value={r.offset} set={offset=>set({offset})}/>
      <div>夹持区尺寸 · mm</div>
      <VectorInputs label="夹持区尺寸" min={.1} value={r.reach} set={reach=>set({reach})}/>
      <div className={s.line}>试动保持 · s<Numeric label="试动保持时间" value={r.hold} min={0} max={600} step={.1} set={hold=>set({hold})}/></div>
      <small>合爪到位时，抓取中心在绿框内且离夹持中心最近的工件。试动保持后自动张开，正式运行由夹爪设备控制。</small>
    </>}
    {r&&r.mode!=='grip'&&<>
      <div className={s.line}>碰撞形状<NativeSelect aria-label="碰撞形状" value={r.shape} onChange={e=>set({shape:e.target.value as RigidSpec['shape']})}>
        <option value="box">包围盒</option><option value="cylinder">圆柱体</option>
      </NativeSelect></div>
      <div className={s.pairs}>
        <label>摩擦系数<Numeric label="摩擦系数" value={r.friction} min={0} max={2} step={.05} set={friction=>set({friction})}/></label>
        <label>恢复系数<Numeric label="恢复系数" value={r.bounce} min={0} max={1} step={.05} set={bounce=>set({bounce})}/></label>
      </div>
      {r.mode==='dynamic'?<>
        <div className={s.line}>质量 · kg<Numeric label="质量" value={p.mass??1} min={.001} step={.1} set={mass=>edit({mass})}/></div>
        <div>初速度 · 世界坐标 mm/s</div>
        <VectorInputs label="初速度" min={-50000} max={50000} value={r.velocity} set={velocity=>set({velocity})}/>
        <h3>全场景环境</h3>
        <div className={s.line}>重力 · m/s²<Numeric label="重力加速度" value={physics.gravity} min={0} max={100} step={.1} set={gravity=>setPhysics({...physics,gravity})}/></div>
        <label className={s.check}><input type="checkbox" checked={physics.floor} onChange={e=>setPhysics({...physics,floor:e.target.checked})}/>地面碰撞（Y = 0）</label>
        <small>工件受重力、夹持和碰撞影响。为承台、挡板或推杆选择“碰撞面”后再试动。</small>
      </>:<small>固定件作为支撑或障碍物，运动件按关节轨迹推动工件。接触力不改变驱动轨迹。</small>}
    </>}
  </>
}

export default function Inspector({ part:p, parts, devices, variables, names, edit, align, setTime, time, focus, split, physics,setPhysics }: PhysicsFields&{
  variables: Sequence['variables']
  part: Part; parts: Part[]; devices: Device[]; names: NodeInfo[]; split(node: NodeInfo): void
  edit(patch: Partial<Part>): void; align(): void; setTime(t: number): void; time: number; focus(): void
}) {
  const { amount, driver } = drive(parts,p)
  const moving = p.joint !== 'fixed', rotary = p.joint === 'rotate'
  const source = parts.find(item=>item.id===p.source)
  const available = (key: 'parent'|'source') => parts.filter(item=>!chain(parts,item,key).includes(p))
  const lead = source?.joint==='rotate' && p.joint==='translate'
  const mount = rotatingMount(parts, p)
  const def = library[p.kind]
  const unit = rotary ? '°' : 'mm'
  const matches = devices.filter(d=>compatible(p,d))
  const pct = Math.max(0,Math.min(100,(time-driver.delay)*100/driver.duration))
  const target = names.find(n=>n.name===p.moving)
  return <>
    <div className={s.headline}><strong>{def.title}</strong><button onClick={focus}>聚焦</button></div>
    <label>部件名称<textarea className={s.partName} rows={1} aria-label="部件名称" value={p.name} maxLength={64}
      onChange={e=>edit({name:e.target.value.replace(/[\r\n]+/g,' ')})}
      onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.blur()}}}/></label>
    <label>安装到<NativeSelect aria-label="安装到" title={parts.find(t=>t.id===p.parent)?.name ?? '世界坐标'} disabled={p.rigid?.mode==='dynamic'} value={p.parent} onChange={e=>edit(reparent(parts,p,e.target.value))}>
      <option value="">世界坐标</option>{available('parent').map(q=><option key={q.id} value={q.id}>{caption(q)}</option>)}
    </NativeSelect></label>
    <div className={s.line}>位置 · mm<button onClick={align} disabled={!p.parent} title="对齐上级部件的运动原点">对齐父级</button></div>
    <VectorInputs label="位置" value={p.position} set={position=>edit({position})} />
    <AnchorPlacement key={p.id+'-'+p.parent} part={p} parts={parts} targets={available('parent')} edit={edit}/>
    <div>安装角度 · °</div>
    <VectorInputs label="安装角度" value={p.rotation} set={rotation=>edit({rotation})} />
    {primitive(p) && <>
      <label className={s.line}>尺寸 · mm<input type="color" aria-label="部件颜色" value={p.color} onChange={e=>edit({color:e.target.value})}/></label>
      <VectorInputs label="尺寸" positive value={p.size} set={size=>edit({size})}/>
    </>}
    <div className={s.line}>模型比例<Numeric label="模型比例" min={.001} max={1000} step={.1} value={p.scale} set={scale=>edit({scale})}/></div>
    {!moving&&!p.rigid&&<Detection part={p} parts={parts} devices={devices} variables={variables} edit={edit}/>}
    {!p.probe&&<PhysicsEditor part={p} edit={edit} physics={physics} setPhysics={setPhysics}/>}
    {!p.probe&&p.rigid?.mode!=='dynamic'&&<>
    <h3>运动关节</h3>
    <div className={s.mode} role="group" aria-label="关节类型">
      {(['fixed','translate','rotate'] as const).map((kind,i)=><button key={kind} aria-pressed={p.joint===kind} onClick={()=>{
        if (p.joint!==kind) edit({joint:kind,source:'',device:'',stroke:kind===def.joint ? def.stroke! : kind==='rotate'?90:100})
      }}>{['固定','直线','旋转'][i]}</button>)}
    </div>
    {(moving || p.kind==='custom') && !primitive(p) && <label>运动部件<NativeSelect aria-label="运动部件" value={p.moving} onChange={e=>{
          const moving=e.target.value
          const pivot=names.find(node=>node.name===moving)?.pivot ?? (moving ? def.pivot : undefined)
          edit({moving,pivot:pivot??[0,0,0]})
        }}>
        <option value="">整个模型</option>
        {p.kind==='custom' ? names.map(n=><option key={n.name} value={n.name}>{n.name}</option>) : def.joint && <option value="Drive">{p.kind==='gripper'?'双指对合':'内置运动件'}</option>}
      </NativeSelect></label>}
    {p.kind==='custom'&&!moving&&<div className={s.line}>
      <small>{target?.split?'保留原位，独立设关节':'选择可单独拆出的节点'}</small>
      <button disabled={!target?.split} onClick={()=>{if(target)split(target)}}>拆为部件</button>
    </div>}
    {moving && <>
      <div className={s.line}>局部轴向<NativeSelect aria-label="局部轴向" value={p.axis} onChange={e=>edit({axis:e.target.value as SceneAxis})}>
        {axes.map(axis=><option key={axis} value={axis}>{axis}</option>)}</NativeSelect></div>
      {rotary && <><div>旋转中心 · 模型局部 mm</div><VectorInputs label="旋转中心" value={p.pivot} set={pivot=>edit({pivot})}/></>}
      <label>传动来源<NativeSelect aria-label="传动来源" title={source?.name ?? '独立驱动'} value={p.source} onChange={e=>edit({source:e.target.value,ratio:1,device:''})}>
        <option value="">独立驱动</option>{available('source').filter(q=>q.joint!=='fixed').map(q=><option key={q.id} value={q.id}>{caption(q)}</option>)}
      </NativeSelect></label>
      {source ? <>
        <div className={s.line}>{lead?'导程 · mm/转':'传动倍率'}<Numeric label={lead?'导程':'传动倍率'} value={p.ratio} step={.1} set={ratio=>edit({ratio})}/></div>
        <span>联动量 {+amount.toFixed(4)} {unit} · 负值反向</span>
        {mount && <small role="status">底座也会跟随「{mount.name}」旋转。如只需直线运动，保留传动来源，把「安装到」改为世界坐标或固定机架。</small>}
      </> : <>
        <div className={s.line}>{rotary?'转角 · °':'行程 · mm'}<Numeric label={rotary?'转角':'行程'} value={p.stroke} set={stroke=>edit({stroke})}/></div>
        <div className={s.pairs}><label>延时 · s<Numeric label="延时" min={0} max={600} step={.1} value={p.delay} set={delay=>edit({delay})}/></label>
          <label>时长 · s<Numeric label="时长" min={.05} max={600} step={.1} value={p.duration} set={duration=>edit({duration})}/></label></div>
        <div className={s.line}>试动曲线<NativeSelect aria-label="试动曲线" value={p.curve} onChange={e=>edit({curve:e.target.value as Part['curve']})}>
          <option value="quintic">五次多项式</option><option value="linear">匀速</option><option value="cycloidal">摆线</option>
        </NativeSelect></div>
      </>}
      <label>驱动进度 {Math.round(pct)}% · {+((amount*progress(driver,time)).toFixed(3))} {unit}
        <input aria-label="驱动时间进度" type="range" min={0} max={100} step={.1} value={pct} onChange={e=>setTime(driver.delay+driver.duration*Number(e.target.value)/100)}/>
      </label>
      {p.moving==='Drive' && def.joint==='translate' && !rotary && Math.abs(amount)>def.stroke!*p.scale+1e-6 &&
        <small role="status">已超过模型的示例行程 {+(def.stroke!*p.scale).toFixed(3)} mm，运动件可能超出外壳。</small>}
    </>}
    <div className={s.line}>{conveyorTrack(p)?'单件质量':'质量'} · kg<Numeric label="质量" value={p.mass??1} min={0} step={.1} set={mass=>edit({mass})}/></div>
    <h3>对应设备</h3>
    {source ? <span>沿用 {driver.name} 的设备绑定</span> : <label>绑定设备<NativeSelect aria-label="绑定设备" title={matches.find(d=>d.id===p.device)?.name} value={p.device} onChange={e=>edit({device:e.target.value})}>
      <option value="">未绑定</option>
      {p.device && !matches.some(d=>d.id===p.device) && <option value={p.device}>{p.device} · 已失效</option>}
      {matches.map(d=><option key={d.id} value={d.id}>{d.name} · {d.id}</option>)}
    </NativeSelect></label>}
    <small>{moving ? '编辑时按试动曲线预览。保存后由绑定设备控制，未绑定的关节保持零位。' : conveyorTrack(p) ? '绑定输送带后显示带上的工件。较长的输送带可用多段首尾相接，绑定同一设备。' : '固定部件可作为支架或静态障碍。'}</small>
    </>}
    <label className={s.check}><input type="checkbox" checked={p.zone} onChange={e=>edit({zone:e.target.checked})}/>生成干涉区域</label>
  </>
}
