"""Tray flyout motion contract: one stationary native fade, without slide/CSS animations."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]

class TrayFadeTest(unittest.TestCase):
    def test_tray_web_content_has_no_motion_of_its_own(self):
        html = (ROOT / "native" / "assets" / "tray-menu.html").read_text(encoding="utf-8")
        for removed in ("tray-enter", "tray-leave", "translateY", "is-entering", "is-leaving", "AilaTray.animate", "function animate"):
            self.assertNotIn(removed, html)
        self.assertIn("window.AilaTray = { update: update };", html)
        for retained in ('data-action="open"', 'data-action="restart"', 'data-action="exit"', "bridge.postMessage(action)"):
            self.assertIn(retained, html)

    def test_native_form_fades_opacity_in_place(self):
        src = (ROOT / "native" / "src" / "TrayFlyout.cs").read_text(encoding="utf-8-sig")
        for removed in ("AnimatePage", "ShowAnimated", "DismissAnimated", "OnMotionTick", "_motionTimer", "_motionFrame", "_restLocation", "_direction", "var(--tray"):
            self.assertNotIn(removed, src)
        self.assertIn("private const double FadeInMs = 150.0;", src)
        self.assertIn("private const double FadeOutMs = 120.0;", src)
        self.assertIn("_fadeTimer = new Timer { Interval = 16 };", src)
        self.assertIn("Opacity = 0.0;", src)
        self.assertIn("Location = restLocation;", src)
        self.assertIn("Opacity = _fadeFrom + (target - _fadeFrom) * eased;", src)
        self.assertIn("double eased = progress * progress * (3.0 - 2.0 * progress);", src)
        tick = src[src.index("private void OnFadeTick"):src.index("protected override CreateParams")]
        self.assertNotIn("Location", tick, "fade frames must not move the window")
        self.assertIn("if (_fadeTimer == null) { Hide(); return; }", src)
        self.assertIn("_fadeFrom = Opacity;", src, "an interrupted fade-out starts from the current alpha")
        self.assertIn("if (_disposed || IsDisposed || timer == null || !timer.Enabled) return;", src)
        self.assertIn("timer.Stop();", tick)
        self.assertIn("OnFadeTick", src[src.index("_fadeTimer.Tick +="):])
        disposal = src[src.index("protected override void OnFormClosed"):]
        self.assertIn("_fadeTimer.Stop(); _fadeTimer.Dispose();", disposal)

    def test_native_call_sites_use_fade_not_slide_offsets(self):
        src = (ROOT / "native" / "src" / "AiliClient.cs").read_text(encoding="utf-8-sig")
        self.assertIn("popup.ShowFaded(resting);", src)
        self.assertIn("popup.DismissFaded();", src)
        self.assertIn('tray menu shown reused=" + reused.ToString() + " fade=true responseMs=', src)
        self.assertIn('tray menu hidden fade=true', src)
        self.assertNotIn("enterOffset", src)
        self.assertNotIn("ShowAnimated", src)
        self.assertNotIn("DismissAnimated", src)

if __name__ == "__main__": unittest.main()
