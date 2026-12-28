// Aila Studio native shell · transient CSS tray flyout.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Text;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace AiliNative
{
    // The tray menu is a short-lived borderless topmost Form. Its entire appearance and interaction
    // live in assets\tray-menu.html; native code only supplies state and executes selected actions.
    internal sealed class TrayFlyoutForm : Form
    {
        public const int LogicalWidth = 308;
        public const int LogicalHeight = 320;
        private readonly WebView2 _web = new WebView2();
        private readonly CoreWebView2Environment _environment;
        private readonly string _menuPath;
        private string _stateJson;
        private readonly Action<string> _onAction;
        private readonly ClientLog _log;
        private bool _ready;
        private bool _activatedOnce;
        private bool _disposed;
        private bool _initializationStarted;
        private Timer _fadeTimer;
        private readonly Stopwatch _fadeClock = new Stopwatch();
        private bool _hiding;
        private double _fadeFrom;
        private const double FadeInMs = 150.0;
        private const double FadeOutMs = 120.0;
        private readonly System.Threading.Tasks.TaskCompletionSource<bool> _readySource = new System.Threading.Tasks.TaskCompletionSource<bool>();
        private Timer _outsideTimer;
        private bool _outsideArmed;
        private bool _dwmRounded;

        public bool IsHiding { get { return _hiding; } }
        public bool IsReady { get { return _ready; } }
        public System.Threading.Tasks.Task WaitReadyAsync() { return _readySource.Task; }
        public bool ReuseOnClose { get; set; }
        public event Action Dismissed;

        public TrayFlyoutForm(CoreWebView2Environment environment, string menuPath, string stateJson, Action<string> onAction, ClientLog log)
        {
            _environment = environment;
            _menuPath = menuPath;
            _stateJson = stateJson;
            _onAction = onAction;
            _log = log;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            Padding = Padding.Empty;
            Margin = Padding.Empty;
            BackColor = PrefersDark() ? Color.FromArgb(27, 27, 29) : Color.FromArgb(255, 255, 255);
            Text = "Aila Studio";
            Size = new Size(LogicalWidth, LogicalHeight);
            ReuseOnClose = true;
        }

        // Create the handle (and therefore the WebView2 tree) while hidden, so the first right-click
        // does not pay the browser startup cost. The same warmed form is reused for later openings.
        public void Prepare()
        {
            if (_disposed || IsDisposed) return;
            if (!IsHandleCreated) { IntPtr ignored = Handle; }
        }


        private void EnsureFadeTimer()
        {
            if (_fadeTimer != null) return;
            _fadeTimer = new Timer { Interval = 16 };
            _fadeTimer.Tick += OnFadeTick;
        }

        // The resident menu is already positioned and painted. Fade its entire native
        // window in place; no slides, offsets or CSS animations run underneath.
        public void ShowFaded(Point restLocation)
        {
            if (_disposed || IsDisposed) return;
            EnsureFadeTimer();
            if (_outsideTimer == null)
            {
                _outsideTimer = new Timer { Interval = 24 };
                _outsideTimer.Tick += OnOutsideTick;
            }
            _hiding = false;
            _fadeFrom = 0.0;
            Opacity = 0.0;
            Location = restLocation;
            _outsideArmed = false;
            Show();
            _fadeClock.Restart();
            _fadeTimer.Start();
            _outsideTimer.Start();
        }

        // Win11 taskbar / Start clicks do not reliably deactivate a topmost tool flyout. Observe
        // physical press state only while visible; an outside press begins the normal exit animation.
        private void OnOutsideTick(object sender, EventArgs e)
        {
            if (_disposed || IsDisposed || !Visible || _hiding) return;
            bool down = (NativeMethods.GetAsyncKeyState(0x01) & 0x8000) != 0 || (NativeMethods.GetAsyncKeyState(0x02) & 0x8000) != 0;
            if (!down) { _outsideArmed = true; return; }
            if (!_outsideArmed) return; // the release of the tray-opening right click arms detection
            Point pointer = Cursor.Position;
            if (!Bounds.Contains(pointer)) DismissFaded();
        }

        public void DismissFaded()
        {
            if (_disposed || IsDisposed || !Visible || _hiding) return;
            _hiding = true;
            _fadeFrom = Opacity;
            if (_fadeTimer == null) { Hide(); return; }
            if (_outsideTimer != null) _outsideTimer.Stop();
            _fadeClock.Restart();
            _fadeTimer.Start();
        }

        private void OnFadeTick(object sender, EventArgs e)
        {
            Timer timer = sender as Timer;
            if (_disposed || IsDisposed || timer == null || !timer.Enabled) return;
            double duration = _hiding ? FadeOutMs : FadeInMs;
            double progress = Math.Min(1.0, _fadeClock.Elapsed.TotalMilliseconds / duration);
            double eased = progress * progress * (3.0 - 2.0 * progress);
            double target = _hiding ? 0.0 : 1.0;
            Opacity = _fadeFrom + (target - _fadeFrom) * eased;
            if (progress < 1.0) return;
            Opacity = target;
            timer.Stop();
            if (!_hiding) return;
            Hide();
            Opacity = 0.0;
            Action done = Dismissed;
            if (done != null) { try { done(); } catch { } }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ClassStyle |= 0x20000; // CS_DROPSHADOW on the native borderless surface
                cp.ExStyle |= 0x00000080; // WS_EX_TOOLWINDOW: never part of Alt+Tab
                return cp;
            }
        }

        private static bool PrefersDark()
        {
            try
            {
                object value = Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
                return value != null && Convert.ToInt32(value) == 0;
            }
            catch { return false; }
        }

        private async System.Threading.Tasks.Task InitializeAsync()
        {
            try
            {
                _web.Dock = DockStyle.Fill;
                _web.Margin = Padding.Empty;
                _web.DefaultBackgroundColor = BackColor;
                _web.TabStop = true;
                Controls.Add(_web);
                _log.Write("tray flyout init begin webHandleCreated=" + _web.IsHandleCreated.ToString() + " formHandleCreated=" + IsHandleCreated.ToString());
                await _web.EnsureCoreWebView2Async(_environment);
                _log.Write("tray flyout webview ensured");
                if (IsDisposed || _disposed) { try { _web.Dispose(); } catch { } return; }
                CoreWebView2 core = _web.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.WebMessageReceived += OnWebMessageReceived;
                core.NavigationStarting += OnNavigationStarting;
                core.NavigationCompleted += OnNavigationCompleted;
                core.NewWindowRequested += OnNewWindowRequested;
                string html = File.ReadAllText(_menuPath, Encoding.UTF8);
                core.NavigateToString(html);
                _log.Write("tray flyout html submitted chars=" + html.Length.ToString());
            }
            catch (Exception ex)
            {
                _log.Write("tray flyout init failed " + ex.GetType().Name + ": " + ex.Message);
                _readySource.TrySetResult(false);
                try { if (!IsDisposed && IsHandleCreated) BeginInvoke(new Action(delegate { Close(); })); } catch { }
            }
        }

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (e == null || String.IsNullOrEmpty(e.Uri)) return;
            // WebView2 implements NavigateToString as a data:text/html;charset=utf-8;base64,... navigation.
            // Our own inline document is the only data navigation permitted; external origins remain blocked.
            bool inlineDocument = e.Uri.StartsWith("data:text/html;charset=utf-8;base64,", StringComparison.OrdinalIgnoreCase);
            bool blank = String.Equals(e.Uri, "about:blank", StringComparison.OrdinalIgnoreCase);
            _log.Write("tray flyout navigation kind=" + (inlineDocument ? "inline-html" : blank ? "about-blank" : "blocked"));
            if (!inlineDocument && !blank) e.Cancel = true;
        }

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            _log.Write("tray flyout navigation completed success=" + (e == null ? "null" : e.IsSuccess.ToString()) + " error=" + (e == null ? "null" : e.WebErrorStatus.ToString()));
        }

        private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            if (e != null) e.Handled = true;
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (_disposed || e == null) return;
            string message;
            try { message = e.TryGetWebMessageAsString(); } catch { return; }
            _log.Write("tray flyout message=" + message);
            if (message == "ready") { _ready = true; _readySource.TrySetResult(true); PushState(); return; }
            if (message == "dismiss") { Close(); return; }
            if (message == "open" || message == "restart" || message == "logs" || message == "engine" || message == "api" || message == "exit")
            {
                try { if (_onAction != null) _onAction(message); }
                catch (Exception ex) { _log.Write("tray action failed action=" + message + " " + ex.GetType().Name + ": " + ex.Message); }
            }
        }

        public void UpdateState(string stateJson)
        {
            if (_disposed || IsDisposed) return;
            // Keep the newest payload when a background refresh finishes before the document is ready.
            _stateJson = stateJson;
            if (_ready) PushState();
        }

        private void PushState()
        {
            if (_disposed || IsDisposed || _web == null || _web.IsDisposed || _web.CoreWebView2 == null || String.IsNullOrEmpty(_stateJson)) return;
            try { _web.CoreWebView2.PostWebMessageAsJson(_stateJson); }
            catch (Exception ex) { _log.Write("tray flyout state post failed " + ex.GetType().Name + ": " + ex.Message); }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                int pref = 2; // DWMWCP_ROUND: antialiased native rounding on Windows 11.
                _dwmRounded = NativeMethods.DwmSetWindowAttribute(Handle, 33, ref pref, sizeof(int)) == 0;
                Color edge = BackColor;
                int border = edge.R | (edge.G << 8) | (edge.B << 16); // COLORREF, same as the flyout surface.
                NativeMethods.DwmSetWindowAttribute(Handle, 34, ref border, sizeof(int));
            }
            catch { _dwmRounded = false; }
            // Decide DWM support first. Applying the legacy Region first leaves its jagged
            // outline behind on Windows 11 even after DWM rounding is enabled.
            ApplyRoundedRegion();
            if (!_initializationStarted)
            {
                _initializationStarted = true;
                var ignored = InitializeAsync();
            }
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (IsHandleCreated) ApplyRoundedRegion();
        }

        private void ApplyRoundedRegion()
        {
            try
            {
                if (Width < 8 || Height < 8) return;
                // On Win11 the DWM rounded region is antialiased. Combining it with a hard GDI
                // window Region leaves dark staircase slivers between the two curves.
                if (_dwmRounded) { Region previous = Region; Region = null; if (previous != null) previous.Dispose(); return; }
                float scale = DeviceDpi / 96f;
                float radius = 16f * scale;
                float d = radius * 2f;
                using (GraphicsPath path = new GraphicsPath())
                {
                    path.AddArc(0f, 0f, d, d, 180f, 90f);
                    path.AddArc(Width - d, 0f, d, d, 270f, 90f);
                    path.AddArc(Width - d, Height - d, d, d, 0f, 90f);
                    path.AddArc(0f, Height - d, d, d, 90f, 90f);
                    path.CloseFigure();
                    Region next = new Region(path);
                    Region old = Region;
                    Region = next;
                    if (old != null) old.Dispose();
                }
            }
            catch { }
        }

        protected override void OnActivated(EventArgs e)
        {
            base.OnActivated(e);
            _activatedOnce = true;
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            _log.Write("tray flyout onshown webHandleCreated=" + _web.IsHandleCreated.ToString() + " webVisible=" + _web.Visible.ToString());
            try { Activate(); } catch { }
        }

        protected override void OnDeactivate(EventArgs e)
        {
            base.OnDeactivate(e);
            if (_activatedOnce && !_disposed && Visible && !IsDisposed) DismissFaded();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!_disposed && ReuseOnClose)
            {
                e.Cancel = true;
                DismissFaded();
                return;
            }
            if (_fadeTimer != null) { try { _fadeTimer.Stop(); } catch { } }
            if (_outsideTimer != null) { try { _outsideTimer.Stop(); } catch { } }
            base.OnFormClosing(e);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            _disposed = true;
            _readySource.TrySetResult(false);
            if (_fadeTimer != null) { try { _fadeTimer.Stop(); _fadeTimer.Dispose(); } catch { } _fadeTimer = null; }
            if (_outsideTimer != null) { try { _outsideTimer.Stop(); _outsideTimer.Dispose(); } catch { } _outsideTimer = null; }
            try { _web.Dispose(); } catch { }
            base.OnFormClosed(e);
        }
    }
}
