import io,json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError,URLError
from fastapi.testclient import TestClient
from backend.hmi_client import HmiClient,HmiClientError,conflict_hint
from backend.samples import pump_project
from backend.storage import Store


class MCPBoundaryTests(unittest.TestCase):
    def test_only_a_changed_version_asks_for_a_merge(self):
        for text in ('工程修订已变化，请重新读取','内容已被修改，请重新读取后再保存','装配版本已变化，请重新读取。',
                     '工程已在其他窗口更新，请重新打开工程后再保存','项目变量已变化，请刷新后重试','导出修订已变更，请重新读取工程后再提交'):
            with self.subTest(text=text):self.assertIn('强推',conflict_hint(text))
        for text in ('西门子工程通过已连接的博途 V21.0 修改画面','当前项目不匹配或工作台状态已超时，请先在窗口打开目标项目并刷新上下文',
                     '这个工程已有待审草案。要替换它，请传 proposal_id=x','工作台项目已变化，请重新读取上下文',
                     '涉及移除画面、控件、变量或 PLC 关联，请提交草案并在窗口确认','已有导航命令待处理，请先查询该命令状态'):
            with self.subTest(text=text):self.assertEqual(conflict_hint(text),'')

    def test_only_loopback_app_roots_are_accepted(self):
        for server in ['https://example.com','http://192.168.1.3:8767','file:///tmp','http://user:pass@127.0.0.1:8767','http://127.0.0.1:8767/api','http://127.0.0.1:8767/#fragment','http://127.0.0.1:8767/?q=1','http://127.0.0.1:80']:
            with self.subTest(server=server),self.assertRaises(ValueError):HmiClient(server)
        for server in ['http://localhost:8767','http://127.0.0.1:18878','http://[::1]:8767']:HmiClient(server)

    def test_port_occupant_source_service_and_old_app_are_not_adopted(self):
        client=HmiClient()
        for body in [{'ok':True,'service':'foreign'}, {'ok':True,'service':'HMI Studio','instance':'abc','desktop':False,'version':'0.3.2'}, {'ok':True,'service':'HMI Studio','instance':'abc','desktop':True,'version':'0.3.1'}]:
            with self.subTest(body=body),patch.object(client,'_request',return_value=body),self.assertRaises(HmiClientError):client.health()

    def test_standalone_mode_requires_standalone_application_identity(self):
        client = HmiClient(standalone=True)
        health = {'ok': True, 'service': 'HMI Studio', 'instance': 'abc', 'desktop': True, 'version': '0.4.0'}
        with patch.object(client, '_request', return_value=health), self.assertRaises(HmiClientError):
            client.health()
        with patch.object(client, '_request', return_value={**health, 'edition': 'standalone'}):
            self.assertEqual(client.health()['edition'], 'standalone')

    def test_mutation_is_pinned_to_the_checked_app_instance(self):
        client=HmiClient();health={'ok':True,'service':'HMI Studio','instance':'session-a','desktop':True,'version':'0.3.2'}
        with patch.object(client,'_request',side_effect=[health,{'revision':2}]) as request:
            client.request('/projects/'+32*'a','PUT',{'revision':1})
            self.assertEqual(request.call_args.args[-1],'session-a')

    def test_http_conflict_is_returned_without_replaying(self):
        client=HmiClient();error=HTTPError(client.server,409,'conflict',{},io.BytesIO(json.dumps({'detail':'revision conflict'}).encode()))
        with patch.object(client.opener,'open',side_effect=error) as request,self.assertRaisesRegex(HmiClientError,'409'):
            client._request('/projects/'+32*'a','PUT',{'revision':1})
        self.assertEqual(request.call_count,1)

    def test_unknown_write_result_is_not_retried(self):
        client=HmiClient()
        with patch.object(client.opener,'open',side_effect=URLError('connection lost')) as request,self.assertRaisesRegex(HmiClientError,'禁止自动重试'):
            client._request('/projects','POST',{'name':'test'})
        self.assertEqual(request.call_count,1)

    def test_instance_guard_and_export_revision_are_checked_before_scheduling(self):
        import backend.app as module
        with tempfile.TemporaryDirectory() as directory:
            store=Store(Path(directory));project=store.save(pump_project(),create=True)
            with patch.object(module,'store',store),patch.object(module,'DATA',Path(directory)),patch.object(module,'pool') as pool,patch.dict('os.environ',{'HMI_STUDIO_INSTANCE':'right-session'}):
                api=TestClient(module.app)
                denied=api.post('/api/validate',json=project.model_dump(),headers={'X-HMIStudio-Instance':'wrong-session'})
                self.assertEqual(denied.status_code,409)
                stale=api.post('/api/projects/'+project.id+'/exports',json={'expected_revision':project.revision+1})
                self.assertEqual(stale.status_code,409);pool.submit.assert_not_called()
                self.assertFalse((Path(directory)/'jobs').exists())
                valid=api.post('/api/projects/'+project.id+'/exports',json={'expected_revision':project.revision})
                self.assertEqual(valid.status_code,202);self.assertEqual(pool.submit.call_args.args[-1].revision,project.revision)
                # The existing APP's empty-body export call remains compatible.
                self.assertEqual(api.post('/api/projects/'+project.id+'/exports',json={}).status_code,202)


class MCPProtocolTests(unittest.IsolatedAsyncioTestCase):
    async def test_sdk_discovers_typed_tools_and_returns_structured_schema(self):
        from mcp import Client
        from backend.mcp_server import build_server
        async with Client(build_server(HmiClient())) as client:
            listing=await client.list_tools()
            tools = {tool.name: tool for tool in listing.tools}
            self.assertTrue({'hmi_status', 'hmi_list_workspaces', 'hmi_list_projects', 'hmi_get_draft', 'hmi_propose_project'} <= tools.keys())
            self.assertIn('workspace_id', tools['hmi_propose_project'].input_schema['properties'])
            self.assertFalse(tools['hmi_propose_project'].annotations.read_only_hint)
            update = tools['hmi_update_project']
            self.assertFalse(update.annotations.read_only_hint)
            result=await client.call_tool('hmi_get_schema')
            self.assertFalse(result.is_error)
            self.assertIn('pages',result.structured_content['properties'])


    async def test_standalone_tool_catalog_keeps_edits_in_draft(self):
        from mcp import Client
        from backend.mcp_server import build_server
        async with Client(build_server(HmiClient(standalone=True))) as client:
            tools = {tool.name for tool in (await client.list_tools()).tools}
            self.assertIn('hmi_propose_project', tools)
            self.assertNotIn('hmi_update_project', tools)

    async def test_draft_can_be_read_back_whole_or_by_page(self):
        from mcp import Client
        from backend.mcp_server import build_server
        project = pump_project().model_dump(); ident = 32 * 'a'; page = project['pages'][0]
        client = HmiClient()
        draft = {'proposalId': 'p1', 'baseRevision': 3, 'changes': [], 'project': project}
        with patch.object(client, 'request', side_effect=lambda path, *rest: {'draft': draft}):
            async with Client(build_server(client)) as session:
                async def read(**args):
                    return await session.call_tool('hmi_get_draft', {'project_id': ident, **args})
                self.assertNotIn('project', (await read()).structured_content)
                self.assertEqual((await read(include_project=True)).structured_content['project']['pages'][0]['id'], page['id'])
                self.assertEqual((await read(page_id=page['id'])).structured_content['page']['name'], page['name'])
                missing = await read(page_id='none')
                self.assertTrue(missing.is_error)
                self.assertIn(page['id'], str(missing.content))

    async def test_parameter_fields_can_be_looked_up(self):
        from mcp import Client
        from backend import mcp_schemas
        from backend.mcp_server import build_server
        async with Client(build_server(HmiClient())) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            self.assertLessEqual(set(mcp_schemas.PARAMETERS), tools.keys())
            for name in mcp_schemas.PARAMETERS:
                self.assertIn('hmi_get_tool_schema', tools[name].description, name)
                result = await client.call_tool('hmi_get_tool_schema', {'tool_name': name})
                self.assertFalse(result.is_error, str(result.content)[:300])
            unknown = await client.call_tool('hmi_get_tool_schema', {'tool_name': 'hmi_status'})
            self.assertIn('plc_save_vsim', str(unknown.content))

    def test_validation_errors_name_the_field(self):
        from backend.hmi_client import problem_text
        text = problem_text([{'type': 'missing', 'loc': ['body', 'devices', 0, 'name'], 'msg': 'Field required', 'input': {}}])
        self.assertIn('devices', text)
        self.assertIn('name', text)
        self.assertNotIn("{'type'", text)
        self.assertEqual(problem_text([{'path': 'body.name', 'message': 'Input should be a valid string'}]), '参数校验失败。name：应为文本')
        self.assertEqual(problem_text('已有修改'), '已有修改')

    async def test_editor_context_describes_the_selected_controls(self):
        from mcp import Client
        from backend.mcp_server import build_server
        project=pump_project().model_dump();project.update(id=32*'a',revision=4)
        page=project['pages'][0];chosen=page['controls'][0]
        client=HmiClient()
        replies={'/editor-context/latest':{'sessionId':'s1','workspaceId':'local','projectId':32*'a','pageId':page['id'],'selection':[chosen['id'],'gone'],'revision':3},
                 '/projects/'+32*'a':project}
        with patch.object(client,'request',side_effect=lambda path,*rest:replies[path]):
            async with Client(build_server(client)) as session:
                result=(await session.call_tool('hmi_get_editor_context')).structured_content
        self.assertEqual(result['page'],{'id':page['id'],'name':page['name']})
        self.assertEqual([item['id'] for item in result['selection']],[chosen['id']])
        self.assertTrue(result['stale'])
        with patch.object(client,'request',return_value=None):
            async with Client(build_server(client)) as session:
                self.assertFalse((await session.call_tool('hmi_get_editor_context')).structured_content['bound'])


if __name__=='__main__':unittest.main()
