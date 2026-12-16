import json
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from openpyxl import load_workbook


class IoChecksTest(unittest.TestCase):
    """Check sheet over a point table: results keyed by address, kept across re-import, exported to Excel."""

    def setUp(self):
        from backend import plc
        from backend.app import app
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.old = plc.store_root
        plc.store_root = lambda: self.root
        self.client = TestClient(app)
        pid = self.client.post('/api/plc/projects', json={'name': '打点测试', 'platform': 'tia'}).json()['id']
        self.pid = pid
        work = self.root / 'plc-projects' / pid / 'work'
        work.mkdir(parents=True, exist_ok=True)
        self.work = work
        self.table('line1', [('P1', 'DI', 'I', 0, 0, '1#泵运行', False), ('P2', 'DO', 'Q', 0, 0, '1#泵启动', False),
                             ('P3', 'AI', 'I', 64, None, '压力', False), ('P4', 'DI', 'I', 0, 1, '备用', True)])

    def tearDown(self):
        from backend import plc
        plc.store_root = self.old
        self.tmp.cleanup()

    def table(self, stem, points):
        data = {'source': {'path': stem + '.xlsx', 'sheet_names': ['IO']}, 'pending_terms': [], 'points': [
            {'id': pid, 'source': {'sheet': 'IO', 'row': n + 2}, 'description': text, 'signal': signal,
             'address': {'area': area, 'width': 'X' if bit is not None else 'W', 'byte': byte, 'bit': bit,
                         'raw': f'%{area}{byte}' + (f'.{bit}' if bit is not None else '')},
             'data_type': 'Bool' if bit is not None else 'Int', 'spare': spare, 'name': pid, 'name_status': 'manual', 'issues': []}
            for n, (pid, signal, area, byte, bit, text, spare) in enumerate(points)]}
        (self.work / f'{stem}.points.json').write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')

    def url(self, tail=''):
        return f'/api/plc/projects/{self.pid}/checks' + tail

    def test_records_progress_and_methods(self):
        sheet = self.client.get(self.url('?workfile=line1.points.json')).json()
        self.assertEqual([p['address'] for p in sheet['points']], ['%I0.0', '%I0.1', '%I64', '%Q0.0'])
        self.assertEqual(sheet['progress']['total'], 3)
        self.assertEqual(sheet['progress']['spare'], 1)
        self.assertIn('强制输出', next(p for p in sheet['points'] if p['signal'] == 'DO')['method'])
        di = next(p for p in sheet['points'] if p['id'] == 'P1')
        ai = next(p for p in sheet['points'] if p['id'] == 'P3')
        saved = self.client.post(self.url(), json={'tester': '张工', 'workfile': 'line1.points.json', 'records': [
            {'key': di['key'], 'status': 'pass'}, {'key': ai['key'], 'status': 'fail', 'value': '12 mA → 4.9 bar', 'note': '量程设反'}]}).json()
        self.assertEqual(saved['progress']['pass'], 1)
        self.assertEqual(saved['progress']['fail'], 1)
        self.assertEqual(saved['progress']['percent'], 66.7)
        self.assertEqual(saved['points'][0]['by'], '张工')
        cleared = self.client.post(self.url(), json={'workfile': 'line1.points.json', 'records': [{'key': di['key'], 'status': ''}]}).json()
        self.assertEqual(cleared['progress']['open'], 2)
        overview = self.client.get(self.url()).json()
        self.assertEqual(overview['tester'], '张工')
        self.assertEqual(overview['workfiles'][0]['fail'], 1)
        bad = self.client.post(self.url(), json={'workfile': 'line1.points.json', 'records': [{'key': 'Q:9:9:X', 'status': 'pass'}]})
        self.assertEqual(bad.status_code, 400)

    def test_results_follow_the_address_after_reimport(self):
        sheet = self.client.get(self.url('?workfile=line1.points.json')).json()
        keys = {p['id']: p['key'] for p in sheet['points']}
        self.client.post(self.url(), json={'workfile': 'line1.points.json', 'records': [
            {'key': keys['P1'], 'status': 'pass'}, {'key': keys['P2'], 'status': 'pass'}]})
        # New revision: P1 keeps its address under a new id, the pump start moved to Q0.1.
        self.table('line1', [('N1', 'DI', 'I', 0, 0, '1#泵运行', False), ('N2', 'DO', 'Q', 0, 1, '1#泵启动', False)])
        after = {p['id']: p['status'] for p in self.client.get(self.url('?workfile=line1.points.json')).json()['points']}
        self.assertEqual(after, {'N1': 'pass', 'N2': ''})

    def test_points_sharing_an_address_keep_separate_results(self):
        self.table('dup', [('A', 'DI', 'I', 1, 0, '1#泵故障', False), ('B', 'DI', 'I', 1, 0, '2#泵运行', False)])
        points = self.client.get(self.url('?workfile=dup.points.json')).json()['points']
        self.assertEqual([p['key'] for p in points], ['I:1:0:X#A', 'I:1:0:X#B'])
        self.assertTrue(all(p['duplicate'] for p in points))
        self.client.post(self.url(), json={'workfile': 'dup.points.json', 'records': [{'key': 'I:1:0:X#A', 'status': 'fail'}]})
        after = {p['id']: p['status'] for p in self.client.get(self.url('?workfile=dup.points.json')).json()['points']}
        self.assertEqual(after, {'A': 'fail', 'B': ''})

    def test_exports_an_excel_record(self):
        sheet = self.client.get(self.url('?workfile=line1.points.json')).json()
        key = sheet['points'][0]['key']
        self.client.post(self.url(), json={'tester': '李工', 'workfile': 'line1.points.json', 'records': [{'key': key, 'status': 'fail', 'note': '无信号'}]})
        out = self.client.post(self.url('/export'), json={'workfile': 'line1.points.json'}).json()
        self.assertTrue(out['file'].endswith('.xlsx'))
        ws = load_workbook(out['file']).active
        values = [[c.value for c in row] for row in ws.iter_rows()]
        self.assertIn('打点测试', values[0][0])
        self.assertIn(['调试人', '李工'], [v[:2] for v in values])
        head = next(i for i, v in enumerate(values) if v[0] == '序号')
        self.assertEqual(values[head][:4], ['序号', '地址', '信号', '名称'])
        first = values[head + 1]
        self.assertEqual(first[1], '%I0.0')
        self.assertEqual(first[values[head].index('结果')], '不通过')
        spare = values[head + 2]
        self.assertEqual(spare[values[head].index('结果')], '备用')


if __name__ == '__main__':
    unittest.main()
