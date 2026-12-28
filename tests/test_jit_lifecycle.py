"""JIT idle TTL lifecycle: only automatic, idle, ready instances are unloaded."""
from __future__ import annotations
import threading
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import mock
import sys
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import server

class FakeProc:
    def __init__(self, pid): self.pid = pid; self.alive = True
    def poll(self): return None if self.alive else 0
    def send_signal(self, sig): self.alive = False

class HandoffProbeEvent(threading.Event):
    """Pause the admission thread at its post-acquire cancel check."""
    def __init__(self):
        super().__init__()
        self.armed = False
        self.at_check = threading.Event()
        self.release_check = threading.Event()
    def is_set(self):
        value = super().is_set()
        if self.armed and not value:
            self.armed = False
            self.at_check.set()
            self.release_check.wait(3)
        return value

class JitLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory(); self.root = Path(self.tmp.name); self.addCleanup(self.tmp.cleanup)
        self.model_dir = self.root / "model"; self.model_dir.mkdir()
        self.exe = self.root / "fake.exe"; self.exe.write_bytes(b"MZ")
        self.procs = {}; self.next_pid = 43000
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
        self.settings = {"jit_auto_unload": True, "jit_idle_ttl_seconds": 60, "separate_reasoning_content": False}
        self.clock = [100.0]
        app = object.__new__(server.AppState)
        app.started_at = time.time(); app.managed = True; app.runtime = SimpleNamespace(config={"native_protocol": True, "log_level": "info"})
        app.engine_lock = threading.RLock(); app.log_lock = threading.Lock(); app.log = lambda *args: None
        app.engine_instances = {}; app._engine_revision = 0; app._engine_generation = 0
        app.engine_model_id = "M"; app.model_dir = self.model_dir; app.engine_exe = self.exe
        app.engine_host = "127.0.0.1"; app.engine_port = 8123; app.engine_url = "http://127.0.0.1:8123"
        app.engine_ready_timeout = 1; app.dflash_model_dir = None; app.models = ["M"]; app.models_root = self.root / "models"
        app.engine_process = None; app.engine_pid = None; app.engine_log_path = None; app.engine_status = {}
        app.unsupported_chat_fields = {}; app.cancels = server.CancelState(); app.image_uploads = SimpleNamespace(resolve_chat_messages=lambda messages, store: messages)
        app.store = SimpleNamespace(get_settings=lambda: dict(self.settings))
        app.model_loads = SimpleNamespace(effective=lambda mid, settings: ({"context_length": 4096, "advanced": {}}, "test"), ids=lambda: [])
        app.engine_progress = SimpleNamespace(recall=lambda key: None)
        app.chat_capability_key = lambda model: model
        app._jit_now = lambda: self.clock[0]
        self.app = app

    def start(self, *, jit=False, ready=True):
        started = self.app.start_managed_engine("M", jit=jit)
        rec = self.app.engine_instances[started["instance_id"]]
        if ready: rec["status"].update(state="ready", status="ready", ready=True)
        return started, rec

    def stop_rec(self, rec):
        rec["stop_thread"].join(3)
        self.assertTrue(rec["last_stop_result"]["ok"])
        self.assertNotIn(rec["instance_id"], self.app.engine_instances)

    def test_ready_idle_jit_instance_unloads_at_ttl_with_idle_ttl_stop_kind(self):
        started, rec = self.start(jit=True)
        lease = self.app.acquire_model_for_chat("M")
        self.assertTrue(lease["jit"]); self.assertEqual(rec["active_requests"], 1)
        self.assertEqual(rec["status"]["load_origin"], "jit")
        self.assertEqual(self.app.evict_idle_jit_models(), [])
        self.app.release_chat_activity(lease)
        self.assertEqual(rec["active_requests"], 0); self.assertEqual(rec["last_activity"], 100.0)
        self.clock[0] += 59.9; self.assertEqual(self.app.evict_idle_jit_models(), [])
        self.clock[0] += 0.1
        actions = self.app.evict_idle_jit_models()
        self.assertEqual(len(actions), 1); self.assertEqual((actions[0]["state"], actions[0]["stop_kind"], actions[0]["instance_id"]), ("stopping", "idle_ttl", started["instance_id"]))
        self.stop_rec(rec)

    def test_manual_and_manual_reused_by_jit_never_auto_unload(self):
        started, rec = self.start(jit=False)
        self.assertEqual(rec["status"]["load_origin"], "manual")
        lease = self.app.acquire_model_for_chat("M")
        self.assertFalse(lease["jit"]); self.assertFalse(self.app.release_chat_activity(lease))
        self.clock[0] += 86400
        self.assertEqual(self.app.evict_idle_jit_models(), [])
        self.assertIn(started["instance_id"], self.app.engine_instances); self.assertEqual(rec["status"]["state"], "ready")

    def test_busy_or_loading_instance_is_never_evicted_and_final_release_starts_idle_clock(self):
        started, rec = self.start(jit=True, ready=False)
        self.clock[0] += 5000; self.assertEqual(self.app.evict_idle_jit_models(), [])
        rec["status"].update(state="ready", status="ready", ready=True)
        first = self.app.acquire_model_for_chat("M")
        self.clock[0] += 5000; self.assertEqual(self.app.evict_idle_jit_models(), [])
        second = self.app.acquire_model_for_chat("M")
        self.assertEqual(rec["active_requests"], 2)
        self.app.release_chat_activity(first); self.app.release_chat_activity(first)  # idempotent release
        self.assertEqual(rec["active_requests"], 1); self.assertEqual(rec["last_activity"], 10100.0)
        self.clock[0] += 100; self.assertEqual(self.app.evict_idle_jit_models(), [])
        self.app.release_chat_activity(second)
        self.assertEqual(rec["active_requests"], 0); self.assertEqual(rec["last_activity"], 10200.0)
        self.clock[0] += 59; self.assertEqual(self.app.evict_idle_jit_models(), [])
        self.clock[0] += 1
        actions = self.app.evict_idle_jit_models(); self.assertEqual(len(actions), 1)
        self.stop_rec(rec)

    def test_new_request_resets_idle_countdown_and_disabled_policy_does_not_evict(self):
        started, rec = self.start(jit=True)
        lease = self.app.acquire_model_for_chat("M"); self.app.release_chat_activity(lease)
        self.clock[0] += 50; self.assertEqual(self.app.evict_idle_jit_models(), [])
        lease = self.app.acquire_model_for_chat("M"); self.app.release_chat_activity(lease)
        self.assertEqual(rec["last_activity"], 150.0)
        self.clock[0] += 50; self.assertEqual(self.app.evict_idle_jit_models(), [])
        self.settings["jit_auto_unload"] = False; self.clock[0] += 1000
        self.assertEqual(self.app.evict_idle_jit_models(), [])
        status = self.app.engine_status_payload(); self.assertEqual(status["jit"], {"auto_unload": False, "idle_ttl_seconds": None}); self.assertIsNone(status["instances"][0]["idle_ttl_seconds"])
        self.settings["jit_auto_unload"] = True
        actions = self.app.evict_idle_jit_models(); self.assertEqual(len(actions), 1)
        self.stop_rec(rec)

    def test_watchdog_unloads_expired_jit_instance_and_can_stop(self):
        started, rec = self.start(jit=True)
        lease = self.app.acquire_model_for_chat('M'); self.app.release_chat_activity(lease)
        self.settings['jit_idle_ttl_seconds'] = 1; self.clock[0] += 2
        self.app._jit_watch_stop = threading.Event(); self.app._jit_watch_thread = None
        with mock.patch.object(server, 'JIT_SWEEP_INTERVAL', 0.01):
            self.app._ensure_jit_watchdog()
            deadline = time.time() + 2
            while started['instance_id'] in self.app.engine_instances and time.time() < deadline: time.sleep(0.01)
            self.assertNotIn(started['instance_id'], self.app.engine_instances)
            self.app._jit_watch_stop.set(); self.app._jit_watch_thread.join(1)
            self.assertFalse(self.app._jit_watch_thread.is_alive())
        self.assertTrue(rec['last_stop_result']['ok']); self.assertEqual(rec['status']['stop_kind'], 'idle_ttl')

    def test_stale_lease_after_eject_does_not_mutate_replacement(self):
        started, rec = self.start(jit=True)
        old = self.app.acquire_model_for_chat("M")
        self.app.request_stop_managed_engine("M", instance_id=started["instance_id"]); self.stop_rec(rec)
        replacement, rec2 = self.start(jit=True)
        self.assertFalse(self.app.release_chat_activity(old)); self.assertEqual(rec2["active_requests"], 0)
        self.app.request_stop_managed_engine("M", instance_id=replacement["instance_id"]); self.stop_rec(rec2)

    def test_stream_cancel_at_admit_handoff_never_leaks_lease(self):
        started, rec = self.start(jit=True)
        class Handler(server.Handler):
            def __init__(self, app): self._app = app
            @property
            def app(self): return self._app
            def stream_upstream(self, *args, **kwargs):
                if False: yield {}
        event = HandoffProbeEvent(); event.armed = True
        finished = threading.Event(); outcome = []
        def consume():
            try: outcome.extend(Handler(self.app).stream_managed_request({"model": "M"}, "r", event, None, "M"))
            finally: finished.set()
        consumer = threading.Thread(target=consume, daemon=True)
        consumer.start()
        self.assertTrue(event.at_check.wait(3))
        event.set()
        event.release_check.set()
        self.assertTrue(finished.wait(3))
        consumer.join(3)
        self.assertTrue(outcome and outcome[-1] is None)
        self.assertEqual(rec["active_requests"], 0)
        self.clock[0] += 60
        self.assertEqual(len(self.app.evict_idle_jit_models()), 1)
        self.stop_rec(rec)

    def test_concurrent_cold_admissions_share_one_counted_instance(self):
        gate = threading.Event()
        leases, errors = [], []
        self.app.wait_for_engine_ready = lambda *a, **kw: (gate.wait(3), self.app.engine_status_payload())[1]
        def finisher():
            while not self.app.engine_instances: time.sleep(0.005)
            rec = next(iter(self.app.engine_instances.values()))
            rec["status"].update(state="ready", status="ready", ready=True)
        mark = threading.Thread(target=finisher, daemon=True); mark.start()
        def caller():
            try: leases.append(self.app.acquire_model_for_chat("M"))
            except Exception as exc: errors.append(repr(exc))
        threads = [threading.Thread(target=caller) for _ in range(12)]
        for t in threads: t.start()
        time.sleep(0.05)
        gate.set()
        for t in threads: t.join(5)
        mark.join(5)
        self.assertFalse(errors)
        recs = list(self.app.engine_instances.values())
        self.assertEqual(len(recs), 1)
        self.assertEqual(recs[0]["status"]["load_origin"], "jit")
        self.assertEqual(recs[0]["active_requests"], 12)
        for lease in leases: self.app.release_chat_activity(lease)
        self.assertEqual(recs[0]["active_requests"], 0)
        self.clock[0] += 60
        self.assertEqual(len(self.app.evict_idle_jit_models()), 1)
        self.stop_rec(recs[0])

    def test_long_generation_and_concurrent_eviction_never_miskill_or_leak(self):
        started, rec = self.start(jit=True)
        long_lease = self.app.acquire_model_for_chat("M")
        for _ in range(5):
            self.clock[0] += 120
            self.assertEqual(self.app.evict_idle_jit_models(), [])
            self.assertEqual(rec["status"]["state"], "ready")
        self.app.release_chat_activity(long_lease)
        miskills, errors = [], []
        done = threading.Event()
        real_stop = self.app.request_stop_managed_engine
        def guarded_stop(*args, **kwargs):
            with self.app.engine_lock:
                current = self.app.engine_instances.get(started["instance_id"])
                if current is not None and int(current.get("active_requests") or 0) > 0:
                    miskills.append(current["active_requests"])
            return real_stop(*args, **kwargs)
        self.app.request_stop_managed_engine = guarded_stop
        def worker():
            try:
                for _ in range(40):
                    lease = self.app.acquire_model_for_chat("M")
                    time.sleep(0.0002)
                    self.app.release_chat_activity(lease)
            except Exception as exc: errors.append(repr(exc))
            finally: done.set()
        def sweeper():
            while not done.is_set():
                self.clock[0] += 61
                self.app.evict_idle_jit_models()
                time.sleep(0.0002)
        threads = [threading.Thread(target=worker) for _ in range(6)] + [threading.Thread(target=sweeper) for _ in range(2)]
        for t in threads: t.start()
        for t in threads: t.join(10)
        self.assertFalse(errors)
        self.assertFalse(miskills)
        self.assertEqual(rec["active_requests"], 0)
        self.clock[0] += 61
        self.assertEqual(len(self.app.evict_idle_jit_models()), 1)
        self.stop_rec(rec)

    def test_acquire_does_not_grant_lease_to_stopping_instance(self):
        self.app._finish_stop = lambda *args, **kwargs: None
        real_start = self.app.start_managed_engine
        started_gate = threading.Event(); proceed = threading.Event()
        def gated_start(*args, **kwargs):
            result = real_start(*args, **kwargs)
            started_gate.set(); proceed.wait(3)
            return result
        self.app.start_managed_engine = gated_start
        outcome = {}
        def caller():
            try: outcome["lease"] = self.app.acquire_model_for_chat("M")
            except Exception as exc: outcome["error"] = exc
        t = threading.Thread(target=caller); t.start()
        self.assertTrue(started_gate.wait(3))
        rec = next(iter(self.app.engine_instances.values()))
        self.app.request_stop_managed_engine("M", instance_id=rec["instance_id"])
        proceed.set(); t.join(3)
        self.assertEqual(outcome["error"].code, "engine_stopping")
        self.assertEqual(rec["active_requests"], 0)

class JitBoundaryTests(unittest.TestCase):
    def test_persisted_ttl_schema_defaults_bounds_and_atomic_update(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "data" / "settings.json"
            with mock.patch.object(server, "SETTINGS_PATH", path), mock.patch.object(server, "DATA_DIR", path.parent):
                store = server.Store(); store.ensure_settings()
                defaults = store.get_settings(); self.assertIs(defaults["jit_auto_unload"], True); self.assertEqual(defaults["jit_idle_ttl_seconds"], 3600)
                for bad in ({"jit_auto_unload": 1}, {"jit_idle_ttl_seconds": 59}, {"jit_idle_ttl_seconds": 86401}, {"jit_idle_ttl_seconds": True}, {"unknown": True}):
                    with self.subTest(bad=bad), self.assertRaises(server.ApiError): store.update_settings(bad)
                self.assertEqual(store.get_settings()["jit_idle_ttl_seconds"], 3600)
                result = store.update_settings({"jit_auto_unload": False, "jit_idle_ttl_seconds": 60})
                self.assertIs(result["jit_auto_unload"], False); self.assertEqual(store.get_settings()["jit_idle_ttl_seconds"], 60)

    def test_nonstream_handler_holds_lease_through_upstream_and_releases_after_error(self):
        class FakeApp:
            managed = True; unsupported_chat_fields = {}; models = ["M"]; engine_model_id = "M"
            def __init__(self): self.cancels = server.CancelState(); self.image_uploads = SimpleNamespace(resolve_chat_messages=lambda m, s: m); self.log_lock = threading.Lock(); self.store = SimpleNamespace(get_settings=lambda: {"separate_reasoning_content": False}); self.events = []; self.active = 0
            def log(self, *args): pass
            def chat_capability_key(self, model): return model
            def acquire_model_for_chat(self, model, cancel_event=None, instance_id=None): self.active += 1; self.events.append("acquire"); return {"jit": True, "released": False}
            def release_chat_activity(self, ticket): self.events.append("release"); self.active -= 1; ticket["released"] = True
        class Handler(server.Handler):
            def __init__(self, app): self._app = app; self.sent = None
            @property
            def app(self): return self._app
            def request_upstream(self, payload, event, request_id): self.app.events.append("upstream_%d" % self.app.active); return {"choices": [{"message": {"content": "ok"}}]}
            def _send_json(self, status, payload): self.sent = (status, payload)
        app = FakeApp(); h = Handler(app)
        h.handle_chat("M", {"model": "M", "stream": False, "messages": [{"role": "user", "content": "hi"}]})
        self.assertEqual(h.sent[0], 200); self.assertEqual(app.events, ["acquire", "upstream_1", "release"]); self.assertEqual(app.active, 0)

    def test_streaming_generator_keeps_lease_through_final_chunk_and_releases_on_close(self):
        class FakeApp:
            managed = True
            def __init__(self): self.active = 0; self.releases = 0
            def acquire_model_for_chat(self, *args, **kwargs): self.active += 1; return {"url": "http://127.0.0.1:8123", "jit": True, "released": False}
            def release_chat_activity(self, ticket):
                if not ticket["released"]: self.active -= 1; self.releases += 1; ticket["released"] = True
        class Handler(server.Handler):
            def __init__(self, app): self._app = app
            @property
            def app(self): return self._app
            def stream_upstream(self, payload, request_id, event, session_id):
                yield {"choices": [{"delta": {"content": "first"}}]}; assert self.app.active == 1; yield {"choices": [{"delta": {"content": "last"}}]}; assert self.app.active == 1
        app = FakeApp(); event = threading.Event(); h = Handler(app)
        events = list(h.stream_managed_request({"model": "M"}, "r1", event, None, "M"))
        self.assertEqual(len(events), 2); self.assertEqual((app.active, app.releases), (0, 1))
        gen = h.stream_managed_request({"model": "M"}, "r2", threading.Event(), None, "M"); first = next(gen)
        self.assertEqual(first["choices"][0]["delta"]["content"], "first"); self.assertEqual(app.active, 1); gen.close()
        self.assertEqual((app.active, app.releases), (0, 2))

if __name__ == "__main__": unittest.main()
