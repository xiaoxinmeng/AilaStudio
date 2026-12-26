# -*- coding: utf-8 -*-
"""Aila runtime catalog, installation and managed-engine configuration.

The desktop updater updates Aila Studio. This module independently manages the
official Aila inference engine: discover releases, verify and unpack packages,
persist the selected executable, and apply it to the local control plane.
"""
from __future__ import annotations

import hashlib
import html
import json
import os
import platform
import re
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
import urllib.parse
import uuid
import zipfile
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath

ENGINE_REPO = "Blackwood416/Aila"
RELEASES_API = "https://api.github.com/repos/" + ENGINE_REPO + "/releases?per_page=30"
RELEASES_PAGE = "https://github.com/" + ENGINE_REPO + "/releases"
RELEASES_ATOM = RELEASES_PAGE + ".atom"
USER_AGENT = "AilaStudio-RuntimeManager/1.0"
# The release checksum always comes from the official release metadata. When
# the official asset connection is unavailable, an optional transfer mirror can
# carry the same immutable bytes; they are accepted only after SHA-256 matches.
DEFAULT_RUNTIME_MIRRORS = ("https://gh-proxy.com/",)
RUNTIME_MIRRORS_ENV = "AILA_RUNTIME_MIRRORS"
CATALOG_TTL = 300.0
MAX_ARCHIVE_BYTES = 900 * 1024 * 1024
MAX_EXTRACTED_BYTES = 2048 * 1024 * 1024
REQUIRED_FILES = ("AilaServer.exe", "AilaShared.dll", "AilaInference.dll", "aila_runtime/AilaWorker.exe")
ENGINE_LOG_LEVELS = ("verbose", "debug", "info", "warning", "error")


class RuntimeBusy(RuntimeError):
    """The managed engine is alive and its launch configuration is immutable."""


class DownloadCancelled(Exception):
    """Internal cooperative cancellation marker."""


def _stamp():
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


def _norm(path):
    return os.path.normcase(os.path.abspath(str(path)))


def _version_key(value):
    parts = []
    for token in re.findall(r"[0-9]+|[A-Za-z]+", str(value or "")):
        parts.append((0, int(token)) if token.isdigit() else (1, token.lower()))
    return tuple(parts)


def _platform_info():
    machine = platform.machine().lower()
    is_windows = os.name == "nt"
    is_x64 = machine in ("amd64", "x86_64")
    return {"os": "windows" if is_windows else platform.system().lower(), "arch": machine or "unknown", "compatible": bool(is_windows and is_x64), "label": "Windows x64" if is_windows and is_x64 else (platform.system() + " " + machine).strip()}


class RuntimeManager:
    def __init__(self, data_dir, app):
        self.data_dir = Path(data_dir)
        self.engines_dir = self.data_dir / "engines"
        self.config_path = self.data_dir / "runtime.json"
        self.cache_path = self.data_dir / "runtime-catalog.json"
        self.registry_path = self.data_dir / "runtime-installed.json"
        self.app = app
        self._config_lock = threading.RLock()
        self._catalog_lock = threading.RLock()
        self._jobs_lock = threading.RLock()
        self._refresh_lock = threading.Lock()
        self._refresh_attempt = 0.0
        self.jobs = {}
        self.config = {"engine_exe": "", "model_dir": "", "dflash_model_dir": "", "engine_port": 8123, "model_id": "", "selected_version": "", "auto_update": False, "channel": "stable", "log_level": "info", "native_protocol": True}
        saved = self._read_json(self.config_path)
        if isinstance(saved, dict):
            for key in self.config:
                if key in saved:
                    self.config[key] = saved[key]
        if self.config.get("log_level") not in ENGINE_LOG_LEVELS:
            self.config["log_level"] = "info"
        if not isinstance(self.config.get("native_protocol"), bool):
            self.config["native_protocol"] = True
        self.registry = self._read_json(self.registry_path)
        if not isinstance(self.registry, dict):
            self.registry = {}
        cached = self._read_json(self.cache_path)
        self.catalog = cached if isinstance(cached, dict) else {}
        self.catalog.setdefault("releases", [])
        self.catalog.setdefault("checked_at", 0)
        self.catalog.setdefault("error", "")
        if self.config.get("engine_exe") or self.config.get("model_dir"):
            self._apply_to_app()

    @staticmethod
    def _read_json(path):
        try:
            return json.loads(Path(path).read_text(encoding="utf-8"))
        except Exception:
            return None

    @staticmethod
    def _write_json(path, payload):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp-" + uuid.uuid4().hex[:8])
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)

    def _save_config(self):
        self._write_json(self.config_path, self.config)

    def _save_registry(self):
        self._write_json(self.registry_path, self.registry)

    def _save_catalog(self):
        self._write_json(self.cache_path, self.catalog)

    def _public_config(self):
        return {"engine_exe": str(self.config.get("engine_exe") or ""), "model_dir": str(self.config.get("model_dir") or ""), "dflash_model_dir": str(self.config.get("dflash_model_dir") or ""), "engine_port": int(self.config.get("engine_port") or 8123), "model_id": str(self.config.get("model_id") or ""), "selected_version": str(self.config.get("selected_version") or ""), "auto_update": bool(self.config.get("auto_update")), "channel": str(self.config.get("channel") or "stable"), "log_level": str(self.config.get("log_level") or "info"), "native_protocol": bool(self.config.get("native_protocol", True))}

    def _managed_alive(self):
        try:
            proc = self.app.engine_process
            pid = self.app.engine_pid
            if proc is None or not pid:
                return False
            return proc.poll() is None
        except Exception:
            return False

    def _apply_to_app(self):
        app = self.app
        engine = Path(str(self.config.get("engine_exe") or "")) if self.config.get("engine_exe") else None
        model = Path(str(self.config.get("model_dir") or "")) if self.config.get("model_dir") else None
        draft = Path(str(self.config.get("dflash_model_dir") or "")) if self.config.get("dflash_model_dir") else None
        port = int(self.config.get("engine_port") or 8123)
        with app.engine_lock:
            # Native protocol enables Aila Studio to own engine lifecycle.
            # Without it the configured endpoint remains usable as an external engine.
            app.managed = bool(engine is not None and bool(self.config.get("native_protocol", True)))
            app.engine_exe = engine
            app.model_dir = model
            if draft is not None and draft.is_dir():
                app.dflash_model_dir = draft
            else:
                app.dflash_model_dir = draft if draft is not None else None
            app.engine_host = "127.0.0.1"
            app.engine_port = port
            app.engine_url = "http://127.0.0.1:" + str(port)
            if str(self.config.get("model_id") or ""):
                app.engine_model_id = str(self.config["model_id"])
            elif model is not None:
                app.engine_model_id = model.name
            else:
                app.engine_model_id = ""
            if not app.engine_pid:
                app.engine_status.update(status="unmanaged", state="unmanaged", ready=False, managed=app.managed, reason="no_engine_started_by_aili", pid=None, host="127.0.0.1", port=port, models_url=app.engine_url + "/v1/models")
                app.engine_status.pop("health", None)
                app.engine_status.pop("health_code", None)

    def _validate_engine(self, value):
        raw = str(value or "").strip().strip(chr(34))
        if not raw:
            return ""
        path = Path(os.path.expandvars(os.path.expanduser(raw))).resolve()
        if not path.is_file():
            raise ValueError("AilaServer.exe 不存在：" + str(path))
        if path.name.lower() != "ailaserver.exe":
            raise ValueError("请选择 AilaServer.exe")
        return str(path)

    def _validate_model(self, value, label="模型目录", require_file="config.json"):
        raw = str(value or "").strip().strip(chr(34))
        if not raw:
            return ""
        path = Path(os.path.expandvars(os.path.expanduser(raw))).resolve()
        if not path.is_dir():
            raise ValueError(label + "不存在：" + str(path))
        if require_file and not (path / require_file).is_file():
            raise ValueError(label + "缺少 " + require_file + "：" + str(path))
        return str(path)

    def configure(self, body):
        body = body if isinstance(body, dict) else {}
        with self._config_lock:
            lifecycle_keys = {"engine_exe", "model_dir", "dflash_model_dir", "engine_port", "native_protocol", "dflash2_enabled"}
            if any(key in body for key in lifecycle_keys) and self._managed_alive():
                raise RuntimeBusy("引擎正在运行；请先卸载模型，再修改引擎、模型或协议配置")
            updated = dict(self.config)
            if "engine_exe" in body:
                updated["engine_exe"] = self._validate_engine(body.get("engine_exe"))
                updated["selected_version"] = self._version_of(updated["engine_exe"]) if updated["engine_exe"] else ""
            if "model_dir" in body:
                updated["model_dir"] = self._validate_model(body.get("model_dir"), "模型目录")
                # The model identity always follows the selected model directory.
                # Clearing it must not leave the previous model id active.
                updated["model_id"] = Path(updated["model_dir"]).name if updated["model_dir"] else ""
            if "dflash_model_dir" in body:
                updated["dflash_model_dir"] = self._validate_model(body.get("dflash_model_dir"), "DFlash 2 草稿模型目录", "model.safetensors")
            if "engine_port" in body:
                try:
                    port = int(body.get("engine_port"))
                except (TypeError, ValueError):
                    raise ValueError("引擎端口应为 1024–65535 的整数")
                if port < 1024 or port > 65535:
                    raise ValueError("引擎端口范围应为 1024–65535")
                updated["engine_port"] = port
            if "auto_update" in body:
                if not isinstance(body.get("auto_update"), bool):
                    raise ValueError("auto_update 应为布尔值")
                updated["auto_update"] = body["auto_update"]
            if "channel" in body:
                if body.get("channel") not in ("stable", "beta"):
                    raise ValueError("更新通道仅支持 stable 或 beta")
                updated["channel"] = body["channel"]
            if "log_level" in body:
                if body.get("log_level") not in ENGINE_LOG_LEVELS:
                    raise ValueError("引擎日志级别仅支持 verbose、debug、info、warning 或 error")
                updated["log_level"] = body["log_level"]
            if "native_protocol" in body:
                if not isinstance(body.get("native_protocol"), bool):
                    raise ValueError("native_protocol 应为布尔值")
                updated["native_protocol"] = body["native_protocol"]
            if "dflash2_enabled" in body and body.get("dflash2_enabled") is False:
                updated["dflash_model_dir"] = ""
            self.config = updated
            self._save_config()
            self._apply_to_app()
            self._log("Runtime configured: " + (str(updated.get("engine_exe")) or "no engine"))
        return self.snapshot()

    def _log(self, message):
        try:
            if hasattr(self.app, "log"):
                self.app.log(message)
        except Exception:
            pass

    def _version_of(self, engine_exe):
        if not engine_exe:
            return ""
        exe = Path(str(engine_exe))
        for folder in (exe.parent, exe.parent.parent):
            for name in (".aila-runtime.json", "VERSION.json"):
                data = self._read_json(folder / name)
                if isinstance(data, dict):
                    value = str(data.get("version") or data.get("officialTag") or "").strip().lstrip("vV")
                    if value:
                        return value
        entry = self.registry.get(_norm(exe))
        if isinstance(entry, dict) and entry.get("version"):
            return str(entry["version"])
        return "custom"

    def _discover_installed(self):
        candidates = {}
        configured = str(self.config.get("engine_exe") or "")
        if configured and Path(configured).is_file():
            candidates[_norm(configured)] = (Path(configured), "configured")
        if self.engines_dir.is_dir():
            for version_dir in self.engines_dir.iterdir():
                if not version_dir.is_dir() or version_dir.name.startswith("."):
                    continue
                exe = version_dir / "AilaServer.exe"
                if exe.is_file():
                    candidates[_norm(exe)] = (exe, "downloaded")
            for exe in self.engines_dir.glob("*/**/AilaServer.exe"):
                if any(part.startswith(".") for part in exe.relative_to(self.engines_dir).parts):
                    continue
                candidates.setdefault(_norm(exe), (exe, "downloaded"))
        for key, entry in self.registry.items():
            if isinstance(entry, dict) and entry.get("path") and Path(entry["path"]).is_file():
                candidates.setdefault(key, (Path(entry["path"]), str(entry.get("source") or "configured")))
        rows = []
        active_key = _norm(configured) if configured else ""
        for key, (exe, origin) in candidates.items():
            rows.append({"version": self._version_of(exe), "path": str(exe), "directory": str(exe.parent), "configured": key == active_key, "origin": origin})
        rows.sort(key=lambda x: (not x["configured"], -len(_version_key(x["version"])), x["version"], x["path"]))
        return rows

    def _parse_releases(self, payload):
        if not isinstance(payload, list):
            raise ValueError("GitHub Release 响应格式无效")
        releases = []
        for raw in payload:
            if not isinstance(raw, dict) or raw.get("draft"):
                continue
            tag = str(raw.get("tag_name") or raw.get("name") or "").strip()
            version = tag.lstrip("vV")
            if not version:
                continue
            assets = raw.get("assets") if isinstance(raw.get("assets"), list) else []
            chosen = None
            for asset in assets:
                if not isinstance(asset, dict):
                    continue
                name = str(asset.get("name") or "")
                if name.lower().endswith(".zip") and "win64" in name.lower():
                    chosen = asset
                    break
            if chosen is None:
                for asset in assets:
                    if isinstance(asset, dict) and str(asset.get("name") or "").lower().endswith(".zip"):
                        chosen = asset
                        break
            digest = str((chosen or {}).get("digest") or "").lower()
            sha = digest.split("sha256:", 1)[1] if digest.startswith("sha256:") else ""
            notes = str(raw.get("body") or "")
            releases.append({"tag": tag, "version": version, "name": str(raw.get("name") or tag), "prerelease": bool(raw.get("prerelease")), "published_at": str(raw.get("published_at") or ""), "html_url": str(raw.get("html_url") or RELEASES_PAGE + "/tag/" + tag), "notes": notes[:8000], "asset": ({"name": str(chosen.get("name") or ""), "size": int(chosen.get("size") or 0), "url": str(chosen.get("browser_download_url") or ""), "sha256": sha} if chosen else None)})
        releases.sort(key=lambda x: (_version_key(x["version"]), x.get("published_at") or ""), reverse=True)
        return releases

    @staticmethod
    def _http_text(url, timeout=8, limit=4 * 1024 * 1024):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read(limit).decode("utf-8", "replace")

    def _atom_release_assets(self, entry):
        tag = entry["tag"]
        base = "https://github.com/" + ENGINE_REPO + "/releases/download/" + tag + "/"
        zip_name = "Aila-v" + tag + "-win64.zip"
        sums = self._http_text(base + "SHA256SUMS.txt", timeout=8, limit=32768)
        sha = self._sha_from_sums(sums, zip_name)
        if not sha:
            raise ValueError("SHA256SUMS.txt 未提供 Windows 引擎包校验值")
        entry["sha256"] = sha
        return entry

    def _fetch_atom_releases(self):
        # releases.atom and release download assets are public without API quota.
        xml = self._http_text(RELEASES_ATOM, timeout=10)
        root = ET.fromstring(xml)
        ns = {"a": "http://www.w3.org/2005/Atom"}
        entries = []
        for node in root.findall("a:entry", ns):
            title = (node.findtext("a:title", default="", namespaces=ns) or "").strip()
            tag = title.lstrip("vV")
            href = ""
            link = node.find("a:link[@rel='alternate']", ns)
            if link is not None:
                href = str(link.attrib.get("href") or "")
            updated = (node.findtext("a:updated", default="", namespaces=ns) or "").strip()
            raw_content = node.findtext("a:content", default="", namespaces=ns) or ""
            plain = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", raw_content))).strip()
            entries.append({"tag": tag, "version": tag, "name": title, "prerelease": False, "published_at": updated, "html_url": href or (RELEASES_PAGE + "/tag/" + tag), "notes": plain[:8000], "asset": {"name": "Aila-v" + tag + "-win64.zip", "size": 0, "url": "https://github.com/" + ENGINE_REPO + "/releases/download/" + tag + "/Aila-v" + tag + "-win64.zip", "sha256": ""}})
        if not entries:
            raise ValueError("GitHub Releases Atom 未返回版本")
        verified = []
        with ThreadPoolExecutor(max_workers=6) as pool:
            futures = [pool.submit(self._atom_release_assets, dict(entry)) for entry in entries]
            for future in futures:
                try:
                    verified.append(future.result())
                except Exception:
                    continue
        if not verified:
            raise ValueError("未能从 GitHub Release 资产读取 SHA256SUMS.txt")
        for entry in verified:
            entry["asset"]["sha256"] = entry.pop("sha256", "")
        verified.sort(key=lambda x: (_version_key(x["version"]), x.get("published_at") or ""), reverse=True)
        return verified

    @staticmethod
    def _sha_from_sums(text, asset_name):
        for line in str(text or "").splitlines():
            hit = re.match(r"^([a-fA-F0-9]{64})\s+\*?" + re.escape(str(asset_name or "")) + r"\s*$", line.strip())
            if hit:
                return hit.group(1).lower()
        return ""

    def _fill_asset_checksum(self, release):
        """Complete an API-supplied asset with the official checksum manifest."""
        asset = release.get("asset") if isinstance(release, dict) else None
        if not isinstance(asset, dict) or not asset.get("url") or not asset.get("name"):
            return
        if asset.get("sha256"):
            return
        try:
            base = str(asset["url"]).rsplit("/", 1)[0] + "/"
            sums = self._http_text(base + "SHA256SUMS.txt", timeout=8, limit=131072)
            asset["sha256"] = self._sha_from_sums(sums, asset["name"])
        except Exception:
            pass

    def refresh(self):
        with self._refresh_lock:
            self._refresh_attempt = time.time()
            try:
                try:
                    req = urllib.request.Request(RELEASES_API, headers={"User-Agent": USER_AGENT, "Accept": "application/vnd.github+json"})
                    with urllib.request.urlopen(req, timeout=6) as resp:
                        raw = resp.read(4 * 1024 * 1024)
                    releases = self._parse_releases(json.loads(raw.decode("utf-8")))
                    if not releases:
                        raise ValueError("官方仓库未返回可下载的 Windows 引擎包")
                    if any(isinstance(r.get("asset"), dict) and r["asset"].get("url") and not r["asset"].get("sha256") for r in releases):
                        with ThreadPoolExecutor(max_workers=6) as pool:
                            list(pool.map(self._fill_asset_checksum, releases))
                except Exception:
                    # Shared/office IPs commonly exhaust the unauthenticated API
                    # quota. The public Atom feed and release checksum assets are
                    # authoritative and remain available without an API token.
                    releases = self._fetch_atom_releases()
                with self._catalog_lock:
                    self.catalog = {"releases": releases, "checked_at": time.time(), "error": "", "source": RELEASES_PAGE, "api": RELEASES_API}
                    self._save_catalog()
                self._maybe_auto_update()
            except Exception as exc:
                with self._catalog_lock:
                    old_error = str(self.catalog.get("error") or "")
                    self.catalog["error"] = (getattr(exc, "reason", None) or str(exc) or exc.__class__.__name__)[:500]
                    self.catalog["source"] = RELEASES_PAGE
                    self.catalog["api"] = RELEASES_API
                    if self.catalog.get("releases"):
                        self.catalog["stale_error"] = self.catalog["error"]
                    if old_error != self.catalog["error"]:
                        self._save_catalog()
            return self._catalog_public()

    def _catalog_public(self):
        with self._catalog_lock:
            checked = float(self.catalog.get("checked_at") or 0)
            return {"releases": list(self.catalog.get("releases") or []), "checked_at": checked, "error": str(self.catalog.get("error") or ""), "source": RELEASES_PAGE, "stale": bool(checked and time.time() - checked > CATALOG_TTL)}

    def _channel_releases(self, channel=None):
        channel = channel or str(self.config.get("channel") or "stable")
        releases = self._catalog_public()["releases"]
        if channel == "stable":
            stable = [r for r in releases if not r.get("prerelease")]
            return stable if stable else releases
        return releases

    def _latest(self, channel=None):
        rows = [r for r in self._channel_releases(channel) if r.get("asset")]
        return rows[0] if rows else None

    def _maybe_auto_update(self):
        if not self.config.get("auto_update") or not self.config.get("engine_exe"):
            return
        current = self._version_of(self.config.get("engine_exe"))
        latest = self._latest()
        if not latest or not current or current == "custom":
            return
        if _version_key(latest["version"]) > _version_key(current):
            try:
                self.start_download(latest["version"], auto=True)
            except Exception:
                pass

    def start_download(self, version, auto=False):
        version = str(version or "").strip().lstrip("vV")
        releases = self._catalog_public()["releases"]
        release = next((r for r in releases if r.get("version") == version or r.get("tag") == version), None)
        if release is None:
            raise ValueError("未找到该 Aila 版本：" + version)
        if not _platform_info()["compatible"]:
            raise ValueError("当前平台不是 Windows x64，不能安装此引擎包")
        asset = release.get("asset")
        if not asset or not asset.get("url"):
            raise ValueError("该版本未提供 Windows x64 引擎包")
        version = release["version"]
        with self._jobs_lock:
            existing = self.jobs.get(version)
            if existing and existing.get("status") in ("queued", "downloading", "verifying", "extracting"):
                return dict(existing)
            job = {"version": version, "status": "queued", "bytes": 0, "total": int(asset.get("size") or 0), "percent": 0, "error": "", "started_at": _stamp(), "finished_at": "", "auto": bool(auto), "source": "pending", "attempts": 0, "cancel": threading.Event()}
            self.jobs[version] = job
        self._log("Aila engine download queued: " + version)
        threading.Thread(target=self._run_download, args=(version, asset, job), daemon=True, name="aila-runtime-download-" + version).start()
        return self._job_public(job)

    @staticmethod
    def _job_public(job):
        return {k: (v if k != "cancel" else None) for k, v in job.items() if k != "cancel"}

    def _update_job(self, job, **fields):
        with self._jobs_lock:
            job.update(fields)

    @staticmethod
    def _runtime_mirror_prefixes():
        raw = os.environ.get(RUNTIME_MIRRORS_ENV)
        values = DEFAULT_RUNTIME_MIRRORS if raw is None else tuple(x.strip() for x in re.split(r"[;,\r\n]+", raw) if x.strip())
        prefixes = []
        for value in values:
            parsed = urllib.parse.urlparse(value)
            if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.query or parsed.fragment:
                continue
            prefix = value.rstrip("/") + "/"
            if prefix not in prefixes:
                prefixes.append(prefix)
        return tuple(prefixes)

    def _runtime_download_sources(self, asset):
        """Official URL first, then configured total-transfer mirrors.

        A mirror only changes where the bytes travel. The expected SHA-256 is
        still the official release digest and every candidate must match it.
        Setting AILA_RUNTIME_MIRRORS to an empty string disables fallback.
        """
        official = str(asset.get("url") or "")
        sources = [("official", official)]
        if official.startswith("https://github.com/"):
            for prefix in self._runtime_mirror_prefixes():
                url = prefix + official
                host = urllib.parse.urlparse(url).hostname or "configured"
                sources.append(("mirror:" + host, url))
        return sources

    def _run_download(self, version, asset, job):
        self.engines_dir.mkdir(parents=True, exist_ok=True)
        archive = self.engines_dir / ("." + version + "." + uuid.uuid4().hex[:8] + ".zip.part")
        extract_dir = self.engines_dir / (".extract-" + version + "-" + uuid.uuid4().hex[:8])
        staging = self.engines_dir / (".staging-" + version + "-" + uuid.uuid4().hex[:8])
        final_dir = self.engines_dir / version
        try:
            expected = str(asset.get("sha256") or "").lower()
            if not expected:
                raise ValueError("官方 Release 未提供 SHA-256 校验值，无法验证安装包")
            sources = self._runtime_download_sources(asset)
            failures = []
            actual = ""
            written = 0
            for index, (source_label, source_url) in enumerate(sources):
                if job["cancel"].is_set():
                    raise DownloadCancelled()
                digest = hashlib.sha256()
                written = 0
                self._update_job(job, status="downloading", bytes=0, percent=0, error="", source=source_label, attempts=index + 1)
                try:
                    req = urllib.request.Request(source_url, headers={"User-Agent": USER_AGENT, "Accept": "application/octet-stream"})
                    with urllib.request.urlopen(req, timeout=30) as resp, open(archive, "wb") as out:
                        total = int(resp.headers.get("Content-Length") or asset.get("size") or 0)
                        if total > MAX_ARCHIVE_BYTES:
                            raise ValueError("安装包超过允许的最大体积")
                        while True:
                            if job["cancel"].is_set():
                                raise DownloadCancelled()
                            chunk = resp.read(1024 * 1024)
                            if not chunk:
                                break
                            written += len(chunk)
                            if written > MAX_ARCHIVE_BYTES:
                                raise ValueError("下载内容超过允许的最大体积")
                            out.write(chunk)
                            digest.update(chunk)
                            percent = min(100, int(written * 100 / total)) if total else 0
                            self._update_job(job, bytes=written, total=total, percent=percent)
                    if job["cancel"].is_set():
                        raise DownloadCancelled()
                    self._update_job(job, status="verifying", bytes=written, percent=100, error="")
                    actual = digest.hexdigest()
                    if actual != expected:
                        raise ValueError("SHA-256 校验失败：下载包与官方 Release 不一致")
                    if not zipfile.is_zipfile(archive):
                        raise ValueError("下载文件不是有效的 ZIP 安装包")
                    break
                except DownloadCancelled:
                    raise
                except Exception as exc:
                    reason = str(getattr(exc, "reason", None) or str(exc) or exc.__class__.__name__)[:500]
                    failures.append(source_label + ": " + reason)
                    if index + 1 >= len(sources):
                        raise RuntimeError("；".join(failures)) from exc
                    self._log("Aila engine source failed, trying next: " + source_label + " · " + reason)
                    self._update_job(job, status="downloading", bytes=0, percent=0, error=reason)
            self._update_job(job, status="extracting", error="")
            extract_dir.mkdir(parents=True, exist_ok=False)
            with zipfile.ZipFile(archive) as zf:
                members = zf.infolist()
                expanded = 0
                for member in members:
                    if job["cancel"].is_set():
                        raise DownloadCancelled()
                    raw_name = member.filename.replace(chr(92), "/")
                    pure = PurePosixPath(raw_name)
                    if pure.is_absolute() or raw_name.startswith("/") or ".." in pure.parts or (pure.parts and ":" in pure.parts[0]):
                        raise ValueError("安装包包含不安全的路径")
                    if ((member.external_attr >> 16) & 0o170000) == 0o120000:
                        raise ValueError("安装包包含不支持的符号链接")
                    expanded += int(member.file_size)
                    if expanded > MAX_EXTRACTED_BYTES:
                        raise ValueError("安装包解压后超过允许的最大体积")
                if job["cancel"].is_set():
                    raise DownloadCancelled()
                zf.extractall(extract_dir)
            candidates = sorted(extract_dir.rglob("AilaServer.exe"), key=lambda p: len(p.parts))
            if not candidates:
                raise ValueError("安装包内未找到 AilaServer.exe")
            root = candidates[0].parent
            if final_dir.exists():
                raise RuntimeError("该版本目录已存在，未覆盖现有安装：" + str(final_dir))
            if _norm(root) != _norm(extract_dir):
                os.replace(str(root), str(staging))
            else:
                os.replace(str(extract_dir), str(staging))
            exe = staging / "AilaServer.exe"
            missing = [name for name in REQUIRED_FILES if not (staging / name).is_file()]
            if missing:
                raise ValueError("安装包缺少运行组件：" + ", ".join(missing))
            os.replace(str(staging), str(final_dir))
            exe = final_dir / "AilaServer.exe"
            self._write_json(final_dir / ".aila-runtime.json", {"version": version, "source": RELEASES_PAGE, "asset": asset.get("name"), "sha256": actual, "transfer_source": job.get("source"), "installed_at": _stamp()})
            self.registry[_norm(exe)] = {"path": str(exe), "version": version, "source": "downloaded", "installed_at": _stamp(), "sha256": actual, "transfer_source": job.get("source")}
            self._save_registry()
            with self._config_lock:
                self.config["engine_exe"] = str(exe)
                self.config["selected_version"] = version
                if self.config.get("model_dir") and not self.config.get("model_id"):
                    self.config["model_id"] = Path(self.config["model_dir"]).name
                self._save_config()
                self._apply_to_app()
            try:
                archive.unlink()
            except OSError:
                pass
            self._update_job(job, status="installed", percent=100, finished_at=_stamp(), bytes=written)
            self._log("Aila engine installed: " + version + " at " + str(final_dir))
        except DownloadCancelled:
            self._update_job(job, status="cancelled", error="下载已取消", finished_at=_stamp())
            self._log("Aila engine download cancelled: " + version)
        except Exception as exc:
            self._update_job(job, status="error", error=(getattr(exc, "reason", None) or str(exc) or exc.__class__.__name__)[:700], finished_at=_stamp())
            self._log("Aila engine download failed: " + version + " · " + str(job.get("error")))
        finally:
            for path in (archive, extract_dir, staging):
                try:
                    if path.is_dir():
                        shutil.rmtree(path)
                    elif path.exists():
                        path.unlink()
                except OSError:
                    pass

    def cancel_download(self, version):
        with self._jobs_lock:
            job = self.jobs.get(str(version))
            if not job:
                raise KeyError(str(version))
            if job.get("status") not in ("queued", "downloading", "verifying", "extracting"):
                return self._job_public(job)
            job["cancel"].set()
            return self._job_public(job)

    def select(self, version=None, engine_exe=None):
        with self._config_lock:
            if self._managed_alive():
                raise RuntimeBusy("引擎正在运行；请先卸载模型，再切换引擎版本")
            target = None
            if engine_exe:
                normalized = self._validate_engine(engine_exe)
                if not any(_norm(x["path"]) == _norm(normalized) for x in self._discover_installed()):
                    raise ValueError("该可执行文件不是已安装的 Aila 引擎")
                target = normalized
            elif version:
                version = str(version).strip().lstrip("vV")
                matches = [x for x in self._discover_installed() if str(x.get("version")) == version]
                if not matches:
                    raise ValueError("该 Aila 版本尚未安装：" + version)
                target = matches[0]["path"]
            if not target:
                raise ValueError("请选择已安装的引擎版本")
            self.config["engine_exe"] = target
            self.config["selected_version"] = self._version_of(target)
            self._save_config()
            self._apply_to_app()
            self._log("Runtime selected: " + target)
        return self.snapshot()

    def reveal(self, target):
        path = Path(str(target or "")).resolve()
        allowed = [Path(x["path"]).resolve().parent for x in self._discover_installed()]
        if path.is_file():
            path = path.parent
        if not path.is_dir():
            raise ValueError("目录不存在")
        if path not in allowed:
            raise ValueError("只能打开已登记的引擎安装目录")
        if os.name == "nt":
            subprocess.Popen(["explorer.exe", str(path)])
        else:
            subprocess.Popen(["xdg-open", str(path)])
        return {"ok": True, "path": str(path)}

    def snapshot(self):
        with self._catalog_lock:
            checked = float(self.catalog.get("checked_at") or 0)
            # Back off failed background refreshes so polling while offline stays
            # responsive. An explicit Check for updates still retries immediately.
            cooling_down = self._refresh_attempt and time.time() - self._refresh_attempt < 15
            need_refresh = (not self.catalog.get("releases") or (time.time() - checked > CATALOG_TTL)) and not cooling_down
        if need_refresh:
            self.refresh()
        catalog = self._catalog_public()
        releases = catalog.pop("releases")
        installed = self._discover_installed()
        active_key = _norm(self.config.get("engine_exe")) if self.config.get("engine_exe") else ""
        with self._config_lock:
            cfg = self._public_config()
            channel = cfg["channel"]
            latest = self._latest(channel)
            latest_version = latest["version"] if latest else ""
            with self._jobs_lock:
                jobs = [self._job_public(x) for x in self.jobs.values()]
            active = next((x for x in installed if _norm(x["path"]) == active_key), None)
            active_ver = active["version"] if active else ""
            rows = []
            for release in releases:
                row = dict(release)
                ver = release["version"]
                local = next((x for x in installed if x["version"] == ver), None)
                job = next((x for x in jobs if x["version"] == ver), None)
                row.update({"latest": bool(latest_version and ver == latest_version), "installed": bool(local), "installed_path": local["path"] if local else "", "active": bool(local and local.get("configured")), "update_available": bool(active_ver and active_ver != "custom" and latest_version and ver == latest_version and _version_key(latest_version) > _version_key(active_ver)), "job": job})
                rows.append(row)
            try:
                engine = self.app.engine_status_payload()
            except Exception as exc:
                engine = {"status": "unknown", "state": "unknown", "ready": False, "error": str(exc)}
            return {"ok": True, "platform": _platform_info(), "config": cfg, "engine": engine, "active": active, "installed": installed, "releases": rows, "jobs": jobs, "catalog": catalog, "latest_version": latest_version}
