/* Aila Studio · shared model inspector for the right sidebar.
   Used by Library and Server. It owns only presentation and view state;
   model facts come from AS.lib / the engine row, never from fixtures. */
(function () {
  'use strict';
  const AS = window.AS; if (!AS) return;
  const state = AS.state, $ = AS.$, $$ = AS.$$, esc = AS.esc, icon = AS.icon;
  const MP = AS.modelPanel = AS.modelPanel || {};
  MP.tabByModel = MP.tabByModel || Object.create(null);

  function humanize(raw) {
    const text = String(raw || ''); if (!text) return 'Model';
    // Runtime ids such as nomic-embed-text-v1.5 read as Nomic Embed Text v1.5.
    if (/^[a-z0-9]+(?:[-_.][a-z0-9]+)+$/.test(text) && /(embed|qwen|llama|gemma|bert|mistral|nomic|bge)/.test(text)) {
      return text.split(/[-_]+/).map(w => /^v\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    }
    return text;
  }
  MP.title = m => { m = m || {}; const explicit = m.display_name || m.displayName || m.title; return String(explicit || humanize(m.name || m.id || 'Model')); };
  MP.type = m => (m && (m.type || m.model_type)) || 'LLM';
  MP.isLLM = m => m && MP.type(m) === 'LLM';
  MP.contextLabel = raw => {
    const n = Number(raw) || 0;
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return String(n);
    const k = n / 1024;
    return (k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')) + 'K';
  };
  function modelMatches(m, values) {
    const id = String((m && (m.id || m.name)) || ''), name = String((m && m.name) || '');
    return values.some(function (value) { const key = String(value || ''); return !!key && (key === id || (!!name && key === name)); });
  }
  function loadingState(raw) { return ['loading', 'starting', 'initializing', 'warmup'].indexOf(String(raw || '').toLowerCase()) >= 0; }
  function instanceIds(i) { return [i && i.model_id, i && i.id, i && i.model, i && i.model_name]; }
  MP.isLoaded = function (m) {
    if (!m || !MP.isLLM(m)) return false;
    const eng = AS.engine || {};
    const instances = Array.isArray(eng.instances) ? eng.instances : [];
    if (instances.length) return instances.some(function (i) { return i && i.state !== 'loading' && (i.ready === true || i.state === 'ready') && modelMatches(m, instanceIds(i)); });
    if (!(eng.ready && eng.managed && eng.modelId)) return false;
    return modelMatches(m, [eng.modelId]);
  };
  // Loading is already resident: it consumes resources and its startup options are fixed too.
  MP.isLoading = function (m) {
    if (!m || !MP.isLLM(m)) return false;
    const eng = AS.engine || {}, instances = Array.isArray(eng.instances) ? eng.instances : [];
    if (instances.length) return instances.some(function (i) { return i && i.ready !== true && loadingState(i.state || i.status) && modelMatches(m, instanceIds(i)); });
    // Legacy/global bridges have no per-instance inventory. A loading global engine cannot load another model.
    const status = eng.status || {}, raw = eng.state || status.state || status.status;
    if (!(eng.loading === true || loadingState(raw))) return false;
    const ids = [eng.modelId, eng.model, status.model_id, status.modelId, status.model].filter(Boolean);
    return !ids.length || modelMatches(m, ids);
  };
  // Ready or loading instances have fixed load-time parameters. They may be selected or ejected,
  // but their launch settings must not be presented as editable until they are unloaded.
  MP.isLive = function (m) {
    if (typeof m === 'string' || typeof m === 'number') m = { id: String(m), name: String(m) };
    if (!m || typeof m !== 'object') return false;
    if (MP.isLoaded(m) || MP.isLoading(m)) return true;
    const eng = AS.engine || {}, instances = Array.isArray(eng.instances) ? eng.instances : [];
    // Keep this independent from Use in New Chat: an external/single engine may be ready with a model
    // even though it is not chat-selectable through the managed instance list.
    if (instances.length) return instances.some(function (i) { return i && (i.ready === true || i.state === 'ready') && modelMatches(m, instanceIds(i)); });
    if (eng.ready === true || eng.state === 'ready') {
      const status = eng.status || {}, ids = [eng.modelId, eng.model, eng.model_id, eng.model_name, status.model_id, status.modelId, status.model, status.model_name].filter(Boolean);
      return !ids.length || modelMatches(m, ids);
    }
    return (Array.isArray(eng.models) ? eng.models : []).some(function (row) {
      return row && (row.loaded === true || row.ready === true || row.state === 'ready') && modelMatches(m, [row.id || row.model_id || row.name || row.model]);
    });
  };
  MP.canUse = m => !!(MP.isLLM(m) && MP.isLoaded(m));
  function useState(m) {
    const llm = !!MP.isLLM(m), configured = !!(m && m.configured === true);
    const ready = !!(AS.engine && AS.engine.ready), canUse = MP.canUse(m);
    let title = 'Chat requires a language model';
    if (llm && !canUse) title = ready ? 'Load this local model to use it in a conversation' : 'Load this local model before using it in a new conversation';
    else if (canUse) title = 'Use this model in a new conversation';
    return { llm, configured, ready, canUse, title };
  }
  MP.tabs = m => ['info', 'load'].concat(MP.isLLM(m) ? ['inference'] : []);
  MP.tabKey = (scope, m) => String(scope || 'model') + ':' + String((m && m.id) || '');
  MP.tabFor = (scope, m) => { const t = MP.tabByModel[MP.tabKey(scope, m)]; return MP.tabs(m).indexOf(t) >= 0 ? t : 'info'; };
  MP.setTab = (scope, m, tab) => { if (MP.tabs(m).indexOf(tab) >= 0) MP.tabByModel[MP.tabKey(scope, m)] = tab; };
  MP.id = (scope, kind, value) => String(scope) + 'Model' + kind + String(value || '').replace(/[^a-zA-Z0-9]/g, '');

  MP.primaryFile = m => {
    if (m && m.file) return String(m.file);
    const files = m && Array.isArray(m.files) ? m.files : [];
    const best = files.slice().sort((a, b) => (Number(b && b.size) || 0) - (Number(a && a.size) || 0))[0];
    return best && best.name ? String(best.name) : '';
  };
  MP.apiId = m => {
    m = m || {};
    if (m.api_identifier || m.apiIdentifier) return String(m.api_identifier || m.apiIdentifier);
    const id = String(m.id || m.name || 'local-model').split('/').pop();
    return MP.type(m) === 'Embedding' ? 'text-embedding-' + id : id;
  };
  MP.domain = m => {
    m = m || {};
    if (m.domain) return String(m.domain);
    const t = MP.type(m);
    return t === 'Embedding' ? 'embedding' : t === 'Drafter' ? 'draft' : t === 'LLM' ? 'llm' : String(t || 'unknown').toLowerCase();
  };
  function formatOf(m) {
    if (m.format) return String(m.format);
    const f = MP.primaryFile(m); const ext = (f.match(/\.([a-z0-9]+)$/i) || [])[1];
    return ext ? ext.toUpperCase() : '—';
  }
  function formatBytes(n) {
    n = Number(n) || 0; if (n <= 0) return '—';
    if (n < 1024) return Math.round(n) + ' B';
    // Reference model cards use a fixed two-decimal disk figure (84.11 MB, 1.94 GB).
    const units = ['KB', 'MB', 'GB', 'TB']; let at = -1;
    do { n /= 1024; at++; } while (n >= 1024 && at < units.length - 1);
    return n.toFixed(2) + ' ' + units[at];
  }
  function capsOf(m) {
    let c = m.capabilities != null ? m.capabilities : (m.caps != null ? m.caps : m.capability);
    if (typeof c === 'string') c = c.split(/[,\s]+/).filter(Boolean);
    return Array.isArray(c) ? c.map(String).filter(Boolean) : [];
  }
  function capView(c) {
    const k = String(c).toLowerCase().replace(/[-\s]+/g, '_');
    if (k === 'vision' || k === 'multimodal') return { short: 'V', label: 'Vision', glyph: 'eye' };
    if (k === 'tool_use' || k === 'tools' || k === 'function_calling') return { short: 'T', label: 'Tool Use', glyph: 'tool' };
    if (k === 'reasoning' || k === 'thinking') return { short: 'R', label: 'Reasoning', glyph: 'bot' };
    return { short: String(c).slice(0, 1).toUpperCase(), label: String(c).replace(/_/g, ' '), glyph: 'check' };
  }

  MP.head = function (m, opts) {
    opts = opts || {};
    const title = m ? MP.title(m) : (opts.fallbackTitle || 'Model Details');
    const glyph = m ? (MP.type(m) === 'Embedding' ? 'list' : MP.type(m) === 'Drafter' ? 'zap' : 'cube') : (opts.glyph || 'info');
    return '<header class="mi-head' + (opts.className ? ' ' + opts.className : '') + '">' +
      '<div class="mi-title li-id"><span class="mi-title-glyph">' + icon(glyph, 'sm') + '</span><h3 title="' + esc(title) + '">' + esc(title) + '</h3></div>' +
      (m ? '<button type="button" class="mi-more" data-mi-more aria-label="More model actions" title="More actions">' + icon('more', 'sm') + '</button>' : '') +
      (opts.dismiss ? '<button type="button" class="mi-dismiss li-dismiss" id="libInfoDismiss" title="收起右侧栏" aria-label="收起右侧栏">' + icon('chevronright', 'sm') + '</button>' : '') +
    '</header>';
  };

  MP.actions = function (m, mode) {
    if (mode !== 'library') return '';
    const s = useState(m);
    return '<div class="mi-actions">' +
      '<button type="button" class="mi-action" data-mi-act="use" title="' + esc(s.title) + '"' + (s.canUse ? '' : ' disabled') + '>' + icon('play', 'sm') + '<span>Use in New Chat</span></button>' +
      (MP.isLive(m) ? '' : '<button type="button" class="mi-action" data-mi-act="load" title="Open load settings">' + icon('code', 'sm') + '<span>Load Model</span></button>') +
    '</div>';
  };

  MP.tabsHTML = function (scope, m, tab) {
    const labels = { info: ['Info', 'list'], load: ['Load', 'download'], inference: ['Inference', 'zap'] };
    return '<div class="mi-tabs" role="tablist" aria-label="Model views">' + MP.tabs(m).map(id => {
      const on = id === tab, l = labels[id];
      return '<button type="button" role="tab" class="mi-tab' + (on ? ' active' : '') + '" id="' + MP.id(scope, 'Tab', id) + '" aria-selected="' + on + '" aria-controls="' + MP.id(scope, 'Pane', id) + '" tabindex="' + (on ? '0' : '-1') + '" data-mi-tab="' + id + '">' + icon(l[1], 'sm') + '<span>' + l[0] + '</span></button>';
    }).join('') + '</div>';
  };

  function factsHTML(m, mode) {
    const rows = [];
    const val = (text, extra, tip) => '<dd><span class="mi-value' + (extra ? ' ' + extra : '') + '" title="' + esc(tip != null ? tip : text) + '">' + esc(text) + '</span></dd>';
    rows.push('<div class="mi-fact li-fact"><dt>Model</dt>' + val(String(m.repo || m.repo_id || m.id || m.name || '—')) + '</div>');
    const fullFile = mode === 'library' && state.prefs.showFilenames !== false;
    rows.push('<div class="mi-fact li-fact"><dt>File</dt>' + val(MP.primaryFile(m) || '—', fullFile ? 'mi-filename-full' : '') + '</div>');
    rows.push('<div class="mi-fact li-fact"><dt>Format</dt>' + val(formatOf(m)) + '</div>');
    rows.push('<div class="mi-fact li-fact"><dt>Quantization</dt>' + val(String(m.quantization || m.quant || '—')) + '</div>');
    rows.push('<div class="mi-fact li-fact"><dt>Arch</dt>' + val(String(m.architecture || m.arch || '—')) + '</div>');
    const ctxRaw = m.context_max != null ? m.context_max : m.contextMax;
    const ctx = MP.contextLabel(ctxRaw);
    rows.push('<div class="mi-fact li-fact"><dt>Context</dt>' + val(ctx || '—', '', ctx ? String(ctxRaw) : undefined) + '</div>');
    const caps = capsOf(m);
    if (caps.length) rows.push('<div class="mi-fact li-fact"><dt>Capabilities</dt><dd><span class="mi-caps">' + caps.map(raw => { const c = capView(raw); return '<span class="mi-cap" title="' + esc(c.label) + '" aria-label="' + esc(c.label) + '">' + icon(c.glyph, 'sm') + '<span>' + esc(c.short) + '</span></span>'; }).join('') + '</span></dd></div>');
    rows.push('<div class="mi-fact li-fact"><dt>Domain</dt>' + val(MP.domain(m)) + '</div>');
    rows.push('<div class="mi-fact li-fact"><dt>Size on disk</dt>' + val(formatBytes(m.size_bytes != null ? m.size_bytes : m.size)) + '</div>');
    return '<dl class="mi-facts">' + rows.join('') + '</dl>';
  }

  function infoHTML(m, mode) {
    let html = '<section class="mi-section mi-information"><h3>' + icon('info', 'sm') + '<span>Model Information</span></h3>' + factsHTML(m, mode) + '</section>';
    if (mode === 'server') {
      const api = MP.apiId(m);
      const srv = AS.server || {}, eng = AS.engine || {};
      // Server status payloads differ slightly between shells; enabled and status are authoritative.
      const online = srv.enabled !== false && srv.ok !== false && !/stop|disable|offline|error/i.test(String(srv.status || ''));
      let title = 'The local server is not running', desc = 'Start the server to be able to access the model through the API.';
      if (online && eng.ready) { title = 'The local server is running'; desc = 'Use this identifier with the OpenAI-compatible API.'; }
      else if (online && !eng.ready) { title = 'The local server is waiting for a model'; desc = 'Load or start a model to use it through the API.'; }
      html += '<section class="mi-section mi-api"><h3>' + icon('link', 'sm') + '<span>API Usage</span></h3>' +
        '<div class="mi-api-label">API Model Identifier</div>' +
        '<div class="mi-api-id"><code title="' + esc(api) + '">' + esc(api) + '</code><button type="button" class="mi-copy li-copy" data-mi-copy-api aria-label="Copy API model identifier" title="Copy API model identifier">' + icon('copy', 'sm') + '</button></div>' +
        '<div class="mi-api-state' + (online && eng.ready ? ' is-online' : '') + '"><strong>' + title + '</strong><p>' + desc + '</p></div>' +
      '</section>';
    }
    return '<div class="mi-pane mi-info-pane" role="tabpanel" id="' + MP.id(mode === 'server' ? 'dev' : 'lib', 'Pane', 'info') + '" aria-labelledby="' + MP.id(mode === 'server' ? 'dev' : 'lib', 'Tab', 'info') + '">' + html + '</div>';
  }

  function loadHTML(m, mode) {
    const scope = mode === 'server' ? 'dev' : 'lib';
    const loading = MP.isLoading(m) || (mode === 'server' && m.loading === true && !m.loaded);
    const live = !loading && (mode === 'server' ? !!m.loaded : MP.isLive(m));
    const configured = m.configured === true;
    const stateText = live ? 'Loaded · parameters locked' : loading ? 'Loading · parameters locked' : 'Ready to load';
    const detail = live ? 'This instance is resident. Its runtime parameters are fixed; eject it before editing load settings.' : loading ? 'This model is still starting. Wait for it to become ready or cancel it before editing load settings.' : configured ? 'This model is the configured default and can be loaded alongside other models.' : 'Open the load dialog to choose runtime options; loaded models stay resident.';
    const actions = (live || loading ? '' : '<button type="button" class="mi-primary" data-mi-act="load">' + icon('sliders', 'sm') + '<span>Load Settings</span></button>') +
      (mode === 'server' && live && AS.engine && AS.engine.managed ? '<button type="button" class="mi-secondary danger" data-mi-act="unload">Unload</button>' : '');
    return '<div class="mi-pane" role="tabpanel" id="' + MP.id(scope, 'Pane', 'load') + '" aria-labelledby="' + MP.id(scope, 'Tab', 'load') + '">' +
      '<section class="mi-section"><h3>' + icon('download', 'sm') + '<span>' + (live || loading ? 'Runtime' : 'Load Model') + '</span></h3>' +
        '<div class="mi-state-card' + (live ? ' is-loaded' : '') + '"><span class="mi-state-ico">' + icon(live ? 'check' : loading ? 'refresh' : 'cpu', 'sm') + '</span><div><strong>' + stateText + '</strong><p>' + detail + '</p></div></div>' +
        '<dl class="mi-facts mi-load-facts"><div class="mi-fact"><dt>Format</dt><dd><span class="mi-value" title="' + esc(formatOf(m)) + '">' + esc(formatOf(m)) + '</span></dd></div><div class="mi-fact"><dt>Quantization</dt><dd><span class="mi-value" title="' + esc(String(m.quantization || '—')) + '">' + esc(String(m.quantization || '—')) + '</span></dd></div><div class="mi-fact"><dt>Size on disk</dt><dd><span class="mi-value">' + esc(formatBytes(m.size_bytes != null ? m.size_bytes : m.size)) + '</span></dd></div></dl>' +
        (actions ? '<div class="mi-pane-actions">' + actions + '</div>' : '') +
      '</section></div>';
  }

  function inferenceHTML(m, mode) {
    const scope = mode === 'server' ? 'dev' : 'lib';
    const s = useState(m);
    let statusTitle = 'Chat is unavailable';
    let statusDetail = 'This model type does not accept chat messages.';
    if (s.llm && !s.canUse && !s.ready) { statusTitle = 'Not loaded'; statusDetail = 'Load this model first, then use it in a new conversation with your saved parameters.'; }
    else if (s.llm && MP.isLoading(m)) { statusTitle = 'Loading · parameters locked'; statusDetail = 'Wait for this instance to become ready or cancel loading before changing its runtime options.'; }
    else if (s.llm && !s.canUse && !MP.isLive(m)) { statusTitle = 'Not loaded'; statusDetail = 'Open Load Settings to start a managed engine instance for this model. Other loaded models stay available.'; }
    else if (s.canUse) { statusTitle = 'Ready for conversation'; statusDetail = 'Open this model in a new conversation with your saved parameters.'; }
    return '<div class="mi-pane" role="tabpanel" id="' + MP.id(scope, 'Pane', 'inference') + '" aria-labelledby="' + MP.id(scope, 'Tab', 'inference') + '">' +
      '<section class="mi-section"><h3>' + icon('zap', 'sm') + '<span>Inference</span></h3>' +
        '<div class="mi-state-card"><span class="mi-state-ico">' + icon('bot', 'sm') + '</span><div><strong>' + statusTitle + '</strong><p>' + statusDetail + '</p></div></div>' +
        '<div class="mi-pane-actions"><button type="button" class="mi-primary" data-mi-act="openchat" title="' + esc(s.title) + '"' + (s.canUse ? '' : ' disabled') + '>' + icon('play', 'sm') + '<span>Use in New Chat</span></button></div>' +
      '</section></div>';
  }

  MP.pane = function (scope, m, tab) {
    const mode = scope === 'dev' ? 'server' : 'library';
    if (tab === 'load') return loadHTML(m, mode);
    if (tab === 'inference') return inferenceHTML(m, mode);
    return infoHTML(m, mode);
  };

  MP.openMore = function (anchor, scope, m, opts) {
    opts = opts || {};
    const r = anchor.getBoundingClientRect();
    const items = [{ title: '模型操作' }, { label: '复制模型标识符', icon: 'code', onClick: () => AS.copy(MP.apiId(m), '已复制模型标识符') }];
    if (m.path) items.push({ label: '复制模型目录', icon: 'folder', onClick: () => AS.copy(m.path, '已复制模型目录') });
    if (scope === 'lib') items.push({ label: '完整详情', icon: 'info', onClick: () => AS.openModelDetails(m) });
    if (opts.extra) items.push.apply(items, opts.extra);
    AS.openMenu(items, r.right - 204, r.bottom + 6, { minWidth: 204, flip: true });
  };

  MP.bind = function (root, cfg) {
    root = root || document; const m = cfg.model, scope = cfg.scope; if (!m) return;
    const before = () => { if (cfg.before) cfg.before(); };
    const apply = tab => { MP.setTab(scope, m, tab); cfg.rerender(); const next = $('#' + MP.id(scope, 'Tab', tab)); if (next) next.focus({ preventScroll: true }); };
    const list = $$('.mi-tabs [data-mi-tab]', root);
    list.forEach(b => {
      b.onclick = () => { before(); apply(b.dataset.miTab); };
      b.onkeydown = e => {
        const order = MP.tabs(m), at = order.indexOf(b.dataset.miTab); let next = -1;
        if (e.key === 'ArrowRight') next = (at + 1) % order.length; else if (e.key === 'ArrowLeft') next = (at - 1 + order.length) % order.length;
        else if (e.key === 'Home') next = 0; else if (e.key === 'End') next = order.length - 1;
        if (next >= 0) { e.preventDefault(); before(); apply(order[next]); }
      };
    });
    const more = $('[data-mi-more]', root);
    if (more) more.onclick = () => { before(); MP.openMore(more, scope, m, cfg); };
    $$('[data-mi-copy-api]', root).forEach(b => b.onclick = () => { before(); AS.copy(MP.apiId(m), '已复制 API 模型标识符'); });
    $$('[data-mi-act]', root).forEach(b => b.onclick = () => { if (b.disabled) return; before(); if (cfg.onAction) cfg.onAction(b.dataset.miAct, m); });
  };
})();
