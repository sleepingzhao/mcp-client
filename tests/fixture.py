"""Tiny MCP peer to exercise stdio with both compatible SDK releases."""

import json
import sys

for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    method = msg["method"]
    params = msg.get("params", {})
    result = {}
    if method == "initialize":
        result = dict(
            protocolVersion="2025-06-18",
            capabilities=dict(tools={}, resources={}, prompts={}),
            serverInfo=dict(name=sys.argv[1], version="1"),
        )
    if method == "tools/list":
        result = dict(
            tools=[
                dict(
                    name="echo",
                    inputSchema=dict(
                        type="object", properties=dict(n=dict(type="integer"))
                    ),
                )
            ]
        )
    if method == "tools/call":
        if params["name"] == "wait":
            continue
        result = dict(
            content=[dict(type="text", text=sys.argv[1])],
            isError=params["name"] == "fail",
        )
    if method == "resources/list":
        result = dict(resources=[dict(name="file", uri="file:///example")])
    if method == "resources/read":
        result = dict(contents=[dict(uri="file:///example", text="content")])
    if method == "prompts/list":
        result = dict(prompts=[dict(name="hello")])
    if method == "prompts/get":
        result = dict(
            messages=[dict(role="user", content=dict(type="text", text="Hi"))]
        )
    print(json.dumps(dict(jsonrpc="2.0", id=msg["id"], result=result)), flush=True)
