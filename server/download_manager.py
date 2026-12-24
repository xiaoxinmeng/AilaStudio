# -*- coding: utf-8 -*-
"""Managed model downloads for Aila Studio.

Downloads stream to a ``.part`` file next to the final artifact and are
published with an atomic replace. Pause/resume uses HTTP Range when the
origin supports it, cancel removes the partial file, and completed history
is persisted so it survives application restarts. Only the allowed Hugging
Face hosts are reachable, including through redirects, and every destination
is confined to the configured download directory.
"""
from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import deque
from pathlib import Path

HF_HOSTS = frozenset({
    "huggingface.co",
    "cdn-lfs.huggingface.co",
    "cdn-lfs.hf.co",
    "cas-bridge.xethub.hf.co",
    "hf.co",
})
HF_PROXY_BASE = "https://hf-mirror.com"
HF_MIRROR_HOSTS = frozenset({
    "hf-mirror.com",
    "www.hf-mirror.com",
    "cdn-lfs.hf-mirror.com",
})
USER_AGENT = "AilaStudio/0.3.2"
CHUNK_SIZE = 256 * 1024
PROGRESS_SAVE_INTERVAL = 2.0
SPEED_WINDOW = 5.0
ACTIVE_STATES = frozenset({"queued", "downloading", "pausing", "paused", "cancelling"})
INTERRUPTED_STATES = frozenset({"queued", "downloading", "pausing", "cancelling", "publishing"})

_REPO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$")
_REV_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]*$")
_CONTENT_RANGE_RE = re.compile(r"^bytes\s+(\d+)-(\d+)/(\d+)$")
_VALIDATOR_LIMIT = 512


def _clean_validator(value):
    text = str(value or '').replace('\r', '').replace('\n', '').strip()
    return text[:_VALIDATOR_LIMIT]


def _strong_etag(value):
    text = _clean_validator(value)
    if not text or text[:2].lower() == 'w/':
        return ''
    return text


def _if_range_value(etag, last_modified):
    strong = _strong_etag(etag)
    if strong:
        return strong
    return _clean_validator(last_modified)


def _response_matches_validator(task, headers):
    strong = _strong_etag(task.etag)
    if strong:
        return _strong_etag(headers.get('ETag')) == strong
    last_modified = _clean_validator(task.last_modified)
    if last_modified:
        return _clean_validator(headers.get('Last-Modified')) == last_modified
    return False


def _now():
    return time.time()


def valid_repo(value):
    text = str(value or '').strip()
    if len(text) > 200 or not _REPO_RE.match(text):
        raise ValueError("无效的模型仓库名（应为 owner/name）")
    return text


def valid_revision(value):
    text = str(value or "main").strip() or "main"
    if len(text) > 120 or not _REV_RE.match(text) or ".." in text or text.startswith("-"):
        raise ValueError("无效的版本/分支名")
    return text


def safe_relative_file(value):
    raw = str(value or "").replace("\\", "/").strip()
    if not raw or len(raw) > 500 or "\x00" in raw:
        raise ValueError("无效的下载文件名")
    if raw.startswith("/") or re.match(r"^[A-Za-z]:", raw):
        raise ValueError("下载文件名必须是仓库内的相对路径")
    parts = []
    for piece in raw.split("/"):
        if piece in ("", "."):
            continue
        if piece == "..":
            raise ValueError("下载文件名不能包含 ..")
        parts.append(piece)
    if not parts:
        raise ValueError("无效的下载文件名")
    return "/".join(parts)


def _host_of(url):
    parsed = urllib.parse.urlparse(str(url or ''))
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("下载地址必须是 http(s)")
    return parsed.hostname.lower()


class _TrustedRedirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, allowed_hosts):
        self.allowed_hosts = frozenset(allowed_hosts)

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if _host_of(newurl) not in self.allowed_hosts:
            raise urllib.error.HTTPError(newurl, code, "redirect to untrusted host", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class _Cancelled(Exception):
    pass


class DownloadTask:
    ROW_FIELDS = (
        "id", "repo", "file", "revision", "url", "etag", "last_modified", "dest", "part", "name", "kind",
        "state", "downloaded_bytes", "total_bytes", "error", "message",
        "created_at", "updated_at", "completed_at", "root", "use_proxy",
    )

    def __init__(self, repo, file, revision, dest, part, url, root=None, use_proxy=False):
        self.id = uuid.uuid4().hex[:12]
        self.repo = repo
        self.file = file
        self.revision = revision
        self.url = url
        self.etag = ""
        self.last_modified = ""
        self.dest = str(dest)
        self.part = str(part)
        self.root = str(root if root is not None else Path(dest).parent)
        self.use_proxy = bool(use_proxy)
        self.name = repo.replace("/", " : ", 1)
        self.kind = "model"
        self.state = "queued"
        self.downloaded_bytes = 0
        self.total_bytes = None
        self.speed_bps = 0.0
        self.eta_seconds = None
        self.error = ""
        self.message = ""
        self.resumable = False
        self.created_at = _now()
        self.updated_at = self.created_at
        self.completed_at = None
        self.pause_event = threading.Event()
        self.cancel_event = threading.Event()
        self.thread = None
        self.running = False

    def touch(self):
        self.updated_at = _now()

    def public(self):
        total = self.total_bytes
        downloaded = max(0, int(self.downloaded_bytes or 0))
        progress = None
        if total and total > 0:
            progress = max(0.0, min(1.0, downloaded / float(total)))
        dest = Path(self.dest)
        return {
            "id": self.id,
            "repo": self.repo,
            "file": self.file,
            "file_name": self.file.rsplit("/", 1)[-1],
            "revision": self.revision,
            "name": self.name,
            "kind": self.kind,
            "state": self.state,
            "downloaded_bytes": downloaded,
            "total_bytes": total,
            "progress": progress,
            "speed_bps": round(float(self.speed_bps or 0.0), 1),
            "eta_seconds": int(self.eta_seconds) if self.eta_seconds is not None else None,
            "error": self.error,
            "message": self.message,
            "resumable": bool(self.resumable),
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "completed_at": self.completed_at,
            "dest": self.dest,
            "dest_name": dest.name,
            "file_exists": dest.is_file(),
            "use_proxy": self.use_proxy,
            "route": "proxy" if self.use_proxy else "direct",
        }

    def to_row(self):
        return {key: getattr(self, key) for key in self.ROW_FIELDS}


class DownloadManager:
    def __init__(self, download_dir, state_path=None, allowed_hosts=None, max_concurrent=2, legacy_roots=None):
        self.download_dir = Path(download_dir).expanduser().resolve()
        self.download_dir.mkdir(parents=True, exist_ok=True)
        self.state_path = Path(state_path).expanduser().resolve() if state_path else self.download_dir / 'downloads-state.json'
        self.allowed_hosts = frozenset(allowed_hosts or HF_HOSTS)
        self.known_roots = {self.download_dir}
        for legacy in legacy_roots or ():
            try:
                self.known_roots.add(Path(legacy).expanduser().resolve())
            except (TypeError, ValueError, OSError):
                pass
        self.max_concurrent = max(1, int(max_concurrent))
        self.lock = threading.RLock()
        self.tasks = {}
        self._shutdown = False
        self.last_error = ''
        self._load()

    # ---------- persistence ----------
    def _record_error(self, message):
        text = str(message)[:500]
        if text != self.last_error:
            logging.getLogger(__name__).warning('download_manager: %s', text)
        self.last_error = text

    def _load(self):
        try:
            text = self.state_path.read_text(encoding='utf-8')
        except FileNotFoundError:
            return
        except OSError as exc:
            self._record_error('读取下载状态失败：' + str(exc)[:300])
            return
        try:
            raw = json.loads(text)
        except ValueError as exc:
            self._record_error('下载状态文件损坏，已忽略历史：' + str(exc)[:200])
            return
        rows = raw.get('tasks') if isinstance(raw, dict) else raw
        if not isinstance(rows, list):
            self._record_error('下载状态文件格式无效，已忽略历史')
            return
        if isinstance(raw, dict) and isinstance(raw.get('roots'), list):
            for saved_root in raw.get('roots'):
                if isinstance(saved_root, str) and saved_root.strip():
                    try:
                        self.known_roots.add(Path(saved_root).expanduser().resolve())
                    except (ValueError, OSError):
                        pass
        skipped = 0
        for row in rows:
            if not isinstance(row, dict):
                skipped += 1
                continue
            try:
                dest_value = Path(str(row.get('dest') or ''))
                part_value = Path(str(row.get('part') or ''))
                saved_root = row.get('root')
                if isinstance(saved_root, str) and saved_root.strip():
                    task_root = Path(saved_root).expanduser().resolve()
                    if task_root not in self.known_roots:
                        raise ValueError('unknown download root')
                else:
                    task_root = None
                    for candidate in sorted(self.known_roots, key=lambda p: -len(str(p))):
                        try:
                            self._confined(dest_value, candidate)
                            self._confined(part_value, candidate)
                            task_root = candidate
                            break
                        except (ValueError, OSError):
                            continue
                    if task_root is None:
                        raise ValueError('legacy download path outside known roots')
                proxy_flag = row.get('use_proxy', False)
                if not isinstance(proxy_flag, bool):
                    raise ValueError('invalid proxy flag')
                task = DownloadTask(
                    valid_repo(row.get('repo')),
                    safe_relative_file(row.get('file')),
                    valid_revision(row.get('revision')),
                    self._confined(dest_value, task_root),
                    self._confined(part_value, task_root),
                    str(row.get('url') or ''),
                    root=task_root, use_proxy=proxy_flag,
                )
            except (ValueError, OSError):
                skipped += 1
                continue
            permitted_hosts = (self.allowed_hosts | HF_MIRROR_HOSTS) if task.use_proxy else self.allowed_hosts
            if not task.url or _host_of(task.url) not in permitted_hosts:
                skipped += 1
                continue
            task.id = str(row.get('id') or task.id)
            for key in ('name', 'kind', 'state', 'error', 'message', 'etag', 'last_modified'):
                if row.get(key) is not None:
                    setattr(task, key, str(row.get(key)))
            for key in ('downloaded_bytes', 'total_bytes', 'created_at', 'updated_at', 'completed_at'):
                value = row.get(key)
                setattr(task, key, value if isinstance(value, (int, float)) else None)
            if task.total_bytes is not None:
                task.total_bytes = int(task.total_bytes)
            part = Path(task.part)
            if task.state == 'completed':
                # 已完成任务的 .part 已发布为 dest，不能用它推断进度；优先信任持久化字节数，缺失时回退。
                if task.total_bytes is not None and not task.downloaded_bytes:
                    task.downloaded_bytes = task.total_bytes
                elif task.total_bytes is None:
                    dest_file = Path(task.dest)
                    if dest_file.is_file():
                        task.downloaded_bytes = dest_file.stat().st_size
                    elif task.downloaded_bytes is None:
                        task.downloaded_bytes = 0
            elif part.is_file():
                task.downloaded_bytes = part.stat().st_size
            else:
                task.downloaded_bytes = 0
            if task.state in INTERRUPTED_STATES:
                task.state = 'paused'
                task.message = '服务重启，任务已暂停'
                task.speed_bps = 0.0
                task.eta_seconds = None
            task.pause_event = threading.Event()
            task.cancel_event = threading.Event()
            task.thread = None
            task.running = False
            if task.id in self.tasks:
                skipped += 1
                continue
            self.tasks[task.id] = task
        if skipped:
            self._record_error('已跳过 %d 条无效的下载历史记录' % skipped)

    def _save_locked(self):
        payload = {'version': 1, 'saved_at': _now(), 'roots': sorted(str(root) for root in self.known_roots), 'tasks': [task.to_row() for task in self.tasks.values()]}
        try:
            self.state_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_path.with_suffix(self.state_path.suffix + '.tmp')
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding='utf-8')
            os.replace(tmp, self.state_path)
            self.last_error = ''
        except OSError as exc:
            self._record_error('保存下载状态失败：' + str(exc)[:300])

    # ---------- path safety ----------
    def _confined(self, path, root=None):
        target = Path(path).resolve(strict=False)
        boundary = Path(root) if root is not None else self.download_dir
        try:
            target.relative_to(boundary)
        except ValueError:
            raise ValueError("下载路径超出受控目录")
        return target

    def _allocate_dest(self, repo, relative):
        owner, name = repo.split("/", 1)
        folder = re.sub(r'[^A-Za-z0-9_.-]+', '_', owner + '__' + name)[:120] or 'model'
        target = self._confined(self.download_dir / folder / Path(*relative.split('/')))
        target.parent.mkdir(parents=True, exist_ok=True)
        return self._next_free_path(target)

    @staticmethod
    def _next_free_path(path, strict=False):
        path = Path(path)
        if not path.exists():
            return path
        stem, suffix = path.stem, path.suffix
        for index in range(2, 1000):
            candidate = path.with_name(stem + ' (' + str(index) + ')' + suffix)
            if not candidate.exists():
                return candidate
        if strict:
            raise ValueError('目标文件已存在且无法分配新名称')
        return path

    def _unique_path(self, path):
        return self._next_free_path(path, strict=True)

    # ---------- task control ----------
    def _get(self, task_id):
        task = self.tasks.get(str(task_id or ''))
        if task is None:
            raise KeyError("下载任务不存在")
        return task

    def _resolve_url(self, repo, revision, file, use_proxy=False):
        base = HF_PROXY_BASE if use_proxy else "https://huggingface.co"
        return (base + "/" + repo + "/resolve/" + urllib.parse.quote(revision, safe="/")
                + "/" + urllib.parse.quote(file, safe="/") + "?download=true")

    def create(self, repo, file, revision='main', use_proxy=False):
        repo = valid_repo(repo)
        relative = safe_relative_file(file)
        revision = valid_revision(revision)
        if not isinstance(use_proxy, bool):
            raise ValueError('代理选项必须是布尔值')
        with self.lock:
            if self._shutdown:
                raise ValueError("下载服务正在关闭")
            for task in self.tasks.values():
                if task.repo == repo and task.file == relative and task.revision == revision and task.state in ACTIVE_STATES:
                    return task.public()
            dest = self._allocate_dest(repo, relative)
            part = Path(str(dest) + '.part')
            task = DownloadTask(repo, relative, revision, dest, part, self._resolve_url(repo, revision, relative, use_proxy), root=self.download_dir, use_proxy=use_proxy)
            if part.is_file():
                task.downloaded_bytes = part.stat().st_size
            self.tasks[task.id] = task
            self._save_locked()
            self._pump_locked()
            return task.public()

    def _pump_locked(self):
        if self._shutdown:
            return
        active = sum(1 for task in self.tasks.values() if task.running)
        for task in sorted(self.tasks.values(), key=lambda item: item.created_at):
            if active >= self.max_concurrent:
                break
            if task.state != 'queued' or task.running:
                continue
            task.state = 'downloading'
            task.error = ''
            task.message = ''
            task.pause_event.clear()
            task.cancel_event.clear()
            task.running = True
            task.touch()
            thread = threading.Thread(target=self._worker, args=(task,), daemon=True, name='aila-download-' + task.id)
            task.thread = thread
            thread.start()
            active += 1

    def pause(self, task_id):
        with self.lock:
            task = self._get(task_id)
            if task.state == 'queued':
                task.pause_event.set()
                task.state = 'paused'
                task.message = '已暂停'
            elif task.state == 'downloading':
                task.pause_event.set()
                task.state = 'pausing'
                task.message = '正在暂停'
            else:
                return task.public()
            task.touch()
            self._save_locked()
            return task.public()

    def resume(self, task_id):
        with self.lock:
            task = self._get(task_id)
            if task.state != 'paused':
                return task.public()
            task.pause_event.clear()
            task.cancel_event.clear()
            task.state = 'queued'
            task.message = ''
            task.touch()
            self._save_locked()
            self._pump_locked()
            return task.public()

    def retry(self, task_id):
        with self.lock:
            task = self._get(task_id)
            if task.state != 'failed':
                return task.public()
            task.error = ''
            task.message = ''
            task.pause_event.clear()
            task.cancel_event.clear()
            task.state = 'queued'
            task.touch()
            self._save_locked()
            self._pump_locked()
            return task.public()

    def cancel(self, task_id):
        with self.lock:
            task = self._get(task_id)
            if task.state in ('completed', 'publishing'):
                return {'ok': False, 'error': '已完成的任务不能取消，请从列表中移除'}
            task.cancel_event.set()
            task.pause_event.clear()
            if task.running:
                task.state = 'cancelling'
                task.message = '正在取消'
                task.touch()
                self._save_locked()
                return {'ok': True, 'cancelling': task.id}
            self._cleanup_cancel_locked(task)
            self._save_locked()
            return {'ok': True, 'cancelled': task.id}

    def _cleanup_cancel_locked(self, task):
        try:
            Path(task.part).unlink(missing_ok=True)
        except OSError:
            pass
        self.tasks.pop(task.id, None)

    def clear_completed(self):
        with self.lock:
            ids = [task.id for task in self.tasks.values() if task.state == 'completed']
            for task_id in ids:
                self.tasks.pop(task_id, None)
            self._save_locked()
            return {'ok': True, 'cleared': len(ids), 'snapshot': self._snapshot_locked()}

    def remove(self, task_id, delete_file=False):
        with self.lock:
            task = self._get(task_id)
            if task.running or task.state in ('queued', 'downloading', 'pausing', 'cancelling'):
                raise ValueError('任务仍在进行，请先取消')
            self.tasks.pop(task.id, None)
            deleted = False
            delete_error = ''
            if delete_file:
                target = Path(task.dest)
                try:
                    if target.is_file():
                        target.unlink()
                        deleted = True
                except OSError as exc:
                    delete_error = str(exc)[:300]
            try:
                Path(task.part).unlink(missing_ok=True)
            except OSError:
                pass
            self._save_locked()
            if delete_error:
                prefix = (self.last_error + '；') if self.last_error else ''
                self._record_error(prefix + '删除已发布文件失败：' + delete_error)
            return {'ok': True, 'removed': task_id, 'file_deleted': deleted, 'snapshot': self._snapshot_locked()}

    def reveal(self, task_id):
        with self.lock:
            task = self._get(task_id)
            target = Path(task.dest)
        folder = target.parent if target.exists() else self.download_dir
        if target.exists():
            self._spawn(['explorer', '/select,', str(target)] if os.name == 'nt' else ['xdg-open', str(folder)])
        else:
            self._spawn(['explorer', str(folder)] if os.name == 'nt' else ['xdg-open', str(folder)])
        return {'ok': True, 'path': str(target if target.exists() else folder)}

    def open_dir(self):
        self._spawn(['explorer', str(self.download_dir)] if os.name == 'nt' else ['xdg-open', str(self.download_dir)])
        return {'ok': True, 'path': str(self.download_dir)}

    @staticmethod
    def _spawn(args):
        subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)

    def retarget(self, path):
        """Change where new tasks are written without orphaning existing task paths."""
        target = Path(path).expanduser().resolve()
        with self.lock:
            if target == self.download_dir:
                return str(target)
            active = sum(1 for task in self.tasks.values() if task.state in ACTIVE_STATES)
            if active:
                raise RuntimeError('仍有 %d 个下载任务未结束，请先完成或取消后再更改模型目录' % active)
            previous = self.download_dir
            target.mkdir(parents=True, exist_ok=True)
            self.download_dir = target
            self.known_roots.add(target)
            self._save_locked()
            return str(previous)

    def config(self):
        return {'ok': True, 'download_dir': str(self.download_dir), 'allowed_hosts': sorted(self.allowed_hosts), 'proxy_base': HF_PROXY_BASE, 'proxy_hosts': sorted(HF_MIRROR_HOSTS), 'max_concurrent': self.max_concurrent, 'state_path': str(self.state_path), 'last_error': self.last_error}

    def snapshot(self):
        with self.lock:
            return self._snapshot_locked()

    def _snapshot_locked(self):
        tasks = sorted(self.tasks.values(), key=lambda task: -float(task.created_at or 0))
        active = sum(1 for task in tasks if task.state in ('queued', 'downloading', 'pausing', 'paused', 'cancelling'))
        completed = sum(1 for task in tasks if task.state == 'completed')
        return {'ok': True, 'download_dir': str(self.download_dir), 'tasks': [task.public() for task in tasks], 'active_count': active, 'completed_count': completed, 'max_concurrent': self.max_concurrent, 'last_error': self.last_error, 'updated_at': _now()}

    # ---------- worker ----------
    def _worker(self, task):
        try:
            self._download(task)
        except _Cancelled:
            pass
        except Exception as exc:
            with self.lock:
                if not task.cancel_event.is_set() and task.state not in ('paused', 'pausing'):
                    task.state = 'failed'
                    task.error = str(exc)[:500] or exc.__class__.__name__
                    task.speed_bps = 0.0
                    task.eta_seconds = None
        finally:
            with self.lock:
                task.running = False
                task.thread = None
                if task.cancel_event.is_set():
                    self._cleanup_cancel_locked(task)
                elif task.pause_event.is_set() and task.state in ('pausing', 'downloading'):
                    task.state = 'paused'
                    task.message = '已暂停'
                    task.speed_bps = 0.0
                    task.eta_seconds = None
                task.touch()
                self._save_locked()
                self._pump_locked()

    def _download(self, task):
        permitted_hosts = (self.allowed_hosts | HF_MIRROR_HOSTS) if task.use_proxy else self.allowed_hosts
        if _host_of(task.url) not in permitted_hosts:
            raise IOError('下载地址不在允许的主机列表内')
        dest = Path(task.dest)
        part = Path(task.part)
        dest.parent.mkdir(parents=True, exist_ok=True)
        # Respect the user's Windows/PAC or environment HTTP proxy.  The earlier
        # empty ProxyHandler disabled it, so Hugging Face downloads failed on
        # machines whose system proxy is the only working route to the internet.
        # Redirects are still checked hop by hop against the explicit allowlist.
        opener = urllib.request.build_opener(urllib.request.ProxyHandler(), _TrustedRedirect(permitted_hosts))
        restarted = False
        while True:
            if task.cancel_event.is_set():
                raise _Cancelled()
            if task.pause_event.is_set():
                return
            offset = part.stat().st_size if part.is_file() else 0
            validator = _if_range_value(task.etag, task.last_modified)
            if offset > 0 and not validator:
                # 旧版状态没有校验器，或源站从未提供校验器：无法证明旧前缀属于当前资源，从头下载。
                part.unlink(missing_ok=True)
                offset = 0
                with self.lock:
                    task.downloaded_bytes = 0
                    task.total_bytes = None
                    task.etag = ''
                    task.last_modified = ''
                    task.resumable = False
                    task.touch()
            headers = {'User-Agent': USER_AGENT, 'Accept': 'application/octet-stream'}
            if offset > 0:
                headers['Range'] = 'bytes=%d-' % offset
                headers['If-Range'] = validator
            request = urllib.request.Request(task.url, headers=headers)
            try:
                response = opener.open(request, timeout=45)
            except urllib.error.HTTPError as exc:
                if exc.code == 416 and offset:
                    part.unlink(missing_ok=True)
                    with self.lock:
                        task.downloaded_bytes = 0
                        task.total_bytes = None
                        task.etag = ''
                        task.last_modified = ''
                        task.resumable = False
                        task.touch()
                    raise IOError('断点位置无效，已清除临时文件，请重试')
                if exc.code in (401, 403):
                    raise IOError('该仓库需要登录或授权（HTTP %d）' % exc.code)
                if exc.code == 404:
                    raise IOError('文件不存在或仓库不可访问（HTTP 404）')
                raise IOError('下载请求失败（HTTP %d）' % exc.code)
            except urllib.error.URLError as exc:
                raise IOError('无法连接下载服务器：' + str(getattr(exc, 'reason', exc)))
            try:
                code = response.getcode()
                etag = _clean_validator(response.headers.get('ETag'))
                last_modified = _clean_validator(response.headers.get('Last-Modified'))
                total = None
                restart = False
                if code == 206:
                    match = _CONTENT_RANGE_RE.match((response.headers.get('Content-Range') or '').strip())
                    if offset <= 0 or not match:
                        restart = True
                    else:
                        start, end, ranged_total = int(match.group(1)), int(match.group(2)), int(match.group(3))
                        length = response.headers.get('Content-Length')
                        if (start != offset or end < start or ranged_total <= end
                                or (length is not None and (not str(length).isdigit() or int(length) != end - start + 1))
                                or (task.total_bytes is not None and int(task.total_bytes) != ranged_total)
                                or not _response_matches_validator(task, response.headers)):
                            restart = True
                        else:
                            total = ranged_total
                    if restart:
                        if restarted:
                            part.unlink(missing_ok=True)
                            raise IOError('下载服务器返回的续传区间与本地临时文件不一致，已清除临时文件，请重试')
                        restarted = True
                        part.unlink(missing_ok=True)
                        with self.lock:
                            task.downloaded_bytes = 0
                            task.total_bytes = None
                            task.etag = ''
                            task.last_modified = ''
                            task.resumable = False
                            task.touch()
                        continue
                elif code == 200:
                    if offset:
                        part.unlink(missing_ok=True)
                        offset = 0
                    length = response.headers.get('Content-Length')
                    if length and str(length).isdigit():
                        total = int(length)
                else:
                    raise IOError('下载请求返回了意外状态（HTTP %d）' % code)
                with self.lock:
                    task.etag = etag
                    task.last_modified = last_modified
                    task.total_bytes = total
                    task.downloaded_bytes = offset
                    task.resumable = code == 206
                    task.touch()
                samples = deque([(time.monotonic(), offset)])
                last_save = 0.0
                with open(part, 'ab' if offset else 'wb') as handle:
                    while True:
                        if task.cancel_event.is_set():
                            raise _Cancelled()
                        if task.pause_event.is_set():
                            handle.flush()
                            return
                        chunk = response.read(CHUNK_SIZE)
                        if not chunk:
                            break
                        handle.write(chunk)
                        offset += len(chunk)
                        mono = time.monotonic()
                        samples.append((mono, offset))
                        while len(samples) > 2 and mono - samples[0][0] > SPEED_WINDOW:
                            samples.popleft()
                        speed = 0.0
                        if len(samples) >= 2 and mono > samples[0][0]:
                            speed = (samples[-1][1] - samples[0][1]) / (mono - samples[0][0])
                        with self.lock:
                            task.downloaded_bytes = offset
                            task.speed_bps = speed
                            task.eta_seconds = ((total - offset) / speed) if total and speed > 0 and total > offset else None
                            task.touch()
                            if mono - last_save >= PROGRESS_SAVE_INTERVAL:
                                last_save = mono
                                self._save_locked()
                    handle.flush()
                    os.fsync(handle.fileno())
                # 取消/暂停检查、长度校验、原子发布与 completed 迁移在同一把锁内完成，
                # cancel()/pause() 要么在发布前生效，要么看到已完成状态。
                with self.lock:
                    if task.cancel_event.is_set():
                        raise _Cancelled()
                    if task.pause_event.is_set():
                        return
                    if total is not None and offset != total:
                        raise IOError('下载长度与预期不一致：%d / %d 字节，可重试续传' % (offset, total))
                    final = self._unique_path(dest)
                    task.state = 'publishing'
                    os.replace(part, final)
                    task.state = 'completed'
                    task.dest = str(final)
                    task.downloaded_bytes = offset
                    task.total_bytes = total if total is not None else offset
                    task.speed_bps = 0.0
                    task.eta_seconds = 0
                    task.completed_at = _now()
                    task.error = ''
                    task.message = '下载完成'
                    self._save_locked()
                return
            finally:
                try:
                    response.close()
                except Exception:
                    pass

    def shutdown(self):
        with self.lock:
            self._shutdown = True
            threads = []
            for task in self.tasks.values():
                if task.running:
                    task.pause_event.set()
                    if task.thread is not None:
                        threads.append(task.thread)
            self._save_locked()
        deadline = time.time() + 5.0
        for thread in threads:
            thread.join(timeout=max(0.1, deadline - time.time()))
