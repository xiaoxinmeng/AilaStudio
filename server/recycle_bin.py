"""Move exported Aila Studio chat/folder records to the Windows Recycle Bin.

Chats live inside the desktop web client state rather than as standalone files.
Deletion therefore exports the complete JSON record first, then hands that file
to the Windows shell with FOF_ALLOWUNDO. The file is recoverable from the
system Recycle Bin; if the shell cannot recycle it, the UI keeps the original.
"""
from __future__ import annotations

import ctypes
import datetime as dt
import json
import os
import re
import sys
import time
import uuid
from pathlib import Path

MAX_RECORD_BYTES = 32 * 1024 * 1024
FO_DELETE = 3
FOF_SILENT = 0x0004
FOF_NOCONFIRMATION = 0x0010
FOF_ALLOWUNDO = 0x0040
FOF_NOERRORUI = 0x0400


class RecycleBinError(RuntimeError):
    pass


def _safe_component(value, fallback, limit=72):
    text = str(value or "").strip()
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', text)
    text = re.sub(r"\s+", " ", text).strip(" .")
    if not text:
        text = fallback
    return text[:limit].rstrip(" .") or fallback


def _shell_delete(path: Path):
    if sys.platform != "win32":
        raise RecycleBinError("Windows Recycle Bin is only available on Windows")
    from ctypes import wintypes

    class SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [
            ("hwnd", wintypes.HWND),
            ("wFunc", wintypes.UINT),
            ("pFrom", wintypes.LPCWSTR),
            ("pTo", wintypes.LPCWSTR),
            ("fFlags", wintypes.WORD),
            ("fAnyOperationsAborted", wintypes.BOOL),
            ("hNameMappings", ctypes.c_void_p),
            ("lpszProgressTitle", wintypes.LPCWSTR),
        ]

    source = ctypes.create_unicode_buffer(str(path.resolve()) + "\0\0")
    op = SHFILEOPSTRUCTW()
    op.hwnd = None
    op.wFunc = FO_DELETE
    op.pFrom = ctypes.cast(source, wintypes.LPCWSTR)
    op.pTo = None
    op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT
    shell = ctypes.windll.shell32
    shell.SHFileOperationW.argtypes = [ctypes.POINTER(SHFILEOPSTRUCTW)]
    shell.SHFileOperationW.restype = ctypes.c_int
    result = shell.SHFileOperationW(ctypes.byref(op))
    if result != 0:
        raise RecycleBinError("Windows shell could not move the record to the Recycle Bin (SHFileOperation=%d)" % result)
    if op.fAnyOperationsAborted:
        raise RecycleBinError("Windows cancelled moving the record to the Recycle Bin")


def move_record(data_dir, kind, item):
    """Export one complete record and move only that export to the Recycle Bin."""
    if kind not in ("chat", "folder"):
        raise ValueError("kind must be chat or folder")
    if not isinstance(item, dict):
        raise ValueError("item must be a JSON object")
    item_id = item.get("id")
    if not isinstance(item_id, str) or not item_id.strip() or len(item_id) > 200:
        raise ValueError("item.id is required")
    name = item.get("title") if kind == "chat" else item.get("name")
    label = _safe_component(name, "未命名" if kind == "chat" else "未命名文件夹")
    stamp = dt.datetime.now().astimezone().strftime("%Y%m%d-%H%M%S-%f")
    filename = ("Aila 聊天 - " if kind == "chat" else "Aila 文件夹 - ") + label + " [" + stamp + "-" + uuid.uuid4().hex[:6] + "].json"
    record = {
        "schema": "aila-studio-recycle-v1",
        "kind": kind,
        "name": str(name or label),
        "id": item_id,
        "deletedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds"),
        "note": "Aila Studio 删除备份；聊天与文件夹保存在此 JSON 的 data 字段中。" if kind == "chat" else "Aila Studio 文件夹删除备份；其中聊天仍保留在应用内。",
        "data": item,
    }
    encoded = json.dumps(record, ensure_ascii=False, indent=2).encode("utf-8")
    if len(encoded) > MAX_RECORD_BYTES:
        raise ValueError("record is too large for a Recycle Bin backup (limit 32 MB)")
    staging = Path(data_dir) / ".recycle-bin-staging"
    staging.mkdir(parents=True, exist_ok=True)
    staged = staging / filename
    try:
        with open(staged, "xb") as handle:
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
        _shell_delete(staged)
    except Exception:
        try:
            if staged.exists():
                staged.unlink()
        except OSError:
            pass
        raise
    if staged.exists():
        try: staged.unlink()
        except OSError: pass
        raise RecycleBinError("Windows did not remove the exported record from staging")
    return {"ok": True, "recycled": True, "kind": kind, "id": item_id, "name": filename, "bytes": len(encoded), "storage": "Windows Recycle Bin"}
