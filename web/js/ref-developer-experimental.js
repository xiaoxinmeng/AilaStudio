(function () {
  "use strict";
  const AS = window.AS;
  if (!AS) return;
  const esc = AS.esc, icon = AS.icon;
  const TXT = {
    zh: {
      heading: "Experimental Settings",
      debugTitle: "在聊天中显示调试信息块",
      resourceTitle: "Show Resource Consumption Widget",
      resourceDesc: "Display CPU/RAM usage in the app sidebar footer",
      presetTitle: "在预设中启用模型加载配置支持",
      presetHint: "允许预设保存并恢复 Aila 的真实模型加载设置。此功能仍为实验性。",
      reasoningTitle: "在API响应中区分 <code>reasoning_content</code> 和 <code>content</code>（如适用）",
      reasoningAria: "在 API 响应中区分 reasoning_content 和 content",
      reasoningDesc: "该设置仅适用于像 DeepSeek R1 及其蒸馏模型等输出带有 &lt;think&gt; 和 &lt;/think&gt; 标记的推理模型。",
      on: "已开启 API 推理内容与正文分离，后续请求立即生效",
      off: "已关闭 API 推理内容与正文分离，内容保持原始格式",
      failed: "保存失败：{error}",
      readFailed: "读取实验设置失败：{error}", wait: "正在读取实验设置…", retry: "重试"
    },
    en: {
      heading: "Experimental Settings",
      debugTitle: "Show debug info blocks in chat",
      resourceTitle: "Show Resource Consumption Widget",
      resourceDesc: "Display CPU/RAM usage in the app sidebar footer",
      presetTitle: "Enable model load configuration support in presets",
      presetHint: "Allow presets to save and restore real Aila model load configuration. This feature is experimental.",
      reasoningTitle: "When applicable, separate <code>reasoning_content</code> and <code>content</code> in API responses",
      reasoningAria: "Separate reasoning_content and content in API responses when applicable",
      reasoningDesc: "This applies to reasoning models such as DeepSeek R1 and its distilled variants that emit chain-of-thought between &lt;think&gt; and &lt;/think&gt; tags.",
      on: "API reasoning separation enabled for subsequent requests",
      off: "API reasoning separation disabled; content keeps its original form",
      failed: "Could not save: {error}",
      readFailed: "Could not read experimental settings: {error}", wait: "Reading experimental settings…", retry: "Retry"
    }
  };
  const ui = { value: null, loading: false, error: "", errorKind: "", failedWanted: null, at: 0, busy: false };
  function lang() { return String((AS.i18n && AS.i18n.getLocale && AS.i18n.getLocale()) || "zh-CN").toLowerCase().indexOf("en") === 0 ? "en" : "zh"; }
  function L(key, params) { let s = TXT[lang()][key] || TXT.zh[key] || key; if (params) Object.keys(params).forEach(function (k) { s = s.split("{" + k + "}").join(String(params[k])); }); return s; }
  function repaint() { if (window.AilaSettingsApp && window.AilaSettingsApp.page() === "developer") AS.paintSettings(true); }
  function switchHTML(attrs, checked, label, disabled) { return "<label class='switch ref-switch dev-rt-switch'><input type='checkbox' " + attrs + (checked ? " checked" : "") + (disabled ? " disabled aria-disabled='true'" : "") + " aria-label='" + esc(label) + "'><span></span></label>"; }
  function row(title, desc, control, extra) { return "<div class='dev-rt-row" + (extra ? " " + extra : "") + "'><div class='dev-rt-copy'><div class='dev-rt-title'>" + title + "</div>" + (desc ? "<div class='dev-rt-desc'>" + desc + "</div>" : "") + "</div><div class='dev-rt-control'>" + control + "</div></div>"; }
  function render() {
    const prefs = AS.state.prefs;
    const known = typeof ui.value === "boolean";
    const debug = switchHTML("data-pref='showDebugBlocks'", prefs.showDebugBlocks !== false, L("debugTitle"), false);
    const resource = switchHTML("data-pref='showResourceWidget'", prefs.showResourceWidget !== false, L("resourceTitle"), false);
    const preset = switchHTML("data-pref='presetLoadConfigs'", prefs.presetLoadConfigs === true, L("presetTitle"), false);
    const reasoning = switchHTML("data-dev-exp-reasoning", known && ui.value === true, L("reasoningAria"), !known || ui.busy);
    const feedback = ui.error ? "<div class='dev-rt-feedback bad' role='alert'>" + icon("alert", "sm") + "<span>" + esc(L(ui.errorKind === "save" ? "failed" : "readFailed", { error: ui.error })) + "</span><button type='button' class='ref-btn' data-dev-exp-retry>" + esc(L("retry")) + "</button></div>" : (!known ? "<div class='dev-exp-feedback' role='status'>" + icon("refresh", "sm spin") + "<span>" + esc(L("wait")) + "</span></div>" : "");
    return "<section class='ref-set-group dev-rt-group dev-exp-group' data-dev-exp>" +
      "<h3 class='ref-set-grouptitle dev-rt-heading'>" + esc(L("heading")) + "</h3>" +
      "<div class='ref-set-card dev-rt-card'>" +
        row(esc(L("debugTitle")), "", debug) +
        row(esc(L("resourceTitle")), esc(L("resourceDesc")), resource) +
        row(esc(L("presetTitle")) + " <span class='dev-exp-q' title='" + esc(L("presetHint")) + "' aria-label='" + esc(L("presetHint")) + "'>?</span>", "", preset) +
        row(L("reasoningTitle"), L("reasoningDesc"), reasoning) +
      "</div>" + feedback + "</section>";
  }
  async function load() {
    if (ui.loading) return;
    ui.loading = true;
    try {
      const result = await AS.api("/api/settings", { timeout: 20000 });
      const value = result && result.settings && result.settings.separate_reasoning_content;
      if (typeof value !== "boolean") throw new Error("backend setting unavailable");
      ui.value = value; ui.error = ""; ui.errorKind = ""; ui.failedWanted = null; ui.at = Date.now();
    } catch (error) { ui.error = (error && error.message) || String(error); ui.errorKind = "read"; ui.failedWanted = null; ui.value = null; }
    finally { ui.loading = false; repaint(); }
  }
  async function save(input, forcedWanted) {
    if (ui.busy || typeof ui.value !== "boolean") return;
    const wanted = typeof forcedWanted === "boolean" ? forcedWanted : !!input.checked;
    ui.busy = true; ui.error = ""; ui.errorKind = ""; ui.failedWanted = null;
    if (input && input.disabled !== undefined) input.disabled = true;
    try {
      const result = await AS.api("/api/settings", { method: "PUT", body: { separate_reasoning_content: wanted }, timeout: 20000 });
      const saved = result && result.settings && result.settings.separate_reasoning_content;
      if (typeof saved !== "boolean") throw new Error("backend did not confirm the setting");
      ui.value = saved; ui.error = ""; ui.errorKind = ""; ui.failedWanted = null; ui.at = Date.now(); AS.toast(L(saved ? "on" : "off"), "ok", 3000);
    } catch (error) {
      const message = (error && error.message) || String(error);
      if (input && input.type === "checkbox") input.checked = ui.value;
      ui.error = message; ui.errorKind = "save"; ui.failedWanted = wanted;
      AS.toast(L("failed", { error: message }), "error", 4200);
    } finally { ui.busy = false; repaint(); }
  }
  function bind(root) {
    const el = root && root.querySelector ? root.querySelector("[data-dev-exp]") : null;
    if (!el) return;
    el.addEventListener("change", function (event) {
      const target = event.target;
      if (target && target.matches && target.matches("[data-dev-exp-reasoning]")) save(target);
    });
    el.addEventListener("click", function (event) {
      if (event.target.closest && event.target.closest("[data-dev-exp-retry]")) {
        const retrySave = ui.errorKind === "save" && typeof ui.failedWanted === "boolean" && typeof ui.value === "boolean";
        const wanted = ui.failedWanted;
        ui.error = ""; ui.errorKind = ""; ui.failedWanted = null;
        if (retrySave) save(null, wanted);
        else { ui.value = null; ui.at = 0; load(); }
      }
    });
    // A failed read leaves ui.error set; do not auto-retry inside repaint()/bind(),
    // otherwise repeat failures spin an endless GET/repaint loop.
    if (!ui.loading && !ui.error && (ui.value === null || Date.now() - ui.at > 8000)) load();
  }
  window.AilaDeveloperExperimental = { render: render, bind: bind, state: ui };
})();
