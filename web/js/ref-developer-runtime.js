(function () {
  "use strict";
  const AS = window.AS;
  if (!AS) return;
  const esc = AS.esc, icon = AS.icon;
  const LOGS = ["info", "verbose", "debug", "warning", "error"];
  const TXT = {
    zh: {
      heading: "Runtime Settings", loading: "正在读取运行时设置…", loadFailed: "读取运行时设置失败：{error}", retry: "重试",
      protocol: "使用 Aila 引擎协议", protocolDesc: "启用 Aila 原生引擎管理协议，让 Aila Studio 启动、停止和管理已配置的 Aila 引擎。",
      log: "Aila 引擎日志级别", logDesc: "控制 Aila 引擎写入日志的详细程度，重新加载模型后生效。", logNeedsProtocol: "启用 Aila 引擎协议后可配置。",
      info: "Info（默认）", verbose: "Verbose", debug: "Debug", warning: "Warning", error: "Error",
      channel: "Aila 引擎更新通道", channelDesc: "选择 Aila 引擎与官方运行时扩展包的更新通道。", stable: "稳定版", beta: "预发布版（Beta）",
      auto: "自动更新选中的 Aila 引擎", autoDesc: "检查更新时自动下载、校验并切换官方新版本；正在使用的模型不会被打断。",
      saving: "正在保存运行时设置…", errorPrefix: "保存失败：{error}",
      logSaved: "引擎日志级别已保存，重新加载模型后生效", protocolOn: "已启用 Aila 引擎协议", protocolOff: "已停用 Aila 引擎协议；当前仅保留外部引擎连接", channelSaved: "Aila 引擎更新通道已保存", autoOn: "已开启 Aila 引擎自动更新", autoOff: "已关闭 Aila 引擎自动更新"
    },
    en: {
      heading: "Runtime Settings", loading: "Reading runtime settings…", loadFailed: "Could not read runtime settings: {error}", retry: "Retry",
      protocol: "Use Aila Engine Protocol", protocolDesc: "Enable Aila’s native engine management protocol so Aila Studio can start, stop and manage the configured Aila engine.",
      log: "Aila Engine Log Level", logDesc: "Controls how much detail Aila engines write to their logs. Applies after loading or reloading a model.", logNeedsProtocol: "Enable the Aila Engine Protocol to configure this.",
      info: "Info (default)", verbose: "Verbose", debug: "Debug", warning: "Warning", error: "Error",
      channel: "Aila Extension Update Channel", channelDesc: "Update channel for the Aila engine and official runtime extension packages.", stable: "Stable", beta: "Pre-release (Beta)",
      auto: "Auto-update the selected Aila Engine", autoDesc: "Downloads, verifies and selects official updates during update checks without interrupting the model currently in use.",
      saving: "Saving runtime settings…", errorPrefix: "Could not save: {error}",
      logSaved: "Engine log level saved. Reload the model to apply it.", protocolOn: "Aila Engine Protocol enabled", protocolOff: "Aila Engine Protocol disabled; external engine connections only", channelSaved: "Aila engine update channel saved", autoOn: "Automatic Aila engine updates enabled", autoOff: "Automatic Aila engine updates disabled"
    }
  };
  function lang() { return String((AS.i18n && AS.i18n.getLocale && AS.i18n.getLocale()) || "zh-CN").toLowerCase().indexOf("en") === 0 ? "en" : "zh"; }
  function L(key, params) { let s = (TXT[lang()] && TXT[lang()][key]) || TXT.zh[key] || key; if (params) Object.keys(params).forEach(function (k) { s = s.split("{" + k + "}").join(String(params[k])); }); return s; }
  const ui = { data: null, loading: false, error: "", at: 0, busy: null };
  function repaint() { if (window.AilaSettingsApp && window.AilaSettingsApp.page() === "developer") AS.paintSettings(true); }
  function heading() { return "<h3 class='ref-set-grouptitle dev-rt-heading'>" + esc(L("heading")) + "</h3>"; }
  function toggle(field, checked, label, disabled) { return "<label class='switch ref-switch dev-rt-switch'><input type='checkbox' data-dev-runtime-field='" + field + "'" + (checked ? " checked" : "") + (disabled ? " disabled" : "") + " aria-label='" + esc(label) + "'><span></span></label>"; }
  function select(field, value, options, label, disabled, title) {
    return "<div class='dev-rt-selectwrap'" + (title ? " title='" + esc(title) + "'" : "") + "><select class='dev-rt-select' data-ui-enhanced='1' data-dev-runtime-field='" + field + "' aria-label='" + esc(label) + "'" + (disabled ? " disabled aria-disabled='true'" : "") + ">" + options.map(function (o) { return "<option value='" + esc(o[0]) + "'" + (String(value) === String(o[0]) ? " selected" : "") + ">" + esc(o[1]) + "</option>"; }).join("") + "</select>" + icon("chevrondown", "sm") + "</div>";
  }
  function row(title, desc, control, extraClass) { return "<div class='dev-rt-row" + (extraClass ? " " + extraClass : "") + "'><div class='dev-rt-copy'><div class='dev-rt-title'>" + title + "</div><div class='dev-rt-desc'>" + desc + "</div></div><div class='dev-rt-control'>" + control + "</div></div>"; }
  function render() {
    if (!ui.data) {
      const body = ui.error ? "<div class='dev-rt-state bad' role='alert'>" + icon("alert", "sm") + "<span>" + esc(L("loadFailed", { error: ui.error })) + "</span><button type='button' class='ref-btn' data-dev-runtime-retry>" + esc(L("retry")) + "</button></div>" : "<div class='dev-rt-state' role='status' aria-live='polite'>" + icon("refresh", "sm spin") + "<span>" + esc(L("loading")) + "</span></div>";
      return "<section class='ref-set-group dev-rt-group' data-dev-runtime>" + heading() + "<div class='ref-set-card dev-rt-card'>" + body + "</div></section>";
    }
    const cfg = ui.data.config || {};
    const nativeOn = cfg.native_protocol !== false;
    const state = ui.data.engine || {};
    const logOptions = LOGS.map(function (v) { return [v, L(v)]; });
    const channelOptions = [["stable", L("stable")], ["beta", L("beta")]];
    const feedback = ui.error ? "<div class='dev-rt-feedback bad' role='alert'>" + icon("alert", "sm") + "<span>" + esc(L("errorPrefix", { error: ui.error })) + "</span></div>" : (ui.busy ? "<div class='dev-rt-feedback' role='status'>" + icon("refresh", "sm spin") + "<span>" + esc(L("saving")) + "</span></div>" : "");
    const logDesc = esc(L("logDesc")) + (nativeOn ? "" : " <span class='dev-rt-requires'>" + esc(L("logNeedsProtocol")) + "</span>");
    return "<section class='ref-set-group dev-rt-group' data-dev-runtime data-native='" + (nativeOn ? "on" : "off") + "' data-engine='" + esc(state.state || state.status || "unknown") + "'>" + heading() +
      "<div class='ref-set-card dev-rt-card' aria-busy='" + (ui.busy ? "true" : "false") + "'>" +
        row(esc(L("protocol")), esc(L("protocolDesc")), toggle("native_protocol", nativeOn, L("protocol"), false)) +
        row(esc(L("log")), logDesc, select("log_level", cfg.log_level || "info", logOptions, L("log"), !nativeOn, nativeOn ? "" : L("logNeedsProtocol")), nativeOn ? "" : "is-dependency-disabled") +
        row(esc(L("channel")), esc(L("channelDesc")), select("channel", cfg.channel || "stable", channelOptions, L("channel"), false, "")) +
        row(esc(L("auto")), esc(L("autoDesc")), toggle("auto_update", !!cfg.auto_update, L("auto"), false)) +
      "</div>" + feedback + "</section>";
  }
  async function load() {
    if (ui.loading) return; ui.loading = true;
    try { const data = await AS.api("/api/runtime", { timeout: 60000 }); ui.data = data; ui.error = ""; ui.at = Date.now(); }
    catch (error) { ui.error = (error && error.message) || String(error); }
    finally { ui.loading = false; repaint(); }
  }
  function savedMessage(field, value) {
    if (field === "native_protocol") return L(value ? "protocolOn" : "protocolOff");
    if (field === "log_level") return L("logSaved");
    if (field === "channel") return L("channelSaved");
    if (field === "auto_update") return L(value ? "autoOn" : "autoOff");
    return L("heading");
  }
  async function save(field, value, el) {
    if (ui.busy || !ui.data) return;
    ui.busy = field; ui.error = "";
    const panel = el && el.closest ? el.closest("[data-dev-runtime]") : null;
    if (panel) { panel.setAttribute("aria-busy", "true"); panel.querySelectorAll("input,select,button").forEach(function (x) { x.disabled = true; }); }
    const body = {}; body[field] = value;
    try {
      const data = await AS.api("/api/runtime/preferences", { method: "POST", body: body, timeout: 20000 });
      ui.data = data; ui.at = Date.now(); ui.error = ""; AS.toast(savedMessage(field, value), "ok");
    } catch (error) { ui.error = (error && error.message) || String(error); AS.toast(L("errorPrefix", { error: ui.error }), "error"); }
    finally { ui.busy = null; repaint(); }
  }
  function bind(root) {
    if (!root) return;
    const el = root.querySelector("[data-dev-runtime]"); if (!el) return;
    el.onchange = function (event) {
      const field = event.target && event.target.getAttribute("data-dev-runtime-field"); if (!field) return;
      const value = event.target.type === "checkbox" ? !!event.target.checked : event.target.value;
      save(field, value, event.target);
    };
    el.onclick = function (event) { if (event.target.closest && event.target.closest("[data-dev-runtime-retry]")) { ui.error = ""; ui.data = null; repaint(); } };
    if (!ui.data) { load(); return; }
    if (!ui.loading && Date.now() - ui.at > 8000) load();
  }
  window.AilaDeveloperRuntime = { render: render, bind: bind, state: ui, fields: LOGS };
})();