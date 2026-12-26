(function () {
  "use strict";
  const AS = window.AS;
  const NS = window.AilaRefSettingsSystem;
  if (!AS || !NS || !NS.pages) return;
  const esc = AS.esc, icon = AS.icon;
  const TXT = {
    zh: {
      title: "运行时", sectionSelect: "运行时选择", format: "格式", formatAria: "运行时格式", engine: "引擎", selectAria: "选择当前 Aila 引擎",
      placeholder: "尚未配置 Aila 引擎", configureOption: "配置本机已有的引擎…",
      autoUpdate: "自动更新选中的 Aila 引擎", autoHint: "开启后，检查到官方新版本会自动下载、校验并切换。",
      channelTitle: "运行时更新通道", check: "检查更新", checking: "正在检查…", stable: "稳定版", beta: "预发布版",
      engines: "引擎与框架", search: "搜索 Aila 引擎版本…", compatibleOnly: "仅兼容版本", allVersions: "全部版本", allTypes: "全部类型", typeInstalled: "已安装", typeAvailable: "可下载",
      loadingTitle: "正在读取运行时…", loadingSub: "发现官方引擎与已安装版本", loadFailed: "读取运行时失败", retry: "重试", refresh: "刷新",
      notConfiguredHint: "还没有配置推理引擎。可以配置本机已有的 AilaServer.exe，或直接从下方下载官方版本。", configureEngine: "配置引擎", configureTitle: "配置 Aila 引擎",
      enginePath: "引擎可执行文件", enginePathHelp: "填写官方 Windows 运行时中的 AilaServer.exe 完整路径。", modelDir: "模型目录（可选）", modelHelp: "包含 config.json 与模型权重；配置后即可在服务页加载模型。", draftDir: "DFlash 2 草稿模型目录（可选）", draftHelp: "包含 config.json 与 model.safetensors；未配置时引擎不启用草稿模型。", port: "引擎端口", portHelp: "仅监听回环地址 127.0.0.1；修改后下次启动生效。", cancel: "取消", save: "验证并保存", saving: "正在验证配置…",
      configSaved: "引擎配置已保存，Aila Studio 将以受管模式启动它", configRequired: "请填写 AilaServer.exe 的完整路径",
      engineTitle: "Aila 引擎（{platform}）", subtitle: "原生 OpenAI 兼容推理引擎 · Intel Arc · NF4 / BF16",
      latest: "最新版", active: "当前使用", installed: "已安装", prerelease: "预发布", version: "v{version}", custom: "本地版本",
      running: "运行中 · 就绪", loading: "正在加载模型…", stopped: "已停止", failed: "启动异常",
      current: "当前使用", use: "使用", update: "更新", download: "下载", retryDownload: "重试", incompatible: "不兼容此设备",
      notes: "v{version} · 发布说明", notesTitle: "Aila v{version} 发布说明", notesEmpty: "此版本没有附带发布说明。", officialRelease: "在 GitHub 查看 Release", done: "完成",
      downloadStarted: "已开始下载 Aila v{version}", downloadInstalled: "Aila v{version} 已安装并设为当前引擎", downloadFailed: "Aila v{version} 下载失败：{error}", downloadCancelled: "已取消下载 Aila v{version}",
      cancelling: "正在取消下载…", jobQueued: "排队中", jobDownloading: "下载中", jobVerify: "校验 SHA-256", jobExtract: "正在解压安装", cancelAria: "取消下载",
      checkedLatest: "更新目录已刷新，当前版本 {version} 已是最新", checkedNew: "发现新版本 Aila v{version}", checkedNone: "更新目录已刷新", checkFailed: "检查更新失败：{error}",
      autoOn: "已开启自动更新", autoOff: "已关闭自动更新", prefFailed: "保存选项失败：{error}", selected: "已切换到 Aila v{version}", selectFailed: "切换引擎失败：{error}",
      noMatches: "没有匹配的 Aila 引擎版本", noMatchesHint: "清除搜索词或筛选条件后再试。", resetFilters: "清除筛选", catalogEmpty: "暂时没有可列出的官方版本", catalogEmptyHint: "检查网络后重试；也可以直接配置本机已有引擎。",
      checkedAt: "上次检查：{time}", never: "尚未检查", source: "官方发布源", noSize: "官方 Windows x64 引擎包", size: "约 {size}", localOnlySub: "本机已配置的引擎，不在当前官方更新目录中。",
      menuNotes: "查看发布说明", menuReveal: "打开安装目录", menuUse: "使用此版本", menuCopySha: "复制 SHA-256", menuCopyPath: "复制引擎路径", menuGithub: "在 GitHub 查看", copied: "已复制到剪贴板", revealFailed: "打开目录失败：{error}",
      autoNote: "自动更新在应用检查更新时执行；关闭后仍可手动下载。",
      configSub: "指定本机已有的 AilaServer.exe、模型目录与可选草稿模型。保存后由 Aila Studio 管理启动和停止。"
    },
    en: {
      title: "Runtime", sectionSelect: "Runtime Selection", format: "Format", formatAria: "Runtime format", engine: "Engine", selectAria: "Select the current Aila engine",
      placeholder: "No Aila engine configured", configureOption: "Configure an existing engine…",
      autoUpdate: "Automatically update the selected Aila engine", autoHint: "When enabled, official updates are downloaded, verified and selected during update checks.",
      channelTitle: "Runtime updates channel", check: "Check for updates", checking: "Checking…", stable: "Stable", beta: "Pre-release",
      engines: "Engines & Frameworks", search: "Search Aila engine versions…", compatibleOnly: "Compatible only", allVersions: "All versions", allTypes: "All types", typeInstalled: "Installed", typeAvailable: "Available",
      loadingTitle: "Reading runtime…", loadingSub: "Discovering official and installed engines", loadFailed: "Could not read runtime", retry: "Retry", refresh: "Refresh",
      notConfiguredHint: "No inference engine is configured yet. Configure an existing AilaServer.exe or download an official release below.", configureEngine: "Configure engine", configureTitle: "Configure Aila engine",
      enginePath: "Engine executable", enginePathHelp: "Full path to AilaServer.exe from the official Windows runtime.", modelDir: "Model directory (optional)", modelHelp: "Contains config.json and model weights; configure it to load a model from Server.", draftDir: "DFlash 2 draft model directory (optional)", draftHelp: "Contains config.json and model.safetensors; leave empty to run without a drafter.", port: "Engine port", portHelp: "Binds to loopback 127.0.0.1 only. Changes apply on next start.", cancel: "Cancel", save: "Validate and save", saving: "Validating…",
      configSaved: "Engine configuration saved. Aila Studio will manage this engine.", configRequired: "Enter the full path to AilaServer.exe",
      engineTitle: "Aila Engine ({platform})", subtitle: "Native OpenAI-compatible inference · Intel Arc · NF4 / BF16",
      latest: "Latest", active: "In use", installed: "Installed", prerelease: "Pre-release", version: "v{version}", custom: "Local build",
      running: "Running · Ready", loading: "Loading model…", stopped: "Stopped", failed: "Start failed",
      current: "In use", use: "Use", update: "Update", download: "Download", retryDownload: "Retry", incompatible: "Incompatible device",
      notes: "v{version} · Release notes", notesTitle: "Aila v{version} release notes", notesEmpty: "This release has no notes.", officialRelease: "View release on GitHub", done: "Done",
      downloadStarted: "Downloading Aila v{version}", downloadInstalled: "Aila v{version} installed and selected", downloadFailed: "Aila v{version} download failed: {error}", downloadCancelled: "Cancelled Aila v{version}",
      cancelling: "Cancelling download…", jobQueued: "Queued", jobDownloading: "Downloading", jobVerify: "Verifying SHA-256", jobExtract: "Extracting and installing", cancelAria: "Cancel download",
      checkedLatest: "Release catalog refreshed; v{version} is already current", checkedNew: "New Aila v{version} is available", checkedNone: "Release catalog refreshed", checkFailed: "Update check failed: {error}",
      autoOn: "Automatic updates enabled", autoOff: "Automatic updates disabled", prefFailed: "Could not save preference: {error}", selected: "Switched to Aila v{version}", selectFailed: "Could not switch engines: {error}",
      noMatches: "No matching Aila engine versions", noMatchesHint: "Clear the search or filters and try again.", resetFilters: "Clear filters", catalogEmpty: "No official versions to list yet", catalogEmptyHint: "Check the network and retry, or configure an existing engine.",
      checkedAt: "Last checked: {time}", never: "Not checked yet", source: "Official release source", noSize: "Official Windows x64 engine package", size: "about {size}", localOnlySub: "Engine configured locally; not in the current official catalog.",
      menuNotes: "View release notes", menuReveal: "Open install folder", menuUse: "Use this version", menuCopySha: "Copy SHA-256", menuCopyPath: "Copy engine path", menuGithub: "View on GitHub", copied: "Copied to clipboard", revealFailed: "Could not open folder: {error}",
      autoNote: "Automatic updates run during update checks; manual downloads remain available when disabled.",
      configSub: "Point to an existing local AilaServer.exe, model directory and optional draft model. Aila Studio will manage starting and stopping it."
    }
  };
  function locale() { return String((AS.i18n && AS.i18n.getLocale && AS.i18n.getLocale()) || "zh-CN").toLowerCase().indexOf("en") === 0 ? "en" : "zh"; }
  function L(key, params) { let text = (TXT[locale()] && TXT[locale()][key]) || TXT.zh[key] || key; if (params) Object.keys(params).forEach(function (name) { text = text.split("{" + name + "}").join(String(params[name])); }); return text; }
  const ACTIVE = ["queued", "downloading", "verifying", "extracting"];
  const ui = { data: null, loading: false, error: "", at: 0, search: "", compatibleOnly: true, type: "all", dialog: null, dialogBusy: false, checkBusy: false, previousJobs: {} };
  let pollTimer = null;
  let dialogRoot = null;
  function toast(message, tone) { if (typeof AS.toast === "function") AS.toast(message, tone || "ok"); }
  function repaint() { if (window.AilaSettingsApp && window.AilaSettingsApp.page() === "runtime") AS.paintSettings(true); }
  function jobFor(data, version) { return ((data && data.jobs) || []).find(function (j) { return j.version === version; }); }
  function allRows(data) {
    const rows = ((data && data.releases) || []).map(function (r) { return Object.assign({}, r); });
    ((data && data.installed) || []).forEach(function (inst) {
      if (!rows.some(function (r) { return r.version === inst.version; })) rows.push({ version: inst.version, tag: inst.version, name: "Aila " + inst.version, prerelease: false, published_at: "", html_url: "", notes: "", asset: null, latest: false, localOnly: true, installed: true, active: !!inst.configured, installed_path: inst.path });
    });
    rows.forEach(function (r) { r.job = jobFor(data, r.version) || r.job; });
    return rows.sort(function (a, b) { return versionParts(b.version).reduce(function (d, x, i) { return d || (x - versionParts(a.version)[i]); }, 0); });
  }
  function versionParts(v) { const out = []; String(v || "").split(/[^0-9]+/).filter(Boolean).slice(0, 3).forEach(function (x) { out.push(Number(x) || 0); }); while (out.length < 3) out.push(0); return out; }
  function isCompatible(data, row) { return !!(data && data.platform && data.platform.compatible && row.asset && row.asset.url); }
  function visibleRows(data) {
    const channel = data.config.channel || "stable";
    return allRows(data).filter(function (r) {
      if (channel === "stable" && r.prerelease && !r.localOnly) return false;
      if (ui.compatibleOnly && !isCompatible(data, r)) return false;
      if (ui.type === "installed" && !r.installed) return false;
      if (ui.type === "available" && r.installed && !r.update_available) return false;
      const q = ui.search.trim().toLowerCase();
      if (!q) return true;
      return [r.version, r.tag, r.name, r.asset && r.asset.name || ""].join(" ").toLowerCase().indexOf(q) >= 0;
    });
  }
  function fmtTime(ts) { if (!ts) return L("never"); try { return new Date(Number(ts) * 1000).toLocaleString(locale() === "en" ? "en-US" : "zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }); } catch (_) { return L("never"); } }
  function fmtBytes(n) { if (typeof AS.bytes === "function") return AS.bytes(Number(n) || 0); const v = Number(n) || 0; if (v > 1073741824) return (v / 1073741824).toFixed(2) + " GB"; return (v / 1048576).toFixed(1) + " MB"; }
  function statusPill(data, row) {
    if (!row.active) return "";
    const e = data.engine || {};
    let tone = "", label = L("stopped");
    if (e.ready) { tone = "ok"; label = L("running"); }
    else if (e.state === "loading" || e.status === "loading") { tone = "warn"; label = L("loading"); }
    else if (e.state === "error" || e.status === "error") { tone = "bad"; label = L("failed"); }
    return "<span class='rtui-state " + tone + "'><i></i>" + esc(label) + "</span>";
  }
  function jobHTML(job) {
    const status = job.status, version = esc(job.version);
    const labels = { queued: L("jobQueued"), downloading: L("jobDownloading"), verifying: L("jobVerify"), extracting: L("jobExtract") };
    const pct = status === "downloading" ? Math.max(0, Math.min(100, Number(job.percent) || 0)) : (status === "verifying" || status === "extracting" ? 100 : 0);
    const detail = status === "downloading" ? "<span>" + esc(fmtBytes(job.bytes || 0)) + (job.total ? " / " + esc(fmtBytes(job.total)) : "") + "</span>" : "<span>" + esc(status === "queued" ? "" : "SHA-256") + "</span>";
    return "<div class='rtui-job' role='status' aria-live='polite'><div class='rtui-job-top'><span>" + esc((labels[status] || status) + (status === "downloading" ? " " + pct + "%" : "…")) + "</span>" + detail + "</div><div class='rtui-progress' role='progressbar' aria-valuemin='0' aria-valuemax='100' aria-valuenow='" + pct + "'><i style='width:" + pct + "%'></i></div></div><button type='button' class='rtui-cancel' data-rtui-cancel='" + version + "' title='" + esc(L("cancelAria")) + "' aria-label='" + esc(L("cancelAria")) + "'>" + icon("x", "sm") + "</button>";
  }
  function rowActions(data, row) {
    const job = row.job;
    if (job && ACTIVE.indexOf(job.status) >= 0) return jobHTML(job);
    if (row.installed) {
      if (row.active) return "<span class='rtui-current-ok'>" + icon("check", "sm") + "<span>" + esc(L("current")) + "</span></span>";
      return "<button type='button' class='rtui-btn sm' data-rtui-select='" + esc(row.version) + "'>" + esc(L("use")) + "</button>";
    }
    if (!isCompatible(data, row)) return "<span class='rtui-incompatible'>" + icon("alert", "sm") + "<span>" + esc(L("incompatible")) + "</span></span>";
    if (job && job.status === "error") return "<button type='button' class='rtui-btn primary sm' data-rtui-download='" + esc(row.version) + "'>" + esc(L("retryDownload")) + "</button>";
    return "<button type='button' class='rtui-btn primary sm' data-rtui-download='" + esc(row.version) + "'>" + esc(row.update_available ? L("update") : L("download")) + "</button>";
  }
  function rowHTML(data, row) {
    const job = row.job;
    const versionLabel = row.version === "custom" ? L("custom") : L("version", { version: row.version });
    const badges = [];
    if (row.latest) badges.push("<span class='rtui-pill accent'>" + esc(L("latest")) + "</span>");
    if (row.prerelease) badges.push("<span class='rtui-pill'>" + esc(L("prerelease")) + "</span>");
    if (row.installed && !row.active) badges.push("<span class='rtui-pill'>" + esc(L("installed")) + "</span>");
    const subtitle = row.localOnly ? L("localOnlySub") : L("subtitle");
    const error = job && job.status === "error" ? "<div class='rtui-row-error' role='alert'>" + icon("alert", "sm") + "<span>" + esc(job.error || "") + "</span></div>" : "";
    const notes = row.notes || row.html_url ? "<button type='button' class='rtui-notes' data-rtui-notes='" + esc(row.version) + "'>" + esc(L("notes", { version: row.version })) + icon("chevronright", "sm") + "</button>" : "";
    return "<div class='rtui-row" + (row.active ? " is-active" : "") + (!isCompatible(data, row) ? " is-incompatible" : "") + "' data-rtui-row='" + esc(row.version) + "'>" +
      "<span class='rtui-row-icon'>" + icon(row.localOnly ? "server" : "zap") + "</span>" +
      "<div class='rtui-row-main'><div class='rtui-row-title'><span class='rtui-name'>" + esc(L("engineTitle", { platform: (data.platform && data.platform.label) || "Windows x64" })) + "</span><span class='rtui-ver'>" + esc(versionLabel) + "</span>" + badges.join("") + statusPill(data, row) + "</div>" +
      "<div class='rtui-row-sub'>" + esc(subtitle) + "</div>" + notes + error + "</div>" +
      "<div class='rtui-row-tail'><div class='rtui-row-actions' data-rtui-actions>" + rowActions(data, row) + "</div><button type='button' class='rtui-kebab' data-rtui-menu='" + esc(row.version) + "' aria-label='" + esc(L("configureEngine")) + "' aria-haspopup='menu' title='更多操作'>" + icon("more", "sm") + "</button></div></div>";
  }
  function listInnerHTML(data) {
    const rows = visibleRows(data);
    if (rows.length) return rows.map(function (row) { return rowHTML(data, row); }).join("");
    const catalogEmpty = !(data.releases || []).length;
    return "<div class='rtui-empty'>" + icon(catalogEmpty ? "alert" : "search") + "<strong>" + esc(L(catalogEmpty ? "catalogEmpty" : "noMatches")) + "</strong><span>" + esc(L(catalogEmpty ? "catalogEmptyHint" : "noMatchesHint")) + "</span><button type='button' class='rtui-btn sm' data-rtui-reset>" + esc(L("resetFilters")) + "</button></div>";
  }
  function renderContent(data) {
    const cfg = data.config || {}, installed = data.installed || [], engine = data.engine || {};
    const activePath = cfg.engine_exe || "";
    const options = installed.length ? installed.map(function (inst) { const value = inst.version === "custom" ? L("custom") : "v" + inst.version; return "<option value='" + esc(inst.path) + "'" + (inst.configured ? " selected" : "") + ">" + esc("Aila 引擎 · " + value + "（" + ((data.platform && data.platform.label) || "Windows x64") + "）") + "</option>"; }).join("") : "<option value=''>" + esc(L("placeholder")) + "</option>";
    const activeInst = installed.find(function (x) { return x.path === activePath; });
    const selectValue = activeInst ? activeInst.path : "";
    const channel = cfg.channel === "beta" ? "beta" : "stable";
    const catalog = data.catalog || {};
    const errorStrip = catalog.error ? "<div class='rtui-inline-alert' role='alert'>" + icon("alert", "sm") + "<span>" + esc(catalog.error) + "</span></div>" : "";
    const nudge = !activePath ? "<div class='rtui-nudge'>" + icon("info", "sm") + "<span>" + esc(L("notConfiguredHint")) + "</span><button type='button' class='rtui-btn sm' data-rtui-open-config>" + esc(L("configureEngine")) + "</button></div>" : "";
    const rows = visibleRows(data);
    const footer = "<div class='rtui-foot'><span>" + esc(L("checkedAt", { time: fmtTime(catalog.checked_at) })) + "</span><a href='https://github.com/Blackwood416/Aila/releases' target='_blank' rel='noopener noreferrer'>" + esc(L("source")) + " · Blackwood416/Aila " + icon("external", "sm") + "</a></div>";
    return "<h2 class='rtui-title'>" + esc(L("title")) + "</h2>" +
      "<section class='rtui-section'><h3 class='rtui-heading'>" + esc(L("sectionSelect")) + "</h3>" +
        "<div class='rtui-panel'><div class='rtui-panel-row'><div class='rtui-format-group'><label class='rtui-label' for='rtuiFormat'>" + esc(L("format")) + "</label><div class='rtui-select rtui-format-select'><select id='rtuiFormat' data-ui-enhanced='1' aria-label='" + esc(L("formatAria")) + "'><option value='gguf'>GGUF</option></select>" + icon("chevrondown", "sm") + "</div></div><div class='rtui-select rtui-engine-select'><select id='rtuiEngine' data-ui-enhanced='1' aria-label='" + esc(L("selectAria")) + "' " + (ui.checkBusy ? "disabled" : "") + ">" + options + "<option value='__configure__'>" + esc(L("configureOption")) + "</option></select>" + icon("chevrondown", "sm") + "</div></div>" +
        "<div class='rtui-panel-row'><div class='rtui-label-group'><label class='rtui-label' for='rtuiAutoUpdate'>" + esc(L("autoUpdate")) + "</label><span class='rtui-help-inline'>" + esc(L("autoHint")) + "</span></div><button type='button' id='rtuiAutoUpdate' class='rtui-switch" + (cfg.auto_update ? " is-on" : "") + "' role='switch' aria-checked='" + (cfg.auto_update ? "true" : "false") + "' aria-label='" + esc(L("autoUpdate")) + "'><span></span></button></div></div>" + nudge + errorStrip + "</section>" +
      "<section class='rtui-section rtui-channel'><h3 class='rtui-heading'>" + esc(L("channelTitle")) + "</h3><div class='rtui-channel-actions'><button type='button' class='rtui-btn' id='rtuiCheck'" + (ui.checkBusy ? " disabled" : "") + ">" + icon("refresh", "sm" + (ui.checkBusy ? " spin" : "")) + "<span>" + esc(ui.checkBusy ? L("checking") : L("check")) + "</span></button><div class='rtui-select rtui-channel-select'><select id='rtuiChannel' data-ui-enhanced='1' aria-label='" + esc(L("channelTitle")) + "'><option value='stable'" + (channel === "stable" ? " selected" : "") + ">" + esc(L("stable")) + "</option><option value='beta'" + (channel === "beta" ? " selected" : "") + ">" + esc(L("beta")) + "</option></select>" + icon("chevrondown", "sm") + "</div></div></section>" +
      "<section class='rtui-section rtui-catalog'><h3 class='rtui-heading'>" + esc(L("engines")) + "</h3><div class='rtui-tools'><div class='rtui-search'>" + icon("search", "sm") + "<input id='rtuiSearch' type='search' autocomplete='off' spellcheck='false' placeholder='" + esc(L("search")) + "' aria-label='" + esc(L("search")) + "' value='" + esc(ui.search) + "'></div>" +
        "<div class='rtui-select rtui-filter'><select id='rtuiCompat' data-ui-enhanced='1' aria-label='" + esc(L("compatibleOnly")) + "'><option value='only'" + (ui.compatibleOnly ? " selected" : "") + ">" + esc(L("compatibleOnly")) + "</option><option value='all'" + (!ui.compatibleOnly ? " selected" : "") + ">" + esc(L("allVersions")) + "</option></select>" + icon("chevrondown", "sm") + "</div>" +
        "<div class='rtui-select rtui-filter'><select id='rtuiType' data-ui-enhanced='1' aria-label='" + esc(L("allTypes")) + "'><option value='all'" + (ui.type === "all" ? " selected" : "") + ">" + esc(L("allTypes")) + "</option><option value='installed'" + (ui.type === "installed" ? " selected" : "") + ">" + esc(L("typeInstalled")) + "</option><option value='available'" + (ui.type === "available" ? " selected" : "") + ">" + esc(L("typeAvailable")) + "</option></select>" + icon("chevrondown", "sm") + "</div></div>" +
        "<div class='rtui-list' id='rtuiList' role='list'>" + listInnerHTML(data) + "</div>" + footer + "</section>";
  }
  function renderRuntime() {
    let inner;
    if (ui.data) inner = renderContent(ui.data);
    else if (ui.error) inner = "<h2 class='rtui-title'>" + esc(L("title")) + "</h2><div class='rtui-empty rtui-error' role='alert'>" + icon("alert") + "<strong>" + esc(L("loadFailed")) + "</strong><span>" + esc(ui.error) + "</span><button type='button' class='rtui-btn primary sm' data-rtui-retry>" + icon("refresh", "sm") + esc(L("retry")) + "</button></div>";
    else inner = "<h2 class='rtui-title'>" + esc(L("title")) + "</h2><div class='rtui-loading' role='status' aria-live='polite'>" + icon("refresh", "spin") + "<div><strong>" + esc(L("loadingTitle")) + "</strong><span>" + esc(L("loadingSub")) + "</span></div></div>";
    return "<div class='ssys-page ssys-runtime-ref rtui-page' data-ssys-page='runtime' data-rtui>" + inner + "</div>";
  }
  function setData(data) {
    if (ui.data && data && Array.isArray(data.jobs)) {
      const before = {};
      (ui.data.jobs || []).forEach(function (j) { before[j.version] = j.status; });
      data.jobs.forEach(function (j) {
        if (before[j.version] && ACTIVE.indexOf(before[j.version]) >= 0) {
          if (j.status === "installed") toast(L("downloadInstalled", { version: j.version }), "ok");
          else if (j.status === "error") toast(L("downloadFailed", { version: j.version, error: j.error || "" }), "error");
          else if (j.status === "cancelled") toast(L("downloadCancelled", { version: j.version }), "info");
        }
      });
    }
    ui.data = data; ui.error = ""; ui.at = Date.now(); ui.loading = false;
  }
  async function loadNow(showError) {
    if (ui.loading) return;
    ui.loading = true;
    try { const data = await AS.api("/api/runtime", { timeout: 60000 }); setData(data); }
    catch (error) { ui.error = (error && error.message) || String(error); if (showError !== false) toast(L("loadFailed") + "：" + ui.error, "error"); }
    finally { ui.loading = false; if (ui.data) repaint(); else repaint(); schedulePoll(); }
  }
  function clearPoll() { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } }
  function schedulePoll() { clearPoll(); if (!ui.data) return; if ((ui.data.jobs || []).some(function (j) { return ACTIVE.indexOf(j.status) >= 0; })) pollTimer = setTimeout(pollOnce, 650); }
  function refreshRowActions() {
    const root = document.querySelector("[data-rtui]"); if (!root || !ui.data) return;
    root.querySelectorAll("[data-rtui-row]").forEach(function (node) {
      const row = allRows(ui.data).find(function (r) { return r.version === node.dataset.rtuiRow; });
      const target = node.querySelector("[data-rtui-actions]"); if (row && target) target.innerHTML = rowActions(ui.data, row);
    });
  }
  async function pollOnce() {
    pollTimer = null;
    if (!ui.data || !(ui.data.jobs || []).some(function (j) { return ACTIVE.indexOf(j.status) >= 0; })) return;
    const before = {}; (ui.data.jobs || []).forEach(function (j) { before[j.version] = j.status; });
    try {
      const data = await AS.api("/api/runtime");
      setData(data);
      const terminal = (data.jobs || []).some(function (j) { return before[j.version] && ACTIVE.indexOf(before[j.version]) >= 0 && ACTIVE.indexOf(j.status) < 0; });
      if (terminal) { repaint(); return; }
      refreshRowActions(); schedulePoll();
    } catch (_) { pollTimer = setTimeout(pollOnce, 1800); }
  }
  function closeDialog() { ui.dialog = null; if (dialogRoot) dialogRoot.remove(); dialogRoot = null; if (document.body.classList.contains("rtui-dialog-open")) document.body.classList.remove("rtui-dialog-open"); }
  function dialogShell(inner, cls) {
    closeDialog(); ui.dialog = cls; dialogRoot = document.createElement("div"); dialogRoot.className = "rtui-overlay"; dialogRoot.innerHTML = "<div class='rtui-dialog " + cls + "' role='dialog' aria-modal='true'>" + inner + "</div>"; document.body.appendChild(dialogRoot);
    dialogRoot.addEventListener("mousedown", function (event) { if (event.target === dialogRoot) closeDialog(); });
    dialogRoot.querySelectorAll("[data-rtui-close-dialog]").forEach(function (b) { b.onclick = closeDialog; });
    return dialogRoot;
  }
  function showNotes(version) {
    const row = allRows(ui.data || {}).find(function (r) { return r.version === version; }); if (!row) return;
    const meta = "<span class='rtui-pill'>v" + esc(row.version) + "</span>" + (row.published_at ? "<span class='rtui-notes-date'>" + esc(String(row.published_at).slice(0, 10)) + "</span>" : "") + (row.installed ? "<span class='rtui-pill ok'>" + esc(L("installed")) + "</span>" : "");
    const link = row.html_url || "https://github.com/Blackwood416/Aila/releases";
    const root = dialogShell("<div class='rtui-dialog-head'><div><h3>" + esc(L("notesTitle", { version: row.version })) + "</h3><div class='rtui-notes-meta'>" + meta + "</div></div><button type='button' class='rtui-icon-btn' data-rtui-close-dialog aria-label='" + esc(L("done")) + "'>" + icon("x", "sm") + "</button></div><div class='rtui-dialog-body'><div class='rtui-notes-body'>" + esc(row.notes || L("notesEmpty")) + "</div><div class='rtui-dialog-links'><a href='" + esc(link) + "' target='_blank' rel='noopener noreferrer'>" + esc(L("officialRelease")) + " " + icon("external", "sm") + "</a></div></div><div class='rtui-dialog-foot'><button type='button' class='rtui-btn primary' data-rtui-close-dialog>" + esc(L("done")) + "</button></div>", "rtui-notes-dialog");
    root.querySelector("[role=dialog]").setAttribute("aria-label", L("notesTitle", { version: row.version }));
    const first = dialogRoot.querySelector("[data-rtui-close-dialog]"); if (first) first.focus({ preventScroll: true });
  }
  function openConfig() {
    const cfg = (ui.data && ui.data.config) || {};
    const installed = (ui.data && ui.data.installed) || [];
    const detected = installed.length ? installed[0].path : "";
    const exe = cfg.engine_exe || detected || "";
    const root = dialogShell("<form id='rtuiCfgForm' novalidate><div class='rtui-dialog-head'><div><h3>" + esc(L("configureTitle")) + "</h3><span class='rtui-dialog-sub'>" + esc(L("configSub")) + "</span></div><button type='button' class='rtui-icon-btn' data-rtui-close-dialog aria-label='" + esc(L("cancel")) + "'>" + icon("x", "sm") + "</button></div><div class='rtui-dialog-body'>" +
      "<div class='rtui-field'><label for='rtuiCfgExe'>" + esc(L("enginePath")) + " <i>*</i></label><input id='rtuiCfgExe' name='engine_exe' type='text' autocomplete='off' spellcheck='false' value='" + esc(exe) + "' placeholder='C:/Aila/AilaServer.exe'><span class='rtui-field-help'>" + esc(L("enginePathHelp")) + "</span></div>" +
      "<div class='rtui-field'><label for='rtuiCfgModel'>" + esc(L("modelDir")) + "</label><input id='rtuiCfgModel' name='model_dir' type='text' autocomplete='off' spellcheck='false' value='" + esc(cfg.model_dir || "") + "' placeholder='E:/Models/Qwen4-35B-A3B-BNB-NF4'><span class='rtui-field-help'>" + esc(L("modelHelp")) + "</span></div>" +
      "<div class='rtui-field'><label for='rtuiCfgDraft'>" + esc(L("draftDir")) + "</label><input id='rtuiCfgDraft' name='dflash_model_dir' type='text' autocomplete='off' spellcheck='false' value='" + esc(cfg.dflash_model_dir || "") + "' placeholder='E:/Models/Qwen4-35B-A3B-Dflash2'><span class='rtui-field-help'>" + esc(L("draftHelp")) + "</span></div>" +
      "<div class='rtui-field rtui-field-port'><label for='rtuiCfgPort'>" + esc(L("port")) + "</label><input id='rtuiCfgPort' name='engine_port' type='number' min='1024' max='65535' value='" + esc(String(cfg.engine_port || 8123)) + "'><span class='rtui-field-help'>" + esc(L("portHelp")) + "</span></div>" +
      "<div class='rtui-form-error' id='rtuiCfgError' role='alert' hidden></div></div><div class='rtui-dialog-foot'><button type='button' class='rtui-btn' data-rtui-close-dialog>" + esc(L("cancel")) + "</button><button type='submit' class='rtui-btn primary' id='rtuiCfgSave'>" + esc(L("save")) + "</button></div></form>", "rtui-config-dialog");
    const dialog = dialogRoot.querySelector("[role=dialog]"); dialog.setAttribute("aria-label", L("configureTitle"));
    const form = dialogRoot.querySelector("#rtuiCfgForm"), errorEl = dialogRoot.querySelector("#rtuiCfgError"), saveBtn = dialogRoot.querySelector("#rtuiCfgSave");
    const showError = function (text) { errorEl.textContent = text; errorEl.hidden = !text; };
    form.onsubmit = async function (event) {
      event.preventDefault(); if (ui.dialogBusy) return;
      const exePath = dialogRoot.querySelector("#rtuiCfgExe").value.trim();
      if (!exePath) { showError(L("configRequired")); dialogRoot.querySelector("#rtuiCfgExe").focus(); return; }
      const body = { engine_exe: exePath, model_dir: dialogRoot.querySelector("#rtuiCfgModel").value.trim(), dflash_model_dir: dialogRoot.querySelector("#rtuiCfgDraft").value.trim(), engine_port: Number(dialogRoot.querySelector("#rtuiCfgPort").value) };
      ui.dialogBusy = true; saveBtn.disabled = true; saveBtn.textContent = L("saving"); showError("");
      try { const data = await AS.api("/api/runtime/configure", { method: "POST", body: body }); ui.dialogBusy = false; closeDialog(); setData(data); toast(L("configSaved"), "ok"); repaint(); }
      catch (error) { ui.dialogBusy = false; saveBtn.disabled = false; saveBtn.textContent = L("save"); showError((error && error.message) || String(error)); saveBtn.focus(); }
    };
    const first = dialogRoot.querySelector("#rtuiCfgExe"); if (first) { first.focus({ preventScroll: true }); try { first.setSelectionRange(first.value.length, first.value.length); } catch (_) {} }
  }
  async function selectEngine(payload, version) {
    try { const data = await AS.api("/api/runtime/select", { method: "POST", body: payload }); setData(data); toast(L("selected", { version: version || (data.active && data.active.version) || "" }), "ok"); repaint(); }
    catch (error) { toast(L("selectFailed", { error: (error && error.message) || String(error) }), "error"); repaint(); }
  }
  async function downloadVersion(version) {
    try { const result = await AS.api("/api/runtime/download", { method: "POST", body: { version: version } }); if (result && result.runtime) { setData(result.runtime); repaint(); } toast(L("downloadStarted", { version: version }), "ok"); schedulePoll(); }
    catch (error) { toast(L("downloadFailed", { version: version, error: (error && error.message) || String(error) }), "error"); repaint(); }
  }
  async function cancelVersion(version) {
    try { await AS.api("/api/runtime/downloads/" + encodeURIComponent(version) + "/cancel", { method: "POST", body: {} }); toast(L("cancelling"), "info"); schedulePoll(); }
    catch (error) { toast((error && error.message) || String(error), "error"); }
  }
  async function checkUpdates(interactive) {
    if (ui.checkBusy) return; ui.checkBusy = true; if (interactive !== false) repaint();
    try {
      const data = await AS.api("/api/runtime/check", { method: "POST", body: {}, timeout: 60000 });
      const before = ui.data ? (ui.data.latest_version || "") : ""; setData(data); ui.checkBusy = false;
      if (interactive !== false) {
        if (data.catalog && data.catalog.error) toast(L("checkFailed", { error: data.catalog.error }), "error");
        else if (data.latest_version && data.latest_version !== before) toast(L("checkedNew", { version: data.latest_version }), "ok");
        else toast(L("checkedNone"), "ok");
      }
    } catch (error) { ui.checkBusy = false; if (interactive !== false) toast(L("checkFailed", { error: (error && error.message) || String(error) }), "error"); }
    repaint(); schedulePoll();
  }
  async function savePreference(patch, okMessage) {
    try { const data = await AS.api("/api/runtime/preferences", { method: "POST", body: patch }); setData(data); toast(okMessage, "ok"); repaint(); return data; }
    catch (error) { toast(L("prefFailed", { error: (error && error.message) || String(error) }), "error"); repaint(); return null; }
  }
  function copyText(text) {
    const done = function () { toast(L("copied"), "ok"); };
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); }); } else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) { const area = document.createElement("textarea"); area.value = text; area.style.position = "fixed"; area.style.opacity = "0"; document.body.appendChild(area); area.select(); try { document.execCommand("copy"); done(); } catch (_) {} area.remove(); }
  function openRowMenu(trigger, version) {
    const row = allRows(ui.data || {}).find(function (r) { return r.version === version; }); if (!row) return;
    const rect = trigger.getBoundingClientRect(); const items = [];
    if (row.notes || row.html_url) items.push({ icon: "book", label: L("menuNotes"), onClick: function () { showNotes(version); } });
    if (row.installed) {
      if (!row.active) items.push({ icon: "play", label: L("menuUse"), onClick: function () { selectEngine({ version: version }, version); } });
      items.push({ icon: "folder", label: L("menuReveal"), onClick: function () { AS.api("/api/runtime/reveal", { method: "POST", body: { path: row.installed_path } }).catch(function (e) { toast(L("revealFailed", { error: (e && e.message) || String(e) }), "error"); }); } });
      if (row.installed_path) items.push({ icon: "copy", label: L("menuCopyPath"), onClick: function () { copyText(row.installed_path); } });
    }
    if (row.asset && row.asset.sha256) { if (items.length) items.push("-"); items.push({ icon: "lock", label: L("menuCopySha"), sub: String(row.asset.sha256).slice(0, 16) + "…", onClick: function () { copyText(row.asset.sha256); } }); }
    if (row.html_url) { items.push("-"); items.push({ icon: "external", label: L("menuGithub"), onClick: function () { window.open(row.html_url, "_blank", "noopener,noreferrer"); } }); }
    AS.openMenu(items, rect.right, rect.bottom + 4, { align: "right", minWidth: 205 });
  }
  function paintListOnly(root) { const list = root.querySelector("#rtuiList"); if (list && ui.data) list.innerHTML = listInnerHTML(ui.data); }
  function bindRuntime(root) {
    if (!root) return;
    root.onclick = function (event) {
      const target = event.target.closest ? event.target.closest("button,a") : null; if (!target || !root.contains(target)) return;
      if (target.closest("#rtuiCheck")) { checkUpdates(true); return; }
      if (target.closest("#rtuiAutoUpdate")) { if (!ui.data) return; const enabled = !ui.data.config.auto_update; savePreference({ auto_update: enabled }, L(enabled ? "autoOn" : "autoOff")).then(function (data) { if (data && enabled) checkUpdates(false); }); return; }
      if (target.closest("[data-rtui-open-config]")) { openConfig(); return; }
      if (target.closest("[data-rtui-retry]")) { loadNow(); return; }
      if (target.closest("[data-rtui-reset]")) { ui.search = ""; ui.compatibleOnly = true; ui.type = "all"; repaint(); return; }
      const dl = target.closest("[data-rtui-download]"); if (dl) { downloadVersion(dl.getAttribute("data-rtui-download")); return; }
      const cancel = target.closest("[data-rtui-cancel]"); if (cancel) { cancelVersion(cancel.getAttribute("data-rtui-cancel")); return; }
      const use = target.closest("[data-rtui-select]"); if (use) { const version = use.getAttribute("data-rtui-select"); selectEngine({ version: version }, version); return; }
      const notes = target.closest("[data-rtui-notes]"); if (notes) { showNotes(notes.getAttribute("data-rtui-notes")); return; }
      const menu = target.closest("[data-rtui-menu]"); if (menu) { openRowMenu(menu, menu.getAttribute("data-rtui-menu")); return; }
    };
    root.oninput = function (event) { if (event.target && event.target.id === "rtuiSearch" && ui.data) { ui.search = event.target.value; const list = root.querySelector("#rtuiList"); if (list) list.innerHTML = listInnerHTML(ui.data); } };
    root.onchange = function (event) {
      const target = event.target; if (!target || !ui.data) return;
      if (target.id === "rtuiEngine") {
        if (target.value === "__configure__") { openConfig(); return; }
        if (!target.value) return;
        const inst = (ui.data.installed || []).find(function (x) { return x.path === target.value; }); if (inst) selectEngine({ engine_exe: inst.path }, inst.version); return;
      }
      if (target.id === "rtuiChannel") { const value = target.value; savePreference({ channel: value }, value === "beta" ? L("beta") : L("stable")).then(function () { checkUpdates(false); }); return; }
      if (target.id === "rtuiCompat") { ui.compatibleOnly = target.value === "only"; paintListOnly(root); return; }
      if (target.id === "rtuiType") { ui.type = target.value; paintListOnly(root); return; }
    };
    if (!ui.data) { loadNow(false); return; }
    if (!ui.loading && Date.now() - ui.at > 18000) loadNow(false);
    schedulePoll();
  }
  document.addEventListener("keydown", function (event) { if (event.key === "Escape" && dialogRoot && document.body.contains(dialogRoot)) { event.stopPropagation(); closeDialog(); } }, true);
  NS.pages["runtime"] = { render: renderRuntime, bind: bindRuntime };
  NS.runtime = { state: ui, load: loadNow };
})();