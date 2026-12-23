"""Bounded, in-memory protocol diagnostics."""

import json
import re
import time
from collections import deque
from threading import Lock

SECRET = re.compile(
    r"authorization|cookie|password|passwd|secret|token|api[-_]?key|credential", re.I
)
PAIR = re.compile(
    r'(?i)(bearer\s+|(?:authorization|cookie|password|passwd|secret|token|api[-_]?key|credential)["\x27]*\s*[:=]\s*)[^\r\n,;&]+'
)


def redact(value):
    if isinstance(value, dict):
        return {k: "***" if SECRET.search(k) else redact(v) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v) for v in value]
    if isinstance(value, str):
        return PAIR.sub(r"\1***", value)
    return value


class Trace:
    def __init__(self, config):
        self.rows = deque(maxlen=150)
        self.lock = Lock()
        self.secrets = [
            s
            for s in [
                *config.headers.values(),
                *config.env.values(),
                *config.header_values.values(),
            ]
            if isinstance(s, str) and s
        ]

    def scrub(self, text):
        for secret in self.secrets:
            text = text.replace(secret, "***")
        return text

    def add(self, direction, message):
        if hasattr(message, "message"):
            message = message.message.model_dump(
                mode="json", by_alias=True, exclude_none=True
            )
        line = self.scrub(json.dumps(redact(message), ensure_ascii=False, default=str))
        for secret in self.secrets:
            line = line.replace(json.dumps(secret, ensure_ascii=False)[1:-1], "***")
        with self.lock:
            self.rows.append(
                dict(time=time.time(), direction=direction, message=line[:8192])
            )

    def snapshot(self):
        with self.lock:
            return list(self.rows)


class Tap:
    def __init__(self, stream, trace):
        self.stream, self.trace = stream, trace

    def __getattr__(self, name):
        return getattr(self.stream, name)

    async def __aenter__(self):
        await self.stream.__aenter__()
        return self

    async def __aexit__(self, *args):
        return await self.stream.__aexit__(*args)

    async def send(self, msg):
        self.trace.add("→", msg)
        await self.stream.send(msg)

    def __aiter__(self):
        return self

    async def __anext__(self):
        msg = await self.stream.__anext__()
        self.trace.add("←", msg)
        return msg

    async def receive(self):
        msg = await self.stream.receive()
        self.trace.add("←", msg)
        return msg
