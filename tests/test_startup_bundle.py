"""Startup asset/cache regression: critical bundles are content addressed and never stale."""
from __future__ import annotations
import hashlib
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"

class StartupAssetsTest(unittest.TestCase):
    def test_build_is_deterministic_and_index_references_exact_digests(self):
        result = subprocess.run([sys.executable, str(ROOT / "packaging" / "build_boot.py"), "--check"], cwd=str(ROOT), capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        html = (WEB / "index.html").read_text(encoding="utf-8")
        for name in ("brand/aila.boot.css", "js/aila.boot.js", "js/aila.lazy.js"):
            data = (WEB / name).read_bytes()
            digest = hashlib.sha256(data).hexdigest()[:12]
            self.assertIn(name + "?v=" + digest, html if name != "js/aila.lazy.js" else html)
        self.assertRegex(html, r'<style id="aila-first-paint">[^<]*background:#f1f1f4')
        self.assertIn('html[data-theme="dark"]{background:#17171c', html)
        self.assertIn('<style id="aila-splash-critical">', html)
        self.assertIn('name="aila-deferred-bundle" content="js/aila.lazy.js?v=', html)
        self.assertNotIn('href="brand/ref-developer.css"', html)
        self.assertNotIn('src="js/app.js"', html)
        boot = (WEB / "js" / "aila.boot.js").read_bytes()
        lazy = (WEB / "js" / "aila.lazy.js").read_bytes()
        self.assertLess(len(boot), 350_000)
        self.assertGreater(len(lazy), 100_000)
        self.assertNotIn(b"</script", boot.lower())
        self.assertNotIn(b"</script", lazy.lower())
        for token in (b"aila:app:interactive:", b"AilaStartup", b"aila-deferred-bundle", b"aila:window:ready"):
            self.assertIn(token, boot)
        for token in (b"AilaSettingsApp", b"ui-select-proxy", b"loadJitSettings"):
            self.assertIn(token, lazy)

    def test_static_cache_only_commits_matching_content_digests(self):
        sock = socket.socket(); sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]; sock.close()
        with tempfile.TemporaryDirectory(prefix="aila-startup-test-") as tmp:
            env = os.environ.copy()
            env["AILI_SERVER_DATA"] = tmp
            env["AILA_MODELS_DIR"] = os.path.join(tmp, "models")
            env["AILA_DOWNLOADS_DIR"] = os.path.join(tmp, "downloads")
            process = subprocess.Popen([sys.executable, "-B", str(ROOT / "server" / "server.py"), "--host", "127.0.0.1", "--port", str(port), "--engine-url", "http://127.0.0.1:9/v1"], cwd=str(ROOT), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            base = "http://127.0.0.1:%d" % port
            try:
                for _ in range(100):
                    try:
                        if urlopen(base + "/api/health", timeout=0.3).status == 200: break
                    except OSError: time.sleep(0.05)
                else: self.fail("isolated backend did not start")
                def headers(path):
                    with urlopen(base + path, timeout=3) as response: return response.headers, response.read()
                h, html = headers("/")
                self.assertEqual(h["Cache-Control"], "no-store")
                for name, kind in (("brand/aila.boot.css", "text/css"), ("js/aila.boot.js", "text/javascript"), ("js/aila.lazy.js", "text/javascript")):
                    data = (WEB / name).read_bytes(); digest = hashlib.sha256(data).hexdigest()[:12]
                    h, body = headers("/" + name + "?v=" + digest)
                    self.assertEqual(body, data)
                    self.assertEqual(h["Cache-Control"], "public, max-age=31536000, immutable")
                    self.assertTrue(h["Content-Type"].startswith(kind))
                    self.assertEqual(headers("/" + name + "?v=000000000000")[0]["Cache-Control"], "no-store")
                    self.assertEqual(headers("/" + name)[0]["Cache-Control"], "no-store")
                with self.assertRaises(HTTPError) as caught:
                    urlopen(base + "/..%2fserver/server.py", timeout=3)
                self.assertEqual(caught.exception.code, 403)
            finally:
                process.terminate()
                try: process.wait(timeout=3)
                except subprocess.TimeoutExpired: process.kill(); process.wait(timeout=3)

    def test_launch_animation_hands_off_only_after_complete_ui(self):
        """Regression: never expose a half-hydrated app or swap through a second canvas/animation."""
        app = (WEB / "js" / "app.js").read_text(encoding="utf-8")
        native = (ROOT / "native" / "src" / "AiliClient.cs").read_text(encoding="utf-8-sig")
        splash = (ROOT / "native" / "src" / "BrandSplash.cs").read_text(encoding="utf-8-sig")
        order = ["await Promise.all([hydration, deferred])", "startup.paintedAt =", "if (splash) splash.dismiss();", "await new Promise(resolve => setTimeout(resolve, 220));", "startup.interactiveAt =", "notifyNativeInteractive();"]
        positions = [app.index(marker) for marker in order]
        self.assertEqual(positions, sorted(positions), "launch overlay must not release before real readiness and a painted frame")
        self.assertNotIn("console.error('Aila Studio hydration failed:'", app)
        catch = app.index("console.error('Aila Studio boot failed:'")
        self.assertIn("window.AilaBootGuard.fail('boot: '", app)
        self.assertLess(catch, app.index("window.AilaBootGuard.fail('boot: '", catch))
        self.assertGreater(app.index("notifyNativeFailure();", catch), app.index("window.AilaBootGuard.fail('boot: '", catch))
        self.assertIn("main webview warming behind native splash", native)
        self.assertIn("_splash.BringToFront()", native)
        self.assertNotIn("RevealWeb(\"native-canvas-handoff\")", native)
        self.assertIn("RevealWeb(\"web-ready\")", native)
        self.assertIn("aila:app:failed", native)
        ready_branch = native.index("StartsWith(\"aila:app:interactive\"")
        self.assertLess(ready_branch, native.index("RevealWeb(\"web-ready\")", ready_branch))
        self.assertNotIn("await Task.Delay(1800)", native)
        self.assertIn("await Task.Delay(15000)", native)
        self.assertIn("DrawImageUnscaled(_staticFrame", splash)
        self.assertIn("RenderPacket(e.Graphics", splash)
        self.assertIn("RenderFrame(cacheGraphics", splash)
        self.assertIn("using System.Drawing.Imaging;", splash)

if __name__ == "__main__": unittest.main()
