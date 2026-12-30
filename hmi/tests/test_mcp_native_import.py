"""hmi_import_native_project: importing an MCGS or Weintek project file over MCP."""
import tempfile
import unittest
from pathlib import Path


class NativeImportToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_imports_by_file_type_and_summarises(self):
        from mcp import Client
        from backend.mcp_server import build_server
        calls = []

        class Fake:
            standalone, server = True, 'http://127.0.0.1:1'

            def request(self, path, method='GET', body=None, timeout=None):
                calls.append((path, method, body, timeout))
                source = 'weintek-ebpro' if 'weintek' in path else 'mcgs-pro'
                return {'project': {'id': 'a' * 32, 'name': '泵站', 'revision': 1, 'nativeSource': source,
                                    'screen': {'width': 800, 'height': 480},
                                    'pages': [{'id': 'p1', 'name': '主画面', 'controls': [{}, {}]}],
                                    'variables': [{'name': 'Run'}]},
                        'info': {'filename': Path(body['source']).name, 'editable_controls': 2, 'native_controls': 5,
                                 'hidden_controls': 1, 'skipped_pages': ['报警'], 'variables_read': True, 'controls': {}}}

        with tempfile.TemporaryDirectory() as folder:
            mcgs, weintek, other = Path(folder, '泵站.mcp'), Path(folder, 'line.emtp'), Path(folder, 'x.zip')
            for f in (mcgs, weintek, other):
                f.write_bytes(b'x')
            async with Client(build_server(Fake())) as client:
                result = await client.call_tool('hmi_import_native_project', {'file_path': str(mcgs)})
                self.assertFalse(result.is_error, result.content)
                data = result.structured_content
                self.assertEqual(calls[-1][:2], ('/desktop/import-mcgs', 'POST'))
                self.assertEqual(calls[-1][2], {'source': str(mcgs), 'workspaceId': 'local'})
                self.assertEqual(calls[-1][3], 300)
                self.assertEqual((data['project_id'], data['platform'], data['variables']), ('a' * 32, 'mcgs-pro', 1))
                self.assertEqual(data['pages'], [{'id': 'p1', 'name': '主画面', 'controls': 2}])
                self.assertEqual(data['controls']['kept_native'], 5)
                self.assertEqual(data['skipped_pages'], ['报警'])

                result = await client.call_tool('hmi_import_native_project', {'file_path': str(weintek), 'workspace_id': 'w0123456789a'})
                self.assertFalse(result.is_error, result.content)
                self.assertEqual(calls[-1][:3], ('/desktop/import-weintek', 'POST',
                                                 {'source': str(weintek), 'workspaceId': 'w0123456789a', 'mode': 'import'}))

                count = len(calls)
                for bad in (str(other), 'line.emtp', str(Path(folder, 'missing.mcp'))):
                    result = await client.call_tool('hmi_import_native_project', {'file_path': bad})
                    self.assertTrue(result.is_error, bad)
                self.assertEqual(len(calls), count)

    async def test_reads_a_variable_table_in_pages(self):
        from mcp import Client
        from backend.mcp_server import build_server
        calls = []
        rows = [{'name': f'Pump{i}', 'type': 'number', 'initial': 0, 'note': '压力' if i == 3 else '', 'address': f'VW{i * 2}' if i % 2 else '',
                 'plcType': 'Word' if i % 2 else ''} for i in range(5)]

        class Fake:
            standalone, server = True, 'http://127.0.0.1:1'

            def request(self, path, method='GET', body=None, timeout=None):
                calls.append((path, method, body))
                return {'filename': '泵站.mcp', 'variables': rows, 'skipped': [{'name': '存盘组', 'reason': '组对象，没有单独的值'}]}

        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder, '泵站.mcp')
            source.write_bytes(b'x')
            async with Client(build_server(Fake())) as client:
                read = lambda **more: client.call_tool('hmi_read_native_variables', {'file_path': str(source), **more})
                data = (await read(limit=2)).structured_content
                self.assertEqual(calls[-1], ('/desktop/read-mcgs-variables', 'POST', {'source': str(source)}))
                self.assertEqual((data['total'], data['matched'], data['linked'], data['next_offset']), (5, 5, 2, 2))
                self.assertEqual([row['name'] for row in data['variables']], ['Pump0', 'Pump1'])
                self.assertEqual(data['skipped'][0]['name'], '存盘组')
                self.assertIsNone((await read(offset=4)).structured_content['next_offset'])
                self.assertEqual([row['name'] for row in (await read(query='压力')).structured_content['variables']], ['Pump3'])
                self.assertEqual([row['name'] for row in (await read(query='vw2')).structured_content['variables']], ['Pump1'])
                count = len(calls)
                self.assertTrue((await read(limit=501)).is_error)
                self.assertTrue((await client.call_tool('hmi_read_native_variables', {'file_path': str(Path(folder, 'a.emtp'))})).is_error)
                self.assertEqual(len(calls), count)


if __name__ == '__main__':
    unittest.main()
