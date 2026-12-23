"""Opt-in regression snapshots for the local developer."""

import json
import sqlite3
from contextlib import closing
from pathlib import Path

from flask import current_app, g, request

if __package__:
    from .trace_log import redact
else:
    from trace_log import redact


def case_storage(scope):
    path = current_app.config.get(
        "CASE_DB", Path(current_app.root_path) / "test-cases.sqlite3"
    )
    if hasattr(g, "client_data_dir"):
        g.client_data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = g.client_data_dir / "test-cases.sqlite3"
    with closing(sqlite3.connect(path)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("""CREATE TABLE IF NOT EXISTS snapshots (
            id INTEGER PRIMARY KEY, scope TEXT NOT NULL, title TEXT NOT NULL,
            suite TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL,
            created TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(scope,suite,title))""")
        if request.method == "GET":
            rows = db.execute(
                "SELECT id,title,suite,name,body,created FROM snapshots WHERE scope=? ORDER BY id DESC",
                (scope,),
            )
            return dict(
                ok=True,
                cases=[
                    dict(
                        id=r["id"],
                        title=r["title"],
                        suite=r["suite"],
                        name=r["name"],
                        created=r["created"],
                        **json.loads(r["body"]),
                    )
                    for r in rows
                ],
            )
        data = request.get_json()
        if not isinstance(data, dict):
            raise ValueError("需要 JSON 对象")
        if request.method == "DELETE":
            db.execute(
                "DELETE FROM snapshots WHERE scope=? AND id=?", (scope, data["id"])
            )
            return dict(ok=True)
        batch = data.get("cases")
        if not isinstance(batch, list) or not 1 <= len(batch) <= 100:
            raise ValueError("一次可保存 1–100 条用例")
        for item in batch:
            if not isinstance(item, dict):
                raise ValueError("用例格式错误")
            labels = []
            for key in ("suite", "title", "name"):
                field = item.get(key)
                if not isinstance(field, str) or not 1 <= len(field.strip()) <= 128:
                    raise ValueError("集合、标题和工具名长度需为 1–128")
                labels.append(field.strip())
            if (
                not isinstance(item.get("args"), dict)
                or type(item.get("failed")) is not bool
                or "result" not in item
            ):
                raise ValueError("缺少参数或预期响应")
            args = redact(item["args"])
            if "***" in json.dumps(args):
                raise ValueError("含敏感或脱敏参数，无法保存用于自动重放")
            body = json.dumps(
                dict(args=args, failed=item["failed"], result=redact(item["result"])),
                ensure_ascii=False,
                allow_nan=False,
            )
            if len(body.encode()) > 262144:
                raise ValueError("单条用例上限 256 KiB")
            try:
                db.execute(
                    "INSERT INTO snapshots(scope,suite,title,name,body) VALUES(?,?,?,?,?)",
                    (scope, *labels, body),
                )
            except sqlite3.IntegrityError as e:
                raise ValueError("集合中已有同名用例，请更换标题") from e
        return dict(ok=True)
