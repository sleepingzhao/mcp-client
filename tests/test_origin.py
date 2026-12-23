import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock
from mcp.types import Tool
from mcp_client import McpClient, McpServerConfig


def page(name, origin, cursor):
    return SimpleNamespace(
        tools=[
            Tool(name=name, input_schema={}, _meta={"mcp-generator.dev/origin": origin})
        ],
        next_cursor=cursor,
    )


class Origins(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.client = McpClient(McpServerConfig())
        self.client.session = AsyncMock()

    async def test_origin_and_pagination(self):
        self.client.session.list_tools.side_effect = [
            page("local", {}, "more"),
            page(
                "orders_lookup",
                dict(source="orders", tool="lookup", token="secret"),
                None,
            ),
        ]
        items = await self.client.list_tools()
        self.assertNotIn("origin", items[0])
        self.assertEqual(items[1]["origin"], dict(source="orders", tool="lookup"))
        self.assertEqual(
            self.client.session.list_tools.call_args.kwargs["params"].cursor, "more"
        )

    async def test_bad_cursor(self):
        self.client.session.list_tools.return_value = page("a", None, "again")
        with self.assertRaisesRegex(ValueError, "游标"):
            await self.client.list_tools()
