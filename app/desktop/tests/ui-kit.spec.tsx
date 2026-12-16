// @vitest-environment jsdom
import {describe,it,expect,vi,beforeAll,afterEach} from 'vitest'
import {render,screen,fireEvent,cleanup} from '@testing-library/react'
import React from 'react'
import {TextField,NumberField,AlertDialog,Toolbar,Dialog,PropertyRow} from '../src/ui-kit/index.tsx'
beforeAll(()=>{if (!globalThis.CSS) Object.defineProperty(globalThis, 'CSS', {value:{escape:(s:string)=>s}})})
afterEach(cleanup)
describe('ui kit accessibility',()=>{
 it('labels text and reports input',()=>{const change=vi.fn();render(<TextField label="名称" value="" onChange={change}/>);fireEvent.change(screen.getByRole('textbox',{name:'名称'}),{target:{value:'A'}});expect(change).toHaveBeenCalledWith('A')})
 it('exposes mixed number',()=>{render(<NumberField label="宽度" value={1} mixed onChange={()=>{}}/>);expect(screen.getByPlaceholderText('—').getAttribute('placeholder')).toBe('—')})
 it('exposes alert dialog',()=>{render(<AlertDialog open title="确认" onOpenChange={()=>{}}>内容</AlertDialog>);expect(screen.getByRole('alertdialog',{name:'确认'})).toBeTruthy()})
 it('moves through toolbar with arrow keys',()=>{render(<Toolbar label="工具"><button>A</button><button>B</button></Toolbar>);screen.getByText('A').focus();fireEvent.keyDown(screen.getByText('A'),{key:'ArrowRight'});expect(document.activeElement).toBe(screen.getByText('B'))})
})

import {FileField,ColorField,Disclosure} from '../src/ui-kit/index.tsx'
it('passes the original selected file',()=>{const selected=vi.fn();render(<FileField label="导入" onSelect={selected}/>);const file=new File(['abc'],'x.txt');fireEvent.change(screen.getByLabelText('导入'),{target:{files:[file]}});expect(selected).toHaveBeenCalledWith(file)})
it('does not commit incomplete hex input',()=>{const change=vi.fn();render(<ColorField label="填充" value="#112233" onChange={change}/>);fireEvent.change(screen.getByRole('textbox',{name:'填充 HEX'}),{target:{value:'#1'}});expect(change).not.toHaveBeenCalled()})
it('reports disclosure state',()=>{const change=vi.fn();render(<Disclosure title="外观" expanded={false} onExpandedChange={change}>内容</Disclosure>);fireEvent.click(screen.getByRole('button',{name:'外观'}));expect(change).toHaveBeenCalledWith(true)})
import {DataTable,MultilineField} from '../src/ui-kit/index.tsx'
it('renders row cells in the accessible table',()=>{render(<DataTable ariaLabel="变量" rows={[{id:'a',name:'温度'}]} columns={[{key:'name',label:'名称'}]}/>);expect(screen.getByRole('rowheader',{name:'温度'})).toBeTruthy()})
it('labels multiline input',()=>{render(<MultilineField label="许可证" value="" onChange={()=>{}}/>);expect(screen.getByRole('textbox',{name:'许可证'}).tagName).toBe('TEXTAREA')})

import {Select,Tree,ComboBox,VariablePicker,Tabs,ToggleButtonGroup,Tooltip} from '../src/ui-kit/index.tsx'
it('opens select and exposes options',()=>{render(<Select label="类型" value="a" options={[{value:'a',label:'模拟量'},{value:'b',label:'开关量'}]} onChange={()=>{}}/>);fireEvent.click(screen.getByRole('button',{name:/类型/}));expect(screen.getByRole('option',{name:'开关量'})).toBeTruthy()})
it('provides accessible tree items and selection',()=>{const select=vi.fn();render(<Tree label="图层" items={[{id:'a',label:'背景'},{id:'b',label:'按钮'}]} onSelectionChange={select} onReorder={()=>{}}/>);const node=screen.getByRole('row',{name:/背景/});fireEvent.click(node);expect(select).toHaveBeenCalledWith('a')})
it('filters variable choices by type and offers creation',()=>{const create=vi.fn();render(<VariablePicker label="绑定" value="" onChange={()=>{}} variables={[{id:'a',name:'压力',type:'number'},{id:'b',name:'状态',type:'bool'}]} type="number" onCreate={create}/>);fireEvent.click(screen.getByText('新建变量'));expect(create).toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'绑定列表'}));expect(screen.getByRole('option',{name:'压力'})).toBeTruthy();expect(screen.queryByRole('option',{name:'状态'})).toBeNull()})
it('combobox filters using the search index',()=>{render(<ComboBox label="变量" value="" onChange={()=>{}} options={[{value:'1',label:'压力'},{value:'2',label:'温度'}]}/>);fireEvent.change(screen.getByRole('combobox',{name:'变量'}),{target:{value:'压力'}});fireEvent.click(screen.getByRole('button',{name:'变量列表'}));expect(screen.getByRole('option',{name:'压力'})).toBeTruthy();expect(screen.queryByRole('option',{name:'温度'})).toBeNull()})
it('tabs and toggles expose selected state',()=>{render(<><Tabs selectedKey="a" onSelectionChange={()=>{}} items={[{key:'a',label:'属性',content:'内容'},{key:'b',label:'动作',content:'动作内容'}]}/><ToggleButtonGroup label="对齐" value="a" onChange={()=>{}} options={[{value:'a',label:'左对齐'},{value:'b',label:'右对齐'}]}/></>);expect(screen.getByRole('tab',{name:'属性'}).getAttribute('aria-selected')).toBe('true');expect(screen.getByRole('button',{name:'左对齐'}).getAttribute('aria-pressed')).toBe('true')})
it('number shift arrow uses ten steps',()=>{const change=vi.fn();render(<NumberField label="X" value={5} step={2} onChange={change}/>);fireEvent.keyDown(screen.getByRole('textbox',{name:/X/}),{key:'ArrowUp',shiftKey:true});expect(change).toHaveBeenCalledWith(25)})
it('tooltip trigger is keyboard focusable',()=>{render(<Tooltip label="保存 Ctrl+S"><button>保存</button></Tooltip>);const trigger=screen.getByRole('button',{name:'保存'});trigger.focus();expect(document.activeElement).toBe(trigger)})

it('names the modal and dismisses it with Escape', () => {
  const onOpenChange = vi.fn()
  render(<Dialog open title="导入工程" onOpenChange={onOpenChange}>选择文件</Dialog>)
  const dialog = screen.getByRole('dialog', { name: '导入工程' })
  const cancel = screen.getByRole('button', { name: '取消' })
  expect(dialog.contains(cancel)).toBe(true)
  cancel.focus()
  fireEvent.keyDown(cancel, { key: 'Escape' })
  expect(onOpenChange).toHaveBeenCalledWith(false)
})

it('retains the accessible field name and keyboard focus in a property row', () => {
  render(<PropertyRow label="位置"><TextField label="位置" value="50" onChange={() => {}} /></PropertyRow>)
  const field = screen.getByRole('textbox', { name: '位置' })
  field.focus()
  expect(document.activeElement).toBe(field)
})

it('activates the next tab with the right arrow', () => {
  const onSelectionChange = vi.fn()
  render(<Tabs selectedKey="properties" onSelectionChange={onSelectionChange} items={[
    { key: 'properties', label: '属性', content: '控件位置' },
    { key: 'actions', label: '动作', content: '控件动作' },
  ]} />)
  const properties = screen.getByRole('tab', { name: '属性' })
  properties.focus()
  fireEvent.keyDown(properties, { key: 'ArrowRight' })
  expect(onSelectionChange).toHaveBeenCalledWith('actions')
})
