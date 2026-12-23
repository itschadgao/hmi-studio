// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AssemblyEditor from '../src/plc/vsim/assembly/AssemblyEditor.tsx'
import { catalogKinds } from '../src/plc/vsim/assembly/Shelf.tsx'
import { builtins } from '../src/plc/vsim/assembly/engine.ts'
import type { Layout } from '../src/plc/vsim/assembly/engine.ts'
import { deleteDesign, saveDesign } from '../src/plc/vsim/assembly/files.ts'

const sync=vi.hoisted(()=>({run:vi.fn()}))
vi.mock('../src/plc/vsim/assembly/apply.ts',async load=>({...await load<object>(),syncDesign:sync.run}))
vi.mock('../src/plc/vsim/assembly/Viewport.tsx',()=>({default:()=>null}))
vi.mock('../src/plc/vsim/assembly/files.ts',()=>({
  imageUrl:(kind:string)=>kind+'.png',
  listDesigns:async()=>({items:[]}),
  saveDesign:vi.fn(async (doc: Layout)=>({...doc,id:'0123456789ab',revision:'a'})),
  deleteDesign:vi.fn(async ({id}: Layout)=>({deleted:id})),
}))
const synced=(done:string[]=[],failed:string[]=[])=>({configs:[],done,failed,note:''})
beforeEach(()=>{sync.run.mockResolvedValue(synced())})
afterEach(()=>{cleanup();vi.clearAllMocks()})
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement
const click=(name:string)=>fireEvent.click(button(name))
const inMenu=(name:RegExp)=>{ // Reads one entry and leaves the menu closed.
  click('更多场景操作')
  const row=screen.queryByRole('menuitem',{name}) as HTMLButtonElement|null
  const state=row&&(row.disabled||row.getAttribute('aria-disabled')==='true'?'disabled':'enabled')
  click('更多场景操作')
  return state
}
const choose=(name:string)=>{click('更多场景操作');fireEvent.click(screen.getByRole('menuitem',{name}))}
const number=(name:string)=>screen.getByRole('spinbutton',{name}) as HTMLInputElement
const select=(name:string,value:string)=>fireEvent.change(screen.getByRole('combobox',{name}),{target:{value}})
const tree=()=>within(screen.getByRole('list',{name:'装配树'})).getAllByRole('button')
const draw=async(locked=false)=>{
  const close=vi.fn()
  render(<AssemblyEditor config={null} locked={locked} close={close} registerLeave={undefined} applied={vi.fn()} />)
  await waitFor(()=>expect(tree()).toHaveLength(12))
  return close
}
it('edits a blank scene, undoes an array and prompts before leaving unsaved changes',async()=>{
  const close=await draw()
  select('新建或打开场景','empty')
  click('添加气缸')
  expect(number('行程').value).toBe('100')
  fireEvent.change(number('行程'),{target:{value:'65'}})
  fireEvent.blur(number('行程'))
  click('阵列')
  click('生成阵列')
  expect(tree()).toHaveLength(4)
  click('撤销')
  expect(tree()).toHaveLength(1)
  expect(number('行程').value).toBe('65')
  click('重做')
  expect(tree()).toHaveLength(4)
  click('‹ 返回工站')
  expect(close).not.toHaveBeenCalled()
  click('保存')
  await waitFor(()=>expect(close).toHaveBeenCalledWith(false))
  expect(vi.mocked(saveDesign).mock.calls[0]![0].parts).toHaveLength(4)
})
it('offers a linked screw actuator and a nested four-axis example without requiring a sequence',async()=>{
  await draw()
  select('新建或打开场景','station')
  fireEvent.click(tree().find(b=>b.textContent?.includes('直线模组'))!)
  expect(number('导程').value).toBe('20')
  expect(screen.getByText(/联动量 210 mm/)).toBeTruthy()
  select('新建或打开场景','robot')
  expect(tree().some(b=>b.textContent?.includes('腕关节'))).toBeTruthy()
  expect(button('用于工站…').disabled).toBe(false)
})
it('does not allow writes without the PLC entitlement', async()=>{
  await draw(true)
  expect(button('保存场景').disabled).toBe(true)
  expect(button('导入 GLB').disabled).toBe(true)
  expect(inMenu(/导出 GLB/)).toBe('disabled')
  expect(button('试动').disabled).toBe(false)
})
it('edits a full-length scene name with the keyboard and protects unsaved edits from deletion',async()=>{
  await draw()
  expect(inMenu(/删除场景/)).toBeNull()
  const label='装配场景名称'.repeat(8)
  click('编辑场景名称')
  let dialog=within(screen.getByRole('dialog',{name:'编辑场景名称'}))
  fireEvent.change(dialog.getByRole('textbox',{name:'场景名称'}),{target:{value:label}})
  fireEvent.keyDown(dialog.getByRole('textbox',{name:'场景名称'}),{key:'Enter'})
  expect(button('编辑场景名称').textContent).toBe(label)
  click('保存场景')
  await waitFor(()=>expect(button('更多场景操作').disabled).toBe(false))
  expect(inMenu(/删除场景/)).toBe('enabled')
  click('编辑场景名称')
  dialog=within(screen.getByRole('dialog',{name:'编辑场景名称'}))
  const input=dialog.getByRole('textbox',{name:'场景名称'}) as HTMLTextAreaElement
  expect(input.value).toBe(label)
  fireEvent.change(input,{target:{value:'取消的名称'}})
  fireEvent.click(dialog.getByRole('button',{name:'取消'}))
  expect(button('编辑场景名称').textContent).toBe(label)
  click('添加气缸')
  expect(inMenu(/删除场景/)).toBe('disabled')
  click('撤销')
  choose('删除场景')
  let confirm=within(screen.getByRole('alertdialog',{name:'删除 3D 场景？'}))
  expect(confirm.getByText(new RegExp(label))).toBeTruthy()
  fireEvent.click(confirm.getByRole('button',{name:'取消'}))
  expect(deleteDesign).not.toHaveBeenCalled()
  choose('删除场景')
  confirm=within(screen.getByRole('alertdialog',{name:'删除 3D 场景？'}))
  fireEvent.click(confirm.getByRole('button',{name:'删除场景'}))
  await waitFor(()=>expect(deleteDesign).toHaveBeenCalledWith(expect.objectContaining({id:'0123456789ab',revision:'a',name:label}), 'local'))
  expect(inMenu(/删除场景/)).toBeNull()
  expect(screen.queryByRole('list',{name:'装配树'})).toBeNull()
})
it('adds distinct instrument models, switches the housing and keeps a user label',async()=>{
  await draw()
  select('新建或打开场景','empty')
  for(const [title,kind] of [['光电传感器','photo'],['激光测距仪','laser'],['编码器','encoder']] as const) {
    click('添加'+title)
    expect((screen.getByRole('combobox',{name:'检测方式'}) as HTMLSelectElement).value).toBe(kind)
  }
  click('保存场景')
  await waitFor(()=>expect(vi.mocked(saveDesign)).toHaveBeenCalledTimes(1))
  const snapshot=vi.mocked(saveDesign).mock.calls[0]![0]
  expect(snapshot.parts.map(p=>p.kind)).toEqual(['sensor','laser','encoder'])
  await waitFor(()=>expect(button('保存场景').disabled).toBe(false))
  fireEvent.change(screen.getByRole('textbox',{name:'部件名称'}),{target:{value:'定位反馈'}})
  select('检测方式','laser')
  expect((screen.getByRole('textbox',{name:'部件名称'}) as HTMLInputElement).value).toBe('定位反馈')
  expect(number('检测原点 X').value).toBe('22')
  click('保存场景')
  await waitFor(()=>expect(vi.mocked(saveDesign)).toHaveBeenCalledTimes(2))
  expect(vi.mocked(saveDesign).mock.calls[1]![0].parts[2]!.kind).toBe('laser')
})

it('filters the complete equipment library and adds dedicated probes with mounted offsets', async()=>{
  await draw()
  expect([...catalogKinds].sort()).toEqual([...builtins].sort())
  select('新建或打开场景','empty')
  select('设备分类','检测与仪表')
  expect(screen.queryByRole('button',{name:'添加气缸'})).toBeNull()
  const query=screen.getByRole('searchbox',{name:'搜索设备'})
  fireEvent.change(query,{target:{value:'电子秤'}})
  click('添加称重平台')
  expect(number('检测原点 Y').value).toBe('58')
  expect((screen.getByRole('combobox',{name:'检测方向'}) as HTMLSelectElement).value).toBe('Y')
  fireEvent.change(query,{target:{value:'限位'}})
  click('添加滚轮行程开关')
  expect(number('检测原点 X').value).toBe('21')
  expect(number('检测原点 Y').value).toBe('102')
  fireEvent.change(query,{target:{value:'SHAFT position'}})
  expect(screen.getByRole('button',{name:'添加编码器'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'添加滚轮行程开关'})).toBeNull()
  fireEvent.change(query,{target:{value:'箱子'}})
  click('清除筛选')
  click('添加包装纸箱')
  click('保存场景')
  await waitFor(()=>expect(saveDesign).toHaveBeenCalledOnce())
  expect(vi.mocked(saveDesign).mock.calls[0]![0].parts.map(p=>p.kind)).toEqual(['scale','limit','carton'])
})

it('filters by industry and adds a complete six-axis robot in one undoable step',async()=>{
  await draw()
  select('新建或打开场景','empty')
  select('设备分类','水处理与环保')
  expect(button('添加离心泵')).toBeTruthy()
  expect(screen.queryByRole('button',{name:'添加六轴机器人整机'})).toBeNull()
  select('设备分类','汽车与焊装')
  expect(screen.queryByRole('button',{name:'添加离心泵'})).toBeNull()
  fireEvent.change(screen.getByRole('searchbox',{name:'搜索设备'}),{target:{value:'机械臂'}})
  click('添加六轴机器人整机')
  click('添加六轴机器人整机')
  expect(tree()).toHaveLength(12)
  click('撤销')
  expect(tree()).toHaveLength(6)
  click('保存场景')
  await waitFor(()=>expect(saveDesign).toHaveBeenCalledOnce())
  const parts=vi.mocked(saveDesign).mock.calls[0]![0].parts
  expect(parts.map(p=>p.parent)).toEqual(['',...parts.slice(0,5).map(p=>p.id)])
})

it('starts an unassigned blank layout for a project and keeps the existing example selector',async()=>{
  render(<AssemblyEditor config={null} newDesign projectName="试制一线" locked={false}
    close={vi.fn()} registerLeave={undefined} applied={vi.fn()}/>)
  expect(screen.queryByRole('list',{name:'装配树'})).toBeNull()
  expect(screen.getByText(/试制一线/)).toBeTruthy()
  for(const [id,n] of [['packaging',18],['checking',11],['wrapping',25],['tending',17],['pumping',15]] as const){
    select('新建或打开场景',id)
    expect(tree()).toHaveLength(n)
  }
  expect(button('用于工站…').disabled).toBe(false)
})

it('wraps long part names and applies a reversible anchor edit without changing the parent',async()=>{
  await draw()
  select('新建或打开场景','empty')
  click('添加直线模组')
  click('长方体')
  const name='一号包装生产线夹具升降检测限位组件_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890'
  const input=screen.getByRole('textbox',{name:'部件名称'})
  fireEvent.change(input,{target:{value:name}})
  expect(input.tagName).toBe('TEXTAREA')
  expect(tree()[1]!.textContent).toContain(name)
  fireEvent.click(tree()[0]!)
  const reference='装配参考部件_LINAXIS_SERVO_CONVEYOR_SUPPORT_BRACKET_001'
  fireEvent.change(screen.getByRole('textbox',{name:'部件名称'}),{target:{value:reference}})
  fireEvent.click(tree()[1]!)
  const initial=number('位置 X').value
  fireEvent.click(screen.getByText('按基准点定位'))
  const target=screen.getByRole('combobox',{name:'参考部件'}) as HTMLSelectElement
  select('参考部件',target.options[1]!.value)
  expect(target.selectedOptions[0]?.label).toContain(reference)
  expect(target.title).toContain(reference)
  select('参考基准','movingTop')
  click('应用定位')
  expect(number('位置 X').value).toBe('-148')
  expect(number('位置 Y').value).toBe('64.875')
  expect((screen.getByRole('combobox',{name:'安装到'}) as HTMLSelectElement).value).toBe('')
  click('撤销')
  expect(number('位置 X').value).toBe(initial)
})
it('updates every station that shows the scene on save and names the ones that failed',async()=>{
  await draw()
  sync.run.mockResolvedValueOnce(synced(['分拣站','码垛站']))
  click('保存场景')
  expect(await screen.findByText('已保存，并更新工站：分拣站、码垛站。')).toBeTruthy()
  expect(sync.run).toHaveBeenLastCalledWith(expect.any(String),'0123456789ab','')
  sync.run.mockResolvedValueOnce(synced(['分拣站'],['「码垛站」未更新：设备绑定已失效']))
  click('保存场景')
  expect(await screen.findByText('场景已保存。工站「码垛站」未更新：设备绑定已失效')).toBeTruthy()
})
