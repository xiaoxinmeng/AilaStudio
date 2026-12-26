#!/usr/bin/env python3
"""Create the deterministic Windows x64 portable ZIP from a clean release stage."""
from __future__ import annotations
import argparse, hashlib, json, os, sys, zipfile
from pathlib import Path

ROOT_NAME = 'AilaStudio'
FORBIDDEN_DIRS = {'data','logs','__pycache__','downloads','.git'}
FORBIDDEN_SUFFIXES = {'.pyc','.pyo','.sqlite3','.sqlite3-wal','.sqlite3-shm','.pdb','.log'}
FORBIDDEN_NAMES = {'settings.json','update.json','mcp.json','token.txt','engine.json'}
REQUIRED = [
    'AilaStudio.exe','VERSION','manifest.json','engine.example.json','README.md','LICENSE',
    'assets/aila.ico','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll',
    'runtime/python/python.exe','runtime/python/pythonw.exe','web/index.html','server/server.py',
    'docs/INSTALL.md','licenses/Python.LICENSE.txt','licenses/WebView2.LICENSE.txt',
]

def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''): h.update(chunk)
    return h.hexdigest()

def payload(stage: Path):
    app = stage / ROOT_NAME
    if not app.is_dir(): raise SystemExit(f'missing app directory: {app}')
    rows = []
    for p in sorted(app.rglob('*')):
        rel = p.relative_to(app)
        if any(part in FORBIDDEN_DIRS for part in rel.parts): continue
        if p.is_symlink(): raise SystemExit(f'symlink not allowed in portable payload: {rel}')
        if p.is_dir(): continue
        if p.suffix.lower() in FORBIDDEN_SUFFIXES or p.name in FORBIDDEN_NAMES: continue
        rows.append((p, rel.as_posix()))
    return rows

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--stage', required=True, type=Path)
    ap.add_argument('--out', required=True, type=Path)
    args = ap.parse_args()
    stage, out = args.stage.resolve(), args.out.resolve()
    rows = payload(stage)
    names = {rel for _, rel in rows}
    missing = [x for x in REQUIRED if x not in names]
    if missing: raise SystemExit('missing payload files: ' + ', '.join(missing))
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists(): out.unlink()
    with zipfile.ZipFile(out, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        zi = zipfile.ZipInfo(ROOT_NAME + '/')
        zi.external_attr = 0o40775 << 16
        zi.date_time = (2026, 12, 24, 0, 0, 0)
        z.writestr(zi, b'')
        for p, rel in rows:
            info = zipfile.ZipInfo(ROOT_NAME + '/' + rel)
            st = p.stat()
            info.date_time = (2026, 12, 24, 0, 0, 0)
            info.external_attr = (st.st_mode & 0xFFFF) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            with p.open('rb') as src, z.open(info, 'w') as dst:
                while True:
                    chunk = src.read(1024 * 1024)
                    if not chunk: break
                    dst.write(chunk)
    with zipfile.ZipFile(out) as z:
        bad = z.testzip()
        if bad: raise SystemExit(f'CRC failure: {bad}')
        entries = z.namelist()
        for must in REQUIRED:
            if ROOT_NAME + '/' + must not in entries: raise SystemExit(f'missing archive entry: {must}')
        if any(any(part in FORBIDDEN_DIRS for part in Path(n.rstrip('/')).parts) or Path(n).suffix.lower() in FORBIDDEN_SUFFIXES for n in entries):
            raise SystemExit('forbidden runtime artifact in archive')
    manifest = {'root': ROOT_NAME, 'payloadFiles': len(rows), 'entries': len(rows) + 1, 'bytes': out.stat().st_size, 'sha256': sha256(out), 'files': [{'path': rel, 'bytes': p.stat().st_size, 'sha256': sha256(p)} for p, rel in rows]}
    print(json.dumps({k: manifest[k] for k in ('root','payloadFiles','entries','bytes','sha256')}, indent=2))
    if os.environ.get('AILA_PORTABLE_MANIFEST'):
        Path(os.environ['AILA_PORTABLE_MANIFEST']).write_text(json.dumps(manifest, indent=2) + chr(10), encoding='utf-8')

if __name__ == '__main__': main()
