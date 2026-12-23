"""
MCP Web 服务器: 通过 Flask 暴露 REST API 和前端页面。

API:
    GET  /                  前端页面 (static/index.html)
    GET  /api/status        连接状态
    POST /api/connect       建立 MCP 连接 (JSON: 同 McpServerConfig)
    POST /api/tools         列出所有 tools
    POST /api/call          执行 tool (JSON: {"name":..., "arguments": {...}})

运行:
    python web_server.py --command npx -- -y @modelcontextprotocol/server-filesystem .
    python web_server.py --url http://localhost:8080/mcp --transport streamable_http

连接配置可通过命令行在启动时指定 (启动即连接), 也可启动后通过 POST /api/connect 动态配置。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import webbrowser
from pathlib import Path
from typing import Optional

from flask import (
    Blueprint,
    Flask,
    current_app,
    g,
    jsonify,
    request,
    send_from_directory,
)

if __package__:
    from .connections import api, current_manager, manager, run_async
    from .mcp_client import McpServerConfig
else:
    from connections import api, current_manager, manager, run_async
    from mcp_client import McpServerConfig


def _frozen_base_dir() -> str:
    """打包成 exe 后 (sys.frozen), 返回 exe 所在目录 (用于存放用户配置)。"""
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))


def _static_dir() -> str:
    """静态资源目录: 打包后位于 PyInstaller 的解压目录 (sys._MEIPASS)。"""
    if getattr(sys, "frozen", False):
        return os.path.join(getattr(sys, "_MEIPASS"), "static")
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")


pages = Blueprint(
    "mcp_client", __name__, static_folder=_static_dir(), static_url_path="/static"
)
pages.register_blueprint(api)
# 保存的连接配置 (含 headers 等凭据), 下次打开页面自动加载
# 打包后存到 exe 所在目录, 便于用户持久化配置
CONFIG_FILE = os.path.join(_frozen_base_dir(), "saved_config.json")


@pages.after_request
def prevent_cache(response):
    if "/api/" in request.path:
        response.headers["Cache-Control"] = "no-store"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    return response


@pages.before_request
def select_workspace():
    if "mcp_client" in current_app.extensions:
        g.client_pool = current_app.extensions["mcp_client"]
    if "CLIENT_DATA_DIR" in current_app.config:
        g.client_data_dir = Path(current_app.config["CLIENT_DATA_DIR"])


@pages.before_request
def csrf_protect():
    """对状态修改请求做 CSRF 防护: 校验 Origin/Referer 来自本机。

    跨站请求 (恶意网页) 必然携带 Origin/Referer, 且与本机 host 不同;
    而 curl 等非浏览器客户端不带这两个头, 直接放行。
    """
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return None
    origin = request.headers.get("Origin")
    referer = request.headers.get("Referer")
    if origin is None and referer is None:
        return None
    allowed = (f"http://{request.host}", f"https://{request.host}")
    if origin and origin not in allowed:
        return jsonify({"ok": False, "error": "跨站请求被拒绝 (CSRF)"}), 403
    if referer and not any(referer.startswith(prefix + "/") for prefix in allowed):
        return jsonify({"ok": False, "error": "跨站请求被拒绝 (CSRF)"}), 403
    return None


@pages.route("/")
def index():
    return send_from_directory(pages.static_folder, "index.html")


@pages.get("/api/current-config")
def current_config():
    c = current_manager().items.get(request.args.get("server", "default"))
    if not c:
        return dict(ok=False)
    cfg = c.client.config
    return dict(
        ok=True,
        config=dict(
            mode="stdio" if cfg.command else "http",
            command=cfg.command,
            args=cfg.args,
            url=cfg.url,
            headers=cfg.headers,
            transport=cfg.transport,
        ),
    )


@pages.get("/api/servers")
def servers():
    return dict(
        ok=True,
        servers=[
            dict(name=k, connected=not v.task.done(), error=v.error)
            for k, v in current_manager().items.copy().items()
        ],
    )


@pages.post("/api/disconnect")
def disconnect():
    run_async(current_manager().disconnect(request.args.get("server", "default")))
    return dict(ok=True)


def _profile_file():
    if hasattr(g, "client_data_dir"):
        return g.client_data_dir / "saved_config.json"
    return Path(CONFIG_FILE)


def _load_profiles() -> dict:
    """读取配置存储, 兼容旧版单配置格式。返回 {active, profiles:{name: config}}。"""
    if not _profile_file().exists():
        return {"active": None, "profiles": {}}
    try:
        with open(_profile_file(), "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:  # noqa: BLE001
        return {"active": None, "profiles": {}}
    # 新版: {"active": ..., "profiles": {...}}
    if isinstance(data, dict) and "profiles" in data:
        return {
            "active": data.get("active"),
            "profiles": data.get("profiles") or {},
        }
    # 旧版: 直接是单个 config 对象, 迁移为 "default" profile
    return {"active": "default", "profiles": {"default": data}}


def _save_profiles(active: Optional[str], profiles: dict) -> None:
    path = _profile_file()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(
            {"active": active, "profiles": profiles}, f, ensure_ascii=False, indent=2
        )


@pages.get("/api/profiles")
def get_profiles():
    """返回所有已保存的 profile 及当前激活项。"""
    try:
        store = _load_profiles()
        return jsonify(
            {"ok": True, "active": store["active"], "profiles": store["profiles"]}
        )
    except Exception as e:  # noqa: BLE001
        return jsonify({"ok": False, "error": str(e)})


@pages.post("/api/profiles")
def save_profile():
    """保存/更新一个 profile 并设为激活项。body: {name, config}。"""
    data = request.get_json(force=True) or {}
    name = (data.get("name") or "").strip()
    config = data.get("config")
    if not name:
        return jsonify({"ok": False, "error": "缺少 profile 名称"}), 400
    if not isinstance(config, dict):
        return jsonify({"ok": False, "error": "config 必须是对象"}), 400
    try:
        store = _load_profiles()
        config.pop("header_values", None)
        store["profiles"][name] = config
        _save_profiles(name, store["profiles"])
        return jsonify({"ok": True})
    except Exception as e:  # noqa: BLE001
        return jsonify({"ok": False, "error": str(e)}), 500


@pages.delete("/api/profiles/<name>")
def delete_profile(name: str):
    """删除指定 profile, 替补为删除项的下一个 (否则前一个)。"""
    try:
        store = _load_profiles()
        profiles = store["profiles"]
        if name not in profiles:
            return jsonify({"ok": False, "error": f"profile '{name}' 不存在"}), 404
        keys = list(profiles.keys())
        idx = keys.index(name)
        del profiles[name]
        active = store["active"]
        if active == name:
            remaining = list(profiles.keys())
            if remaining:
                # 删除项的下一个 (若删除的是末尾, 则取前一个)
                next_name = (
                    keys[idx + 1]
                    if idx + 1 < len(keys)
                    else (keys[idx - 1] if idx > 0 else None)
                )
                active = next_name if next_name in profiles else remaining[0]
            else:
                active = None
        _save_profiles(active, profiles)
        return jsonify({"ok": True, "active": active})
    except Exception as e:  # noqa: BLE001
        return jsonify({"ok": False, "error": str(e)}), 500


@pages.post("/api/profiles/activate")
def activate_profile():
    """把指定 profile 设为激活项 (不修改配置内容)。body: {name}。"""
    data = request.get_json(force=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"ok": False, "error": "缺少 profile 名称"}), 400
    try:
        store = _load_profiles()
        if name not in store["profiles"]:
            return jsonify({"ok": False, "error": f"profile '{name}' 不存在"}), 404
        _save_profiles(name, store["profiles"])
        return jsonify({"ok": True})
    except Exception as e:  # noqa: BLE001
        return jsonify({"ok": False, "error": str(e)}), 500


@pages.post("/api/profiles/rename")
def rename_profile():
    """重命名 profile, 保持顺序。body: {old, new}。"""
    data = request.get_json(force=True) or {}
    old = (data.get("old") or "").strip()
    new = (data.get("new") or "").strip()
    if not old or not new:
        return jsonify({"ok": False, "error": "缺少名称"}), 400
    try:
        store = _load_profiles()
        profiles = store["profiles"]
        if old not in profiles:
            return jsonify({"ok": False, "error": f"profile '{old}' 不存在"}), 404
        if new in profiles and new != old:
            return jsonify({"ok": False, "error": f"名称 '{new}' 已存在"}), 400
        new_profiles = {new if k == old else k: v for k, v in profiles.items()}
        active = new if store["active"] == old else store["active"]
        _save_profiles(active, new_profiles)
        return jsonify({"ok": True})
    except Exception as e:  # noqa: BLE001
        return jsonify({"ok": False, "error": str(e)}), 500


@pages.post("/api/profiles/reorder")
def reorder_profiles():
    """按给定顺序重排 profile。body: {names: [...]}。"""
    data = request.get_json(force=True) or {}
    names = data.get("names") or []
    if not isinstance(names, list):
        return jsonify({"ok": False, "error": "names 必须是列表"}), 400
    try:
        store = _load_profiles()
        profiles = store["profiles"]
        new_profiles = {}
        for n in names:
            if n in profiles:
                new_profiles[n] = profiles[n]
        for k, v in profiles.items():
            if k not in new_profiles:
                new_profiles[k] = v
        _save_profiles(store["active"], new_profiles)
        return jsonify({"ok": True})
    except Exception as e:  # noqa: BLE001
        return jsonify({"ok": False, "error": str(e)}), 500


@pages.post("/api/connect")
def connect():
    data = request.get_json(force=True)
    if not isinstance(data, dict) or bool(data.get("command")) == bool(data.get("url")):
        return dict(ok=False, error="请选择一种连接方式"), 400
    for key in ["env", "headers", "header_values"]:
        if not isinstance(data.get(key, {}), dict) or not all(
            isinstance(v, str) for v in data.get(key, {}).values()
        ):
            return dict(ok=False, error="环境变量与请求头应为字符串映射"), 400
    try:
        config = McpServerConfig(
            **{
                k: v
                for k, v in data.items()
                if k in McpServerConfig.__dataclass_fields__
            }
        )
        if config.url:
            config.resolved_headers()
        return dict(
            ok=True,
            info=run_async(
                current_manager().connect(request.args.get("server", "default"), config)
            ),
        )
    except Exception as exc:
        return dict(ok=False, error=str(exc)), 400


app = Flask(__name__, static_folder=None)
app.json.sort_keys = False
app.register_blueprint(pages)
if __package__:
    # Never auto-load a saved command from an arbitrary working directory.
    app.config["CLIENT_DATA_DIR"] = Path.home() / ".mcp-client"


def build_config_from_args(args: argparse.Namespace) -> Optional[McpServerConfig]:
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
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description="MCP Web 服务器")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=5000)
    parser.add_argument("--command", help="stdio: MCP server 启动命令")
    parser.add_argument("--url", help="HTTP/SSE: MCP endpoint URL")
    parser.add_argument(
        "--transport", default="streamable_http", choices=["streamable_http", "sse"]
    )
    parser.add_argument("--env", action="append", nargs=2, metavar=("KEY", "VALUE"))
    parser.add_argument(
        "--header", action="append", nargs=2, metavar=("KEY", "VALUE"), dest="headers"
    )
    parser.add_argument(
        "args", nargs=argparse.REMAINDER, help="-- 之后的 MCP server 启动参数"
    )

    args = parser.parse_args()
    config = build_config_from_args(args)
    if config is not None:
        try:
            run_async(manager.connect("default", config))
        except Exception as exc:
            print("连接失败", exc, file=sys.stderr)

    url = f"http://{args.host}:{args.port}"
    print(f"Web 前端: {url}")

    # 打包成 exe 时自动打开浏览器 (延迟 1.5s 等服务器就绪)
    if getattr(sys, "frozen", False):
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()

    app.run(host=args.host, port=args.port, threaded=True)


if __name__ == "__main__":
    main()
