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


class GitUpdaterLegacyTests(unittest.TestCase):
    def test_clean_unrelated_history_is_backed_up_and_recloned(self):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            origin = temp / "origin"
            source = temp / "legacy-source"
            data = temp / "data"
            origin.mkdir()
            git(origin, "init", "-b", "main")
            git(origin, "config", "user.name", "Updater Test")
            git(origin, "config", "user.email", "updater@example.test")
            (origin / "VERSION").write_text("0.1.0\n", encoding="utf-8")
            git(origin, "add", "VERSION")
            git(origin, "commit", "-m", "legacy root")
            legacy_head = git(origin, "rev-parse", "HEAD")
            updater = studio_ext.GitUpdater(data, "0.1.0")
            updater.configure({"repo_url": str(origin), "branch": "main", "source_dir": str(source)})
            self.assertTrue(updater.pull()["cloned"])
            # Publish a clean substitute history, as happened between legacy 0.3 and public 0.1.0.
            git(origin, "checkout", "--orphan", "replacement")
            git(origin, "rm", "-rf", ".")
            (origin / "VERSION").write_text("0.1.1\n", encoding="utf-8")
            (origin / "new-file.txt").write_text("new history\n", encoding="utf-8")
            git(origin, "add", "VERSION", "new-file.txt")
            git(origin, "commit", "-m", "public release")
            git(origin, "branch", "-M", "main")
            replacement_head = git(origin, "rev-parse", "HEAD")
            result = updater.pull()
            self.assertTrue(result["ok"] and result["updated"] and result["replaced_checkout"])
            self.assertEqual(result["current"], replacement_head[:12])
            self.assertEqual(git(source, "rev-parse", "HEAD"), replacement_head)
            self.assertEqual((source / "VERSION").read_text(encoding="utf-8").strip(), "0.1.1")
            backup = Path(result["backup"])
            self.assertTrue(backup.is_dir() and (backup / ".git").exists())
            self.assertEqual(git(backup, "rev-parse", "HEAD"), legacy_head)
            self.assertEqual((backup / "VERSION").read_text(encoding="utf-8").strip(), "0.1.0")
            self.assertIn("保留备份", result["message"])
            self.assertIn("当前安装版本未替换", result["message"])
            again = updater.pull()
            self.assertFalse(again["updated"])
            self.assertNotIn("replaced_checkout", again)

    def test_pull_uses_newly_configured_remote_not_stale_origin(self):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            def make_origin(name, version):
                repo = temp / name
                repo.mkdir()
                git(repo, "init", "-b", "main")
                git(repo, "config", "user.name", "Updater Test")
                git(repo, "config", "user.email", "updater@example.test")
                (repo / "VERSION").write_text(version + "\n", encoding="utf-8")
                git(repo, "add", "VERSION")
                git(repo, "commit", "-m", name)
                return repo
            first = make_origin("origin-one", "1.0.0")
            second = make_origin("origin-two", "1.0.1")
            source = temp / "source"
            updater = studio_ext.GitUpdater(temp / "data", "1.0.0")
            updater.configure({"repo_url": str(first), "branch": "main", "source_dir": str(source)})
            updater.pull()
            updater.configure({"repo_url": str(second), "branch": "main", "source_dir": str(source)})
            checked = updater.check()
            self.assertTrue(checked["update_available"])
            result = updater.pull()
            self.assertTrue(result["updated"])
            self.assertEqual((source / "VERSION").read_text(encoding="utf-8").strip(), "1.0.1")
            self.assertEqual(git(source, "remote", "get-url", "origin"), str(second), "pull must follow and synchronize the configured remote")

    def test_related_diverged_branch_keeps_local_commits_and_refuses_fast_forward(self):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            origin = temp / "origin"
            source = temp / "source"
            origin.mkdir()
            git(origin, "init", "-b", "main")
            git(origin, "config", "user.name", "Updater Test")
            git(origin, "config", "user.email", "updater@example.test")
            (origin / "VERSION").write_text("1.0.0\n", encoding="utf-8")
            git(origin, "add", "VERSION")
            git(origin, "commit", "-m", "common root")
            updater = studio_ext.GitUpdater(temp / "data", "1.0.0")
            updater.configure({"repo_url": str(origin), "branch": "main", "source_dir": str(source)})
            updater.pull()
            git(source, "config", "user.name", "Updater Test")
            git(source, "config", "user.email", "updater@example.test")
            (source / "local.txt").write_text("local commit must survive\n", encoding="utf-8")
            git(source, "add", "local.txt")
            git(source, "commit", "-m", "local work")
            local_head = git(source, "rev-parse", "HEAD")
            (origin / "remote.txt").write_text("remote work\n", encoding="utf-8")
            git(origin, "add", "remote.txt")
            git(origin, "commit", "-m", "remote work")
            with self.assertRaisesRegex(RuntimeError, "无法快进更新"):
                updater.pull()
            self.assertEqual(git(source, "rev-parse", "HEAD"), local_head)
            self.assertEqual((source / "local.txt").read_text(encoding="utf-8").strip(), "local commit must survive")
            self.assertFalse((source / "remote.txt").exists())
            self.assertEqual(list(temp.glob("source.backup-*")), [])
            self.assertEqual(list(temp.glob("source.failed-*")), [])

    def test_configured_branch_mismatch_is_actionable_and_never_rewrites_checkout(self):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            origin = temp / "origin"
            source = temp / "source"
            origin.mkdir()
            git(origin, "init", "-b", "main")
            git(origin, "config", "user.name", "Updater Test")
            git(origin, "config", "user.email", "updater@example.test")
            (origin / "VERSION").write_text("1.0.0\n", encoding="utf-8")
            git(origin, "add", "VERSION")
            git(origin, "commit", "-m", "main")
            git(origin, "checkout", "-b", "release")
            (origin / "VERSION").write_text("1.0.1\n", encoding="utf-8")
            git(origin, "add", "VERSION")
            git(origin, "commit", "-m", "release")
            git(origin, "checkout", "main")
            updater = studio_ext.GitUpdater(temp / "data", "1.0.0")
            updater.configure({"repo_url": str(origin), "branch": "main", "source_dir": str(source)})
            updater.pull()
            main_head = git(source, "rev-parse", "HEAD")
            updater.configure({"repo_url": str(origin), "branch": "release", "source_dir": str(source)})
            checked = updater.check()
            self.assertFalse(checked["ok"])
            self.assertTrue(checked["branch_mismatch"])
            self.assertFalse(checked["update_available"])
            self.assertIn("不一致", checked["error"])
            self.assertIn("source_dir", checked["error"])
            with self.assertRaisesRegex(RuntimeError, "不会被修改"):
                updater.pull()
            self.assertEqual(git(source, "rev-parse", "HEAD"), main_head)
            self.assertEqual((source / "VERSION").read_text(encoding="utf-8").strip(), "1.0.0")
            self.assertEqual(git(source, "status", "--porcelain"), "")
            self.assertEqual(list(temp.glob("source.backup-*")), [])

    def test_dirty_checkout_is_never_replaced_even_when_histories_differ(self):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            origin = temp / "origin"
            source = temp / "source"
            origin.mkdir()
            git(origin, "init", "-b", "main")
            git(origin, "config", "user.name", "Updater Test")
            git(origin, "config", "user.email", "updater@example.test")
            (origin / "VERSION").write_text("0.1.0\n", encoding="utf-8")
            git(origin, "add", "VERSION")
            git(origin, "commit", "-m", "old history")
            updater = studio_ext.GitUpdater(temp / "data", "0.1.0")
            updater.configure({"repo_url": str(origin), "branch": "main", "source_dir": str(source)})
            updater.pull()
            (source / "VERSION").write_text("local edit\n", encoding="utf-8")
            git(origin, "checkout", "--orphan", "replacement")
            git(origin, "rm", "-rf", ".")
            (origin / "VERSION").write_text("0.1.1\n", encoding="utf-8")
            git(origin, "add", "VERSION")
            git(origin, "commit", "-m", "new history")
            git(origin, "branch", "-M", "main")
            with self.assertRaisesRegex(RuntimeError, "未提交修改"):
                updater.pull()
            self.assertEqual((source / "VERSION").read_text(encoding="utf-8").strip(), "local edit")
            self.assertEqual(list(temp.glob("source.backup-*")), [])


if __name__ == "__main__":
    unittest.main()
