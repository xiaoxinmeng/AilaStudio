import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import server


class FakeProc:
    def __init__(self, pid): self.pid = pid; self.alive = True
    def poll(self): return None if self.alive else 0
    def send_signal(self, sig): self.alive = False


class ModelInstanceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.model_dir = self.root / "model"; self.model_dir.mkdir()
        self.exe = self.root / "fake.exe"; self.exe.write_bytes(b"MZ")
        self.procs = {}
        self.next_pid = 41000
        def popen(args, **kwargs):
            proc = FakeProc(self.next_pid); self.next_pid += 1; self.procs[proc.pid] = proc; return proc
        self.patches = [
            mock.patch.object(server, "DATA_DIR", self.root / "data"),
            mock.patch.object(server.subprocess, "Popen", side_effect=popen),
            mock.patch.object(server, "owned_process_alive", side_effect=lambda proc, pid: bool(proc and proc.alive)),
            mock.patch.object(server, "process_tree_pids", side_effect=lambda pid: {pid} if pid in self.procs and self.procs[pid].alive else set()),
            mock.patch.object(server, "process_is_alive", side_effect=lambda pid: pid in self.procs and self.procs[pid].alive),
            mock.patch.object(server, "port_is_open", return_value=False),
        ]
        for patch in self.patches: patch.start(); self.addCleanup(patch.stop)
        self.addCleanup(self.tmp.cleanup)
        app = object.__new__(server.AppState)
        app.started_at = time.time(); app.managed = True; app.runtime = SimpleNamespace(config={"native_protocol": True, "log_level": "info"})
        app.engine_lock = threading.RLock(); app.log_lock = threading.Lock(); app.log = lambda *args: None
        app.engine_instances = {}; app._engine_revision = 0; app._engine_generation = 0
        app.engine_model_id = "M"; app.model_dir = self.model_dir; app.engine_exe = self.exe
        app.engine_host = "127.0.0.1"; app.engine_port = 8123; app.engine_url = "http://127.0.0.1:8123"
        app.engine_ready_timeout = 1; app.dflash_model_dir = None; app.models = []; app.models_root = self.root / "models"
        app.engine_process = None; app.engine_pid = None; app.engine_log_path = None; app.engine_status = {}
        app.unsupported_chat_fields = {}
        app.store = SimpleNamespace(get_settings=lambda: {})
        app.model_loads = SimpleNamespace(effective=lambda mid, settings: ({"context_length": 4096, "advanced": {}}, "test"), ids=lambda: [])
        app.engine_progress = SimpleNamespace(recall=lambda key: None)
        self.app = app

    def test_same_model_loads_twice_with_distinct_identity_port_and_logs(self):
        a = self.app.start_managed_engine("M"); b = self.app.start_managed_engine("M")
        self.assertNotEqual(a["instance_id"], b["instance_id"])
        self.assertEqual((a["model_id"], b["model_id"]), ("M", "M"))
        self.assertEqual((a["port"], b["port"]), (8123, 8124))
        self.assertEqual(len(self.app.engine_instances), 2)
        ra, rb = self.app.engine_instances[a["instance_id"]], self.app.engine_instances[b["instance_id"]]
        self.assertNotEqual(ra["log_path"], rb["log_path"]); self.assertNotEqual(ra["process_log"], rb["process_log"])
        statuses = self.app.engine_status_payload()["instances"]
        self.assertEqual([s["instance_id"] for s in statuses], [a["instance_id"], b["instance_id"]])
        again = self.app.start_managed_engine("M", reuse_existing=True)
        self.assertEqual(again["instance_id"], a["instance_id"]); self.assertEqual(len(self.app.engine_instances), 2)
        self.assertEqual(len(self.app.list_models()["data"]), 1)

    def test_chat_can_choose_exact_instance_and_default_reuses_ready(self):
        a = self.app.start_managed_engine("M"); b = self.app.start_managed_engine("M")
        for item in (a, b): self.app.engine_instances[item["instance_id"]]["status"].update(state="ready", status="ready", ready=True)
        self.assertEqual(self.app.engine_target_for_model("M", b["instance_id"]), "http://127.0.0.1:8124")
        self.assertEqual(self.app.ensure_model_for_chat("M"), "http://127.0.0.1:8123")
        self.assertEqual(self.app.ensure_model_for_chat("M", instance_id=b["instance_id"]), "http://127.0.0.1:8124")
        with self.assertRaises(server.ApiError) as caught: self.app.ensure_model_for_chat("M", instance_id="inst_missing")
        self.assertEqual(caught.exception.code, "model_instance_not_loaded")
        self.assertEqual(len(self.app.engine_instances), 2)

    def test_eject_one_copy_keeps_sibling_ready_and_routable(self):
        a = self.app.start_managed_engine("M"); b = self.app.start_managed_engine("M")
        for item in (a, b): self.app.engine_instances[item["instance_id"]]["status"].update(state="ready", status="ready", ready=True)
        rb = self.app.engine_instances[b["instance_id"]]
        ack = self.app.request_stop_managed_engine("M", instance_id=b["instance_id"])
        self.assertEqual((ack["state"], ack["instance_id"]), ("stopping", b["instance_id"]))
        rb["stop_thread"].join(3)
        self.assertTrue(rb["last_stop_result"]["ok"])
        self.assertNotIn(b["instance_id"], self.app.engine_instances)
        self.assertIn(a["instance_id"], self.app.engine_instances)
        self.assertEqual(self.app.engine_target_for_model("M"), "http://127.0.0.1:8123")
        with self.assertRaises(server.ApiError) as caught: self.app.engine_target_for_model("M", b["instance_id"])
        self.assertEqual(caught.exception.code, "model_instance_not_loaded")
        self.assertEqual(self.app.request_stop_managed_engine("M", instance_id=b["instance_id"])["state"], "stopped")

    def test_native_payload_never_receives_internal_instance_selector(self):
        seen = {}
        class App:
            def headers(self): return {}
            def engine_target_for_model(self, model, iid): seen["route"] = (model, iid); return "http://127.0.0.1:8124"
        class Handler(server.Handler):
            def __init__(self): self._fake_app = App()
            @property
            def app(self): return self._fake_app
        h = Handler()
        with mock.patch.object(server.urllib.request, "Request", side_effect=lambda url, data, headers, method: seen.update(url=url, body=json.loads(data), method=method)):
            h.upstream_request({"model": "M", "messages": [], "_aila_instance_id": "inst_b"})
        self.assertEqual(seen["route"], ("M", "inst_b"))
        self.assertEqual(seen["url"], "http://127.0.0.1:8124/v1/chat/completions")
        self.assertNotIn("_aila_instance_id", seen["body"])


if __name__ == "__main__": unittest.main()
