# -*- coding: utf-8 -*-
"""Aila Studio local platform extensions: system info, model library and git updates."""
from __future__ import annotations
import json, os, re, shutil, subprocess, threading, time
from pathlib import Path

def _git_exe():
    found = shutil.which('git')
    if found: return found
    for p in (r'C:\Program Files\Git\cmd\git.exe', r'C:\Program Files\Git\bin\git.exe'):
        if Path(p).is_file(): return p
    return ''

def valid_repo(value):
    s = str(value or '').strip()
    if re.match(r'^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(\.git)?/?$', s): return True
    if s.startswith('file:///') or re.match(r'^[A-Za-z]:[\\/]', s): return True
    return False

def _git(args, cwd=None, timeout=30):
    exe = _git_exe()
    if not exe: raise RuntimeError('未找到 Git，请先安装 Git for Windows')
    env = dict(os.environ)
    env.update({'GIT_TERMINAL_PROMPT':'0', 'GCM_INTERACTIVE':'never', 'GIT_ASKPASS':'echo', 'GIT_SSH_COMMAND':'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new'})
    p = subprocess.run([exe, '-c', 'core.quotepath=false'] + list(args), cwd=str(cwd) if cwd else None, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    out = p.stdout.decode('utf-8', 'replace').strip()
    err = p.stderr.decode('utf-8', 'replace').strip()
    return p.returncode, out, err

class GitUpdater:
    def __init__(self, data_dir, version):
        self.data_dir = Path(data_dir); self.version = str(version); self.lock = threading.Lock()
        self.config_path = self.data_dir / 'update.json'
        self._load()
        if not self.config.get('source_dir'): self.config['source_dir'] = os.environ.get('AILA_UPDATE_DIR', '')
        if not self.config.get('repo_url'): self.config['repo_url'] = os.environ.get('AILA_UPDATE_REPO', '')
        if not self.config.get('branch'): self.config['branch'] = os.environ.get('AILA_UPDATE_BRANCH', 'main')

    def _load(self):
        try: config = json.loads(self.config_path.read_text(encoding='utf-8'))
        except Exception: config = {}
        if not isinstance(config, dict): config = {}
        self.config = config
        for k, v in {'repo_url':'', 'branch':'main', 'source_dir':''}.items(): self.config.setdefault(k, v)

    def _save(self):
        self.data_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.config_path.with_suffix('.tmp'); tmp.write_text(json.dumps(self.config, ensure_ascii=False, indent=2), encoding='utf-8'); os.replace(tmp, self.config_path)

    def public_config(self):
        return {'ok': True, 'repo_url': self.config.get('repo_url',''), 'branch': self.config.get('branch','main'), 'source_dir': self.config.get('source_dir',''), 'installed_version': self.version, 'git': bool(_git_exe()), 'channel': 'GitHub 仓库'}

    def configure(self, body):
        url = str(body.get('repo_url') or '').strip(); branch = str(body.get('branch') or 'main').strip(); src = str(body.get('source_dir') or '').strip()
        if url and not valid_repo(url): raise ValueError('仅支持 https://github.com/owner/repo 仓库地址或本地测试仓库')
        if branch and (not re.match(r'^[A-Za-z0-9._/-]+$', branch) or '..' in branch or branch.startswith('-') or branch.startswith('/')): raise ValueError('分支名称无效')
        self.config.update({'repo_url': url, 'branch': branch or 'main', 'source_dir': src})
        self._save(); return self.public_config()

    def _local_head(self, source):
        p = Path(source) if source else None
        if not p or not (p / '.git').exists(): return ''
        code, out, err = _git(['rev-parse', 'HEAD'], p, 10)
        return out if code == 0 else ''

    def _guard(self):
        if not self.config.get('repo_url'): raise ValueError('尚未配置 GitHub 更新仓库')
        if not _git_exe(): raise ValueError('未找到 Git，请先安装 Git for Windows')

    def check(self):
        with self.lock:
            self._guard()
            url = self.config['repo_url']; branch = self.config.get('branch') or 'main'; src = self.config.get('source_dir','')
            ref = 'refs/heads/' + branch
            code, out, err = _git(['ls-remote', url, ref], timeout=35)
            if code != 0 or not out: raise RuntimeError((err or '远端未返回分支 ' + branch)[:600])
            remote = out.splitlines()[0].split('\t',1)[0].strip()
            local = self._local_head(src) if src else ''
            ahead = bool(remote and remote != local)
            if ahead and local:
                # 只读判断：远端提交已在本地对象库且是本地 HEAD 的祖先，说明本地领先，无需更新。
                code, _, _ = _git(['cat-file', '-e', remote + '^{commit}'], src, 10)
                if code == 0:
                    code2, _, _ = _git(['merge-base', '--is-ancestor', remote, local], src, 15)
                    if code2 == 0: ahead = False
            code_b, local_branch, _ = _git(['rev-parse', '--abbrev-ref', 'HEAD'], src, 10) if local else (1, '', '')
            mismatch = bool(local and code_b == 0 and local_branch.strip() != branch)
            checked_at = time.strftime('%Y-%m-%dT%H:%M:%S%z')
            if mismatch:
                hint = '本地副本分支为 ' + local_branch.strip() + '，与配置分支 ' + branch + ' 不一致；请调整更新分支配置，或为另一个分支指定独立的 source_dir'
                return {'ok': False, 'error': hint, 'branch_mismatch': True, 'update_available': False, 'current': local, 'latest': remote, 'branch': branch, 'repo_url': url, 'has_checkout': True, 'checkout_missing': False, 'installed_version': self.version, 'checked_at': checked_at, 'summary': hint}
            summary = ('发现新提交，可拉取更新' if ahead else '当前已是最新版本') if local else ('远端仓库可访问；首次拉取将克隆源码' if remote else '')
            return {'ok': True, 'branch_mismatch': False, 'update_available': ahead, 'current': local, 'latest': remote, 'branch': branch, 'repo_url': url, 'has_checkout': bool(local), 'checkout_missing': bool(src and not local), 'installed_version': self.version, 'checked_at': checked_at, 'summary': summary}

    def pull(self, force=False):
        with self.lock:
            self._guard()
            url = self.config['repo_url']; branch = self.config.get('branch') or 'main'; src = self.config.get('source_dir','')
            if not src: raise ValueError('尚未配置更新目录 source_dir（运行目录需为 Git 工作副本，或设置 AILA_UPDATE_DIR）')
            dest = Path(src)
            if dest.exists() and not (dest / '.git').exists():
                raise RuntimeError('更新目录不是 Git 工作副本：' + str(dest))
            if not dest.exists():
                dest.parent.mkdir(parents=True, exist_ok=True)
                code, out, err = _git(['clone', '--branch', branch, '--single-branch', url, str(dest)], timeout=180)
                if code != 0: raise RuntimeError((err or '克隆失败')[:800])
                code2, head, _ = _git(['rev-parse', 'HEAD'], dest, 10)
                return {'ok': True, 'updated': True, 'cloned': True, 'changed': 0, 'previous': '', 'current': head, 'branch': branch, 'message': '已从 GitHub 仓库克隆更新源'}
            old = self._local_head(src)
            code, branch_out, err = _git(['rev-parse', '--abbrev-ref', 'HEAD'], dest, 10)
            if code != 0: raise RuntimeError((err or '无法读取本地分支')[:500])
            if branch_out.strip() != branch: raise RuntimeError('本地分支为 ' + branch_out.strip() + '，与更新分支 ' + branch + ' 不一致；请调整更新分支配置，或为另一个分支指定独立的 source_dir（现有副本不会被修改）')
            code, status, err = _git(['status', '--porcelain', '--untracked-files=no'], dest, 15)
            if code != 0: raise RuntimeError((err or '无法读取工作区状态')[:500])
            if status.strip() and not force: raise RuntimeError('工作区存在未提交修改，已停止拉取以避免覆盖本地改动')
            code, out, err = _git(['fetch', url, 'refs/heads/' + branch], dest, timeout=120)
            if code != 0: raise RuntimeError((err or 'git fetch 失败')[:800])
            code, new, err = _git(['rev-parse', 'FETCH_HEAD'], dest, 10)
            if code != 0: raise RuntimeError((err or '无法解析远端提交')[:500])
            if new == old: return {'ok': True, 'updated': False, 'changed': 0, 'previous': old, 'current': old, 'branch': branch, 'message': '已是最新提交，无需拉取'}
            code_anc, _, _ = _git(['merge-base', '--is-ancestor', new, old], dest, 15)
            if code_anc == 0:
                return {'ok': True, 'updated': False, 'changed': 0, 'previous': old[:12], 'current': old[:12], 'branch': branch, 'message': '本地分支已领先远端提交，无需拉取'}
            code, cnt, err = _git(['rev-list', '--count', old + '..' + new], dest, 15)
            code2, merge, err2 = _git(['merge', '--ff-only', 'FETCH_HEAD'], dest, 60)
            if code2 != 0:
                # Public 0.1.1 was published after an unrelated history rewrite. A clean
                # legacy checkout cannot fast-forward; preserve it and clone the selected
                # branch instead of leaving the updater permanently stuck. Never discard
                # a dirty worktree or overwrite the backup.
                # merge-base exits 1 only when there is no common ancestor. Related
                # branches that merely diverged keep their local commits and report
                # the fast-forward error instead of being replaced.
                code_base, base, _ = _git(['merge-base', old, new], dest, 15)
                incompatible = code_base == 1 and not base.strip()
                if not incompatible: raise RuntimeError('无法快进更新：' + (err2 or '')[:700])
                stamp = time.strftime('%Y%m%d-%H%M%S')
                backup = dest.with_name(dest.name + '.backup-' + stamp)
                suffix = 1
                while backup.exists(): backup = dest.with_name(dest.name + '.backup-' + stamp + '-' + str(suffix)); suffix += 1
                try:
                    os.replace(str(dest), str(backup))
                    clone_code, _, clone_err = _git(['clone', '--branch', branch, '--single-branch', url, str(dest)], timeout=180)
                    if clone_code != 0: raise RuntimeError((clone_err or '克隆替换副本失败')[:800])
                    read_code, head, read_err = _git(['rev-parse', 'HEAD'], dest, 15)
                    if read_code != 0 or not head.strip(): raise RuntimeError((read_err or '替换后无法读取提交')[:500])
                except Exception:
                    # Keep the original checkout recoverable at its backup path. If a
                    # partial clone was created, move it aside rather than deleting it.
                    if backup.exists():
                        if dest.exists(): os.replace(str(dest), str(dest.with_name(dest.name + '.failed-' + stamp)))
                        os.replace(str(backup), str(dest))
                    raise
                return {'ok': True, 'updated': True, 'replaced_checkout': True, 'changed': None, 'previous': old[:12], 'current': head.strip()[:12], 'backup': str(backup), 'branch': branch, 'message': '旧更新副本的历史与远端不兼容，已保留备份并重新克隆源码；当前安装版本未替换，部署并重启后生效'}
            code3, head, err3 = _git(['rev-parse', 'HEAD'], dest, 15)
            if code3 != 0 or not head.strip(): raise RuntimeError((err3 or '拉取后无法读取本地提交')[:500])
            head = head.strip()
            updated = head != old
            changed = (int(cnt.strip() or '0') if code == 0 else None) if updated else 0
            return {'ok': True, 'updated': updated, 'changed': changed, 'previous': old[:12], 'current': head[:12], 'branch': branch, 'message': ('已通过 git fetch + fast-forward 拉取更新到更新目录；更新器不部署当前安装，部署并重启后生效' if updated else '已是最新提交，无需拉取')}

def system_info():
    info = {'ok': True, 'cpu_name': '', 'gpu_name': '', 'gpu_vendor': '', 'cores': os.cpu_count() or 0, 'memory_total': 0, 'memory_available': 0, 'cpu_usage': 0.0, 'vram_total': 0, 'arch': os.environ.get('PROCESSOR_ARCHITECTURE','x64')}
    if os.name != 'nt':
        return info
    try:
        import ctypes
        from ctypes import wintypes
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [('dwLength', wintypes.DWORD), ('dwMemoryLoad', wintypes.DWORD), ('ullTotalPhys', ctypes.c_ulonglong), ('ullAvailPhys', ctypes.c_ulonglong), ('ullTotalPageFile', ctypes.c_ulonglong), ('ullAvailPageFile', ctypes.c_ulonglong), ('ullTotalVirtual', ctypes.c_ulonglong), ('ullAvailVirtual', ctypes.c_ulonglong), ('ullAvailExtendedVirtual', ctypes.c_ulonglong)]
        m = MEMORYSTATUSEX(); m.dwLength = ctypes.sizeof(m); ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
        info['memory_total'] = int(m.ullTotalPhys); info['memory_available'] = int(m.ullAvailPhys)
        class FILETIME(ctypes.Structure): _fields_ = [('lo', wintypes.DWORD), ('hi', wintypes.DWORD)]
        def ft(v): return (v.hi << 32) + v.lo
        def times():
            idle, kern, user = FILETIME(), FILETIME(), FILETIME()
            ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kern), ctypes.byref(user)); return ft(idle), ft(kern), ft(user)
        a = times(); time.sleep(0.08); b = times()
        d_idle, d_kern, d_user = b[0]-a[0], b[1]-a[1], b[2]-a[2]
        den = d_kern + d_user
        info['cpu_usage'] = round(max(0.0, min(100.0, (1.0 - (d_idle / den)) * 100.0)), 1) if den > 0 else 0.0
    except Exception: pass
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r'HARDWARE\DESCRIPTION\System\CentralProcessor\0') as k: info['cpu_name'] = str(winreg.QueryValueEx(k, 'ProcessorNameString')[0]).strip()
    except Exception: pass
    try:
        import winreg
        base = r'SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, base) as k:
            i = 0; gpus = []
            while True:
                try:
                    sub = winreg.EnumKey(k, i); i += 1
                    if not sub.isdigit(): continue
                    with winreg.OpenKey(k, sub) as sk:
                        try: name = str(winreg.QueryValueEx(sk, 'DriverDesc')[0])
                        except Exception: continue
                        if not name or name.lower() == 'microsoft basic display adapter': continue
                        size = 0
                        try:
                            raw = winreg.QueryValueEx(sk, 'HardwareInformation.qwMemorySize')[0]
                            size = int(raw) if isinstance(raw, int) else int.from_bytes(raw, 'little') if isinstance(raw, bytes) else int(raw)
                        except Exception:
                            try: size = int(winreg.QueryValueEx(sk, 'HardwareInformation.MemorySize')[0])
                            except Exception: pass
                        gpus.append((name, size))
                except OSError: break
            if gpus:
                gpus.sort(key=lambda x: -x[1]); info['gpu_name'] = gpus[0][0]; info['vram_total'] = gpus[0][1]; info['gpu_vendor'] = info['gpu_name'].split()[0]; info['gpu_count'] = len(gpus)
    except Exception: pass
    return info

def scan_library(models_root, configured_model='', draft_model='', downloads_dir=''):
    roots = []
    for p in (models_root, downloads_dir):
        if p and Path(p).is_dir() and Path(p).resolve() not in [r.resolve() for r in roots]: roots.append(Path(p))
    def _positive_ctx(v):
        if isinstance(v, bool): return 0
        try: n = int(v)
        except (TypeError, ValueError): return 0
        return n if n > 0 else 0
    out = []
    for root in roots:
        for d in sorted(root.iterdir(), key=lambda x: x.name.lower()):
            if not d.is_dir() or d.name.startswith('.') or d.name in ('downloads',): continue
            if not (d / 'config.json').is_file(): continue
            item = {'id': d.name, 'path': str(d), 'name': d.name, 'format': 'Safetensors', 'type': 'LLM', 'size_bytes': 0, 'files': [], 'modified': int(d.stat().st_mtime), 'quantization': '', 'architecture': '', 'context_max': 0, 'configured': False, 'runnable': False}
            try:
                cfg = json.loads((d / 'config.json').read_text(encoding='utf-8'))
                item['architecture'] = ','.join(cfg.get('architectures') or []) or str(cfg.get('model_type') or '')
                text_cfg = cfg.get('text_config') if isinstance(cfg.get('text_config'), dict) else {}
                for raw in (cfg.get('max_position_embeddings'), cfg.get('max_seq_len'), text_cfg.get('max_position_embeddings'), text_cfg.get('max_seq_len')):
                    n = _positive_ctx(raw)
                    if n:
                        item['context_max'] = n
                        break
                q = cfg.get('quantization_config') or {}; item['quantization'] = str(q.get('quant_method') or q.get('quant_type') or '')
            except Exception: pass
            total = 0; files = []
            try:
                for f in d.iterdir():
                    if not f.is_file(): continue
                    sz = f.stat().st_size; total += sz
                    suf = f.suffix.lower()
                    if suf in ('.safetensors', '.gguf', '.bin', '.pt', '.onnx') or f.name in ('config.json','tokenizer.json'):
                        files.append({'name': f.name, 'size': sz})
                    if suf == '.gguf': item['format'] = 'GGUF'
                item['files'] = sorted(files, key=lambda x: -x['size'])[:30]
            except Exception: pass
            item['size_bytes'] = total
            label = (d.name + ' ' + item['architecture']).lower()
            if 'dflash' in label or 'draft' in label or 'mtp' in label: item['type'] = 'Drafter'
            elif 'embed' in label or 'bge' in label or 'rerank' in label: item['type'] = 'Embedding'
            if configured_model and Path(configured_model).resolve() == d.resolve(): item['configured'] = True; item['runnable'] = item['type'] == 'LLM'
            if draft_model and Path(draft_model).resolve() == d.resolve(): item['role'] = 'DFlash 2 草稿模型'
            out.append(item)
    return {'ok': True, 'models': out, 'roots': [str(r) for r in roots], 'downloads_dir': str(downloads_dir) if downloads_dir else '', 'scanned_at': time.strftime('%Y-%m-%dT%H:%M:%S%z')}

# ---------- Model Search proxy (Hugging Face public API) ----------
def _hf_get(path, timeout=8, max_bytes=3_000_000):
    import urllib.request, urllib.parse, urllib.error
    url = 'https://huggingface.co' + path
    req = urllib.request.Request(url, headers={'User-Agent': 'AilaStudio/0.1.1', 'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(max_bytes)
    except urllib.error.HTTPError as exc:
        if exc.code == 404: raise LookupError('模型不存在或仓库不可访问')
        if exc.code == 401: raise PermissionError('该仓库需要登录或访问授权')
        raise ConnectionError('Hugging Face 返回 HTTP ' + str(exc.code))
    except Exception as exc:
        raise ConnectionError('无法连接 Hugging Face：' + str(getattr(exc, 'reason', exc)))
    try:
        return json.loads(raw.decode('utf-8'))
    except Exception:
        raise ConnectionError('Hugging Face 返回了无法解析的响应')


def _hf_card(repo):
    text = str(repo or '')
    if not re.match(r'^[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$', text): raise ValueError('无效的模型仓库名')
    return text


def hf_search(query='', sort='downloads', limit=20):
    import urllib.parse
    text = str(query or '').strip()[:120]; limit = max(1, min(40, int(limit or 20)))
    q = {'search': text, 'limit': limit, 'full': 'false'}
    if sort == 'likes': q['sort'] = 'likes'; q['direction'] = '-1'
    elif sort == 'modified': q['sort'] = 'lastModified'; q['direction'] = '-1'
    elif sort == 'downloads': q['sort'] = 'downloads'; q['direction'] = '-1'
    rows = _hf_get('/api/models?' + urllib.parse.urlencode(q), timeout=10)
    out = []
    for r in rows if isinstance(rows, list) else []:
        tags = r.get('tags') or []
        out.append({'id': r.get('id') or r.get('modelId') or '', 'downloads': r.get('downloads') or 0, 'likes': r.get('likes') or 0,
                    'modified': r.get('lastModified') or r.get('createdAt') or '', 'pipeline': r.get('pipeline_tag') or '',
                    'library': r.get('library_name') or '', 'tags': [str(t) for t in tags if isinstance(t, str)][:24],
                    'gated': bool(r.get('gated'))})
    return {'ok': True, 'data': out, 'query': text, 'sort': sort, 'source': 'https://huggingface.co'}


def hf_model(repo):
    name = _hf_card(repo)
    info = _hf_get('/api/models/' + name, timeout=10)
    readme = ''
    try:
        import urllib.request
        req = urllib.request.Request('https://huggingface.co/' + name + '/raw/main/README.md', headers={'User-Agent': 'AilaStudio/0.1.1'})
        with urllib.request.urlopen(req, timeout=8) as resp:
            readme = resp.read(160000).decode('utf-8', 'replace')
        # strip YAML front matter for display
        if readme.startswith('---'):
            end = readme.find('\n---', 3)
            if end > 0: readme = readme[end + 4:].lstrip()
    except Exception:
        readme = ''
    siblings = []
    for s in info.get('siblings') or []:
        fn = str(s.get('rfilename') or '')
        if not fn: continue
        lname = fn.lower()
        fmt = 'GGUF' if lname.endswith('.gguf') else ('Safetensors' if lname.endswith('.safetensors') else ('Config' if lname in ('config.json', 'tokenizer.json', 'tokenizer_config.json') else ('文档' if lname.endswith('.md') else '其他')))
        siblings.append({'name': fn, 'format': fmt})
    card = info.get('cardData') if isinstance(info.get('cardData'), dict) else {}
    gguf = card.get('gguf') if isinstance(card.get('gguf'), dict) else {}
    return {'ok': True, 'id': name, 'url': 'https://huggingface.co/' + name, 'downloads': info.get('downloads') or 0, 'likes': info.get('likes') or 0,
            'modified': info.get('lastModified') or '', 'created': info.get('createdAt') or '', 'pipeline': info.get('pipeline_tag') or '', 'library': info.get('library_name') or '',
            'tags': [str(t) for t in (info.get('tags') or []) if isinstance(t, str)][:40], 'gated': bool(info.get('gated')),
            'params': gguf.get('total') or card.get('parameter_count') or '', 'architectures': info.get('config', {}).get('architectures') or [],
            'files': siblings[:300], 'file_count': len(siblings), 'readme': readme, 'downloads_supported': False}