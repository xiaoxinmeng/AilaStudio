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
        private Timer _motionTimer;
        private bool _hiding;
        private int _motionFrame;
        private Point _restLocation;
        private int _direction = 1;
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

        private void AnimatePage(string kind, int offset)
        {
            try
            {
                if (_disposed || _web == null || _web.IsDisposed || _web.CoreWebView2 == null) return;
                string script = "window.AilaTray && window.AilaTray.animate('" + kind + "'," + offset.ToString(System.Globalization.CultureInfo.InvariantCulture) + ")";
                var ignored = _web.CoreWebView2.ExecuteScriptAsync(script);
            }
            catch { }
        }

        // Restore is already positioned and painted by the resident form. Move it a few pixels toward
        // its resting place over eight frames while CSS fades the content. No new WebView is created.
        public void ShowAnimated(Point restLocation, int enterOffsetY)
        {
            if (_disposed || IsDisposed) return;
            _restLocation = restLocation;
            _direction = enterOffsetY > 0 ? 1 : -1;
            _hiding = false;
            _motionFrame = 0;
            Location = new Point(restLocation.X, restLocation.Y + enterOffsetY);
            if (_motionTimer == null)
            {
                _motionTimer = new Timer();
                _motionTimer.Interval = 15;
                _motionTimer.Tick += OnMotionTick;
            }
            if (_outsideTimer == null)
            {
                _outsideTimer = new Timer { Interval = 24 };
                _outsideTimer.Tick += OnOutsideTick;
            }
            _outsideArmed = false;
            Show();
            AnimatePage("enter", enterOffsetY);
            _motionTimer.Start();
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
            if (!Bounds.Contains(pointer)) DismissAnimated();
        }

        public void DismissAnimated()
        {
            if (_disposed || IsDisposed || !Visible || _hiding) return;
            _hiding = true;
            _motionFrame = 0;
            if (_motionTimer == null) return;
            AnimatePage("leave", _direction);
            _motionTimer.Start();
        }

        private void OnMotionTick(object sender, EventArgs e)
        {
            _motionFrame++;
            if (_hiding)
            {
                double t = Math.Min(1.0, _motionFrame / 7.0);
                double eased = t * t;
                Location = new Point(_restLocation.X, _restLocation.Y + (int)Math.Round(_direction * 5.0 * eased));
                if (_motionFrame >= 7)
                {
                    _motionTimer.Stop();
                    if (_outsideTimer != null) _outsideTimer.Stop();
                    Hide();
                    Action done = Dismissed;
                    if (done != null) { try { done(); } catch { } }
                }
                return;
            }
            double p = Math.Min(1.0, _motionFrame / 8.0);
            double outCubic = 1.0 - Math.Pow(1.0 - p, 3.0);
            int remaining = (int)Math.Round(_direction * 8.0 * (1.0 - outCubic));
            Location = new Point(_restLocation.X, _restLocation.Y + remaining);
            if (_motionFrame >= 8) { _motionTimer.Stop(); Location = _restLocation; }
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
            if (_activatedOnce && !_disposed && Visible && !IsDisposed) DismissAnimated();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!_disposed && ReuseOnClose)
            {
                e.Cancel = true;
                DismissAnimated();
                return;
            }
            if (_motionTimer != null) { try { _motionTimer.Stop(); } catch { } }
            if (_outsideTimer != null) { try { _outsideTimer.Stop(); } catch { } }
            base.OnFormClosing(e);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            _disposed = true;
            _readySource.TrySetResult(false);
            if (_motionTimer != null) { try { _motionTimer.Stop(); _motionTimer.Dispose(); } catch { } _motionTimer = null; }
            if (_outsideTimer != null) { try { _outsideTimer.Stop(); _outsideTimer.Dispose(); } catch { } _outsideTimer = null; }
            try { _web.Dispose(); } catch { }
            base.OnFormClosed(e);
        }
    }
}
