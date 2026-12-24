"""
MCP CLI: 交互式 + 命令行参数两种方式。

用法示例:

    # 交互式
    python cli.py --command npx -- -y @modelcontextprotocol/server-filesystem .
    python cli.py --url https://example.com/mcp --transport streamable_http

    # 命令行直接调用 (注意: --list/--call 是本脚本参数, 必须放在 -- 之前)
    python cli.py --list --command python -- run_server.py
    python cli.py --call my_tool --args-json '{"k": 1}' --command python -- run_server.py

说明: 命令后面用 "--" 分隔 MCP server 的启动参数; --list/--call/--args-json 是本脚本参数, 要写在 "--" 之前。
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

import anyio

if __package__:
    from .mcp_client import McpClient, McpServerConfig, parse_args_json
else:
    from mcp_client import McpClient, McpServerConfig, parse_args_json


def build_config(args: argparse.Namespace) -> McpServerConfig:
    # argparse.REMAINDER 会把 `--` 分隔符本身也收进 args.args, 需剥掉再传给 server
    server_args = args.args[1:] if args.args and args.args[0] == "--" else args.args
    if args.command:
        return McpServerConfig(
            command=args.command, args=server_args, env=dict(args.env or [])
        )
    if args.url:
        return McpServerConfig(
            url=args.url, transport=args.transport, headers=dict(args.headers or [])
        )
    raise SystemExit("错误: 必须提供 --command 或 --url. 详见 --help")


async def interactive(client: McpClient) -> int:
    print("已连接 MCP。输入 help 查看帮助, 输入 quit 退出。\n")
    while True:
        try:
            line = input("mcp> ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if not line:
            continue
        parts = line.split(maxsplit=1)
        cmd = parts[0].lower()

        if cmd in ("quit", "exit", "q"):
            break
        elif cmd in ("help", "?"):
            print("命令:")
            print("  tools / list          列出所有 tools")
            print("  call <name> [json]    执行 tool, 参数为 JSON 或 key=value")
            print("  desc <name>           查看单个 tool 的说明")
            print("  quit                  退出")
        elif cmd in ("tools", "list"):
            tools = await client.list_tools()
            if not tools:
                print("没有发现任何 tools")
            else:
                print(f"共 {len(tools)} 个 tools:")
                for t in tools:
                    print(
                        f"  - {t['name']}: {(t['description'] or '').splitlines()[0] if t['description'] else '(无描述)'}"
                    )
        elif cmd == "desc":
            if len(parts) < 2:
                print("用法: desc <name>")
                continue
            tools = await client.list_tools()
            found = next((t for t in tools if t["name"] == parts[1]), None)
            if not found:
                print(f"未找到 tool: {parts[1]}")
            else:
                print(client.describe_tool(found))
        elif cmd == "call":
            if len(parts) < 2:
                print("用法: call <name> [json 参数]")
                continue
            rest = parts[1].split(maxsplit=1)
            name = rest[0]
            args_json = rest[1] if len(rest) > 1 else None
            try:
                arguments = parse_args_json(args_json or "")
            except ValueError as e:
                print(f"参数解析失败: {e}")
                continue
            try:
                result = await client.call_tool(name, arguments)
            except Exception as e:  # noqa: BLE001
                print(f"执行失败: {e}")
                continue
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            print(f"未知命令: {cmd}, 输入 help 查看帮助")
    return 0


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def arguments(argv):
    parser = Parser(
        allow_abbrev=False,
        description="MCP 客户端: 连接 MCP server, 解析并执行 tools",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    # 连接配置
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument(
        "--command", help="stdio: MCP server 启动命令 (如 npx/uvx/python)"
    )
    source.add_argument("--url", help="HTTP/SSE: MCP endpoint URL")
    parser.add_argument(
        "--transport",
        default="streamable_http",
        choices=["streamable_http", "sse"],
        help="--url 的连接类型",
    )
    parser.add_argument(
        "--env",
        action="append",
        nargs=2,
        metavar=("KEY", "VALUE"),
        help="stdio 环境变量, 可多次使用",
    )
    parser.add_argument(
        "--header",
        action="append",
        nargs=2,
        metavar=("KEY", "VALUE"),
        dest="headers",
        help="HTTP 请求头, 可多次使用",
    )
    # 动作
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--list", action="store_true", help="列出所有 tools 后退出")
    action.add_argument("--call", metavar="NAME", help="执行指定 tool 后退出")
    parser.add_argument(
        "--json", action="store_true", help="输出一条机器可读的 JSON 结果"
    )
    parser.add_argument(
        "--timeout", type=int, help="一次性操作总超时秒数，含连接，默认 60"
    )
    data = parser.add_mutually_exclusive_group()
    data.add_argument(
        "--args-json", metavar="JSON", help="调用参数，- 表示从标准输入读取"
    )
    data.add_argument("--args-file", type=Path, help="从 UTF-8 JSON 文件读取参数")
    # MCP server 启动参数 (跟在 -- 之后)
    parser.add_argument(
        "args", nargs=argparse.REMAINDER, help="-- 之后的 MCP server 启动参数"
    )

    args = parser.parse_args(argv)
    if not (args.command or args.url):
        parser.error("请指定非空的 --command 或 --url")
    if args.call is not None and not args.call.strip():
        parser.error("工具名不能为空")
    if not args.list and not args.call and (args.json or args.timeout is not None):
        parser.error("--json 和 --timeout 需要 --list 或 --call")
    if args.timeout is not None and not 1 <= args.timeout <= 3600:
        parser.error("--timeout 范围为 1–3600 秒")
    if not args.call and (args.args_file or args.args_json is not None):
        parser.error("调用参数仅用于 --call")
    if args.url and (args.env or args.args) or args.command and args.headers:
        parser.error("--env 和启动参数仅适用于 stdio，--header 仅适用于远程连接")
    return args


def read_arguments(args):
    if args.args_file:
        raw = args.args_file.read_text(encoding="utf-8-sig")
    elif args.args_json == "-":
        raw = sys.stdin.buffer.read().decode("utf-8-sig")
    elif args.args_json is None:
        return {}
    elif not args.json:
        return parse_args_json(args.args_json)
    else:
        raw = args.args_json
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("调用参数必须是 JSON 对象")
    json.dumps(data, allow_nan=False)
    return data


async def session(args, params):
    client = McpClient(build_config(args))
    try:
        await client.connect()
        if args.list:
            tools = await client.list_tools()
            if args.json:
                return {"ok": True, "tools": tools}
            print(f"共 {len(tools)} 个 tools:\n" if tools else "没有发现任何 tools")
            for tool in tools:
                print(client.describe_tool(tool), end="\n\n")
            return None
        if args.call:
            result = await client.call_tool(args.call, params)
            return {"ok": not result["isError"], "result": result}
        await interactive(client)
        return None
    finally:
        await client.close()


async def main(args, params):
    if not args.call and not args.list:
        return await session(args, params)
    with anyio.fail_after(args.timeout or 60):
        return await session(args, params)


def run(argv=None) -> int:
    if argv is None and hasattr(sys.stdout, "reconfigure") and not sys.stdout.isatty():
        # Keep piped output UTF-8 even on systems with a different console code page.
        sys.stdout.reconfigure(encoding="utf-8")
    argv = sys.argv[1:] if argv is None else argv
    flags = argv[: argv.index("--")] if "--" in argv else argv
    try:
        args = arguments(argv)
        params = read_arguments(args)
    except (ValueError, OSError, RecursionError) as exc:
        report = {"ok": False, "error": str(exc)}
        code = 2
    else:
        try:
            report = asyncio.run(main(args, params))
            if report is None:
                return 0
            code = 0 if report["ok"] else 1
        except KeyboardInterrupt:
            return 130
        except TimeoutError:
            report = {"ok": False, "error": "等待超时，请核对服务端状态后再重试"}
            code = 1
        except Exception as exc:
            report = {
                "ok": False,
                "error": f"连接或调用失败 ({type(exc).__name__})，请检查服务和传输配置",
            }
            code = 1
    if "--json" in flags:
        print(json.dumps(report, ensure_ascii=False))
    elif "error" in report:
        print(report["error"], file=sys.stderr)
    else:
        print(json.dumps(report["result"], ensure_ascii=False, indent=2))
    return code


if __name__ == "__main__":
    sys.exit(run())
