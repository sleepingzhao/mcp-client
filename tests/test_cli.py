import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from cli import run


class ClientCLI(unittest.TestCase):
    def invoke(self, *args, text="", code=0):
        output = io.StringIO()
        server = [
            "--command",
            sys.executable,
            "--",
            str(Path(__file__).with_name("fixture.py")),
            "example",
        ]
        stream = io.TextIOWrapper(io.BytesIO(text.encode()))
        with patch("sys.stdin", stream), redirect_stdout(output):
            self.assertEqual(run(["--json", *args, *server]), code, output.getvalue())
        return json.loads(output.getvalue())

    def test_list(self):
        self.assertIn(
            "n", self.invoke("--list")["tools"][0]["input_schema"]["properties"]
        )

    def test_call(self):
        report = self.invoke("--call", "echo", "--args-json", "-", text='{"n":7}')
        self.assertEqual(report["result"]["content"][0]["text"], "example")
        with tempfile.TemporaryDirectory() as tmp:
            args = Path(tmp) / "args.json"
            args.write_text('{"n":7}', encoding="utf-8")
            self.assertTrue(
                self.invoke("--call", "echo", "--args-file", str(args))["ok"]
            )

    def test_error_and_timeout(self):
        self.assertTrue(self.invoke("--call", "fail", code=1)["result"]["isError"])
        self.assertIn(
            "超时", self.invoke("--call", "wait", "--timeout", "1", code=1)["error"]
        )

    def test_invalid_before_connect(self):
        with patch("cli.McpClient") as client:
            for flags in [
                [],
                ["--call", "echo", "--args-json", "[]"],
                ["--call", "echo", "--args-json", "name=Lin"],
                ["--list", "--call", "echo"],
                ["--list", "--timeout", "0"],
            ]:
                self.assertFalse(self.invoke(*flags, code=2)["ok"])
            client.assert_not_called()
