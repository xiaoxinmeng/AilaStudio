/* Aila Studio · core utilities, state and design primitives */
(function () {
  'use strict';
  const AS = window.AS = {};
  const $ = AS.$ = (s, r = document) => r.querySelector(s);
  const $$ = AS.$$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  AS.icon = (name, cls = '') => '<svg class="icon ' + cls + '" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  AS.esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  AS.uid = (p = 'id') => p + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  AS.debounce = (fn, ms = 200) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  AS.eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  AS.clone = v => JSON.parse(JSON.stringify(v));
  const DEFAULT_PARAMS = {
    temperature: 0.8, max_tokens: 512, limitEnabled: false, top_p: 0.95, topPEnabled: true,
    top_k: 40, topKEnabled: true, repetition_penalty: 1.1, repEnabled: true,
    presence_penalty: 0, presenceEnabled: false, frequency_penalty: 0, frequencyEnabled: false,
    min_p: 0.05, minPEnabled: true, context_length: 4096, contextOverflow: 'middle',
    cpuThreads: 4, stopStrings: [], reasoningEnabled: false, visionEnabled: false, reasoningMode: 'unrestricted',
    reasoningBudget: 2048, reasoningEffort: 'high', systemPrompt: '',
    structuredEnabled: false, structuredSchema: ''
  };
  const DEFAULT_PREFS = {
    theme: 'light', view: 'markdown', fontSize: 13, fontWeight: 400, genInfo: 'last',
    scrollTop: false, autolatch: false, bubble: false, fixedWidth: true, streamScrollbar: true,
    reasoningDefaultOpen: false, vignette: false, developerMode: false,
    startupDownloads: false, openDownloadsOnStart: false, alwaysLoader: false, showFilenames: false, hfProxy: true, confirmPreset: false, generalDefaultsRev: 2, unloadBeforeLoad: false, trashChats: true,
    localServer: true, language: 'zh-CN', defaultContext: 4096, contextMode: 'custom',
    guardMode: 'balanced', bypassWarnings: false, runtimeChannel: 'stable', allowUpdate: true,
    jitEnabled: true, jitTTL: 60, jitDefaultsRev: 1, runtimeLogLevel: 'info', navPosition: 'top',
    hardwareAcceleration: true, kvCacheGpu: true,
    showDebugBlocks: true, showResourceWidget: true, presetLoadConfigs: false, chatManualLoad: false
  };
  AS.DEFAULT_PARAMS = DEFAULT_PARAMS;
  AS.DEFAULT_PREFS = DEFAULT_PREFS;

  function isRecord(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  // Merge only fields whose persisted type matches the default; extensions owned by
  // feature modules stay intact, while malformed known fields fall back safely.
  function normalizeTyped(defaults, source) {
    const src = isRecord(source) ? source : {};
    const out = {};
    for (const key of Object.keys(defaults)) {
      const d = defaults[key], v = src[key];
      if (Array.isArray(d)) out[key] = Array.isArray(v) ? v.filter(x => typeof x === 'string') : d.slice();
      else if (d === null) out[key] = v === null || typeof v === 'string' ? v : null;
      else if (typeof v === typeof d && (typeof d !== 'number' || Number.isFinite(v))) out[key] = v;
      else out[key] = d;
    }
    for (const key of Object.keys(src)) {
      if (Object.prototype.hasOwnProperty.call(defaults, key) || key === '__proto__') continue;
      Object.defineProperty(out, key, { value: src[key], enumerable: true, configurable: true, writable: true });
    }
    return out;
  }
  function normalizeParams(source) { return normalizeTyped(DEFAULT_PARAMS, source); }
  function normalizePresets(list) {
    const presets = (Array.isArray(list) ? list : [])
      .filter(p => isRecord(p) && typeof p.id === 'string' && p.id.trim() && isRecord(p.params))
      .map(p => ({ ...p, params: normalizeParams(p.params) }));
    return presets.length ? presets : freshState().presets;
  }
  function normalizeConversations(list) {
    return (Array.isArray(list) ? list : []).filter(isRecord).map(c => ({
      ...c,
      messages: Array.isArray(c.messages) ? c.messages.filter(isRecord).map(m => ({ ...m })) : [],
      notes: Array.isArray(c.notes) ? c.notes.filter(isRecord).map(n => ({ ...n })) : [],
      folderId: typeof c.folderId === 'string' && c.folderId ? c.folderId : null
    }));
  }
  function freshState() {
    return {
      v: 1, prefs: { ...DEFAULT_PREFS }, params: { ...DEFAULT_PARAMS, stopStrings: [] },
      presets: [{ id: 'default', name: '默认', builtin: true, params: { ...DEFAULT_PARAMS, stopStrings: [] } }],
      activePresetId: 'default', conversations: [], currentId: null, folders: [],
      ui: { view: 'chat', currentId: null, sidebarHidden: false, paramsOpen: true, paramsTab: 'sliders', chatSearch: '', expandedFolders: [], libFilter: 'all', libSearch: '', discoverOpen: false, serverPage: 'developer-overview' },
      serverPage: 'developer-overview', activeModel: '', activeInstanceId: '', downloads: []
    };
  }
  function loadState() {
    const s = freshState();
    let old = null;
    try {
      const raw = localStorage.getItem('aila-studio-state-v1');
      if (raw) old = JSON.parse(raw);
    } catch (_) { old = null; } /* damaged JSON falls back to fresh defaults */
    try {
      if (isRecord(old)) {
        let oldPrefs = isRecord(old.prefs) ? old.prefs : null;
        // One-time revision of the General defaults: older builds shipped full filenames on
        // and did not have the proxy switch. Preserve every other user choice.
        if (oldPrefs && oldPrefs.generalDefaultsRev !== 2) {
          oldPrefs = { ...oldPrefs, generalDefaultsRev: 2 };
          if (oldPrefs.showFilenames === true) oldPrefs.showFilenames = false;
        }
        // The JIT controls were placeholders before idle auto-unload was wired.
        // Migrate their placeholder values once to LM Studio-compatible defaults.
        if (oldPrefs && oldPrefs.jitDefaultsRev !== 1) {
          oldPrefs = { ...oldPrefs, jitDefaultsRev: 1, jitEnabled: true, jitTTL: 60 };
        }
        s.prefs = normalizeTyped(DEFAULT_PREFS, oldPrefs || {});
        s.params = normalizeParams(old.params);
        s.presets = normalizePresets(old.presets);
        s.conversations = normalizeConversations(old.conversations);
        s.folders = Array.isArray(old.folders) ? old.folders.filter(f => isRecord(f) && typeof f.id === 'string' && f.id.trim()) : [];
        if (typeof old.activePresetId === 'string') s.activePresetId = old.activePresetId;
        if (typeof old.currentId === 'string') s.currentId = old.currentId;
        if (typeof old.activeModel === 'string') s.activeModel = old.activeModel;
        if (typeof old.activeInstanceId === 'string') s.activeInstanceId = old.activeInstanceId;
        // Legacy state.models is intentionally not restored; AS.engine.models owns model availability.
        if (Array.isArray(old.downloads)) s.downloads = old.downloads.filter(isRecord);
        if (typeof old.serverPage === 'string' && old.serverPage) s.serverPage = old.serverPage;
        const uiDefaults = { ...freshState().ui, serverPage: s.serverPage };
        if (isRecord(old.ui)) s.ui = normalizeTyped(uiDefaults, old.ui);
        else s.ui = uiDefaults;
        delete s.ui.currentId;
        if (!s.conversations.length && Array.isArray(old.chats)) {
          const now = Date.now();
          s.conversations = old.chats.filter(c => isRecord(c) && Array.isArray(c.messages)).map(c => ({
            id: typeof c.id === 'string' && c.id ? c.id : AS.uid('c'),
            title: typeof c.title === 'string' && c.title ? c.title : '新聊天',
            messages: c.messages.filter(isRecord).map(m => ({ ...m, id: typeof m.id === 'string' && m.id ? m.id : AS.uid('m') })),
            notes: [], createdAt: c.createdAt || now, updatedAt: now
          }));
          s.conversations = normalizeConversations(s.conversations);
        }
      }
      if (s.activePresetId !== '' && !s.presets.some(p => p.id === s.activePresetId)) s.activePresetId = s.presets[0].id;
      s.serverPage = s.ui.serverPage || s.serverPage || 'developer-overview';
      return s;
    } catch (_) { return freshState(); } /* never let malformed persisted state abort core.js */
  }
  const state = AS.state = loadState();
  AS.saveNow = () => { try { localStorage.setItem('aila-studio-state-v1', JSON.stringify(state)); } catch (e) { if (!AS._saveWarned) { AS._saveWarned = true; AS.toast('本地存储空间不足，部分会话可能未保存', 'warn', 5000); } } };
  AS.save = AS.debounce(AS.saveNow, 120);
  window.addEventListener('beforeunload', AS.saveNow);

  AS.activePreset = () => state.presets.find(p => p.id === state.activePresetId) || null;
  AS.isDirty = () => { const p = AS.activePreset(); return !!p && !AS.eq(state.params, p.params); };
  AS.current = () => state.conversations.find(c => c.id === state.currentId) || null;
  // The model belongs to the conversation, not just the engine. Older saved chats did
  // not have c.model, so recover it from the last assistant reply that recorded one.
  AS.conversationModel = (c) => {
    if (!c || typeof c !== 'object') return '';
    if (typeof c.model === 'string' && c.model.trim()) return c.model.trim();
    if (Array.isArray(c.messages)) {
      for (let i = c.messages.length - 1; i >= 0; i--) {
        const m = c.messages[i];
        if (m && m.role === 'assistant' && typeof m.model === 'string' && m.model.trim()) return m.model.trim();
      }
    }
    return '';
  };
  AS.rememberConversationModel = (id, c, instanceId) => {
    if (typeof id !== 'string' || !id.trim()) return '';
    const modelId = id.trim(); c = c || AS.current();
    if (c) c.model = modelId;
    state.activeModel = modelId;
    state.activeInstanceId = typeof instanceId === 'string' ? instanceId : '';
    AS.save();
    return modelId;
  };
  AS.restoreConversationModel = (c) => {
    c = c || AS.current();
    const modelId = c ? AS.conversationModel(c) : '';
    state.activeModel = modelId;
    state.activeInstanceId = '';
    if (c && modelId && c.model !== modelId) c.model = modelId;
    if (typeof AS.paintModelPicker === 'function') AS.paintModelPicker();
    return modelId;
  };
  AS.touch = (c) => { if (!c) return; c.updatedAt = Date.now(); AS.save(); };
  AS.newConversation = (initial = '') => {
    const now = Date.now();
    // A new chat can start on a model that is already ready; it never triggers a load.
    const eng = AS.engine;
    const inherit = state.activeModel && eng && eng.ready && Array.isArray(eng.models) && eng.models.some(m => m && m.id === state.activeModel) ? state.activeModel : '';
    const c = { id: AS.uid('c'), title: AS.truncate(initial.replace(/\s+/g, ' ').trim() || '新聊天', 42), model: inherit, messages: [], notes: [], folderId: state.ui.selectedFolder || null, createdAt: now, updatedAt: now };
    state.activeInstanceId = '';
    state.conversations.unshift(c); state.currentId = c.id; AS.save(); return c;
  };
  AS.truncate = (s, n) => Array.from(String(s || '')).length > n ? Array.from(String(s)).slice(0, n - 1).join('') + '…' : String(s || '');
  AS.bytes = (n) => { n = Number(n) || 0; if (n < 1024) return n + ' B'; const u = ['KB', 'MB', 'GB', 'TB']; let i = -1; do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1); return (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + ' ' + u[i]; };
  AS.estTokens = (s) => { s = String(s || ''); if (!s) return 0; let cjk = 0, other = 0; for (const ch of s) { if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/u.test(ch)) cjk++; else other++; } return Math.max(1, Math.round(cjk * 0.85 + other / 4)); };

  function callerAbortReason(signal) {
    if (signal && signal.reason !== undefined) return signal.reason;
    try { return new DOMException('The operation was aborted.', 'AbortError'); }
    catch (_) { const err = new Error('The operation was aborted.'); err.name = 'AbortError'; return err; }
  }
  // Persist a complete deleted record as a JSON backup in the real Windows Recycle Bin.
  AS.moveToSystemRecycleBin = async function (kind, item) {
    const result = await AS.api('/api/recycle-bin/move', { method: 'POST', body: { kind: kind, item: item }, timeout: 30000 });
    if (!result || result.recycled !== true) throw new Error('Windows 回收站未确认接收该备份');
    return result;
  };
  AS.api = async function (path, opts = {}) {
    const headers = { Accept: 'application/json', ...(opts.headers || {}) };
    const requestedTimeout = opts.timeout == null ? 15000 : Number(opts.timeout);
    const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? requestedTimeout : 0;
    const callerSignal = opts.signal || null;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const init = { method: opts.method || 'GET', headers, signal: controller ? controller.signal : callerSignal || undefined };
    const tok = window.AILA_TOKEN || localStorage.getItem('ailaStudioToken'); if (tok) headers['X-AILI-Token'] = tok;
    if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    let timer = 0, timedOut = false, onAbort = null, abortPromise = null, timeoutPromise = null;
    const timeoutError = () => { const err = new Error('请求超时，请检查 Aila Studio 本地服务'); err.code = 'timeout'; return err; };
    if (callerSignal) {
      abortPromise = new Promise((_, reject) => {
        onAbort = () => { const reason = callerAbortReason(callerSignal); if (controller) { try { controller.abort(reason); } catch (_) {} } reject(reason); };
        if (callerSignal.aborted) onAbort(); else callerSignal.addEventListener('abort', onAbort, { once: true });
      });
      abortPromise.catch(() => {});
    }
    if (timeoutMs) {
      timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true; const err = timeoutError();
          if (controller) { try { controller.abort(err); } catch (_) {} }
          reject(err);
        }, timeoutMs);
      });
      timeoutPromise.catch(() => {});
    }
    const withDeadline = promise => {
      const pending = [promise]; if (timeoutPromise) pending.push(timeoutPromise); if (abortPromise) pending.push(abortPromise);
      return pending.length === 1 ? promise : Promise.race(pending);
    };
    try {
      let res;
      try { res = await withDeadline(fetch(path, init)); }
      catch (e) {
        if (timedOut) throw timeoutError();
        if (callerSignal && callerSignal.aborted) throw callerAbortReason(callerSignal);
        if (e && e.name === 'AbortError') throw e;
        const err = new Error('无法连接 Aila Studio 本地服务'); err.code = 'network'; throw err;
      }
      const text = await withDeadline(res.text());
      let data = null;
      if (text) { try { data = JSON.parse(text); } catch (_) { data = null; } }
      if (!res.ok) { const e = new Error((data && data.error && (data.error.message || data.error.code)) || ('请求失败 (HTTP ' + res.status + ')')); e.status = res.status; e.code = data && data.error && data.error.code; e.detail = data; throw e; }
      return data;
    } finally {
      if (timer) clearTimeout(timer);
      if (callerSignal && onAbort) callerSignal.removeEventListener('abort', onAbort);
    }
  };

  AS.toast = (msg, type = 'info', ms = 2600) => {
    const root = $('#toastRoot'); if (!root) return;
    const el = document.createElement('div'); el.className = 'toast ' + (type === 'info' ? '' : type);
    el.innerHTML = AS.icon(type === 'error' ? 'alert' : type === 'warn' ? 'info' : type === 'ok' ? 'check' : 'info') + '<span>' + AS.esc(msg) + '</span>';
    root.appendChild(el); while (root.children.length > 4) root.firstChild.remove(); setTimeout(() => el.remove(), ms);
  };
  AS.copy = async (text, okMsg = '已复制', failMsg = '复制失败，请手动选择并复制') => {
    const value = String(text);
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(value); copied = true; }
    } catch (_) { copied = false; }
    if (!copied) {
      const prevFocus = document.activeElement;
      let ta = null;
      try {
        ta = document.createElement('textarea'); ta.value = value; ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;opacity:0;left:-100px;top:0';
        document.body.appendChild(ta); ta.select();
        copied = document.execCommand('copy') === true;
      } catch (_) { copied = false; }
      finally {
        if (ta) ta.remove();
        if (prevFocus && prevFocus !== document.body && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
          try { prevFocus.focus({ preventScroll: true }); } catch (_) { try { prevFocus.focus(); } catch (_) {} }
        }
      }
    }
    AS.toast(copied ? okMsg : failMsg, copied ? 'ok' : 'error', copied ? 1600 : 3200);
    return copied;
  };

  /* ---- modal + popup layer ---- */
  // Shared dismissal for menus and floating panels. Calling code keeps synchronous
  // ownership of its root; the callback only clears that root if the same node is still there.
  AS.animateDismiss = function (el, done, ms) {
    if (!el || !el.isConnected) { try { done && done(el); } catch (_) {} return; }
    if (el.classList.contains('is-closing')) return;
    const triggerSel = el.matches('.ref-quick-models') ? '#modelPicker' : el.matches('.ref-integrations') ? '#refIntegrationsBtn' : el.matches('.dlx-pop') ? '#downloadsBtn' : null;
    const opener = el.__opener || (triggerSel ? $(triggerSel) : null);
    el.classList.add('is-closing');
    el.inert = true; el.setAttribute('aria-hidden', 'true');
    if (el.classList.contains('ref-integrations')) { const trigger = $('#refIntegrationsBtn'); if (trigger) trigger.classList.remove('active'); }
    if (opener && opener.isConnected && typeof opener.focus === 'function') { try { opener.focus({ preventScroll: true }); } catch (_) {} }
    let settled = false;
    const finish = event => {
      if (event && (event.target !== el || event.animationName !== 'ui-pop-out')) return;
      if (settled) return; settled = true;
      clearTimeout(timer); el.removeEventListener('animationend', finish);
      try { done && done(el); } catch (err) { console.error('Aila popup dismiss failed', err); }
    };
    el.addEventListener('animationend', finish);
    const timer = setTimeout(finish, ms || 200);
  };
  let modalOpener = null, modalBackground = null, modalFocusTimer = 0;
  function modalFocusables(panel) {
    if (!panel) return [];
    return Array.from(panel.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')).filter(el =>
      !el.disabled && el.tabIndex >= 0 && el.getAttribute('aria-hidden') !== 'true' && !el.hidden &&
      (typeof el.getClientRects !== 'function' || el.getClientRects().length > 0)
    );
  }
  function lockModalBackground() {
    const app = $('#app'); if (!app) return;
    modalBackground = { app, inert: !!(app.inert || app.hasAttribute('inert')), ariaHidden: app.getAttribute('aria-hidden') };
    app.inert = true; app.setAttribute('inert', ''); app.setAttribute('aria-hidden', 'true');
  }
  function releaseModalBackground() {
    const saved = modalBackground; modalBackground = null; if (!saved) return;
    const app = saved.app;
    try { app.inert = saved.inert; } catch (_) {}
    if (saved.inert) app.setAttribute('inert', ''); else app.removeAttribute('inert');
    if (saved.ariaHidden == null) app.removeAttribute('aria-hidden'); else app.setAttribute('aria-hidden', saved.ariaHidden);
  }
  AS.closeModal = () => {
    const done = AS._modalClose; AS._modalClose = null;
    if (modalFocusTimer) { clearTimeout(modalFocusTimer); modalFocusTimer = 0; }
    const m = $('#modalRoot'); if (m) m.innerHTML = '';
    releaseModalBackground();
    let opener = modalOpener; modalOpener = null;
    // A status refresh may replace the footer gear while a settings dialog is open.
    // Restore focus to its stable replacement instead of leaving keyboard users on <body>.
    if (opener && !opener.isConnected && opener.id === 'sideSettings') opener = document.getElementById('sideSettings');
    if (opener && opener.isConnected && typeof opener.focus === 'function') {
      try { opener.focus({ preventScroll: true }); } catch (_) { try { opener.focus(); } catch (_) {} }
    }
    if (done) { try { done(); } catch (err) { console.error('Aila modal close failed', err); } }
  };
  AS.openModal = (html, opts = {}) => {
    AS.closeMenus(); AS.closeModal();
    const root = $('#modalRoot'); if (!root) return null;
    const requestedOpener = opts.returnFocus;
    modalOpener = requestedOpener && requestedOpener.isConnected && typeof requestedOpener.focus === 'function' ? requestedOpener : (document.activeElement && document.activeElement !== document.body ? document.activeElement : null);
    root.innerHTML = '<div class="modal-backdrop"><div class="modal ' + (opts.cls || 'medium') + '" role="dialog" aria-modal="true">' + html + '</div></div>';
    const back = root.firstElementChild, panel = root.querySelector('.modal');
    back.addEventListener('mousedown', e => { if (e.target === back && !opts.sticky) AS.closeModal(); });
    AS._modalClose = opts.onClose || null;
    if (opts.labelledBy) panel.setAttribute('aria-labelledby', opts.labelledBy);
    else {
      const heading = panel.querySelector('h1,h2,h3,h4,h5,h6');
      if (heading) { if (!heading.id) heading.id = AS.uid('modal-title'); panel.setAttribute('aria-labelledby', heading.id); }
    }
    if (opts.ariaLabel) panel.setAttribute('aria-label', opts.ariaLabel);
    else if (!panel.hasAttribute('aria-labelledby')) panel.setAttribute('aria-label', '对话框');
    panel.setAttribute('tabindex', '-1');
    lockModalBackground();
    modalFocusTimer = setTimeout(() => {
      modalFocusTimer = 0; if (!panel.isConnected || root.firstElementChild !== back) return;
      const items = modalFocusables(panel);
      const target = items.find(el => el.hasAttribute('autofocus')) || items.find(el => el.matches('input,textarea,select')) || items.find(el => el.matches('button.primary')) || items[0] || panel;
      try { target.focus({ preventScroll: true }); } catch (_) { try { target.focus(); } catch (_) {} }
    }, 20);
    return panel;
  };
  AS.closeMenus = (opts = {}) => {
    if (AS.uiDropdowns && AS.uiDropdowns.getActive()) AS.uiDropdowns.close(false);
    const clear = root => {
      if (!root) return;
      const el = root.firstElementChild;
      // A fading popup keeps its visual node until its own exit ends. New content, modal
      // takeover and explicit cleanup still replace it; unrelated openings leave it alone.
      if (el && el.classList.contains('is-closing')) return;
      if (opts.animate && el && AS.animateDismiss) AS.animateDismiss(el, () => { if (root.firstElementChild === el) root.replaceChildren(); });
      else root.replaceChildren();
    };
    clear($('#menuRoot')); clear($('#popRoot'));
  };
  AS.openMenu = (items, x, y, opts = {}) => {
    AS.closeMenus(); const root = $('#menuRoot');
    const opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    const html = items.map((it, i) => { if (it === '-' || it.divider) return '<div class="menu-sep" role="separator"></div>'; if (it.title) return '<div class="menu-title">' + AS.esc(it.title) + '</div>';
      return '<button class="menu-item ' + (it.danger ? 'danger ' : '') + (it.selected ? 'selected ' : '') + '" role="menuitem" data-mi="' + i + '" ' + (it.disabled ? 'disabled aria-disabled="true"' : '') + '>' + (it.icon ? AS.icon(it.icon) : '') + '<span class="item-main"><span class="item-label">' + AS.esc(it.label) + '</span>' + (it.sub ? '<span class="item-sub">' + AS.esc(it.sub) + '</span>' : '') + '</span>' + (it.right ? '<span class="right">' + AS.esc(it.right) + '</span>' : '') + (it.selected ? '<span class="check-mark">' + AS.icon('check') + '</span>' : '') + '</button>';
    }).join('');
    root.innerHTML = '<div class="menu" role="menu" style="left:0;top:0;' + (opts.minWidth ? 'min-width:' + opts.minWidth + 'px;' : '') + '">' + html + (opts.footer || '') + '</div>';
    const menu = root.firstElementChild; menu.__opener = opener;
    root.querySelectorAll('[data-mi]').forEach(b => b.addEventListener('click', e => { const it = items[+b.dataset.mi]; if (!it || it.disabled) return; if (it.keep) { it.onClick && it.onClick(e); } else { AS.closeMenus({ animate: true }); it.onClick && it.onClick(e); } }));
    // offsetWidth/Height are layout dimensions. getBoundingClientRect would include the
    // entering .97 scale and push a right-aligned menu several pixels off its trigger.
    const menuW = menu.offsetWidth, menuH = menu.offsetHeight; let left = opts.align === 'right' ? x - menuW : x, top = y;
    if (left + menuW > innerWidth - 8) left = innerWidth - 8 - menuW;
    left = Math.max(8, left);
    if (top + menuH > innerHeight - 8) top = Math.max(8, (opts.flip === false ? y : y - menuH));
    menu.style.left = left + 'px'; menu.style.top = top + 'px';
    const enabled = () => Array.from(menu.querySelectorAll('.menu-item:not(:disabled)'));
    menu.addEventListener('keydown', e => {
      const entries = enabled(); if (!entries.length) return;
      const at = entries.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); const step = e.key === 'ArrowDown' ? 1 : -1; entries[(at + step + entries.length) % entries.length].focus({ preventScroll: true });
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault(); entries[e.key === 'Home' ? 0 : entries.length - 1].focus({ preventScroll: true });
      } else if (e.key === 'Tab') { AS.closeMenus({ animate: true }); }
    });
    const first = menu.querySelector('.menu-item.selected:not(:disabled)') || menu.querySelector('.menu-item:not(:disabled)');
    if (first) { try { first.focus({ preventScroll: true }); } catch (_) {} }
    return menu;
  };
  document.addEventListener('mousedown', e => {
    if (!e.target.closest('.menu') && !e.target.closest('[data-keep-menu]')) AS.closeMenus({ animate: true });
    if (!e.target.closest('.downloads-popover') && !e.target.closest('#downloadsBtn')) {
      const pop = $('#popRoot'), el = pop && pop.firstElementChild;
      if (el && AS.animateDismiss) AS.animateDismiss(el, () => { if (pop.firstElementChild === el) pop.replaceChildren(); });
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if ($('#menuRoot').children.length) { AS.closeMenus({ animate: true }); e.preventDefault(); }
      else if ($('#modalRoot').children.length) { AS.closeModal(); e.preventDefault(); }
      else if ($('#popRoot') && $('#popRoot').children.length) {
        const pop = $('#popRoot'), el = pop.firstElementChild;
        if (el && !el.classList.contains('is-closing')) AS.animateDismiss(el, () => { if (pop.firstElementChild === el) pop.replaceChildren(); });
        e.preventDefault();
      }
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const modal = $('#modalRoot') && $('#modalRoot').querySelector('.modal');
      if (modal) {
        const items = modalFocusables(modal), active = document.activeElement, at = items.indexOf(active);
        let target = null;
        if (!items.length) { target = modal; e.preventDefault(); }
        else if (at < 0) { target = e.shiftKey ? items[items.length - 1] : items[0]; e.preventDefault(); }
        else if (e.shiftKey && at === 0) { target = items[items.length - 1]; e.preventDefault(); }
        else if (!e.shiftKey && at === items.length - 1) { target = items[0]; e.preventDefault(); }
        if (target) { try { target.focus({ preventScroll: true }); } catch (_) { try { target.focus(); } catch (_) {} } }
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); AS.openSettings && AS.openSettings(); }
  });

  /* ---- lightweight, escaped Markdown renderer ---- */
  function inline(text) {
    const codes = [], tags = [];
    const holdTag = html => '\u0002T' + (tags.push(html) - 1) + '\u0002';
    text = String(text).replace(/\u0060([^\u0060\n]+)\u0060/g, (_, c) => { codes.push('<code>' + AS.esc(c) + '</code>'); return '\u0001C' + (codes.length - 1) + '\u0001'; });
    text = AS.esc(text);
    text = text.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_, alt, src) => holdTag('<img alt="' + alt + '" src="' + src + '" loading="lazy">'));
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (_, label, url) => holdTag('<a href="' + url.replace(/"/g, '%22') + '" target="_blank" rel="noopener noreferrer">') + label + holdTag('</a>'));
    // Emphasis runs on label/plain text only; generated tags are opaque tokens so URL punctuation is preserved.
    text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    text = text.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>').replace(/(^|[^\w_])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
    text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    text = text.replace(/\u0002T(\d+)\u0002/g, (_, i) => tags[+i]).replace(/\u0001C(\d+)\u0001/g, (_, i) => codes[+i]);
    return text;
  }
  AS.markdown = function (src) {
    src = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
    const blocks = [], lines = src.split('\n'); let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^\s*\u0060\u0060\u0060\s*([\w+-]*)\s*$/);
      if (fence) { let j = i + 1, buf = []; while (j < lines.length && !/^\s*\u0060\u0060\u0060\s*$/.test(lines[j])) buf.push(lines[j++]); blocks.push('<pre><code' + (fence[1] ? ' data-lang="' + AS.esc(fence[1]) + '"' : '') + '>' + AS.esc(buf.join('\n')) + '</code></pre>'); i = j + 1; continue; }
      if (!line.trim()) { i++; continue; }
      const h = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/); if (h) { const n = h[1].length; blocks.push('<h' + n + '>' + inline(h[2]) + '</h' + n + '>'); i++; continue; }
      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { blocks.push('<hr>'); i++; continue; }
      if (/^\s*>\s?/.test(line)) { const buf = []; while (i < lines.length && /^\s*>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, '')); blocks.push('<blockquote>' + buf.map(x => inline(x)).join('<br>') + '</blockquote>'); continue; }
      if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
        const ordered = /^\s*\d+[.)]\s+/.test(line); const buf = []; while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/).test(lines[i])) buf.push(lines[i++].replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/, ''));
        blocks.push('<' + (ordered ? 'ol' : 'ul') + '>' + buf.map(x => '<li>' + inline(x) + '</li>').join('') + '</' + (ordered ? 'ol' : 'ul') + '>'); continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map(x => x.trim()); const head = cells(lines[i]); i += 2; const rows = []; while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        blocks.push('<table><thead><tr>' + head.map(x => '<th>' + inline(x) + '</th>').join('') + '</tr></thead><tbody>' + rows.map(r => '<tr>' + r.map(x => '<td>' + inline(x) + '</td>').join('') + '</tr>').join('') + '</tbody></table>'); continue;
      }
      const buf = []; while (i < lines.length && lines[i].trim() && !/^(#{1,6})\s+|^\s*([-*_])(?:\s*\1){2,}\s*$|^\s*>|^\s*[-*+]\s+|^\s*\d+[.)]\s+|^\s*\u0060\u0060\u0060/.test(lines[i])) buf.push(lines[i++]);
      if (!buf.length) { buf.push(lines[i++]); }
      blocks.push('<p>' + buf.map(x => inline(x)).join('<br>') + '</p>');
    }
    return blocks.join('\n');
  };

  AS.applyPrefs = () => {
    const p = state.prefs, root = document.documentElement;
    root.dataset.theme = p.theme === 'dark' ? 'dark' : 'light';
    root.style.setProperty('--font', Number(p.fontSize) + 'px'); root.style.setProperty('--weight', String(p.fontWeight));
    document.body.classList.toggle('view-plain', p.view === 'plain');
    document.body.classList.toggle('mode-bubble', !!p.bubble);
    document.body.classList.toggle('chat-container-fixed', !!p.fixedWidth);
    document.body.classList.toggle('developer-mode', !!p.developerMode);
    document.body.classList.toggle('gen-hidden', p.genInfo === 'hidden');
    document.body.classList.toggle('vignette', !!p.vignette);
  };
  AS.estimateConversation = (c) => c ? c.messages.filter(m => !m.error).reduce((n, m) => n + AS.estTokens(m.content) + AS.estTokens(m.reasoning || ''), 0) : 0;

  AS.confirm = (title, message, okLabel = '确定', danger = false) => new Promise(resolve => {
    AS.openModal('<div class="modal-header"><h2>' + AS.esc(title) + '</h2><button class="icon-btn" data-x>' + AS.icon('x') + '</button></div><div class="modal-body"><p style="font-size:12.5px;color:var(--text-2);line-height:1.7;margin:4px 0 10px">' + AS.esc(message) + '</p></div><div class="modal-footer"><button class="btn" data-x>取消</button><button class="btn ' + (danger ? 'danger' : 'primary') + '" data-ok>' + AS.esc(okLabel) + '</button></div>', { cls: 'small', onClose: () => resolve(false) });
    $$('#modalRoot [data-x]').forEach(b => b.onclick = () => AS.closeModal()); $('#modalRoot [data-ok]').onclick = () => { AS._modalClose = null; AS.closeModal(); resolve(true); };
  });

  AS.copyTextToFile = (filename, text, mime = 'application/json') => { const blob = new Blob([text], { type: mime + ';charset=utf-8' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1500); };
})();
