"""End-to-end EasyBuilder Pro generation with the real, hash-verified emtp_toolkit wheel.

Runs only when the wheel is present: set HMI_WEINTEK_WHEEL to its path, or enable the
Weintek component in the app (it lands in %LOCALAPPDATA%\\HMIStudio\\components).
"""
import json
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, skipUnless

from backend import weintek
from backend.models import Project
from backend.storage import Store

DEFAULT = Path(os.environ.get('LOCALAPPDATA', '')) / 'HMIStudio' / 'components' / weintek.WHEEL
WHEEL = Path(os.environ.get('HMI_WEINTEK_WHEEL') or DEFAULT)
READY = WHEEL.is_file() and weintek.sha256(WHEEL) == weintek.WHEEL_SHA256


def sample_pages():
    def item(kind, ident, x, y, **values):
        return dict(id=ident, kind=kind, name=ident, x=x, y=y, w=160, h=40, **values)

    variables = [
        dict(id='v1', name='管网压力', type='number', note='MPa'),
        dict(id='v2', name='压力设定', type='number'),
        dict(id='v3', name='泵运行', type='switch'),
        dict(id='v4', name='运行模式', type='number'),
    ]
    pages = [
        dict(id='main', name='总览', background='#eaf0f5', controls=[
            item('label', 'title', 20, 10, text='恒压供水'),
            item('rectangle', 'card', 20, 60),
            dict(id='pipe', kind='line', name='pipe', x=20, y=120, w=300, h=4),
            item('numeric-display', 'pressure', 20, 140, binding='管网压力', decimals=2, maximum=1.6),
            item('numeric-input', 'setpoint', 200, 140, binding='压力设定', decimals=0, minimum=0, maximum=600),
            item('status', 'pump', 20, 200, binding='泵运行'),
            item('button', 'start', 20, 260, text='启动', action=dict(kind='set', variable='泵运行', value=1)),
            item('button', 'stop', 200, 260, text='停止', action=dict(kind='set', variable='泵运行', value=0)),
            item('button', 'auto', 380, 260, text='自动', action=dict(kind='set', variable='运行模式', value=2)),
            item('button', 'next', 560, 10, text='参数', action=dict(kind='navigate', pageId='detail')),
        ]),
        dict(id='detail', name='参数', controls=[
            item('button', 'back', 560, 10, text='返回', action=dict(kind='navigate', pageId='main')),
        ]),
    ]
    return variables, pages


class AddressTests(TestCase):
    def test_local_registers_follow_project_order_and_decimals_choose_float(self):
        variables, pages = sample_pages()
        project = Project.model_validate(dict(name='t', targetPlatform='weintek', variables=variables, pages=pages))
        table = weintek.local_addresses(project)
        self.assertEqual(table['管网压力'], {'address': 'LW-100', 'format': 'float', 'note': 'MPa'})
        self.assertEqual(table['压力设定']['address'], 'LW-102')
        self.assertEqual(table['压力设定']['format'], 'int16')
        self.assertEqual(table['泵运行']['address'], 'LB-100')
        self.assertEqual(table['运行模式']['address'], 'LW-104')

    def test_rules_reject_what_the_panel_cannot_hold(self):
        variables, pages = sample_pages()
        base = dict(name='t', targetPlatform='weintek', variables=variables, pages=pages)
        unit = json.loads(json.dumps(base))
        unit['pages'][0]['controls'][3]['unit'] = 'MPa'
        with self.assertRaisesRegex(ValueError, '不带单位'):
            weintek.validate_template_pages(Project.model_validate(unit))
        initial = json.loads(json.dumps(base))
        initial['variables'][0]['initial'] = 0.35
        with self.assertRaisesRegex(ValueError, '初始值请设为 0'):
            weintek.validate_template_pages(Project.model_validate(initial))


@skipUnless(READY, 'EasyBuilder Pro 离线组件未下载（设置 HMI_WEINTEK_WHEEL 或在应用中启用威纶通组件）')
class GenerationTests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / 'components').mkdir()
        shutil.copyfile(WHEEL, self.root / 'components' / weintek.WHEEL)
        with zipfile.ZipFile(WHEEL) as wheel:
            self.template = self.root / 'blank.emtp'
            self.template.write_bytes(wheel.read('emtp_toolkit/data/template_800x480.emtp'))
        self.store = Store(self.root / 'data')

    def test_every_control_kind_survives_generation_and_readback(self):
        variables, pages = sample_pages()
        screen = weintek.inspect_template(self.template, self.root)
        created = weintek.import_project(self.template, self.store, 'template', component_root=self.root, settings={
            'name': '恒压供水', 'screen': screen, 'design': {'industry': 'water', 'style': 'light'},
            'background': '#ffffff', 'pages': pages, 'variables': variables})
        project = self.store.load(created['project']['id'])
        receipt = weintek.export_project(self.store.root, project, self.root / 'out', component_root=self.root)
        self.assertTrue(receipt['verified_changes'])
        self.assertEqual(receipt['native_controls'], 11)
        self.assertEqual(receipt['addresses'], {'管网压力': 'LW-100', '压力设定': 'LW-102', '泵运行': 'LB-100', '运行模式': 'LW-104'})

        # Read the written project independently with the toolkit's own parser.
        probe = (
            'import sys, json; sys.path.insert(0, sys.argv[1]);'
            'from emtp_toolkit import EmtpDocument;'
            'd = EmtpDocument.load(sys.argv[2]);'
            'print(json.dumps({"windows": {w.slot_index: [type(o).__name__ for o in w.all_objects] for w in d.list_windows() if w.slot_index >= 10 and w.has_body},'
            ' "tags": sorted(t.tag_name for t in d.tags)}, ensure_ascii=False))'
        )
        out = subprocess.run([sys.executable, '-c', probe, str(WHEEL), str(self.root / 'out' / 'project.emtp')],
                             capture_output=True, encoding='utf-8', env={**os.environ, 'PYTHONUTF8': '1'}, check=True)
        seen = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(len(seen['windows']['10']), 11)
        self.assertEqual(len(seen['windows']['11']), 2)
        # The official template already carries system tags; ours are added beside them.
        self.assertLessEqual({'管网压力', '压力设定', '泵运行', '运行模式'}, set(seen['tags']))
