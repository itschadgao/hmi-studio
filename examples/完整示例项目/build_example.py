"""Generate the complete sample project through HMI Studio's own API.

Every file is checked and written by the same code the app uses, in a new, empty directory:

    hmi\\.venv\\Scripts\\python.exe -X utf8 examples\\完整示例项目\\build_example.py <new empty directory>

The result is <directory>\\workspaces\\智能包装线. It replaces nothing: copy it to templates\\ by hand
after checking it in the app.
"""
import json
import math
import os
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
NAME = '智能包装线'
BASE = ROOT / 'examples' / '产线仿真' / 'templates' / '包装生产线' / '.hmi-studio' / 'plc'
SAMPLES = ROOT / 'hmi' / 'plc_defaults' / 'vsim'
WINDOW = {'X-HMIStudio-Window': '1'}

# address, name, description, module
DI, DO, AI, AO = 'DI', 'DO', 'AI', 'AO'
POINTS = [
    ('%IX0.0', 'DI_EStop_OK', '急停回路正常', DI), ('%IX0.1', 'DI_Start_Pb', '启动按钮', DI),
    ('%IX0.2', 'DI_Stop_Pb', '停止按钮', DI), ('%IX0.3', 'DI_Rst_Pb', '复位按钮', DI),
    ('%IX0.4', 'DI_Auto_Sel', '自动模式选择', DI), ('%IX0.5', 'DI_Door_ClsLs', '安全门关到位', DI),
    ('%IX0.6', 'DI_Air_Rdy', '气源压力就绪', DI), ('%IX0.7', '', '备用', DI),
    ('%IX1.0', 'DI_Conv1_Run_Fb', '1#输送机运行反馈', DI), ('%IX1.1', 'DI_Conv1_Flt', '1#输送机故障', DI),
    ('%IX1.2', 'DI_Conv2_Run_Fb', '2#输送机运行反馈', DI), ('%IX1.3', 'DI_Conv2_Flt', '2#输送机故障', DI),
    ('%IX1.4', 'DI_Feed_Pe', '进料光电', DI), ('%IX1.5', 'DI_Dsch_Pe', '出料光电', DI),
    ('%IX1.6', '', '备用', DI), ('%IX1.7', '', '备用', DI),
    ('%IX2.0', 'DI_Weigh_Cyl_Home', '检重滑台气缸缩回到位', DI), ('%IX2.1', 'DI_Weigh_Cyl_End', '检重滑台气缸伸出到位', DI),
    ('%IX2.2', 'DI_Cam_Seen', '相机检出样箱', DI), ('%IX2.3', 'DI_Feed_Cyl_Home', '送料滑台气缸缩回到位', DI),
    ('%IX2.4', 'DI_Feed_AtMark', '定位光电到位', DI), ('%IX2.5', 'DI_Lab_Product', '贴标工位产品光电', DI),
    ('%IX2.6', 'DI_Lab_Label', '贴标工位标签光电', DI), ('%IX2.7', 'DI_Lab_Low', '标签卷将尽', DI),
    ('%IX3.0', 'DI_CylX_Ext', '水平气缸伸出到位', DI), ('%IX3.1', 'DI_CylX_Ret', '水平气缸缩回到位', DI),
    ('%IX3.2', 'DI_CylZ_Ext', '垂直气缸下降到位', DI), ('%IX3.3', 'DI_CylZ_Ret', '垂直气缸上升到位', DI),
    ('%IX3.4', 'DI_Grip_Closed', '夹爪夹紧到位', DI), ('%IX3.5', 'DI_Grip_Open', '夹爪张开到位', DI),
    ('%IX3.6', 'DI_Grip_Holding', '夹爪有料', DI), ('%IX3.7', 'DI_Pick_Pe', '取料位光电', DI),
    ('%QX0.0', 'DO_Conv1_Start', '1#输送机启动', DO), ('%QX0.1', 'DO_Conv2_Start', '2#输送机启动', DO),
    ('%QX0.2', 'DO_Weigh_Cyl', '检重滑台气缸送箱', DO), ('%QX0.3', 'DO_Feed_Cyl', '送料滑台气缸推出', DO),
    ('%QX0.4', 'DO_Lab_Feed', '贴标输送带运行', DO), ('%QX0.5', 'DO_Lab_Dispense', '贴标头出标', DO),
    ('%QX0.6', 'DO_CylX_Ext', '水平气缸伸出', DO), ('%QX0.7', 'DO_CylZ_Ext', '垂直气缸下降', DO),
    ('%QX1.0', 'DO_Grip_Close', '夹爪夹紧', DO), ('%QX1.1', 'DO_Pick_Feed', '取料位输送带运行', DO),
    ('%QX1.2', 'DO_Run_Lamp', '运行指示灯', DO), ('%QX1.3', 'DO_Flt_Lamp', '故障指示灯', DO),
    ('%QX1.4', 'DO_Idle_Lamp', '待机指示灯', DO), ('%QX1.5', 'DO_Buzzer', '报警蜂鸣器', DO),
    ('%QX1.6', 'DO_Glue_Heat', '热熔胶加热使能', DO), ('%QX1.7', '', '备用', DO),
    ('%IW16', 'AI_Conv1_Freq_Fb', '1#输送机频率反馈', AI), ('%IW17', 'AI_Conv2_Freq_Fb', '2#输送机频率反馈', AI),
    ('%IW18', 'AI_Weigh_Weight', '检重秤重量', AI), ('%IW19', 'AI_Cam_Offset', '相机位置偏移', AI),
    ('%IW20', 'AI_Glue_Temp', '热熔胶温度', AI), ('%IW21', 'AI_Label_Tension', '标签卷张力', AI),
    ('%IW22', 'AI_Feed_Gap', '激光测距距离', AI), ('%IW23', 'AI_Feed_Travel', '送料滑台位移', AI),
    ('%QW16', 'AO_Conv1_Freq_Sp', '1#输送机频率给定', AO), ('%QW17', 'AO_Conv2_Freq_Sp', '2#输送机频率给定', AO),
    ('%QW18', 'AO_Glue_Power', '热熔胶加热功率给定', AO), ('%QW19', 'AO_Label_Brake', '标签卷制动器张力给定', AO),
]
MODULES = {DI: 'A1/A2 数字量输入', DO: 'A3 数字量输出', AI: 'A4 模拟量输入', AO: 'A5 模拟量输出'}


class Api:
    def __init__(self, client):
        self.client, self.wid = client, None

    def __call__(self, method, path, body=None, **params):
        if self.wid:
            params.setdefault('workspaceId', self.wid)
        kwargs = {'content': body} if isinstance(body, bytes) else {'json': body} if body is not None else {}
        response = self.client.request(method, '/api' + path, headers=WINDOW, params=params, **kwargs)
        if response.status_code >= 400:
            raise SystemExit(f'{method} {path} -> {response.status_code}\n{response.text[:2000]}')
        return response.json()


def point_table(path):
    from openpyxl import Workbook
    from openpyxl.styles import Font
    book = Workbook()
    sheet = book.active
    sheet.title = 'IO点表'
    sheet.append(['序号', '信号类型', '地址', '描述', '数据类型', '模块', '控制柜'])
    for cell in sheet[1]:
        cell.font = Font(bold=True)
    for index, (address, _, text, signal) in enumerate(POINTS, 1):
        sheet.append([index, signal, address, text, 'BOOL' if signal in (DI, DO) else 'INT', MODULES[signal], 'CP01 主控柜'])
    for column, width in zip('ABCDEFG', (6, 10, 10, 26, 10, 18, 14)):
        sheet.column_dimensions[column].width = width
    book.save(path)


def plc_project(api, scratch):
    project = api('POST', '/plc/projects', {
        'name': '包装线主控 AX71', 'platform': 'codesys', 'platform_version': '', 'cpu': 'AX71', 'address': '192.168.1.10',
        'station': 'CP01', 'description': '示例工程。两台输送变频器、检重与视觉、光电定位、贴标、取放装箱和热熔胶温控。地址与站号为示例值。'})
    pid = project['id']
    source = scratch / '包装线IO点表.xlsx'
    point_table(source)
    up = api('POST', f'/plc/projects/{pid}/sources', source.read_bytes(), name=source.name)
    mapping = up['mapping'].get('mapping', up['mapping'])
    mapping['sheets'][0]['columns']['cabinet'] = 'G'
    made = api('POST', f'/plc/projects/{pid}/workfiles', {'source': up['source'], 'mapping': mapping})
    table = made['workfile']
    rows = api('GET', f'/plc/projects/{pid}/checks', workfile=table)['points']
    if len(rows) != len(POINTS):
        raise SystemExit(f'点表应有 {len(POINTS)} 点，实际 {len(rows)} 点')
    names = {p[2]: p[1] for p in POINTS if p[1]}
    api('POST', f'/plc/projects/{pid}/workfiles/{table}/names',
        {'names': [{'id': r['id'], 'name': names[r['description']], 'status': 'confirmed'} for r in rows if r['description'] in names]})
    points = {names[r['description']]: r for r in rows if r['description'] in names}

    # IO check records: most points tested, one failure with its note, a few left for the user to try.
    untested = {'DI_Lab_Low', 'DI_Grip_Holding', 'AI_Label_Tension', 'AO_Label_Brake', 'DO_Buzzer', 'DO_Glue_Heat'}
    values = {'AI_Conv1_Freq_Fb': '25.0 Hz', 'AI_Conv2_Freq_Fb': '25.1 Hz', 'AI_Weigh_Weight': '2.50 kg', 'AI_Cam_Offset': '0.4 mm',
              'AI_Glue_Temp': '24 °C（室温）', 'AI_Feed_Gap': '280 mm', 'AI_Feed_Travel': '296 mm',
              'AO_Conv1_Freq_Sp': '给定 50%', 'AO_Conv2_Freq_Sp': '给定 50%', 'AO_Glue_Power': '给定 20%'}
    records = []
    for name, row in points.items():
        if name in untested:
            continue
        failed = name == 'DI_Conv2_Flt'
        records.append({'key': row['key'], 'status': 'fail' if failed else 'pass', 'value': values.get(name, ''),
                        'note': '模拟故障时输入不变化，待核对变频器继电器输出的端子和公共端' if failed else ''})
    api('POST', f'/plc/projects/{pid}/checks', {'workfile': table, 'records': records, 'tester': '示例工程师'})

    def device(name, kind, text, points_, block='', comment=''):
        return {'name': name, 'type': kind, 'description': text, 'points': [points[p]['id'] for p in points_], 'block': block,
                'cabinet': 'CP01 主控柜', 'comment': comment, 'confirmed': True}
    devices = [
        device('Conv1', 'motor_vfd', '进料输送，GD350 变频器', ['DI_Conv1_Run_Fb', 'DI_Conv1_Flt', 'DO_Conv1_Start', 'AI_Conv1_Freq_Fb', 'AO_Conv1_Freq_Sp'],
               'FB_MotorDol', '启停、反馈和故障用 FB_MotorDol，频率给定与反馈另做换算。'),
        device('Conv2', 'motor_vfd', '出料输送，GD350 变频器', ['DI_Conv2_Run_Fb', 'DI_Conv2_Flt', 'DO_Conv2_Start', 'AI_Conv2_Freq_Fb', 'AO_Conv2_Freq_Sp'],
               'FB_MotorDol', '启停、反馈和故障用 FB_MotorDol，频率给定与反馈另做换算。'),
        device('Weigh_Cyl', 'valve_onoff', '检重滑台气缸', ['DO_Weigh_Cyl', 'DI_Weigh_Cyl_Home', 'DI_Weigh_Cyl_End'], 'FB_Valve2Pos', '两个到位开关对应开到位和关到位。'),
        device('Feed_Cyl', 'valve_onoff', '送料滑台气缸', ['DO_Feed_Cyl', 'DI_Feed_Cyl_Home', 'DI_Feed_AtMark'], 'FB_Valve2Pos'),
        device('CylX', 'valve_onoff', '取放水平气缸', ['DO_CylX_Ext', 'DI_CylX_Ext', 'DI_CylX_Ret'], 'FB_Valve2Pos'),
        device('CylZ', 'valve_onoff', '取放垂直气缸', ['DO_CylZ_Ext', 'DI_CylZ_Ext', 'DI_CylZ_Ret'], 'FB_Valve2Pos'),
        device('Gripper', 'other', '取料夹爪', ['DO_Grip_Close', 'DI_Grip_Closed', 'DI_Grip_Open', 'DI_Grip_Holding']),
        device('Scale', 'measurement', '检重秤', ['AI_Weigh_Weight'], 'FC_AnalogScale'),
        device('Camera', 'sensor', '外观检测相机', ['DI_Cam_Seen', 'AI_Cam_Offset'], 'FC_AnalogScale'),
        device('Laser', 'measurement', '激光测距与滑台位移', ['AI_Feed_Gap', 'AI_Feed_Travel'], 'FC_AnalogScale'),
        device('Labeler', 'other', '贴标头与标签检测', ['DO_Lab_Feed', 'DO_Lab_Dispense', 'DI_Lab_Product', 'DI_Lab_Label', 'DI_Lab_Low']),
        device('GlueHeater', 'other', '热熔胶加热', ['DO_Glue_Heat', 'AI_Glue_Temp', 'AO_Glue_Power'], comment='温度由 PID 回路调节，参数见 PID 模块。'),
        device('LabelReel', 'other', '标签卷张力', ['AI_Label_Tension', 'AO_Label_Brake']),
        device('Operator', 'operator', '按钮、三色灯和蜂鸣器', ['DI_Start_Pb', 'DI_Stop_Pb', 'DI_Rst_Pb', 'DI_Auto_Sel', 'DO_Run_Lamp', 'DO_Flt_Lamp', 'DO_Idle_Lamp', 'DO_Buzzer']),
        device('Safety', 'sensor', '急停、安全门和气源', ['DI_EStop_OK', 'DI_Door_ClsLs', 'DI_Air_Rdy']),
    ]
    api('POST', f'/plc/projects/{pid}/devices', {'devices': devices, 'author': 'engineer'})
    api('POST', f'/plc/projects/{pid}/plan', {'text': (HERE / 'content' / '实施方案.md').read_text(encoding='utf-8'), 'author': 'engineer'})
    api('POST', f'/plc/projects/{pid}/frameworks', {'template': 'standard', 'values': {'motors': 2, 'valves': 4, 'cycle_ms': 100},
                                                     'io_workfiles': [table], 'alarms': True,
                                                     'alarm_points': [points[n]['id'] for n in ('DI_Conv1_Flt', 'DI_Conv2_Flt', 'DI_Lab_Low')]})
    return pid, table, points


def hmi_project(api, pid, points):
    note = {p[1]: (p[0], p[2], p[3]) for p in POINTS if p[1]}
    used = ['DI_EStop_OK', 'DI_Auto_Sel', 'DI_Door_ClsLs', 'DI_Air_Rdy', 'DI_Conv1_Run_Fb', 'DI_Conv1_Flt', 'DI_Conv2_Run_Fb', 'DI_Conv2_Flt',
            'DI_Weigh_Cyl_Home', 'DI_Weigh_Cyl_End', 'DI_Cam_Seen', 'DI_Feed_Cyl_Home', 'DI_Feed_AtMark', 'DI_Lab_Product', 'DI_Lab_Label', 'DI_Lab_Low',
            'DI_CylX_Ext', 'DI_CylZ_Ext', 'DI_Grip_Closed', 'DI_Grip_Holding', 'DO_Conv1_Start', 'DO_Conv2_Start', 'DO_Weigh_Cyl', 'DO_Feed_Cyl',
            'DO_CylX_Ext', 'DO_CylZ_Ext', 'DO_Grip_Close', 'DO_Glue_Heat', 'AI_Conv1_Freq_Fb', 'AI_Conv2_Freq_Fb', 'AI_Weigh_Weight', 'AI_Cam_Offset',
            'AI_Glue_Temp', 'AI_Label_Tension', 'AI_Feed_Gap', 'AI_Feed_Travel']
    start = {'DI_EStop_OK': 1, 'DI_Auto_Sel': 1, 'DI_Door_ClsLs': 1, 'DI_Air_Rdy': 1, 'DI_Conv1_Run_Fb': 1, 'DI_Conv2_Run_Fb': 1, 'DO_Conv1_Start': 1,
             'DO_Conv2_Start': 1, 'DI_Weigh_Cyl_End': 1, 'DI_Cam_Seen': 1, 'DI_Feed_Cyl_Home': 1, 'AI_Conv1_Freq_Fb': 40, 'AI_Conv2_Freq_Fb': 42,
             'AI_Weigh_Weight': 2.5, 'AI_Cam_Offset': 0.4, 'AI_Glue_Temp': 160, 'AI_Label_Tension': 12, 'AI_Feed_Gap': 280, 'DO_Glue_Heat': 1}
    variables = []
    for name in used:
        address, text, signal = note[name]
        digital = signal in (DI, DO)
        variables.append({'id': 'v' + str(len(variables) + 1), 'name': name, 'type': 'switch' if digital else 'number', 'initial': start.get(name, 0),
                          'note': text, 'address': address, 'plcType': 'BOOL' if digital else 'INT'})
    for name, kind, initial, text in [('整线运行', 'switch', 1, '整线启停步序的运行标志'), ('启动请求', 'switch', 0, '画面启动请求'), ('停止请求', 'switch', 0, '画面停止请求'),
                                      ('故障复位', 'switch', 0, '画面故障复位'), ('今日产量', 'number', 1268, '合格箱数'), ('剔除数量', 'number', 9, '重量或视觉不合格'),
                                      ('当前节拍', 'number', 7.8, '每箱用时 s'), ('进料频率设定', 'number', 40, '1#输送机目标频率 Hz'), ('出料频率设定', 'number', 42, '2#输送机目标频率 Hz'),
                                      ('重量下限', 'number', 2.3, '检重合格下限 kg'), ('重量上限', 'number', 2.7, '检重合格上限 kg'), ('偏移允许值', 'number', 5, '视觉偏移允许值 mm'),
                                      ('胶温设定', 'number', 160, '热熔胶温度设定 °C'), ('张力设定', 'number', 12, '标签卷张力设定 N'), ('贴标位置修正', 'number', 0, '贴标位置修正 mm')]:
        variables.append({'id': 'v' + str(len(variables) + 1), 'name': name, 'type': kind, 'initial': initial, 'note': text})

    count = 0
    BG, CARD, INK, MUTED, HEAD, BLUE = '#eef2f6', '#ffffff', '#16202b', '#566575', '#14344f', '#1769aa'

    def c(kind, x, y, w, h, text='', name='', **props):
        nonlocal count
        count += 1
        label = name or text or props.get('binding') or {'rectangle': '卡片', 'line': '分隔线'}.get(kind, '元件')
        return dict(id=f'c{count}', kind=kind, name=label[:48], x=x, y=y, w=w, h=h, text=text, **props)

    def label(x, y, w, h, text, size=18, color=MUTED, fill=CARD, align='left'):
        return c('label', x, y, w, h, text, fontSize=size, textColor=color, fill=fill, border=fill, align=align)

    tabs = [('overview', '总览'), ('stations', '工位'), ('recipe', '参数'), ('alarms', '报警'), ('manual', '手动')]

    def frame(current, title):
        items = [c('rectangle', 0, 0, 1024, 64, name='标题栏', fill=HEAD, border=HEAD), label(24, 14, 420, 36, title, 26, '#ffffff', HEAD),
                 label(700, 18, 92, 28, '整线运行', 18, '#c9d8e5', HEAD, 'right'),
                 c('status', 804, 14, 196, 36, binding='整线运行', fontSize=18, fill='#ffffff')]
        for index, (key, text) in enumerate(tabs):
            on = key == current
            items.append(c('button', 12 + index * 202, 536, 192, 52, text, fontSize=22, fill=BLUE if on else '#dce5ed', border=BLUE if on else '#c3d0dc',
                           textColor='#ffffff' if on else INK, **({} if on else {'action': {'kind': 'navigate', 'pageId': key}})))
        return items

    def card(x, y, w, h, title):
        return [c('rectangle', x, y, w, h, name=title + '卡片', fill=CARD, border='#d3dde6'), label(x + 16, y + 10, w - 32, 28, title, 18)]

    def value(x, y, w, title, binding, unit, decimals=1):
        return card(x, y, w, 116, title) + [c('numeric-display', x + 14, y + 46, w - 28, 56, binding=binding, unit=unit, decimals=decimals, fontSize=34,
                                              textColor=BLUE, align='left', fill=CARD, border=CARD)]

    def state(x, y, text, binding, w=232):
        # The control shows its state and variable name, so it needs the wider share of the row.
        return [label(x, y, w - 166, 36, text, min(17, (w - 180) // len(text)), INK), c('status', x + w - 164, y, 164, 36, binding=binding, fontSize=12)]

    overview = frame('overview', '智能包装线')
    for index, args in enumerate([('今日产量', '今日产量', '箱', 0), ('剔除数量', '剔除数量', '箱', 0), ('当前节拍', '当前节拍', 's', 1), ('检重重量', 'AI_Weigh_Weight', 'kg', 2)]):
        overview += value(12 + index * 253, 80, 241, *args)
    overview += card(12, 208, 494, 312, '输送与工艺')
    for index, (text, binding, unit, decimals) in enumerate([('1# 进料输送频率', 'AI_Conv1_Freq_Fb', 'Hz', 1), ('2# 出料输送频率', 'AI_Conv2_Freq_Fb', 'Hz', 1),
                                                             ('热熔胶温度', 'AI_Glue_Temp', '°C', 1), ('标签卷张力', 'AI_Label_Tension', 'N', 1), ('视觉偏移', 'AI_Cam_Offset', 'mm', 1)]):
        y = 252 + index * 50
        overview += [label(28, y, 220, 40, text, 20, INK), c('numeric-display', 270, y, 220, 40, binding=binding, unit=unit, decimals=decimals, fontSize=24,
                                                              textColor=BLUE, align='right', fill=CARD, border=CARD)]
    overview += card(518, 208, 494, 190, '运行条件')
    for index, (text, binding) in enumerate([('急停', 'DI_EStop_OK'), ('安全门', 'DI_Door_ClsLs'), ('气源', 'DI_Air_Rdy'),
                                             ('自动', 'DI_Auto_Sel'), ('进料', 'DI_Conv1_Run_Fb'), ('出料', 'DI_Conv2_Run_Fb')]):
        overview += state(528 + index % 2 * 240, 252 + index // 2 * 46, text, binding, 236)
    for index, (text, variable, fill) in enumerate([('启动', '启动请求', '#1b7f4d'), ('停止', '停止请求', '#b83a3a'), ('复位', '故障复位', '#8a5a00')]):
        overview.append(c('button', 518 + index * 168, 414, 158, 106, text, fontSize=28, fill=fill, border=fill, textColor='#ffffff',
                          action={'kind': 'set', 'variable': variable, 'value': 1}))

    stations = frame('stations', '工位状态')
    blocks = [('检重与视觉', [('滑台原位', 'DI_Weigh_Cyl_Home'), ('滑台到秤', 'DI_Weigh_Cyl_End'), ('相机检出', 'DI_Cam_Seen')], ('重量', 'AI_Weigh_Weight', 'kg', 2)),
              ('光电定位', [('滑台原位', 'DI_Feed_Cyl_Home'), ('定位光电', 'DI_Feed_AtMark'), ('滑台推出', 'DO_Feed_Cyl')], ('测距', 'AI_Feed_Gap', 'mm', 0)),
              ('贴标', [('产品光电', 'DI_Lab_Product'), ('标签光电', 'DI_Lab_Label'), ('标签将尽', 'DI_Lab_Low')], ('张力', 'AI_Label_Tension', 'N', 1)),
              ('取放装箱', [('水平伸出', 'DI_CylX_Ext'), ('垂直下降', 'DI_CylZ_Ext'), ('夹爪有料', 'DI_Grip_Holding')], None)]
    for index, (title, states, measure) in enumerate(blocks):
        x, y = 12 + index % 2 * 506, 80 + index // 2 * 224
        stations += card(x, y, 494, 212, title)
        for row, (text, binding) in enumerate(states):
            stations += state(x + 16, y + 50 + row * 50, text, binding, 246)
        if measure:
            stations += [label(x + 276, y + 50, 200, 28, measure[0], 18),
                         c('numeric-display', x + 270, y + 84, 208, 60, binding=measure[1], unit=measure[2], decimals=measure[3], fontSize=32, textColor=BLUE, fill=CARD, border=CARD, align='left')]
        else:
            stations += state(x + 270, y + 50, '夹紧', 'DI_Grip_Closed', 218)

    recipe = frame('recipe', '参数设置')
    recipe += card(12, 80, 494, 440, '输送与胶温') + card(518, 80, 494, 440, '检测与贴标')
    for index, (text, binding, unit, decimals, low, high) in enumerate([('进料频率', '进料频率设定', 'Hz', 1, 0, 50), ('出料频率', '出料频率设定', 'Hz', 1, 0, 50),
                                                                      ('胶温设定', '胶温设定', '°C', 0, 0, 200), ('张力设定', '张力设定', 'N', 1, 0, 50)]):
        recipe += [label(28, 134 + index * 92, 190, 56, text, 22, INK), c('numeric-input', 236, 134 + index * 92, 250, 56, binding=binding, unit=unit, decimals=decimals, minimum=low, maximum=high, fontSize=26)]
    for index, (text, binding, unit, decimals, low, high) in enumerate([('重量下限', '重量下限', 'kg', 2, 0, 10), ('重量上限', '重量上限', 'kg', 2, 0, 10),
                                                                      ('偏移允许值', '偏移允许值', 'mm', 1, 0, 50), ('贴标位置修正', '贴标位置修正', 'mm', 1, -20, 20)]):
        recipe += [label(534, 134 + index * 92, 190, 56, text, 22, INK), c('numeric-input', 742, 134 + index * 92, 250, 56, binding=binding, unit=unit, decimals=decimals, minimum=low, maximum=high, fontSize=26)]

    alarms = frame('alarms', '报警与处理')
    alarms += card(12, 80, 1000, 344, '当前状态')
    for index, (text, binding, advice) in enumerate([('1# 进料输送故障', 'DI_Conv1_Flt', '查看 VFD-01 面板故障码，排除后复位'), ('2# 出料输送故障', 'DI_Conv2_Flt', '查看 VFD-02 面板故障码，排除后复位'),
                                                     ('急停回路正常', 'DI_EStop_OK', '显示停止时检查急停按钮和安全继电器'), ('安全门关到位', 'DI_Door_ClsLs', '显示停止时关闭安全门'),
                                                     ('气源压力就绪', 'DI_Air_Rdy', '显示停止时检查供气阀和压力开关'), ('标签卷将尽', 'DI_Lab_Low', '准备更换标签卷')]):
        y = 126 + index * 48
        alarms += [label(28, y, 200, 38, text, 20, INK), c('status', 232, y, 172, 38, binding=binding, fontSize=13), label(420, y, 576, 38, advice, 18)]
    alarms.append(c('button', 12, 440, 320, 80, '故障复位', fontSize=26, fill='#8a5a00', border='#8a5a00', textColor='#ffffff', action={'kind': 'set', 'variable': '故障复位', 'value': 1}))
    alarms.append(label(356, 456, 650, 48, '先排除现场原因，再按复位。', 20, MUTED, BG))

    manual = frame('manual', '手动操作')
    for index, (title, variable) in enumerate([('1# 进料输送', 'DO_Conv1_Start'), ('2# 出料输送', 'DO_Conv2_Start'), ('检重滑台', 'DO_Weigh_Cyl'), ('送料滑台', 'DO_Feed_Cyl'),
                                               ('水平气缸', 'DO_CylX_Ext'), ('垂直气缸', 'DO_CylZ_Ext'), ('取料夹爪', 'DO_Grip_Close'), ('热熔胶加热', 'DO_Glue_Heat')]):
        x, y = 12 + index % 2 * 506, 80 + index // 2 * 111
        manual += [c('rectangle', x, y, 494, 99, name=title + '卡片', fill=CARD, border='#d3dde6'), label(x + 16, y + 12, 180, 34, title, 20, INK),
                   c('status', x + 16, y + 50, 180, 36, binding=variable, fontSize=13),
                   c('button', x + 206, y + 18, 130, 62, '启动' if '输送' in title or '加热' in title else '伸出' if '夹爪' not in title else '夹紧', fontSize=22, fill='#1b7f4d', border='#1b7f4d', textColor='#ffffff',
                     action={'kind': 'set', 'variable': variable, 'value': 1}),
                   c('button', x + 350, y + 18, 130, 62, '停止' if '输送' in title or '加热' in title else '缩回' if '夹爪' not in title else '松开', fontSize=22, fill='#b83a3a', border='#b83a3a', textColor='#ffffff',
                     action={'kind': 'set', 'variable': variable, 'value': 0})]
    pages = [{'id': key, 'name': text, 'background': BG, 'controls': items} for (key, text), items in zip(tabs, (overview, stations, recipe, alarms, manual))]
    for page in pages:  # Control IDs only need to be unique inside a page, and short ones are easier to read.
        for index, item in enumerate(page['controls'], 1):
            item['id'] = f'{page["id"]}-{index}'
    return api('POST', '/projects', {'name': '包装线操作画面', 'targetPlatform': 'mcgs', 'design': {'deviceModel': '', 'industry': 'production', 'style': 'light'},
                                     'plcProjects': [pid], 'screen': {'width': 1024, 'height': 600}, 'variables': variables, 'pages': pages})


def simulations(api):
    def var(name, direction, comment, typ='Bool', address=''):
        return {'name': name, 'type': typ, 'dir': direction, 'comment': comment, 'address': address}
    address = {p[1]: (p[0], p[2]) for p in POINTS if p[1]}

    def io(name):
        return var(name, 'input' if name.startswith(('DI_', 'AI_')) else 'output', address[name][1], address=address[name][0])

    def step(ident, no, name, targets=(), timeout=0):
        return {'id': ident, 'no': no, 'name': name, 'timeout': timeout, 'actions': [{'qualifier': 'N', 'target': t, 'value': ''} for t in targets]}

    def go(ident, start, end, condition):
        return {'id': ident, 'from': start, 'to': end, 'condition': condition}
    main = api('POST', '/plc/sequences', {
        'name': '整线启停', 'description': '先启动出料再启动进料。停止时先停进料，走空 5 s 后停出料。任一条件丢失转入故障步。', 'blockName': 'FB_LineControl', 'initial': 'idle',
        'variables': [*map(io, ('DI_EStop_OK', 'DI_Start_Pb', 'DI_Stop_Pb', 'DI_Rst_Pb', 'DI_Door_ClsLs', 'DI_Air_Rdy', 'DI_Conv1_Run_Fb', 'DI_Conv1_Flt', 'DI_Conv2_Run_Fb', 'DI_Conv2_Flt',
                                'DO_Conv1_Start', 'DO_Conv2_Start', 'DO_Run_Lamp', 'DO_Flt_Lamp', 'DO_Idle_Lamp', 'DO_Buzzer')), var('LineRun', 'static', '整线运行标志')],
        'steps': [step('idle', 10, '待机', ['DO_Idle_Lamp']), step('out', 20, '启动出料', ['DO_Conv2_Start'], 3500), step('in', 30, '启动进料', ['DO_Conv2_Start', 'DO_Conv1_Start'], 3500),
                  step('run', 40, '运行', ['DO_Conv2_Start', 'DO_Conv1_Start', 'DO_Run_Lamp', 'LineRun']), step('clear', 50, '停进料走空', ['DO_Conv2_Start'], 6000),
                  step('fault', 90, '故障', ['DO_Flt_Lamp', 'DO_Buzzer'])],
        'transitions': [go('t1', 'idle', 'out', 'DI_Start_Pb AND DI_EStop_OK AND DI_Door_ClsLs AND DI_Air_Rdy'),
                        go('t2', 'out', 'in', 'DI_Conv2_Run_Fb'), go('t3', 'out', 'fault', 'DI_Conv2_Flt OR NOT DI_EStop_OK OR StepTime >= T#3s'),
                        go('t4', 'in', 'run', 'DI_Conv1_Run_Fb'), go('t5', 'in', 'fault', 'DI_Conv1_Flt OR DI_Conv2_Flt OR NOT DI_EStop_OK OR StepTime >= T#3s'),
                        go('t6', 'run', 'fault', 'DI_Conv1_Flt OR DI_Conv2_Flt OR NOT DI_EStop_OK OR NOT DI_Door_ClsLs OR NOT DI_Air_Rdy'), go('t7', 'run', 'clear', 'DI_Stop_Pb'),
                        go('t8', 'clear', 'idle', 'StepTime >= T#5s'), go('t9', 'fault', 'idle', 'DI_Rst_Pb AND DI_EStop_OK')]})
    made = {}
    for key, sample, name in (('label', 'labeling', '贴标工位'), ('pick', 'pick_place', '取放装箱工位')):
        folder = SAMPLES / sample
        sequence = json.loads((folder / 'sequence.json').read_text(encoding='utf-8'))
        sequence['name'] = name + '步序'
        saved = api('POST', '/plc/sequences', {k: v for k, v in sequence.items() if k not in ('id', 'created_at', 'updated_at')})
        config = json.loads((folder / 'vsim.json').read_text(encoding='utf-8'))
        config.update(name=name, sequenceId=saved['id'])
        config.pop('id', None)
        config.pop('updatedAt', None)
        vsim = api('POST', '/plc/vsims', config, sample=sample.replace('_', '-'))
        made[key] = (saved['id'], vsim['id'])

    api('POST', '/plc/timings', {
        'name': '单箱节拍', 'description': '一个箱子从检重到装箱的动作先后。目标 9 s。贴标与取放可以和下一箱的检重重叠。', 'targetCycle': 9000, 'blockName': 'FB_CycleTiming',
        'mechanisms': [{'id': 'm1', 'name': '检重滑台', 'kind': 'cylinder'}, {'id': 'm2', 'name': '检重与视觉', 'kind': 'signal'}, {'id': 'm3', 'name': '送料滑台', 'kind': 'cylinder'},
                       {'id': 'm4', 'name': '贴标头', 'kind': 'axis'}, {'id': 'm5', 'name': '取放机构', 'kind': 'axis'}, {'id': 'm6', 'name': '夹爪', 'kind': 'gripper'}],
        'actions': [act('a1', 'm1', '送箱', 2500), act('a2', 'm2', '称重与拍照', 400, ['a1']), act('a3', 'm1', '退回', 2500, ['a2']), act('a4', 'm3', '推到定位', 1000, ['a2'], zone='定位区'),
                    act('a5', 'm3', '退回', 1000, ['a4'], zone='定位区'), act('a6', 'm4', '出标贴合', 450, ['a4'], delay=200), act('a7', 'm5', '下降', 400, ['a5']), act('a8', 'm6', '夹紧', 220, ['a7']),
                    act('a9', 'm5', '抬升横移', 860, ['a8']), act('a10', 'm5', '放料下降', 400, ['a9']), act('a11', 'm6', '张开', 190, ['a10']), act('a12', 'm5', '抬升复位', 850, ['a11'])]})
    api('POST', '/plc/cams', {
        'name': '压盖凸轮', 'description': '主轴一转压盖一次。0–120° 下压，120–200° 保压，200–330° 返回，其余停留。', 'cycle': 360, 'unit': 'mm', 'rpm': 20, 'sampleCount': 361,
        'vLimit': 300, 'aLimit': 3000, 'mechType': 'screw', 'pulsePerUnit': 1000, 'screwLead': 10, 'loadMass': 8,
        'points': [{'x': 0, 'y': 0, 'curve': 'modified_sine'}, {'x': 120, 'y': 60, 'curve': 'dwell'}, {'x': 200, 'y': 60, 'curve': 'quintic'}, {'x': 330, 'y': 0, 'curve': 'dwell'}, {'x': 360, 'y': 0}]})
    api('POST', '/plc/pid-loops', {
        'name': '热熔胶温度', 'description': '加热功率控制胶温。对象参数为示例值，60 s 给定从 150 °C 升到 160 °C，900 s 加入相当于 5% 功率的散热扰动。', 'unit': '°C', 'pvSpan': 200, 'blockName': 'FB_PID_Glue',
        'process': {'kind': 'fopdt', 'gain': 1.8, 't1': 120, 't2': 0, 'deadTime': 15}, 'controller': {'kp': 1.11, 'ti': 120, 'td': 0, 'n': 10, 'b': 1, 'dOnPv': True, 'ts': 1, 'outMin': 0, 'outMax': 100},
        'scenario': {'pv0': 150, 'u0': 69.44, 'setpoint': 160, 'stepAt': 60, 'disturbance': -5, 'disturbanceAt': 900, 'noise': 0.1, 'duration': 1500}, 'lambda': 45,
        'reference': {'kp': 0.6, 'ti': 180, 'td': 0}})
    motion = api('POST', '/plc/motions', {
        'name': '涂胶龙门定位', 'description': '从待机位移动到涂胶起点，两轴同时到达。', 'mode': 'linear', 'timeMode': 'fastest', 'duration': 1, 'cycle': 4,
        'axes': [{'id': 'x', 'name': '涂胶X轴', 'unit': 'mm', 'start': 0, 'end': 320, 'vmax': 600, 'amax': 4000, 'dmax': 4000, 'jerk': 40000},
                 {'id': 'y', 'name': '涂胶Y轴', 'unit': 'mm', 'start': 0, 'end': 180, 'vmax': 600, 'amax': 4000, 'dmax': 4000, 'jerk': 40000}]})
    api('POST', '/plc/motions', {
        'name': '取放三轴点位', 'description': '备选方案。气缸取放改为伺服后的点位时间估算，三轴以最慢轴的时间同步。', 'mode': 'sync', 'timeMode': 'fastest', 'duration': 1, 'cycle': 2,
        'axes': [{'id': 'x', 'name': '取放X轴', 'unit': 'mm', 'start': 0, 'end': 350, 'vmax': 1000, 'amax': 8000, 'dmax': 8000, 'jerk': 100000},
                 {'id': 'z', 'name': '取放Z轴', 'unit': 'mm', 'start': 0, 'end': 180, 'vmax': 600, 'amax': 6000, 'dmax': 6000, 'jerk': 80000},
                 {'id': 'r', 'name': '取放R轴', 'unit': '°', 'start': 0, 'end': 90, 'vmax': 360, 'amax': 3600, 'dmax': 3600, 'jerk': 60000}]})
    parameters = json.loads((HERE / 'content' / 'parameters.json').read_text(encoding='utf-8'))
    for kind, data in parameters.items():
        api('POST', '/plc/project-data/parameters/' + kind, {**data, 'revision': None})
    return main, made, motion


def act(ident, mechanism, label, duration, deps=(), delay=0, zone=''):
    return {'id': ident, 'mechanism': mechanism, 'label': label, 'duration': duration, 'delay': delay, 'zone': zone, 'deps': [{'action': d, 'edge': 'end'} for d in deps]}


def connections(api):
    def state():
        return api('GET', '/plc/connections')
    done = 0
    graph = state()
    nodes = {(n['kind'], n['scope'].split(' / ')[0], n['name']): n for n in graph['nodes']}

    def find(kind, name, scope=''):
        return next(n for (k, s, label), n in nodes.items() if k == kind and label == name and scope in s)
    pairs = []
    for name in ('DI_EStop_OK', 'DI_Start_Pb', 'DI_Stop_Pb', 'DI_Rst_Pb', 'DI_Door_ClsLs', 'DI_Air_Rdy', 'DI_Conv1_Run_Fb', 'DI_Conv1_Flt', 'DI_Conv2_Run_Fb', 'DI_Conv2_Flt',
                 'DO_Conv1_Start', 'DO_Conv2_Start', 'DO_Run_Lamp', 'DO_Flt_Lamp', 'DO_Idle_Lamp', 'DO_Buzzer'):
        pairs.append((find('io', name), find('seq', name, '整线启停')))
    for point, port, scope in [('DO_Weigh_Cyl', 'FeedBox', '检重与视觉复核'), ('DI_Weigh_Cyl_Home', 'Home', '检重与视觉复核'), ('DI_Weigh_Cyl_End', 'AtEnd', '检重与视觉复核'), ('DI_Cam_Seen', 'Seen', '检重与视觉复核'),
                               ('AI_Weigh_Weight', 'WeightKg', '检重与视觉复核'), ('AI_Cam_Offset', 'OffsetMM', '检重与视觉复核'), ('DO_Feed_Cyl', 'Push', '光电定位步序'), ('DI_Feed_Cyl_Home', 'Home', '光电定位步序'),
                               ('DI_Feed_AtMark', 'AtMark', '光电定位步序'), ('AI_Feed_Gap', 'GapMM', '光电定位步序'), ('AI_Feed_Travel', 'TravelMM', '光电定位步序'), ('DI_Lab_Product', 'ProductDetected', '贴标'),
                               ('DI_Lab_Label', 'LabelDetected', '贴标'), ('DI_Lab_Low', 'LabelLow', '贴标'), ('DO_Lab_Feed', 'FeedRun', '贴标'), ('DO_Lab_Dispense', 'Dispense', '贴标'),
                               ('DO_Pick_Feed', 'Y_FeedRun', '取放'), ('DO_CylX_Ext', 'Y_XExt', '取放'), ('DO_CylZ_Ext', 'Y_ZExt', '取放'), ('DO_Grip_Close', 'Y_Grip', '取放'), ('DI_Pick_Pe', 'X_FeedAtPick', '取放'),
                               ('DI_CylX_Ext', 'X_XExt', '取放'), ('DI_CylX_Ret', 'X_XRet', '取放'), ('DI_CylZ_Ext', 'X_ZExt', '取放'), ('DI_CylZ_Ret', 'X_ZRet', '取放'), ('DI_Grip_Closed', 'X_GripClosed', '取放'),
                               ('DI_Grip_Open', 'X_GripOpen', '取放'), ('DI_Grip_Holding', 'X_Holding', '取放')]:
        pairs.append((find('io', point), find('seq', port, scope)))
    for node in [n for n in graph['nodes'] if n['kind'] == 'hmi']:
        point = next((n for n in graph['nodes'] if n['kind'] == 'io' and n['name'] == node['name']), None)
        if point:
            pairs.append((point, node))
    for equipment, device, scope in [('Weigh_Cyl', '检重滑台', '称重与视觉检测'), ('Feed_Cyl', '送料滑台', '光电定位工站'), ('CylX', '水平气缸', '取放装箱工位'), ('CylZ', '垂直气缸', '取放装箱工位'), ('Gripper', '取料夹爪', '取放装箱工位'),
                                     ('Labeler', '贴标头', '贴标工位')]:
        pairs.append((find('equipment', equipment), find('sim', device, scope)))
    for a, b in pairs:
        api('POST', '/plc/connections', {'revision': state()['revision'], 'source': a['id'], 'target': b['id'], 'action': 'confirm'})
        done += 1
    return done


def variables(api):
    current = api('GET', '/plc/project-variables')
    targets = {(t['kind'], t['name'], t['scope'].split(' / ')[0]): t for t in current['targets']}

    def bind(*wanted):
        found = []
        for kind, name, scope in wanted:
            t = next(t for (k, n, s), t in targets.items() if k == kind and n == name and scope in s)
            found.append({'id': t['id'], 'stamp': t['stamp'], 'label': ''})
        return found
    extra = {  # base variable -> new name, IO point, HMI variable, sequence input
        'FeedBox': ('检重滑台送箱', 'DO_Weigh_Cyl', None), 'Home': ('检重滑台原位', 'DI_Weigh_Cyl_Home', ('Home', '检重与视觉复核')), 'AtEnd': ('检重滑台到秤', 'DI_Weigh_Cyl_End', ('AtEnd', '检重与视觉复核')),
        'Seen': ('相机检出样箱', 'DI_Cam_Seen', ('Seen', '检重与视觉复核')), 'WeightKg': ('检重重量', 'AI_Weigh_Weight', ('WeightKg', '检重与视觉复核')), 'OffsetMM': ('视觉偏移', 'AI_Cam_Offset', ('OffsetMM', '检重与视觉复核')),
        '光电定位工站 Home': ('送料滑台原位', 'DI_Feed_Cyl_Home', ('Home', '光电定位步序')), 'AtMark': ('定位光电到位', 'DI_Feed_AtMark', ('AtMark', '光电定位步序')),
        'GapMM': ('激光测距', 'AI_Feed_Gap', ('GapMM', '光电定位步序')), 'TravelMM': ('送料滑台位移', 'AI_Feed_Travel', ('TravelMM', '光电定位步序'))}
    items, renamed = [], {}
    for item in current['variables']:
        name, point, port = extra[item['name']]
        renamed[item['id']] = name
        wanted = [('io', point, ''), ('hmi', point, '')] + ([('seq', *port)] if port else [])
        items.append({**item, 'name': name, 'targets': bind(*wanted)})
    serial = 0

    def add(name, typ, unit, source, low, high, period, *wanted, manual=0):
        nonlocal serial
        serial += 1
        ident = f'12300000{serial:04x}'
        items.append({'id': ident, 'name': name, 'type': typ, 'unit': unit, 'source': source, 'manual': bool(manual) if typ == 'bool' else manual,
                      'min': low, 'max': high, 'periodMs': period, 'signal': None, 'targets': bind(*wanted)})
        return ident
    add('整线运行', 'bool', '', 'sequence', 0, 1, 4000, ('seq', 'LineRun', '整线启停'), ('hmi', '整线运行', ''))
    add('进料频率给定', 'real', 'Hz', 'manual', 0, 50, 4000, ('io', 'AO_Conv1_Freq_Sp', ''), ('hmi', '进料频率设定', ''), manual=40)
    add('出料频率给定', 'real', 'Hz', 'manual', 0, 50, 4000, ('io', 'AO_Conv2_Freq_Sp', ''), ('hmi', '出料频率设定', ''), manual=42)
    feed = add('进料频率反馈', 'real', 'Hz', 'simulation', 38, 42, 8000, ('io', 'AI_Conv1_Freq_Fb', ''), ('hmi', 'AI_Conv1_Freq_Fb', ''))
    add('出料频率反馈', 'real', 'Hz', 'simulation', 40, 44, 9000, ('io', 'AI_Conv2_Freq_Fb', ''), ('hmi', 'AI_Conv2_Freq_Fb', ''))
    temp = add('热熔胶温度', 'real', '°C', 'simulation', 157, 163, 20000, ('io', 'AI_Glue_Temp', ''), ('hmi', 'AI_Glue_Temp', ''))
    power = add('加热功率', 'real', '%', 'simulation', 70, 80, 20000, ('io', 'AO_Glue_Power', ''))
    setpoint = add('胶温设定值', 'real', '°C', 'manual', 0, 200, 4000, ('hmi', '胶温设定', ''), manual=160)
    tension = add('标签卷张力', 'real', 'N', 'simulation', 11, 13, 5000, ('io', 'AI_Label_Tension', ''), ('hmi', 'AI_Label_Tension', ''))
    weight = next(i['id'] for i in items if i['name'] == '检重重量')
    travel = next(i['id'] for i in items if i['name'] == '送料滑台位移')
    routes = {'scope:a': feed, 'scope:b': temp, 'scope:c': tension, 'scope:d': weight, 'pid:sp': setpoint, 'pid:pv': temp, 'pid:out': power, 'motion:position': travel}
    saved = api('POST', '/plc/project-variables', {'revision': current['revision'], 'variables': items, 'routes': routes})

    # A recorded window for the analysis pages. It is computed here and named as a sample.
    frames, origin = [], 1797300000000
    for index in range(600):
        t = index * 0.1
        at = origin + index * 100
        box = t % 6
        feeding = box < 3
        slide = min(box / 2.5, 1) if feeding else max(0, 1 - (box - 3) / 2.5)
        push = box - 3 if 3 <= box < 4 else 5 - box if 4 <= box < 5 else 0
        warm = 160 - 10 * math.exp(-max(0, t - 5) / 14) if t >= 5 else 150
        computed = {'检重滑台送箱': feeding, '检重滑台原位': slide == 0, '检重滑台到秤': slide == 1, '相机检出样箱': slide > 0.96, '检重重量': round(2.5 * slide ** 12 + 0.01 * math.sin(t * 31), 3), '视觉偏移': round(0.4 * (slide == 1), 2),
                    '送料滑台原位': push <= 0, '定位光电到位': push > 0.9, '激光测距': round(480 - 296 * push, 1), '送料滑台位移': round(296 * push, 1), '整线运行': t > 2,
                    '进料频率给定': 40, '出料频率给定': 42, '进料频率反馈': round(min(40, max(0, (t - 2) * 13.3)) + 0.15 * math.sin(t * 9), 2), '出料频率反馈': round(min(42, t * 21) + 0.15 * math.sin(t * 8), 2),
                    '热熔胶温度': round(warm + 0.08 * math.sin(t * 5), 2), '加热功率': round(86 - 8 * (1 - math.exp(-max(0, t - 5) / 14)) if t >= 5 else 70, 2), '胶温设定值': 160 if t >= 5 else 150,
                    '标签卷张力': round(12 + 0.6 * math.sin(t * 1.3), 2)}
        frames.append({'seq': index + 1, 'timeMs': at, 'values': {i['id']: {'timeMs': at, 'q': 'good', 'value': computed[i['name']]} for i in items}})
    api('POST', '/plc/project-variables/captures', {'revision': saved['revision'], 'name': '示例 · 启动与首批 10 箱', 'frames': frames})
    return saved, renamed


def data_source(api):
    signals = [('FeedBox', 'bool', '', '检重滑台送箱'), ('PositionMm', 'real', 'mm', '滑台位移'), ('WeightKg', 'real', 'kg', '检重重量'), ('Seen', 'bool', '', '相机检出'),
               ('ProcessValue', 'real', '°C', '热熔胶温度'), ('SetPoint', 'real', '°C', '胶温设定'), ('Output', 'real', '%', '加热功率')]
    current = api('GET', '/plc/linkscope/profile')
    profile = {'info': {'sourceId': 'example-packline', 'revision': 'r1', 'periodMs': 50, 'name': '示例采集源 · 包装线', 'mode': 'demo'},
               'signals': [dict(zip(('key', 'type', 'unit', 'name'), row)) for row in signals],
               'bindings': {'scope:a': 'FeedBox', 'scope:b': 'PositionMm', 'scope:c': 'WeightKg', 'scope:d': 'Seen', 'pid:pv': 'ProcessValue', 'pid:sp': 'SetPoint', 'pid:out': 'Output', 'motion:position': 'PositionMm'}, 'units': {}}
    saved = api('POST', '/plc/linkscope/profile', {'revision': current['revision'], 'profile': profile})
    frames, origin = [], 1797300100000
    for index in range(1200):
        t = index * 0.05
        at = origin + index * 50
        box = t % 6
        position = min(505, box * 202) if box < 3 else max(0, 505 - (box - 3) * 202)
        rise = 1 - math.exp(-(t - 12) / 14) if t > 12 else 0
        values = {'FeedBox': box < 3, 'PositionMm': round(position, 1), 'WeightKg': round(2.5 / (1 + math.exp(-(position - 490) / 3)) + 0.008 * math.sin(t * 40), 3), 'Seen': position > 485,
                  'ProcessValue': round(150 + 10 * rise + 0.06 * math.sin(t * 7), 2), 'SetPoint': 160 if t >= 10 else 150, 'Output': round(70 + (20 - 12 * rise if t >= 10 else 0), 2)}
        frames.append({'seq': index + 1, 'timeMs': at, 'values': {k: {'timeMs': at, 'q': 'good', 'value': v} for k, v in values.items()}})
    api('POST', '/plc/linkscope/captures', {'revision': saved['revision'], 'name': '示例 · 称重与胶温阶跃', 'frames': frames})


def line_plan(api, renamed):
    """Save the production line with the renamed variables and the copied files' versions."""
    current = api('GET', '/plc/line')
    doc = api('GET', '/plc/project-variables')
    plan = json.loads((BASE / 'line.json').read_text(encoding='utf-8'))['plan']
    for station in plan['stations']:
        config = api('GET', '/plc/vsims/' + station['vsimId'])
        station['sceneRevision'] = config['sceneInfo']['revision']
        for signal in station['signals']:
            signal['name'] = renamed[signal['id']]
    api('POST', '/plc/line', {'revision': current['revision'], 'variablesRevision': doc['revision'], 'plan': plan})


def registry(api):
    current = api('GET', '/plc/device-registry')
    objects = {(o['kind'], o['name'], o['scope'].split(' / ')[0]): o for o in current['objects']}

    def bound(role, kind, name, scope=''):
        o = next(o for (k, n, s), o in objects.items() if k == kind and n == name and scope in s)
        return {'id': o['id'], 'stamp': o['stamp'], 'role': role}
    rows = [
        ('PLC-01', '主控 PLC', 'PLC', '英威腾', 'AX71', 'CP01 主控柜', 'EtherCAT', 'ECAT-1', '主站', [('编程软件', 'INVTMATIC Studio', '')], [('安全回路输入', 'io', 'DI_EStop_OK', '')]),
        ('HMI-01', '操作触摸屏', '触摸屏', '', '10 寸 1024×600', '操作台', 'Modbus TCP', 'ETH-1', '192.168.1.20', [], [('画面部件', 'part', '触摸屏', '称重')]),
        ('VFD-01', '进料输送变频器', '变频器', '英威腾', 'GD350', 'CP01 主控柜', 'Modbus RTU', 'COM1', '1', [('电机功率', '1.5', 'kW'), ('运行频率上限', '50', 'Hz')], [('控制', 'equipment', 'Conv1', '')]),
        ('VFD-02', '出料输送变频器', '变频器', '英威腾', 'GD350', 'CP01 主控柜', 'Modbus RTU', 'COM1', '2', [('电机功率', '1.5', 'kW'), ('运行频率上限', '50', 'Hz')], [('控制', 'equipment', 'Conv2', '')]),
        ('SV-01', '涂胶 X 轴伺服', '伺服', '英威腾', 'DA200A-N', 'CP01 主控柜', 'EtherCAT', 'ECAT-1', '1001', [('额定功率', '400', 'W'), ('丝杠导程', '10', 'mm')], [('运动规划', 'axis', '涂胶X轴', '')]),
        ('SV-02', '涂胶 Y 轴伺服', '伺服', '英威腾', 'DA200A-N', 'CP01 主控柜', 'EtherCAT', 'ECAT-1', '1002', [('额定功率', '400', 'W'), ('丝杠导程', '10', 'mm')], [('运动规划', 'axis', '涂胶Y轴', '')]),
        ('SV-03', '贴标送标伺服', '伺服', '英威腾', 'DA200A-N', 'CP01 主控柜', 'EtherCAT', 'ECAT-1', '1003', [('额定功率', '400', 'W')], [('仿真', 'sim', '贴标头', '贴标'), ('控制', 'equipment', 'Labeler', '')]),
        ('WT-01', '检重秤', '检测', '', '称重平台 5 kg', '检重工位', '', '', '', [('合格下限', '2.3', 'kg'), ('合格上限', '2.7', 'kg')], [('测量', 'equipment', 'Scale', ''), ('装配', 'part', '检重秤', '')]),
        ('CAM-01', '外观检测相机', '检测', '', '工业相机', '检重工位', '', '', '', [('偏移允许值', '5', 'mm')], [('测量', 'equipment', 'Camera', ''), ('装配', 'part', '外观检测', '')]),
        ('CYL-01', '检重滑台气缸', '气缸', '', '无杆气缸', '检重工位', '', '', '', [('行程', '505', 'mm')], [('控制', 'equipment', 'Weigh_Cyl', ''), ('仿真', 'sim', '检重滑台', '称重')]),
        ('CYL-02', '送料滑台气缸', '气缸', '', '', '定位工位', '', '', '', [('行程', '296', 'mm')], [('控制', 'equipment', 'Feed_Cyl', ''), ('仿真', 'sim', '送料滑台', '光电')]),
        ('CYL-03', '取放水平气缸', '气缸', '', '', '装箱工位', '', '', '', [('行程', '350', 'mm')], [('控制', 'equipment', 'CylX', ''), ('仿真', 'sim', '水平气缸', '取放')]),
        ('CYL-04', '取放垂直气缸', '气缸', '', '', '装箱工位', '', '', '', [('行程', '180', 'mm')], [('控制', 'equipment', 'CylZ', ''), ('仿真', 'sim', '垂直气缸', '取放')]),
        ('GRP-01', '取料夹爪', '夹爪', '', '', '装箱工位', '', '', '', [], [('控制', 'equipment', 'Gripper', ''), ('仿真', 'sim', '取料夹爪', '取放')]),
        ('HT-01', '热熔胶机', '加热', '', '', '涂胶工位', '', '', '', [('工作温度', '160', '°C')], [('控制', 'equipment', 'GlueHeater', '')]),
    ]
    for code, name, category, brand, model, location, protocol, network, address, parameters, bindings in rows:
        revision = api('GET', '/plc/device-registry')['revision']
        api('POST', '/plc/device-registry', {'action': 'save', 'revision': revision, 'id': '', 'device': {
            'code': code, 'name': name, 'category': category, 'brand': brand, 'model': model, 'location': location, 'protocol': protocol, 'network': network, 'address': address,
            'notes': '示例数据，型号、功率和地址按实际项目修改。', 'parameters': [dict(zip(('name', 'value', 'unit'), p)) for p in parameters], 'bindings': [bound(*b) for b in bindings]}})


def main():
    target = Path(sys.argv[1]).resolve()
    if target.exists() and any(target.iterdir()):
        raise SystemExit('请指定新的空目录。')
    (target / 'workspaces').mkdir(parents=True)
    os.environ.update(HMI_STUDIO_DATA=str(target / 'data'), LOCALAPPDATA=str(target / 'local'))
    (target / 'local').mkdir()
    sys.path.insert(0, str(ROOT / 'hmi'))
    from backend.app import app
    from fastapi.testclient import TestClient
    with TestClient(app) as client:
        api = Api(client)
        made = api('POST', '/workspaces/new', {'name': NAME, 'parent': str(target / 'workspaces')})
        owned = Path(made['path']) / '.hmi-studio'
        api('GET', '/projects', workspaceId=made['id'])
        for folder in ('assemblies', 'sequences', 'vsims'):
            shutil.copytree(BASE / folder, owned / 'plc' / folder)
        shutil.copyfile(BASE / 'project-variables.json', owned / 'plc' / 'project-variables.json')
        api.wid = made['id']
        pid, table, points = plc_project(api, target)
        hmi_project(api, pid, points)
        docs = owned / 'plc-projects' / pid / 'docs'
        docs.mkdir()
        shutil.copyfile(HERE / 'content' / '控制要求.md', docs / '控制要求.md')
        simulations(api)
        saved, renamed = variables(api)
        line_plan(api, renamed)
        links = connections(api)
        registry(api)
        data_source(api)
        report = {'project': str(owned.parent), 'connections': links, 'variables': len(saved['variables']),
                  'warnings': {name: api('GET', path).get(key) for name, path, key in (
                      ('variables', '/plc/project-variables', 'warnings'), ('line', '/plc/line', 'warnings'),
                      ('devices', '/plc/device-registry', 'issues'), ('links', '/plc/connections', 'issues'))}}
        report['devices'] = [(d['code'], d['issues']) for d in api('GET', '/plc/device-registry')['devices'] if d['issues']]
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
