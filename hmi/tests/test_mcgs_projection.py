"""Projection and variable table of MCGS Pro projects, on data created here; no customer project is used."""
import json
import struct
import tempfile
import unittest
from pathlib import Path

from pydantic import ValidationError

from backend.compiler import compile_project
from backend.models import Project
from tests.test_core import native_engine

WIDE = b'\xff\xfe\xff'


def wide(text):
    return WIDE + bytes([len(text)]) + text.encode('utf-16le')


def scene(screen=(800, 480), pages=2, controls=()):
    return Project.model_validate({
        'name': '投影验证', 'screen': {'width': screen[0], 'height': screen[1]},
        'variables': [{'id': 'v1', 'name': '压力', 'type': 'number'}, {'id': 'v2', 'name': '运行', 'type': 'switch', 'note': '泵运行'}],
        'pages': [{'id': f'p{i + 1}', 'name': f'画面{i + 1}', 'background': '#123456', 'controls': [
            {'id': 'c1', 'kind': 'rectangle', 'name': '底板', 'x': 20, 'y': 30, 'w': 100, 'h': 60, 'fill': '#a1b2c3', 'border': '#010203'},
            *controls]} for i in range(pages)]})


class ProjectionTests(unittest.TestCase):
    def setUp(self):
        self.engine = native_engine()

    def rewrite(self, data, page, change):
        """Apply `change(records)` to the stored records of one window."""
        row = data['WndUser']['rows'][page]
        head, records, tail = self.engine.f.window(self.engine.f.archive(row['lbObjects']))
        records = change(records)
        row['lbObjects'] = self.engine.f.wrap_like(row['lbObjects'], self.engine.f.pack_window(head, records, tail))

    def plate(self, project, page=0):
        return next(c for c in project['pages'][page]['controls'] if c['name'] == '元件000')

    def test_unset_brush_and_pen_are_not_read_as_colours(self):
        from backend.mcgs_projection import inspect_project
        from control_factory import _common, record
        data = self.engine.create_data(compile_project(scene()))
        plate = self.plate(inspect_project(self.engine, data)['project'])
        self.assertEqual((plate['fill'], plate['border']), ('#a1b2c3', '#010203'))
        self.assertNotIn('noFill', plate)

        def clear(records):
            result = []
            for kind, payload in records:
                cm = _common(record(kind, payload))
                if cm.name.value == '元件000':
                    raw, prefix = payload, bytearray(cm.prefix)
                    start = raw.index(bytes(prefix))
                    struct.pack_into('<H', prefix, cm.brush_offset, 0)
                    struct.pack_into('<H', prefix, cm.pen_offset, 0)
                    payload = raw[:start] + bytes(prefix) + raw[start + len(prefix):]
                result.append((kind, payload))
            return result
        self.rewrite(data, 0, clear)
        loaded = inspect_project(self.engine, data)
        plate = self.plate(loaded['project'])
        self.assertTrue(plate['noFill'] and plate['noBorder'])
        fields = loaded['info']['controls'][plate['id']]['fields']
        self.assertNotIn('fill', fields)
        self.assertNotIn('border', fields)

    def test_windows_of_another_size_are_kept_with_their_own_size(self):
        from backend.mcgs_projection import inspect_project
        from backend.native_compat import set_created_resolution
        data = self.engine.create_data(compile_project(scene(pages=3)))
        small = self.engine.create_data(compile_project(scene(pages=1)))
        set_created_resolution(small, self.engine, 400, 240)
        data['WndUser']['rows'][2]['lbObjects'] = small['WndUser']['rows'][0]['lbObjects']
        loaded = inspect_project(self.engine, data)
        project = Project.model_validate(loaded['project'])
        self.assertEqual(len(project.pages), 3)
        self.assertEqual(loaded['info']['skipped_pages'], [])
        self.assertEqual([p.screen and (p.screen.width, p.screen.height) for p in project.pages], [None, None, (400, 240)])
        self.assertEqual((project.screen.width, project.screen.height), (800, 480))

    def test_page_background_and_variable_table_are_read(self):
        from backend.mcgs_projection import inspect_project
        from backend.mcgs_variables import read_table
        data = self.engine.create_data(compile_project(scene()))
        self.assertRegex(inspect_project(self.engine, data)['project']['pages'][0]['background'], '^#[0-9a-f]{6}$')
        table = read_table(self.engine, data)
        rows = {row['name']: row for row in table['variables']}
        self.assertEqual((rows['压力']['type'], rows['运行']['type'], rows['运行']['note']), ('number', 'switch', '泵运行'))

    def test_group_children_scale_with_the_group(self):
        from backend import mcgs_projection
        from types import SimpleNamespace
        from unittest.mock import patch
        child = SimpleNamespace(type_id=0x5004, payload=b'')
        with patch.object(mcgs_projection, 'GroupArchive', SimpleNamespace(parse=lambda _: SimpleNamespace(children=[child]))), \
                patch.object(mcgs_projection, 'record', lambda *_: b''), \
                patch.object(mcgs_projection, '_common', lambda _: SimpleNamespace(rect=(2500, 0, 10000, 5000))):
            (_, _, rect), = mcgs_projection.group_children(b'', (100, 200, 300, 400))
        self.assertEqual(rect, (150, 200, 300, 300))

    def test_parts_outside_the_window_are_clipped_or_left_out(self):
        from backend.mcgs_projection import placed
        self.assertEqual(placed((10, 20, 110, 70), (800, 480)), ((10, 20, 100, 50), True))
        self.assertEqual(placed((-10, 20, 110, 70), (800, 480)), ((0, 20, 110, 50), False))
        self.assertIsNone(placed((900, 20, 990, 70), (800, 480)))


class VariableTableTests(unittest.TestCase):
    def test_channel_names_become_plc_addresses(self):
        from backend.mcgs_variables import plc_address
        for channel, expected in {
            '读写I000.4': ('I0.4', 'Bool'), '读写VDF284': ('VD284', 'Real'), '只读VWUB010': ('VW10', 'Word'),
            '读写DB5:WB194': ('DB5.DBW194', 'Int'), '读写DB5:002.1': ('DB5.DBX2.1', 'Bool'),
            '读写4WUB0001': ('4WUB0001', ''), '': ('', ''),
        }.items():
            self.assertEqual(plc_address(channel), expected, channel)

    def test_a_variable_takes_the_channel_stored_before_it(self):
        from backend.mcgs_variables import channels

        class Format:
            @staticmethod
            def archive(blob):
                return blob

            @staticmethod
            def string(blob, pos):
                end = pos + 4 + 2 * blob[pos + 3]
                return blob[pos + 4:end].decode('utf-16le'), end

        blob = (b'\1\0' + wide('通讯状态') + wide('运行') + b'\0\0' + wide('只写VWUB0') + wide('压力') + b'\5'
                + wide('读写VDF284') + wide('压力') + b'\0' + wide('读写I000.1') + b'\0' + wide('备用'))
        data = {'WndDevice': {'rows': [{'lbObjects': blob}, {}]}}
        self.assertEqual(channels(Format, data, ['运行', '压力', '备用']), {'压力': '读写VDF284'})
        self.assertEqual(channels(Format, {}, ['压力']), {})


class LimitTests(unittest.TestCase):
    def test_only_an_imported_mcgs_project_may_exceed_the_generated_limits(self):
        base = scene().model_dump()
        many = {**base, 'variables': [{'id': f'v{i}', 'name': f'V{i}'} for i in range(1200)]}
        flagged = json.loads(json.dumps(base))
        flagged['pages'][0]['controls'][0]['noFill'] = True
        sized = json.loads(json.dumps(base))
        sized['pages'][1]['screen'] = {'width': 400, 'height': 240}
        for value in (many, flagged, sized):
            with self.assertRaises(ValidationError):
                Project.model_validate(value)
            Project.model_validate({**value, 'nativeSource': 'mcgs-pro'})

    def test_long_names_are_for_mcgs_only(self):
        base = scene().model_dump()
        base['variables'].append({'id': 'v9', 'name': '泵' * 40})
        Project.model_validate(base)
        with self.assertRaises(ValidationError):
            Project.model_validate({**base, 'targetPlatform': 'weintek'})

    def test_write_back_refuses_changed_drawing_flags(self):
        from backend import mcgs_import
        value = {**scene().model_dump(), 'nativeSource': 'mcgs-pro', 'id': 'a' * 32}
        value['pages'][0]['controls'][0]['noFill'] = True
        baseline = Project.model_validate(value)
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / 'original.mcp').write_bytes(b'x')
            target = {'kind': '0x5004', 'name': '底板', 'sha256': '0' * 64, 'fields': ['x', 'y', 'w', 'h', 'border']}
            (folder / 'info.json').write_text(json.dumps({'source_sha256': '0' * 64, 'pages': {'p1': 1, 'p2': 2}, 'controls': {'c1': target}}), encoding='utf-8')
            (folder / 'baseline.json').write_text(baseline.model_dump_json(), encoding='utf-8')
            self.assertEqual(mcgs_import.change_spec(folder, baseline)['pages'], [])
            for key, flag in (('noFill', False), ('noBorder', True), ('shape', 'round')):
                changed = baseline.model_copy(deep=True)
                setattr(changed.pages[0].controls[0], key, flag)
                with self.assertRaises(ValueError):
                    mcgs_import.change_spec(folder, changed)
            moved = baseline.model_copy(deep=True)
            moved.pages[0].controls[0].x = 40
            self.assertEqual(mcgs_import.change_spec(folder, moved)['pages'][0]['controls'][0]['edits']['bounds'], [40, 30, 140, 90])


if __name__ == '__main__':
    unittest.main()
