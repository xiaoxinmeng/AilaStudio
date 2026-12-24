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
        public const int LogicalHeight = 448;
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
            BackColor = PrefersDark() ? Color.FromArgb(16, 23, 42) : Color.FromArgb(247, 249, 255);
            Text = "Aila Studio";
            Size = new Size(LogicalWidth, LogicalHeight);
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
            if (message == "ready") { _ready = true; PushState(); return; }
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
            ApplyRoundedRegion();
            try { int pref = 2; NativeMethods.DwmSetWindowAttribute(Handle, 33, ref pref, sizeof(int)); } catch { }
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
                float scale = DeviceDpi / 96f;
                float radius = 15f * scale;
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
            if (_activatedOnce && !_disposed && Visible && !IsDisposed) Close();
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            _disposed = true;
            try { _web.Dispose(); } catch { }
            base.OnFormClosed(e);
        }
    }
}
