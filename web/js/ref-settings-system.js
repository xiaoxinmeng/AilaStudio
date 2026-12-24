/* Aila Studio · Settings system pages: Model Defaults, Runtime, Hardware, About.
   Owned by the settings-system module. Exposes window.AilaRefSettingsSystem.pages.
   Loaded after core/chat/pages and before ref-settings-app.js. */
(function () {
  'use strict';
  const AS = window.AS;
  if (!AS || !AS.state) return;
  const esc = AS.esc;
  const icon = AS.icon;
  const t = (key, params) => (AS.i18n ? AS.i18n.t(key, params) : key);
  const SS = window.AilaRefSettingsSystem = window.AilaRefSettingsSystem || {};
  SS.pages = SS.pages || {};

  const FALLBACK = { imageMaxPx: 2048, imageLimitEnabled: true, guardCustomGb: 24 };
  const cache = { settings: null, settingsError: '', settingsAt: 0, updateError: '', loading: {} };
  const ui = { runtimeSearch: '', runtimeType: 'all', runtimeCompatible: false };

  function prefs() { return AS.state.prefs || (AS.state.prefs = {}); }
  function pref(key) { const value = prefs()[key]; return value === undefined || value === null ? FALLBACK[key] : value; }
  function setPref(key, value) {
    prefs()[key] = value;
    if (AS.saveNow) AS.saveNow(); else if (AS.save) AS.save();
    try { document.dispatchEvent(new CustomEvent('aila:settings-prefs', { detail: { key: key, value: value } })); } catch (_) {}
  }
  function settingsState() { return AS.settings || (AS.settings = {}); }
  function sysInfo() { return settingsState().sys || null; }
  function sysError() { return settingsState().sysError || ''; }
  function engine() { return AS.engine || {}; }
  function version() { return AS.version || '0.3.2'; }
  function bytes(n) { return AS.bytes ? AS.bytes(n) : String(n || 0) + ' B'; }
  function clamp(n, lo, hi) { n = Number(n); if (!isFinite(n)) n = lo; return Math.max(lo, Math.min(hi, Math.round(n))); }
  function modelList() { return (AS.lib && AS.lib.models) || []; }
  function currentModel() {
    const e = engine();
    const wanted = AS.state.activeModel || e.modelId || '';
    const models = modelList();
    return models.find(function (m) { return m && (m.name === wanted || m.id === wanted); }) || models.find(function (m) { return m && m.configured; }) || null;
  }
  function modelMaxContext() { const m = currentModel(); const n = m && Number(m.context_max); return n > 0 ? n : 0; }

  function qmark(text) { return '<span class="ssys-hint" title="' + esc(text) + '" aria-label="' + esc(text) + '">' + icon('info', 'sm') + '</span>'; }
  function flash(root, text, tone) {
    if (!root) return;
    const slot = root.querySelector('[data-ssys-flash]');
    if (!slot) return;
    slot.className = 'ssys-flash ' + (tone || '');
    slot.textContent = text;
    clearTimeout(slot.__ssysTimer);
    slot.__ssysTimer = setTimeout(function () { if (slot.isConnected) { slot.textContent = ''; slot.className = 'ssys-flash'; } }, 4200);
  }
  function section(title, body, extra) {
    return '<div class="ssys-section"><div class="ssys-section-head"><h3 class="ssys-section-title">' + title + '</h3>' + (extra || '') + '</div>' + body + '</div>';
  }
  function currentRoot(root) {
    let live = null;
    try { live = document && typeof document.querySelector === 'function' ? document.querySelector('#settingsBody') : null; } catch (_) {}
    if (live && live.isConnected !== false) return live;
    return root && root.isConnected ? root : null;
  }
  function repaint(root) {
    const target = currentRoot(root);
    if (!target) return;
    const shell = window.AilaSettingsApp;
    if (shell && typeof shell.repaint === 'function') { try { shell.repaint(); return; } catch (_) {} }
    const holder = target.querySelector('[data-ssys-page]');
    const id = holder && holder.getAttribute('data-ssys-page');
    const page = id && SS.pages[id];
    if (!page) return;
    target.innerHTML = page.render();
    page.bind(target);
  }

  /* ---------- shared guardrails ---------- */
  const GUARDS = [
    ['off', 'ssys.guard.mode.off', 'ssys.guard.mode.offDesc'],
    ['relaxed', 'ssys.guard.mode.relaxed', 'ssys.guard.mode.relaxedDesc'],
    ['balanced', 'ssys.guard.mode.balanced', 'ssys.guard.mode.balancedDesc'],
    ['strict', 'ssys.guard.mode.strict', 'ssys.guard.mode.strictDesc'],
    ['custom', 'ssys.guard.mode.custom', 'ssys.guard.mode.customDesc']
  ];
  function guardMode() { const mode = prefs().guardMode; return GUARDS.some(function (g) { return g[0] === mode; }) ? mode : 'balanced'; }
  function guardLabel(mode) { const hit = GUARDS.find(function (g) { return g[0] === mode; }); return hit ? t(hit[1]) : mode; }
  function estimateModelBytes(model) {
    let m = model && model.lib ? model.lib : model;
    if (m && !(Number(m.size_bytes) > 0)) {
      const key = m.id || m.name;
      const hit = modelList().find(function (x) { return x && (x.id === key || x.name === key); });
      if (hit) m = hit;
    }
    const estimated = Number(m && m.estimated_total_bytes);
    const size = isFinite(estimated) && estimated > 0 ? estimated : Number(m && m.size_bytes);
    return isFinite(size) && size > 0 ? size : 0;
  }
  function guardLimit(s, mode) {
    if (!s || mode === 'off') return null;
    const avail = Math.max(0, Number(s.memory_available || 0) || 0) + Math.max(0, Number(s.vram_total || 0) || 0);
    if (mode === 'relaxed') return avail * 1.2;
    if (mode === 'strict') return avail * 0.8;
    if (mode === 'custom') return clamp(pref('guardCustomGb'), 1, 4096) * 1073741824;
    return avail;
  }
  function guardSummary() {
    const s = sysInfo();
    const model = currentModel();
    const size = estimateModelBytes(model);
    const mode = guardMode();
    if (!s) return { tone: 'muted', text: t('ssys.guard.summary.memoryUnavailable') };
    const avail = Math.max(0, Number(s.memory_available || 0) || 0) + Math.max(0, Number(s.vram_total || 0) || 0);
    if (mode === 'off') return { tone: 'muted', text: t('ssys.guard.summary.off', { avail: bytes(avail) }) };
    if (!size) return { tone: 'muted', text: t('ssys.guard.summary.available', { avail: bytes(avail) }) };
    const limit = guardLimit(s, mode);
    const ok = size <= limit;
    return { tone: ok ? 'ok' : 'warn', text: t('ssys.guard.summary.model', { size: bytes(size), limit: bytes(limit), mode: guardLabel(mode), verdict: ok ? t('ssys.guard.summary.within') : t('ssys.guard.summary.over') }) };
  }
  function guardrailsHTML(prefix) {
    const mode = guardMode();
    const custom = clamp(pref('guardCustomGb'), 1, 4096);
    const summary = guardSummary();
    return '<div class="ssys-card ssys-card-pad">' +
      '<div class="ssys-subhead">' + esc(t('ssys.guard.title')) + ' ' + qmark(t('ssys.guard.hint')) + '</div>' +
      GUARDS.map(function (g) {
        return '<label class="ssys-radio"><input type="radio" name="ssysGuard-' + prefix + '" value="' + g[0] + '" data-ssys-guard' + (mode === g[0] ? ' checked' : '') + '><span class="ssys-radio-main"><span class="ssys-radio-title">' + esc(t(g[1])) + '</span><span class="ssys-radio-desc">' + esc(t(g[2])) + '</span></span></label>';
      }).join('') +
      '<div class="ssys-custom-guard" data-ssys-guard-custom' + (mode === 'custom' ? '' : ' hidden') + '><label class="ssys-inline-num">' + esc(t('ssys.guard.maxModelSize')) + ' <input class="ssys-input" type="number" min="1" max="4096" step="1" value="' + custom + '" data-ssys-guard-gb> GB</label></div>' +
      '<div class="ssys-guard-state ' + summary.tone + '" data-ssys-guard-state' + (summary.tone === 'warn' ? '' : ' hidden') + '>' + esc(summary.tone === 'warn' ? summary.text : '') + '</div>' +
    '</div>';
  }
  function paintGuard(root) {
    const custom = root.querySelector('[data-ssys-guard-custom]');
    const mode = guardMode();
    if (custom) custom.hidden = mode !== 'custom';
    const slot = root.querySelector('[data-ssys-guard-state]');
    if (slot) { const s = guardSummary(); slot.hidden = s.tone !== 'warn'; slot.className = 'ssys-guard-state ' + s.tone; slot.textContent = s.tone === 'warn' ? s.text : ''; }
  }
  function bindGuardrails(root) {
    root.querySelectorAll('[data-ssys-guard]').forEach(function (radio) {
      radio.onchange = function () { if (!radio.checked) return; setPref('guardMode', radio.value); paintGuard(root); };
    });
    const gb = root.querySelector('[data-ssys-guard-gb]');
    if (gb) gb.onchange = function () { const v = clamp(gb.value, 1, 4096); gb.value = v; setPref('guardCustomGb', v); paintGuard(root); };
  }

  /* ---------- model defaults ---------- */
  function contextValue() {
    const backend = cache.settings && cache.settings.settings || {};
    const p = prefs();
    return clamp(backend.context_length || p.defaultContext || AS.state.params.context_length || 4096, 512, 1048576);
  }
  function ensureModelSettings(root, force) {
    if (cache.loading.settings) return;
    if (!force && cache.settings && Date.now() - cache.settingsAt < 30000) return;
    if (!force && cache.settingsError && Date.now() - cache.settingsAt < 30000) return;
    cache.loading.settings = true;
    AS.api('/api/settings').then(function (result) {
      cache.settings = result; cache.settingsAt = Date.now(); cache.settingsError = '';
      if (settingsState().page === 'model-defaults') repaint(root);
    }).catch(function (error) {
      cache.settingsError = (error && error.message) || t('ssys.readFailed'); cache.settingsAt = Date.now();
      if (settingsState().page === 'model-defaults') repaint(root);
    }).finally(function () { cache.loading.settings = false; });
  }
  async function putSettings(patch, root, okText) {
    try {
      const result = await AS.api('/api/settings', { method: 'PUT', body: patch });
      cache.settings = result; cache.settingsAt = Date.now();
      flash(root, okText || t('ssys.savedToService'), 'ok');
      return result;
    } catch (error) {
      flash(root, t('ssys.writeFailed') + ((error && error.message) || error), 'bad');
      return null;
    }
  }
  function applyContext(value, root) {
    AS.state.params.context_length = value;
    setPref('defaultContext', value);
    putSettings({ context_length: value }, root, t('ssys.md.contextSavedFlash', { tokens: value }));
  }
  function renderModelDefaults() {
    const p = prefs();
    const mode = p.contextMode === 'model' ? 'model' : 'custom';
    const max = modelMaxContext();
    const model = currentModel();
    const imgOn = pref('imageLimitEnabled') !== false;
    const imgPx = clamp(pref('imageMaxPx'), 256, 16384);
    const ctx = contextValue();
    const backendNote = cache.settingsError
      ? '<div class="ssys-inline-state bad">' + icon('alert', 'sm') + '<span>' + esc(t('ssys.md.settingsReadFailed')) + esc(cache.settingsError) + '</span></div>'
      : '';
    const pending = '<span class="ref-mini-badge" title="' + esc(t('common.pendingWhy')) + '">' + esc(t('common.pending')) + '</span>';
    const image = '<div class="ssys-card"><div class="ssys-row"><div class="ssys-row-main"><div class="ssys-row-title"><label for="ssysImgPx">' + esc(t('ssys.md.maxEdge')) + '</label><input class="ssys-input" id="ssysImgPx" type="number" min="256" max="16384" step="64" value="' + imgPx + '" disabled aria-disabled="true" title="' + esc(t('common.pendingWhy')) + '"><span class="ssys-unit">px</span>' + pending + '</div><div class="ssys-row-desc">' + esc(t('ssys.md.imageDesc')) + '</div></div><label class="switch" title="' + esc(t('common.pendingWhy')) + '"><input type="checkbox" data-ssys-img-toggle' + (imgOn ? ' checked' : '') + ' disabled aria-disabled="true"><span></span></label></div></div>';
    const context = '<div class="ssys-card ssys-card-pad"><div class="ssys-subhead">' + esc(t('ssys.md.contextSubhead')) + '</div>' +
      '<div class="ssys-radio-row"><label class="ssys-radio"><input type="radio" name="ssysCtxMode" value="custom" data-ssys-ctx-mode' + (mode === 'custom' ? ' checked' : '') + '><span class="ssys-radio-main"><span class="ssys-radio-title">' + esc(t('ssys.md.customValue')) + '</span><span class="ssys-radio-desc">' + esc(t('ssys.md.customDesc')) + '</span></span></label><input class="ssys-input" id="ssysCtxValue" type="number" min="512" max="1048576" step="512" value="' + ctx + '"' + (mode === 'custom' ? '' : ' disabled') + '></div>' +
      '<div class="ssys-radio-row"><label class="ssys-radio"><input type="radio" name="ssysCtxMode" value="model" data-ssys-ctx-mode' + (mode === 'model' ? ' checked' : '') + (max ? '' : ' disabled') + '><span class="ssys-radio-main"><span class="ssys-radio-title">' + esc(t('ssys.md.modelMax')) + '</span><span class="ssys-radio-desc">' + (max ? esc(t('ssys.md.modelMaxDesc', { max: max })) : (model ? esc(t('ssys.md.modelNoMax')) : esc(t('ssys.md.noModel')))) + '</span></span></label></div>' +
      backendNote + '</div>';
    return '<div class="ssys-page" data-ssys-page="model-defaults">' +
      section(esc(t('ssys.md.imageSection')), image) +
      section(esc(t('ssys.md.contextSection')), context) +
      section(esc(t('ssys.guard.title')), guardrailsHTML('md')) +
      section(esc(t('ssys.md.bypassSection')), '<div class="ssys-card"><div class="ssys-row"><div class="ssys-row-main"><div class="ssys-row-title">' + esc(t('ssys.md.bypassTitle')) + '</div><div class="ssys-row-desc">' + esc(t('ssys.md.bypassDesc')) + '</div></div><label class="switch"><input type="checkbox" data-ssys-bypass' + (p.bypassWarnings ? ' checked' : '') + '><span></span></label></div></div>') +
      '<div class="ssys-flash" data-ssys-flash role="status" aria-live="polite"></div>' +
    '</div>';
  }
  function bindModelDefaults(root) {
    ensureModelSettings(root);
    root.querySelectorAll('[data-ssys-ctx-mode]').forEach(function (radio) {
      radio.onchange = function () {
        if (!radio.checked) return;
        setPref('contextMode', radio.value);
        const input = root.querySelector('#ssysCtxValue');
        if (input) input.disabled = radio.value !== 'custom';
        if (radio.value === 'model') { const max = modelMaxContext(); if (max) { if (input) input.value = max; applyContext(max, root); } }
      };
    });
    const ctx = root.querySelector('#ssysCtxValue');
    if (ctx) {
      ctx.onchange = function () { const v = clamp(ctx.value, 512, 1048576); ctx.value = v; applyContext(v, root); };
      ctx.onkeydown = function (event) { if (event.key === 'Enter') { event.preventDefault(); ctx.blur(); } };
    }
    bindGuardrails(root);
    const bypass = root.querySelector('[data-ssys-bypass]');
    if (bypass) bypass.onchange = function () { setPref('bypassWarnings', bypass.checked); flash(root, bypass.checked ? t('ssys.md.bypassOnFlash') : t('ssys.md.bypassOffFlash'), 'ok'); };
  }

  /* ---------- runtime · live engine status ---------- */
  const RT_STATUS_PATH = '/api/engine/status';
  const RT_CONFIG_PATH = '/api/engine/config';
  const RT_TTL = 15000;
  const RT_SAMPLING_LABELS = {
    temperature: 'ssys.rt.sampling.temperature', top_p: 'ssys.rt.sampling.topP', max_tokens: 'ssys.rt.sampling.maxTokens',
    frequency_penalty: 'ssys.rt.sampling.frequencyPenalty', presence_penalty: 'ssys.rt.sampling.presencePenalty', top_k: 'ssys.rt.sampling.topK',
    repetition_penalty: 'ssys.rt.sampling.repetitionPenalty', min_p: 'ssys.rt.sampling.minP', cpu_threads: 'ssys.rt.sampling.cpuThreads',
    stop: 'ssys.rt.sampling.stop', enable_thinking: 'ssys.rt.sampling.thinking', max_thinking_tokens: 'ssys.rt.sampling.thinkingBudget',
    reasoning_effort: 'ssys.rt.sampling.reasoningEffort'
  };
  const rtCache = { status: null, config: null, statusError: '', configError: '', at: 0, loading: false, pending: null, generation: 0 };

  function rtText(value) { return value === undefined || value === null ? '' : String(value); }
  function rtNum(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  function rtFirst() {
    for (let i = 0; i < arguments.length; i++) {
      const value = arguments[i];
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return null;
  }
  function rtObject(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : null; }
  function rtDuration(seconds) {
    const total = rtNum(seconds);
    if (total === null || total < 0) return '';
    const s = Math.round(total);
    if (s < 60) return t('ssys.rt.duration.seconds', { n: s });
    const days = Math.floor(s / 86400), hours = Math.floor((s % 86400) / 3600), minutes = Math.floor((s % 3600) / 60), secs = s % 60;
    if (days) return t('ssys.rt.duration.days', { days: days, hours: hours });
    if (hours) return t('ssys.rt.duration.hours', { hours: hours, minutes: minutes });
    if (minutes) return t('ssys.rt.duration.minutes', { minutes: minutes, secs: secs });
    return t('ssys.rt.duration.seconds', { n: secs });
  }

  /* Pure: raw API payloads in, display model out. No DOM and no module state. */
  function normalizeRuntime(status, config) {
    const st = rtObject(status), cfg = rtObject(config);
    const healthRaw = st ? rtObject(st.health) : null;
    const samplingRaw = cfg ? rtObject(cfg.sampling) : null;
    const sampling = {};
    if (samplingRaw) Object.keys(samplingRaw).forEach(function (key) {
      const value = samplingRaw[key];
      if (value === null || value === undefined || value === '') return;
      sampling[key] = value;
    });
    const state = st ? (rtText(rtFirst(st.status, st.state)) || 'unknown') : '';
    const managed = st ? st.managed === true : !!(cfg && cfg.managed === true);
    const host = st ? rtText(st.host) : (cfg ? rtText(cfg.host) : '');
    const port = st ? rtNum(st.port) : (cfg ? rtNum(cfg.port) : null);
    const context = cfg ? rtNum(cfg.context) : null;
    const contextLength = cfg ? rtNum(rtFirst(cfg.context_length, cfg.context)) : null;
    return {
      hasStatus: !!st,
      hasConfig: !!cfg,
      state: state,
      ready: !!(st && (st.ready === true || state === 'ready')),
      managed: managed,
      mode: managed ? 'managed' : 'external',
      reason: st ? rtText(st.reason) : '',
      pid: st ? rtNum(st.pid) : null,
      host: host,
      port: port,
      endpoint: host && port !== null ? host + ':' + port : '',
      modelsUrl: st ? rtText(st.models_url) : '',
      health: healthRaw ? { status: rtText(healthRaw.status), initStage: rtText(healthRaw.init_stage) } : null,
      healthCode: st ? rtNum(st.health_code) : null,
      uptimeSeconds: st ? rtNum(st.uptime_seconds) : null,
      uptimeLabel: st ? rtDuration(st.uptime_seconds) : '',
      modelId: cfg ? rtText(cfg.model_id) : '',
      context: context,
      contextLength: contextLength,
      contextHotReload: !!(cfg && cfg.context_hot_reload === true),
      engineUrl: cfg ? rtText(cfg.engine_url) : '',
      readyTimeoutSeconds: cfg ? rtNum(cfg.ready_timeout_seconds) : null,
      logFile: cfg ? rtText(cfg.log_file) : '',
      engineExe: cfg ? rtText(cfg.engine_exe) : '',
      modelDir: cfg ? rtText(cfg.model_dir) : '',
      dflash2: {
        enabled: !!(cfg && cfg.dflash2_enabled === true),
        model: cfg ? rtText(rtFirst(cfg.dflash2_model, cfg.dflash_model_dir)) : '',
        modelDir: cfg ? rtText(cfg.dflash_model_dir) : '',
        flag: cfg ? rtText(cfg.dflash2_flag) : ''
      },
      sampling: sampling,
      samplingKeys: Object.keys(sampling)
    };
  }

  function rtStateLabel(model) {
    if (!model.hasStatus) return t('ssys.rt.state.notRead');
    const state = (model.state || '').toLowerCase();
    if (model.ready || state === 'ready') return t('ssys.rt.state.ready');
    if (state === 'loading') return t('ssys.rt.state.loading');
    if (state === 'error') return t('ssys.rt.state.error');
    if (state === 'offline') return t('ssys.rt.state.offline');
    if (state === 'unmanaged') return t('ssys.rt.state.unmanaged');
    return model.state || t('ssys.rt.state.unknown');
  }
  function rtStateTone(model) {
    if (!model.hasStatus) return '';
    if (model.ready) return 'ok';
    const state = (model.state || '').toLowerCase();
    if (state === 'loading') return 'warn';
    if (state === 'error' || state === 'offline') return 'bad';
    return '';
  }
  function rtReasonText(reason) {
    const map = {
      external_engine_ready: 'ssys.rt.reason.external_engine_ready',
      external_engine_loading: 'ssys.rt.reason.external_engine_loading',
      external_engine_port_in_use: 'ssys.rt.reason.external_engine_port_in_use',
      health_ready: 'ssys.rt.reason.health_ready',
      health_initializing: 'ssys.rt.reason.health_initializing',
      invalid_health_response: 'ssys.rt.reason.invalid_health_response',
      no_engine_started_by_aili: 'ssys.rt.reason.no_engine_started_by_aili',
      already_stopped: 'ssys.rt.reason.already_stopped',
      stopped_by_aili: 'ssys.rt.reason.stopped_by_aili',
      started: 'ssys.rt.reason.started',
      ready_timeout: 'ssys.rt.reason.ready_timeout',
      engine_process_exited: 'ssys.rt.reason.engine_process_exited'
    };
    return map[reason] ? t(map[reason]) : (reason || t('ssys.rt.reason.fallback'));
  }
  function rtBadge(text, tone) { return '<span class="rtx-badge ' + (tone || '') + '">' + esc(text) + '</span>'; }
  function rtKv(label, value) {
    if (value === null || value === undefined || value === '') return '';
    return '<div class="rtx-kv"><span class="rtx-k">' + esc(label) + '</span><span class="rtx-v">' + esc(value) + '</span></div>';
  }
  function rtKvCode(label, value) {
    if (!value) return rtKv(label, t('ssys.notReported'));
    return '<div class="rtx-kv"><span class="rtx-k">' + esc(label) + '</span><span class="rtx-v"><code>' + esc(value) + '</code></span></div>';
  }
  function rtSamplingValue(value) {
    if (Array.isArray(value)) return value.length ? t('ssys.rt.samplingItems', { n: value.length }) : t('ssys.rt.samplingZero');
    if (typeof value === 'boolean') return value ? t('ssys.rt.on') : t('ssys.rt.off');
    return String(value);
  }
  function rtSamplingTitle(key, value) {
    return key + ' = ' + (Array.isArray(value) ? (value.length ? value.join(', ') : '[]') : String(value));
  }

  function rtHeroHTML(model) {
    const tone = rtStateTone(model);
    return '<div class="rtx-hero ' + tone + '">' +
      '<div class="rtx-hero-head">' +
        '<span class="rtx-hero-icon">' + icon('cpu') + '</span>' +
        '<div class="rtx-hero-main">' +
          '<div class="rtx-hero-title"><span>' + esc(t('ssys.rt.heroTitle')) + '</span>' + rtBadge(rtStateLabel(model), tone) + rtBadge(model.managed ? t('ssys.rt.managedBadge') : t('ssys.rt.externalBadge'), model.managed ? 'accent' : '') + '</div>' +
          '<div class="rtx-hero-sub">' + esc(rtReasonText(model.reason)) + '</div>' +
        '</div>' +
        (model.endpoint ? '<code class="rtx-endpoint" title="' + esc(t('ssys.rt.endpointTitle')) + '">' + esc(model.endpoint) + '</code>' : '') +
      '</div>' +
      '<div class="rtx-metrics">' +
        '<div class="rtx-metric"><span>' + esc(t('ssys.rt.health')) + '</span><strong>' + esc(model.health ? ((model.health.status || t('ssys.notReported')) + (model.health.initStage ? ' · ' + model.health.initStage : '')) : t('ssys.notReported')) + '</strong></div>' +
        '<div class="rtx-metric"><span>' + esc(t('ssys.rt.httpStatus')) + '</span><strong>' + (model.healthCode === null ? esc(t('ssys.notReported')) : esc(String(model.healthCode))) + '</strong></div>' +
        '<div class="rtx-metric"><span>' + esc(t('ssys.rt.uptime')) + '</span><strong>' + esc(model.uptimeLabel || t('ssys.notReported')) + '</strong></div>' +
        '<div class="rtx-metric"><span>' + esc(t('ssys.rt.pid')) + '</span><strong>' + (model.pid === null ? esc(t('ssys.notReported')) : esc(String(model.pid))) + '</strong></div>' +
      '</div>' +
    '</div>';
  }
  function rtModelHTML(model) {
    return '<div class="rtx-card">' +
      '<div class="rtx-card-head"><div class="rtx-card-title">' + esc(t('ssys.rt.engineConfigCard')) + '</div>' + rtBadge(model.contextHotReload ? t('ssys.rt.contextHotReload') : t('ssys.rt.contextNoHotReload'), model.contextHotReload ? 'ok' : '') + '</div>' +
      rtKv(t('ssys.rt.model'), model.modelId || t('ssys.notReported')) +
      rtKv(t('ssys.rt.contextLength'), model.contextLength === null ? t('ssys.notReported') : t('ssys.rt.tokensValue', { n: model.contextLength }) + (model.context !== null && model.context !== model.contextLength ? t('ssys.rt.engineContextSuffix', { n: model.context }) : '')) +
      rtKvCode(t('ssys.rt.engineAddress'), model.engineUrl) +
      rtKvCode(t('ssys.rt.modelList'), model.modelsUrl) +
      rtKv(t('ssys.rt.readyTimeout'), model.readyTimeoutSeconds === null ? '' : t('ssys.rt.duration.seconds', { n: model.readyTimeoutSeconds })) +
      (model.logFile ? rtKvCode(t('ssys.rt.logFile'), model.logFile) : '') +
    '</div>';
  }
  function rtDflashHTML(model) {
    if (!model.hasConfig) return '';
    const d = model.dflash2;
    return '<div class="rtx-card">' +
      '<div class="rtx-card-head"><div class="rtx-card-title">' + esc(t('ssys.rt.dflashTitle')) + '</div>' + rtBadge(d.enabled ? t('ssys.rt.enabled') : t('ssys.rt.disabled'), d.enabled ? 'ok' : '') + '</div>' +
      (!d.enabled && !d.model ? '<div class="rtx-card-empty">' + esc(t('ssys.rt.dflashNotConfigured')) + '</div>' :
        rtKvCode(t('ssys.rt.draftModel'), d.model) +
        (d.modelDir && d.modelDir !== d.model ? rtKvCode(t('ssys.rt.modelDir'), d.modelDir) : '') +
        rtKv(t('ssys.rt.startArgs'), d.flag || t('ssys.notReported'))) +
    '</div>';
  }
  function rtSamplingHTML(model) {
    if (!model.hasConfig) return '';
    return '<div class="rtx-card">' +
      '<div class="rtx-card-head"><div class="rtx-card-title">' + esc(t('ssys.rt.samplingTitle')) + '</div><span class="rtx-card-note">' + esc(t('ssys.rt.samplingSource')) + '</span></div>' +
      (model.samplingKeys.length ? '<div class="rtx-chips">' + model.samplingKeys.map(function (key) {
        const value = model.sampling[key];
        return '<span class="rtx-chip" title="' + esc(rtSamplingTitle(RT_SAMPLING_LABELS[key] ? t(RT_SAMPLING_LABELS[key]) : key, value)) + '"><span>' + esc(RT_SAMPLING_LABELS[key] ? t(RT_SAMPLING_LABELS[key]) : key) + '</span><b>' + esc(rtSamplingValue(value)) + '</b></span>';
      }).join('') + '</div>' : '<div class="rtx-card-empty">' + esc(t('ssys.rt.samplingEmpty')) + '</div>') +
    '</div>';
  }
  function rtBoundaryHTML(model) {
    if (!model.hasStatus && !model.hasConfig) return '';
    if (model.managed) return '<div class="rtx-note">' + icon('info', 'sm') + '<div><strong>' + esc(t('ssys.rt.boundary.managedTitle')) + '</strong><span>' + esc(t('ssys.rt.boundary.managedDesc')) + '</span></div></div>';
    return '<div class="rtx-note">' + icon('info', 'sm') + '<div><strong>' + esc(t('ssys.rt.boundary.externalTitle')) + '</strong><span>' + esc(t('ssys.rt.boundary.externalDesc')) + '' +
      (model.engineExe || model.modelDir ? '' : esc(t('ssys.rt.boundary.externalUnmanaged'))) +
      '</span></div></div>';
  }
  function rtErrorHTML() {
    const rows = [];
    if (rtCache.statusError) rows.push([t('ssys.rt.error.statusLabel'), rtCache.statusError, RT_STATUS_PATH]);
    if (rtCache.configError) rows.push([t('ssys.rt.error.configLabel'), rtCache.configError, RT_CONFIG_PATH]);
    if (!rows.length) return '';
    return '<div class="rtx-alert bad" role="alert">' + icon('alert', 'sm') +
      '<div class="rtx-alert-main">' + rows.map(function (row) {
        return '<strong>' + esc(t('ssys.rt.error.title', { label: row[0] })) + '</strong><span><code>' + esc(row[2]) + '</code> · ' + esc(row[1]) + '</span>';
      }).join('') + '</div>' +
      '<button type="button" class="rtx-btn" data-runtime-retry>' + icon('refresh', 'sm') + '<span>' + esc(t('ssys.retry')) + '</span></button>' +
    '</div>';
  }
  function rtLoadingHTML() {
    return '<div class="rtx-card rtx-loading" role="status" aria-live="polite">' +
      icon('refresh', 'sm spin') +
      '<div><strong>' + esc(t('ssys.rt.loadingTitle')) + '</strong><span>GET /api/engine/status · GET /api/engine/config</span></div>' +
    '</div>';
  }
  function rtHeadHTML() {
    return '<div class="rtx-head">' +
      '<div class="rtx-head-main"><span class="rtx-head-icon">' + icon('cpu', 'sm') + '</span><div><div class="rtx-head-title">' + esc(t('ssys.rt.heroTitle')) + '</div><div class="rtx-head-sub">' + esc(t('ssys.rt.head.subtitle')) + '</div></div></div>' +
      '<div class="rtx-head-actions">' +
        '<button type="button" class="rtx-btn" data-runtime-refresh' + (rtCache.loading ? ' disabled' : '') + '>' + icon('refresh', 'sm' + (rtCache.loading ? ' spin' : '')) + '<span>' + (rtCache.loading ? t('ssys.refreshing') : t('ssys.refresh')) + '</span></button>' +
        '<button type="button" class="rtx-btn primary" data-runtime-server>' + icon('server', 'sm') + '<span>' + esc(t('ssys.rt.openServer')) + '</span></button>' +
      '</div>' +
    '</div>';
  }
  function rtFreshnessHTML() {
    if (!rtCache.at) return '';
    return '<div class="rtx-freshness">' + esc(t('ssys.rt.readAt', { time: new Date(rtCache.at).toLocaleTimeString(AS.i18n ? AS.i18n.getLocale() : undefined, { hour12: false }) + (rtCache.loading ? t('ssys.rt.refreshingSuffix') : '') })) + '</div>';
  }

  function renderRuntime() {
    const hasData = !!(rtCache.status || rtCache.config);
    const model = hasData ? normalizeRuntime(rtCache.status, rtCache.config) : null;
    let body = '';
    if (!hasData) {
      body = rtCache.statusError && rtCache.configError ? rtErrorHTML() : rtLoadingHTML();
    } else {
      body = (model.hasStatus ? rtHeroHTML(model) : '') +
        rtErrorHTML() +
        (model.hasConfig ? '<div class="rtx-label">' + esc(t('ssys.rt.modelEndpoints')) + '</div>' + rtModelHTML(model) : '') +
        (model.hasConfig ? '<div class="rtx-label">DFlash 2</div>' + rtDflashHTML(model) : '') +
        (model.hasConfig ? '<div class="rtx-label">' + esc(t('ssys.rt.samplingSection')) + '</div>' + rtSamplingHTML(model) : '') +
        rtBoundaryHTML(model);
    }
    return '<div class="ssys-page ssys-runtime-ref" data-ssys-page="runtime">' +
      rtHeadHTML() + body + rtFreshnessHTML() +
    '</div>';
  }

  function loadRuntime(opts) {
    opts = opts || {};
    if (rtCache.pending) return rtCache.pending;
    const api = AS.api;
    if (typeof api !== 'function') {
      rtCache.statusError = rtCache.statusError || t('ssys.rt.apiUnavailable');
      rtCache.at = Date.now();
      return Promise.resolve(null);
    }
    const root = opts.root || null;
    const generation = rtCache.generation;
    rtCache.loading = true;
    const read = function (path) { return Promise.resolve().then(function () { return api(path); }); };
    const statusTask = read(RT_STATUS_PATH).then(function (data) {
      if (generation !== rtCache.generation) return;
      rtCache.status = data; rtCache.statusError = '';
    }, function (error) {
      if (generation !== rtCache.generation) return;
      rtCache.statusError = (error && error.message) || t('ssys.readFailed');
    });
    const configTask = read(RT_CONFIG_PATH).then(function (data) {
      if (generation !== rtCache.generation) return;
      rtCache.config = data; rtCache.configError = '';
    }, function (error) {
      if (generation !== rtCache.generation) return;
      rtCache.configError = (error && error.message) || t('ssys.readFailed');
    });
    rtCache.pending = Promise.all([statusTask, configTask]).then(function () {
      if (generation !== rtCache.generation) return { status: rtCache.status, config: rtCache.config, statusError: rtCache.statusError, configError: rtCache.configError };
      rtCache.loading = false;
      rtCache.pending = null;
      rtCache.at = Date.now();
      if (root && (!AS.settings || AS.settings.page === 'runtime')) repaint(root);
      return { status: rtCache.status, config: rtCache.config, statusError: rtCache.statusError, configError: rtCache.configError };
    });
    return rtCache.pending;
  }

  function ensureRuntime(root) {
    if (rtCache.pending) return rtCache.pending;
    if (rtCache.at && Date.now() - rtCache.at < RT_TTL) return null;
    return loadRuntime({ root: root });
  }

  function bindRuntime(root) {
    const refresh = root.querySelector('[data-runtime-refresh]');
    if (refresh) refresh.onclick = function () {
      refresh.disabled = true;
      refresh.innerHTML = icon('refresh', 'sm spin') + '<span>' + esc(t('ssys.refreshing')) + '</span>';
      loadRuntime({ root: root });
    };
    const retry = root.querySelector('[data-runtime-retry]');
    if (retry) retry.onclick = function () {
      retry.disabled = true;
      loadRuntime({ root: root });
    };
    const server = root.querySelector('[data-runtime-server]');
    if (server) server.onclick = function () {
      if (AS.closeModal) AS.closeModal();
      if (AS.showView) AS.showView('server');
    };
    const pending = ensureRuntime(root);
    if (pending && refresh && !refresh.disabled) {
      refresh.disabled = true;
      refresh.innerHTML = icon('refresh', 'sm spin') + '<span>' + esc(t('ssys.refreshing')) + '</span>';
    }
  }

  AS.runtimeSettings = {
    normalize: normalizeRuntime,
    paths: { status: RT_STATUS_PATH, config: RT_CONFIG_PATH },
    load: loadRuntime,
    snapshot: function () {
      return { status: rtCache.status, config: rtCache.config, statusError: rtCache.statusError, configError: rtCache.configError, loading: rtCache.loading, at: rtCache.at };
    },
    reset: function () {
      rtCache.generation++;
      rtCache.status = null; rtCache.config = null; rtCache.statusError = ''; rtCache.configError = ''; rtCache.at = 0; rtCache.loading = false; rtCache.pending = null;
    }
  };

  /* ---------- hardware ---------- */
  function paintResource(root) {
    const s = sysInfo(); if (!s) return;
    const used = Math.max(0, Number(s.memory_total || 0) - Number(s.memory_available || 0));
    const total = Number(s.memory_total || 0);
    const pct = total ? Math.min(100, Math.round(used / total * 100)) : 0;
    const ram = root.querySelector('[data-ssys-res-ram]');
    const ramBar = root.querySelector('[data-ssys-res-ram-bar]');
    const ramSub = root.querySelector('[data-ssys-res-ram-sub]');
    if (ram) ram.textContent = bytes(used);
    if (ramBar) ramBar.style.width = pct + '%';
    if (ramSub) ramSub.textContent = t('ssys.hw.ramSummary', { avail: bytes(s.memory_available || 0), total: bytes(total) });
    const cpu = Number(s.cpu_usage || 0);
    const cpuEl = root.querySelector('[data-ssys-res-cpu]');
    const cpuBar = root.querySelector('[data-ssys-res-cpu-bar]');
    if (cpuEl) cpuEl.textContent = cpu.toFixed(1) + '%';
    if (cpuBar) cpuBar.style.width = Math.max(0, Math.min(100, cpu)) + '%';
  }
  function renderHardware() {
    const s = sysInfo(), err = sysError();
    const accel = pref('hardwareAcceleration') !== false;
    const pendingWhy = t('common.pendingWhy'), pending = '<span class="ref-mini-badge" title="' + esc(pendingWhy) + '">' + esc(t('common.pending')) + '</span>';
    if (!s && !err) return '<div class="ssys-page" data-ssys-page="hardware"><div class="ssys-card ssys-card-pad"><div class="ssys-loading">' + icon('refresh', 'sm spin') + '<span>' + esc(t('ssys.hw.loading')) + '</span></div></div></div>';
    if (!s) return '<div class="ssys-page" data-ssys-page="hardware"><div class="ssys-card ssys-card-pad"><div class="ssys-inline-state bad">' + icon('alert', 'sm') + '<span>' + esc(err || t('ssys.hw.readFailed')) + '</span><button class="btn outline xs" id="ssysHwRetry">' + esc(t('ssys.retry')) + '</button></div></div></div>';
    const ram = Number(s.memory_total || 0), avail = Number(s.memory_available || 0), vram = Number(s.vram_total || 0);
    const used = Math.max(0, ram - avail), pct = ram ? Math.min(100, Math.round(used / ram * 100)) : 0;
    const cpuPct = Number(s.cpu_usage || 0);
    const unknown = t('ssys.hw.unknown');
    const gpuStatus = s.gpu_count ? t('ssys.hw.gpuCount', { n: s.gpu_count }) : (s.gpu_name ? t('ssys.hw.gpuCount', { n: 1 }) : t('ssys.hw.gpuNone'));
    const updated = s.updated_at ? t('ssys.hw.updatedAt', { time: String(s.updated_at).replace('T', ' ').slice(0, 19) }) : '';
    return '<div class="ssys-page" data-ssys-page="hardware">' +
      '<div class="ssys-hw-top">' +
        '<div class="ssys-hw-col"><div class="ssys-hw-col-title">CPU ' + qmark(t('ssys.hw.cpuTip')) + (s.cpu_name ? '<span class="ssys-compat">' + icon('check', 'sm') + esc(t('ssys.hw.detected')) + '</span>' : '<span class="ssys-compat muted">' + esc(t('ssys.notReported')) + '</span>') + '</div><div class="ssys-card"><div class="ssys-kv"><span class="k">' + esc(t('ssys.hw.name')) + '</span><span class="v">' + esc(s.cpu_name || unknown) + '</span></div><div class="ssys-kv"><span class="k">' + esc(t('ssys.hw.architecture')) + '</span><span class="v"><span class="badge outline">' + esc(s.arch || unknown) + '</span><span class="badge outline">' + esc(t('ssys.hw.logicalCores', { n: s.cores || '?' })) + '</span></span></div></div></div>' +
        '<div class="ssys-hw-col"><div class="ssys-hw-col-title">' + esc(t('ssys.hw.memoryTitle')) + ' ' + qmark(t('ssys.hw.memoryTip')) + '</div><div class="ssys-card"><div class="ssys-kv"><span class="k">RAM</span><span class="v">' + (ram ? bytes(ram) : unknown) + '</span></div><div class="ssys-kv"><span class="k">VRAM</span><span class="v">' + (vram ? bytes(vram) : unknown) + '</span></div></div></div>' +
      '</div>' +
      section('GPU ' + pending, '<div class="ssys-card ssys-card-pad"><div class="ssys-gpu-detected"><span>' + esc(gpuStatus) + '</span><span class="grow"></span><button class="btn outline xs" id="ssysHwRefresh">' + icon('refresh', 'sm') + esc(t('ssys.refresh')) + '</button></div>' +
        '<div class="ssys-gpu-item"><span class="ssys-gpu-ic">' + icon('gpu') + '</span><span class="ssys-gpu-main"><span class="ssys-gpu-name">' + esc(s.gpu_name || t('ssys.hw.noGpu')) + '</span><span class="ssys-gpu-sub">' + esc(t('ssys.hw.gpuSubtitle', { size: vram ? bytes(vram) : unknown, vendor: s.gpu_vendor || t('ssys.hw.vendorUnknown') })) + '</span></span><span class="ssys-seg" role="group" aria-label="' + esc(t('ssys.hw.accelAria')) + '"><button type="button" data-ssys-accel="off" class="' + (accel ? '' : 'on') + '" disabled aria-disabled="true" title="' + esc(pendingWhy) + '">' + esc(t('ssys.hw.accelOff')) + '</button><button type="button" data-ssys-accel="on" class="' + (accel ? 'on' : '') + '" disabled aria-disabled="true" title="' + esc(pendingWhy) + '">' + esc(t('ssys.hw.accelOn')) + '</button></span></div>' +
        '<div class="ssys-row ssys-row-tight ssys-kv-row"><div class="ssys-row-main"><div class="ssys-row-title">' + esc(t('ssys.hw.kvTitle')) + '</div><div class="ssys-row-desc" data-ssys-kv-desc>' + esc(t('ssys.hw.kvLoading')) + '</div></div><label class="switch"><input type="checkbox" data-ssys-kv disabled aria-disabled="true" aria-label="' + esc(t('ssys.hw.kvTitle')) + '" aria-busy="true"><span></span></label></div>' +
      '</div>', '<span class="ssys-section-extra muted">' + esc(updated) + '</span>') +
      section(t('ssys.hw.resourceMonitor'), '<div class="ssys-res-grid"><div class="ssys-res-tile"><div class="ssys-res-top"><span>RAM + VRAM</span><span class="ssys-res-val" data-ssys-res-ram>' + bytes(used) + '</span></div><div class="ssys-meter"><i data-ssys-res-ram-bar style="width:' + pct + '%"></i></div><div class="ssys-res-sub" data-ssys-res-ram-sub>' + esc(t('ssys.hw.ramSummary', { avail: bytes(avail), total: bytes(ram) })) + '</div></div><div class="ssys-res-tile"><div class="ssys-res-top"><span>CPU</span><span class="ssys-res-val" data-ssys-res-cpu>' + cpuPct.toFixed(1) + '%</span></div><div class="ssys-meter cpu"><i data-ssys-res-cpu-bar style="width:' + Math.max(0, Math.min(100, cpuPct)) + '%"></i></div><div class="ssys-res-sub">' + esc(t('ssys.hw.liveFromApi')) + '</div></div></div>') +
      section(t('ssys.guard.title'), guardrailsHTML('hw')) +
      '<div class="ssys-flash" data-ssys-flash role="status" aria-live="polite"></div>' +
    '</div>';
  }
  function loadKvCachePreference(root) {
    const input = root.querySelector('[data-ssys-kv]');
    if (!input) return;
    const row = input.closest('.ssys-row'), desc = row && row.querySelector('[data-ssys-kv-desc]');
    AS.api('/api/settings').then(function (result) {
      if (!root.isConnected || !input.isConnected) return;
      const saved = result && result.settings && result.settings.kv_cache_gpu;
      if (typeof saved !== 'boolean') throw new Error(t('ssys.hw.kvUnsupported'));
      cache.settings = result; cache.settingsAt = Date.now(); cache.settingsError = '';
      setPref('kvCacheGpu', saved);
      input.checked = saved;
      input.disabled = false;
      input.removeAttribute('aria-disabled');
      input.removeAttribute('aria-busy');
      if (desc) desc.textContent = t('ssys.hw.kvDesc');
      input.onchange = async function () {
        const wanted = input.checked;
        input.disabled = true;
        input.setAttribute('aria-busy', 'true');
        const savedResult = await putSettings({ kv_cache_gpu: wanted }, root, wanted ? t('ssys.hw.kvOnFlash') : t('ssys.hw.kvOffFlash'));
        if (!input.isConnected) return;
        if (savedResult && savedResult.settings && typeof savedResult.settings.kv_cache_gpu === 'boolean') {
          input.checked = savedResult.settings.kv_cache_gpu;
          setPref('kvCacheGpu', input.checked);
        } else {
          input.checked = !wanted;
        }
        input.disabled = false;
        input.removeAttribute('aria-busy');
      };
    }).catch(function (error) {
      if (!root.isConnected || !input.isConnected) return;
      const message = (error && error.message) || t('ssys.readFailed');
      cache.settingsError = message; cache.settingsAt = Date.now();
      input.checked = false; input.disabled = true; input.setAttribute('aria-disabled', 'true'); input.removeAttribute('aria-busy');
      if (desc) desc.textContent = t('ssys.hw.kvReadFailed') + '：' + message;
      flash(root, t('ssys.hw.kvReadFailed') + '：' + message, 'bad');
    });
  }
  function bindHardware(root) {
    const retry = root.querySelector('#ssysHwRetry');
    if (retry) retry.onclick = function () { retry.disabled = true; AS.api('/api/system').then(function (info) { settingsState().sys = info; settingsState().sysError = ''; repaint(root); }).catch(function (error) { settingsState().sysError = (error && error.message) || t('ssys.readFailed'); repaint(root); }); };
    const refresh = root.querySelector('#ssysHwRefresh'); if (refresh) refresh.onclick = function () { refresh.disabled = true; AS.api('/api/system').then(function (info) { settingsState().sys = info; settingsState().sysError = ''; repaint(root); }).catch(function (error) { settingsState().sysError = (error && error.message) || t('ssys.readFailed'); repaint(root); }); };
    bindGuardrails(root);
    loadKvCachePreference(root);
  }

  /* ---------- about ---------- */
  function ensureUpdate(root, force) {
    const s = settingsState();
    if (!force && s.update) { cache.updateError = ''; return; }
    if (cache.loading.update) return;
    if (!force && cache.updateError) return;
    cache.loading.update = true;
    AS.api('/api/update/config').then(function (u) {
      s.update = u; s.runtime = u; s.runtimeError = ''; cache.updateError = '';
      if (settingsState().page === 'about') repaint(root);
    }).catch(function (error) {
      const message = (error && error.message) || t('ssys.about.updateReadFailed');
      s.runtimeError = message; cache.updateError = message;
      if (settingsState().page === 'about') repaint(root);
    }).finally(function () { cache.loading.update = false; });
  }
  function aboutFacts() {
    const e = engine(), srv = AS.server || {}, upd = settingsState().update || {};
    const st = e.status || {};
    const engineLabel = e.ready ? t('ssys.about.engineReady') : e.state === 'loading' ? t('ssys.about.engineLoading') : e.error ? t('ssys.about.engineError') : (st.state || t('ssys.about.engineDisconnected'));
    const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || t('ssys.hw.unknown');
    return {
      version: version(), engineLabel: engineLabel, model: e.modelId || AS.state.activeModel || '',
      server: srv.base_url || '', update: upd.repo_url ? upd.repo_url + ' · ' + (upd.branch || 'main') : '', platform: platform
    };
  }
  function renderAbout() {
    const f = aboutFacts();
    const updateError = !f.update && cache.updateError;
    const updateValue = updateError
      ? '<span class="ssys-inline-state bad" role="status">' + icon('alert', 'sm') + '<span>' + esc(t('ssys.about.updateReadFailed')) + '：' + esc(updateError) + '</span><button type="button" class="btn outline xs" id="ssysAboutRetry">' + esc(t('settings.update.retry')) + '</button></span>'
      : esc(f.update || t('ssys.about.noUpdateSource'));
    const rows = [
      [t('ssys.about.appVersion'), esc('Aila Studio ' + f.version)],
      [t('ssys.about.localService'), esc(f.server || t('ssys.about.notConnected'))],
      [t('ssys.about.inferenceEngine'), esc(f.engineLabel + (f.model ? ' · ' + f.model : ''))],
      [t('ssys.about.updateChannel'), updateValue],
      [t('ssys.about.dataStorage'), esc('localStorage · aila-studio-state-v1')],
      [t('ssys.about.platform'), esc(f.platform)]
    ];
    return '<div class="ssys-page" data-ssys-page="about">' +
      '<div class="ssys-about-hero"><div class="ssys-about-mark"><img src="brand/aila-app-icon.svg" alt=""></div><div class="ssys-about-id"><div class="ssys-about-name">Aila Studio</div><div class="ssys-about-sub">' + esc(t('ssys.about.localWorkbench', { version: f.version })) + '</div></div><span class="grow"></span><button class="btn outline sm" id="ssysAboutCopy">' + icon('copy', 'sm') + esc(t('ssys.about.copyInfo')) + '</button></div>' +
      section(esc(t('ssys.about.components')), '<div class="ssys-card">' + rows.map(function (row) { return '<div class="ssys-kv ssys-kv-row"><span class="k">' + esc(row[0]) + '</span><span class="v">' + row[1] + '</span></div>'; }).join('') + '</div>') +
      '<div class="ssys-note">' + esc(t('ssys.about.storageNote')) + '</div>' +
      '<div class="ssys-flash" data-ssys-flash role="status" aria-live="polite"></div>' +
    '</div>';
  }
  function bindAbout(root) {
    ensureUpdate(root);
    const retry = root.querySelector('#ssysAboutRetry');
    if (retry) retry.onclick = function () {
      retry.disabled = true; cache.updateError = ''; ensureUpdate(root, true);
    };
    const copy = root.querySelector('#ssysAboutCopy');
    if (copy) copy.onclick = function () {
      const f = aboutFacts();
      const text = [
        'Aila Studio ' + f.version,
        t('ssys.about.copy.localService', { value: f.server || t('ssys.about.notConnected') }),
        t('ssys.about.copy.inferenceEngine', { value: f.engineLabel + (f.model ? ' · ' + f.model : '') }),
        t('ssys.about.copy.updateChannel', { value: f.update || (cache.updateError ? t('ssys.about.updateReadFailed') + ': ' + cache.updateError : t('ssys.about.noUpdateSource')) }),
        t('ssys.about.copy.platform', { value: f.platform })
      ].join(String.fromCharCode(10));
      AS.copy(text, t('ssys.about.copySuccess'));
    };
  }

  /* ---------- public helpers + page registry ---------- */
  SS.imageCap = function () { return { enabled: pref('imageLimitEnabled') !== false, maxPx: clamp(pref('imageMaxPx'), 256, 16384) }; };
  SS.limitImage = function (width, height) {
    const cap = SS.imageCap();
    const w = Math.max(1, Number(width) || 1), h = Math.max(1, Number(height) || 1);
    const longest = Math.max(w, h);
    if (!cap.enabled || longest <= cap.maxPx) return { width: w, height: h, scale: 1 };
    const scale = cap.maxPx / longest;
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), scale: scale };
  };
  SS.guard = function (estimatedBytes) {
    const s = sysInfo();
    const mode = guardMode();
    const raw = Number(estimatedBytes);
    const size = isFinite(raw) && raw > 0 ? raw : 0;
    if (!s || mode === 'off') return { mode: mode, allowed: true, limit: null, reason: !s ? t('ssys.guard.reason.memoryUnavailable') : t('ssys.guard.reason.off') };
    const limit = guardLimit(s, mode);
    const allowed = !size || size <= limit || prefs().bypassWarnings === true;
    return { mode: mode, allowed: allowed, limit: limit, reason: allowed ? '' : t('ssys.guard.reason.overLimit', { mode: guardLabel(mode) }) };
  };
  SS.estimateModelBytes = estimateModelBytes;
  SS.guardMode = guardMode;
  AS.guardModelLoad = function (model) {
    const verdict = SS.guard(SS.estimateModelBytes(model || currentModel()));
    if (verdict.allowed) return true;
    try { if (typeof AS.toast === 'function') AS.toast(t('ssys.guard.title') + ' · ' + verdict.reason, 'warn', 5200); } catch (_) {}
    return false;
  };

  /* Shared polling already refreshes AS.settings.sys; repaint the visible monitor from it. */
  function paintLiveHardware() {
    const root = currentRoot(null);
    if (!root || !root.querySelector || !root.querySelector('[data-ssys-page="hardware"]')) return;
    paintResource(root);
  }
  function installRefreshSystemHook() {
    const refresh = AS.refreshSystem;
    if (typeof refresh !== 'function' || refresh.__ssysHardwareHook) return false;
    const wrapped = async function () {
      try { return await refresh.apply(this, arguments); }
      finally { paintLiveHardware(); }
    };
    wrapped.__ssysHardwareHook = true;
    AS.refreshSystem = wrapped;
    return true;
  }
  function installLoadGuard() {
    const open = AS.openLoadModal;
    if (typeof open !== 'function' || open.__ssysGuardWrapped) return false;
    const wrapped = function (model) {
      // Resident models are rejected by the loader itself (with an Eject-first explanation).
      // Do not let the memory estimate guard replace that explanation with an unrelated warning.
      const target = model || { id: (AS.state && AS.state.activeModel) || (AS.engine && (AS.engine.modelId || AS.engine.model)) || '', name: (AS.state && AS.state.activeModel) || (AS.engine && (AS.engine.modelId || AS.engine.model)) || '' };
      const resident = AS.modelPanel && typeof AS.modelPanel.isLive === 'function' && AS.modelPanel.isLive(target);
      if (!resident && !AS.guardModelLoad(model)) return false;
      return open.apply(this, arguments);
    };
    wrapped.__ssysGuardWrapped = true;
    AS.openLoadModal = wrapped;
    return true;
  }
  function installSystemHooks() { installLoadGuard(); installRefreshSystemHook(); }
  SS.installSystemHooks = installSystemHooks;
  if (typeof window.addEventListener === 'function') {
    if (document.readyState === 'complete') setTimeout(installSystemHooks, 0);
    else window.addEventListener('load', function () { setTimeout(installSystemHooks, 0); }, { once: true });
  }
  SS.pages['model-defaults'] = { render: renderModelDefaults, bind: bindModelDefaults };
  SS.pages['runtime'] = { render: renderRuntime, bind: bindRuntime };
  SS.pages['hardware'] = { render: renderHardware, bind: bindHardware };
  SS.pages['about'] = { render: renderAbout, bind: bindAbout };
})();
