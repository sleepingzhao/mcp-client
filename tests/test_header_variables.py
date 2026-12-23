import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from mcp_client import McpServerConfig
from trace_log import Trace
from web_server import app


class HeaderTests(unittest.TestCase):
    def test_explicit_only(self):
        template = {
            "Authorization": "Bearer ${ENV:TOKEN}",
            "X-Site": "${ENV:SITE}/${ENV:SITE}",
        }
        cfg = McpServerConfig(headers=template, header_values={"SITE": "test"})
        with (
            patch.dict(os.environ, TOKEN="private-host-value"),
            self.assertRaisesRegex(ValueError, "TOKEN"),
        ):
            cfg.resolved_headers()
        cfg.header_values["TOKEN"] = "sample-value"
        self.assertEqual(
            cfg.resolved_headers(),
            {"Authorization": "Bearer sample-value", "X-Site": "test/test"},
        )
        self.assertEqual(template["Authorization"], "Bearer ${ENV:TOKEN}")
        self.assertNotIn("sample-value", repr(cfg))
        trace = Trace(cfg)
        trace.add("stderr", "message sample-value")
        self.assertNotIn("sample-value", str(trace.snapshot()))

    def test_no_persistence(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "settings.json"
            with patch("web_server.CONFIG_FILE", str(path)):
                client = app.test_client()
                config = {
                    "url": "https://example.org",
                    "headers": {"X-Key": "${ENV:KEY}"},
                    "header_values": {"KEY": "private-value"},
                }
                self.assertTrue(
                    client.post(
                        "/api/profiles", json={"name": "demo", "config": config}
                    ).json["ok"]
                )
                self.assertNotIn("private-value", path.read_text())
                self.assertIn("${ENV:KEY}", path.read_text())
                for vals in ({}, {"KEY": "bad\r\nvalue"}, {"KEY": 1}):
                    bad = client.post(
                        "/api/connect", json={**config, "header_values": vals}
                    )
                    self.assertEqual(bad.status_code, 400)
                    self.assertNotIn("bad", bad.json["error"])
