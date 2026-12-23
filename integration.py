"""Single mounting point for the complete client and project preview."""

import atexit
from pathlib import Path

from flask import redirect

from .connections import ConnectionManager, api, cleanup, run_async
from .mcp_client import McpServerConfig
from .web_server import index, pages

__all__ = ["mount", "run_async", "McpServerConfig"]


def mount(host):
    """Expose /client/ and /debug on one local Flask host, with isolated state."""
    host.config.setdefault("CLIENT_DATA_DIR", Path(host.instance_path) / "client")
    for key in ("mcp_client", "mcp_preview"):
        pool = host.extensions[key] = ConnectionManager()
        atexit.register(cleanup, pool)
    host.register_blueprint(pages, url_prefix="/client")
    host.register_blueprint(api)
    # Relative asset URLs keep even the preview on the client's matching JS and CSS.
    host.add_url_rule("/client/debug", "preview_client", index)
    host.add_url_rule("/debug", "debugger", lambda: redirect("/client/debug"))
    return host.extensions["mcp_preview"]
