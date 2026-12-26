"""Regression tests for profiles shared by multiple Aila Studio backends."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import model_load_configs as profiles


def make_store(path):
    return profiles.ModelLoadConfigStore(path)


def hold_lock(path, ready):
    store = make_store(path)
    with store._lock:
        with store._file_lock():
            Path(ready).write_text("locked", encoding="utf-8")
            time.sleep(1.2)


def writer(path, prefix, field, value):
    store = make_store(path)
    for index in range(8):
        store.put(prefix + "-" + str(index), {"context_length": 2048 + index})
    store.put("Shared", {field: value})


class ProfileStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "model-load-configs.json"

    def disk_models(self):
        return json.loads(self.path.read_text(encoding="utf-8"))["models"]

    def test_two_backends_merge_instead_of_overwriting_each_other(self):
        backend_a = make_store(self.path)
        backend_b = make_store(self.path)
        backend_a.put("ModelA", {"context_length": 4096, "advanced": {"env": {"AILA_ONE": "1"}}})
        self.assertEqual(backend_b.saved("ModelA")["context_length"], 4096)

        backend_b.put("ModelB", {"cpu_threads": 4})
        self.assertEqual(backend_a.ids(), ["ModelA", "ModelB"])
        self.assertEqual(backend_a.saved("ModelB")["cpu_threads"], 4)

        backend_a.put("ModelA", {"cpu_threads": 6})
        disk = self.disk_models()
        self.assertEqual(disk["ModelA"]["context_length"], 4096)
        self.assertEqual(disk["ModelA"]["cpu_threads"], 6)
        self.assertEqual(disk["ModelA"]["advanced"]["env"], {"AILA_ONE": "1"})
        self.assertEqual(backend_b.saved("ModelA")["cpu_threads"], 6)

        self.assertTrue(backend_b.remove("ModelA"))
        self.assertIsNone(backend_a.saved("ModelA"))
        self.assertEqual(backend_a.ids(), ["ModelB"])
        self.assertTrue(backend_a.remove("ModelB"))
        self.assertEqual(self.disk_models(), {})

    def test_replace_failure_preserves_disk_and_visible_memory_state(self):
        store = make_store(self.path)
        store.put("ModelA", {"context_length": 4096})
        with mock.patch.object(profiles.os, "replace", side_effect=OSError("simulated replace failure")):
            with self.assertRaisesRegex(OSError, "simulated replace failure"):
                store.put("ModelA", {"cpu_threads": 8})
        self.assertEqual(self.disk_models(), {"ModelA": {"context_length": 4096}})
        self.assertEqual(store.saved("ModelA"), {"context_length": 4096})
        self.assertEqual(store.models, {"ModelA": {"context_length": 4096}})
        self.assertEqual([p.name for p in self.path.parent.glob("*.tmp")], [])
        store.put("ModelA", {"cpu_threads": 8})
        self.assertEqual(store.saved("ModelA"), {"context_length": 4096, "cpu_threads": 8})

    def test_cleanup_error_after_atomic_replace_still_commits_success(self):
        store = make_store(self.path)
        store.put("ModelA", {"context_length": 4096})
        with mock.patch.object(profiles.os, "unlink", side_effect=OSError("injected cleanup failure")):
            saved = store.put("ModelA", {"cpu_threads": 9})
        expected = {"context_length": 4096, "cpu_threads": 9}
        self.assertEqual(saved, expected)
        self.assertEqual(self.disk_models(), {"ModelA": expected})
        self.assertEqual(store.models, {"ModelA": expected})
        self.assertEqual([p.name for p in self.path.parent.glob("*.tmp")], [])

    def test_remove_failure_restores_no_phantom_deletion(self):
        store = make_store(self.path)
        store.put("ModelA", {"context_length": 4096})
        store.put("ModelB", {"cpu_threads": 2})
        before = self.path.read_bytes()
        with mock.patch.object(profiles.os, "replace", side_effect=OSError("simulated remove failure")):
            with self.assertRaisesRegex(OSError, "simulated remove failure"):
                store.remove("ModelA")
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(store.saved("ModelA"), {"context_length": 4096})
        self.assertEqual(store.models, {"ModelA": {"context_length": 4096}, "ModelB": {"cpu_threads": 2}})
        self.assertTrue(store.remove("ModelA"))
        self.assertEqual(store.ids(), ["ModelB"])

    def test_corrupt_file_refuses_changes_and_recovers_after_external_repair(self):
        self.path.write_text("{broken", encoding="utf-8")
        store = make_store(self.path)
        self.assertTrue(store.load_error)
        self.assertEqual(store.ids(), [])
        self.assertIsNone(store.saved("ModelA"))
        original = self.path.read_bytes()
        with self.assertRaisesRegex(profiles.ModelLoadConfigError, "existing profile file is unreadable"):
            store.put("ModelA", {"context_length": 4096})
        with self.assertRaisesRegex(profiles.ModelLoadConfigError, "existing profile file is unreadable"):
            store.remove("ModelA")
        self.assertEqual(self.path.read_bytes(), original)

        self.path.write_text(json.dumps({"version": 1, "models": {"ModelA": {"cpu_threads": 3}}}), encoding="utf-8")
        self.assertEqual(store.saved("ModelA"), {"cpu_threads": 3})
        self.assertIsNone(store.load_error)
        store.put("ModelB", {"context_length": 8192})
        self.assertEqual(store.ids(), ["ModelA", "ModelB"])

    def test_file_lock_blocks_another_process_and_is_released(self):
        ready = Path(self.temp.name) / "ready"
        child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "hold-lock", str(self.path), str(ready)])
        try:
            deadline = time.monotonic() + 5
            while not ready.exists() and time.monotonic() < deadline:
                if child.poll() is not None:
                    self.fail("lock-holder exited before acquiring the lock")
                time.sleep(0.02)
            self.assertTrue(ready.exists(), "lock holder did not become ready")
            store = make_store(self.path)
            store.LOCK_TIMEOUT_SECONDS = 0.15
            started = time.monotonic()
            with self.assertRaisesRegex(OSError, "timed out waiting for profile file lock"):
                store.put("ModelB", {"context_length": 8000})
            elapsed = time.monotonic() - started
            self.assertGreaterEqual(elapsed, 0.12)
            self.assertLess(elapsed, 1.0)
            self.assertEqual(child.wait(timeout=5), 0)
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=5)
        store.put("ModelB", {"context_length": 8000})
        self.assertEqual(store.saved("ModelB"), {"context_length": 8000})

    def test_multiple_writer_processes_lose_no_models_or_fields(self):
        writers = [("writer1", "context_length", 32768), ("writer2", "cpu_threads", 7), ("writer3", "speculative_mode", "mtp"), ("writer4", "kv_cache_gpu", True)]
        children = [subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "writer", str(self.path), prefix, field, json.dumps(value)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for prefix, field, value in writers]
        for child in children:
            stdout, stderr = child.communicate(timeout=45)
            self.assertEqual(child.returncode, 0, stdout + stderr)
        disk = self.disk_models()
        self.assertEqual(len(disk), 33)
        for prefix, field, value in writers:
            for index in range(8):
                self.assertEqual(disk[prefix + "-" + str(index)], {"context_length": 2048 + index})
            self.assertEqual(disk["Shared"][field], value)
        observer = make_store(self.path)
        self.assertEqual(len(observer.ids()), 33)
        self.assertEqual(observer.saved("Shared"), {"context_length": 32768, "cpu_threads": 7, "speculative_mode": "mtp", "kv_cache_gpu": True})


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "hold-lock":
        hold_lock(Path(sys.argv[2]), Path(sys.argv[3]))
    elif len(sys.argv) > 1 and sys.argv[1] == "writer":
        writer(Path(sys.argv[2]), sys.argv[3], sys.argv[4], json.loads(sys.argv[5]))
    else:
        unittest.main()
