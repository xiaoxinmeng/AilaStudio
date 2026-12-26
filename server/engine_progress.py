"""Measured native-worker memory sampling and per-launch calibration.

The engine only reports coarse /health stages. Windows exposes real page residency
for the native process tree; that value gives a quantitative loading signal.
Calibration is learned only from a completed ready load and persisted atomically.
"""
from __future__ import annotations

import ctypes
import hashlib
import json
import os
import threading
import time
from pathlib import Path


def load_signature(model_id, args, environment=None):
    """Stable identity for launches whose resident footprint should be comparable."""
    env = {str(k): str(v) for k, v in (environment or {}).items() if str(k).startswith('AILA_')}
    payload = {'model_id': str(model_id), 'args': [str(x) for x in (args or [])], 'env': env}
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


class _ProcessMemoryCountersEx(ctypes.Structure):
    _fields_ = [
        ('cb', ctypes.c_uint32), ('PageFaultCount', ctypes.c_uint32),
        ('PeakWorkingSetSize', ctypes.c_size_t), ('WorkingSetSize', ctypes.c_size_t),
        ('QuotaPeakPagedPoolUsage', ctypes.c_size_t), ('QuotaPagedPoolUsage', ctypes.c_size_t),
        ('QuotaPeakNonPagedPoolUsage', ctypes.c_size_t), ('QuotaNonPagedPoolUsage', ctypes.c_size_t),
        ('PagefileUsage', ctypes.c_size_t), ('PeakPagefileUsage', ctypes.c_size_t),
        ('PrivateUsage', ctypes.c_size_t),
    ]


def sample_process_tree_peak_bytes(pids):
    """Sum each live process's peak working set via Win32; read-only and bounded.

    Returns None when the platform/API cannot provide the observation. Zero is
    reserved for a successful sample with no readable live processes.
    """
    if os.name != 'nt':
        return None
    try:
        from ctypes import wintypes
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        psapi = ctypes.WinDLL('psapi', use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel.CloseHandle.restype = wintypes.BOOL
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(_ProcessMemoryCountersEx), wintypes.DWORD]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        total = 0
        for raw_pid in sorted(set(int(x) for x in (pids or []) if int(x) > 0)):
            handle = kernel.OpenProcess(0x1000, False, raw_pid)  # PROCESS_QUERY_LIMITED_INFORMATION
            if not handle:
                continue
            try:
                counters = _ProcessMemoryCountersEx()
                counters.cb = ctypes.sizeof(counters)
                if psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                    total += int(counters.PeakWorkingSetSize)
            finally:
                kernel.CloseHandle(handle)
        return total
    except Exception:
        return None


class PeakCalibrationStore:
    """Atomic JSON map of launch signature to the largest observed ready footprint."""
    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.RLock()

    def _read(self):
        try:
            raw = json.loads(self.path.read_text(encoding='utf-8'))
        except FileNotFoundError:
            return {}, True
        except Exception:
            return {}, False
        if not isinstance(raw, dict) or raw.get('version') != 1 or not isinstance(raw.get('profiles'), dict):
            return {}, False
        clean = {}
        for key, entry in raw['profiles'].items():
            value = entry.get('peak_bytes') if isinstance(entry, dict) else None
            if isinstance(key, str) and len(key) == 64 and isinstance(value, int) and not isinstance(value, bool) and value > 0:
                clean[key] = entry
        return clean, True

    def recall(self, key):
        with self._lock:
            entry = self._read()[0].get(str(key))
            return entry.get('peak_bytes') if entry else None

    def record_success(self, key, peak_bytes, model_id=''):
        """Persist only completed, positive measurements; return whether accepted."""
        if not isinstance(peak_bytes, int) or isinstance(peak_bytes, bool) or peak_bytes <= 0:
            return False
        with self._lock:
            profiles, valid = self._read()
            if not valid:
                return False  # Never silently clobber a damaged calibration file.
            previous = profiles.get(str(key))
            if previous and previous.get('peak_bytes', 0) >= peak_bytes:
                return True
            profiles[str(key)] = {'peak_bytes': peak_bytes, 'model_id': str(model_id), 'observed_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temp = self.path.with_name(self.path.name + '.tmp-' + str(os.getpid()) + '-' + str(threading.get_ident()))
            try:
                with open(temp, 'w', encoding='utf-8') as stream:
                    json.dump({'version': 1, 'profiles': profiles}, stream, ensure_ascii=False, indent=2, sort_keys=True)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temp, self.path)
            except Exception:
                try:
                    temp.unlink()
                except OSError:
                    pass
                return False
            return True
