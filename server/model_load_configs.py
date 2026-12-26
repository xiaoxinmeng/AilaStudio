"""Persistent per-model launch profiles for Aila Studio managed engines.

The JSON file is backend-owned.  Writes are atomic and every launch consumes a
fresh validated snapshot so a profile edit never mutates a running instance.
"""
from __future__ import annotations

import copy
import json
import os
import re
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path

if os.name == "nt":
    import msvcrt
else:
    import fcntl

VERSION = 1
BASIC_KEYS = ("context_length", "cpu_threads", "speculative_mode", "mtp_max_context", "dflash2_quant", "dflash2_gpu_codebooks", "kv_cache_gpu")
ADVANCED_KEYS = ("backend", "worker", "kv_type", "prefill_chunk_size", "sessions", "decode_batch_size", "ple_host_ram", "env")
ENV_NAME = re.compile(r"^AILA_[A-Z0-9_]+$")
TOKEN = re.compile(r"^[A-Za-z0-9_.-]{1,80}$")


class ModelLoadConfigError(ValueError):
    pass


_PROCESS_LOCKS = {}
_PROCESS_LOCKS_GUARD = threading.Lock()


def _process_lock_for(path):
    """Serialize every store object for one file inside this process."""
    key = os.path.normcase(os.path.abspath(str(path)))
    with _PROCESS_LOCKS_GUARD:
        return _PROCESS_LOCKS.setdefault(key, threading.RLock())


def _integer(value, name, minimum, maximum):
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum or value > maximum:
        raise ModelLoadConfigError(name + " must be an integer from " + str(minimum) + " to " + str(maximum))
    return value


def _boolean(value, name):
    if not isinstance(value, bool):
        raise ModelLoadConfigError(name + " must be a boolean")
    return value


def _choice(value, name, choices):
    if not isinstance(value, str) or value not in choices:
        raise ModelLoadConfigError(name + " must be one of: " + ", ".join(choices))
    return value


def validate(patch, base=None):
    """Validate a partial profile and merge it over base (deep for options)."""
    if not isinstance(patch, dict):
        raise ModelLoadConfigError("profile must be a JSON object")
    merged = copy.deepcopy(base) if isinstance(base, dict) else {}
    unknown = set(patch) - set(BASIC_KEYS) - {"advanced"}
    if unknown:
        raise ModelLoadConfigError("unknown launch profile fields: " + ", ".join(sorted(unknown)))
    if "context_length" in patch:
        merged["context_length"] = _integer(patch["context_length"], "context_length", 512, 1048576)
    if "cpu_threads" in patch:
        merged["cpu_threads"] = _integer(patch["cpu_threads"], "cpu_threads", 0, 18)
    if "speculative_mode" in patch:
        merged["speculative_mode"] = _choice(patch["speculative_mode"], "speculative_mode", ("auto", "off", "mtp", "dflash2"))
    if "mtp_max_context" in patch:
        merged["mtp_max_context"] = _integer(patch["mtp_max_context"], "mtp_max_context", 2, 1048576)
    if "dflash2_quant" in patch:
        merged["dflash2_quant"] = _choice(patch["dflash2_quant"], "dflash2_quant", ("nf4", "q2", "q1", "q3", "bf16"))
    if "dflash2_gpu_codebooks" in patch:
        merged["dflash2_gpu_codebooks"] = _boolean(patch["dflash2_gpu_codebooks"], "dflash2_gpu_codebooks")
    if "kv_cache_gpu" in patch:
        merged["kv_cache_gpu"] = _boolean(patch["kv_cache_gpu"], "kv_cache_gpu")
    if "advanced" in patch:
        incoming = patch["advanced"]
        if not isinstance(incoming, dict):
            raise ModelLoadConfigError("advanced must be a JSON object")
        bad = set(incoming) - set(ADVANCED_KEYS)
        if bad:
            raise ModelLoadConfigError("unknown advanced launch fields: " + ", ".join(sorted(bad)))
        advanced = merged.setdefault("advanced", {})
        for key in ("backend", "kv_type"):
            if key in incoming:
                value = incoming[key]
                if not isinstance(value, str) or not TOKEN.fullmatch(value):
                    raise ModelLoadConfigError("advanced." + key + " must be a short token")
                advanced[key] = value
        if "worker" in incoming:
            value = incoming["worker"]
            if not isinstance(value, str) or len(value) > 1024 or any(c in value for c in ("\x00", "\r", "\n")):
                raise ModelLoadConfigError("advanced.worker must be a single-line path")
            advanced["worker"] = value
        if "kv_type" in incoming and incoming["kv_type"] not in ("int8", "f16", "bf16", "auto"):
            raise ModelLoadConfigError("advanced.kv_type is not supported")
        for key, lo, hi in (("prefill_chunk_size", 128, 131072), ("sessions", 1, 64), ("decode_batch_size", 1, 64)):
            if key in incoming:
                advanced[key] = _integer(incoming[key], "advanced." + key, lo, hi)
        if "ple_host_ram" in incoming:
            advanced["ple_host_ram"] = _boolean(incoming["ple_host_ram"], "advanced.ple_host_ram")
        if "env" in incoming:
            env = incoming["env"]
            if not isinstance(env, dict):
                raise ModelLoadConfigError("advanced.env must be a JSON object")
            clean_env = advanced.setdefault("env", {})
            for key, value in env.items():
                if not isinstance(key, str) or not ENV_NAME.fullmatch(key):
                    raise ModelLoadConfigError("advanced.env names must be AILA_* uppercase variables")
                if not isinstance(value, str) or len(value) > 512 or any(c in value for c in ("\x00", "\r", "\n")):
                    raise ModelLoadConfigError("advanced.env values must be single-line strings")
                clean_env[key] = value
    return merged


def from_global(settings):
    """Legacy fallback: global settings used before per-model profiles existed."""
    source = settings if isinstance(settings, dict) else {}
    return validate({key: source[key] for key in BASIC_KEYS if key in source})


class ModelLoadConfigStore:
    """File-backed profiles shared safely by independently running backends.

    The in-process lock serializes threads and store objects.  The sidecar
    file lock covers read-modify-write operations across backend processes;
    every mutation starts from the latest on-disk snapshot and only commits
    its in-memory snapshot after the atomic replace succeeds.
    """
    LOCK_TIMEOUT_SECONDS = 15.0

    def __init__(self, path):
        self.path = Path(path)
        self._lock = _process_lock_for(self.path)
        self.models = {}
        self.load_error = None
        self._load()

    def _read_validated(self):
        try:
            text = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return {}
        try:
            raw = json.loads(text)
            if not isinstance(raw, dict) or raw.get("version") != VERSION or not isinstance(raw.get("models"), dict):
                raise ModelLoadConfigError("unsupported model load profile file")
            checked = {}
            for model_id, profile in raw["models"].items():
                if not isinstance(model_id, str) or not model_id.strip() or len(model_id) > 160:
                    raise ModelLoadConfigError("invalid model id in profile file")
                checked[model_id] = validate(profile)
            return checked
        except ValueError as exc:
            raise ModelLoadConfigError(str(exc)) from exc

    def _load(self):
        try:
            checked = self._read_validated()
        except (OSError, ValueError) as exc:
            self.load_error = str(exc) or type(exc).__name__
            self.models = {}
        else:
            self.models = checked
            self.load_error = None

    @contextmanager
    def _file_lock(self):
        """Exclusive inter-process lock using a never-replaced sidecar file."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        lock_path = self.path.with_name(self.path.name + ".lock")
        fd = os.open(str(lock_path), os.O_RDWR | os.O_CREAT, 0o600)
        locked = False
        try:
            if os.name == "nt":
                if os.fstat(fd).st_size == 0:
                    os.write(fd, b"\0")
                deadline = time.monotonic() + self.LOCK_TIMEOUT_SECONDS
                while True:
                    os.lseek(fd, 0, os.SEEK_SET)
                    try:
                        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                        locked = True
                        break
                    except OSError as exc:
                        if time.monotonic() >= deadline:
                            raise OSError("timed out waiting for profile file lock: " + str(lock_path)) from exc
                        time.sleep(0.01)
            else:
                fcntl.flock(fd, fcntl.LOCK_EX)
                locked = True
            yield
        finally:
            try:
                if locked:
                    if os.name == "nt":
                        os.lseek(fd, 0, os.SEEK_SET)
                        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                    else:
                        fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)

    def _refresh_locked(self):
        """Make memory follow the latest committed file; report read health."""
        try:
            checked = self._read_validated()
        except (OSError, ValueError) as exc:
            self.load_error = str(exc) or type(exc).__name__
            self.models = {}
            return False
        self.models = checked
        self.load_error = None
        return True

    def _read_for_write_locked(self):
        try:
            checked = self._read_validated()
        except (OSError, ValueError) as exc:
            message = str(exc) or type(exc).__name__
            self.load_error = message
            self.models = {}
            raise ModelLoadConfigError("existing profile file is unreadable; repair or remove it before saving: " + message) from exc
        self.models = checked
        self.load_error = None
        return checked

    def _save_locked(self, models=None):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        snapshot = self.models if models is None else models
        raw = json.dumps({"version": VERSION, "models": snapshot}, ensure_ascii=False, indent=2) + "\n"
        fd, temp = tempfile.mkstemp(prefix=self.path.name + ".", suffix=".tmp", dir=str(self.path.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(raw)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp, self.path)
        finally:
            try:
                os.unlink(temp)
            except OSError:
                pass

    def saved(self, model_id):
        with self._lock:
            with self._file_lock():
                if not self._refresh_locked():
                    return None
                value = self.models.get(str(model_id))
                return copy.deepcopy(value) if value is not None else None

    def ids(self):
        with self._lock:
            with self._file_lock():
                return sorted(self.models) if self._refresh_locked() else []

    def effective(self, model_id, settings):
        value = self.saved(model_id)
        if value is not None:
            return value, "model"
        return from_global(settings), "global-fallback"

    def put(self, model_id, patch):
        model_id = str(model_id or "").strip()
        if not model_id or len(model_id) > 160:
            raise ModelLoadConfigError("model_id must be a non-empty string of at most 160 characters")
        with self._lock:
            with self._file_lock():
                current = self._read_for_write_locked()
                merged = validate(patch, current.get(model_id, {}))
                updated = dict(current)
                updated[model_id] = merged
                self._save_locked(updated)
                self.models = updated
                return copy.deepcopy(merged)

    def remove(self, model_id):
        with self._lock:
            with self._file_lock():
                current = self._read_for_write_locked()
                model_id = str(model_id)
                if model_id not in current:
                    return False
                updated = dict(current)
                updated.pop(model_id)
                self._save_locked(updated)
                self.models = updated
                return True
