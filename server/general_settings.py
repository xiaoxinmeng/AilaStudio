# -*- coding: utf-8 -*-
"""Persistent storage choices owned by Settings → General."""
from __future__ import annotations

import json
import os
import threading
import uuid
from pathlib import Path


class GeneralSettings:
    """Small validated store; it never reads model files or unrelated user data."""
    def __init__(self, data_dir, default_models_dir):
        self.data_dir = Path(data_dir).resolve()
        self.path = self.data_dir / "general-settings.json"
        self.lock = threading.RLock()
        self.default_models_dir = Path(default_models_dir).expanduser().resolve()
        self._models_dir = self.default_models_dir
        self.has_saved_models_dir = False
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            saved = raw.get("models_dir") if isinstance(raw, dict) else None
            if isinstance(saved, str) and saved.strip():
                candidate = Path(saved).expanduser()
                if candidate.is_absolute():
                    self._models_dir = candidate.resolve(strict=False)
                    self.has_saved_models_dir = True
        except (FileNotFoundError, OSError, ValueError):
            pass

    @property
    def models_dir(self):
        return self._models_dir

    @staticmethod
    def validate_directory(value):
        if not isinstance(value, str):
            raise ValueError("模型目录必须是字符串路径")
        raw = value.strip()
        if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in ("\"", "'"):
            raw = raw[1:-1].strip()
        if not raw or len(raw) > 2048 or any(ord(ch) < 32 for ch in raw):
            raise ValueError("请输入有效的绝对目录路径")
        path = Path(raw).expanduser()
        if not path.is_absolute():
            raise ValueError("模型目录必须是本机绝对路径")
        path = path.resolve(strict=False)
        if path == Path(path.anchor):
            raise ValueError("请选择专用的模型目录，不能使用磁盘根目录")
        if path.exists() and not path.is_dir():
            raise ValueError("该路径指向文件，请选择目录")
        try:
            path.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise ValueError("目录不可创建：" + str(exc)[:180])
        probe = path / (".aila-write-check-" + uuid.uuid4().hex[:12])
        try:
            with probe.open("xb"):
                pass
        except OSError as exc:
            raise ValueError("目录不可写：" + str(exc)[:180])
        finally:
            try:
                probe.unlink(missing_ok=True)
            except OSError:
                pass
        return path

    def save_models_dir(self, value):
        path = self.validate_directory(value)
        with self.lock:
            payload = {}
            try:
                existing = json.loads(self.path.read_text(encoding="utf-8"))
                if isinstance(existing, dict):
                    payload.update(existing)
            except (OSError, ValueError):
                pass
            payload["models_dir"] = str(path)
            self.data_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_name(self.path.name + ".tmp-" + uuid.uuid4().hex[:8])
            try:
                tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(tmp, self.path)
            finally:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass
            self._models_dir = path
            self.has_saved_models_dir = True
            return path
