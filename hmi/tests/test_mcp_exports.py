"""Source exports and unattended station runs go through one bounded desktop route."""
import unittest

from backend.hmi_client import HmiClient


class RecordingClient(HmiClient):
    def __init__(self):
        super().__init__()
        self.calls = []

    def health(self):
        return {"ok": True}

    def request(self, path, method="GET", body=None, timeout=None):
        self.calls.append((path, method, body, timeout))
        return {"filename": "a.csv", "content": "x" * 70_000, "help": "h", "file": "D:/a.csv"}


class ExportToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_tools_send_checked_requests(self):
        from mcp import Client
        from backend.mcp_server import build_server
        client = RecordingClient()
        ident = "0123456789ab"
        async with Client(build_server(client)) as session:
            tools = {tool.name: tool for tool in (await session.list_tools()).tools}
            for name in ("plc_export_source", "plc_export_blocks", "plc_run_vsim"):
                self.assertFalse(tools[name].annotations.read_only_hint, name)
            result = await session.call_tool("plc_export_source", {"kind": "pid", "ident": ident, "format": "trace_csv"})
            self.assertFalse(result.is_error, result.content)
            self.assertEqual(client.calls[-1][:3], ("/plc/agent-work/export?workspaceId=local", "POST",
                                                    {"kind": "pid-loops", "id": ident, "format": "trace_csv", "save": True}))
            self.assertGreater(client.calls[-1][3], 120)
            self.assertEqual(result.structured_content["content_length"], 70_000)
            self.assertLessEqual(len(result.structured_content["content"]), 60_000)
            await session.call_tool("plc_run_vsim", {"vsim": ident, "max_seconds": 1.5, "with_faults": False})
            self.assertEqual(client.calls[-1][2], {"id": ident, "cycles": 10, "maxMs": 1500, "faults": False, "save": True})
            await session.call_tool("plc_export_blocks", {"names": ["FB_A"], "platform": "tia"})
            self.assertEqual(client.calls[-1][0], "/plc/library/exports")
            count = len(client.calls)
            for name, args in (("plc_export_source", {"kind": "pid", "ident": "../x", "format": "csv"}),
                               ("plc_run_vsim", {"vsim": ident, "max_seconds": 4000}),
                               ("plc_run_vsim", {"vsim": ident, "workspace_id": "../x"})):
                self.assertTrue((await session.call_tool(name, args)).is_error, name)
            self.assertEqual(len(client.calls), count)


if __name__ == "__main__":
    unittest.main()
