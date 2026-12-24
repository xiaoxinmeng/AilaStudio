#!/usr/bin/env python3
"""Aila Studio local backend: loopback-only control plane and OpenAI-compatible bridge.

Own data path, port and token are independent from the legacy Aila Studio.
By default it bridges an already running engine; in managed mode it can start
and stop the Aila engine it owns. The engine exposes /health, /v1/chat/completions
(SSE supported) and /v1/models.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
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
import mcp_config
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

NAME = "Aila Studio"
VERSION = "0.3.2"
DEFAULT_PORT = 8134
DEFAULT_HOST = "127.0.0.1"
DEFAULT_ENGINE_URL = "http://127.0.0.1:8123"
DEFAULT_MANAGED_MODEL_ID = "Qwen4-35B-A3B-BNB-NF4"
DFLASH_DRAFT_DIR_NAME = "Qwen4-35B-A3B-Dflash2"
DEFAULT_ENGINE_READY_TIMEOUT = 900.0
MAX_ENGINE_READY_TIMEOUT = 86400.0
MAX_ERROR_BODY_DRAIN = 64 * 1024
ROOT = Path(__file__).resolve().parent
RUNTIME_DIR = Path(os.environ.get("AILI_RUNTIME_DIR", str(ROOT.parent))).resolve()
WEB_ROOT = Path(os.environ.get("AILI_WEB_ROOT", str(RUNTIME_DIR / "web"))).resolve()
DATA_DIR = Path(os.environ.get("AILI_SERVER_DATA", str(ROOT / "data"))).resolve()
DB_PATH = DATA_DIR / "aili-server.sqlite3"
SETTINGS_PATH = DATA_DIR / "settings.json"
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost"})
SAMPLING_KEYS = ("temperature", "top_p", "max_tokens", "frequency_penalty", "presence_penalty", "top_k", "repetition_penalty", "min_p", "cpu_threads", "stop", "enable_thinking", "max_thinking_tokens", "reasoning_effort")
FORWARD_KEYS = ("temperature", "top_p", "max_tokens", "frequency_penalty", "presence_penalty", "top_k", "repetition_penalty", "min_p", "stop", "enable_thinking", "max_thinking_tokens", "reasoning_effort")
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
}
DEFAULT_SETTINGS = {k: v["default"] for k, v in SETTING_SPECS.items()}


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
            kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
            kernel.OpenProcess.restype = ctypes.c_void_p
            handle = kernel.OpenProcess(0x1000, False, pid)
            if not handle:
                return False
            kernel.CloseHandle.argtypes = [ctypes.c_void_p]
            kernel.CloseHandle(handle)
            return True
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
        self.cancels = CancelState()
        self.engine_lock = threading.RLock()
        self.engine_process = None
        self.engine_pid = None
        self.engine_log_path = None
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
        self.download_dir = Path(os.environ.get("AILA_DOWNLOADS_DIR") or str(DATA_DIR / "downloads")).resolve()
        self.downloads = download_manager.DownloadManager(
            self.download_dir,
            state_path=DATA_DIR / "downloads-state.json",
            allowed_hosts=download_manager.HF_HOSTS,
        )
        self.system_cache = {}
        self.log("Aila Studio control plane listening on http://%s:%s" % (self.host, self.port))
        self.log("OpenAI-compatible bridge available at /v1/chat/completions")

    def log(self, message, level="info"):
        with self.log_lock:
            seq = getattr(self, "_log_seq", 0) + 1
            self._log_seq = seq
            entry = {"id": seq, "time": time.strftime("%H:%M:%S"), "level": level, "message": str(message)[:600]}
            self.logs.append(entry)
            del self.logs[:-400]
        stderr_log(str(message))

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

    def list_models(self):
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
            payload = dict(self.engine_status)
        if not self.managed:
            # A development/bridge process can still be attached to an engine started elsewhere.
            # Probe /health read-only: never adopt, restart, or stop that external process.
            try:
                with OPENER.open(urllib.request.Request(self.engine_url + "/health"), timeout=1.0) as resp:
                    code = resp.getcode()
                    health = json.loads(resp.read().decode("utf-8", "replace"))
                    health = health if isinstance(health, dict) else {}
            except urllib.error.HTTPError as exc:
                code, health = exc.code, {}
            except Exception:
                code, health = 0, {}
            state, reason = classify_engine_health(code, health)
            if state == "ready":
                payload.update(status="ready", state="ready", ready=True, reason="external_engine_ready", health=health, health_code=code)
            elif state == "loading":
                payload.update(status="loading", state="loading", ready=False, reason="external_engine_loading", health=health, health_code=code)
        payload["uptime_seconds"] = round(time.time() - self.started_at, 3)
        return payload

    def start_managed_engine(self):
        with self.engine_lock:
            if owned_process_alive(self.engine_process, self.engine_pid):
                return {"ok": True, "managed": True, "pid": self.engine_pid, "message": "engine already started by Aila Ui", "state": self.engine_status.get("state")}
            if port_is_open(self.engine_host, self.engine_port):
                self.engine_status.update(status="unmanaged", state="unmanaged", ready=False, managed=False, reason="external_engine_port_in_use", pid=None)
                raise ApiError(409, "engine_port_in_use", "engine port already has a listener; refusing to kill an external engine")
            if self.engine_exe is None or not self.engine_exe.is_file():
                raise ApiError(500, "engine_exe_missing", "managed engine executable not found: " + str(self.engine_exe))
            if self.model_dir is None or not self.model_dir.is_dir():
                raise ApiError(500, "model_dir_missing", "managed model directory not found: " + str(self.model_dir))
            if self.dflash_model_dir is None or not (self.dflash_model_dir / "config.json").is_file() or not (self.dflash_model_dir / "model.safetensors").is_file():
                raise ApiError(500, "dflash_model_missing", "managed DFlash 2 drafter not found: " + str(self.dflash_model_dir))
            self.engine_log_path = DATA_DIR / "logs" / "engine.log"
            self.engine_log_path.parent.mkdir(parents=True, exist_ok=True)
            args = [
                str(self.engine_exe),
                "--model", str(self.model_dir),
                "--model-id", self.engine_model_id,
                "--host", str(self.engine_host),
                "--port", str(self.engine_port),
                "--log-file", str(self.engine_log_path),
            ]
            # DFlash 2 replaces built-in MTP for text-only requests, using the
            # separately installed official BF16 checkpoint with its default
            # online NF4 quantization and host-side selector codebooks.
            args.extend(["--dflash2-model", str(self.dflash_model_dir)])
            prefs = self.store.get_settings()
            launch_context = int(prefs.get("context_length") or 4096)
            cpu_threads = int(prefs.get("cpu_threads") or 0)
            if launch_context != 4096:
                args.extend(["--context", str(launch_context)])
            if 1 <= cpu_threads <= 18:
                args.extend(["--cpu-threads", str(cpu_threads)])
            clean_env = dict(os.environ)
            clean_env["PYTHONUTF8"] = "1"
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
            log_handle = open(DATA_DIR / "logs" / "engine-process.log", "ab", buffering=0)
            try:
                proc = subprocess.Popen(
                    args,
                    cwd=str(self.engine_exe.parent),
                    env=clean_env,
                    stdin=subprocess.DEVNULL,
                    stdout=log_handle,
                    stderr=subprocess.STDOUT,
                    creationflags=flags,
                    close_fds=True,
                )
            finally:
                log_handle.close()
            self.engine_process = proc
            self.engine_pid = proc.pid
            self.engine_status.update(status="loading", state="loading", ready=False, managed=True, reason="started", pid=proc.pid, log_file=str(self.engine_log_path), args=args, model=str(self.model_dir))
            # No proprietary priority boosting or scheduling overrides.
            stderr_log("managed_engine_started pid=" + str(proc.pid) + " port=" + str(self.engine_port))
            self.log("Managed engine starting: %s (pid %s, context %s)" % (self.engine_model_id, proc.pid, launch_context))
        return {"ok": True, "managed": True, "pid": self.engine_pid, "message": "engine loading", "state": "loading"}

    def wait_for_engine_ready(self, timeout=None):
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
            proc = self.engine_process
            pid = self.engine_pid
        if proc is None or not pid:
            raise ApiError(409, "engine_not_running", "no managed engine is running")
        deadline = time.monotonic() + effective_timeout
        while True:
            if not owned_process_alive(proc, pid):
                with self.engine_lock:
                    if self.engine_process is proc and self.engine_pid == pid:
                        self.engine_status.update(status="error", state="error", ready=False, managed=True, reason="engine_process_exited", pid=pid)
                raise ApiError(500, "engine_exited", "managed engine process exited during model loading")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            code, payload = engine_health(self.engine_host, self.engine_port, timeout=max(0.01, min(2.0, remaining)))
            state, reason = classify_engine_health(code, payload)
            if state == "ready":
                with self.engine_lock:
                    if self.engine_process is proc and self.engine_pid == pid:
                        self.engine_status.update(status="ready", state="ready", ready=True, managed=True, reason=reason, pid=pid, health=payload, health_code=code)
                stderr_log("managed_engine_ready pid=" + str(pid) + " port=" + str(self.engine_port))
                self.log("Model ready: %s on port %s" % (self.engine_model_id, self.engine_port))
                return self.engine_status_payload()
            if state == "loading":
                with self.engine_lock:
                    if self.engine_process is proc and self.engine_pid == pid:
                        self.engine_status.update(status="loading", state="loading", ready=False, managed=True, reason=reason, pid=pid, health=payload, health_code=code)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            time.sleep(min(0.5, remaining))
        with self.engine_lock:
            if self.engine_process is proc and self.engine_pid == pid:
                self.engine_status.update(status="error", state="error", ready=False, managed=True, reason="ready_timeout", pid=pid)
        raise ApiError(504, "engine_ready_timeout", "managed engine did not become ready within " + str(effective_timeout) + " seconds")

    def ensure_engine_monitor(self):
        with self.engine_lock:
            proc = self.engine_process
            pid = self.engine_pid
            if not self.managed or proc is None or not pid:
                return None
            thread = self.engine_monitor_thread
            if self.engine_monitor_proc is proc and thread is not None and thread.is_alive():
                return thread
            thread = threading.Thread(target=self.monitor_engine_ready, args=(proc, pid), daemon=True, name="aili-engine-ready-monitor")
            self.engine_monitor_proc = proc
            self.engine_monitor_thread = thread
            thread.start()
            return thread

    def monitor_engine_ready(self, proc=None, pid=None):
        with self.engine_lock:
            if proc is None:
                proc = self.engine_process
            if pid is None:
                pid = self.engine_pid
        if not self.managed or proc is None or not pid:
            return
        try:
            self.wait_for_engine_ready()
        except ApiError as exc:
            with self.engine_lock:
                current = self.engine_process
                current_pid = self.engine_pid
            if current is proc and current_pid == pid:
                stderr_log("managed_engine_monitor_error: " + exc.code + " " + exc.message)
        except Exception as exc:
            stderr_log("managed_engine_monitor_failed: " + repr(exc))

    def stop_managed_engine(self):
        with self.engine_lock:
            pid = self.engine_pid
            proc = self.engine_process
            if proc is None or not pid:
                self.engine_status.update(status="unmanaged", state="unmanaged", ready=False, managed=False, reason="no_engine_started_by_aili", pid=None)
                return {"ok": True, "managed": False, "message": "no engine started by Aila Ui"}
            if not process_is_alive(pid):
                self.engine_process = None
                self.engine_pid = None
                self.engine_status.update(status="offline", state="offline", ready=False, managed=False, reason="already_stopped", pid=None)
                return {"ok": True, "managed": True, "message": "engine already stopped"}
            try:
                if os.name == "nt":
                    proc.send_signal(signal.CTRL_BREAK_EVENT)
                else:
                    proc.terminate()
            except Exception:
                pass
        deadline = time.monotonic() + 6.0
        while time.monotonic() < deadline:
            if not owned_process_alive(proc, pid):
                with self.engine_lock:
                    self.engine_process = None
                    self.engine_pid = None
                    self.engine_status.update(status="offline", state="offline", ready=False, managed=False, reason="stopped_by_aili", pid=None)
                stderr_log("managed_engine_stopped pid=" + str(pid))
                return {"ok": True, "managed": True, "message": "engine stopped"}
            time.sleep(0.2)
        with self.engine_lock:
            still_owned = self.engine_process is proc and owned_process_alive(proc, pid)
        if still_owned:
            stderr_log("managed_engine_stop_graceful_timeout pid=" + str(pid) + "; forcing owned process")
            if os.name == "nt":
                try:
                    subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=12)
                except Exception:
                    pass
            else:
                try:
                    proc.kill()
                except Exception:
                    pass
        deadline = time.monotonic() + 4.0
        while time.monotonic() < deadline:
            if not owned_process_alive(proc, pid):
                with self.engine_lock:
                    if self.engine_process is proc:
                        self.engine_process = None
                        self.engine_pid = None
                        self.engine_status.update(status="offline", state="offline", ready=False, managed=False, reason="stopped_by_aili", pid=None)
                stderr_log("managed_engine_stopped pid=" + str(pid))
                return {"ok": True, "managed": True, "message": "engine stopped"}
            time.sleep(0.2)
        return {"ok": False, "managed": True, "message": "engine still exiting", "detail": {"pid": pid}}

    def shutdown(self):
        try:
            self.downloads.shutdown()
        except Exception:
            pass
        if self.managed and self.engine_process is not None:
            result = self.stop_managed_engine()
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
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", MIME_TYPES.get(target.suffix.lower(), "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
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
                root = os.environ.get("AILA_MODELS_DIR") or (str(self.app.model_dir.parent) if self.app.model_dir else str(RUNTIME_DIR.parent / "models"))
                downloads = os.environ.get("AILA_DOWNLOADS_DIR") or str(DATA_DIR / "downloads")
                return self._send_json(200, ext.scan_library(root, str(self.app.model_dir or ""), str(self.app.dflash_model_dir or ""), downloads))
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
                        "dflash2_enabled": bool(self.app.dflash_model_dir),
                        "dflash2_flag": "--dflash2-model",
                        "engine_url": self.app.engine_url,
                        "ready_timeout_seconds": self.app.engine_ready_timeout,
                        "log_file": str(self.app.engine_log_path) if self.app.engine_log_path else None,
                        "context_hot_reload": False,
                    })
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
                    task = self.app.downloads.create(body.get("repo"), body.get("file"), body.get("revision") or "main")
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
                started = self.app.start_managed_engine()
                self.app.ensure_engine_monitor()
                if body.get("wait", True):
                    started["engine"] = self.app.wait_for_engine_ready(timeout)
                return self._send_json(200, started)
            if path == "/api/engine/stop":
                if not self.app.managed:
                    raise ApiError(409, "engine_not_managed", "managed engine lifecycle is disabled")
                return self._send_json(200, self.app.stop_managed_engine())
            if path == "/api/engine/wait":
                if not self.app.managed:
                    raise ApiError(409, "engine_not_managed", "managed engine lifecycle is disabled")
                return self._send_json(200, self.app.wait_for_engine_ready(self._parse_engine_timeout(body)))
            if path == "/api/sessions":
                return self._send_json(201, self.app.store.create_session(body.get("title"), body.get("model")))
            if len(parts) == 5 and parts[1:3] == ["api", "sessions"] and parts[4] == "messages":
                return self.handle_chat(self.app.store.get_session(parts[3])["model"], body, session_id=parts[3])
            if path in ("/api/chat/completions", "/v1/chat/completions"):
                return self.handle_chat(body.get("model"), body, session_id=body.get("session_id"))
            if path == "/api/chat/cancel":
                rid = str(body.get("request_id") or "")
                return self._send_json(200, {"ok": self.app.cancels.cancel(rid), "request_id": rid})
            if len(parts) == 5 and parts[1:3] == ["api", "sessions"] and parts[4] == "stop":
                cancelled = self.app.cancels.cancel_session(parts[3])
                return self._send_json(200, {"ok": True, "session_id": parts[3], "cancelled": cancelled})
        if method == "PUT" and path == "/api/settings":
            self._check_write_guard()
            return self._send_json(200, self.app.settings_payload_after_update(self._read_json()))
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
        requested_model = body.get("model")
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
        try:
            if session_id:
                self.app.cancels.bind_session(session_id, request_id, event)
                self.app.store.get_or_create_session(session_id, model=model)
                self.app.store.append_message(session_id, "user", user_content, request_id)
            effective_model = (model if isinstance(model, str) else "") or (requested_model if isinstance(requested_model, str) else "")
            if not effective_model:
                effective_model = self.app.models[0] if self.app.models else (self.app.engine_model_id if self.app.managed else "")
            payload = {"model": effective_model, "messages": messages, "stream": body.get("stream", False)}
            for key in FORWARD_KEYS:
                if key in body:
                    payload[key] = body[key]
            self.app.log("Chat request started (" + str(payload["model"]) + ", stream=" + str(payload["stream"]).lower() + ")")
            if payload["stream"]:
                return self._send_sse(self.stream_upstream(payload, request_id, event, session_id))
            result = self.request_upstream(payload, event, request_id)
            self.app.log("Chat request completed (" + str(payload["model"]) + ")")
            if session_id and not event.is_set():
                text = extract_text(result)
                usage = extract_usage(result)
                self.app.store.append_message(session_id, "assistant", text, request_id, usage)
            result["request_id"] = request_id
            if event.is_set():
                result["cancelled"] = True
            return self._send_json(200, result)
        finally:
            if session_id:
                self.app.cancels.forget_session(session_id, request_id)
            self.app.cancels.unregister(request_id, event)

    @staticmethod
    def upstream_error_detail(exc):
        if isinstance(exc, ApiError):
            return exc.code, exc.message
        if isinstance(exc, urllib.error.HTTPError):
            detail = exc.read().decode("utf-8", "replace")[:500] if hasattr(exc, "read") else ""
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
        data = json_bytes(payload)
        return urllib.request.Request(
            self.app.engine_url + "/v1/chat/completions",
            data=data,
            headers=self.app.headers(),
            method="POST",
        )

    def request_upstream(self, payload, event, request_id):
        req = self.upstream_request(payload)
        resp = OPENER.open(req, timeout=300)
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

    def stream_upstream(self, payload, request_id, event, session_id):
        req = self.upstream_request(payload)
        parts = []
        usage = {}
        finish_reason = None
        cancelled = False
        completed = False
        resp = None
        try:
            resp = OPENER.open(req, timeout=300)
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
                if piece:
                    parts.append(piece)
                    relay["content"] = piece
                if reasoning_piece:
                    relay["reasoning_content"] = reasoning_piece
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
            detail = exc.read().decode("utf-8", "replace")[:1000]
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
    if app.managed:
        try:
            started = app.start_managed_engine()
            stderr_log("managed_engine_start " + json.dumps(started, ensure_ascii=False))
        except ApiError as exc:
            stderr_log("managed_engine_start_failed: " + exc.code + " " + exc.message)
        else:
            app.ensure_engine_monitor()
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
