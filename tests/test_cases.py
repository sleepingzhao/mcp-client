import sys
import tempfile
import unittest
from pathlib import Path
from web_server import app
from connections import manager, run_async


class Cases(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(lambda: app.config.pop("CASE_DB", None))
        app.config["CASE_DB"] = str(Path(temp.name) / "test.sqlite3")
        self.c = app.test_client()
        self.addCleanup(lambda: run_async(manager.shutdown()))
        self.row = dict(
            suite="orders",
            title="one",
            name="echo",
            args=dict(n=1),
            result={"token": "private"},
            failed=False,
        )
        self.connect("A")
        self.headers = {"X-MCP-Scope": self.listing()["scope"]}

    def connect(self, key):
        data = self.c.post(
            "/api/connect",
            json=dict(
                command=sys.executable,
                args=[str(Path(__file__).with_name("fixture.py")), key],
            ),
        ).json
        self.assertTrue(data["ok"], data)

    def listing(self):
        return self.c.get("/api/cases").json

    def save(self, *rows):
        return self.c.post(
            "/api/cases", json=dict(cases=list(rows)), headers=self.headers
        )

    def test_reconnect_and_delete(self):
        self.assertEqual(self.save(self.row).status_code, 200)
        self.connect("A")
        cases = self.listing()["cases"]
        self.assertEqual(cases[0]["result"]["token"], "***")
        self.c.delete("/api/cases", headers=self.headers, json={"id": cases[0]["id"]})
        self.assertFalse(self.listing()["cases"])

    def test_scope_guard(self):
        self.save(self.row)
        self.connect("B")
        self.assertFalse(self.listing()["cases"])
        self.assertEqual(self.save(self.row).status_code, 409)
        result = self.c.post(
            "/api/call", json={"name": "echo", "scope": self.headers["X-MCP-Scope"]}
        )
        self.assertIn("变化", result.json["error"])

    def test_atomic_import(self):
        self.assertEqual(self.save(self.row, self.row).status_code, 400)
        self.assertFalse(self.listing()["cases"])

    def test_no_replay_secrets(self):
        self.assertEqual(
            self.save(dict(self.row, args=dict(password="private"))).status_code, 400
        )
        self.assertFalse(self.listing()["cases"])
