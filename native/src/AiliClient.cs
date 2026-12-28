// Aila Studio native shell: independent implementation, no copied brand assets.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Aila Studio")]
[assembly: AssemblyDescription("Aila Studio local AI workbench")]
[assembly: AssemblyCompany("DeepSeek 智能体 & xiaoxinmeng")]
[assembly: AssemblyProduct("Aila Studio")]
[assembly: AssemblyVersion("0.1.1.0")]
[assembly: AssemblyFileVersion("0.1.1.0")]
[assembly: AssemblyInformationalVersion("0.1.1")]
[assembly: AssemblyCopyright("Copyright (c) 2026 DeepSeek 智能体 and xiaoxinmeng")]

namespace AiliNative
{
    internal static class NativeMethods
    {
        [DllImport("user32.dll")] internal static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] internal static extern IntPtr CreateMutexW(IntPtr lpMutexAttributes, bool bInitialOwner, string lpName);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool ReleaseMutex(IntPtr hMutex);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool CloseHandle(IntPtr hObject);
        [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int virtualKey);
        [DllImport("dwmapi.dll")] internal static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
        [DllImport("dwmapi.dll")] internal static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct NativePoint { public int x; public int y; }
    [StructLayout(LayoutKind.Sequential)] internal struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] internal struct NCCALCSIZE_PARAMS { public NativeRect rgrc0, rgrc1, rgrc2; public IntPtr lppos; }

    [StructLayout(LayoutKind.Sequential)]
    internal struct MINMAXINFO { public NativePoint ptReserved; public NativePoint ptMaxSize; public NativePoint ptMaxPosition; public NativePoint ptMinTrackSize; public NativePoint ptMaxTrackSize; }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            try { NativeMethods.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }

    internal sealed class AppPaths
    {
        public readonly string PackageDir;
        public readonly string LogPath;
        public readonly string PythonExe;
        public readonly string ServerScript;
        public readonly string WebViewDataDir;
        public readonly string StudioBaseUrl;
        public readonly int Port;
        public readonly int EnginePort;
        public readonly string EngineUrl;
        public readonly bool ManagedEnabled;
        public readonly string ManagedEngineExe;
        public readonly string ManagedModelDir;
        public readonly string ManagedDraftDir;
        public readonly string EngineConfigPath;

        public AppPaths()
        {
            string exePath = Assembly.GetExecutingAssembly().Location;
            if (String.IsNullOrEmpty(exePath)) exePath = Application.ExecutablePath;
            PackageDir = Path.GetDirectoryName(Path.GetFullPath(exePath));
            string portText = Environment.GetEnvironmentVariable("AILI_NATIVE_PORT");
            int port;
            Port = Int32.TryParse(portText, out port) && port > 0 && port < 65536 ? port : 8134;
            StudioBaseUrl = "http://127.0.0.1:" + Port.ToString();
            int enginePort;
            string enginePortText = Env("AILI_ENGINE_PORT");
            if (!Int32.TryParse(enginePortText, out enginePort) || enginePort <= 0 || enginePort >= 65536)
            {
                enginePortText = Env("AILI_NATIVE_ENGINE_PORT");
                if (!Int32.TryParse(enginePortText, out enginePort) || enginePort <= 0 || enginePort >= 65536) enginePort = 8123;
            }
            EnginePort = enginePort;
            string managedFlag = Env("AILI_NATIVE_MANAGED_ENGINE");
            if (String.IsNullOrEmpty(managedFlag)) managedFlag = Env("AILI_MANAGED_ENGINE");
            bool managedRequested = String.Equals(managedFlag, "1", StringComparison.OrdinalIgnoreCase) || String.Equals(managedFlag, "true", StringComparison.OrdinalIgnoreCase);
            string bundledEngine = Combine("engine\\AilaServer.exe");
            string bundledModel = Combine("models\\Qwen4-35B-A3B-BNB-NF4");
            string bundledDraft = Combine("models\\Qwen4-35B-A3B-Dflash2");
            EngineConfigPath = Path.Combine(PackageDir, "engine.json");
            Dictionary<string, object> config = null;
            if (File.Exists(EngineConfigPath))
            {
                try { config = AiliJsonParser.Parse(File.ReadAllText(EngineConfigPath, Encoding.UTF8)) as Dictionary<string, object>; } catch { config = null; }
            }
            if (config != null && !managedRequested) managedRequested = Json.Bool(Json.Get(config, "managed"), false);
            // External upstream address: AILI_ENGINE_URL wins over engine.json; an invalid value falls back safely.
            string engineUrl;
            if (!TryNormalizeEngineUrl(Env("AILI_ENGINE_URL"), out engineUrl) && (config == null || !TryNormalizeEngineUrl(Json.Str(Json.Get(config, "engine_url")), out engineUrl)))
            {
                engineUrl = "http://127.0.0.1:" + EnginePort.ToString();
            }
            EngineUrl = engineUrl;
            ManagedEngineExe = ConfigPath(config, "managed_engine_exe", "AILI_MANAGED_ENGINE_EXE", bundledEngine);
            ManagedModelDir = ConfigPath(config, "model_dir", "AILI_MANAGED_MODEL_DIR", bundledModel);
            // DFlash 2 is the separately installed upstream drafter selected for Aila Studio.
            // The launcher never adds experimental kernels or tuning flags.
            ManagedDraftDir = ConfigPath(config, "dflash_model_dir", "AILI_DFLASH_MODEL_DIR", bundledDraft);
            ManagedEnabled = managedRequested || (File.Exists(bundledEngine) && Directory.Exists(bundledModel));
            LogPath = Path.Combine(PackageDir, "logs", "client.log");
            PythonExe = Path.Combine(PackageDir, "runtime", "python", "pythonw.exe");
            ServerScript = Path.Combine(PackageDir, "server", "server.py");
            WebViewDataDir = Path.Combine(PackageDir, "logs", "webview2-client");
        }

        private static string Env(string name)
        {
            string value = Environment.GetEnvironmentVariable(name);
            return String.IsNullOrEmpty(value) ? "" : value;
        }

        private static bool TryNormalizeEngineUrl(string value, out string normalized)
        {
            normalized = null;
            if (String.IsNullOrWhiteSpace(value)) return false;
            Uri uri;
            if (!Uri.TryCreate(value.Trim(), UriKind.Absolute, out uri)) return false;
            if (String.IsNullOrEmpty(uri.Host)) return false;
            bool http = String.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase);
            bool https = String.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase);
            if (!http && !https) return false;
            if (!String.IsNullOrEmpty(uri.UserInfo) || !String.IsNullOrEmpty(uri.Query) || !String.IsNullOrEmpty(uri.Fragment)) return false;
            normalized = uri.AbsoluteUri.TrimEnd('/');
            return normalized.Length > 0;
        }

        private string ConfigPath(Dictionary<string, object> config, string key, string envName, string fallback)
        {
            string value = Env(envName);
            if (String.IsNullOrEmpty(value) && config != null) value = Json.Str(Json.Get(config, key));
            if (String.IsNullOrEmpty(value)) return fallback;
            return Path.GetFullPath(Path.Combine(PackageDir, value.Replace('/', Path.DirectorySeparatorChar)));
        }

        public string Combine(string relative)
        {
            return Path.GetFullPath(Path.Combine(PackageDir, relative.Replace('/', Path.DirectorySeparatorChar)));
        }

        public string Display(string path)
        {
            string rootWithSep = PackageDir;
            if (!rootWithSep.EndsWith(Path.DirectorySeparatorChar.ToString())) rootWithSep += Path.DirectorySeparatorChar;
            if (path != null && path.StartsWith(rootWithSep, StringComparison.OrdinalIgnoreCase)) return "." + Path.DirectorySeparatorChar + path.Substring(rootWithSep.Length);
            return path;
        }
    }

    internal sealed class ClientLog
    {
        private readonly string _path;
        private readonly object _gate = new object();

        public ClientLog(string path)
        {
            _path = path;
            try { Directory.CreateDirectory(Path.GetDirectoryName(_path)); } catch { }
        }

        public void Write(string message)
        {
            string safe = message == null ? "" : message.Replace("\r", " ").Replace("\n", " ");
            string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff", System.Globalization.CultureInfo.InvariantCulture) + " " + safe;
            lock (_gate)
            {
                try { File.AppendAllText(_path, line + Environment.NewLine, new UTF8Encoding(false)); } catch { }
            }
        }
    }

    internal sealed class ApiJson
    {
        public int Code;
        public string Body;
        public Dictionary<string, object> Data;

        public static ApiJson Request(string url, string method, string body, int timeoutMs, string token)
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = method;
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            req.Proxy = null;
            req.AutomaticDecompression = DecompressionMethods.None;
            req.Accept = "application/json";
            req.Headers[HttpRequestHeader.CacheControl] = "no-cache";
            req.KeepAlive = false;
            if (!String.IsNullOrEmpty(token)) req.Headers["X-AILI-Token"] = token;
            byte[] bytes = new byte[0];
            if (!String.IsNullOrEmpty(body))
            {
                bytes = Encoding.UTF8.GetBytes(body);
                req.ContentType = "application/json; charset=utf-8";
                req.ContentLength = bytes.Length;
            }
            try
            {
                if (bytes.Length > 0) { using (Stream s = req.GetRequestStream()) { s.Write(bytes, 0, bytes.Length); } }
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse()) return FromResponse(resp);
            }
            catch (WebException wex)
            {
                HttpWebResponse resp = wex.Response as HttpWebResponse;
                if (resp != null) using (resp) return FromResponse(resp);
                return new ApiJson { Code = 0, Body = "network: " + wex.Message };
            }
            catch (Exception ex) { return new ApiJson { Code = 0, Body = ex.GetType().Name + ": " + ex.Message }; }
        }

        private static ApiJson FromResponse(HttpWebResponse resp)
        {
            ApiJson result = new ApiJson { Code = (int)resp.StatusCode, Body = "" };
            try { using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) result.Body = reader.ReadToEnd(); } catch { }
            try { object parsed = AiliJsonParser.Parse(result.Body); result.Data = parsed as Dictionary<string, object>; } catch { }
            return result;
        }
    }

    internal sealed class AiliJsonParser
    {
        private readonly string _s;
        private int _i;

        private AiliJsonParser(string text) { _s = text ?? ""; }

        public static object Parse(string text) { return new AiliJsonParser(text).ParseValue(); }

        private object ParseValue()
        {
            SkipWs();
            if (_i >= _s.Length) return null;
            char c = _s[_i];
            if (c == '{') return ParseObject();
            if (c == '[') return ParseArray();
            if (c == '"') return ParseString();
            if (c == 't' && ReadLiteral("true")) return true;
            if (c == 'f' && ReadLiteral("false")) return false;
            if (c == 'n' && ReadLiteral("null")) return null;
            return ParseNumberOrLiteral();
        }

        private bool ReadLiteral(string literal)
        {
            if (_i + literal.Length > _s.Length) return false;
            if (String.CompareOrdinal(_s, _i, literal, 0, literal.Length) != 0) return false;
            _i += literal.Length;
            return true;
        }

        private Dictionary<string, object> ParseObject()
        {
            Dictionary<string, object> result = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
            _i++;
            SkipWs();
            if (_i < _s.Length && _s[_i] == '}') { _i++; return result; }
            while (_i < _s.Length)
            {
                SkipWs();
                string key = ParseString();
                SkipWs();
                if (_i < _s.Length && _s[_i] == ':') _i++; else throw new FormatException("expected ':'");
                result[key] = ParseValue();
                SkipWs();
                if (_i < _s.Length && _s[_i] == ',') { _i++; continue; }
                if (_i < _s.Length && _s[_i] == '}') { _i++; return result; }
                throw new FormatException("expected ',' or '}'");
            }
            throw new FormatException("unterminated object");
        }

        private List<object> ParseArray()
        {
            List<object> result = new List<object>();
            _i++;
            SkipWs();
            if (_i < _s.Length && _s[_i] == ']') { _i++; return result; }
            while (_i < _s.Length)
            {
                result.Add(ParseValue());
                SkipWs();
                if (_i < _s.Length && _s[_i] == ',') { _i++; continue; }
                if (_i < _s.Length && _s[_i] == ']') { _i++; return result; }
                throw new FormatException("expected ',' or ']'");
            }
            throw new FormatException("unterminated array");
        }

        private string ParseString()
        {
            SkipWs();
            if (_i >= _s.Length || _s[_i] != '"') throw new FormatException("expected string");
            _i++;
            StringBuilder sb = new StringBuilder();
            while (_i < _s.Length)
            {
                char c = _s[_i++];
                if (c == '"') return sb.ToString();
                if (c != '\\') { sb.Append(c); continue; }
                if (_i >= _s.Length) break;
                char e = _s[_i++];
                if (e == '"' || e == '\\' || e == '/') sb.Append(e);
                else if (e == 'b') sb.Append('\b');
                else if (e == 'f') sb.Append('\f');
                else if (e == 'n') sb.Append('\n');
                else if (e == 'r') sb.Append('\r');
                else if (e == 't') sb.Append('\t');
                else if (e == 'u' && _i + 4 <= _s.Length)
                {
                    int code;
                    if (Int32.TryParse(_s.Substring(_i, 4), System.Globalization.NumberStyles.HexNumber, System.Globalization.CultureInfo.InvariantCulture, out code)) { sb.Append((char)code); _i += 4; }
                    else sb.Append(e);
                }
                else sb.Append(e);
            }
            throw new FormatException("unterminated string");
        }

        private object ParseNumberOrLiteral()
        {
            int start = _i;
            while (_i < _s.Length && ",}] \t\r\n".IndexOf(_s[_i]) < 0) _i++;
            string token = _s.Substring(start, _i - start);
            double number;
            if (Double.TryParse(token, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out number)) return number;
            return token;
        }

        private void SkipWs() { while (_i < _s.Length && Char.IsWhiteSpace(_s[_i])) _i++; }
    }



    internal static class Json
    {
        public static object Get(Dictionary<string, object> obj, string key)
        {
            if (obj == null) return null;
            object value;
            return obj.TryGetValue(key, out value) ? value : null;
        }
        public static string Str(object value) { return value == null ? "" : Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture); }
        public static bool Bool(object value, bool fallback)
        {
            if (value == null) return fallback;
            if (value is bool) return (bool)value;
            bool result;
            return Boolean.TryParse(Str(value), out result) ? result : fallback;
        }
        public static string BodySummary(string body) { return String.IsNullOrEmpty(body) ? "" : body.Length > 400 ? body.Substring(0, 400) : body; }
    }

    internal sealed class MainForm : Form
    {
        private static readonly Stopwatch StartupClock = Stopwatch.StartNew();
        private readonly AppPaths _paths = new AppPaths();
        private readonly ClientLog _log;
        private readonly ClientLog _serverLaunchLog;
        private readonly NotifyIcon _tray;
        private readonly BrandSplash _splash;
        private readonly Panel _fallback;
        private readonly Label _fallbackText;
        private readonly string _token;
        private readonly System.Windows.Forms.Timer _trayTimer;
        private readonly string _trayMenuPath;
        private WebView2 _web;
        private CoreWebView2Environment _webEnvironment;
        private Task<CoreWebView2Environment> _webEnvironmentTask;
        private TrayFlyoutForm _trayPopup;
        private string _trayMenuStateJson = "{}";
        private bool _trayPopupOpening;
        private DateTime _trayPopupClosedAt = DateTime.MinValue;
        private readonly System.Diagnostics.Stopwatch _trayOpenWatch = new System.Diagnostics.Stopwatch();
        private Process _python;
        private bool _ownsServer;
        private IntPtr _mutex = IntPtr.Zero;
        private bool _ownsMutex;
        private volatile bool _closing;
        private volatile bool _shutdownRequested;
        private bool _exitRequested;
        private bool _restartRequested;
        private bool _shutdownRunning;
        private bool _shutdownComplete;
        private bool _trayBusy;
        private bool _trayRefreshing;
        private bool _backendReady;
        private bool _engineManaged;
        private bool _engineOwned;
        private bool _bootSettled;
        private bool _webRevealed;
        private bool _mainNavigationStarted;
        private Task _mainWebWarmTask;
        private bool _apiEnabled = true;
        private string _engineState = "";
        private string _engineFailureDetail = "";

        private const int StudioReadyBudgetMs = 60000;
        private const int EngineReadyBudgetMs = 380000;
        private const int EngineReadyDisplaySeconds = 380;
        private const int EngineReadyIntervalMs = 500;

        public MainForm()
        {
            StartupClock.Restart();
            _log = new ClientLog(_paths.LogPath);
            _serverLaunchLog = new ClientLog(Path.Combine(Path.GetDirectoryName(_paths.LogPath), "server-launch.log"));
            try { _token = File.ReadAllText(_paths.Combine("server\\token.txt"), Encoding.UTF8).Trim(); } catch { _token = ""; }
            _log.Write("boot pid=" + Process.GetCurrentProcess().Id + " package=" + _paths.PackageDir + " port=" + _paths.Port.ToString() + " elapsedMs=" + StartupClock.ElapsedMilliseconds);
            Text = "Aila Studio 0.1.1";
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1360, 900);
            MinimumSize = new Size(900, 600);
            // Native-frame borderless window, following the WM_NCCALCSIZE approach used by ComfyUI Console:
            // keep the real sizing/caption styles for Windows Snap, maximize and animation, suppress only
            // frame drawing below. WebView2 non-client regions handle dragging (see TryShowWebViewAsync).
            FormBorderStyle = FormBorderStyle.Sizable;
            // Match the launch canvas and WebView surface so the native-to-web handoff has no grey flash.
            BackColor = Color.FromArgb(241, 241, 244);
            ForeColor = Color.FromArgb(25, 25, 31);
            Icon brandIcon = SystemIcons.Application;
            try {
                string brandPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "assets", "aila.ico");
                if (File.Exists(brandPath)) brandIcon = new Icon(brandPath);
            } catch { }
            Icon = brandIcon;

        _splash = new BrandSplash { Dock = DockStyle.Fill };

            _fallback = new Panel { Dock = DockStyle.Fill, BackColor = Color.FromArgb(241, 241, 244) };
            _fallbackText = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.FromArgb(79, 79, 92), Font = new Font("Microsoft YaHei UI", 11f), Text = "已打开默认浏览器显示 Aila Studio。\r\n关闭此窗口只会隐藏到托盘；请从托盘菜单退出。" };
            _fallback.Controls.Add(_fallbackText);

            Controls.Add(_splash);
            // Right-click opens a short-lived borderless WebView2 window styled by assets\tray-menu.html.
            // Never attach ContextMenuStrip: the native Win32 menu is intentionally not used.
            _trayMenuPath = _paths.Combine("assets/tray-menu.html");
            _tray = new NotifyIcon { Icon = brandIcon, Text = "Aila Studio", Visible = true };
            _tray.MouseUp += OnTrayMouseUp;
            _tray.DoubleClick += delegate(object s, EventArgs e) { RestoreFromTray(); };
            _trayTimer = new System.Windows.Forms.Timer { Interval = 5000 };
            _trayTimer.Tick += delegate { var ignored = RefreshTrayStateAsync(); };
            _trayTimer.Start();
            FormClosing += OnFormClosing;
            Resize += delegate(object s, EventArgs e) { NotifyWindowState(); };
            Shown += delegate(object s, EventArgs e) { BeginInvoke(new Action(delegate { var ignored = BootAsync(); })); };
        }

        private string MutexName()
        {
            byte[] hash = SHA256.Create().ComputeHash(Encoding.UTF8.GetBytes(_paths.PackageDir.ToUpperInvariant() + "|AILI|" + _paths.Port.ToString()));
            StringBuilder sb = new StringBuilder("Local\\AiliNative_");
            for (int i = 0; i < 8; i++) sb.Append(hash[i].ToString("x2"));
            return sb.ToString();
        }

        private static bool IsAiliEnvPassThrough(string key)
        {
            string[] pass = new string[] { "AILI_MANAGED_ENGINE", "AILI_MANAGED_ENGINE_EXE", "AILI_MANAGED_MODEL_DIR", "AILI_DFLASH_MODEL_DIR", "AILI_ENGINE_PORT", "AILI_ENGINE_URL", "AILI_ENGINE_TOKEN", "AILI_ENGINE_MODEL_ID", "AILI_ENGINE_CONTEXT", "AILI_ENGINE_READY_TIMEOUT", "AILI_ENGINE_HOST" };
            foreach (string item in pass)
            {
                if (String.Equals(key, item, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        private bool AcquireSingleInstance()
        {
            string name = MutexName();
            IntPtr handle = NativeMethods.CreateMutexW(IntPtr.Zero, true, name);
            if (handle == IntPtr.Zero) { _log.Write("mutex create failed err=" + Marshal.GetLastWin32Error()); return false; }
            _mutex = handle;
            if (Marshal.GetLastWin32Error() == 183)
            {
                _log.Write("second instance detected; exiting without dialog name=" + name);
                _shutdownComplete = true;
                CleanupTrayAndMutex();
                Close();
                return false;
            }
            _ownsMutex = true;
            _log.Write("mutex acquired name=" + name);
            return true;
        }

        private async Task BootAsync()
        {
            if (!AcquireSingleInstance()) return;
            try
            {
                SetStatus("正在检查启动包…");
                string missing = FirstMissing();
                if (missing != null)
                {
                    ShowFatal("启动包文件缺失：" + _paths.Display(missing) + "\r\n请确认已完整解压。");
                    return;
                }
                if (_paths.ManagedEnabled)
                {
                    if (!File.Exists(_paths.ManagedEngineExe))
                    {
                        ShowFatal("真推理引擎不存在：" + _paths.ManagedEngineExe + "\r\n请确认完整发布包或测试环境变量。");
                        return;
                    }
                    if (!Directory.Exists(_paths.ManagedModelDir))
                    {
                        ShowFatal("模型目录不存在：" + _paths.ManagedModelDir + "\r\n请确认完整发布包或测试环境变量。");
                        return;
                    }
                    if (!File.Exists(Path.Combine(_paths.ManagedDraftDir, "config.json")) || !File.Exists(Path.Combine(_paths.ManagedDraftDir, "model.safetensors")))
                    {
                        ShowFatal("DFlash 2 草稿模型不完整：" + _paths.ManagedDraftDir + "\r\n请检查 engine.json 的 dflash_model_dir，或单独下载官方草稿权重。");
                        return;
                    }
                    _log.Write("managed engine enabled exe=" + _paths.ManagedEngineExe + " model=" + _paths.ManagedModelDir + " port=" + _paths.EnginePort);
                }
                else
                {
                    _log.Write("managed engine disabled; backend will run in unmanaged mode");
                }

                // A refused loopback connection is immediate. Avoid paying two full HTTP timeouts
                // on every normal launcher-owned start; only authenticate an occupied port.
                if (IsLoopbackPortAccepting(_paths.Port, 80))
                {
                    ApiJson current = await RequestAsync(_paths.StudioBaseUrl + "/api/health", "GET", null, 350, _token);
                    if (!IsAili(current)) current = await RequestAsync(_paths.StudioBaseUrl + "/api/version", "GET", null, 350, _token);
                    if (IsAili(current))
                    {
                        _log.Write("attach existing Aila Studio service only; no shutdown");
                        await AfterStudioReady(false);
                        return;
                    }
                    if (current.Code > 0)
                    {
                        _log.Write("port conflict code=" + current.Code + " body=" + Json.BodySummary(current.Body));
                        ShowFatal("端口 " + _paths.Port.ToString() + " 已被其他服务占用或不是 Aila Studio。为避免误伤，壳不会关闭它。");
                        return;
                    }
                }

                SetStatus("正在启动本地 Aila Studio 服务…");
                // Warm Chromium while Python imports; never wait for the web engine before spawning the backend.
                var ignoredEnvironmentWarm = EnsureWebEnvironmentAsync();
                if (!StartPython()) { ShowFatal("Aila Studio 服务启动失败，详情见 logs\\client.log。"); return; }
                // Create the real main WebView now, while Python is importing. A disposable
                // launch canvas warms its renderer and keeps the window branded without white.
                _mainWebWarmTask = PrepareMainWebViewAsync();
                bool ready = await WaitForStudioAsync();
                if (!ready)
                {
                    if (_shutdownRequested) return;
                    string detail = _python != null && _python.HasExited ? "，Python 退出码 " + _python.ExitCode + "（详见 logs\\server-launch.log）" : "（详见 logs\\server-launch.log）";
                    ShowFatal("Aila Studio 服务在 60 秒内未就绪" + detail + "。详情见 logs\\client.log。");
                    return;
                }
                await AfterStudioReady(true);
            }
            catch (Exception ex)
            {
                _log.Write("boot exception " + ex.GetType().Name + ": " + ex.Message);
                ShowFatal("启动错误：" + ex.Message);
            }
            finally
            {
                _bootSettled = true;
                var ignored = RefreshTrayStateAsync();
            }
        }

        private static bool IsLoopbackPortAccepting(int port, int timeoutMs)
        {
            try
            {
                using (TcpClient client = new TcpClient(AddressFamily.InterNetwork))
                {
                    IAsyncResult pending = client.BeginConnect(IPAddress.Loopback, port, null, null);
                    if (!pending.AsyncWaitHandle.WaitOne(timeoutMs)) return false;
                    client.EndConnect(pending);
                    return true;
                }
            }
            catch { return false; }
        }

        private static bool IsAili(ApiJson response)
        {
            if (response == null || response.Code != 200) return false;
            string name = Json.Str(Json.Get(response.Data, "name"));
            return String.Equals(name, "Aila Studio", StringComparison.OrdinalIgnoreCase) || String.Equals(name, "Aila Ui", StringComparison.OrdinalIgnoreCase) || String.Equals(name, "AILI", StringComparison.OrdinalIgnoreCase);
        }

        private static Task<ApiJson> RequestAsync(string url, string method, string body, int timeoutMs, string token)
        {
            return Task.Run(delegate { return ApiJson.Request(url, method, body, timeoutMs, token); });
        }

        private bool TryLogOwnedServerExit(string prefix, bool mirrorToLaunchLog)
        {
            Process owned = _python;
            if (!_ownsServer || owned == null) return false;
            bool exited;
            try { exited = owned.HasExited; } catch { return false; }
            if (!exited) return false;
            string detail = prefix;
            try { detail += " code=" + owned.ExitCode; } catch { }
            _log.Write(detail);
            if (mirrorToLaunchLog) _serverLaunchLog.Write(detail);
            return true;
        }

        private string FirstMissing()
        {
            string[] required = new string[] { "runtime\\python\\pythonw.exe", "server\\server.py", "web\\index.html" };
            foreach (string rel in required) if (!File.Exists(_paths.Combine(rel))) return _paths.Combine(rel);
            return null;
        }

        private bool StartPython()
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = _paths.PythonExe;
                string engineUrl = _paths.ManagedEnabled ? "http://127.0.0.1:" + _paths.EnginePort.ToString() : _paths.EngineUrl;
                psi.Arguments = "-B -u \"" + _paths.ServerScript + "\" --port " + _paths.Port.ToString() + " --parent-pid " + Process.GetCurrentProcess().Id + " --engine-url \"" + engineUrl + "\"";
                psi.WorkingDirectory = _paths.PackageDir;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = Encoding.UTF8;
                psi.StandardErrorEncoding = Encoding.UTF8;
                string[] clear = new string[] { "PYTHONHOME", "PYTHONPATH", "PYTHONUSERBASE", "PYTHONEXECUTABLE", "PYTHONSTARTUP", "PYTHONINSPECT", "PYTHONOPTIMIZE", "PYTHONIOENCODING", "PYTHONWARNINGS", "PYTHONDONTWRITEBYTECODE" };
                foreach (string key in clear) psi.EnvironmentVariables.Remove(key);
                foreach (string key in new List<string>(psi.EnvironmentVariables.Keys.Cast<string>()))
                {
                    if (key != null && key.StartsWith("AILI_", StringComparison.OrdinalIgnoreCase) && !IsAiliEnvPassThrough(key)) psi.EnvironmentVariables.Remove(key);
                }
                psi.EnvironmentVariables["PYTHONDONTWRITEBYTECODE"] = "1";
                psi.EnvironmentVariables["PYTHONUTF8"] = "1";
                psi.EnvironmentVariables["AILI_SERVER_DATA"] = _paths.Combine("data");
                psi.EnvironmentVariables["AILI_WEB_ROOT"] = _paths.Combine("web");
                psi.EnvironmentVariables["AILI_RUNTIME_DIR"] = _paths.PackageDir;
                if (_paths.ManagedEnabled)
                {
                    psi.EnvironmentVariables["AILI_MANAGED_ENGINE"] = "1";
                    psi.EnvironmentVariables["AILI_MANAGED_ENGINE_EXE"] = _paths.ManagedEngineExe;
                    psi.EnvironmentVariables["AILI_MANAGED_MODEL_DIR"] = _paths.ManagedModelDir;
                    psi.EnvironmentVariables["AILI_DFLASH_MODEL_DIR"] = _paths.ManagedDraftDir;
                    psi.EnvironmentVariables["AILI_ENGINE_PORT"] = _paths.EnginePort.ToString();
                    psi.EnvironmentVariables["AILI_ENGINE_URL"] = engineUrl;
                }
                // The token deliberately travels only in the child environment; never place it on the command line or in logs.
                if (!String.IsNullOrEmpty(_token)) psi.EnvironmentVariables["AILI_SERVER_TOKEN"] = _token;

                _python = new Process();
                _python.StartInfo = psi;
                _python.EnableRaisingEvents = true;
                _python.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (!String.IsNullOrEmpty(e.Data)) { _log.Write("server: " + e.Data); _serverLaunchLog.Write("stdout: " + e.Data); } };
                _python.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (!String.IsNullOrEmpty(e.Data)) { _log.Write("server.err: " + e.Data); _serverLaunchLog.Write("stderr: " + e.Data); } };
                if (!_python.Start()) { _log.Write("python process did not start"); return false; }
                _python.BeginOutputReadLine();
                _python.BeginErrorReadLine();
                _ownsServer = true;
                _serverLaunchLog.Write("spawn pid=" + _python.Id + " exe=" + psi.FileName + " args=" + psi.Arguments + " cwd=" + psi.WorkingDirectory);
                _serverLaunchLog.Write("runtime=" + (psi.EnvironmentVariables.ContainsKey("RuntimeDirectory") ? psi.EnvironmentVariables["RuntimeDirectory"] : "<none>"));
                _serverLaunchLog.Write("managed=" + (_paths.ManagedEnabled ? "1" : "0") + " engine_exe=" + _paths.ManagedEngineExe + " model_dir=" + _paths.ManagedModelDir + " draft_dir=" + _paths.ManagedDraftDir + " engine_port=" + _paths.EnginePort);
                _log.Write("python started pid=" + _python.Id + " cwd=" + psi.WorkingDirectory + " launcher-owned=true");
                return true;
            }
            catch (Exception ex) { _log.Write("start python exception " + ex.GetType().Name + ": " + ex.Message); return false; }
        }

        private async Task<bool> WaitForStudioAsync()
        {
            Stopwatch clock = Stopwatch.StartNew();
            int attempt = 0;
            while (!_shutdownRequested && clock.ElapsedMilliseconds < StudioReadyBudgetMs)
            {
                if (TryLogOwnedServerExit("python exited early", true)) return false;
                int remaining = Math.Max(1, StudioReadyBudgetMs - (int)clock.ElapsedMilliseconds);
                ApiJson health = await RequestAsync(_paths.StudioBaseUrl + "/api/health", "GET", null, Math.Min(1000, remaining), _token);
                if (!IsAili(health) && clock.ElapsedMilliseconds < StudioReadyBudgetMs)
                {
                    remaining = Math.Max(1, StudioReadyBudgetMs - (int)clock.ElapsedMilliseconds);
                    health = await RequestAsync(_paths.StudioBaseUrl + "/api/version", "GET", null, Math.Min(1000, remaining), _token);
                }
                if (IsAili(health)) { _log.Write("server ready via health/version name=Aila Studio"); return true; }
                if (attempt % 10 == 0) _log.Write("waiting server code=" + health.Code + " body=" + Json.BodySummary(health.Body));
                int elapsed = (int)Math.Min(StudioReadyBudgetMs, clock.ElapsedMilliseconds);
                SetStatus("正在等待 Aila Studio 服务就绪… " + Math.Max(1, elapsed / 1000) + "/" + (StudioReadyBudgetMs / 1000));
                if (clock.ElapsedMilliseconds >= StudioReadyBudgetMs) break;
                remaining = Math.Max(0, StudioReadyBudgetMs - (int)clock.ElapsedMilliseconds);
                // Poll briskly while Python imports, then relax to avoid needless wakeups.
                int backoff = attempt < 15 ? 60 : 220;
                if (remaining > 0) await Task.Delay(Math.Min(backoff, remaining));
                attempt++;
            }
            if (!_shutdownRequested) _log.Write("server readiness timeout after " + clock.ElapsedMilliseconds + " ms");
            return false;
        }

        private async Task AfterStudioReady(bool startedByLauncher)
        {
            if (startedByLauncher && _ownsServer && _python != null)
            {
                _log.Write("server owned by launcher; shutdown will be scoped to its pid");
            }
            else
            {
                _log.Write("attach existing Aila Studio only; no engine or shutdown calls");
            }
            if (_paths.ManagedEnabled)
            {
                bool ready = await WaitForManagedEngineAsync();
                if (!ready)
                {
                    if (_shutdownRequested) return;
                    string detail = String.IsNullOrEmpty(_engineFailureDetail) ? "在规定时间内未就绪" : "未就绪：" + _engineFailureDetail;
                    ShowFatal("Aila Studio 真推理引擎" + detail + "。详情见 logs/client.log 与 logs/server-launch.log。");
                    return;
                }
            }
            SetStatus("正在打开界面…");
            await ShowWebAsync();
        }

        private async Task<bool> WaitForManagedEngineAsync()
        {
            _engineFailureDetail = "";
            Stopwatch clock = Stopwatch.StartNew();
            int attempt = 0;
            while (!_shutdownRequested && clock.ElapsedMilliseconds < EngineReadyBudgetMs)
            {
                if (TryLogOwnedServerExit("python exited during engine wait", true))
                {
                    _engineFailureDetail = "后端进程已退出";
                    return false;
                }
                int remaining = Math.Max(1, EngineReadyBudgetMs - (int)clock.ElapsedMilliseconds);
                ApiJson status = await RequestAsync(_paths.StudioBaseUrl + "/api/engine/status", "GET", null, Math.Min(1000, remaining), _token);
                string state = Json.Str(Json.Get(status.Data, "state"));
                string engineStatus = Json.Str(Json.Get(status.Data, "status"));
                string reason = Json.Str(Json.Get(status.Data, "reason"));
                bool ready = status.Code == 200 && String.Equals(state, "ready", StringComparison.OrdinalIgnoreCase) && String.Equals(engineStatus, "ready", StringComparison.OrdinalIgnoreCase);
                if (ready)
                {
                    _log.Write("engine ready via /api/engine/status state=" + state + " status=" + engineStatus + " pid=" + Json.Str(Json.Get(status.Data, "pid")) + " reason=" + reason);
                    return true;
                }
                if (status.Code == 200 && IsTerminalEngineWaitState(state, engineStatus, reason))
                {
                    string detail = "state=" + state + " status=" + engineStatus + " reason=" + reason;
                    _log.Write("engine failed before ready " + detail);
                    _engineFailureDetail = detail;
                    return false;
                }
                if (attempt % 20 == 0)
                {
                    _log.Write("waiting engine code=" + status.Code + " state=" + state + " status=" + engineStatus + " reason=" + reason + " body=" + Json.BodySummary(status.Body));
                }
                int elapsedSeconds = (int)Math.Min(EngineReadyDisplaySeconds, clock.ElapsedMilliseconds / 1000);
                SetStatus("正在加载 Aila Studio 真推理引擎… " + elapsedSeconds + "/" + EngineReadyDisplaySeconds);
                if (clock.ElapsedMilliseconds >= EngineReadyBudgetMs) break;
                remaining = Math.Max(0, EngineReadyBudgetMs - (int)clock.ElapsedMilliseconds);
                if (remaining > 0) await Task.Delay(Math.Min(EngineReadyIntervalMs, remaining));
                attempt++;
            }
            if (!_shutdownRequested) _log.Write("engine readiness timeout after " + (clock.ElapsedMilliseconds / 1000).ToString() + " seconds");
            return false;
        }

        private static bool IsTerminalEngineWaitState(string state, string status, string reason)
        {
            string s = (state ?? "").Trim();
            string st = (status ?? "").Trim();
            if (String.Equals(s, "error", StringComparison.OrdinalIgnoreCase) || String.Equals(st, "error", StringComparison.OrdinalIgnoreCase)) return true;
            if (String.Equals(s, "offline", StringComparison.OrdinalIgnoreCase) || String.Equals(st, "offline", StringComparison.OrdinalIgnoreCase)) return true;
            if (String.Equals(s, "unmanaged", StringComparison.OrdinalIgnoreCase) || String.Equals(st, "unmanaged", StringComparison.OrdinalIgnoreCase))
            {
                return String.Equals(reason, "external_engine_port_in_use", StringComparison.OrdinalIgnoreCase) || String.Equals(reason, "no_engine_started_by_aili", StringComparison.OrdinalIgnoreCase);
            }
            return false;
        }

        private async Task ShowWebAsync()
        {
            try
            {
                if (!await TryShowWebViewAsync()) throw new InvalidOperationException("webview2 unavailable");
                _log.Write("webview2 ready");
            }
            catch (Exception ex)
            {
                _log.Write("webview2 unavailable " + ex.GetType().Name + ": " + ex.Message);
                bool browserOpened = false;
                if (String.IsNullOrEmpty(_token))
                {
                    try { Process.Start(new ProcessStartInfo(_paths.StudioBaseUrl + "/") { UseShellExecute = true }); browserOpened = true; }
                    catch (Exception ex2) { _log.Write("browser open failed " + ex2.GetType().Name + ": " + ex2.Message); }
                }
                else
                {
                    // A default browser has no authenticated bootstrap channel; never put the token into a URL or command line.
                    _log.Write("browser fallback skipped: local token authentication is enabled");
                }
                if (!_splash.IsDisposed) _splash.Dispose();
                Controls.Clear();
                if (browserOpened)
                {
                    _fallbackText.Text = "已打开默认浏览器显示 Aila Studio。\r\n关闭此窗口只会隐藏到托盘；请从托盘菜单退出。";
                }
                else if (String.IsNullOrEmpty(_token))
                {
                    _fallbackText.Text = "WebView2 不可用，且未能自动打开默认浏览器。\r\n请手动访问 " + _paths.StudioBaseUrl + "/，此窗口可用于退出。";
                }
                else
                {
                    _fallbackText.Text = "WebView2 不可用。当前启用了本地访问令牌，为避免令牌进入浏览器地址或日志，未自动打开默认浏览器。\r\n请修复 WebView2 Runtime 后重试，或使用带 X-AILI-Token 请求头的客户端访问 " + _paths.StudioBaseUrl + "/。";
                }
                Controls.Add(_fallback);
                _fallback.Visible = true;
            }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private Task<CoreWebView2Environment> EnsureWebEnvironmentAsync()
        {
            // The main studio view and the transient tray flyout share one environment/user-data folder.
            // Cache the in-flight task so a very early tray click cannot race creation of that folder.
            Directory.CreateDirectory(_paths.WebViewDataDir);
            if (_webEnvironment != null) return Task.FromResult(_webEnvironment);
            if (_webEnvironmentTask == null)
            {
                // Startup must finish even when the app is briefly covered by another window.
                // Scope these flags to our embedded WebView process; do not touch browser policies.
                CoreWebView2EnvironmentOptions options = new CoreWebView2EnvironmentOptions("--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling");
                _log.Write("webview environment warm begin elapsedMs=" + StartupClock.ElapsedMilliseconds);
                _webEnvironmentTask = CoreWebView2Environment.CreateAsync(null, _paths.WebViewDataDir, options);
            }
            return AwaitWebEnvironmentAsync(_webEnvironmentTask);
        }

        private async Task<CoreWebView2Environment> AwaitWebEnvironmentAsync(Task<CoreWebView2Environment> pending)
        {
            try
            {
                CoreWebView2Environment created = await pending;
                _webEnvironment = created;
                return created;
            }
            catch
            {
                if (Object.ReferenceEquals(_webEnvironmentTask, pending)) _webEnvironmentTask = null;
                throw;
            }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private async Task<bool> TryShowWebViewAsync()
        {
            if (_mainWebWarmTask == null) _mainWebWarmTask = PrepareMainWebViewAsync();
            await _mainWebWarmTask;
            if (_web == null || _web.IsDisposed || _web.CoreWebView2 == null) return false;
            if (!_mainNavigationStarted)
            {
                _mainNavigationStarted = true;
                _log.Write("main studio navigation requested elapsedMs=" + StartupClock.ElapsedMilliseconds);
                _web.CoreWebView2.Navigate(_paths.StudioBaseUrl + "/");
                var ignoredReveal = RevealWebFallbackAsync();
            }
            return true;
        }

        private async Task RevealWebFallbackAsync()
        {
            try
            {
                // Safety valve only: normal handoff is the page reporting its fully hydrated paint.
                await Task.Delay(15000);
                if (!_closing && !IsDisposed && !_webRevealed) RevealWeb("ready-timeout");
            }
            catch { }
        }

        private async Task PrepareMainWebViewAsync()
        {
            WebView2 web = new WebView2();
            web.Dock = DockStyle.Fill;
            web.BackColor = Color.FromArgb(241, 241, 244);
            web.DefaultBackgroundColor = Color.FromArgb(241, 241, 244);
            try
            {
                CoreWebView2Environment env = await EnsureWebEnvironmentAsync();
                await web.EnsureCoreWebView2Async(env);
                if (IsDisposed || _closing || _shutdownRequested) { web.Dispose(); return; }
                CoreWebView2 core = web.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsNonClientRegionSupportEnabled = true;
                core.Settings.AreDevToolsEnabled = false;
                if (!String.IsNullOrEmpty(_token))
                {
                    await core.AddScriptToExecuteOnDocumentCreatedAsync(BuildTokenInjectionScript(_token, _paths.StudioBaseUrl));
                    if (IsDisposed || _closing || _shutdownRequested) { web.Dispose(); return; }
                }
                core.WebMessageReceived += OnWebMessageReceived;
                core.NavigationStarting += OnNavigationStarting;
                core.NavigationCompleted += OnMainNavigationCompleted;
                core.NewWindowRequested += OnNewWindowRequested;
                _web = web;
                Controls.Add(web);
                // Keep one continuous native animation in front while the real page warms
                // behind it. Never swap to an intermediate canvas or reveal partial UI.
                if (!_splash.IsDisposed) _splash.BringToFront();
                _log.Write("main webview warming behind native splash elapsedMs=" + StartupClock.ElapsedMilliseconds);
                                const string canvas = "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width'><title>Aila Studio</title><style>html,body{height:100%;margin:0;background:#f1f1f4}body{display:grid;place-items:center}svg{width:58px;height:58px;filter:drop-shadow(0 5px 12px rgba(65,58,116,.16))}</style></head><body><svg viewBox='0 0 64 64' xmlns='http://www.w3.org/2000/svg'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop stop-color='#7766e8'/><stop offset='1' stop-color='#5451bd'/></linearGradient></defs><rect x='2' y='2' width='60' height='60' rx='18' fill='url(#g)' stroke='#fff' stroke-width='1.5'/><path d='M18 47L32 16L46 47M23 38H41' stroke='#fff' stroke-width='5' fill='none' stroke-linecap='round' stroke-linejoin='round'/></svg></body></html>";
                core.NavigateToString(canvas);
            }
            catch
            {
                web.Dispose();
                throw;
            }
        }

        private async Task DeferredWarmTrayAsync()
        {
            try
            {
                await Task.Delay(1200);
                if (!_closing && !IsDisposed) await WarmTrayPopupAsync();
            }
            catch { }
        }

        private void RevealWeb(string reason)
        {
            if (_webRevealed || _closing || IsDisposed) return;
            _webRevealed = true;
            try
            {
                if (!_splash.IsDisposed) _splash.Dispose();
                if (_web != null && !_web.IsDisposed)
                {
                    _web.Visible = true;
                    _web.BringToFront();
                }
                _log.Write("startup reveal reason=" + reason + " elapsedMs=" + StartupClock.ElapsedMilliseconds);
            }
            catch (Exception ex) { _log.Write("startup reveal failed " + ex.GetType().Name + ": " + ex.Message); }
        }

        private async Task WarmTrayPopupAsync()
        {
            try
            {
                if (!File.Exists(_trayMenuPath) || _trayPopup != null && !_trayPopup.IsDisposed) return;
                CoreWebView2Environment warmEnv = await EnsureWebEnvironmentAsync();
                if (_shutdownRunning || _shutdownComplete || IsDisposed || _closing) return;
                if (_trayPopup != null && !_trayPopup.IsDisposed) return;
                TrayFlyoutForm popup = new TrayFlyoutForm(warmEnv, _trayMenuPath, _trayMenuStateJson, OnTrayPopupAction, _log);
                _trayPopup = popup;
                popup.FormClosed += OnTrayPopupClosed;
                popup.Dismissed += OnTrayPopupDismissed;
                popup.Prepare();
                _log.Write("tray popup warmed hidden");
            }
            catch (Exception ex) { _log.Write("tray popup warmup deferred " + ex.GetType().Name + ": " + ex.Message); }
        }

        private static string BuildTokenInjectionScript(string token, string studioBaseUrl)
        {
            return "(function(){try{" +
                "if(window.top!==window.self)return;" +
                "if(String(location.origin)!==" + JsString(studioBaseUrl) + ")return;" +
                "Object.defineProperty(window,'AILA_TOKEN',{value:" + JsString(token) + ",writable:false,configurable:false,enumerable:false});" +
                "}catch(e){}})();";
        }

        private static string JsString(string value)
        {
            StringBuilder sb = new StringBuilder(value == null ? 2 : value.Length + 2);
            sb.Append('"');
            if (value != null)
            {
                foreach (char c in value)
                {
                    switch (c)
                    {
                        case '\\': sb.Append("\\\\"); break;
                        case '"': sb.Append("\\\""); break;
                        case '\b': sb.Append("\\b"); break;
                        case '\f': sb.Append("\\f"); break;
                        case '\n': sb.Append("\\n"); break;
                        case '\r': sb.Append("\\r"); break;
                        case '\t': sb.Append("\\t"); break;
                        default:
                            if (c < 0x20 || c == '\u2028' || c == '\u2029' || c == '<' || c == '>' || c == '&')
                                sb.Append("\\u").Append(((int)c).ToString("x4", System.Globalization.CultureInfo.InvariantCulture));
                            else
                                sb.Append(c);
                            break;
                    }
                }
            }
            sb.Append('"');
            return sb.ToString();
        }

        private bool IsTrustedStudioUri(string value)
        {
            Uri uri;
            if (!Uri.TryCreate(value, UriKind.Absolute, out uri)) return false;
            if (!String.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase)) return false;
            if (!String.Equals(uri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)) return false;
            return uri.Port == _paths.Port;
        }

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (e == null || String.IsNullOrEmpty(e.Uri)) return;
            if (String.Equals(e.Uri, "about:blank", StringComparison.OrdinalIgnoreCase)) return;
            if (IsTrustedStudioUri(e.Uri)) { _log.Write("main navigation starting elapsedMs=" + StartupClock.ElapsedMilliseconds); return; }
            e.Cancel = true;
            _log.Write("blocked webview navigation to untrusted origin");
        }

        private void OnMainNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            _log.Write("main navigation completed success=" + e.IsSuccess + " status=" + e.WebErrorStatus + " elapsedMs=" + StartupClock.ElapsedMilliseconds);
            if (!e.IsSuccess && _mainNavigationStarted && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) RevealWeb("navigation-failed");
        }

        private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            if (e == null || String.IsNullOrEmpty(e.Uri)) return;
            if (IsTrustedStudioUri(e.Uri)) return;
            e.Handled = true;
            Uri uri;
            if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out uri)) return;
            string scheme = uri.Scheme.ToLowerInvariant();
            if (scheme != "http" && scheme != "https" && scheme != "mailto")
            {
                _log.Write("blocked webview popup scheme=" + scheme);
                return;
            }
            try
            {
                Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true });
                _log.Write("opened external link in default browser scheme=" + scheme);
            }
            catch (Exception ex)
            {
                _log.Write("external link open failed scheme=" + scheme + " " + ex.GetType().Name + ": " + ex.Message);
            }
        }

        private const int WM_NCCALCSIZE = 0x0083;
        private const int WM_NCHITTEST = 0x0084;
        private const int HTCLIENT = 1, HTLEFT = 10, HTRIGHT = 11, HTTOP = 12, HTTOPLEFT = 13, HTTOPRIGHT = 14, HTBOTTOM = 15, HTBOTTOMLEFT = 16, HTBOTTOMRIGHT = 17;
        private const int SM_CXSIZEFRAME = 32, SM_CYSIZEFRAME = 33, SM_CXPADDEDBORDER = 92;
        [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero && m.LParam != IntPtr.Zero)
            {
                // WM_NCCALCSIZE asks the window for its client rectangle. Return the full window as client
                // without letting WinForms paint a title bar. The real frame styles remain enabled.
                // A maximized frame overhangs the work area by the border thickness; inset it so the
                // taskbar stays visible, as in ComfyUI console/native_frame.py.
                if (IsZoomed(Handle))
                {
                    NCCALCSIZE_PARAMS p = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
                    int bx = GetSystemMetrics(SM_CXSIZEFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
                    int by = GetSystemMetrics(SM_CYSIZEFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
                    p.rgrc0.Left += bx; p.rgrc0.Right -= bx; p.rgrc0.Top += by; p.rgrc0.Bottom -= by;
                    Marshal.StructureToPtr(p, m.LParam, false);
                }
                m.Result = IntPtr.Zero;
                return;
            }
            base.WndProc(ref m);
            if (m.Msg == WM_NCHITTEST && (long)m.Result == HTCLIENT && WindowState == FormWindowState.Normal)
            {
                // Native hit-testing supplies resize handles through the real frame; use the same
                // DPI-scaled margin as the ComfyUI case for the frameless visible edge.
                int x = unchecked((short)(long)m.LParam);
                int y = unchecked((short)((long)m.LParam >> 16));
                Point p = PointToClient(new Point(x, y));
                int grip = Math.Max(1, (int)Math.Round(5.0 * DeviceDpi / 96.0));
                bool left = p.X >= 0 && p.X < grip;
                bool right = p.X < ClientSize.Width && p.X >= ClientSize.Width - grip;
                bool top = p.Y >= 0 && p.Y < grip;
                bool bottom = p.Y < ClientSize.Height && p.Y >= ClientSize.Height - grip;
                int hit = 0;
                if (top && left) hit = HTTOPLEFT;
                else if (top && right) hit = HTTOPRIGHT;
                else if (bottom && left) hit = HTBOTTOMLEFT;
                else if (bottom && right) hit = HTBOTTOMRIGHT;
                else if (left) hit = HTLEFT;
                else if (right) hit = HTRIGHT;
                else if (top) hit = HTTOP;
                else if (bottom) hit = HTBOTTOM;
                if (hit != 0) m.Result = new IntPtr(hit);
            }
        }


        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (e == null || !IsTrustedStudioUri(e.Source)) return;
            string message;
            try { message = e.TryGetWebMessageAsString(); } catch { return; }
            if (message == "aila:window:ready") { _log.Write("main web window message ready elapsedMs=" + StartupClock.ElapsedMilliseconds); NotifyWindowState(); }
            else if (message != null && message.StartsWith("aila:app:interactive", StringComparison.Ordinal)) { _log.Write("main web reported ready elapsedMs=" + StartupClock.ElapsedMilliseconds + " pageMs=" + message.Substring(message.LastIndexOf(':') + 1)); var ignoredWarm = DeferredWarmTrayAsync(); RevealWeb("web-ready"); }
            else if (message != null && message.StartsWith("aila:app:failed", StringComparison.Ordinal)) { _log.Write("main web reported startup failure elapsedMs=" + StartupClock.ElapsedMilliseconds); RevealWeb("web-boot-failed"); }
            else if (message == "aila:window:minimize") WindowState = FormWindowState.Minimized;
            else if (message == "aila:window:toggle-maximize") WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
            else if (message == "aila:window:close") Close();
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                // Keep the Windows 11 system corner and shadow. Never assign Region or DWMWCP_DONOTROUND.
                int round = 2; // DWMWCP_ROUND
                int setHr = NativeMethods.DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
                int corner;
                int getHr = NativeMethods.DwmGetWindowAttribute(Handle, 33, out corner, sizeof(int));
                _log.Write("native frame region=" + (Region == null ? "none" : "custom") + " cornerPref=" + (getHr == 0 ? corner.ToString() : "n/a") + " setHr=" + setHr + " getHr=" + getHr);
            }
            catch (Exception ex) { _log.Write("native frame attribute failed " + ex.GetType().Name + ": " + ex.Message); }
        }
        private void NotifyWindowState()
        {
            try
            {
                if (_closing || _web == null || _web.IsDisposed || _web.CoreWebView2 == null) return;
                string json = "{\"type\":\"aila:window-state\",\"maximized\":" + (WindowState == FormWindowState.Maximized ? "true" : "false") + "}";
                _web.CoreWebView2.PostWebMessageAsJson(json);
            }
            catch { }
        }

       private void SetStatus(string text)
       {
            if (IsDisposed || _splash.IsDisposed) return;
            try { if (_splash.InvokeRequired) _splash.BeginInvoke(new Action(delegate { _splash.Status = text; })); else _splash.Status = text; } catch { }
        }

        private void ShowFatal(string text)
        {
           _log.Write("fatal: " + text);
             try
             {
                 if (IsHandleCreated && InvokeRequired) { BeginInvoke(new Action(delegate { ShowFatal(text); })); return; }
                 if (_splash != null && !_splash.IsDisposed && !_webRevealed)
                 {
                     if (_splash.InvokeRequired) _splash.BeginInvoke(new Action(delegate { _splash.ShowError(text); })); else _splash.ShowError(text);
                     return;
                 }
                 // The launch canvas may already have replaced the GDI splash; fatal errors must still be visible.
                 MessageBox.Show(this, text, "Aila Studio", MessageBoxButtons.OK, MessageBoxIcon.Error);
             }
             catch (Exception ex) { _log.Write("fatal display failed " + ex.GetType().Name + ": " + ex.Message); }
        }

        private void RestoreFromTray()
        {
            if (_shutdownRunning || _shutdownComplete || IsDisposed) return;
            CloseTrayPopup();
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            BringToFront();
        }

        private void OnTrayMouseUp(object sender, MouseEventArgs e)
        {
            if (e == null || e.Button != MouseButtons.Right || _shutdownRunning || _shutdownComplete || IsDisposed) return;
            // A right-click on the tray icon while our popup is visible first deactivates/closes it.
            // Do not immediately reopen on the MouseUp belonging to that same dismiss gesture.
            if ((DateTime.UtcNow - _trayPopupClosedAt).TotalMilliseconds < 180) return;
            if (_trayPopup != null && !_trayPopup.IsDisposed && _trayPopup.Visible) { CloseTrayPopup(); return; }
            if (_trayPopupOpening) return;
            _trayOpenWatch.Restart();
            var ignored = OpenTrayPopupAsync();
        }

        private async Task OpenTrayPopupAsync()
        {
            _trayPopupOpening = true;
            try
            {
                if (!File.Exists(_trayMenuPath))
                {
                    _log.Write("tray menu asset missing path=assets/tray-menu.html");
                    _tray.ShowBalloonTip(2500, "Aila Studio", "托盘菜单资源缺失，详情见客户端日志。", ToolTipIcon.Warning);
                    return;
                }
                Task refresh = RefreshTrayStateAsync();
                CoreWebView2Environment env = await EnsureWebEnvironmentAsync();
                if (_shutdownRunning || _shutdownComplete || IsDisposed || _closing) return;
                ApplyTrayState();
                TrayFlyoutForm popup = _trayPopup;
                bool reused = popup != null && !popup.IsDisposed;
                if (!reused)
                {
                    popup = new TrayFlyoutForm(env, _trayMenuPath, _trayMenuStateJson, OnTrayPopupAction, _log);
                    _trayPopup = popup;
                    popup.FormClosed += OnTrayPopupClosed;
                    popup.Dismissed += OnTrayPopupDismissed;
                    popup.Prepare();
                }
                else if (popup.Visible) return;
                popup.UpdateState(_trayMenuStateJson);
                if (!popup.IsReady)
                {
                    Task ready = popup.WaitReadyAsync();
                    Task finished = await Task.WhenAny(ready, Task.Delay(2500));
                    if (!ReferenceEquals(finished, ready) || !popup.IsReady || _shutdownRunning || _shutdownComplete || IsDisposed)
                    {
                        _log.Write("tray menu hidden until first paint ready timedOut=" + (!ReferenceEquals(finished, ready)).ToString());
                        return;
                    }
                }
                PositionTrayPopup(popup);
                Point resting = popup.Location;
                popup.ShowFaded(resting);
                _log.Write("tray menu shown reused=" + reused.ToString() + " fade=true responseMs=" + _trayOpenWatch.Elapsed.TotalMilliseconds.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture) + " bounds=" + popup.Bounds.Width.ToString() + "x" + popup.Bounds.Height.ToString() + " dpi=" + popup.DeviceDpi.ToString());
                await refresh;
            }
            catch (Exception ex)
            {
                _log.Write("tray menu open failed " + ex.GetType().Name + ": " + ex.Message);
                try { _tray.ShowBalloonTip(2500, "Aila Studio", "托盘菜单初始化失败，详情见客户端日志。", ToolTipIcon.Warning); } catch { }
            }
            finally { _trayPopupOpening = false; }
        }

        private void PositionTrayPopup(TrayFlyoutForm popup)
        {
            int dpi = popup.DeviceDpi;
            float scale = dpi / 96f;
            int width = (int)Math.Round(TrayFlyoutForm.LogicalWidth * scale);
            int height = (int)Math.Round(TrayFlyoutForm.LogicalHeight * scale);
            popup.Size = new Size(width, height);
            Point cursor = Cursor.Position;
            Rectangle work = Screen.FromPoint(cursor).WorkingArea;
            int gap = (int)Math.Round(9 * scale);
            int margin = (int)Math.Round(5 * scale);
            // Prefer a flyout aligned with the tray icon's right edge and growing upward from the taskbar.
            int x = cursor.X - width + (int)Math.Round(24 * scale);
            int y = cursor.Y - height - gap;
            if (y < work.Top + margin) y = cursor.Y + gap;
            x = Math.Max(work.Left + margin, Math.Min(x, work.Right - width - margin));
            y = Math.Max(work.Top + margin, Math.Min(y, work.Bottom - height - margin));
            popup.Location = new Point(x, y);
        }

        private void OnTrayPopupClosed(object sender, FormClosedEventArgs e)
        {
            TrayFlyoutForm closed = sender as TrayFlyoutForm;
            if (Object.ReferenceEquals(_trayPopup, closed)) _trayPopup = null;
            _trayPopupClosedAt = DateTime.UtcNow;
            _log.Write("tray menu disposed");
        }

        private void OnTrayPopupDismissed()
        {
            _trayPopupClosedAt = DateTime.UtcNow;
            _log.Write("tray menu hidden fade=true");
        }

        private void CloseTrayPopup()
        {
            TrayFlyoutForm popup = _trayPopup;
            if (popup == null || popup.IsDisposed) { _trayPopup = null; return; }
            // Closing is only a dismissal: keep the same warmed WebView for the next right-click.
            // Dropping the reference here forced the next click to rebuild WebView2 from scratch.
            if (popup.ReuseOnClose) { popup.DismissFaded(); return; }
            try { popup.Close(); } catch { }
            _trayPopup = null;
        }

        private void OnTrayPopupAction(string action)
        {
            if (_shutdownRunning || _shutdownComplete || IsDisposed) return;
            _log.Write("tray menu action=" + action);
            CloseTrayPopup();
            if (action == "open") RestoreFromTray();
            else if (action == "restart") RequestRestart();
            else if (action == "logs") OpenLogs();
            else if (action == "engine") { var ignored = TrayEngineAsync(); }
            else if (action == "api") { var ignored = TrayToggleApiAsync(); }
            else if (action == "exit") RequestExit();
        }

        private void HideToTray()
        {
            Hide();
            _log.Write("window hidden to tray");
        }

        private void RequestExit()
        {
            if (_shutdownRunning || _shutdownComplete) return;
            _restartRequested = false;
            _exitRequested = true;
            CloseTrayPopup();
            Close();
        }

        private void RequestRestart()
        {
            if (_shutdownRunning || _shutdownComplete) return;
            _restartRequested = true;
            _exitRequested = true;
            CloseTrayPopup();
            _log.Write("restart requested from tray menu");
            Close();
        }

        private void OpenLogs()
        {
            try
            {
                string dir = Path.GetDirectoryName(_paths.LogPath);
                Directory.CreateDirectory(dir);
                Process.Start(new ProcessStartInfo(dir) { UseShellExecute = true });
            }
            catch (Exception ex) { _log.Write("open logs failed " + ex.GetType().Name + ": " + ex.Message); }
        }

        private async Task RefreshTrayStateAsync()
        {
            if (_trayRefreshing || _shutdownRunning || _shutdownComplete || IsDisposed) return;
            _trayRefreshing = true;
            try
            {
                ApiJson health = await Task.Run(delegate { return ApiJson.Request(_paths.StudioBaseUrl + "/api/health", "GET", null, 1200, _token); });
                if (!IsAili(health))
                {
                    _backendReady = false;
                    ApplyTrayState();
                    return;
                }
                ApiJson engine = await Task.Run(delegate { return ApiJson.Request(_paths.StudioBaseUrl + "/api/engine/status", "GET", null, 3000, _token); });
                ApiJson server = await Task.Run(delegate { return ApiJson.Request(_paths.StudioBaseUrl + "/api/server/status", "GET", null, 1200, _token); });
                if (_shutdownRunning || _shutdownComplete || IsDisposed) return;
                _backendReady = IsAili(health);
                _engineState = Json.Str(Json.Get(engine.Data, "state"));
                _engineOwned = Json.Bool(Json.Get(engine.Data, "managed"), false);
                _engineManaged = server.Code == 200 && Json.Bool(Json.Get(server.Data, "engine_managed"), false);
                _apiEnabled = server.Code == 200 && Json.Bool(Json.Get(server.Data, "enabled"), true);
                ApplyTrayState();
            }
            catch (Exception ex) { _log.Write("tray state failed " + ex.GetType().Name + ": " + ex.Message); }
            finally { _trayRefreshing = false; }
        }

        private void ApplyTrayState()
        {
            if (IsDisposed) return;
            string state;
            if (_shutdownRunning) state = _restartRequested ? "正在重启…" : "正在退出…";
            else if (!_bootSettled) state = "正在启动…";
            else if (_backendReady) state = _engineState == "ready" ? "服务运行中 · 模型已加载" : "服务运行中 · 引擎" + (_engineManaged ? "待加载" : "外部");
            else state = "服务未响应";
            try
            {
                string tip = "Aila Studio · " + state;
                _tray.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
            }
            catch { }
            bool canAct = _backendReady && _bootSettled && !_trayBusy && !_shutdownRunning;
            string statusTitle, statusDetail, statusKind;
            if (_shutdownRunning)
            {
                statusTitle = _restartRequested ? "正在重启…" : "正在退出…";
                statusDetail = _restartRequested ? "正在安全关闭，随后会自动重新打开" : "正在安全关闭服务，请稍候";
                statusKind = "busy";
            }
            else if (!_bootSettled) { statusTitle = "正在启动…"; statusDetail = "正在唤醒 Aila Studio"; statusKind = "busy"; }
            else if (!_backendReady) { statusTitle = "服务未响应"; statusDetail = "正在等待本地服务恢复"; statusKind = "warning"; }
            else if (_trayBusy) { statusTitle = "正在处理…"; statusDetail = "正在更新运行状态，请稍候"; statusKind = "busy"; }
            else if (_engineState == "ready") { statusTitle = "服务运行中"; statusDetail = "模型已加载，随时可以对话"; statusKind = "ready"; }
            else if (_engineState == "loading") { statusTitle = "模型加载中"; statusDetail = "正在准备推理资源，请稍候"; statusKind = "busy"; }
            else if (!_engineManaged) { statusTitle = "服务运行中"; statusDetail = "引擎由外部管理"; statusKind = "idle"; }
            // A managed backend that has not started an engine in this process reports state=unmanaged/managed=true/reason=no_engine_started_by_aili. That is idle, not a port conflict.
            else { statusTitle = "服务运行中"; statusDetail = "引擎待加载"; statusKind = "idle"; }
            string engineLabel; bool engineEnabled; string engineTone = "";
            if (!_backendReady) { engineLabel = "引擎：服务未就绪"; engineEnabled = false; }
            else if (!_engineManaged || (_engineState == "ready" && !_engineOwned)) { engineLabel = "引擎由外部管理"; engineEnabled = false; }
            else if (_engineState == "loading") { engineLabel = "模型加载中…"; engineEnabled = false; }
            else if (_engineState == "ready") { engineLabel = "卸载模型"; engineEnabled = canAct; engineTone = "active"; }
            else { engineLabel = "加载模型"; engineEnabled = canAct; }
            string apiLabel = _backendReady ? ("本地 API：" + (_apiEnabled ? "已启用" : "已停用")) : "本地 API：服务未就绪";
            bool apiOn = _backendReady && _apiEnabled;
            bool restartEnabled = !_shutdownRunning && !_trayBusy;
            bool exitEnabled = !_shutdownRunning;
            string json = "{\"statusTitle\":" + JsString(statusTitle) + ",\"statusDetail\":" + JsString(statusDetail) + ",\"statusKind\":" + JsString(statusKind)
                + ",\"engineLabel\":" + JsString(engineLabel) + ",\"engineEnabled\":" + (engineEnabled ? "true" : "false") + ",\"engineTone\":" + JsString(engineTone)
                + ",\"apiLabel\":" + JsString(apiLabel) + ",\"apiEnabled\":" + (canAct ? "true" : "false") + ",\"apiOn\":" + (apiOn ? "true" : "false")
                + ",\"restartEnabled\":" + (restartEnabled ? "true" : "false") + ",\"exitEnabled\":" + (exitEnabled ? "true" : "false") + "}";
            TrayFlyoutForm popup = _trayPopup;
            if (popup != null && !popup.IsDisposed) popup.UpdateState(json);
            _trayMenuStateJson = json;
        }

        private async Task TrayEngineAsync()
        {
            if (_trayBusy || !_backendReady || !_bootSettled) return;
            bool stopping = _engineState == "ready";
            if (stopping && MessageBox.Show(this, "停止由 Aila Studio 启动的引擎并释放显存？", "Aila Studio", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
            _trayBusy = true;
            ApplyTrayState();
            try
            {
                string path = stopping ? "/api/engine/stop" : "/api/engine/start";
                string body = stopping ? "{}" : "{\"wait\":false}";
                ApiJson result = await Task.Run(delegate { return ApiJson.Request(_paths.StudioBaseUrl + path, "POST", body, 20000, _token); });
                _log.Write("tray engine " + path + " code=" + result.Code + " body=" + Json.BodySummary(result.Body));
                if (result.Code != 200) ShowTrayError("引擎操作未完成", result);
            }
            catch (Exception ex) { _log.Write("tray engine exception " + ex.GetType().Name + ": " + ex.Message); }
            finally { _trayBusy = false; }
            await RefreshTrayStateAsync();
        }

        private async Task TrayToggleApiAsync()
        {
            if (_trayBusy || !_backendReady || !_bootSettled) return;
            _trayBusy = true;
            ApplyTrayState();
            try
            {
                bool next = !_apiEnabled;
                ApiJson result = await Task.Run(delegate { return ApiJson.Request(_paths.StudioBaseUrl + "/api/server/toggle", "POST", "{\"enabled\":" + (next ? "true" : "false") + "}", 6000, _token); });
                _log.Write("tray api toggle enabled=" + next + " code=" + result.Code + " body=" + Json.BodySummary(result.Body));
                if (result.Code != 200) ShowTrayError("本地 API 切换未完成", result);
            }
            catch (Exception ex) { _log.Write("tray api exception " + ex.GetType().Name + ": " + ex.Message); }
            finally { _trayBusy = false; }
            await RefreshTrayStateAsync();
        }

        private void ShowTrayError(string title, ApiJson result)
        {
            string detail = "";
            if (result != null && result.Data != null)
            {
                object error = Json.Get(result.Data, "error");
                Dictionary<string, object> obj = error as Dictionary<string, object>;
                if (obj != null) detail = Json.Str(Json.Get(obj, "message"));
                if (String.IsNullOrEmpty(detail)) detail = Json.Str(error);
            }
            if (String.IsNullOrEmpty(detail) && result != null) detail = result.Body;
            if (String.IsNullOrEmpty(detail)) detail = "未知错误";
            try { MessageBox.Show(this, title + "：" + detail, "Aila Studio", MessageBoxButtons.OK, MessageBoxIcon.Warning); } catch { }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (_shutdownComplete) return;
            if (!_exitRequested && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                HideToTray();
                return;
            }
            if (e.CloseReason == CloseReason.WindowsShutDown || e.CloseReason == CloseReason.TaskManagerClosing || e.CloseReason == CloseReason.ApplicationExitCall)
            {
                _exitRequested = true;
                _shutdownRunning = true;
                QuickShutdown();
                _shutdownComplete = true;
                return;
            }
            e.Cancel = true;
            if (_shutdownRunning) return;
            _shutdownRunning = true;
            var ignored = ShutdownAndCloseAsync();
        }

        private void QuickShutdown()
        {
            _closing = true;
            _shutdownRequested = true;
            try { _trayTimer.Stop(); } catch { }
            CloseTrayPopup();
            try { if (_web != null) { _web.Dispose(); _web = null; } } catch { }
            if (_ownsServer && _python != null)
            {
                try { ApiJson.Request(_paths.StudioBaseUrl + "/api/shutdown", "POST", "{}", 1500, _token); } catch { }
                try { if (!_python.WaitForExit(2000)) KillOwnedServerTree(2000); } catch { }
                _ownsServer = false;
            }
            CleanupTrayAndMutex();
            _log.Write("launcher exit (quick)");
        }

        private async Task ShutdownAndCloseAsync()
        {
            _closing = true;
            _shutdownRequested = true;
            try
            {
                SetStatus("正在退出…");
                try { _trayTimer.Stop(); } catch { }
                CloseTrayPopup();
                ApplyTrayState();
                try { if (_web != null) { _web.Dispose(); _web = null; } } catch { }
                if (_ownsServer && _python != null)
                {
                    Process owned = _python;
                    int pid = 0;
                    try { pid = owned.Id; } catch { }
                    ApiJson shutdown = await Task.Run(delegate { return ApiJson.Request(_paths.StudioBaseUrl + "/api/shutdown", "POST", "{}", 5000, _token); });
                    _log.Write("shutdown code=" + shutdown.Code + " body=" + Json.BodySummary(shutdown.Body) + " ownedPid=" + pid);
                    bool exited = await Task.Run(delegate { try { return owned.WaitForExit(12000); } catch { return true; } });
                    if (!exited)
                    {
                        _log.Write("owned server pid=" + pid + " did not exit after graceful shutdown; terminating only its own process tree");
                        await Task.Run(delegate { return KillOwnedServerTree(12000); });
                    }
                    else _log.Write("owned server exited pid=" + pid);
                    _ownsServer = false;
                }
                else
                {
                    _log.Write("no launcher-owned server; skip shutdown to avoid affecting external services");
                }
            }
            catch (Exception ex) { _log.Write("shutdown exception " + ex.GetType().Name + ": " + ex.Message); }
            finally
            {
                CleanupTrayAndMutex();
                _shutdownComplete = true;
                _log.Write("launcher exit");
                if (_restartRequested) LaunchReplacement();
                try { if (IsHandleCreated) BeginInvoke(new Action(delegate { Close(); })); else Close(); } catch { }
            }
        }

        private void LaunchReplacement()
        {
            try
            {
                string exePath = Assembly.GetExecutingAssembly().Location;
                if (String.IsNullOrEmpty(exePath)) exePath = Application.ExecutablePath;
                ProcessStartInfo psi = new ProcessStartInfo(exePath);
                psi.WorkingDirectory = Path.GetDirectoryName(exePath);
                psi.UseShellExecute = false;
                Process replacement = Process.Start(psi);
                _log.Write("restart replacement launched pid=" + (replacement == null ? "unknown" : replacement.Id.ToString()) + " exe=" + exePath);
            }
            catch (Exception ex)
            {
                _log.Write("restart replacement launch failed " + ex.GetType().Name + ": " + ex.Message);
                try { MessageBox.Show("Aila Studio 自动重启失败，请手动重新打开应用。\r\n详情见 logs\\client.log。", "Aila Studio", MessageBoxButtons.OK, MessageBoxIcon.Warning); } catch { }
            }
        }

        private bool KillOwnedServerTree(int timeoutMs)
        {
            Process owned = _python;
            if (owned == null) return true;
            int pid;
            try { pid = owned.Id; } catch { return true; }
            try
            {
                if (owned.HasExited) return true;
                // /T covers only children of the launcher-owned server (its managed engine). An
                // externally started engine is not a child, so it is never touched.
                ProcessStartInfo psi = new ProcessStartInfo("taskkill", "/PID " + pid.ToString() + " /T /F");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process killer = Process.Start(psi))
                {
                    if (killer != null) killer.WaitForExit(timeoutMs);
                }
            }
            catch (Exception ex) { _log.Write("kill owned server failed pid=" + pid + " " + ex.GetType().Name + ": " + ex.Message); }
            try { return owned.WaitForExit(5000); } catch { return true; }
        }

        private void CleanupTrayAndMutex()
        {
            try { _trayTimer.Stop(); _trayTimer.Dispose(); } catch { }
            try
            {
                TrayFlyoutForm popup = _trayPopup;
                _trayPopup = null;
                if (popup != null) { popup.ReuseOnClose = false; popup.Close(); popup.Dispose(); }
            }
            catch { }
            try { _tray.Visible = false; _tray.Dispose(); } catch { }
            if (_ownsMutex && _mutex != IntPtr.Zero) { try { NativeMethods.ReleaseMutex(_mutex); } catch { } _ownsMutex = false; }
            if (_mutex != IntPtr.Zero) { try { NativeMethods.CloseHandle(_mutex); } catch { } _mutex = IntPtr.Zero; }
        }
    }
}