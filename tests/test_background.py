import asyncio
import time
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from background import BackgroundCalls
from connections import manager, run_async
from web_server import app


class Queue(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.gate = asyncio.Event()

        async def call(name, args, include_raw, on_progress):
            await on_progress(1, 4, "bearer example-secret")
            await self.gate.wait()
            return {"isError": False, "content": []}

        self.client = SimpleNamespace(
            trace=SimpleNamespace(add=Mock(), scrub=lambda s: s),
            call_tool=AsyncMock(side_effect=call),
        )
        self.queue = BackgroundCalls(self.client)
        self.addAsyncCleanup(self.queue.close)

    async def test_limits_and_cancellation(self):
        for i in range(12):
            await self.queue.execute("job-start", dict(name=str(i)))
        with self.assertRaises(ValueError):
            await self.queue.execute("job-start", dict(name="too many"))
        jobs = list(self.queue.jobs.values())
        self.assertEqual([j.status for j in jobs], ["running"] * 3 + ["queued"] * 9)
        self.assertEqual(jobs[0].progress, 25)
        self.assertNotIn("example-secret", jobs[0].message)
        await self.queue.execute("job-cancel", dict(id=jobs[-1].id))
        self.assertIn("未发送", jobs[-1].message)
        self.gate.set()
        await asyncio.gather(*(j.task for j in jobs if j.task))
        self.assertEqual(self.client.call_tool.await_count, 11)
        self.assertFalse(self.queue.busy)
        await self.queue.execute("job-clear", {})
        self.assertFalse(self.queue.jobs)
        self.assertFalse(self.queue.timers)

    async def test_timeout(self):
        self.client.call_tool.side_effect = asyncio.TimeoutError()
        reply = await self.queue.execute("job-start", dict(name="slow"))
        job = self.queue.jobs[reply["job"]["id"]]
        if job.task is not None:
            await job.task
        self.assertEqual(job.status, "timeout")
        self.assertIsNone(job.payload)


class BackgroundAPI(unittest.TestCase):
    def setUp(self):
        self.c = app.test_client()
        self.addCleanup(lambda: run_async(manager.shutdown()))
        for name in ("one", "two"):
            cfg = dict(
                command=sys.executable,
                args=[str(Path(__file__).with_name("fixture.py")), name],
            )
            self.assertTrue(
                self.c.post("/api/connect?server=" + name, json=cfg).json["ok"]
            )

    def post(self, op, server="one", **data):
        return self.c.post("/api/" + op + "?server=" + server, json=data).json

    def test_results_are_scoped(self):
        scope = self.post("tools")["scope"]
        reply = self.post(
            "job-start", name="echo", scope=scope, arguments=dict(token="sensitive")
        )
        key = reply["job"]["id"]
        for _ in range(100):
            row = self.post("job-result", id=key)
            if row["ok"]:
                break
            time.sleep(0.02)
        self.assertEqual(row["result"]["content"][0]["text"], "one")
        self.assertEqual(row["arguments"], dict(token="***"))
        self.assertNotIn("result", self.post("jobs")["jobs"][0])
        self.assertFalse(self.post("job-result", server="two", id=key)["ok"])
        self.assertFalse(self.post("job-start", name="echo", scope="expired")["ok"])
        self.assertFalse(self.post("job-start", name="echo", timeout=0)["ok"])
        self.post("job-clear")
        self.assertFalse(self.post("job-result", id=key)["ok"])

    def test_cancel_and_disconnect(self):
        key = self.post("job-start", name="wait")["job"]["id"]
        self.assertTrue(self.post("call", name="echo")["ok"])
        self.post("job-cancel", id=key)
        for _ in range(100):
            if self.post("jobs")["jobs"][0]["status"] == "cancelled":
                break
            time.sleep(0.02)
        self.assertEqual(self.post("job-result", id=key)["job"]["status"], "cancelled")
        self.post("job-start", name="wait")
        queue = manager.items["one"].background
        self.post("disconnect")
        self.assertFalse(queue.jobs)
        self.assertFalse(queue.timers)
