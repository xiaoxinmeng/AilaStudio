"""Contract tests for the source-copy updater's user-facing result."""
from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import studio_ext


def git(cwd, *args):
    result = subprocess.run(["git", "-C", str(cwd), *args], text=True, capture_output=True)
    if result.returncode != 0:
        raise AssertionError(result.stdout + result.stderr)
    return result.stdout.strip()


class GitUpdaterMessageTests(unittest.TestCase):
    def test_pull_reports_source_copy_scope_not_live_deployment(self):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            origin = temp / "origin"
            source = temp / "source-copy"
            data = temp / "data"
            origin.mkdir()
            git(origin, "init", "-b", "main")
            git(origin, "config", "user.name", "Updater Test")
            git(origin, "config", "user.email", "updater@example.test")
            (origin / "VERSION").write_text("1.0.0\n", encoding="utf-8")
            git(origin, "add", "VERSION")
            git(origin, "commit", "-m", "initial")
            updater = studio_ext.GitUpdater(data, "1.0.0")
            updater.configure({"repo_url": str(origin), "branch": "main", "source_dir": str(source)})
            first = updater.pull()
            self.assertTrue(first["ok"] and first.get("cloned"))
            self.assertEqual(git(source, "rev-parse", "HEAD"), git(origin, "rev-parse", "HEAD"))

            (origin / "VERSION").write_text("1.0.1\n", encoding="utf-8")
            git(origin, "add", "VERSION")
            git(origin, "commit", "-m", "next")
            latest = git(origin, "rev-parse", "HEAD")
            result = updater.pull()
            self.assertTrue(result["ok"] and result["updated"])
            self.assertEqual(result["current"], latest[:12])
            self.assertEqual(git(source, "rev-parse", "HEAD"), latest)
            self.assertIn("更新目录", result["message"])
            self.assertIn("不部署当前安装", result["message"])
            self.assertIn("部署并重启后生效", result["message"])
            self.assertNotIn("刷新界面后生效", result["message"])
            self.assertFalse((data / "VERSION").exists())
            self.assertFalse((data / "server").exists())
            again = updater.pull()
            self.assertFalse(again["updated"])
            self.assertEqual(again["message"], "已是最新提交，无需拉取")


if __name__ == "__main__":
    unittest.main()
