#!/usr/bin/env python3
"""Aila Studio local backend: loopback-only control plane and OpenAI-compatible bridge.

Own data path, port and token are independent from the legacy Aila Studio.
By default it bridges an already running engine; in managed mode it can start
and stop the Aila engine it owns. The engine exposes /health, /v1/chat/completions
(SSE supported) and /v1/models.
"""
from __future__ import annotations

import argparse
import copy
import datetime as dt
import hashlib
import json
import math
import os
import re
import signal
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import uuid
from contextlib import contextmanager
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import studio_ext as ext
import download_manager
import general_settings as general_store
import mcp_config
import recycle_bin
import reasoning_split
import runtime_manager
import engine_lifecycle
import engine_progress
import image_uploads
import model_load_configs
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

NAME = "Aila Studio"
VERSION = "0.1.1"
DEFAULT_PORT = 8134
DEFAULT_HOST = "127.0.0.1"
DEFAULT_ENGINE_URL = "http://127.0.0.1:8123"
DEFAULT_MANAGED_MODEL_ID = "Qwen4-35B-A3B-BNB-NF4"
DFLASH_DRAFT_DIR_NAME = "Qwen4-35B-A3B-Dflash2"
DEFAULT_ENGINE_READY_TIMEOUT = 900.0
MAX_ENGINE_READY_TIMEOUT = 86400.0
MAX_ERROR_BODY_DRAIN = 64 * 1024
FEEDBACK_URL = "https://github.com/xiaoxinmeng/AilaStudio/issues/new"
ROOT = Path(__file__).resolve().parent
RUNTIME_DIR = Path(os.environ.get("AILI_RUNTIME_DIR", str(ROOT.parent))).resolve()
WEB_ROOT = Path(os.environ.get("AILI_WEB_ROOT", str(RUNTIME_DIR / "web"))).resolve()
DATA_DIR = Path(os.environ.get("AILI_SERVER_DATA", str(ROOT / "data"))).resolve()
DB_PATH = DATA_DIR / "aili-server.sqlite3"
SETTINGS_PATH = DATA_DIR / "settings.json"
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost"})
SAMPLING_KEYS = ("temperature", "top_p", "max_tokens", "frequency_penalty", "presence_penalty", "top_k", "repetition_penalty", "min_p", "cpu_threads", "stop", "enable_thinking", "max_thinking_tokens", "reasoning_effort")
FORWARD_KEYS = ("temperature", "top_p", "max_tokens", "frequency_penalty", "presence_penalty", "top_k", "repetition_penalty", "min_p", "stop", "enable_thinking", "max_thinking_tokens", "reasoning_effort", "stream_options")
# Non-standard sampling extensions are best-effort. If an engine explicitly rejects one,
# retry without that field and remember the capability for this engine process.
OPTIONAL_FORWARD_KEYS = frozenset(("top_k", "repetition_penalty", "min_p", "enable_thinking", "max_thinking_tokens", "reasoning_effort", "stream_options"))
SETTING_SPECS = {
    "temperature": {"type": "number", "min": 0, "max": 2, "default": 0.8},
    "top_p": {"type": "number", "min": 0, "max": 1, "default": 0.95},
    "max_tokens": {"type": "integer", "min": 1, "max": 131072, "default": 512},
    "frequency_penalty": {"type": "number", "min": -2, "max": 2, "default": 0},
    "presence_penalty": {"type": "number", "min": -2, "max": 2, "default": 0},
    "context_length": {"type": "integer", "min": 512, "max": 1048576, "default": 4096, "runtime_effect": "next_engine_start"},
    "top_k": {"type": "integer", "min": 0, "max": 200, "default": 40},
    "repetition_penalty": {"type": "number", "min": 0.1, "max": 3, "default": 1.1},
    "min_p": {"type": "number", "min": 0, "max": 1, "default": 0.05},
    "cpu_threads": {"type": "integer", "min": 0, "max": 18, "default": 0, "runtime_effect": "next_engine_start"},
    "speculative_mode": {"type": "enum", "values": ["auto", "off", "mtp", "dflash2"], "default": "auto", "runtime_effect": "next_engine_start"},
    "mtp_max_context": {"type": "integer", "min": 2, "max": 1048576, "default": 262144, "runtime_effect": "next_engine_start"},
    "dflash2_quant": {"type": "enum", "values": ["nf4", "q2", "q1", "q3", "bf16"], "default": "nf4", "runtime_effect": "next_engine_start"},
    "dflash2_gpu_codebooks": {"type": "boolean", "default": False, "runtime_effect": "next_engine_start"},
    "kv_cache_gpu": {"type": "boolean", "default": True, "runtime_effect": "next_engine_start"},
    "separate_reasoning_content": {"type": "boolean", "default": True, "runtime_effect": "next_chat_request"},
    "jit_auto_unload": {"type": "boolean", "default": True, "runtime_effect": "next_jit_request"},
    "jit_idle_ttl_seconds": {"type": "integer", "min": 60, "max": 86400, "default": 3600, "runtime_effect": "next_jit_request"},
}
DEFAULT_SETTINGS = {k: v["default"] for k, v in SETTING_SPECS.items()}
JIT_SWEEP_INTERVAL = 0.5


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")


def stderr_log(message):
    stream = getattr(sys, "stderr", None)
    if stream is None:
        return
    try:
        stream.write("[" + now() + "] " + message + "\n")
        stream.flush()
    except Exception:
        pass


class ApiError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


@contextmanager
def db_connection():
    """Open a Store connection with the per-connection pragmas every caller relies on."""
    con = sqlite3.connect(DB_PATH, timeout=10, check_same_thread=False)
    try:
        con.execute("PRAGMA foreign_keys=ON")
        con.execute("PRAGMA busy_timeout=5000")
        yield con
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def init_db():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with db_connection() as con:
        con.executescript("""
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL DEFAULT 'New chat',
          model TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          content TEXT NOT NULL DEFAULT '',
          request_id TEXT,
          created_at TEXT NOT NULL,
          usage_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);
        """)
    Store().ensure_settings()


class Store:
    def __init__(self):
        self.settings_lock = threading.RLock()

    @staticmethod
    def _valid_setting(key, value, spec):
        if spec["type"] == "enum":
            return isinstance(value, str) and value in spec["values"]
        if spec["type"] == "boolean":
            return isinstance(value, bool)
        if isinstance(value, bool):
            return False
        if spec["type"] == "integer":
            if not isinstance(value, int):
                return False
        else:
            if not isinstance(value, (int, float)):
                return False
            value = float(value)
        return spec["min"] <= value <= spec["max"]

    def ensure_settings(self):
        with self.settings_lock:
            if not SETTINGS_PATH.is_file():
                DATA_DIR.mkdir(parents=True, exist_ok=True)
                SETTINGS_PATH.write_text(json.dumps(DEFAULT_SETTINGS, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    def get_settings(self):
        with self.settings_lock:
            try:
                raw = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            except Exception:
                raw = {}
            result = dict(DEFAULT_SETTINGS)
            if isinstance(raw, dict):
                for key, spec in SETTING_SPECS.items():
                    if key in raw and self._valid_setting(key, raw[key], spec):
                        result[key] = raw[key]
            return result

    def update_settings(self, patch):
        if not isinstance(patch, dict):
            raise ApiError(400, "bad_request", "settings must be a JSON object")
        unknown = [str(k) for k in patch if k not in SETTING_SPECS]
        if unknown:
            raise ApiError(400, "bad_request", "unknown setting: " + ", ".join(unknown))
        for key, value in patch.items():
            if not self._valid_setting(key, value, SETTING_SPECS[key]):
                raise ApiError(400, "bad_request", "invalid value for " + str(key))
        with self.settings_lock:
            current = self.get_settings()
            current.update(patch)
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            tmp = SETTINGS_PATH.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(current, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            os.replace(tmp, SETTINGS_PATH)
            return current

    def create_session(self, title=None, model=None, sid=None):
        sid = str(sid or uuid.uuid4().hex)
        stamp = now()
        with db_connection() as con:
            con.execute(
                "INSERT INTO sessions(id,title,model,created_at,updated_at) VALUES(?,?,?,?,?)",
                (sid, str(title or "New chat"), str(model or ""), stamp, stamp),
            )
        return self.get_session(sid)

    def list_sessions(self):
        with db_connection() as con:
            con.row_factory = sqlite3.Row
            rows = con.execute("SELECT * FROM sessions ORDER BY updated_at DESC").fetchall()
        return [dict(r) for r in rows]

    def get_or_create_session(self, sid, model=None):
        sid = str(sid or uuid.uuid4().hex)
        stamp = now()
        with db_connection() as con:
            con.execute(
                "INSERT OR IGNORE INTO sessions(id,title,model,created_at,updated_at) VALUES(?,?,?,?,?)",
                (sid, "New chat", str(model or ""), stamp, stamp),
            )
        return self.get_session(sid)

    def get_session(self, sid):
        with db_connection() as con:
            con.row_factory = sqlite3.Row
            row = con.execute("SELECT * FROM sessions WHERE id=?", (sid,)).fetchone()
        if not row:
            raise ApiError(404, "session_not_found", "session not found")
        return dict(row)

    def patch_session(self, sid, patch):
        current = self.get_session(sid)
        fields = []
        values = []
        for key, default in (("title", "New chat"), ("model", "")):
            if key in patch:
                value = patch[key]
                if value is None:
                    value = default
                elif not isinstance(value, str):
                    raise ApiError(400, "bad_request", key + " must be a string or null")
                fields.append(f"{key}=?")
                values.append(value)
        if fields:
            fields.append("updated_at=?")
            values.extend([now(), sid])
            with db_connection() as con:
                con.execute(f"UPDATE sessions SET {','.join(fields)} WHERE id=?", values)
        return self.get_session(sid)

    def delete_session(self, sid):
        self.get_session(sid)
        with db_connection() as con:
            con.execute("DELETE FROM sessions WHERE id=?", (sid,))
        return {"ok": True, "id": sid}

    def list_messages(self, sid):
        self.get_session(sid)
        with db_connection() as con:
            con.row_factory = sqlite3.Row
            rows = con.execute(
                "SELECT id,role,content,request_id,created_at,usage_json FROM messages WHERE session_id=? ORDER BY id",
                (sid,),
            ).fetchall()
        result = []
        for row in rows:
            item = dict(row)
            item["usage"] = json.loads(item.pop("usage_json") or "{}")
            result.append(item)
        return result

    def append_message(self, sid, role, content, request_id=None, usage=None):
        self.get_session(sid)
        stamp = now()
        with db_connection() as con:
            cur = con.execute(
                "INSERT INTO messages(session_id,role,content,request_id,created_at,usage_json) VALUES(?,?,?,?,?,?)",
                (sid, str(role), str(content or ""), request_id, stamp, json.dumps(usage or {}, ensure_ascii=False)),
            )
            mid = int(cur.lastrowid)
            con.execute("UPDATE sessions SET updated_at=? WHERE id=?", (stamp, sid))
        return {"id": mid, "session_id": sid, "role": role, "content": content, "request_id": request_id, "created_at": stamp, "usage": usage or {}}


class CancelState:
    """Track cooperative cancel flags and the exact upstream objects to close."""

    MAX_RECORDS = 200

    def __init__(self):
        self.lock = threading.RLock()
        self.events = {}
        self.upstreams = {}
        self.records = {}
        self.session_requests = {}

    def register(self, request_id):
        event = threading.Event()
        with self.lock:
            if request_id in self.events:
                raise ApiError(409, "request_active", "request_id is already active")
            self.events[request_id] = event
            self.records.pop(request_id, None)
            self.records[request_id] = {"request_id": request_id, "cancelled": False, "upstream_bound": False}
            while len(self.records) > self.MAX_RECORDS:
                stale = next((key for key in self.records if key not in self.events), None)
                if stale is None:
                    break
                self.records.pop(stale)
        return event

    def bind_upstream(self, request_id, connection, event=None):
        with self.lock:
            if event is not None and self.events.get(request_id) is not event:
                return
            if connection is None:
                self.upstreams.pop(request_id, None)
            else:
                self.upstreams[request_id] = connection
            record = self.records.get(request_id)
            if record is not None:
                record["upstream_bound"] = connection is not None

    def bind_session(self, session_id, request_id, event=None):
        with self.lock:
            if event is not None and self.events.get(request_id) is not event:
                return
            self.session_requests[str(session_id)] = request_id
            record = self.records.get(request_id)
            if record is not None:
                record["session_id"] = str(session_id)

    def cancel_session(self, session_id):
        with self.lock:
            request_id = self.session_requests.get(str(session_id))
        return self.cancel(request_id) if request_id else False

    def forget_session(self, session_id, request_id):
        with self.lock:
            if self.session_requests.get(str(session_id)) == request_id:
                self.session_requests.pop(str(session_id), None)

    def cancel(self, request_id):
        with self.lock:
            event = self.events.get(request_id)
            upstream = self.upstreams.get(request_id)
            record = self.records.get(request_id)
            if record is not None:
                record["cancelled"] = True
                record["upstream_bound"] = upstream is not None
        if not event:
            return False
        event.set()
        if upstream is not None:
            for close in (getattr(upstream, "close", None), getattr(getattr(upstream, "fp", None), "close", None)):
                if callable(close):
                    try:
                        close()
                    except Exception:
                        pass
        return True

    def snapshot(self, request_id):
        with self.lock:
            record = self.records.get(request_id)
            if record is None:
                return None
            result = dict(record)
            event = self.events.get(request_id)
            if event is not None:
                result["active"] = True
                result["cancelled"] = result["cancelled"] or event.is_set()
            else:
                result["active"] = False
            return result

    def unregister(self, request_id, event=None):
        with self.lock:
            if event is not None and self.events.get(request_id) is not event:
                return False
            self.events.pop(request_id, None)
            self.upstreams.pop(request_id, None)
            record = self.records.get(request_id)
            if record is not None:
                record["upstream_bound"] = False
        return True


def env_flag(name, default=False):
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() not in ("", "0", "false", "no", "off")


def env_int(name, default):
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    try:
        return int(str(raw).strip())
    except ValueError:
        return default


def env_float(name, default):
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    try:
        return float(str(raw).strip())
    except ValueError:
        return default


def resolve_runtime_path(value, base):
    if not value:
        return None
    path = Path(str(value)).expanduser()
    if not path.is_absolute():
        path = base / path
    return path.resolve(strict=False)


def port_is_open(host, port, timeout=0.4):
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def process_is_alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes
            kernel = ctypes.windll.kernel32
            from ctypes import wintypes
            kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
            kernel.OpenProcess.restype = ctypes.c_void_p
            kernel.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(wintypes.DWORD)]
            kernel.GetExitCodeProcess.restype = wintypes.BOOL
            kernel.CloseHandle.argtypes = [ctypes.c_void_p]
            handle = kernel.OpenProcess(0x1000, False, int(pid))
            if not handle:
                return False
            code = wintypes.DWORD(0)
            ok = kernel.GetExitCodeProcess(handle, ctypes.byref(code))
            kernel.CloseHandle(handle)
            return bool(ok) and int(code.value) == 259  # STILL_ACTIVE
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def owned_process_alive(proc, pid):
    if proc is None or not pid:
        return False
    poll = getattr(proc, "poll", None)
    if callable(poll) and poll() is not None:
        return False
    return process_is_alive(pid)


def process_tree_pids(root_pid):
    """Return root plus its current descendants using a read-only OS snapshot.

    Windows keeps the creator parent id on many orphaned children, so known
    descendants must be retained by the supervisor even after their parent exits.
    """
    try:
        root = int(root_pid)
    except (TypeError, ValueError):
        return set()
    pids = {root}
    if os.name != "nt" or root <= 0:
        return pids
    try:
        import ctypes
        from ctypes import wintypes
        class PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD), ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", wintypes.LONG), ("dwFlags", wintypes.DWORD), ("szExeFile", wintypes.WCHAR * 260)]
        kernel = ctypes.windll.kernel32
        kernel.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
        kernel.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
        kernel.Process32FirstW.argtypes = [ctypes.c_void_p, ctypes.POINTER(PROCESSENTRY32W)]
        kernel.Process32FirstW.restype = wintypes.BOOL
        kernel.Process32NextW.argtypes = [ctypes.c_void_p, ctypes.POINTER(PROCESSENTRY32W)]
        kernel.Process32NextW.restype = wintypes.BOOL
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        snap = kernel.CreateToolhelp32Snapshot(0x00000002, 0)
        if not snap or snap == ctypes.c_void_p(-1).value:
            return pids
        entries = {}
        try:
            entry = PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
            ok = kernel.Process32FirstW(snap, ctypes.byref(entry))
            while ok:
                entries[int(entry.th32ProcessID)] = int(entry.th32ParentProcessID)
                ok = kernel.Process32NextW(snap, ctypes.byref(entry))
        finally:
            kernel.CloseHandle(snap)
        changed = True
        while changed:
            changed = False
            for child, parent in entries.items():
                if parent in pids and child not in pids:
                    pids.add(child)
                    changed = True
    except Exception:
        pass
    return pids


def engine_health(host, port, timeout=2.0):
    url = "http://" + str(host) + ":" + str(port) + "/health"
    try:
        with OPENER.open(urllib.request.Request(url), timeout=timeout) as resp:
            code = resp.getcode()
            payload = json.loads(resp.read().decode("utf-8", "replace"))
            return code, payload if isinstance(payload, dict) else {}
    except urllib.error.HTTPError as exc:
        try:
            payload = json.loads(exc.read().decode("utf-8", "replace"))
        except Exception:
            payload = {}
        return exc.code, payload if isinstance(payload, dict) else {}
    except Exception:
        return 0, {}


def classify_engine_health(code, payload):
    if code == 200 and payload.get("status") == "ok" and payload.get("init_stage") == "ready":
        return "ready", "health_ready"
    if code == 503 and (payload.get("initializing") or payload.get("init_stage", "ready") != "ready"):
        return "loading", "health_initializing"
    return None, "invalid_health_response"


def sample_cpu_usage():
    """Take one short CPU usage sample (mirrors studio_ext.system_info) without hardware/registry enumeration."""
    if os.name != "nt":
        return 0.0
    try:
        import ctypes
        from ctypes import wintypes

        class FILETIME(ctypes.Structure):
            _fields_ = [("lo", wintypes.DWORD), ("hi", wintypes.DWORD)]

        def ft(value):
            return (value.hi << 32) + value.lo

        def times():
            idle, kern, user = FILETIME(), FILETIME(), FILETIME()
            ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kern), ctypes.byref(user))
            return ft(idle), ft(kern), ft(user)

        a = times()
        time.sleep(0.08)
        b = times()
        d_idle, d_kern, d_user = b[0] - a[0], b[1] - a[1], b[2] - a[2]
        den = d_kern + d_user
        return round(max(0.0, min(100.0, (1.0 - (d_idle / den)) * 100.0)), 1) if den > 0 else 0.0
    except Exception:
        return 0.0


class AppState:
    def __init__(self, args):
        self.host = args.host
        self.port = int(args.port)
        self.token = args.token or os.environ.get("AILI_SERVER_TOKEN", "")
        self.engine_url = args.engine_url.rstrip("/")
        self.engine_key = args.engine_key or os.environ.get("AILI_ENGINE_TOKEN", "")
        self.models = [str(x) for x in (args.models or [])]
        self.started_at = time.time()
        self.store = Store()
        self.store.ensure_settings()
        self.model_loads = model_load_configs.ModelLoadConfigStore(DATA_DIR / "model-load-configs.json")
        self.engine_progress = engine_progress.PeakCalibrationStore(DATA_DIR / "engine-peak-calibrations.json")
        self.image_uploads = image_uploads.ImageUploadStore(DATA_DIR / "uploads" / "images")
        self.cancels = CancelState()
        # Capability fallback is per target model, never an App-global verdict on all engines.
        self.unsupported_chat_fields = {}
        self._engine_revision = 0
        self._engine_generation = 0
        self.engine_lock = threading.RLock()
        self.engine_process = None
        self.engine_pid = None
        self.engine_log_path = None
        self.engine_instances = {}
        self.engine_monitor_proc = None
        self.engine_monitor_thread = None
        self.managed = bool(args.managed_engine or env_flag("AILI_MANAGED_ENGINE"))
        self.engine_host = args.engine_host or os.environ.get("AILI_ENGINE_HOST", "127.0.0.1")
        if self.managed and self.engine_host not in ("127.0.0.1", "localhost"):
            raise ValueError("managed engine host must be loopback 127.0.0.1 or localhost")
        self.engine_port = int(args.engine_port or env_int("AILI_ENGINE_PORT", 8123))
        self.engine_model_id = str(args.model_id or os.environ.get("AILI_ENGINE_MODEL_ID", DEFAULT_MANAGED_MODEL_ID))
        self.engine_context = int(args.context or env_int("AILI_ENGINE_CONTEXT", 4096))
        self.engine_ready_timeout = float(args.engine_ready_timeout if args.engine_ready_timeout is not None else env_float("AILI_ENGINE_READY_TIMEOUT", DEFAULT_ENGINE_READY_TIMEOUT))
        if self.managed:
            self.engine_url = "http://" + str(self.engine_host) + ":" + str(self.engine_port)
        self.engine_exe = resolve_runtime_path(args.managed_engine_exe or os.environ.get("AILI_MANAGED_ENGINE_EXE"), RUNTIME_DIR)
        self.model_dir = resolve_runtime_path(args.model_dir or os.environ.get("AILI_MANAGED_MODEL_DIR"), RUNTIME_DIR)
        draft_default = RUNTIME_DIR.parent / "models" / DFLASH_DRAFT_DIR_NAME
        self.dflash_model_dir = resolve_runtime_path(args.dflash_model_dir or os.environ.get("AILI_DFLASH_MODEL_DIR") or str(draft_default), RUNTIME_DIR)
        self.engine_status = {
            "status": "unmanaged",
            "state": "unmanaged",
            "ready": False,
            "managed": False,
            "reason": "no_engine_started_by_aili",
            "pid": None,
            "host": self.engine_host,
            "port": self.engine_port,
            "models_url": self.engine_url + "/v1/models",
        }
        self.server = None
        self.logs = []
        self.log_lock = threading.Lock()
        self.server_state_path = DATA_DIR / "server.json"
        self.server_enabled = True
        try:
            saved_server = json.loads(self.server_state_path.read_text(encoding="utf-8"))
            self.server_enabled = bool(saved_server.get("enabled", True))
        except Exception:
            pass
        self.updater = ext.GitUpdater(DATA_DIR, VERSION)
        self.logs_dir = DATA_DIR / "logs"
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self.legacy_download_dir = Path(os.environ.get("AILA_DOWNLOADS_DIR") or str(DATA_DIR / "downloads")).resolve()
        default_library = os.environ.get("AILA_MODELS_DIR") or (str(self.model_dir.parent) if self.model_dir else str(RUNTIME_DIR.parent / "models"))
        # An explicit legacy downloads override keeps older test/portable setups isolated.
        # Otherwise the library root is the single downloads + indexing location.
        if os.environ.get("AILA_DOWNLOADS_DIR") and not os.environ.get("AILA_MODELS_DIR"):
            default_library = str(self.legacy_download_dir)
        self.general_settings = general_store.GeneralSettings(DATA_DIR, Path(default_library).resolve())
        self.models_root = self.general_settings.models_dir
        self.download_dir = self.models_root
        self.downloads = download_manager.DownloadManager(
            self.models_root,
            state_path=DATA_DIR / "downloads-state.json",
            allowed_hosts=download_manager.HF_HOSTS,
            legacy_roots=[self.legacy_download_dir],
        )
        # The official engine is distributed separately from Aila Studio. Runtime
        # state is persisted here and consumed again on the next launch.
        self.runtime = runtime_manager.RuntimeManager(DATA_DIR, self)
        self.system_cache = {}
        self._jit_watch_stop = threading.Event()
        self._jit_watch_thread = None
        if self.managed:
            self._ensure_jit_watchdog()
        self.log("Aila Studio control plane listening on http://%s:%s" % (self.host, self.port))
        self.log("OpenAI-compatible bridge available at /v1/chat/completions")

    def general_info(self):
        models_dir = str(self.downloads.download_dir)
        return {
            "ok": True, "models_dir": models_dir, "downloads_dir": models_dir,
            "app_home": str(DATA_DIR), "logs_dir": str(self.logs_dir),
            "feedback_url": FEEDBACK_URL, "version": VERSION,
            "legacy_download_dir": str(self.legacy_download_dir),
            "proxy_url": download_manager.HF_PROXY_BASE,
        }

    def open_app_logs(self):
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        if os.name == "nt":
            os.startfile(str(self.logs_dir))
        else:
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(self.logs_dir)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return {"ok": True, "path": str(self.logs_dir)}

    def set_models_directory(self, value):
        target = general_store.GeneralSettings.validate_directory(value)
        with self.downloads.lock:
            previous_root = self.models_root
            previous_downloads = self.downloads.download_dir
            self.downloads.retarget(target)
            try:
                self.general_settings.save_models_dir(str(target))
            except Exception:
                self.downloads.retarget(previous_downloads)
                self.models_root = previous_root
                raise
            self.models_root = target
            self.download_dir = target
        self.log("Models directory changed: " + str(target))
        return self.general_info()

    def log(self, message, level="info"):
        with self.log_lock:
            seq = getattr(self, "_log_seq", 0) + 1
            self._log_seq = seq
            entry = {"id": seq, "time": time.strftime("%H:%M:%S"), "level": level, "message": str(message)[:600]}
            self.logs.append(entry)
            del self.logs[:-400]
        stderr_log(str(message))

    @staticmethod
    def chat_capability_key(model_id):
        return str(model_id or "__default__").strip() or "__default__"

    def note_unsupported_chat_field(self, field, model_id=None):
        if field not in OPTIONAL_FORWARD_KEYS:
            return
        key = self.chat_capability_key(model_id)
        with self.log_lock:
            fields = self.unsupported_chat_fields.setdefault(key, set())
            fresh = field not in fields
            fields.add(field)
        if fresh:
            self.log("Engine rejected optional chat field %s; omitting it only for model target %s." % (field, key))

    def set_server_enabled(self, enabled):
        if not isinstance(enabled, bool):
            raise ApiError(400, "bad_request", "enabled must be a boolean")
        self.server_enabled = enabled
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = self.server_state_path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"enabled": self.server_enabled}), encoding="utf-8")
        os.replace(tmp, self.server_state_path)
        self.log("Local API server " + ("enabled" if self.server_enabled else "disabled"), "info" if self.server_enabled else "warn")
        return self.server_payload()

    def server_payload(self):
        url = "http://%s:%s/v1" % (self.host, self.port)
        return {"ok": True, "enabled": self.server_enabled, "status": "running" if self.server_enabled else "stopped", "host": self.host, "port": self.port, "base_url": url, "chat_url": url + "/chat/completions", "models_url": url + "/models", "started_at": self.started_at, "engine_managed": self.managed}

    def settings_payload_after_update(self, patch):
        self.store.update_settings(patch)
        return self.settings_payload()

    def settings_payload(self):
        settings = self.store.get_settings()
        return {
            "ok": True,
            "settings": settings,
            "defaults": dict(DEFAULT_SETTINGS),
            "schema": SETTING_SPECS,
            "saved_to": str(SETTINGS_PATH),
            "sampling_forwarded": list(SAMPLING_KEYS),
            "context_length": {
                "value": settings.get("context_length"),
                "applied_to_running_engine": False,
                "hot_reload": False,
                "engine_context": self.engine_context,
                "note": "Used when Aila Studio next starts a managed engine; context changes require unloading/reloading the model. The engine does not hot-reload context.",
            },
        }

    def health(self):
        return {"ok": True, "name": NAME, "version": VERSION, "host": self.host, "port": self.port, "engine_url": self.engine_url, "web_root": str(WEB_ROOT), "managed_engine": self.managed}

    def version(self):
        return {"name": NAME, "version": VERSION, "ok": True}

    def model_load_config_payload(self, model_id=None):
        settings = self.store.get_settings()
        if model_id is not None:
            effective, source = self.model_loads.effective(model_id, settings)
            return {"ok": True, "model_id": model_id, "profile": effective, "source": source, "saved": self.model_loads.saved(model_id) is not None}
        models = []
        for mid in self.model_loads.ids():
            profile, _ = self.model_loads.effective(mid, settings)
            models.append({"model_id": mid, "profile": profile, "source": "model", "saved": True})
        return {"ok": True, "models": models, "path": str(self.model_loads.path), "load_error": self.model_loads.load_error}

    def save_model_load_config(self, model_id, patch):
        try:
            profile = self.model_loads.put(model_id, patch)
        except model_load_configs.ModelLoadConfigError as exc:
            raise ApiError(400, "invalid_load_config", str(exc))
        except OSError as exc:
            raise ApiError(500, "load_config_write_failed", str(exc))
        self.log("Saved load profile: %s" % str(model_id))
        return {"ok": True, "model_id": str(model_id).strip(), "profile": profile, "source": "model", "saved": True}

    def remove_model_load_config(self, model_id):
        model_id = str(model_id).strip()
        try:
            removed = self.model_loads.remove(model_id)
        except model_load_configs.ModelLoadConfigError as exc:
            raise ApiError(400, "invalid_load_config", str(exc))
        except OSError as exc:
            raise ApiError(500, "load_config_write_failed", str(exc))
        if not removed:
            raise ApiError(404, "load_config_not_found", "no saved load profile for: " + model_id)
        self.log("Removed saved load profile: %s" % model_id)
        return {"ok": True, "model_id": model_id, "removed": True}

    def list_models(self):
        if self.managed:
            with self.engine_lock:
                ready_records = [rec for rec in self.engine_instances.values() if rec.get("status", {}).get("ready") is True and rec.get("status", {}).get("state") == "ready"]
            items = []
            seen = set()
            for rec in ready_records:
                st = rec.get("status") or {}
                health = st.get("health") or {}
                if rec["model_id"] in seen:
                    continue
                item = {"id": rec["model_id"], "object": "model", "owned_by": "aili-studio", "name": rec["model_id"], "configured": rec["model_id"] == self.engine_model_id, "port": rec.get("port"), "loaded": True}
                if health.get("context_tokens") is not None:
                    item["context_length"] = health.get("context_tokens")
                if health.get("max_sessions") is not None:
                    item["max_sessions"] = health.get("max_sessions")
                items.append(item)
                seen.add(rec["model_id"])
            # Expose installed models with a saved profile before their first request;
            # an external client can choose one and trigger the same on-demand load.
            candidates = [self.engine_model_id] + self.model_loads.ids() + self.models
            for mid in candidates:
                if mid in seen:
                    continue
                try:
                    self._managed_model_spec(mid)
                except ApiError:
                    continue
                items.append({"id": mid, "object": "model", "owned_by": "aili-studio", "name": mid, "configured": mid == self.engine_model_id, "port": None, "loaded": False})
                seen.add(mid)
            return {"object": "list", "data": items}
        upstream = self.fetch_models()
        if upstream is not None:
            return upstream
        items = [{"id": m, "object": "model", "owned_by": "aili-studio", "name": m} for m in self.models]
        if self.managed and not any(x["id"] == self.engine_model_id for x in items):
            items.append({"id": self.engine_model_id, "object": "model", "owned_by": "aila-studio", "name": self.engine_model_id, "configured": True})
        return {"object": "list", "data": items}

    def headers(self):
        headers = {"Content-Type": "application/json"}
        if self.engine_key:
            headers["Authorization"] = "Bearer " + self.engine_key
        return headers

    def fetch_models(self):
        try:
            req = urllib.request.Request(self.engine_url + "/v1/models", headers=self.headers())
            with OPENER.open(req, timeout=2.0) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            return payload if isinstance(payload, dict) and isinstance(payload.get("data"), list) else None
        except Exception:
            return None

    def engine_status_payload(self):
        with self.engine_lock:
            if self.managed:
                rep = self._representative_engine_locked()
                for rec in self.engine_instances.values():
                    self._jit_publish_locked(rec)
                payload = dict(rep.get("status") or {}) if rep is not None else dict(self.engine_status)
                payload["instances"] = [dict(rec.get("status") or {}) for rec in self.engine_instances.values()]
                payload["revision"] = int(getattr(self, "_engine_revision", 0))
                enabled, ttl = self._jit_policy()
                payload["jit"] = {"auto_unload": enabled, "idle_ttl_seconds": int(ttl) if enabled else None}
            else:
                payload = dict(self.engine_status)
        if not self.managed:
            # A development/bridge process can still be attached to an engine started elsewhere.
            # Probe /health read-only: never adopt, restart, or stop that external process.
            try:
                # HTTP 503 carries the engine's real {"initializing": true,
                # "init_stage": "loading_llm"} payload. Keep that body instead
                # of replacing a loading engine with an empty error object.
                code, health = engine_health(self.engine_host, self.engine_port, timeout=1.0)
            except Exception:
                code, health = 0, {}
            state, reason = classify_engine_health(code, health)
            if state == "ready":
                payload.update(status="ready", state="ready", ready=True, reason="external_engine_ready", health=health, health_code=code)
            elif state == "loading":
                payload.update(status="loading", state="loading", ready=False, reason="external_engine_loading", health=health, health_code=code)
            else:
                payload.update(status="unmanaged", state="unmanaged", ready=False, managed=False, reason=reason if code in (200, 503) else "no_engine_started_by_aili", health=health or None, health_code=code or None)
        payload["uptime_seconds"] = round(time.time() - self.started_at, 3)
        return payload

    def _managed_model_spec(self, model_id=None):
        requested = str(model_id).strip() if model_id is not None else ""
        if not requested or requested == self.engine_model_id:
            if self.model_dir is None or not self.model_dir.is_dir():
                raise ApiError(500, "model_dir_missing", "managed model directory not found: " + str(self.model_dir))
            return self.engine_model_id, self.model_dir
        scanned = ext.scan_library(self.models_root, str(self.model_dir or ""), str(self.dflash_model_dir or ""), str(self.legacy_download_dir))
        model = next((m for m in scanned.get("models", []) if m.get("id") == requested), None)
        if model is None:
            raise ApiError(404, "model_not_found", "model is not present in the local library: " + requested)
        if model.get("type") != "LLM":
            raise ApiError(400, "model_not_loadable", "only language models can be chat engines; companion models are managed by their parent model")
        path = resolve_runtime_path(model.get("path"), RUNTIME_DIR)
        if path is None or not (path / "config.json").is_file():
            raise ApiError(404, "model_not_found", "model configuration is missing: " + requested)
        return requested, path

    def _engine_record(self, model_id, model_dir, port, instance_id, primary=False):
        logs = DATA_DIR / "logs"
        if primary:
            log_path = logs / "engine.log"
            process_log = logs / "engine-process.log"
        else:
            safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(model_id))[:64] or "model"
            log_path = logs / ("engine-" + safe + "-" + str(port) + ".log")
            process_log = logs / ("engine-" + safe + "-" + str(port) + "-process.log")
        url = "http://" + str(self.engine_host) + ":" + str(port)
        return {
            "instance_id": str(instance_id), "model_id": str(model_id), "model_dir": str(model_dir), "port": int(port), "url": url,
            "proc": None, "pid": None, "log_path": log_path, "process_log": process_log,
            "monitor_proc": None, "monitor_thread": None,
            "jit_origin": False, "active_requests": 0, "last_activity": None,
            "last_request_at": None, "last_response_at": None,
            "status": {
                "status": "offline", "state": "offline", "ready": False, "managed": True,
                "reason": "not_started", "pid": None, "instance_id": str(instance_id), "model_id": str(model_id), "model_dir": str(model_dir),
                "model": str(model_dir), "host": self.engine_host, "port": int(port), "url": url,
                "models_url": url + "/v1/models", "log_file": str(log_path),
                "load_origin": "manual", "active_requests": 0, "idle_ttl_seconds": None,
            },
        }

    def _representative_engine_locked(self):
        records = list(self.engine_instances.values())
        if not records:
            return None
        def rank(rec):
            st = rec.get("status") or {}
            ready = bool(st.get("ready")) and st.get("state") == "ready"
            loading = st.get("state") == "loading"
            preferred = 0 if rec.get("model_id") == self.engine_model_id else 1
            return (0 if ready else 1 if loading else 2, preferred)
        return min(records, key=rank)

    def _sync_engine_aliases(self):
        rep = self._representative_engine_locked()
        if rep is None:
            self.engine_process = None
            self.engine_pid = None
            self.engine_log_path = None
            self.engine_status = {
                "status": "offline", "state": "offline", "ready": False, "managed": False,
                "reason": "stopped_by_aili", "pid": None, "host": self.engine_host, "port": self.engine_port,
                "model_id": self.engine_model_id, "models_url": "http://" + str(self.engine_host) + ":" + str(self.engine_port) + "/v1/models",
            }
            return
        self.engine_process = rep.get("proc")
        self.engine_pid = rep.get("pid")
        self.engine_log_path = rep.get("log_path")
        self.engine_status = dict(rep.get("status") or {})

    def _allocate_engine_port(self, instance_id):
        used = {rec.get("port") for iid, rec in self.engine_instances.items() if iid != instance_id}
        candidates = [self.engine_port] + [p for p in range(self.engine_port + 1, min(self.engine_port + 32, 65535) + 1)]
        for port in candidates:
            if port in used or port_is_open(self.engine_host, port):
                continue
            return port
        if port_is_open(self.engine_host, self.engine_port):
            raise ApiError(409, "engine_port_in_use", "engine port already has a listener; refusing to kill an external engine")
        raise ApiError(409, "engine_ports_exhausted", "no free managed engine port is available near " + str(self.engine_port))

    def _jit_now(self):
        return time.monotonic()

    def _jit_policy(self):
        """Read the persisted idle policy on every check so settings changes apply live."""
        try:
            raw = self.store.get_settings() or {}
        except Exception:
            raw = {}
        enabled = raw.get("jit_auto_unload", True)
        ttl = raw.get("jit_idle_ttl_seconds", 3600)
        if not isinstance(enabled, bool):
            enabled = True
        if isinstance(ttl, bool) or not isinstance(ttl, (int, float)) or not math.isfinite(ttl) or ttl <= 0:
            ttl = 3600
        return enabled, max(1.0, float(ttl))

    def _jit_publish_locked(self, rec):
        if not rec.get("jit_origin"):
            return
        enabled, ttl = self._jit_policy()
        active = max(0, int(rec.get("active_requests") or 0))
        rec["active_requests"] = active
        rec.setdefault("status", {}).update(load_origin="jit", active_requests=active, idle_ttl_seconds=int(ttl) if enabled else None)

    def _grant_chat_activity_locked(self, rec, now=None):
        now = self._jit_now() if now is None else float(now)
        ticket = {"url": rec["url"], "instance_id": rec.get("instance_id"), "generation": rec.get("generation"), "jit": bool(rec.get("jit_origin")), "released": False}
        if ticket["jit"]:
            rec["active_requests"] = max(0, int(rec.get("active_requests") or 0)) + 1
            rec["last_activity"] = now
            rec["last_request_at"] = time.time()
            self._jit_publish_locked(rec)
        return ticket

    def release_chat_activity(self, ticket):
        """End one inference lease; idle time starts after the final active request ends."""
        if not isinstance(ticket, dict):
            return False
        with self.engine_lock:
            if ticket.get("released"):
                return False
            ticket["released"] = True
            if not ticket.get("jit") or not ticket.get("instance_id"):
                return False
            rec = self.engine_instances.get(ticket["instance_id"])
            if rec is None or rec.get("generation") != ticket.get("generation"):
                return False
            rec["active_requests"] = max(0, int(rec.get("active_requests") or 0) - 1)
            rec["last_activity"] = self._jit_now()
            rec["last_response_at"] = time.time()
            self._jit_publish_locked(rec)
            return True

    def evict_idle_jit_models(self, now=None):
        """Stop only ready, idle, automatically admitted instances whose idle TTL expired."""
        actions = []
        with self.engine_lock:
            if not getattr(self, "managed", False):
                return actions
            now = self._jit_now() if now is None else float(now)
            enabled, ttl = self._jit_policy()
            if not enabled:
                return actions
            for rec in list(self.engine_instances.values()):
                state = str((rec.get("status") or {}).get("state") or "").lower()
                if not rec.get("jit_origin") or state != "ready" or rec.get("status", {}).get("ready") is not True:
                    continue
                if int(rec.get("active_requests") or 0) > 0:
                    continue
                if rec.get("last_activity") is None:
                    rec["last_activity"] = now
                    self._jit_publish_locked(rec)
                    continue
                if now - float(rec["last_activity"]) < ttl:
                    continue
                rec["idle_evicted_at"] = time.time()
                self.log("JIT idle TTL expired: %s [%s]" % (rec.get("model_id"), rec.get("instance_id")))
                try:
                    # RLock keeps the eligibility check and publication of stopping atomic
                    # against a new request acquiring the same instance.
                    result = self.request_stop_managed_engine(rec.get("model_id"), stop_kind="idle_ttl", instance_id=rec.get("instance_id"))
                    actions.append(result)
                except Exception as exc:
                    rec.pop("idle_evicted_at", None)
                    stderr_log("jit_idle_evict_failed instance=%s: %r" % (rec.get("instance_id"), exc))
        return actions

    def _ensure_jit_watchdog(self):
        if not getattr(self, "managed", False):
            return
        with self.engine_lock:
            stop = getattr(self, "_jit_watch_stop", None)
            if stop is None or stop.is_set():
                return
            thread = getattr(self, "_jit_watch_thread", None)
            if thread is not None and thread.is_alive():
                return
            thread = threading.Thread(target=self._jit_watch_loop, args=(stop,), daemon=True, name="aili-jit-idle-watchdog")
            self._jit_watch_thread = thread
            thread.start()

    def _jit_watch_loop(self, stop):
        while not stop.wait(JIT_SWEEP_INTERVAL):
            try:
                self.evict_idle_jit_models()
            except Exception as exc:
                stderr_log("jit_idle_watchdog_error: " + repr(exc))


    def start_managed_engine(self, model_id=None, load_override=None, reuse_existing=False, jit=False):
        if not self.runtime.config.get("native_protocol", True):
            raise ApiError(409, "native_protocol_disabled", "Aila native engine protocol is disabled in Runtime Settings")
        requested, model_dir = self._managed_model_spec(model_id)
        try:
            profile, profile_source = self.model_loads.effective(requested, self.store.get_settings())
            if load_override is not None:
                if not isinstance(load_override, dict):
                    raise model_load_configs.ModelLoadConfigError("load_config must be a JSON object")
                profile = model_load_configs.validate(load_override, profile)
                profile_source = "request"
        except model_load_configs.ModelLoadConfigError as exc:
            raise ApiError(400, "invalid_load_config", str(exc))
        instance_id = "inst_" + uuid.uuid4().hex[:12]
        with self.engine_lock:
            if reuse_existing:
                # Automatic chat admission shares an existing ready/loading instance.
                # Explicit Load always allocates a fresh identity and port.
                matches = [rec for rec in self.engine_instances.values() if rec.get("model_id") == requested]
                for existing in matches:
                    existing_state = str(((existing or {}).get("status") or {}).get("state") or "").lower()
                    if existing_state == "stopping":
                        continue
                    if owned_process_alive(existing.get("proc"), existing.get("pid")):
                        if existing_state == "error":
                            raise ApiError(409, "engine_cleanup_required", "failed model instance still owns resources; retry cleanup before starting it again")
                        return {"ok": True, "managed": True, "pid": existing.get("pid"), "instance_id": existing["instance_id"], "model_id": requested, "port": existing.get("port"), "message": "engine already started by Aila Ui", "state": existing.get("status", {}).get("state")}
            if self.engine_exe is None or not self.engine_exe.is_file():
                raise ApiError(500, "engine_exe_missing", "managed engine executable not found: " + str(self.engine_exe))
            if model_dir is None or not model_dir.is_dir():
                raise ApiError(500, "model_dir_missing", "managed model directory not found: " + str(model_dir))
            port = self._allocate_engine_port(instance_id)
            first_for_model = not any(rec.get("model_id") == requested for rec in self.engine_instances.values())
            primary_log = bool(first_for_model and requested == self.engine_model_id and self.model_dir is not None and Path(model_dir).resolve() == Path(self.model_dir).resolve())
            rec = self._engine_record(requested, model_dir, port, instance_id, primary=primary_log)
            rec["jit_origin"] = bool(jit)
            rec["last_activity"] = self._jit_now() if jit else None
            rec["log_path"].parent.mkdir(parents=True, exist_ok=True)
            args = [
                str(self.engine_exe),
                "--model", str(model_dir),
                "--model-id", requested,
                "--host", str(self.engine_host),
                "--port", str(port),
                "--log-file", str(rec["log_path"]),
                "--log-level", str(self.runtime.config.get("log_level") or "info"),
            ]
            # DFlash 2 is a companion of the configured parent model only.
            is_primary = requested == self.engine_model_id and Path(model_dir).resolve() == Path(self.model_dir).resolve()
            draft_ready = bool(is_primary and self.dflash_model_dir is not None and (self.dflash_model_dir / "config.json").is_file() and (self.dflash_model_dir / "model.safetensors").is_file())
            prefs = profile
            advanced = prefs.get("advanced") or {}
            if advanced:
                for option, flag in (("backend", "--backend"), ("worker", "--worker"), ("kv_type", "--kv-type"), ("prefill_chunk_size", "--prefill-chunk-size"), ("sessions", "--sessions"), ("decode_batch_size", "--decode-batch-size")):
                    if option in advanced:
                        args.extend([flag, str(advanced[option])])
                if advanced.get("worker") and not Path(advanced["worker"]).is_file():
                    raise ApiError(400, "invalid_load_config", "advanced.worker does not exist: " + str(advanced["worker"]))
                if advanced.get("ple_host_ram") is True:
                    args.append("--ple-host-ram")
            spec_mode = str(prefs.get("speculative_mode") or "auto")
            if spec_mode not in ("auto", "off", "mtp", "dflash2"):
                raise ApiError(400, "invalid_speculative_mode", "unsupported speculative decoding mode: " + spec_mode)
            if spec_mode == "dflash2" and is_primary and not draft_ready:
                raise ApiError(409, "draft_model_unavailable", "DFlash 2 was selected but no valid draft model is configured in Runtime Settings")
            if spec_mode == "off":
                args.append("--no-mtp")
            elif spec_mode == "mtp":
                mtp_max = int(prefs.get("mtp_max_context") or 262144)
                if mtp_max < 2 or mtp_max > 1048576:
                    raise ApiError(400, "invalid_mtp_max_context", "mtp_max_context must be between 2 and 1048576")
                args.extend(["--mtp=on", "--mtp-max-context", str(mtp_max)])
            elif draft_ready and spec_mode in ("auto", "dflash2"):
                quant = str(prefs.get("dflash2_quant") or "nf4")
                if quant not in ("nf4", "q2", "q1", "q3", "bf16"):
                    raise ApiError(400, "invalid_dflash2_quant", "unsupported DFlash 2 draft precision: " + quant)
                args.extend(["--dflash2-model", str(self.dflash_model_dir), "--dflash2-quant", quant])
                if prefs.get("dflash2_gpu_codebooks") is True:
                    args.append("--dflash2-gpu-codebooks")
            launch_context = int(prefs.get("context_length") or 4096)
            cpu_threads = int(prefs.get("cpu_threads") or 0)
            if launch_context != 4096:
                args.extend(["--context", str(launch_context)])
            if 1 <= cpu_threads <= 18:
                args.extend(["--cpu-threads", str(cpu_threads)])
            clean_env = dict(os.environ)
            clean_env["PYTHONUTF8"] = "1"
            if prefs.get("kv_cache_gpu", True) is True:
                clean_env["AILA_Q4E_KV_STREAM"] = "0"
                clean_env["AILA_Q35_KV_OFFLOAD"] = "0"
            else:
                clean_env["AILA_Q4E_KV_STREAM"] = "1"
                clean_env["AILA_Q35_KV_OFFLOAD"] = "1"
            # Explicit per-model environment options are authoritative over the
            # generic kv_cache_gpu mapping above.
            for env_name, env_value in (advanced.get("env") or {}).items():
                clean_env[env_name] = env_value
                # AilaServer scrubs process environment when constructing its
                # config; repeatable --env is the authoritative worker path.
                args.extend(["--env", env_name + "=" + env_value])
            progress_key = engine_progress.load_signature(requested, args, clean_env)
            expected_peak = self.engine_progress.recall(progress_key)
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
            with open(rec["process_log"], "ab", buffering=0) as log_handle:
                proc = subprocess.Popen(args, cwd=str(self.engine_exe.parent), env=clean_env, stdin=subprocess.DEVNULL, stdout=log_handle, stderr=subprocess.STDOUT, creationflags=flags, close_fds=True)
            rec["proc"] = proc
            rec["pid"] = proc.pid
            # A new generation invalidates only this target's compatibility memory.
            with self.log_lock:
                self.unsupported_chat_fields.pop(self.chat_capability_key(requested), None)
            self._engine_generation += 1
            generation = self._engine_generation
            rec["generation"] = generation
            rec["known_pids"] = process_tree_pids(proc.pid)
            rec["progress_sample"] = {"key": progress_key, "expected_peak_bytes": expected_peak, "observed_peak_bytes": 0}
            rec["status"].update(status="loading", state="loading", ready=False, managed=True, reason="started", pid=proc.pid, generation=generation, stop_kind=None, log_file=str(rec["log_path"]), args=args, model=str(model_dir), instance_id=instance_id, model_id=requested, model_dir=str(model_dir), port=port, url=rec["url"], models_url=rec["url"] + "/v1/models", health=None, health_code=None, progress=engine_lifecycle.make_progress("unknown", stageKey="starting"), load_config_source=profile_source, load_profile=copy.deepcopy(prefs), load_origin="jit" if jit else "manual", active_requests=0, idle_ttl_seconds=None)
            if jit:
                self._jit_publish_locked(rec)
            self.engine_instances[instance_id] = rec
            self._engine_revision += 1
            self._sync_engine_aliases()
            stderr_log("managed_engine_started model=" + requested + " instance=" + instance_id + " pid=" + str(proc.pid) + " port=" + str(port))
            self.log("Managed engine starting: %s [%s] (pid %s, port %s, context %s, profile %s)" % (requested, instance_id, proc.pid, port, launch_context, profile_source))
        return {"ok": True, "managed": True, "pid": proc.pid, "instance_id": instance_id, "model_id": requested, "port": port, "message": "engine loading", "state": "loading"}

    def _engine_progress_sample(self, rec, code=None, payload=None):
        """Read actual worker residency; never manufacture a percent from a stage."""
        tracker = rec.get("progress_sample")
        if not isinstance(tracker, dict):
            return engine_lifecycle.make_progress("unknown", stageKey="starting")
        native = engine_lifecycle.progress_from_native_health(code, payload)
        # Future native engines may expose real weight counters. Prefer those.
        if native.get("kind") == "measured":
            return native
        observed = engine_progress.sample_process_tree_peak_bytes(process_tree_pids(rec.get("pid")))
        if observed is not None and observed > tracker.get("observed_peak_bytes", 0):
            tracker["observed_peak_bytes"] = observed
        stage = str((payload or {}).get("init_stage") or "starting")
        if stage not in ("starting", "loading_llm"):
            stage = "loading_llm"
        return engine_lifecycle.measured_from_worker_peak(tracker.get("observed_peak_bytes", 0), tracker.get("expected_peak_bytes"), stage_key=stage)

    def _complete_engine_progress(self, rec, code, payload):
        """Learn the ready footprint and return the authoritative ready DTO."""
        tracker = rec.get("progress_sample") or {}
        observed = engine_progress.sample_process_tree_peak_bytes(process_tree_pids(rec.get("pid")))
        if observed is not None and observed > tracker.get("observed_peak_bytes", 0):
            tracker["observed_peak_bytes"] = observed
        peak = tracker.get("observed_peak_bytes", 0)
        if peak > 0 and tracker.get("key"):
            if self.engine_progress.record_success(tracker["key"], peak, rec.get("model_id", "")):
                tracker["expected_peak_bytes"] = max(peak, tracker.get("expected_peak_bytes") or 0)
        return engine_lifecycle.progress_from_native_health(code, payload)

    def _engine_failure_detail(self, rec):
        """Keep the native exit reason with the failed instance so the UI can explain it."""
        for field in ("process_log", "log_path"):
            path = rec.get(field)
            if not path:
                continue
            try:
                with open(path, "rb") as stream:
                    stream.seek(0, os.SEEK_END)
                    stream.seek(max(0, stream.tell() - 65536))
                    lines = stream.read().decode("utf-8", "replace").splitlines()
                for line in reversed(lines):
                    text = line.strip()
                    if not text or text.startswith("[") and "[ERROR]" not in text and "[FATAL]" not in text:
                        continue
                    if re.search(r"\[ERROR\]|\[FATAL\]|allocation failed|out of memory|CUDA error|win32_error=|failed to (?:start|load|initialize)|AilaServer:.*(?:failed|\berror\b|fatal|unable)", text, re.I):
                        return text[:600]
            except (OSError, TypeError, ValueError):
                continue
        return ""

    def wait_for_engine_ready(self, timeout=None, model_id=None, proc=None, pid=None, instance_id=None):
        raw_timeout = self.engine_ready_timeout if timeout is None else timeout
        if isinstance(raw_timeout, bool):
            raise ApiError(400, "bad_timeout", "timeout must be a positive finite number")
        try:
            effective_timeout = float(raw_timeout)
        except (TypeError, ValueError):
            raise ApiError(400, "bad_timeout", "timeout must be a positive finite number")
        if not math.isfinite(effective_timeout) or effective_timeout <= 0 or effective_timeout > MAX_ENGINE_READY_TIMEOUT:
            raise ApiError(400, "bad_timeout", "timeout must be a positive finite number up to " + str(int(MAX_ENGINE_READY_TIMEOUT)) + " seconds")
        with self.engine_lock:
            rec = self.engine_instances.get(str(instance_id)) if instance_id is not None else None
            if rec is None and instance_id is None and model_id is not None:
                rec = next((r for r in self.engine_instances.values() if r.get("model_id") == str(model_id)), None)
            if rec is None and model_id is None and instance_id is None:
                rec = next((r for r in self.engine_instances.values() if r.get("model_id") == self.engine_model_id), None) or self._representative_engine_locked()
            if rec is None:
                raise ApiError(409, "engine_not_running", "no managed engine is running")
            target_id = rec["instance_id"]
            if proc is None:
                proc = rec.get("proc")
            if pid is None:
                pid = rec.get("pid")
            port = rec.get("port")
        if proc is None or not pid:
            raise ApiError(409, "engine_not_running", "no managed engine is running")
        deadline = time.monotonic() + effective_timeout
        while True:
            if not owned_process_alive(proc, pid):
                with self.engine_lock:
                    current = self.engine_instances.get(target_id)
                    if current is rec and current.get("proc") is proc and current.get("pid") == pid and (current.get("status") or {}).get("state") != "stopping":
                        tracker = current.get("progress_sample") or {}
                        detail = self._engine_failure_detail(current)
                        current["status"].update(status="error", state="error", ready=False, managed=True, reason="engine_process_exited", pid=pid, progress=engine_lifecycle.make_progress("unknown", stageKey="exited"), observed_peak_bytes=tracker.get("observed_peak_bytes", 0), expected_peak_bytes=tracker.get("expected_peak_bytes"), error_detail=detail, error=detail)
                        self._engine_revision += 1
                        self._sync_engine_aliases()
                raise ApiError(500, "engine_exited", "managed engine process exited during model loading")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            code, payload = engine_health(self.engine_host, port, timeout=max(0.01, min(2.0, remaining)))
            state, reason = classify_engine_health(code, payload)
            if state == "ready":
                with self.engine_lock:
                    current = self.engine_instances.get(target_id)
                    if current is rec and current.get("proc") is proc and current.get("pid") == pid and (current.get("status") or {}).get("state") != "stopping":
                        tracker = current.get("progress_sample") or {}
                        current["status"].update(status="ready", state="ready", ready=True, managed=True, reason=reason, pid=pid, health=payload, health_code=code, progress=self._complete_engine_progress(current, code, payload), observed_peak_bytes=tracker.get("observed_peak_bytes", 0), expected_peak_bytes=tracker.get("expected_peak_bytes"), error_detail=None)
                        if current.get("jit_origin") and int(current.get("active_requests") or 0) <= 0:
                            # A cancelled admission does not make a still-loading model idle:
                            # its idle window begins only when it actually reaches ready.
                            current["last_activity"] = self._jit_now()
                        self._jit_publish_locked(current)
                        self._engine_revision += 1
                        self._sync_engine_aliases()
                stderr_log("managed_engine_ready model=" + rec["model_id"] + " instance=" + target_id + " pid=" + str(pid) + " port=" + str(port))
                self.log("Model ready: %s [%s] on port %s" % (rec["model_id"], target_id, port))
                return self.engine_status_payload()
            if state == "loading":
                with self.engine_lock:
                    current = self.engine_instances.get(target_id)
                    if current is rec and current.get("proc") is proc and current.get("pid") == pid and (current.get("status") or {}).get("state") != "stopping":
                        progress = self._engine_progress_sample(current, code, payload)
                        tracker = current.get("progress_sample") or {}
                        before = (current["status"].get("reason"), current["status"].get("progress"), current["status"].get("health_code"))
                        after = (reason, progress, code)
                        if before != after:
                            current["status"].update(status="loading", state="loading", ready=False, managed=True, reason=reason, pid=pid, health=payload, health_code=code, progress=progress, observed_peak_bytes=tracker.get("observed_peak_bytes", 0), expected_peak_bytes=tracker.get("expected_peak_bytes"))
                            self._engine_revision += 1
                        self._sync_engine_aliases()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            time.sleep(min(0.5, remaining))
        # A caller's wait deadline is not an engine failure. The owned supervisor
        # remains authoritative and the still-running instance keeps loading.
        raise ApiError(504, "engine_ready_timeout", "managed engine did not become ready within " + str(effective_timeout) + " seconds")

    def ensure_engine_monitor(self, model_id=None, instance_id=None):
        threads = []
        with self.engine_lock:
            if instance_id is not None:
                records = [self.engine_instances.get(str(instance_id))]
            elif model_id is not None:
                records = [r for r in self.engine_instances.values() if r.get("model_id") == str(model_id)]
            else:
                records = list(self.engine_instances.values())
            for rec in records:
                if not self.managed or not rec:
                    continue
                proc, pid = rec.get("proc"), rec.get("pid")
                thread = rec.get("monitor_thread")
                if proc is None or not pid or (rec.get("monitor_proc") is proc and thread is not None and thread.is_alive()):
                    continue
                thread = threading.Thread(target=self.monitor_engine_ready, args=(proc, pid, rec["model_id"], rec["instance_id"]), daemon=True, name="aili-engine-ready-monitor")
                rec["monitor_proc"] = proc
                rec["monitor_thread"] = thread
                threads.append(thread)
        for thread in threads:
            thread.start()

    def monitor_engine_ready(self, proc=None, pid=None, model_id=None, instance_id=None):
        if not self.managed or proc is None or not pid:
            return
        target_id = instance_id
        if target_id is None:
            with self.engine_lock:
                for mid, rec in self.engine_instances.items():
                    if rec.get("proc") is proc and rec.get("pid") == pid and (model_id is None or rec.get("model_id") == model_id):
                        target_id = rec["instance_id"]
                        break
        if target_id is None:
            return
        try:
            self.wait_for_engine_ready(model_id=model_id, instance_id=target_id, proc=proc, pid=pid)
        except ApiError as exc:
            stderr_log("managed_engine_monitor_error model=" + str(target_id) + ": " + exc.code + " " + exc.message)
        except Exception as exc:
            stderr_log("managed_engine_monitor_failed model=" + str(target_id) + ": " + repr(exc))

    def _publish_cleanup_failed(self, rec):
        with self.engine_lock:
            if self.engine_instances.get(rec["instance_id"]) is rec:
                rec["status"].update(status="error", state="error", ready=False, managed=True, reason="cleanup_failed", progress=engine_lifecycle.make_progress("unknown", stageKey="cleanup_failed"))
                self._engine_revision += 1
                self._sync_engine_aliases()

    def _finish_stop(self, rec, generation):
        try:
            result = self._stop_record(rec)
            rec["last_stop_result"] = result
            if not result.get("ok"):
                stderr_log("managed_engine_cleanup_failed model=%s pid=%s" % (rec.get("model_id"), rec.get("pid")))
        except Exception as exc:
            stderr_log("managed_engine_cleanup_exception model=%s: %r" % (rec.get("model_id"), exc))
            self._publish_cleanup_failed(rec)

    def _stop_record(self, rec):
        """Idempotent resource transaction for one owned instance only.

        A lease is returned only after the captured root+descendant process tree
        no longer exists AND the owned port stops accepting connections. Failure
        stays visible in the registry as cleanup_failed; never pop prematurely.
        """
        mid = rec["model_id"]
        iid = rec["instance_id"]
        proc, pid, port = rec.get("proc"), rec.get("pid"), rec.get("port")
        root_alive_before = bool(proc is not None and pid and owned_process_alive(proc, pid))
        known = set(rec.get("known_pids") or set())
        if pid:
            known |= process_tree_pids(pid)
            known.add(int(pid))
        rec["known_pids"] = known

        def refresh_tree():
            nonlocal known
            if pid:
                known |= process_tree_pids(pid)
                rec["known_pids"] = set(known)

        def live_pids():
            refresh_tree()
            alive = []
            for candidate in known:
                if not candidate:
                    continue
                # Reap the owned root first: Windows can still open a terminated
                # process object while our Popen handle retains it.
                if candidate == pid and proc is not None:
                    poll = getattr(proc, "poll", None)
                    if callable(poll) and poll() is not None:
                        continue
                if process_is_alive(candidate):
                    alive.append(candidate)
            return sorted(alive)

        if root_alive_before:
            try:
                if os.name == "nt":
                    proc.send_signal(signal.CTRL_BREAK_EVENT)
                else:
                    proc.terminate()
            except Exception:
                pass
        deadline = time.monotonic() + 6.0
        while time.monotonic() < deadline:
            if not live_pids():
                break
            time.sleep(0.2)
        # A dead parent does not imply a dead worker. Force every still-live
        # captured descendant by its own pid, not only the original root.
        for target_pid in sorted(live_pids(), reverse=True):
            stderr_log("managed_engine_stop_force model=%s pid=%s" % (mid, target_pid))
            if os.name == "nt":
                try:
                    subprocess.run(["taskkill", "/PID", str(target_pid), "/T", "/F"], creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=12)
                except Exception:
                    try:
                        os.kill(target_pid, signal.SIGTERM)
                    except Exception:
                        pass
            else:
                try:
                    os.kill(target_pid, signal.SIGTERM)
                except Exception:
                    pass
        deadline = time.monotonic() + 6.0
        alive = live_pids()
        while alive and time.monotonic() < deadline:
            time.sleep(0.2)
            alive = live_pids()
        if alive:
            self._publish_cleanup_failed(rec)
            return {"ok": False, "managed": True, "instance_id": iid, "model_id": mid, "state": "error", "reason": "cleanup_failed", "message": "engine process tree still alive", "detail": {"pids": alive, "port": port}}
        # The process tree is gone. Wait briefly for the listening socket to
        # finish closing before returning the port to the allocator.
        port_open = False
        if port:
            port_deadline = time.monotonic() + 2.0
            while True:
                port_open = port_is_open(self.engine_host, int(port), timeout=0.15)
                if not port_open or time.monotonic() >= port_deadline:
                    break
                time.sleep(0.1)
        if port_open:
            self._publish_cleanup_failed(rec)
            return {"ok": False, "managed": True, "instance_id": iid, "model_id": mid, "state": "error", "reason": "cleanup_failed", "message": "owned engine port is still listening", "detail": {"pid": pid, "port": port}}
        with self.engine_lock:
            if self.engine_instances.get(iid) is rec:
                self.engine_instances.pop(iid, None)
                self._engine_revision += 1
                self._sync_engine_aliases()
        stderr_log("managed_engine_stopped model=%s instance=%s pid=%s port=%s" % (mid, iid, pid, port))
        return {"ok": True, "managed": True, "instance_id": iid, "model_id": mid, "state": "stopped", "message": "engine stopped", "released": {"pid": pid, "port": port}}

    def request_stop_managed_engine(self, model_id=None, stop_kind=None, instance_id=None):
        """Publish stopping first and return promptly; actual cleanup is supervised."""
        with self.engine_lock:
            if instance_id is not None:
                rec = self.engine_instances.get(str(instance_id))
            elif model_id is not None:
                rec = next((r for r in self.engine_instances.values() if r.get("model_id") == str(model_id)), None)
            else:
                rec = next((r for r in self.engine_instances.values() if r.get("model_id") == self.engine_model_id), None) or self._representative_engine_locked()
            if rec is None:
                return {"ok": True, "accepted": True, "managed": False, "instance_id": instance_id, "model_id": model_id, "state": "stopped", "message": "engine already stopped", "revision": int(self._engine_revision)}
            mid = rec["model_id"]
            iid = rec["instance_id"]
            previous = str((rec.get("status") or {}).get("state") or "").lower()
            existing_thread = rec.get("stop_thread")
            if previous == "stopping" and existing_thread is not None and existing_thread.is_alive():
                return {"ok": True, "accepted": True, "managed": True, "instance_id": iid, "model_id": mid, "state": "stopping", "stop_kind": rec["status"].get("stop_kind"), "idempotent": True, "revision": int(self._engine_revision)}
            kind = stop_kind or ("cancel" if previous == "loading" else ("cleanup" if previous in ("error", "cleanup_failed") else "eject"))
            generation = rec.get("generation") or int(getattr(self, "_engine_generation", 0))
            rec["stop_previous_state"] = previous
            rec["status"].update(status="stopping", state="stopping", ready=False, managed=True, reason="stopping_requested", stop_kind=kind, progress=engine_lifecycle.make_progress("unknown", stageKey="stopping"))
            self._engine_revision += 1
            self._sync_engine_aliases()
            thread = threading.Thread(target=self._finish_stop, args=(rec, generation), daemon=True, name="aili-engine-stop-" + iid[:24])
            rec["stop_thread"] = thread
            thread.start()
            revision = int(self._engine_revision)
        return {"ok": True, "accepted": True, "managed": True, "instance_id": iid, "model_id": mid, "state": "stopping", "stop_kind": kind, "idempotent": False, "revision": revision}

    def stop_managed_engine(self, model_id=None, instance_id=None):
        """Synchronous compatibility entry used by internal callers/shutdown."""
        with self.engine_lock:
            if instance_id is not None:
                target = self.engine_instances.get(str(instance_id))
            elif model_id is not None:
                target = next((r for r in self.engine_instances.values() if r.get("model_id") == str(model_id)), None)
            else:
                target = next((r for r in self.engine_instances.values() if r.get("model_id") == self.engine_model_id), None) or self._representative_engine_locked()
            rec = target
        if rec is None:
            return self.request_stop_managed_engine(model_id, instance_id=instance_id)
        first = self.request_stop_managed_engine(rec["model_id"], instance_id=rec["instance_id"])
        thread = rec.get("stop_thread")
        if thread is not None:
            thread.join(timeout=24)
        with self.engine_lock:
            still_present = self.engine_instances.get(rec["instance_id"]) is rec
            result = rec.get("last_stop_result")
        if not still_present and result is None:
            return {"ok": True, "managed": True, "instance_id": rec["instance_id"], "model_id": rec["model_id"], "state": "stopped", "message": "engine stopped", "revision": int(self._engine_revision)}
        return result or {"ok": False, "managed": True, "instance_id": rec["instance_id"], "model_id": rec["model_id"], "state": "error", "reason": "cleanup_failed", "message": "engine cleanup did not finish"}

    def _stop_all_managed_engines(self):
        with self.engine_lock:
            records = list(self.engine_instances.values())
        return [self.stop_managed_engine(rec["model_id"], instance_id=rec["instance_id"]) for rec in records]

    def acquire_model_for_chat(self, model_id=None, cancel_event=None, instance_id=None):
        """Admit a managed inference request and hold one activity lease for its duration."""
        if not self.managed:
            return {"url": self.engine_url, "instance_id": None, "generation": None, "jit": False, "released": False}
        if cancel_event is not None and cancel_event.is_set():
            raise ApiError(499, "cancelled", "request cancelled")
        requested = str(model_id or "").strip()
        target_id = None
        lease = None
        try:
            with self.engine_lock:
                if instance_id is not None:
                    rec = self.engine_instances.get(str(instance_id))
                    if rec is None:
                        raise ApiError(409, "model_instance_not_loaded", "the selected model instance is no longer loaded: " + str(instance_id))
                    if requested and rec.get("model_id") != requested:
                        raise ApiError(409, "model_instance_mismatch", "the selected model instance does not serve the requested model")
                    requested = rec["model_id"]
                    state = str((rec.get("status") or {}).get("state") or "").lower()
                    if state == "ready":
                        return self._grant_chat_activity_locked(rec)
                    if state not in ("loading", "starting"):
                        raise ApiError(409, "model_instance_unavailable", "the selected model instance is not ready: " + str(instance_id))
                    target_id = rec["instance_id"]
                else:
                    if not requested:
                        for rec in self.engine_instances.values():
                            if rec.get("status", {}).get("ready") is True and rec.get("status", {}).get("state") == "ready":
                                return self._grant_chat_activity_locked(rec)
                        requested = self.engine_model_id
                    matches = [rec for rec in self.engine_instances.values() if rec.get("model_id") == requested]
                    ready = next((rec for rec in matches if rec.get("status", {}).get("ready") is True and rec.get("status", {}).get("state") == "ready"), None)
                    if ready is not None:
                        return self._grant_chat_activity_locked(ready)
                    loading = next((rec for rec in matches if str((rec.get("status") or {}).get("state") or "").lower() in ("loading", "starting")), None)
                    if loading is not None:
                        target_id = loading["instance_id"]
            if target_id is None:
                self.log("On-demand model request: %s" % requested)
                started = self.start_managed_engine(requested, reuse_existing=True, jit=True)
                target_id = started.get("instance_id")
            with self.engine_lock:
                rec = self.engine_instances.get(target_id)
                if rec is None:
                    raise ApiError(409, "model_instance_not_loaded", "the admitted model instance is no longer loaded: " + str(target_id))
                if str((rec.get("status") or {}).get("state") or "").lower() == "stopping":
                    raise ApiError(409, "engine_stopping", "the admitted model instance is stopping: " + str(target_id))
                lease = self._grant_chat_activity_locked(rec)
            self.ensure_engine_monitor(instance_id=target_id)
            if cancel_event is None:
                self.wait_for_engine_ready(model_id=requested, instance_id=target_id)
            else:
                # Waiting for a cold model is caller-cancellable. The owned loading
                # process stays supervised, but this request must not be forwarded
                # to the engine after its client has cancelled it.
                ready_timeout = min(float(self.engine_ready_timeout), MAX_ENGINE_READY_TIMEOUT)
                deadline = self._jit_now() + ready_timeout
                while True:
                    if cancel_event.is_set():
                        raise ApiError(499, "cancelled", "request cancelled")
                    remaining = deadline - self._jit_now()
                    if remaining <= 0:
                        raise ApiError(504, "engine_ready_timeout", "managed engine did not become ready within " + str(ready_timeout) + " seconds")
                    try:
                        self.wait_for_engine_ready(timeout=min(0.2, remaining), model_id=requested, instance_id=target_id)
                        break
                    except ApiError as exc:
                        if exc.code != "engine_ready_timeout":
                            raise
            with self.engine_lock:
                rec = self.engine_instances.get(target_id)
                if rec is None or rec.get("status", {}).get("state") != "ready":
                    raise ApiError(503, "engine_not_ready", "on-demand model did not become ready: " + target_id)
            return lease
        except BaseException:
            if lease is not None:
                self.release_chat_activity(lease)
            raise

    def ensure_model_for_chat(self, model_id=None, cancel_event=None, instance_id=None):
        """Compatibility admission helper returning the exact instance URL.

        Actual inference callers use acquire_model_for_chat() and retain its lease
        through the final response chunk so idle eviction cannot interrupt work.
        """
        lease = self.acquire_model_for_chat(model_id, cancel_event=cancel_event, instance_id=instance_id)
        try:
            return lease["url"]
        finally:
            self.release_chat_activity(lease)
    def engine_target_for_model(self, model_id=None, instance_id=None):
        if not self.managed:
            return self.engine_url
        requested = str(model_id or "").strip()
        with self.engine_lock:
            records = list(self.engine_instances.values())
            ready = [rec for rec in records if rec.get("status", {}).get("ready") is True and rec.get("status", {}).get("state") == "ready"]
            if instance_id is not None:
                rec = self.engine_instances.get(str(instance_id))
                if rec is None:
                    raise ApiError(409, "model_instance_not_loaded", "the selected model instance is no longer loaded: " + str(instance_id))
                if requested and rec.get("model_id") != requested:
                    raise ApiError(409, "model_instance_mismatch", "the selected model instance does not serve the requested model")
                if rec.get("status", {}).get("ready") is True and rec.get("status", {}).get("state") == "ready":
                    return rec["url"]
                raise ApiError(409, "model_instance_unavailable", "the selected model instance is not ready: " + str(instance_id))
            if requested:
                for rec in ready:
                    if rec.get("model_id") == requested:
                        return rec["url"]
                raise ApiError(409, "model_not_loaded", "model is not loaded: " + requested)
            if ready:
                rec = next((r for r in ready if r.get("model_id") == self.engine_model_id), ready[0])
                return rec["url"]
        raise ApiError(503, "engine_not_ready", "no managed model is ready")

    def shutdown(self):
        stop = getattr(self, "_jit_watch_stop", None)
        if stop is not None:
            stop.set()
        try:
            self.downloads.shutdown()
        except Exception:
            pass
        if self.managed:
            with self.engine_lock:
                instance_ids = list(self.engine_instances)
            for instance_id in instance_ids:
                result = self.stop_managed_engine(instance_id=instance_id)
                if not result.get("ok"):
                    stderr_log("managed_engine_stop_on_shutdown_failed: " + json.dumps(result, ensure_ascii=False))
        if self.server:
            threading.Thread(target=self.server.shutdown, daemon=True).start()

    def shutdown_after_response(self, handler):
        threading.Thread(target=self._shutdown_after_response_thread, args=(handler,), daemon=True, name="aili-shutdown-after-response").start()

    def _shutdown_after_response_thread(self, handler):
        time.sleep(0.05)
        try:
            handler.wfile.flush()
        except Exception:
            pass
        self.shutdown()


MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".png": "image/png",
    ".webp": "image/webp",
    ".txt": "text/plain; charset=utf-8",
}


def resolve_web_file(url_path):
    path = unquote(urlparse(url_path).path)
    if not path.startswith("/") or "\\" in path:
        raise ApiError(400, "bad_path", "invalid static path")
    relative = path.lstrip("/") or "index.html"
    try:
        target = (WEB_ROOT / relative).resolve(strict=False)
        target.relative_to(WEB_ROOT)
    except (OSError, ValueError):
        raise ApiError(403, "forbidden_path", "static path escapes web root")
    if target.is_dir():
        target = (target / "index.html").resolve(strict=False)
        try:
            target.relative_to(WEB_ROOT)
        except (OSError, ValueError):
            raise ApiError(403, "forbidden_path", "static path escapes web root")
    if not target.is_file():
        raise ApiError(404, "not_found", "static file not found")
    return target


def json_bytes(payload):
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")


def split_host_header(value):
    raw = str(value or "").strip()
    if not raw:
        return None, None
    if raw.startswith("["):
        end = raw.find("]")
        if end < 0:
            return None, None
        host, rest = raw[1:end].lower(), raw[end + 1:]
        if not rest:
            return host, None
        if not rest.startswith(":"):
            return None, None
        try:
            return host, int(rest[1:])
        except ValueError:
            return None, None
    if raw.count(":") == 1:
        host, port_text = raw.rsplit(":", 1)
        try:
            return host.strip().lower(), int(port_text)
        except ValueError:
            return None, None
    return raw.lower(), None


def origin_parts(value):
    try:
        parsed = urlparse(str(value or "").strip())
        host = parsed.hostname
        if parsed.scheme not in ("http", "https") or not host:
            return None
        return host.lower(), parsed.port
    except ValueError:
        return None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "Aila Ui/" + VERSION

    @property
    def app(self):
        return self.server.app

    def log_message(self, fmt, *args):
        stderr_log("%s - %s" % (self.address_string(), fmt % args))

    def _authorized(self):
        want = self.app.token
        if not want:
            return True
        return self.headers.get("X-AILI-Token") == want or self.headers.get("Authorization") == "Bearer " + want

    def _check_host(self):
        host, port = split_host_header(self.headers.get("Host"))
        if host not in LOOPBACK_HOSTS or (port is not None and port != self.app.port):
            raise ApiError(403, "forbidden_host", "request Host must be loopback")

    def _is_same_origin(self, value):
        host_header, _ = split_host_header(self.headers.get("Host"))
        parsed = origin_parts(value)
        if parsed is None or host_header not in LOOPBACK_HOSTS:
            return False
        host, port = parsed
        return host == host_header and port == self.app.port

    def _check_write_guard(self):
        self._check_host()
        if self.app.token:
            if not self._authorized():
                raise ApiError(401, "unauthorized", "missing or invalid token")
            return
        origin = self.headers.get("Origin")
        if origin is not None and not self._is_same_origin(origin):
            raise ApiError(403, "forbidden_origin", "cross-origin write rejected")
        site = self.headers.get("Sec-Fetch-Site")
        if site is not None and site.lower() not in ("same-origin", "none"):
            raise ApiError(403, "forbidden_origin", "cross-site write rejected")
        if origin is None and site is None:
            referer = self.headers.get("Referer")
            if referer and not self._is_same_origin(referer):
                raise ApiError(403, "forbidden_origin", "cross-origin write rejected")

    def _read_json(self):
        if self.headers.get("Transfer-Encoding") is not None:
            raise ApiError(400, "bad_request", "chunked request bodies are not supported")
        try:
            size = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            raise ApiError(400, "bad_request", "invalid Content-Length")
        if size <= 0:
            self._body_read = True
            return {}
        if size > 16 * 1024 * 1024:
            raise ApiError(413, "payload_too_large", "request body too large")
        raw = self.rfile.read(size)
        self._body_read = True
        try:
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise ApiError(400, "bad_json", "request body is not valid JSON")
        if not isinstance(value, dict):
            raise ApiError(400, "bad_json", "request body must be a JSON object")
        forbidden = {"token", "enginekey", "apikey", "authorization", "xailitoken"}
        normalized = ["".join(ch for ch in str(k).lower() if ch.isalnum()) for k in value]
        if forbidden.intersection(normalized):
            raise ApiError(400, "bad_request", "token fields must not be sent to the browser API")
        return value

    def _declared_body_size(self):
        """Return the declared body length, or None when it is invalid or chunked/unknown."""
        if self.headers.get("Transfer-Encoding") is not None:
            return None
        raw = self.headers.get("Content-Length")
        if raw is None:
            return 0
        try:
            size = int(raw)
        except ValueError:
            return None
        return size if size > 0 else 0

    def _drain_body(self, size):
        remaining = size
        try:
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 65536))
                if not chunk:
                    self._body_read = False
                    self.close_connection = True
                    return False
                remaining -= len(chunk)
        except OSError:
            self._body_read = False
            self.close_connection = True
            return False
        self._body_read = True
        return True

    def _discard_ignored_body(self):
        size = self._declared_body_size()
        if size == 0:
            self._body_read = True
            return
        if size is not None and size <= MAX_ERROR_BODY_DRAIN:
            self._drain_body(size)
            return
        self.close_connection = True

    def _finish_error_body(self):
        if getattr(self, "_body_read", False):
            return
        size = self._declared_body_size()
        if size is not None and 0 < size <= MAX_ERROR_BODY_DRAIN:
            self._drain_body(size)
        elif size is None or size > 0:
            self.close_connection = True

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "http://127.0.0.1:" + str(self.app.port))
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")

    def _send_json(self, status, payload):
        data = json_bytes(payload)
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def _send_static(self):
        target = resolve_web_file(self.path)
        data = target.read_bytes()
        # Only trust an explicitly content-addressed URL: updated assets get a new
        # query on the next boot, while returning warm launches skip re-downloading.
        cache_control = "no-store"
        versions = parse_qs(urlparse(self.path).query).get("v", [])
        if len(versions) == 1:
            digest = hashlib.sha256(data).hexdigest()
            if versions[0] in (digest[:12], digest):
                cache_control = "public, max-age=31536000, immutable"
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", MIME_TYPES.get(target.suffix.lower(), "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache_control)
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def _send_sse(self, iterator):
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        self._sse_started = True
        try:
            for event in iterator:
                if event == "__AILA_HEARTBEAT__":
                    # SSE comments keep streaming clients alive through a cold model load.
                    self.wfile.write(b": model-loading\n\n")
                    self.wfile.flush()
                    continue
                text = "[DONE]" if event is None else json.dumps(event, ensure_ascii=False)
                self.wfile.write(("data: " + text + "\n\n").encode("utf-8"))
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:
            stderr_log("sse_stream_error: " + repr(exc))
            code, message = Handler.upstream_error_detail(exc)
            try:
                self.wfile.write(("data: " + json.dumps({"error": {"code": code, "message": message}, "choices": [{"index": 0, "delta": {}, "finish_reason": "error"}]}, ensure_ascii=False) + "\n\n").encode("utf-8"))
            except Exception:
                pass
            try:
                self.wfile.flush()
            except Exception:
                pass
            try:
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_WR)
            except Exception:
                pass

    def dispatch(self, method):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        parts = path.split("/")
        is_api = path.startswith("/api/") or path.startswith("/v1/")
        if method == "GET":
            if is_api:
                self._check_host()
                if not self._authorized():
                    raise ApiError(401, "unauthorized", "missing or invalid token")
                if path.startswith("/v1/") and not self.app.server_enabled:
                    raise ApiError(503, "server_disabled", "local API server is disabled in Aila Studio")
            if path == "/api/health":
                return self._send_json(200, self.app.health())
            if path == "/api/version":
                return self._send_json(200, self.app.version())
            if path in ("/api/server/status", "/api/server"):
                return self._send_json(200, self.app.server_payload())
            if path == "/api/server/logs":
                try:
                    after = int(parse_qs(parsed.query).get("after", ["0"])[0] or 0)
                except ValueError:
                    raise ApiError(400, "bad_request", "after must be an integer")
                with self.app.log_lock:
                    entries = [x for x in self.app.logs if x["id"] > after]
                    latest = self.app.logs[-1]["id"] if self.app.logs else after
                return self._send_json(200, {"ok": True, "logs": entries, "latest": latest})
            if path == "/api/system":
                if not self.app.system_cache or time.time() - self.app.system_cache.get("_at", 0) > 10:
                    sampled = ext.system_info()
                    self.app.system_cache = dict(sampled, _at=time.time())
                    info = dict(sampled)
                else:
                    info = {k: v for k, v in self.app.system_cache.items() if k != "_at"}
                    info["cpu_usage"] = sample_cpu_usage()
                info["updated_at"] = now()
                return self._send_json(200, info)
            if path == "/api/library":
                scanned = ext.scan_library(self.app.models_root, str(self.app.model_dir or ""), str(self.app.dflash_model_dir or ""), str(self.app.legacy_download_dir))
                scanned["downloads_dir"] = str(self.app.downloads.download_dir)
                return self._send_json(200, scanned)
            if path == "/api/general/info":
                return self._send_json(200, self.app.general_info())
            if path == "/api/downloads":
                return self._send_json(200, self.app.downloads.snapshot())
            if path == "/api/downloads/config":
                return self._send_json(200, self.app.downloads.config())
            if path == "/api/mcp/config":
                try:
                    return self._send_json(200, mcp_config.read_config(DATA_DIR))
                except (OSError, ValueError) as exc:
                    raise ApiError(400, "mcp_config_unreadable", str(exc))
            if path == "/api/update/config":
                return self._send_json(200, self.app.updater.public_config())
            if path == "/api/settings":
                return self._send_json(200, self.app.settings_payload())
            if path == "/api/model-load-configs":
                return self._send_json(200, self.app.model_load_config_payload())
            if len(parts) == 4 and parts[1:3] == ["api", "model-load-configs"]:
                return self._send_json(200, self.app.model_load_config_payload(unquote(parts[3])))
            if path == "/api/models" or path == "/v1/models":
                return self._send_json(200, self.app.list_models())
            if path == "/api/engine/status":
                return self._send_json(200, self.app.engine_status_payload())
            if path == "/api/engine/config":
                with self.app.engine_lock:
                    return self._send_json(200, {
                        "managed": self.app.managed,
                        "engine_exe": str(self.app.engine_exe) if self.app.engine_exe else None,
                        "model_dir": str(self.app.model_dir) if self.app.model_dir else None,
                        "model_id": self.app.engine_model_id,
                        "host": self.app.engine_host,
                        "port": self.app.engine_port,
                        "context": self.app.engine_context,
                        "context_length": self.app.store.get_settings().get("context_length", 4096),
                        "sampling": {k: self.app.store.get_settings().get(k, [] if k == "stop" else None) for k in SAMPLING_KEYS},
                        "dflash_model_dir": str(self.app.dflash_model_dir) if self.app.dflash_model_dir else None,
                        "dflash2_model": str(self.app.dflash_model_dir) if self.app.dflash_model_dir else None,
                        "dflash2_enabled": bool(self.app.dflash_model_dir and (self.app.dflash_model_dir / "config.json").is_file() and (self.app.dflash_model_dir / "model.safetensors").is_file()),
                        "dflash2_configured": bool(self.app.dflash_model_dir and (self.app.dflash_model_dir / "config.json").is_file() and (self.app.dflash_model_dir / "model.safetensors").is_file()),
                        "dflash2_flag": "--dflash2-model",
                        "speculative_mode": self.app.store.get_settings().get("speculative_mode", "auto"),
                        "mtp_max_context": self.app.store.get_settings().get("mtp_max_context", 262144),
                        "dflash2_quant": self.app.store.get_settings().get("dflash2_quant", "nf4"),
                        "dflash2_gpu_codebooks": self.app.store.get_settings().get("dflash2_gpu_codebooks", False),
                        "engine_url": self.app.engine_url,
                        "ready_timeout_seconds": self.app.engine_ready_timeout,
                        "log_file": str(self.app.engine_log_path) if self.app.engine_log_path else None,
                        "context_hot_reload": False,
                    })
            if path == "/api/runtime":
                return self._send_json(200, self.app.runtime.snapshot())
            if path.startswith("/api/cancel-state"):
                rid = parse_qs(parsed.query).get("request_id", [""])[0]
                return self._send_json(200, {"state": self.app.cancels.snapshot(rid)})
            if path == "/api/sessions":
                return self._send_json(200, {"data": self.app.store.list_sessions()})
            if len(parts) == 5 and parts[1:3] == ["api", "sessions"] and parts[4] == "messages":
                return self._send_json(200, {"data": self.app.store.list_messages(parts[3])})
            if len(parts) == 4 and parts[1:3] == ["api", "sessions"]:
                return self._send_json(200, self.app.store.get_session(parts[3]))
            if path == "/api/discover/search":
                qs = parse_qs(parsed.query)
                try:
                    return self._send_json(200, ext.hf_search(qs.get("q", [""])[0], qs.get("sort", ["downloads"])[0], qs.get("limit", ["20"])[0]))
                except ConnectionError as exc:
                    raise ApiError(503, "discover_unreachable", str(exc))
                except (ValueError, LookupError) as exc:
                    raise ApiError(400, "discover_invalid", str(exc))
            if path == "/api/discover/model":
                qs = parse_qs(parsed.query)
                try:
                    return self._send_json(200, ext.hf_model(qs.get("repo", [""])[0]))
                except ConnectionError as exc:
                    raise ApiError(503, "discover_unreachable", str(exc))
                except PermissionError as exc:
                    raise ApiError(403, "discover_gated", str(exc))
                except (ValueError, LookupError) as exc:
                    raise ApiError(404 if isinstance(exc, LookupError) else 400, "discover_invalid", str(exc))
            return self._send_static()
        if method == "POST":
            if is_api:
                self._check_write_guard()
            body = self._read_json()
            if path in ("/api/chat/completions", "/v1/chat/completions") and not self.app.server_enabled:
                raise ApiError(503, "server_disabled", "local API server is disabled in Aila Studio")
            if path == "/api/server/toggle":
                return self._send_json(200, self.app.set_server_enabled(body.get("enabled", True)))
            if path == "/api/general/open-logs":
                try:
                    return self._send_json(200, self.app.open_app_logs())
                except OSError as exc:
                    raise ApiError(500, "general_open_logs_failed", str(exc))
            if path == "/api/general/models-dir":
                try:
                    return self._send_json(200, self.app.set_models_directory(body.get("path")))
                except ValueError as exc:
                    raise ApiError(400, "general_invalid_directory", str(exc))
                except RuntimeError as exc:
                    raise ApiError(409, "general_downloads_active", str(exc))
                except OSError as exc:
                    raise ApiError(500, "general_directory_failed", str(exc))
            if path == "/api/update/check":
                try:
                    return self._send_json(200, self.app.updater.check())
                except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as exc:
                    raise ApiError(400, "update_check_failed", str(exc))
            if path == "/api/update/apply":
                try:
                    result = self.app.updater.pull(bool(body.get("force")))
                    self.app.log(result.get("message", "Update pulled"))
                    return self._send_json(200, result)
                except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as exc:
                    raise ApiError(400, "update_pull_failed", str(exc))
            if path == "/api/update/config":
                try:
                    return self._send_json(200, self.app.updater.configure(body))
                except ValueError as exc:
                    raise ApiError(400, "update_config_invalid", str(exc))
            if path == "/api/downloads":
                try:
                    use_proxy = body.get("use_proxy", False)
                    if not isinstance(use_proxy, bool):
                        raise ValueError("use_proxy must be a boolean")
                    task = self.app.downloads.create(body.get("repo"), body.get("file"), body.get("revision") or "main", use_proxy=use_proxy)
                except ValueError as exc:
                    raise ApiError(400, "download_invalid", str(exc))
                self.app.log("Download queued: " + str(task.get("repo")) + " / " + str(task.get("file")))
                return self._send_json(201, {"ok": True, "task": task, "snapshot": self.app.downloads.snapshot()})
            if path == "/api/downloads/open-dir":
                try:
                    return self._send_json(200, self.app.downloads.open_dir())
                except OSError as exc:
                    raise ApiError(500, "download_open_failed", str(exc))
            if path == "/api/downloads/clear":
                return self._send_json(200, self.app.downloads.clear_completed())
            if path == "/api/runtime/check":
                self.app.runtime.refresh()
                return self._send_json(200, self.app.runtime.snapshot())
            if path == "/api/runtime/configure":
                try:
                    return self._send_json(200, self.app.runtime.configure(body))
                except runtime_manager.RuntimeBusy as exc:
                    raise ApiError(409, "engine_running", str(exc))
                except (ValueError, TypeError) as exc:
                    raise ApiError(400, "runtime_config_invalid", str(exc))
            if path == "/api/runtime/download":
                try:
                    job = self.app.runtime.start_download(body.get("version"))
                except (ValueError, TypeError) as exc:
                    raise ApiError(400, "runtime_download_invalid", str(exc))
                return self._send_json(202, {"ok": True, "job": job, "runtime": self.app.runtime.snapshot()})
            if path == "/api/runtime/select":
                try:
                    return self._send_json(200, self.app.runtime.select(body.get("version"), body.get("engine_exe")))
                except runtime_manager.RuntimeBusy as exc:
                    raise ApiError(409, "engine_running", str(exc))
                except (ValueError, TypeError) as exc:
                    raise ApiError(400, "runtime_select_invalid", str(exc))
            if path == "/api/runtime/preferences":
                subset = {k: body[k] for k in ("auto_update", "channel", "log_level", "native_protocol") if k in body}
                try:
                    return self._send_json(200, self.app.runtime.configure(subset))
                except runtime_manager.RuntimeBusy as exc:
                    raise ApiError(409, "engine_running", str(exc))
                except (ValueError, TypeError) as exc:
                    raise ApiError(400, "runtime_preferences_invalid", str(exc))
            if path == "/api/runtime/reveal":
                try:
                    return self._send_json(200, self.app.runtime.reveal(body.get("path")))
                except (ValueError, TypeError) as exc:
                    raise ApiError(400, "runtime_reveal_invalid", str(exc))
            if len(parts) == 6 and parts[1:4] == ["api", "runtime", "downloads"] and parts[5] == "cancel":
                try:
                    job = self.app.runtime.cancel_download(parts[4])
                except KeyError as exc:
                    raise ApiError(404, "runtime_download_not_found", str(exc))
                return self._send_json(200, {"ok": True, "job": job})
            if len(parts) == 5 and parts[1:3] == ["api", "downloads"]:
                task_id, action = parts[3], parts[4]
                try:
                    if action == "pause":
                        result = self.app.downloads.pause(task_id)
                    elif action == "resume":
                        result = self.app.downloads.resume(task_id)
                    elif action == "retry":
                        result = self.app.downloads.retry(task_id)
                    elif action == "cancel":
                        result = self.app.downloads.cancel(task_id)
                    elif action == "reveal":
                        result = self.app.downloads.reveal(task_id)
                    else:
                        raise ApiError(404, "not_found", "endpoint not found")
                except KeyError as exc:
                    raise ApiError(404, "download_not_found", str(exc))
                except ValueError as exc:
                    raise ApiError(409, "download_conflict", str(exc))
                except OSError as exc:
                    raise ApiError(500, "download_io_error", str(exc))
                return self._send_json(200, result if isinstance(result, dict) and "ok" in result else {"ok": True, "task": result})
            if path == "/api/shutdown":
                self.app.shutdown_after_response(self)
                self._send_json(200, {"ok": True})
                self.wfile.flush()
                return
            if path == "/api/engine/start":
                if not self.app.managed:
                    raise ApiError(409, "engine_not_managed", "managed engine lifecycle is disabled")
                timeout = self._parse_engine_timeout(body)
                model_id = body.get("model_id")
                if model_id is not None and (not isinstance(model_id, str) or not model_id.strip() or len(model_id) > 160):
                    raise ApiError(400, "bad_request", "model_id must be a non-empty string of at most 160 characters")
                started = self.app.start_managed_engine(model_id, load_override=body.get("load_config"))
                target_id = started.get("instance_id")
                self.app.ensure_engine_monitor(instance_id=target_id)
                if body.get("wait", True):
                    started["engine"] = self.app.wait_for_engine_ready(timeout, model_id=started.get("model_id"), instance_id=target_id)
                return self._send_json(200, started)
            if path == "/api/engine/stop":
                if not self.app.managed:
                    raise ApiError(409, "engine_not_managed", "managed engine lifecycle is disabled")
                model_id = body.get("model_id")
                if model_id is not None and (not isinstance(model_id, str) or not model_id.strip() or len(model_id) > 160):
                    raise ApiError(400, "bad_request", "model_id must be a non-empty string of at most 160 characters")
                instance_id = body.get("instance_id")
                if instance_id is not None and (not isinstance(instance_id, str) or not instance_id.strip() or len(instance_id) > 160):
                    raise ApiError(400, "bad_request", "instance_id must be a non-empty string of at most 160 characters")
                result = self.app.request_stop_managed_engine(model_id, instance_id=instance_id)
                return self._send_json(202 if result.get("state") == "stopping" else 200, result)
            if path == "/api/engine/wait":
                if not self.app.managed:
                    raise ApiError(409, "engine_not_managed", "managed engine lifecycle is disabled")
                model_id = body.get("model_id")
                if model_id is not None and (not isinstance(model_id, str) or not model_id.strip() or len(model_id) > 160):
                    raise ApiError(400, "bad_request", "model_id must be a non-empty string of at most 160 characters")
                instance_id = body.get("instance_id")
                if instance_id is not None and (not isinstance(instance_id, str) or not instance_id.strip() or len(instance_id) > 160):
                    raise ApiError(400, "bad_request", "instance_id must be a non-empty string of at most 160 characters")
                return self._send_json(200, self.app.wait_for_engine_ready(self._parse_engine_timeout(body), model_id=model_id, instance_id=instance_id))
            if path == "/api/sessions":
                return self._send_json(201, self.app.store.create_session(body.get("title"), body.get("model")))
            if len(parts) == 5 and parts[1:3] == ["api", "sessions"] and parts[4] == "messages":
                return self.handle_chat(self.app.store.get_session(parts[3])["model"], body, session_id=parts[3])
            if path in ("/api/chat/completions", "/v1/chat/completions"):
                return self.handle_chat(body.get("model"), body, session_id=body.get("session_id"))
            if path == "/api/uploads/images":
                try:
                    image = self.app.image_uploads.save(body.get("name"), body.get("mime"), body.get("data"))
                except image_uploads.ImageUploadError as exc:
                    raise ApiError(400, "invalid_image", str(exc))
                return self._send_json(201, {"ok": True, "image": image})
            if path == "/api/chat/cancel":
                rid = str(body.get("request_id") or "")
                return self._send_json(200, {"ok": self.app.cancels.cancel(rid), "request_id": rid})
            if path == "/api/recycle-bin/move":
                try:
                    result = recycle_bin.move_record(DATA_DIR, body.get("kind"), body.get("item"))
                except ValueError as exc:
                    raise ApiError(400, "recycle_bin_invalid", str(exc))
                except recycle_bin.RecycleBinError as exc:
                    raise ApiError(500, "recycle_bin_failed", str(exc))
                except OSError as exc:
                    raise ApiError(500, "recycle_bin_io_failed", str(exc))
                self.app.log("Moved deleted %s to Windows Recycle Bin: %s" % (result["kind"], result["id"]))
                return self._send_json(200, result)
            if len(parts) == 5 and parts[1:3] == ["api", "sessions"] and parts[4] == "stop":
                cancelled = self.app.cancels.cancel_session(parts[3])
                return self._send_json(200, {"ok": True, "session_id": parts[3], "cancelled": cancelled})
        if method == "PUT" and path == "/api/settings":
            self._check_write_guard()
            return self._send_json(200, self.app.settings_payload_after_update(self._read_json()))
        if method == "PUT" and len(parts) == 4 and parts[1:3] == ["api", "model-load-configs"]:
            self._check_write_guard()
            body = self._read_json()
            return self._send_json(200, self.app.save_model_load_config(unquote(parts[3]), body))
        if method == "DELETE" and len(parts) == 4 and parts[1:3] == ["api", "model-load-configs"]:
            self._check_write_guard()
            return self._send_json(200, self.app.remove_model_load_config(unquote(parts[3])))
        if method == "PUT" and path == "/api/mcp/config":
            self._check_write_guard()
            body = self._read_json()
            try:
                result = mcp_config.write_config(DATA_DIR, body.get("content"))
            except ValueError as exc:
                raise ApiError(400, "mcp_config_invalid", str(exc))
            except OSError as exc:
                raise ApiError(500, "mcp_config_write_failed", str(exc))
            self.app.log("Saved local mcp.json configuration")
            return self._send_json(200, result)
        if method == "PATCH" and len(parts) == 4 and parts[1:3] == ["api", "sessions"]:
            self._check_write_guard()
            return self._send_json(200, self.app.store.patch_session(parts[3], self._read_json()))
        if method == "DELETE" and len(parts) == 4 and parts[1:3] == ["api", "sessions"]:
            self._check_write_guard()
            return self._send_json(200, self.app.store.delete_session(parts[3]))
        if method == "DELETE" and len(parts) == 4 and parts[1:3] == ["api", "downloads"]:
            self._check_write_guard()
            delete_file = str(parse_qs(parsed.query).get("file", ["0"])[0]).lower() in ("1", "true", "yes")
            try:
                return self._send_json(200, self.app.downloads.remove(parts[3], delete_file))
            except KeyError as exc:
                raise ApiError(404, "download_not_found", str(exc))
            except ValueError as exc:
                raise ApiError(409, "download_conflict", str(exc))
        raise ApiError(404, "not_found", "endpoint not found")

    @staticmethod
    def _parse_engine_timeout(body):
        raw = body.get("timeout")
        if raw is None:
            return None
        if isinstance(raw, bool):
            raise ApiError(400, "bad_timeout", "timeout must be a positive finite number")
        try:
            value = float(raw)
        except (TypeError, ValueError):
            raise ApiError(400, "bad_timeout", "timeout must be a positive finite number")
        if not math.isfinite(value) or value <= 0 or value > MAX_ENGINE_READY_TIMEOUT:
            raise ApiError(400, "bad_timeout", "timeout must be a positive finite number up to " + str(int(MAX_ENGINE_READY_TIMEOUT)) + " seconds")
        return value

    @staticmethod
    def validate_chat_body(body):
        if not isinstance(body, dict):
            raise ApiError(400, "bad_request", "request body must be a JSON object")
        messages = body.get("messages")
        if not isinstance(messages, list) or not messages or len(messages) > 1000:
            raise ApiError(400, "bad_request", "messages must be a non-empty array of at most 1000 items")
        for index, message in enumerate(messages):
            if not isinstance(message, dict) or message.get("role") not in ("system", "user", "assistant", "tool"):
                raise ApiError(400, "bad_request", "messages[%d] has an invalid role" % index)
            content = message.get("content")
            if not isinstance(content, (str, list)) and not (content is None and message.get("tool_calls")):
                raise ApiError(400, "bad_request", "messages[%d].content must be a string or content-part array" % index)
        if not isinstance(body.get("stream", False), bool):
            raise ApiError(400, "bad_request", "stream must be a boolean")
        if "stream_options" in body:
            stream_options = body["stream_options"]
            if (not isinstance(stream_options, dict)
                    or set(stream_options) != {"include_usage"}
                    or not isinstance(stream_options.get("include_usage"), bool)):
                raise ApiError(400, "bad_request", "stream_options must be an object containing only boolean include_usage")
        for key in ("model", "session_id", "request_id", "reasoning_effort"):
            if key in body and body[key] is not None and (not isinstance(body[key], str) or len(body[key]) > 160):
                raise ApiError(400, "bad_request", key + " must be a string of at most 160 characters")
        if "request_id" in body and body["request_id"] == "":
            raise ApiError(400, "bad_request", "request_id cannot be empty")
        for key, low, high, integer in (
            ("temperature", 0, 2, False), ("top_p", 0, 1, False), ("top_k", 0, 200, True),
            ("max_tokens", 1, 131072, True), ("max_thinking_tokens", 1, 131072, True),
            ("frequency_penalty", -2, 2, False), ("presence_penalty", -2, 2, False),
            ("repetition_penalty", 0.1, 3, False), ("min_p", 0, 1, False),
        ):
            if key not in body:
                continue
            value = body[key]
            valid_number = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
            if not valid_number or (integer and not isinstance(value, int)) or not low <= value <= high:
                raise ApiError(400, "bad_request", key + " is outside the supported range or has the wrong type")
        if "enable_thinking" in body and not isinstance(body["enable_thinking"], bool):
            raise ApiError(400, "bad_request", "enable_thinking must be a boolean")
        if "stop" in body:
            stop = body["stop"]
            valid_stop = isinstance(stop, str) and len(stop) <= 512
            if isinstance(stop, list):
                valid_stop = len(stop) <= 4 and all(isinstance(item, str) and item and len(item) <= 512 for item in stop)
            if not valid_stop:
                raise ApiError(400, "bad_request", "stop must be a string or an array of up to four non-empty strings")

    def handle_chat(self, model, body, session_id=None):
        self.validate_chat_body(body)
        request_id = str(body.get("request_id") or uuid.uuid4().hex)
        messages = body.get("messages")
        try:
            messages = image_uploads.resolve_chat_messages(messages, self.app.image_uploads)
        except image_uploads.ImageUploadError as exc:
            raise ApiError(400, "invalid_image_reference", str(exc))
        requested_model = body.get("model")
        instance_id = body.get("instance_id")
        if instance_id is not None and (not isinstance(instance_id, str) or not instance_id.strip() or len(instance_id) > 160):
            raise ApiError(400, "bad_request", "instance_id must be a non-empty string of at most 160 characters")
        if session_id and not isinstance(session_id, str):
            raise ApiError(400, "bad_request", "session_id must be a string")
        user_final = messages[-1]
        user_content = None
        if session_id:
            if user_final.get("role") != "user":
                raise ApiError(400, "bad_request", "the final message must have role user")
            user_content = user_final.get("content")
            if not isinstance(user_content, str):
                user_content = json.dumps(user_content, ensure_ascii=False)
        event = self.app.cancels.register(request_id)
        chat_lease = None
        try:
            if session_id:
                self.app.cancels.bind_session(session_id, request_id, event)
                self.app.store.get_or_create_session(session_id, model=model)
                self.app.store.append_message(session_id, "user", user_content, request_id)
            effective_model = (model if isinstance(model, str) else "") or (requested_model if isinstance(requested_model, str) else "")
            if not effective_model:
                effective_model = self.app.models[0] if self.app.models else (self.app.engine_model_id if self.app.managed else "")
            payload = {"model": effective_model, "messages": messages, "stream": body.get("stream", False)}
            if instance_id is not None:
                payload["_aila_instance_id"] = instance_id
            for key in FORWARD_KEYS:
                if key in body:
                    payload[key] = body[key]
            capability_key = self.app.chat_capability_key(effective_model)
            with self.app.log_lock:
                unsupported_fields = tuple(self.app.unsupported_chat_fields.get(capability_key, ()))
            for key in unsupported_fields:
                payload.pop(key, None)
            # External requests are admission triggers. Unmanaged bridges keep their
            # read-only behavior; managed instances load before any upstream I/O.
            if self.app.managed and not payload["stream"]:
                chat_lease = self.app.acquire_model_for_chat(effective_model, cancel_event=event, instance_id=instance_id)
            self.app.log("Chat request started (" + str(payload["model"]) + ", stream=" + str(payload["stream"]).lower() + ")")
            if payload["stream"]:
                if self.app.managed:
                    return self._send_sse(self.stream_managed_request(payload, request_id, event, session_id, effective_model, instance_id))
                return self._send_sse(self.stream_upstream(payload, request_id, event, session_id))
            result = self.request_upstream(payload, event, request_id)
            self.app.log("Chat request completed (" + str(payload["model"]) + ")")
            if self.app.store.get_settings().get("separate_reasoning_content", True) is True:
                reasoning_split.separate_nonstream_result(result)
            if session_id and not event.is_set():
                text = extract_text(result)
                usage = extract_usage(result)
                self.app.store.append_message(session_id, "assistant", text, request_id, usage)
            result["request_id"] = request_id
            if event.is_set():
                result["cancelled"] = True
            return self._send_json(200, result)
        finally:
            if chat_lease is not None:
                self.app.release_chat_activity(chat_lease)
            if session_id:
                self.app.cancels.forget_session(session_id, request_id)
            self.app.cancels.unregister(request_id, event)

    @staticmethod
    def upstream_error_detail(exc):
        if isinstance(exc, ApiError):
            return exc.code, exc.message
        if isinstance(exc, urllib.error.HTTPError):
            cached = getattr(exc, "_aila_detail", None)
            detail = cached[:500] if cached is not None else (exc.read().decode("utf-8", "replace")[:500] if hasattr(exc, "read") else "")
            message = "inference engine returned HTTP " + str(exc.code)
            if detail:
                message += ": " + detail
            return "upstream_http_error", message
        if isinstance(exc, urllib.error.URLError):
            return "engine_unavailable", "inference engine is not reachable: " + str(exc.reason)
        if isinstance(exc, (OSError, ConnectionError, TimeoutError)):
            return "upstream_stream_error", "inference engine stream failed: " + repr(exc)
        return "upstream_error", "inference engine request failed: " + repr(exc)

    def upstream_request(self, payload):
        # Instance selection is a local routing instruction, never a native model parameter.
        wire_payload = {key: value for key, value in payload.items() if not str(key).startswith("_aila_")}
        data = json_bytes(wire_payload)
        return urllib.request.Request(
            self.app.engine_target_for_model(payload.get("model"), payload.get("_aila_instance_id")) + "/v1/chat/completions",
            data=data,
            headers=self.app.headers(),
            method="POST",
        )

    def drop_unsupported_optional_field(self, exc, payload):
        if not isinstance(exc, urllib.error.HTTPError) or exc.code != 400:
            return False
        try:
            raw = exc.read()
            detail = raw.decode("utf-8", "replace")
        except Exception:
            return False
        try:
            exc._aila_detail = detail
        except Exception:
            pass
        try:
            error = json.loads(detail).get("error")
        except (ValueError, AttributeError):
            return False
        if not isinstance(error, dict) or error.get("code") != "unsupported_parameter":
            return False
        field = error.get("param")
        if not isinstance(field, str) or field not in OPTIONAL_FORWARD_KEYS or field not in payload:
            return False
        payload.pop(field, None)
        self.app.note_unsupported_chat_field(field, payload.get("model"))
        return True

    def open_upstream(self, payload):
        # Retry only when the engine explicitly identifies a rejected optional extension.
        while True:
            req = self.upstream_request(payload)
            try:
                return OPENER.open(req, timeout=300)
            except urllib.error.HTTPError as exc:
                if not self.drop_unsupported_optional_field(exc, payload):
                    raise

    def request_upstream(self, payload, event, request_id):
        if event.is_set():
            raise ApiError(499, "cancelled", "request cancelled")
        resp = self.open_upstream(payload)
        self.app.cancels.bind_upstream(request_id, resp, event)
        try:
            raw = resp.read().decode("utf-8")
        except (OSError, ConnectionError):
            if not event.is_set():
                raise
            raw = ""
        finally:
            self.app.cancels.bind_upstream(request_id, None, event)
        if event.is_set():
            raise ApiError(499, "cancelled", "request cancelled")
        try:
            return json.loads(raw)
        except ValueError:
            raise ApiError(502, "bad_upstream", "upstream returned invalid JSON")

    def stream_managed_request(self, payload, request_id, event, session_id, model_id, instance_id=None):
        """Admit a streaming request without holding HTTP headers for minutes.

        Headers go out immediately; while the managed model cold-loads, the
        generator emits standard SSE comment heartbeats. No fake model token or
        choice is produced before the upstream is actually ready.
        """
        done = threading.Event()
        handoff = threading.Lock()
        outcome = {}
        def admit():
            lease = None
            try:
                lease = self.app.acquire_model_for_chat(model_id, cancel_event=event, instance_id=instance_id)
                with handoff:
                    # Cancel detection and lease parking must be atomic against the
                    # generator's cancellation branch, otherwise a cancel in this
                    # window leaves an unreleased lease and blocks idle TTL forever.
                    if not event.is_set() and not outcome.get("cancelled"):
                        outcome["target"] = lease["url"]
                        outcome["lease"] = lease
                        lease = None
            except BaseException as exc:
                outcome["error"] = exc
            finally:
                if lease is not None:
                    self.app.release_chat_activity(lease)
                done.set()
        threading.Thread(target=admit, daemon=True, name="aila-chat-model-admission").start()
        next_heartbeat = time.monotonic() + 5.0
        while not done.is_set():
            if event.is_set():
                break
            remaining = next_heartbeat - time.monotonic()
            if remaining <= 0:
                yield "__AILA_HEARTBEAT__"
                next_heartbeat = time.monotonic() + 5.0
                continue
            done.wait(min(0.2, remaining))
        if event.is_set():
            with handoff:
                outcome["cancelled"] = True
                parked = outcome.pop("lease", None)
            if parked is not None:
                self.app.release_chat_activity(parked)
            # Match stream_upstream's cancellation contract: a proper terminal
            # chunk plus [DONE], so OpenAI-compatible clients do not classify a
            # deliberate cancel as an abnormal provider EOF.
            yield {"id": request_id, "object": "chat.completion.chunk", "created": int(time.time()), "model": str(payload.get("model") or ""), "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}], "cancelled": True}
            yield None
            return
        if "error" in outcome:
            raise outcome["error"]
        lease = outcome.get("lease")
        try:
            yield from self.stream_upstream(payload, request_id, event, session_id)
        finally:
            if lease is not None:
                self.app.release_chat_activity(lease)

    def stream_upstream(self, payload, request_id, event, session_id):
        parts = []
        usage = {}
        finish_reason = None
        cancelled = False
        completed = False
        resp = None
        splitter = reasoning_split.ThinkTagSplitter() if self.app.store.get_settings().get("separate_reasoning_content", True) is True else None
        try:
            resp = self.open_upstream(payload)
            self.app.cancels.bind_upstream(request_id, resp, event)
            for raw_line in resp:
                if event.is_set():
                    cancelled = True
                    break
                line = raw_line.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                text = line[5:].strip()
                if text == "[DONE]":
                    completed = True
                    break
                try:
                    chunk = json.loads(text)
                except ValueError:
                    continue
                if isinstance(chunk, dict) and chunk.get("error"):
                    err = chunk["error"]
                    message = err.get("message") if isinstance(err, dict) else str(err)
                    code = err.get("code") if isinstance(err, dict) else None
                    raise ApiError(502, str(code or "upstream_stream_error"), "inference engine stream error: " + str(message or "unknown error"))
                choices = chunk.get("choices", [{}]) if isinstance(chunk, dict) else [{}]
                delta = choices[0].get("delta", {}) if choices and isinstance(choices[0], dict) else {}
                relay = {}
                piece = delta.get("content") or ""
                reasoning_piece = delta.get("reasoning_content") or ""
                if not isinstance(piece, str):
                    piece = ""
                if not isinstance(reasoning_piece, str):
                    reasoning_piece = ""
                if splitter is not None:
                    # Parse content incrementally: opening/closing tags may be split across SSE chunks.
                    if piece:
                        for channel, text in splitter.feed(piece):
                            wire_key = "reasoning_content" if channel == "reasoning" else "content"
                            relay[wire_key] = relay.get(wire_key, "") + text
                            if channel == "content":
                                parts.append(text)
                elif piece:
                    parts.append(piece)
                    relay["content"] = piece
                if reasoning_piece:
                    # Native reasoning stays untouched; tag-derived reasoning follows it if both occur.
                    relay["reasoning_content"] = reasoning_piece + relay.get("reasoning_content", "")
                if relay:
                    yield {"id": request_id, "object": "chat.completion.chunk", "created": int(time.time()), "model": str(payload.get("model") or ""), "choices": [{"index": 0, "delta": relay, "finish_reason": None}]}
                if choices and isinstance(choices[0], dict) and isinstance(choices[0].get("finish_reason"), str):
                    finish_reason = choices[0]["finish_reason"]
                if isinstance(chunk, dict) and isinstance(chunk.get("usage"), dict):
                    usage = chunk["usage"]
        except ApiError:
            raise
        except Exception as exc:
            if event.is_set():
                cancelled = True
            else:
                code, message = self.upstream_error_detail(exc)
                raise ApiError(502, code, message)
        finally:
            self.app.cancels.bind_upstream(request_id, None, event)
            if resp is not None:
                try:
                    resp.close()
                except Exception:
                    pass
        if not completed and not cancelled:
            raise ApiError(502, "upstream_stream_error", "inference engine stream ended without [DONE]")
        if splitter is not None and not cancelled:
            tail = {}
            for channel, text in splitter.finish():
                wire_key = "reasoning_content" if channel == "reasoning" else "content"
                tail[wire_key] = tail.get(wire_key, "") + text
                if channel == "content":
                    parts.append(text)
            if tail:
                yield {"id": request_id, "object": "chat.completion.chunk", "created": int(time.time()), "model": str(payload.get("model") or ""), "choices": [{"index": 0, "delta": tail, "finish_reason": None}]}
        if session_id and not cancelled and parts:
            self.app.store.append_message(session_id, "assistant", "".join(parts), request_id, usage)
        terminal = {"id": request_id, "object": "chat.completion.chunk", "created": int(time.time()), "model": str(payload.get("model") or ""), "choices": [{"index": 0, "delta": {}, "finish_reason": finish_reason or "stop"}], "usage": usage}
        if cancelled:
            terminal["cancelled"] = True
        yield terminal
        yield None

    def do_OPTIONS(self):
        self._body_read = False
        self._discard_ignored_body()
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()

    def do_GET(self):
        self.run("GET")

    def do_POST(self):
        self.run("POST")

    def do_PATCH(self):
        self.run("PATCH")

    def do_DELETE(self):
        self.run("DELETE")

    def do_PUT(self):
        self.run("PUT")

    def run(self, method):
        if getattr(self, "_sse_started", False):
            return
        self._body_read = False
        try:
            if method not in ("POST", "PUT", "PATCH"):
                self._discard_ignored_body()
            self.dispatch(method)
        except ApiError as exc:
            self._finish_error_body()
            self._send_json(exc.status, {"error": {"code": exc.code, "message": exc.message}})
        except urllib.error.HTTPError as exc:
            self._finish_error_body()
            cached = getattr(exc, "_aila_detail", None)
            detail = cached[:1000] if cached is not None else exc.read().decode("utf-8", "replace")[:1000]
            self._send_json(502, {"error": {"code": "upstream_http_error", "message": "inference engine returned HTTP " + str(exc.code), "detail": detail}})
        except urllib.error.URLError as exc:
            self._finish_error_body()
            self._send_json(502, {"error": {"code": "engine_unavailable", "message": "inference engine is not reachable", "detail": str(exc.reason)}})
        except Exception as exc:
            self._finish_error_body()
            stderr_log("unhandled " + self.command + " " + str(getattr(self, "path", "")) + "\n" + traceback.format_exc())
            self._send_json(500, {"error": {"code": "internal_error", "message": repr(exc)}})


def extract_text(result):
    choices = result.get("choices") if isinstance(result, dict) else None
    if isinstance(choices, list) and choices:
        message = choices[0].get("message") if isinstance(choices[0], dict) else None
        if isinstance(message, dict):
            return str(message.get("content") or "")
    return ""


def extract_usage(result):
    usage = result.get("usage") if isinstance(result, dict) else None
    return usage if isinstance(usage, dict) else {}


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, app):
        self.app = app
        super().__init__(address, Handler)


def parent_watchdog(parent_pid, stop, app=None):
    while not stop.is_set():
        if parent_pid <= 0:
            return
        if os.name == "nt" and parent_pid > 0:
            handle = None
            try:
                import ctypes
                kernel = ctypes.windll.kernel32
                kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
                kernel.OpenProcess.restype = ctypes.c_void_p
                kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
                kernel.WaitForSingleObject.restype = ctypes.c_uint32
                kernel.CloseHandle.argtypes = [ctypes.c_void_p]
                # SYNCHRONIZE (0x100000) + PROCESS_QUERY_LIMITED_INFORMATION (0x1000).
                handle = kernel.OpenProcess(0x101000, False, parent_pid)
                if not handle:
                    break
                if kernel.WaitForSingleObject(handle, 0) == 0:
                    break
            except Exception:
                break
            finally:
                if handle:
                    try:
                        kernel.CloseHandle(handle)
                    except Exception:
                        pass
        elif parent_pid > 0:
            try:
                os.kill(parent_pid, 0)
            except OSError:
                break
        stop.wait(1.0)
    if not stop.is_set():
        stderr_log("parent_watchdog: parent_pid=" + str(parent_pid) + " gone; stopping owned engine")
        stop.set()
        if app is not None:
            try:
                app.shutdown()
            except Exception as exc:
                stderr_log("parent_watchdog: shutdown_failed: " + repr(exc))
        threading.Thread(target=lambda: os._exit(0), daemon=True).start()


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Aila Ui local backend")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--parent-pid", type=int, default=0)
    parser.add_argument("--token", default="")
    parser.add_argument("--engine-url", default=os.environ.get("AILI_ENGINE_URL", DEFAULT_ENGINE_URL))
    parser.add_argument("--engine-key", default="")
    parser.add_argument("--model", action="append", default=[], dest="models", help="fallback model id; repeatable")
    parser.add_argument("--managed-engine", action="store_true", help="start and own the local inference engine")
    parser.add_argument("--managed-engine-exe", default="", help="path to AilaServer.exe")
    parser.add_argument("--model-dir", default="", help="path to the packaged model directory")
    parser.add_argument("--dflash-model-dir", default="", help="path to the separate DFlash 2 draft checkpoint directory; defaults to the sibling models directory")
    parser.add_argument("--engine-host", default="", help="loopback host used by the managed engine")
    parser.add_argument("--engine-port", type=int, default=0, help="internal engine port, default 8123")
    parser.add_argument("--model-id", default="", help="managed engine model id")
    parser.add_argument("--context", type=int, default=0, help="explicit managed engine context override; omitted by default to use upstream default 4096")
    parser.add_argument("--engine-ready-timeout", type=float, default=None, help="cold load timeout seconds, default 340")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    if args.host not in ("127.0.0.1", "localhost"):
        stderr_log("startup_failed: only loopback host is allowed")
        raise SystemExit(2)
    try:
        init_db()
        app = AppState(args)
        server = Server((args.host, args.port), app)
    except Exception as exc:
        stderr_log("startup_failed: " + repr(exc))
        raise
    app.server = server
    stop = threading.Event()
    if args.parent_pid > 0:
        threading.Thread(target=parent_watchdog, args=(args.parent_pid, stop, app), daemon=True, name="aili-parent-watchdog").start()
    stderr_log("listening host=" + str(args.host) + " port=" + str(server.server_address[1]) + " web_root=" + str(WEB_ROOT) + " data=" + str(DATA_DIR) + " managed_engine=" + str(app.managed))
    # Loading is an explicit user action. Keep the managed engine stopped on startup;
    # the picker starts one model on demand and /api/engine/start can add others.
    if app.managed:
        stderr_log("managed_engine_autostart_disabled")
    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        stderr_log("stopping: keyboard interrupt")
    except Exception as exc:
        stderr_log("server_error: " + repr(exc))
        raise
    finally:
        stop.set()
        try:
            app.shutdown()
        except Exception as exc:
            stderr_log("shutdown_failed: " + repr(exc))
        server.server_close()
        stderr_log("stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())