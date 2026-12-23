"""Implementation plans: what an agent may write, what only the engineer decides, and the MCP tools."""
import copy
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import implementation_plans, plc, sequences
from tests.test_plc_writes import RoutedClient, with_mcp

URL = '/api/plc/implementation-plans'
WINDOW = {'x-hmistudio-window': '1'}


def beat(ident, name, station='', see=('PartPe',), act=('Push1',)):
    return dict(id=ident, name=name, station=station, see=dict(text='箱子到口', signals=list(see)),
                act=dict(text='推杆伸出', signals=list(act)), done=dict(text='伸出到位', signals=['Push1Ext']),
                fault=dict(text='1 秒没到位就停带', signals=[]), blocks=['FB_SortControl'])


PLAN = dict(
    name='分拣线', summary='按去向把箱子推到两个滑槽', facts=[dict(label='CPU', value='1214C')],
    layout=dict(kind='line', length=3000, speed=500, part='箱', stations=[
        dict(id='scan', name='扫码', type='sensor', at=500), dict(id='port1', name='推杆 1', type='actuator', at=1500)]),
    beats=[beat('b1', '扫码排队', 'scan'), beat('b2', '1 号口推出', 'port1')],
    decisions=[dict(id='d1', question='末端没有光电，怎么判断异常件？', why='误判会让后面的箱子错位', beats=['b2'], options=[
        dict(id='pe', label='加一个末端光电', detail='多 1 个 DI', recommended=True), dict(id='time', label='按运行时间推算')])])


class PlanCase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root, self.store = plc.PLC_ROOT, plc.store_root
        plc.PLC_ROOT = Path(self.temp.name) / 'plc'
        plc.store_root = lambda: Path(self.temp.name)
        app = FastAPI()
        app.include_router(implementation_plans.router)
        app.include_router(sequences.router)
        self.client = TestClient(app)

    def tearDown(self):
        plc.PLC_ROOT, plc.store_root = self.root, self.store
        self.temp.cleanup()

    def create(self, data=PLAN):
        response = self.client.post(URL, json=data)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def act(self, plan, action, headers=WINDOW, **body):
        return self.client.post(f"{URL}/{plan['id']}/{action}", json={'base': plan['updated_at'], **body}, headers=headers)


class PlanRouteTests(PlanCase):
    def test_answer_note_confirm_and_later_change(self):
        plan = self.create()
        self.assertEqual((plan['status'], plan['open']), ('waiting', ['d1']))
        self.assertEqual(self.act(plan, 'approve').status_code, 409)
        plan = self.act(plan, 'answer', decision='d1', answer={'option': 'pe'}).json()
        self.assertEqual(plan['status'], 'ready')
        plan = self.act(plan, 'note', beat='b2', text='推杆太慢').json()
        self.assertEqual(plan['status'], 'waiting')
        self.assertEqual(self.act(plan, 'approve').status_code, 409)
        plan = self.act(plan, 'note', beat='b2', text='').json()
        plan = self.act(plan, 'approve').json()
        self.assertEqual((plan['status'], plan['changes']), ('confirmed', []))

        changed = copy.deepcopy(PLAN)
        changed['beats'][1]['act']['text'] = '推杆伸出并保持'
        changed['beats'].append(beat('b3', '缩回'))
        plan = self.client.post(f"{URL}/{plan['id']}", params={'base': plan['updated_at']}, json=changed).json()
        self.assertEqual(plan['status'], 'changed')
        self.assertEqual([(c['id'], c['change']) for c in plan['changes']], [('b2', 'changed'), ('b3', 'added')])
        self.assertEqual(plan['answers']['d1']['option'], 'pe')
        self.assertEqual(self.act(plan, 'approve').json()['status'], 'confirmed')
        self.assertEqual(self.client.get(URL).json()['plans'][0]['status'], 'confirmed')

    def test_changed_question_needs_a_new_answer(self):
        plan = self.act(self.create(), 'answer', decision='d1', answer={'text': '改用编码器'}).json()
        other = copy.deepcopy(PLAN)
        other['decisions'][0]['options'][1]['label'] = '不处理'
        saved = self.client.post(f"{URL}/{plan['id']}", params={'base': plan['updated_at']}, json=other).json()
        self.assertEqual((saved['answers'], saved['clearedAnswers']), ({}, [PLAN['decisions'][0]['question']]))
        gone = {**PLAN, 'decisions': []}
        plan = self.act(saved, 'answer', decision='d1', answer={'option': 'pe'}).json()
        saved = self.client.post(f"{URL}/{plan['id']}", params={'base': plan['updated_at']}, json=gone).json()
        self.assertEqual(saved['clearedAnswers'], [PLAN['decisions'][0]['question']])

    def test_only_the_window_decides(self):
        plan = self.create()
        for action, body in (('answer', dict(decision='d1', answer={'option': 'pe'})), ('note', dict(beat='b1', text='x')), ('approve', {})):
            self.assertEqual(self.act(plan, action, headers={}, **body).status_code, 403, action)
        self.assertEqual(self.client.delete(f"{URL}/{plan['id']}").status_code, 403)
        for extra in ({'answers': {'d1': {'option': 'pe'}}}, {'approved': True}):
            self.assertEqual(self.client.post(URL, json={**PLAN, **extra}).status_code, 422)

    def test_stale_versions_and_removed_beats_with_notes_are_refused(self):
        plan = self.create()
        noted = self.act(plan, 'note', beat='b2', text='推杆太慢').json()
        stale = self.client.post(f"{URL}/{plan['id']}", params={'base': plan['updated_at']}, json=PLAN)
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(self.client.post(f"{URL}/{plan['id']}", json=PLAN).status_code, 409)
        self.assertEqual(self.act(plan, 'answer', decision='d1', answer={'option': 'pe'}).status_code, 409)
        short = {**PLAN, 'beats': PLAN['beats'][:1], 'decisions': []}
        lost = self.client.post(f"{URL}/{plan['id']}", params={'base': noted['updated_at']}, json=short)
        self.assertEqual(lost.status_code, 409)
        self.assertIn('推杆太慢', lost.json()['detail'])

    def test_validation(self):
        def broken(change):
            data = copy.deepcopy(PLAN)
            change(data)
            return self.client.post(URL + '/check', json=data).status_code
        self.assertEqual(broken(lambda d: None), 200)
        self.assertEqual(broken(lambda d: d['beats'][0].update(station='nowhere')), 422)
        self.assertEqual(broken(lambda d: d['beats'][1].update(id='b1')), 422)
        self.assertEqual(broken(lambda d: d['layout']['stations'][0].update(at=9000)), 422)
        self.assertEqual(broken(lambda d: d['decisions'][0].update(beats=['b9'])), 422)
        self.assertEqual(broken(lambda d: d['decisions'][0]['options'][1].update(recommended=True)), 422)
        self.assertEqual(broken(lambda d: d['beats'][0]['see'].update(text='长' * 61)), 422)
        self.assertEqual(self.client.get(URL + '/../../x').status_code, 404)
        self.assertEqual(self.client.get(URL).json(), {'plans': []})

    def test_signals_are_looked_up_in_saved_sequences(self):
        seq = dict(name='步序', initial='s1', variables=[dict(name='push1', type='Bool', dir='output', comment='1号推杆')],
                   steps=[dict(id='s1', no=1, name='开始', actions=[])], transitions=[])
        saved = self.client.post('/api/plc/sequences', json=seq)
        self.assertEqual(saved.status_code, 200, saved.text)
        found = {s['name']: s for s in self.create()['signals']['items']}
        self.assertEqual((found['Push1']['found'], found['Push1']['kind'], found['Push1']['owner']), (True, 'seq', saved.json()['id']))
        self.assertEqual((found['PartPe']['found'], found['PartPe']['beats']), (False, ['b1', 'b2']))

    def test_history_and_delete(self):
        plan = self.create()
        for _ in range(3):
            plan = self.client.post(f"{URL}/{plan['id']}", params={'base': plan['updated_at']}, json=PLAN).json()
        folder = implementation_plans.root()
        self.assertEqual(len(list((folder / 'history' / plan['id']).glob('*.json'))), 3)
        self.assertEqual(self.client.delete(f"{URL}/{plan['id']}", headers=WINDOW).status_code, 200)
        self.assertEqual(self.client.get(f"{URL}/{plan['id']}").status_code, 404)



class PlanToolTests(PlanCase, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        super().setUp()
        self.routed = RoutedClient(self.client)

    async def call(self, name, args):
        result = await self.mcp.call_tool(name, args)
        self.assertFalse(result.is_error, (name, result.content))
        return result.structured_content

    @with_mcp
    async def test_agent_checks_saves_and_reads_the_answers(self):
        tools = {t.name: t for t in (await self.mcp.list_tools()).tools}
        self.assertFalse(tools['hmi_save_plan'].annotations.read_only_hint)
        self.assertTrue(tools['hmi_get_plan'].annotations.read_only_hint)
        checked = await self.call('hmi_save_plan', dict(plan_data=PLAN, workspace_id='local'))
        self.assertTrue(checked['dry_run'])
        self.assertEqual((await self.call('hmi_list_plans', dict(workspace_id='local')))['plans'], [])
        saved = await self.call('hmi_save_plan', dict(plan_data=PLAN, workspace_id='local', dry_run=False))
        self.assertIn('不要开始编程', saved['next'])
        plan = self.act(saved, 'answer', decision='d1', answer={'option': 'pe'}).json()
        plan = self.act(plan, 'approve').json()
        read = await self.call('hmi_get_plan', dict(plan=saved['id'], workspace_id='local'))
        self.assertEqual((read['status'], read['answers']['d1']['option']), ('confirmed', 'pe'))
        again = await self.call('hmi_save_plan', dict(plan_data=PLAN, workspace_id='local', plan=saved['id'],
                                                      base=read['updated_at'], dry_run=False))
        self.assertEqual(again['status'], 'confirmed')
        for bad in (dict(plan=saved['id']), dict(plan=saved['id'], base=read['updated_at']), dict(plan='x', base='y')):
            result = await self.mcp.call_tool('hmi_save_plan', dict(plan_data=PLAN, workspace_id='local', dry_run=False, **bad))
            self.assertTrue(result.is_error, bad)


if __name__ == '__main__':
    unittest.main()
