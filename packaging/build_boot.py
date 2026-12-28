#!/usr/bin/env python3
"""Build deterministic first-paint assets from the browser sources.

The first-run critical path uses one stylesheet and one script.  Run from any
directory: python packaging/build_boot.py [--check]
"""
from pathlib import Path
import hashlib
import os
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
STYLES = [
    "styles.css", "brand/ref-foundation.css",
    "brand/ref-shell.css", "brand/ref-chat.css", "brand/ref-params.css",
    "brand/ref-library.css", "brand/ref-discover.css", "brand/ref-downloads.css",
    "brand/ref-developer.css", "brand/ref-settings-system.css",
    "brand/ref-settings-runtime.css", "brand/ref-settings-app.css",
    "brand/ref-general-settings.css", "brand/ref-developer-runtime.css",
    "brand/ref-developer-experimental.css", "brand/ref-right-pane-fix.css",
    "brand/ref-model-inspector.css", "brand/ui-kit.css", "brand/ref-motion.css",
    "brand/ref-model-lifecycle.css", "brand/ref-right-dock.css",
]
# Chat shell is the only interactive first-paint path. Everything else is loaded
# asynchronously after input release, or before a persisted non-chat view is shown.
# Keep each group in dependency order.
SCRIPTS = [
    "js/core.js", "locales/zh-CN.js", "locales/en-US.js", "js/i18n.js",
    "js/vision-input.js", "js/chat.js", "js/pages.js", "js/ref-shell.js",
    "js/model-runtime.js", "js/ref-chat.js", "js/ref-preset-load-config.js",
    "brand/splash.js", "js/app.js",
]
LAZY_SCRIPTS = [
    "js/ref-params.js", "js/ref-model-panel.js",
    "js/ref-library.js", "js/ref-discover.js", "js/ref-downloads.js",
    "js/ref-developer.js", "js/ref-settings-system.js",
    "js/ref-settings-runtime.js", "js/ref-developer-runtime.js",
    "js/ref-developer-experimental.js", "js/ref-general-settings.js",
    "js/jit-settings.js", "js/ref-settings-app.js", "js/ui-dropdowns.js",
]
OUTPUTS = {
    "brand/aila.boot.css": STYLES,
    "js/aila.boot.js": SCRIPTS,
    "js/aila.lazy.js": LAZY_SCRIPTS,
}

def build(sources, kind):
    parts = ["/* Aila Studio - generated startup " + kind + "; edit its sources and run packaging/build_boot.py. */"]
    for rel in sources:
        data = (WEB / rel).read_text(encoding="utf-8")
        if kind == "script" and "</script" in data.lower():
            raise ValueError("unexpected closing script tag in " + rel)
        parts.append("/* source: " + rel + " */\n" + data.rstrip() + "\n")
    raw = "\n".join(parts)
    # esbuild is a build-time dependency only; the shipped runtime is plain JS/CSS.
    # It is resolved from PATH, AILA_ESBUILD, or the development machine tools.
    candidates = [os.environ.get("AILA_ESBUILD"), shutil.which("esbuild")]
    candidates += [str(Path.home() / "AppData/Local/Programs/LM Studio/resources/app/.webpack/bin/esbuild.exe")]
    esbuild = next((item for item in candidates if item and Path(item).is_file()), None)
    if not esbuild:
        raise RuntimeError("esbuild is required to build first-paint assets; set AILA_ESBUILD")
    loader = "css" if kind == "stylesheet" else "js"
    result = subprocess.run([esbuild, "--minify", "--legal-comments=none", "--charset=utf8", "--loader=" + loader], input=raw.encode("utf-8"), stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    if result.returncode != 0:
        raise RuntimeError("esbuild failed: " + result.stderr.decode("utf-8", "replace"))
    return result.stdout

def main():
    check = "--check" in sys.argv[1:]
    changed = []
    versions = {}
    for rel, sources in OUTPUTS.items():
        kind = "stylesheet" if rel.endswith(".css") else "script"
        data = build(sources, kind)
        target = WEB / rel
        versions[rel] = hashlib.sha256(data).hexdigest()[:12]
        if check:
            if not target.exists() or target.read_bytes() != data:
                print("STALE " + rel)
                return 1
        elif not target.exists() or target.read_bytes() != data:
            target.write_bytes(data)
            changed.append(rel)
        print("%s %s %d bytes sha256=%s" % ("OK" if not check or target.exists() else "MISS", rel, len(data), versions[rel]))
    index = WEB / "index.html"
    html = index.read_text(encoding="utf-8")
    updated = re.sub(r'brand/aila\.boot\.css(?:\?v=[^"\']*)?', "brand/aila.boot.css?v=" + versions["brand/aila.boot.css"], html)
    updated = re.sub(r'js/aila\.boot\.js(?:\?v=[^"\']*)?', "js/aila.boot.js?v=" + versions["js/aila.boot.js"], updated)
    updated = re.sub(r'<meta name="aila-deferred-bundle" content="[^"]*">', '<meta name="aila-deferred-bundle" content="js/aila.lazy.js?v=' + versions["js/aila.lazy.js"] + '">', updated)
    if check:
        if updated != html:
            print("STALE index.html asset versions")
            return 1
    elif updated != html:
        index.write_text(updated, encoding="utf-8", newline="")
        changed.append("index.html versions")
    if not check:
        print("CHANGED " + (", ".join(changed) if changed else "none"))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())