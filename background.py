"""In-memory background calls. All state belongs to one live connection and event loop."""

import asyncio
import json
import math
import time
import uuid
from dataclasses import dataclass, field

if __package__:
    from .trace_log import redact
else:
    from trace_log import redact


@dataclass
class Job:
    name: str
    args: dict
    timeout: int
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    created: float = field(default_factory=time.time)
    start: float = field(default_factory=time.monotonic)
    end: float | None = None
    status: str = "queued"
    dispatched: bool = False
    message: str = ""
    progress: float | None = None
    payload: dict | None = None
    size: int = 0
    task: asyncio.Task | None = None

    def summary(self):
        return dict(
            id=self.id,
            name=self.name,
            status=self.status,
            message=self.message,
            progress=self.progress,
            created=self.created,
            timeout=self.timeout,
            ms=round(((self.end or time.monotonic()) - self.start) * 1000),
        )


class BackgroundCalls:
    def __init__(self, client):
        self.client = client
        self.jobs = {}
        self.slots = asyncio.Semaphore(3)
        self.timers = {}

    def drop(self, key):
        self.jobs.pop(key, None)
        timer = self.timers.pop(key, None)
        if timer:
            timer.cancel()

    def trim(self):
        size = 0
        for i, job in enumerate(
            sorted(self.jobs.values(), key=lambda j: j.end or math.inf, reverse=True)
        ):
            size += job.size
            if job.end is not None and (i >= 30 or size > 16 * 1024 * 1024):
                self.drop(job.id)

    @property
    def busy(self):
        return any(j.end is None for j in self.jobs.values())

    async def run(self, job):
        try:
            async with self.slots:
                job.status = "running"
                job.dispatched = True

                async def progress(value, total, message):
                    if job.status != "running":
                        return
                    if total and total > 0 and math.isfinite(value / total):
                        job.progress = min(100, max(0, round(100 * value / total, 1)))
                    job.message = self.client.trace.scrub(redact(str(message or "")))[
                        :200
                    ]

                payload = await asyncio.wait_for(
                    self.client.call_tool(
                        job.name, job.args, include_raw=True, on_progress=progress
                    ),
                    job.timeout,
                )
                job.size = len(json.dumps(payload, ensure_ascii=False).encode())
                if job.size > 8 * 1024 * 1024:
                    job.size = 0
                    job.status = "failed"
                    job.message = "响应过大，未保留结果，请缩小返回范围"
                    return
                job.payload = payload
                job.status = "failed" if payload.get("isError") else "completed"
                if job.status == "completed":
                    job.progress = 100
                job.message = ""
        except asyncio.CancelledError:
            job.status = "cancelled"
            job.message = (
                "已停止等待，请核对服务端状态"
                if job.dispatched
                else "已移出队列，未发送请求"
            )
        except asyncio.TimeoutError:
            job.status = "timeout"
            job.message = "等待超时，请确认业务端是否已执行"
        except Exception as exc:
            job.status = "failed"
            job.message = (
                self.client.trace.scrub(redact(str(exc)))[:300] or "后台调用失败"
            )
        finally:
            job.end = time.monotonic()
            job.task = None
            job.args = redact(job.args)
            job.size += len(json.dumps(job.args, ensure_ascii=False).encode())
            self.client.trace.add(
                "background",
                dict(name=job.name, status=job.status, ms=job.summary()["ms"]),
            )
            self.timers[job.id] = asyncio.get_running_loop().call_later(
                900, self.drop, job.id
            )
            self.trim()

    async def execute(self, op, data):
        if op == "job-start":
            name = data.get("name")
            args = data.get("arguments", {})
            timeout = data.get("timeout", 900)
            if (
                not isinstance(name, str)
                or not name
                or len(name) > 256
                or not isinstance(args, dict)
            ):
                raise ValueError("请检查工具名和输入参数")
            if type(timeout) is not int or not 1 <= timeout <= 3600:
                raise ValueError("后台超时范围是 1–3600 秒")
            if len(json.dumps(args, ensure_ascii=False).encode()) > 1024 * 1024:
                raise ValueError("后台调用参数不能超过 1 MiB")
            if sum(j.end is None for j in self.jobs.values()) >= 12:
                raise ValueError("当前连接最多保留 12 个待处理任务")
            job = Job(name, args, timeout)
            self.jobs[job.id] = job
            job.task = asyncio.create_task(self.run(job))
            self.trim()
            await asyncio.sleep(0)
            return dict(job=job.summary())
        if op == "jobs":
            return dict(jobs=[j.summary() for j in reversed(list(self.jobs.values()))])
        if op == "job-clear":
            for j in list(self.jobs.values()):
                if j.end is not None:
                    self.drop(j.id)
            return {}
        job = self.jobs.get(data.get("id"))
        if not job:
            raise ValueError("任务已过期或连接已更换")
        if op == "job-cancel":
            if job.task and job.status != "cancelling":
                job.status = "cancelling"
                job.task.cancel()
                await asyncio.sleep(0)
            return dict(job=job.summary())
        if op == "job-result":
            if job.end is None:
                raise ValueError("任务尚未结束")
            return dict(job=job.summary(), arguments=job.args, result=job.payload)
        raise ValueError("未知任务操作")

    async def close(self):
        running = [j.task for j in self.jobs.values() if j.task]
        for t in running:
            t.cancel()
        await asyncio.gather(*running, return_exceptions=True)
        for key in list(self.jobs):
            self.drop(key)
