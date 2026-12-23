import concurrent.futures
import sys
import time
import unittest
from pathlib import Path

from connections import manager, run_async
from trace_log import redact
from web_server import app


class Tests(unittest.TestCase):
    def setUp(self):
        self.c = app.test_client()
        self.addCleanup(lambda: run_async(manager.shutdown()))

    def connect(self, key="default"):
        data = self.c.post(
            "/api/connect?server=" + key,
            json=dict(
                command=sys.executable,
                args=[str(Path(__file__).with_name("fixture.py")), key],
            ),
        ).json
        self.assertTrue(data["ok"], data)
        self.assertEqual(data["info"]["serverInfo"]["name"], key)

    def test_independent(self):
        self.connect("alpha")
        self.connect("beta")
        self.assertEqual(len(self.c.get("/api/servers").json["servers"]), 2)
        self.c.post("/api/disconnect?server=alpha")
        self.assertFalse(self.c.get("/api/status?server=alpha").json["connected"])
        self.assertTrue(self.c.get("/api/status?server=beta").json["connected"])
        r = self.c.post("/api/call?server=beta", json=dict(name="echo")).json
        self.assertEqual(r["result"]["content"][0]["text"], "beta")

    def test_workbench_scope_and_raw_response(self):
        self.connect()
        scope = self.c.post("/api/tools").json["scope"]
        self.assertTrue(scope)
        call = dict(name="echo", scope=scope)
        result = self.c.post("/api/call", json=call).json
        self.assertNotIn("rawResult", result)
        full = self.c.post("/api/call", json={**call, "raw": True}).json
        self.assertEqual(full["result"], result["result"])
        self.assertEqual(full["rawResult"]["content"][0]["text"], "default")
        self.assertFalse(full["rawResult"]["isError"])
        for change, kind in [
            ({"scope": "expired"}, "connection"),
            ({"arguments": []}, "params"),
        ]:
            err = self.c.post("/api/call", json={**call, **change}).json
            self.assertFalse(err["ok"])
            self.assertEqual(err["kind"], kind)

    def test_protocol(self):
        self.connect()
        self.assertEqual(
            self.c.post("/api/tools").json["tools"][0]["input_schema"]["properties"][
                "n"
            ]["type"],
            "integer",
        )
        for op, args in [
            ("resources", {}),
            ("prompts", {}),
            ("read", dict(uri="file:///example")),
            ("prompt", dict(name="hello")),
        ]:
            r = self.c.post("/api/" + op, json=args).json
            self.assertTrue(r["ok"], r)
        r = self.c.post(
            "/api/call", json=dict(name="fail", arguments=dict(token="private-value"))
        ).json
        self.assertTrue(r["result"]["isError"])
        trace = str(self.c.get("/api/trace").json)
        self.assertIn("tools/call", trace)
        self.assertNotIn("private-value", trace)

    def test_cancel(self):
        self.connect()
        with concurrent.futures.ThreadPoolExecutor() as pool:
            req = pool.submit(
                app.test_client().post,
                "/api/call",
                json=dict(name="wait", id="pending"),
            )
            for _ in range(100):
                if "pending" in manager.items["default"].pending:
                    break
                time.sleep(0.01)
            self.assertTrue(
                self.c.post("/api/cancel", json=dict(id="pending")).json["ok"]
            )
            self.assertIn("取消", req.result(3).json["error"])
            self.assertEqual(req.result().json["kind"], "cancel")
        self.assertTrue(self.c.get("/api/status").json["connected"])

    def test_validation(self):
        self.assertEqual(
            self.c.post(
                "/api/connect", headers={"Origin": "https://example.org"}, json={}
            ).status_code,
            403,
        )
        self.assertFalse(self.c.post("/api/call", json={}).json["ok"])
        self.assertNotIn(
            "private-value",
            str(redact({"headers": {"Authorization": "Bearer private-value"}})),
        )
