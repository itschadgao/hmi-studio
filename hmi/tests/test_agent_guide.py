"""The operating guide must match the tools that really exist."""
import re
import unittest

from mcp import Client

from backend import agent_guide
from backend.hmi_client import HmiClient
from backend.mcp_server import INSTRUCTIONS, build_server

TOOL = re.compile(r"\b(?:hmi|plc)_[a-z_]+\b")


class AgentGuideTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.server = build_server(HmiClient(standalone=True))
        async with Client(self.server) as client:
            self.tools = {tool.name: tool for tool in (await client.list_tools()).tools}
        self.arguments = {name for tool in self.tools.values() for name in tool.input_schema.get("properties", {})}

    async def guide(self, **arguments):
        async with Client(self.server) as client:
            return await client.call_tool("hmi_automation_guide", arguments)

    async def test_every_tool_named_in_the_guide_exists(self):
        texts = [INSTRUCTIONS, *agent_guide.RULES, agent_guide.PROJECT_TEXT,
                 *(row["guide"] + row["when"] for row in agent_guide.topics().values())]
        named = {name for text in texts for name in TOOL.findall(text)}
        self.assertGreater(len(named), 70)
        self.assertEqual(named - set(self.tools) - self.arguments, set())

    async def test_arguments_named_in_the_guide_exist(self):
        known = self.arguments
        text = "\n".join(row["guide"] for row in agent_guide.topics().values())
        self.assertEqual({name for name in re.findall(r"`([a-z_]+)=[^`]*`", text)} - known, {"bound", "scope"})  # Two results.
        self.assertEqual(set(re.findall(r"传 `([a-z_]+)`", text)) - known, set())

    async def test_topics_are_read_one_at_a_time(self):
        overview = (await self.guide()).structured_content
        self.assertNotIn("tools", overview)
        idents = [row["topic"] for row in overview["topics"]]
        self.assertEqual(idents[0], "start")
        for ident in idents:
            row = (await self.guide(topic=ident)).structured_content
            self.assertTrue(row["title"] and row["when"] and len(row["guide"]) > 100, ident)
            self.assertLess(len(row["guide"]), 2500, ident)
            self.assertIn(ident + "（", INSTRUCTIONS)
        wrong = await self.guide(topic="nothing")
        self.assertTrue(wrong.is_error)
        self.assertIn("station", wrong.content[0].text)

    def test_instructions_are_not_cut_off_by_clients(self):
        self.assertLess(len(INSTRUCTIONS), 1500)


if __name__ == "__main__":
    unittest.main()
