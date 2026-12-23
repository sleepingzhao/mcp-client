"""One event loop, one SDK context owner per transport."""

import asyncio
import atexit
import hashlib
import json
import threading
import time

from flask import Blueprint, current_app, g, request

if __package__:
    from .background import BackgroundCalls
    from .case_store import case_storage
    from .mcp_client import McpClient
    from .trace_log import Trace, redact
else:
    from background import BackgroundCalls
    from case_store import case_storage
    from mcp_client import McpClient
    from trace_log import Trace, redact

api = Blueprint("connections", __name__)
_loop = None
_lock = threading.Lock()


def run_async(coro):
    global _loop
    with _lock:
        if _loop is None:
            _loop = asyncio.new_event_loop()
            threading.Thread(target=_loop.run_forever, daemon=True).start()
    return asyncio.run_coroutine_threadsafe(coro, _loop).result()


class Connection:
    def __init__(self, config, identity=None):
        target = identity or [config.command, config.args, config.url, config.transport]
        self.scope = hashlib.sha256(
            json.dumps(target, sort_keys=True).encode()
        ).hexdigest()
        self.trace = Trace(config)
        self.client = McpClient(config, self.trace)
        self.ready = asyncio.Event()
        self.stop = asyncio.Event()
        self.error = ""
        self.pending = {}
        self.background = BackgroundCalls(self.client)
        self.task = asyncio.create_task(self.own())

    async def own(self):
        try:
            try:
                await self.client.connect()
                self.ready.set()
                await self.stop.wait()
            finally:
                await self.background.close()
                await self.client.close()
        except (Exception, asyncio.CancelledError) as exc:
            self.error = self.trace.scrub(redact(str(exc) or "连接中断"))
        finally:
            self.ready.set()

    async def close(self):
        for task in list(self.pending.values()):
            task.cancel()
        await self.background.close()
        if not self.ready.is_set():
            self.task.cancel()
        self.stop.set()
        await asyncio.gather(self.task, return_exceptions=True)


class ConnectionManager:
    def __init__(self):
        self.items = {}
        self.lock = asyncio.Lock()

    async def connect(self, key, config, identity=None):
        async with self.lock:
            await self.remove(key)
            if len(self.items) >= 16:
                raise ValueError("最多 16 个连接")
            c = self.items[key] = Connection(config, identity)
        try:
            await asyncio.wait_for(c.ready.wait(), 20)
        except asyncio.TimeoutError:
            await c.close()
            raise ValueError("连接超时")
        if c.task.done() or c.stop.is_set():
            raise ValueError(c.error or "连接中断")
        return c.client.info

    async def remove(self, key):
        c = self.items.pop(key, None)
        if c:
            await c.close()

    async def disconnect(self, key):
        async with self.lock:
            await self.remove(key)

    async def shutdown(self):
        await asyncio.gather(*(self.remove(k) for k in list(self.items)))

    async def execute(self, key, op, data):
        c = self.items.get(key)
        if op == "trace":
            return dict(rows=c.trace.snapshot() if c else [])
        if op == "status":
            alive = bool(
                c
                and not c.task.done()
                and (c.pending or c.background.busy or await c.client.ping(3))
            )
            return dict(
                connected=alive,
                info=c.client.info if alive else {},
                error=c.error if c else "",
            )
        if not c or c.task.done() or not c.client.session:
            raise ValueError("未连接")
        if op == "cancel":
            task = c.pending.get(data.get("id"))
            if not task:
                raise ValueError("请求已结束")
            task.cancel()
            return {}
        if data.get("scope") and data["scope"] != c.scope:
            raise ValueError("目标服务已变化，请重新加载")
        if op == "jobs" or op.startswith("job-"):
            return dict(scope=c.scope, **await c.background.execute(op, data))
        args = data.get("arguments", {})
        if not isinstance(args, dict):
            raise ValueError("arguments 必须是对象")
        client = c.client
        sid = data.get("id") or str(id(data))
        if sid in c.pending:
            raise ValueError("重复请求")

        async def invoke():
            if op == "tools":
                return dict(scope=c.scope, tools=await client.list_tools())
            if op == "call":
                if not data.get("name"):
                    raise ValueError("缺少工具名")
                result = await client.call_tool(
                    data["name"], args, include_raw=data.get("raw") is True
                )
                if "rawResult" in result:
                    raw = result.pop("rawResult")
                    return dict(scope=c.scope, result=result, rawResult=raw)
                return dict(scope=c.scope, result=result)
            actions = {
                "resources": lambda: client.session.list_resources(),
                "read": lambda: client.session.read_resource(data["uri"]),
                "prompts": lambda: client.session.list_prompts(),
                "prompt": lambda: client.session.get_prompt(data["name"], args),
            }
            return dict(
                result=(await actions[op]()).model_dump(
                    mode="json", by_alias=True, exclude_none=True
                )
            )

        task = c.pending[sid] = asyncio.create_task(invoke())
        start = time.monotonic()
        try:
            return await asyncio.wait_for(task, 60)
        except asyncio.CancelledError:
            raise ValueError("已取消等待，服务端可能仍在执行")
        except asyncio.TimeoutError:
            raise ValueError("请求超时")
        finally:
            c.pending.pop(sid, None)
            c.trace.add(op, dict(ms=round((time.monotonic() - start) * 1000)))


manager = ConnectionManager()


def current_manager():
    # The nested client blueprint explicitly selects its pool. Host-level
    # /api routes use the temporary preview pool instead.
    return getattr(g, "client_pool", current_app.extensions.get("mcp_preview", manager))


def cleanup(pool):
    if _loop and _loop.is_running():
        run_async(pool.shutdown())


atexit.register(cleanup, manager)


@api.route("/api/<op>", methods=["GET", "POST"])
def operation(op):
    key = request.args.get("server", "default")
    try:
        if op not in (
            "status",
            "trace",
            "tools",
            "call",
            "cancel",
            "job-start",
            "jobs",
            "job-cancel",
            "job-clear",
            "job-result",
            "resources",
            "read",
            "prompts",
            "prompt",
        ):
            return dict(ok=False, error="未知操作"), 404
        if request.method == "GET" and op not in ("status", "trace"):
            return dict(ok=False, error="需要 POST"), 405
        data = request.get_json(silent=True)
        if data is None and not request.data:
            data = {}
        if not isinstance(data, dict):
            raise ValueError("需要 JSON 对象")
        return dict(ok=True, **run_async(current_manager().execute(key, op, data)))
    except Exception as e:
        message = redact(str(e)) or "请求未完成"
        if isinstance(e, (ConnectionError, TimeoutError)) or message in (
            "未连接",
            "目标服务已变化，请重新加载",
            "请求超时",
        ):
            kind = "connection"
        elif message.startswith("已取消"):
            kind = "cancel"
        elif message in ("缺少工具名", "arguments 必须是对象", "需要 JSON 对象"):
            kind = "params"
        else:
            kind = "protocol"
        return dict(ok=False, error=message, kind=kind), 400


@api.route("/api/cases", methods=["GET", "POST", "DELETE"])
def cases():
    key = request.args.get("server", "default")
    current = current_manager().items.get(key)
    if not current or current.task.done() or not current.ready.is_set():
        return dict(ok=False, error="请先连接服务"), 400
    try:
        if (
            request.method != "GET"
            and request.headers.get("X-MCP-Scope") != current.scope
        ):
            return dict(ok=False, error="连接已切换，请重新打开用例库"), 409
        return dict(
            scope=current.scope, **case_storage(json.dumps([key, current.scope]))
        )
    except (ValueError, TypeError, KeyError) as exc:
        return dict(ok=False, error=str(exc)), 400
