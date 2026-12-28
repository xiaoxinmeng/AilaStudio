/* Aila Studio · Settings shell and application pages (reference rebuild)
   Owns: modal shell, General / Appearance / Developer / Chat / Integrations.
   Delegates model-defaults / runtime / hardware / about to window.AilaRefSettingsSystem. */
(function () {
  'use strict';
  const AS = window.AS;
  if (!AS) return;
  const $ = AS.$, $$ = AS.$$, esc = AS.esc, icon = AS.icon;
  const state = AS.state;
  const S = AS.settings;
  const t = (key, params) => (AS.i18n ? AS.i18n.t(key, params) : key);
  const pageTitle = id => (AS.i18n && AS.i18n.has('settings.nav.' + id) ? t('settings.nav.' + id) : t('settings.shell.titleFallback'));
  const orig = {
    applyPrefs: AS.applyPrefs,
    openModelMenu: AS.openModelMenu,
    newChat: AS.newChat,
    renderSidebar: AS.renderSidebar
  };

  /* ---------- extra persisted preferences (kept inside state.prefs so loadState keeps them) ---------- */
  const EXTRA_PREFS = {
    singleEmptyChat: true, unloadBeforeLoad: false, trashChats: true, dblclickEditMsg: false,
    showTokenCount: false, dblclickRename: true,
    sidebarSort: 'created', sidebarSortDir: 'desc', enterToSend: true,
    ctrlRRegenerate: false, autoNaming: 'off', toolAllowlist: []
  };
  Object.keys(EXTRA_PREFS).forEach(function (k) { if (state.prefs[k] === undefined) state.prefs[k] = EXTRA_PREFS[k]; });

  /* ---------- navigation model ---------- */
  const NAV = [
    { label: '', items: [
      ['general', 'settings.nav.general', 'settings'], ['appearance', 'settings.nav.appearance', 'palette'],
      ['developer', 'settings.nav.developer', 'code'], ['chat', 'settings.nav.chat', 'chat'],
      ['model-defaults', 'settings.nav.model-defaults', 'sliders'], ['integrations', 'settings.nav.integrations', 'tool']
    ] },
    { label: 'settings.shell.groupSystem', items: [
      ['runtime', 'settings.nav.runtime', 'cpu', 'Ctrl + ⇧ + R'], ['hardware', 'settings.nav.hardware', 'gpu', 'Ctrl + ⇧ + H'], ['about', 'settings.nav.about', 'info']
    ] }
  ];
  const SYSTEM_PAGES = ['model-defaults', 'runtime', 'hardware', 'about'];

  /* ---------- scroll memory per page ---------- */
  const scrollMem = new Map();
  let lastPaintPage = null;

  /* ---------- theme "auto" + tab strip scrollbar preference ---------- */
  let systemDark = false;
  try { systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (_) {}
  try {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function (e) {
      systemDark = e.matches;
      if (state.prefs.theme === 'auto') AS.applyPrefs();
    });
  } catch (_) {}
  AS.applyPrefs = function () {
    const p = state.prefs;
    if (p.theme === 'auto') {
      const saved = p.theme;
      p.theme = systemDark ? 'dark' : 'light';
      try { orig.applyPrefs(); } finally { p.theme = saved; }
      document.documentElement.dataset.theme = systemDark ? 'dark' : 'light';
    } else {
      orig.applyPrefs();
    }
    document.body.classList.toggle('ref-tab-scrollbar', !!p.streamScrollbar);
  };
  AS.applyPrefs();

  /* ---------- JIT idle-unload settings: backend is authoritative ---------- */
  const JitSettings = window.AilaJitSettings || null;
  let jitController = null;
  function jitSyncControls(view) {
    const root = $('#settingsBody');
    if (!root || S.page !== 'developer' || !view) return;
    const toggle = $('[data-pref="jitEnabled"]', root), ttl = $('[data-pref-num="jitTTL"]', root);
    if (!toggle && !ttl) return;
    if (toggle) { toggle.checked = !!view.enabled; toggle.disabled = !!view.busy; toggle.setAttribute('aria-disabled', String(!!view.busy)); }
    if (ttl) {
      ttl.value = view.ttlMinutes;
      ttl.disabled = !!view.busy || !view.enabled;
      ttl.setAttribute('aria-disabled', String(ttl.disabled));
      const box = ttl.closest('.ref-num');
      if (box) { box.classList.toggle('is-disabled', ttl.disabled); box.title = ttl.disabled ? t('settings.developer.jitTtlDisabled') : ''; }
    }
  }
  function ensureJitController() {
    if (!JitSettings) return null;
    if (!jitController) jitController = JitSettings.createController({
      initial: { enabled: state.prefs.jitEnabled, ttlMinutes: state.prefs.jitTTL },
      api: function (url, init) { return AS.api(url, init); },
      onChange: function (view) {
        state.prefs.jitEnabled = view.enabled; state.prefs.jitTTL = view.ttlMinutes; AS.saveNow();
        jitSyncControls(view);
      },
      notify: function (kind, error) {
        AS.toast(t(kind === 'save' ? 'settings.developer.jitSaveFailed' : 'settings.developer.jitLoadFailed'), 'error', 5000);
        console.warn('Aila JIT settings ' + kind + ' failed:', error && error.message || error);
      }
    });
    return jitController;
  }
  AS.loadJitSettings = function () { const controller = ensureJitController(); return controller ? controller.load() : Promise.resolve(null); };

  /* ---------- behaviour wrappers that back real settings ---------- */
  // app.js/ref-chat.js load after this module and replace these entry points.
  // Keep the wrappers as named functions so installSettingsWrappers can bind
  // them to the final implementations after boot, without stacking listeners.
  const settingsOpenModelMenu = function () {
    if (state.prefs.alwaysLoader && AS.openLoadModal) {
      const eng = AS.engine || {}, candidate = state.activeModel || eng.modelId || '';
      const resident = !!candidate && AS.modelPanel && typeof AS.modelPanel.isLive === 'function' && AS.modelPanel.isLive({ id: candidate, name: candidate });
      // A resident model has no editable loader. Fall back to the normal picker so the user can
      // select another model or Eject this one instead of opening a dead-end toast on every click.
      if (!resident) { AS.openLoadModal(); return; }
    }
    return orig.openModelMenu.apply(this, arguments);
  };
  const settingsNewChat = function () {
    if (state.prefs.singleEmptyChat) {
      const empty = state.conversations.find(function (c) { return c && !c.messages.length; });
      if (empty) {
        const eng = AS.engine || {}; const activeReady = state.activeModel && eng.ready && Array.isArray(eng.models) && eng.models.some(function (m) { return m && m.id === state.activeModel; });
        if (!empty.model && activeReady) empty.model = state.activeModel;
        state.currentId = empty.id; if (AS.restoreConversationModel) AS.restoreConversationModel(empty); AS._draft = ''; AS.saveNow(); AS.renderSidebar(); AS.showView('chat');
        const ta = $('#prompt'); if (ta) ta.focus();
        return;
      }
    }
    return orig.newChat.apply(this, arguments);
  };
  const settingsRenderSidebar = function () {
    orig.renderSidebar.apply(this, arguments);
    if (!state.prefs.showTokenCount) return;
    const sb = $('#sidebar'); if (!sb) return;
    sb.querySelectorAll('[data-cid]').forEach(function (row) {
      if (row.querySelector('.ref-conv-tokens')) return;
      const c = state.conversations.find(function (x) { return x.id === row.dataset.cid; });
      if (!c) return;
      const span = document.createElement('span');
      span.className = 'ref-conv-tokens';
      span.textContent = AS.estimateConversation(c) + ' tok';
      const more = row.querySelector('.conv-more');
      if (more) row.insertBefore(span, more); else row.appendChild(span);
    });
  };
  settingsOpenModelMenu.__settingsWrapped = true;
  settingsNewChat.__settingsWrapped = true;
  settingsRenderSidebar.__settingsWrapped = true;
  AS.openModelMenu = settingsOpenModelMenu;
  AS.newChat = settingsNewChat;
  AS.renderSidebar = settingsRenderSidebar;
  function installSettingsWrappers() {
    // Some sibling modules bind only on window load, so the first timer can
    // run too early. Rebind any entry point that has been replaced since the
    // previous call; leave wrappers that are already active in place.
    if (AS.openModelMenu !== settingsOpenModelMenu) { orig.openModelMenu = AS.openModelMenu; AS.openModelMenu = settingsOpenModelMenu; }
    if (AS.newChat !== settingsNewChat) { orig.newChat = AS.newChat; AS.newChat = settingsNewChat; }
    if (AS.renderSidebar !== settingsRenderSidebar) { orig.renderSidebar = AS.renderSidebar; AS.renderSidebar = settingsRenderSidebar; }
  }
  AS.installSettingsWrappers = installSettingsWrappers;
  setTimeout(installSettingsWrappers, 0);
  window.addEventListener('load', function () { setTimeout(installSettingsWrappers, 0); });

  /* double click rename gate (sidebar rows already carry a dblclick rename handler) */
  document.addEventListener('dblclick', function (e) {
    if (state.prefs.dblclickRename) return;
    const row = e.target.closest && e.target.closest('#sidebar .conv-row, #sidebar [data-folder-row]');
    if (row) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  /* double click a user message to edit it */
  document.addEventListener('dblclick', function (e) {
    if (!state.prefs.dblclickEditMsg) return;
    const el = e.target.closest && e.target.closest('#messages .msg.user');
    if (!el) return;
    const c = AS.current(); if (!c) return;
    const m = c.messages.find(function (x) { return x.id === el.dataset.msg; });
    if (!m || !AS.beginEditMessage || !AS.beginEditMessage(m, c)) return;
    const ta = $('#prompt'); if (ta) ta.focus();
  });

  /* Enter / Ctrl+Enter send preference */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    const ta = e.target && e.target.closest ? e.target.closest('#prompt') : null;
    if (!ta || state.prefs.enterToSend) return;
    e.preventDefault(); e.stopPropagation();
    if (e.ctrlKey || e.metaKey) { AS.sendPrompt(); return; }
    const start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
    const end = ta.selectionEnd == null ? start : ta.selectionEnd;
    ta.value = ta.value.slice(0, start) + String.fromCharCode(10) + ta.value.slice(end);
    ta.selectionStart = ta.selectionEnd = start + 1;
    ta.dispatchEvent(new Event('input'));
  }, true);

  /* Ctrl+R regenerate preference */
  document.addEventListener('keydown', function (e) {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    if (String(e.key).toLowerCase() !== 'r' || !state.prefs.ctrlRRegenerate) return;
    if ($('#modalRoot') && $('#modalRoot').children.length) return;
    const c = AS.current(); if (!c || state.generating) return;
    let idx = -1;
    for (let i = c.messages.length - 1; i >= 0; i--) { if (c.messages[i].role === 'assistant') { idx = i; break; } }
    if (idx < 0) return;
    e.preventDefault();
    c.messages = c.messages.slice(0, idx);
    AS.saveNow(); if (AS.renderChat) AS.renderChat();
    const lastUser = c.messages.slice().reverse().find(function (m) { return m.role === 'user'; });
    if (lastUser) AS.sendPrompt({ skipUser: true });
  });

  /* ---------- shell ---------- */
  function navItem(id, label, ic, kbd) {
    const active = S.page === id;
    return '<button type="button" class="settings-nav ref-set-navitem' + (active ? ' active' : '') + '" data-set-page="' + id + '"' + (active ? ' aria-current="page"' : '') + '>' + icon(ic) + '<span class="ref-set-navlabel">' + esc(t(label)) + '</span>' + (kbd ? '<span class="ref-set-kbd" aria-hidden="true">' + esc(kbd) + '</span>' : '') + '</button>';
  }
  function shellHTML() {
    return '<div class="settings-side ref-set-side">' +
        '<h2>' + esc(t('settings.shell.heading')) + '</h2>' +
        '<nav class="ref-set-nav" aria-label="' + esc(t('settings.shell.navAria')) + '">' +
          NAV.map(function (g) { return (g.label ? '<div class="ref-set-group-label">' + esc(t(g.label)) + '</div>' : '') + g.items.map(function (it) { return navItem(it[0], it[1], it[2], it[3]); }).join(''); }).join('') +
        '</nav>' +
        '<div class="ref-set-account"><span class="ref-set-avatar">' + icon('user', 'sm') + '</span><div class="ref-set-acct-main"><div class="ref-set-acct-name">' + esc(t('settings.shell.account')) + '</div><div class="ref-set-acct-sub">' + esc(t('settings.shell.accountSub')) + '</div></div></div>' +
      '</div>' +
      '<div class="settings-main ref-set-main">' +
        '<div class="settings-main-head ref-set-head"><h2 id="setTitle">' + esc(pageTitle(S.page)) + '</h2><button type="button" class="icon-btn ref-set-close" id="setClose" aria-label="' + esc(t('settings.shell.closeAria')) + '">' + icon('x') + '</button></div>' +
        '<div class="settings-body ref-set-body" id="settingsBody" role="region" aria-label="' + esc(t('settings.shell.bodyAria')) + '" tabindex="-1" autofocus></div>' +
      '</div>';
  }
  function updateNavActive() {
    $$('#modalRoot [data-set-page]').forEach(function (b) {
      const on = b.dataset.setPage === S.page;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  }
  function route(page) {
    const body = $('#settingsBody');
    if (body && page !== S.page) { scrollMem.set(S.page, body.scrollTop); S.updateConfirm = false; }
    S.page = page; S.saveMsg = '';
    updateNavActive();
    const titleEl = $('#setTitle'); if (titleEl) titleEl.textContent = pageTitle(page);
    if (page === 'general') AS.loadUpdateConfig();
    else if (page === 'developer') AS.loadJitSettings();
    else if (page === 'runtime' || page === 'hardware') { AS.fetchSystem(); AS.loadUpdateConfig(); }
    AS.paintSettings(true);
  }
  AS.openSettings = async function (page) {
    const target = page || S.page || 'general';
    if ($('#settingsBody')) { route(target); return; }
    S.page = target; S.saveMsg = '';
    // Mouse activation can occasionally leave focus on <body> after a sidebar repaint.
    // Preserve the real trigger when there is one and otherwise name the gear explicitly.
    const focused = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    const opener = focused || document.getElementById('sideSettings') || null;
    AS.openModal(shellHTML(), { cls: 'settings-modal ref-settings-modal', returnFocus: opener });
    const back = $('#modalRoot .modal-backdrop'); if (back) back.classList.add('ref-set-backdrop');
    bindShell();
    AS.paintSettings(true);
    if (target === 'general') AS.loadUpdateConfig();
    else if (target === 'developer') AS.loadJitSettings();
    else if (target === 'runtime' || target === 'hardware') { AS.fetchSystem(); AS.loadUpdateConfig(); }
    setTimeout(function () { const b = $('#settingsBody'); if (b && !b.contains(document.activeElement)) b.focus({ preventScroll: true }); }, 40);
  };
  function bindShell() {
    $$('#modalRoot [data-set-page]').forEach(function (b) { b.onclick = function () { route(b.dataset.setPage); }; });
    const cl = $('#setClose'); if (cl) cl.onclick = function () { AS.closeModal(); };
    const modal = $('#modalRoot .ref-settings-modal');
    if (modal) modal.addEventListener('keydown', function (e) {
      if (e.key !== 'Tab') return;
      const all = $$('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', modal).filter(function (el) { return el.offsetParent !== null; });
      if (!all.length) return;
      const first = all[0], last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }
  document.addEventListener('keydown', function (e) {
    if (!$('#settingsBody')) return;
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey) return;
    const k = String(e.key).toLowerCase();
    if (k === 'r') { e.preventDefault(); route('runtime'); }
    else if (k === 'h') { e.preventDefault(); route('hardware'); }
  });

  /* ---------- paint / render ---------- */
  AS.renderSettings = function () {
    if (!$('#settingsBody')) return;
    updateNavActive();
    AS.paintSettings(true);
  };
  AS.paintSettings = function (force) {
    const body = $('#settingsBody'); if (!body) return;
    const ae = document.activeElement;
    if (!force && ae && body.contains(ae) && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName)) return;
    const titleEl = $('#setTitle'); if (titleEl) titleEl.textContent = pageTitle(S.page);
    updateNavActive();
    if (lastPaintPage === S.page) scrollMem.set(S.page, body.scrollTop);
    let html = '';
    try {
      html = SYSTEM_PAGES.indexOf(S.page) >= 0 ? renderSystemPage(S.page) : renderAppPage(S.page);
    } catch (err) {
      html = '<div class="ref-status-line bad">' + icon('alert', 'sm') + '<span>' + esc(t('settings.shell.renderFailed')) + esc(err && err.message || err) + '</span></div>';
    }
    body.innerHTML = html || '';
    bindPage(body, S.page);
    lastPaintPage = S.page;
    body.scrollTop = scrollMem.get(S.page) || 0;
  };

  /* ---------- page primitives ---------- */
  function section(title, inner) {
    return '<section class="ref-set-group">' + (title ? '<h3 class="ref-set-grouptitle">' + title + '</h3>' : '') + inner + '</section>';
  }
  function card(rows) { return '<div class="ref-set-card">' + rows + '</div>'; }
  function row(title, control, opts) {
    opts = opts || {};
    return '<div class="ref-set-row' + (opts.sub ? ' ref-set-subrow' : '') + '"><div class="sr-main"><div class="sr-title">' + title + '</div>' + (opts.desc ? '<div class="sr-desc">' + opts.desc + '</div>' : '') + '</div><div class="sr-control">' + control + '</div></div>';
  }
  function switchFor(key, label) {
    return '<label class="switch ref-switch"><input type="checkbox" data-pref="' + key + '"' + (state.prefs[key] ? ' checked' : '') + ' aria-label="' + esc(label || key) + '"><span></span></label>';
  }
  function selectFor(key, options, opts) {
    opts = opts || {};
    return '<select class="app-select ref-select" data-pref="' + key + '"' + (opts.disabled ? ' disabled' : '') + (opts.title ? ' title="' + esc(opts.title) + '"' : '') + ' aria-label="' + esc(opts.label || key) + '">' + options.map(function (o) {
      const v = o[0], label = o[1], dis = o[2];
      return '<option value="' + esc(v) + '"' + (String(state.prefs[key]) === String(v) ? ' selected' : '') + (dis ? ' disabled' : '') + '>' + esc(label) + '</option>';
    }).join('') + '</select>';
  }
  function segValue(v) { return v === 'true' ? true : v === 'false' ? false : v; }
  function segFor(key, options, opts) {
    opts = opts || {};
    return '<div class="ref-seg' + (opts.blue ? ' ref-seg-blue' : '') + '" role="group" aria-label="' + esc(opts.label || key) + '">' + options.map(function (o) {
      const v = o[0], label = o[1], dis = o[2], tip = o[3];
      const on = String(state.prefs[key]) === String(v);
      return '<button type="button" data-seg="' + key + '" data-val="' + esc(v) + '" class="' + (on ? 'on' : '') + '"' + (dis ? ' disabled title="' + esc(tip || '') + '"' : '') + ' aria-pressed="' + on + '">' + esc(label) + '</button>';
    }).join('') + '</div>';
  }
  function numberFor(key, opts) {
    opts = opts || {};
    return '<span class="ref-num' + (opts.disabled ? ' is-disabled' : '') + '"' + (opts.disabled ? ' title="' + esc(opts.disabledHint || t('common.enableDependency')) + '"' : '') + '><input type="number" data-pref-num="' + key + '" min="' + (opts.min == null ? 1 : opts.min) + '" max="' + (opts.max == null ? 1440 : opts.max) + '" step="' + (opts.step || 1) + '" value="' + esc(state.prefs[key]) + '" aria-label="' + esc(opts.label || key) + '"' + (opts.disabled ? ' disabled aria-disabled="true"' : '') + '><span class="ref-num-unit">' + esc(opts.unit || '') + '</span></span>';
  }
  function rangeFor(key, opts) {
    opts = opts || {};
    return '<input type="range" class="ref-range" data-pref-range="' + key + '" min="' + opts.min + '" max="' + opts.max + '" step="' + (opts.step || 1) + '" value="' + esc(state.prefs[key]) + '" aria-label="' + esc(opts.label || key) + '"><span class="ref-range-val" data-range-val="' + key + '">' + esc(state.prefs[key]) + 'px</span><button type="button" class="ref-reset" data-reset="' + key + '" title="' + esc(t('common.resetDefault')) + '" aria-label="' + esc(t('common.reset')) + '">' + icon('refresh', 'sm') + '</button>';
  }
  function pendingBadge(why) {
    return '<span class="ref-mini-badge" title="' + esc(why || t('common.pendingWhy')) + '">' + esc(t('common.pending')) + '</span>';
  }

  /* ---------- generic binding ---------- */
  function bindCommon(root) {
    $$('[data-pref]', root).forEach(function (el) {
      el.onchange = function () {
        const key = el.dataset.pref;
        state.prefs[key] = el.type === 'checkbox' ? el.checked : el.value;
        afterPref(key);
      };
    });
    $$('[data-pref-range]', root).forEach(function (el) {
      el.oninput = function () {
        const k = el.dataset.prefRange; state.prefs[k] = +el.value;
        const v = root.querySelector('[data-range-val="' + k + '"]'); if (v) v.textContent = el.value + 'px';
        AS.applyPrefs();
      };
      el.onchange = function () { AS.saveNow(); };
    });
    $$('[data-pref-num]', root).forEach(function (el) {
      el.onchange = function () {
        const k = el.dataset.prefNum; const n = Math.round(+el.value);
        if (!isFinite(n)) { el.value = state.prefs[k]; return; }
        const min = +el.min || 0, max = +el.max || 1440;
        state.prefs[k] = Math.min(max, Math.max(min, n)); el.value = state.prefs[k]; AS.saveNow();
      };
    });
    $$('[data-seg]', root).forEach(function (btn) {
      btn.onclick = function () {
        if (btn.disabled) return;
        const key = btn.dataset.seg; state.prefs[key] = segValue(btn.dataset.val);
        $$('[data-seg="' + key + '"]', root).forEach(function (b) {
          const on = segValue(b.dataset.val) === state.prefs[key];
          b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
        });
        afterPref(key);
      };
    });
    $$('[data-reset]', root).forEach(function (b) {
      b.onclick = function () {
        const k = b.dataset.reset; const def = AS.DEFAULT_PREFS[k] == null ? 13 : AS.DEFAULT_PREFS[k];
        state.prefs[k] = def;
        const r = root.querySelector('[data-pref-range="' + k + '"]'); if (r) r.value = def;
        const v = root.querySelector('[data-range-val="' + k + '"]'); if (v) v.textContent = def + 'px';
        AS.saveNow(); AS.applyPrefs();
      };
    });
  }
  function afterPref(key) {
    if (key === 'language') {
      const applied = AS.i18n && AS.i18n.setLocale(state.prefs.language);
      if (!applied) { state.prefs.language = AS.i18n ? AS.i18n.getLocale() : 'zh-CN'; AS.paintSettings(true); }
      return;
    }
    AS.saveNow(); AS.applyPrefs();
    if (state.view === 'chat' && ['bubble', 'view', 'genInfo', 'reasoningDefaultOpen', 'developerMode', 'showDebugBlocks'].indexOf(key) >= 0) {
      const ta = $('#prompt'); if (ta) AS._draft = ta.value;
      if (AS.renderChat) AS.renderChat();
    }
    if (key === 'showFilenames' && state.view === 'library' && AS.renderLibrary) AS.renderLibrary();
    if (AS.renderSidebar) AS.renderSidebar();
  }
  function bindPage(root, page) {
    bindCommon(root);
    if (SYSTEM_PAGES.indexOf(page) >= 0) {
      const ns = window.AilaRefSettingsSystem;
      const def = ns && ns.pages && ns.pages[page];
      if (def && typeof def.bind === 'function') {
        try { def.bind(root); } catch (err) { console.error('AilaRefSettingsSystem bind failed:', err); }
      }
      return;
    }
    if (page === 'general') bindGeneral(root);
    else if (page === 'appearance') bindAppearance(root);
    else if (page === 'developer') bindDeveloper(root);
    else if (page === 'chat') bindChat(root);
    else if (page === 'integrations') bindIntegrations(root);
  }

  /* ---------- system page delegation ---------- */
  function renderSystemPage(id) {
    const ns = window.AilaRefSettingsSystem;
    const def = ns && ns.pages && ns.pages[id];
    if (def && typeof def.render === 'function') {
      const out = def.render();
      if (typeof out === 'string') return out;
      if (out && typeof out.html === 'string') return out.html;
    }
    return '<div class="ref-set-waiting">' + icon('clock') + '<div><strong>' + esc(pageTitle(id)) + '</strong><span>' + esc(t('settings.shell.moduleLoading')) + '</span></div></div>';
  }

  /* ---------- General ---------- */
  function renderAppPage(page) {
    let html = '';
    if (page === 'general') html = renderGeneral();
    else if (page === 'appearance') html = renderAppearance();
    else if (page === 'developer') html = renderDeveloper();
    else if (page === 'chat') html = renderChat();
    else if (page === 'integrations') html = renderIntegrations();
    else html = '<div class="ref-set-waiting">' + icon('info') + '<div><strong>' + esc(pageTitle(page)) + '</strong><span>' + esc(t('settings.shell.pageUnavailable')) + '</span></div></div>';
    return '<div class="ref-set-apppage" data-page="' + esc(page) + '">' + html + '</div>';
  }
  function installedVersion() {
    const cfg = S.update || {};
    return AS.version || cfg.installed_version || '';
  }
  function renderGeneral() {
    const cfg = S.update || {};
    const branch = cfg.branch || 'main';
    const hasRepo = !!cfg.repo_url;
    const ver = installedVersion();
    const langs = AS.i18n ? AS.i18n.available() : [{ id: 'zh-CN', label: '简体中文' }];
    return section(esc(t('settings.general.section.updates')),
      card(
        row(esc(t('settings.general.installed')), '<span class="ref-installed">Aila Studio ' + (ver ? esc(ver) : '<span class="ref-muted">' + esc(t('settings.general.versionUnknown')) + '</span>') + '</span>') +
        row(esc(t('settings.general.updatesChannel')),
          '<button type="button" class="ref-btn" data-act="check-update"' + ((!hasRepo || S.checking) ? ' disabled title="' + esc(hasRepo ? t('settings.general.checkingTitle') : t('settings.general.noSourceTitle')) + '"' : '') + '>' + icon('refresh', 'sm') + esc(S.checking ? t('settings.general.checking') : t('settings.general.checkUpdate')) + '</button>' +
          '<button type="button" class="ref-channel" data-act="open-adv" title="' + esc(t('settings.general.channelTip')) + '">GitHub · ' + esc(branch) + icon('chevrondown', 'sm') + '</button>'
        )
      ) + updateStatusHTML() + (S.advOpen ? updateAdvancedHTML() : '')
    ) +
    section(esc(t('settings.general.section.ui')),
      card(row(esc(t('settings.general.language')), selectFor('language', langs.map(function (l) { return [l.id, l.label]; }), { label: t('settings.general.languageAria') }), { desc: esc(t('settings.general.languageDesc')) }))
    ) +
    section(esc(t('settings.general.section.general')),
      card(
        row(esc(t('settings.general.openDownloads')), switchFor('openDownloadsOnStart', t('settings.general.openDownloads'))) +
        row(esc(t('settings.general.alwaysLoader')), switchFor('alwaysLoader', t('settings.general.alwaysLoader')), { desc: esc(t('settings.general.alwaysLoaderDesc')) }) +
        row(esc(t('settings.general.showFilenames')), switchFor('showFilenames', t('settings.general.showFilenamesSwitch'))) +
        row(esc(t('settings.general.hfProxy')), switchFor('hfProxy', t('settings.general.hfProxy')), { desc: esc(t('settings.general.hfProxyDesc')) }) +
        row(esc(t('settings.general.confirmPreset')), switchFor('confirmPreset', t('settings.general.confirmPreset')), { desc: esc(t('settings.general.confirmPresetDesc')) })
      )
    ) +
    (window.AilaGeneralSettings ? window.AilaGeneralSettings.render() : '');
  }
  function updateStatusHTML() {
    const cfg = S.update || {};
    const r = S.checkResult;
    let h = '';
    if (r && r.ok && r.update_available) h += updateBanner(r, cfg);
    else if (r && r.ok) h += '<div class="ref-status-line ok">' + icon('check', 'sm') + '<span>' + esc(t('settings.update.upToDate')) + (r.current ? ' · ' + esc(String(r.current).slice(0, 12)) : '') + ' · ' + esc(t('settings.update.branch')) + ' ' + esc(r.branch || cfg.branch || 'main') + '</span></div>';
    else if (r && !r.ok) h += '<div class="ref-status-line bad">' + icon('alert', 'sm') + '<span>' + esc(r.error || t('settings.update.checkFailed')) + '</span><button type="button" class="ref-btn" data-act="check-update">' + esc(t('settings.update.retry')) + '</button></div>';
    else if (!cfg.repo_url) h += '<div class="ref-note">' + icon('info', 'sm') + '<span>' + esc(t('settings.update.noSource')) + '</span><button type="button" data-act="open-adv">' + esc(t('settings.update.configureSource')) + '</button></div>';
    if (r && r.ok && r.update_available && S.updateConfirm) h += updateConfirmHTML();
    if (S.message) h += '<div class="ref-status-line ' + (S.msgType || 'info') + '">' + esc(S.message) + '</div>';
    return h;
  }
  function updateConfirmHTML() {
    return '<div class="ref-update-confirm" role="group" aria-label="' + esc(t('settings.update.confirmTitle')) + '">' +
      '<div class="ref-update-confirm-main"><strong>' + esc(t('settings.update.confirmTitle')) + '</strong><span>' + esc(t('settings.update.confirmMessage')) + '</span></div>' +
      '<div class="ref-update-confirm-actions">' +
        '<button type="button" class="ref-btn" data-act="cancel-update">' + esc(t('settings.update.confirmCancel')) + '</button>' +
        '<button type="button" class="ref-btn primary" data-act="confirm-update">' + esc(t('settings.update.confirmOk')) + '</button>' +
      '</div>' +
    '</div>';
  }
  function updateBanner(r, cfg) {
    const latest = String(r.latest || '').slice(0, 7);
    const current = String(r.current || '').slice(0, 7);
    return '<div class="ref-update-banner">' +
      '<div class="ub-title">' + esc(t('settings.update.available')) + '</div>' +
      '<div class="ub-main">' +
        '<span class="ub-icon" aria-hidden="true">' + icon('download') + '</span>' +
        '<div class="ub-name">' + esc(t('settings.update.newCommit')) + ' <code>' + esc(latest || t('settings.update.unknown')) + '</code><div class="ub-sub">' + esc(t('settings.update.branch')) + ' ' + esc(r.branch || cfg.branch || 'main') + ' · ' + esc(t('settings.update.current')) + ' ' + (current ? esc(current) : esc(t('settings.update.notCloned'))) + '</div></div>' +
        '<button type="button" class="ref-ub-link" data-act="toggle-notes">' + esc(t('settings.update.releaseNotes')) + '</button>' +
        '<button type="button" class="ref-btn primary ref-ub-btn" data-act="apply-update"' + (S.applying ? ' disabled' : '') + '>' + icon('download', 'sm') + esc(S.applying ? t('settings.update.pulling') : t('settings.update.fetch')) + '</button>' +
      '</div>' +
      (S.notesOpen ? '<div class="ub-notes">' + updateNotes(r, cfg) + '</div>' : '') +
    '</div>';
  }
  function updateNotes(r, cfg) {
    const line = function (k, v) { return '<div class="ub-note-line"><strong>' + k + '</strong><span>' + v + '</span></div>'; };
    const checked = r.checked_at ? String(r.checked_at).replace('T', ' ').slice(0, 19) : '—';
    return line(esc(t('settings.update.branch')), esc(r.branch || cfg.branch || 'main')) +
      line(esc(t('settings.update.commit')), '<code>' + (r.current ? esc(String(r.current).slice(0, 12)) : esc(t('settings.update.noLocalCopy'))) + ' → ' + esc(String(r.latest || '').slice(0, 12)) + '</code>') +
      line(esc(t('settings.update.checkedAt')), esc(checked)) +
      line(esc(t('settings.update.source')), esc(r.repo_url || cfg.repo_url || t('settings.update.notConfigured'))) +
      line(esc(t('settings.update.notes')), esc(r.summary || t('settings.update.remoteNewCommits'))) +
      '<div class="ub-note-foot">' + esc(t('settings.update.footer')) + '</div>';
  }
  function updateAdvancedHTML() {
    const cfg = S.update || {};
    return '<details class="ref-adv" id="advUpdate" open><summary>' + icon('git', 'sm') + esc(t('settings.update.advanced')) + '</summary><div class="ref-adv-body">' +
      '<div><label for="updRepo">' + esc(t('settings.update.repoLabel')) + '</label><input class="app-input" id="updRepo" placeholder="https://github.com/OWNER/REPO" value="' + esc(cfg.repo_url || '') + '"></div>' +
      '<div class="ref-adv-grid"><div><label for="updBranch">' + esc(t('settings.update.branchLabel')) + '</label><input class="app-input" id="updBranch" placeholder="main" value="' + esc(cfg.branch || 'main') + '"></div><div><label for="updSource">' + esc(t('settings.update.sourceDirLabel')) + '</label><input class="app-input" id="updSource" placeholder="' + esc(cfg.source_dir || 'data/update-src') + '" value="' + esc(cfg.source_dir || '') + '"></div></div>' +
      '<div class="ref-adv-actions"><button type="button" class="ref-btn primary" data-act="save-update-cfg">' + esc(t('settings.update.saveSource')) + '</button><span class="ref-hint">' + esc(t('settings.update.advancedHint')) + '</span></div>' +
    '</div></details>';
  }
  async function checkUpdate() {
    // ref-shell owns the shared checking/task state, API call and view sync.
    S.updateConfirm = false;
    if (typeof AS.checkForUpdate !== 'function') return null;
    return AS.checkForUpdate();
  }
  async function applyUpdate() {
    // Keep Settings' inline confirmation here; ref-shell owns the pull transaction.
    S.updateConfirm = false;
    if (typeof AS.applyUpdate !== 'function') return null;
    return AS.applyUpdate();
  }
  async function saveUpdateConfig() {
    const root = $('#settingsBody');
    const repo = $('#updRepo', root).value.trim();
    const branch = $('#updBranch', root).value.trim() || 'main';
    const source = $('#updSource', root).value.trim();
    try {
      const r = await AS.api('/api/update/config', { method: 'POST', body: { repo_url: repo, branch: branch, source_dir: source } });
      S.update = r; S.checkResult = null; S.updateConfirm = false;
      S.message = r.repo_url ? t('settings.update.saved') : t('settings.update.cleared');
      S.msgType = 'ok';
    } catch (e) { S.message = t('settings.update.saveFailed') + e.message; S.msgType = 'bad'; }
    AS.paintSettings(true); AS.refreshUpdatePill && AS.refreshUpdatePill();
  }
  function bindGeneral(root) {
    $$('[data-act="check-update"]', root).forEach(function (b) { b.onclick = checkUpdate; });
    $$('[data-act="open-adv"]', root).forEach(function (b) { b.onclick = function () { S.advOpen = true; AS.paintSettings(true); const d = document.getElementById('advUpdate'); if (d) { d.open = true; d.scrollIntoView({ block: 'nearest' }); } }; });
    $$('[data-act="toggle-notes"]', root).forEach(function (b) { b.onclick = function () { S.notesOpen = !S.notesOpen; AS.paintSettings(true); }; });
    $$('[data-act="apply-update"]', root).forEach(function (b) { b.onclick = function () {
      S.updateConfirm = true; S.message = ''; AS.paintSettings(true);
      const confirm = $('[data-act="confirm-update"]'); if (confirm) confirm.focus({ preventScroll: true });
    }; });
    $$('[data-act="confirm-update"]', root).forEach(function (b) { b.onclick = applyUpdate; });
    $$('[data-act="cancel-update"]', root).forEach(function (b) { b.onclick = function () {
      S.updateConfirm = false; AS.paintSettings(true);
      const apply = $('[data-act="apply-update"]'); if (apply) apply.focus({ preventScroll: true });
    }; });
    $$('[data-act="save-update-cfg"]', root).forEach(function (b) { b.onclick = saveUpdateConfig; });
    if (window.AilaGeneralSettings) window.AilaGeneralSettings.bind(root);
  }

  /* ---------- Appearance ---------- */
  function renderAppearance() {
    return section('',
      card(
        row(esc(t('settings.appearance.theme')), selectFor('theme', [['auto', t('settings.appearance.themeAuto')], ['light', t('settings.appearance.themeLight')], ['dark', t('settings.appearance.themeDark')]], { label: t('settings.appearance.themeAria') })) +
        row(esc(t('settings.appearance.navPosition')), selectFor('navPosition', [['top', t('settings.appearance.navTop')], ['left', t('settings.appearance.navLeft'), true]], { title: t('settings.appearance.navLeftTitle'), label: t('settings.appearance.navPositionAria') }))
      )
    ) +
    section(esc(t('settings.appearance.section.chatStyle')),
      card(
        row(esc(t('settings.appearance.viewMode')), selectFor('view', [['markdown', t('settings.appearance.viewMarkdown')], ['plain', t('settings.appearance.viewPlain')]], { label: t('settings.appearance.viewModeAria') })) +
        row(esc(t('settings.appearance.tabScrollbar')), switchFor('streamScrollbar', t('settings.appearance.tabScrollbar'))) +
        row(esc(t('settings.appearance.fontSize')), rangeFor('fontSize', { min: 12, max: 18, step: 1, label: t('settings.appearance.fontSize') })) +
        row(esc(t('settings.appearance.fontWeight')), selectFor('fontWeight', [['400', t('settings.appearance.weightNormal')], ['500', t('settings.appearance.weightMedium')], ['600', t('settings.appearance.weightSemibold')]], { label: t('settings.appearance.fontWeightAria') })) +
        row(esc(t('settings.appearance.genInfo')) + ' <span class="ref-q" title="' + esc(t('settings.appearance.genInfoTip')) + '">?</span>', selectFor('genInfo', [['last', t('settings.appearance.genInfoLast')], ['all', t('settings.appearance.genInfoAll')], ['hidden', t('settings.appearance.genInfoHidden')]], { label: t('settings.appearance.genInfoAria') })) +
        row(esc(t('settings.appearance.scrollTop')), switchFor('scrollTop', t('settings.appearance.scrollTop'))) +
        row(esc(t('settings.appearance.autolatch')), switchFor('autolatch', t('settings.appearance.autolatch')), { sub: true }) +
        row(esc(t('settings.appearance.bubble')), segFor('bubble', [['true', t('settings.appearance.bubbleOn')], ['false', t('settings.appearance.bubbleOff')]], { label: t('settings.appearance.bubbleAria') })) +
        row(esc(t('settings.appearance.fixedWidth')), switchFor('fixedWidth', t('settings.appearance.fixedWidth')))
      )
    ) +
    section(esc(t('settings.appearance.section.reasoning')),
      card(
        row(esc(t('settings.appearance.reasoningOpen')), switchFor('reasoningDefaultOpen', t('settings.appearance.reasoningOpen'))) +
        row(esc(t('settings.appearance.vignette')), switchFor('vignette', t('settings.appearance.vignette')))
      )
    );
  }
  function bindAppearance() {}

  /* ---------- Developer ---------- */
  function renderDeveloper() {
    const eng = AS.engine || {};
    const st = eng.status || {};
    const ready = !!eng.ready;
    const engState = eng.state || st.state || '';
    const engLabel = ready ? t('settings.developer.engineReady') : engState === 'loading' ? t('settings.developer.engineLoading') : engState === 'error' ? t('settings.developer.engineError') : st.state ? t('settings.developer.engineOffline') : t('settings.developer.engineUnknown');
    const engCls = ready ? 'green' : engState === 'error' ? 'red' : 'outline';
    const engineUrl = (eng.config && eng.config.engine_url) || (AS.server && AS.server.engine_url) || st.engine_url || t('common.notConfigured');
    const base = (AS.server && AS.server.base_url) || '';
    const devMessage = S.devMessage ? '<div class="ref-status-line ' + esc(S.devMsgType || 'info') + '" role="' + (S.devMsgType === 'bad' ? 'alert' : 'status') + '"><span>' + esc(S.devMessage) + '</span></div>' : '';
    return section(esc(t('settings.developer.section.mode')),
      card(row(esc(t('settings.developer.mode')), segFor('developerMode', [['false', t('settings.developer.modeOff')], ['true', t('settings.developer.modeOn')]], { blue: true, label: t('settings.developer.modeAria') }), { desc: esc(t('settings.developer.modeDesc')) }))
    ) +
    section(esc(t('settings.developer.section.jit')),
      card(
        row(esc(t('settings.developer.jitEnabled')), switchFor('jitEnabled', t('settings.developer.jitEnabledAria')), { desc: esc(t('settings.developer.jitEnabledDesc')) }) +
        row(esc(t('settings.developer.jitTtl')), numberFor('jitTTL', { min: 1, max: 1440, unit: t('settings.developer.jitTtlUnit'), label: t('settings.developer.jitTtl'), disabled: !state.prefs.jitEnabled, disabledHint: t('settings.developer.jitTtlDisabled') }), { desc: esc(t('settings.developer.jitTtlDesc')) })
      )
    ) +
    section(esc(t('settings.developer.section.localServer')),
      card(row(esc(t('settings.developer.localServer')) + ' <span class="ref-q" title="' + esc(t('settings.developer.localServerTip')) + '">?</span>', '<label class="switch ref-switch"><input type="checkbox" id="setServerEnabled"' + ((AS.server || {}).enabled === false ? '' : ' checked') + ' aria-label="' + esc(t('settings.developer.localServerAria')) + '"><span></span></label>', { desc: esc(t('settings.developer.localServerDesc')) }))
    ) +
    (window.AilaDeveloperRuntime ? window.AilaDeveloperRuntime.render() : '') + (window.AilaDeveloperExperimental ? window.AilaDeveloperExperimental.render() : '') + devMessage;
  }
  function bindDeveloper(root) {
    if (window.AilaDeveloperRuntime) window.AilaDeveloperRuntime.bind(root);
    if (window.AilaDeveloperExperimental) window.AilaDeveloperExperimental.bind(root);
    // TTL only applies while idle auto-unload is enabled. Saves are authoritative on the backend.
    const jitToggle = $('[data-pref="jitEnabled"]', root), jitTTL = $('[data-pref-num="jitTTL"]', root);
    function paintJitDependency() {
      if (!jitTTL) return;
      const enabled = !!(jitToggle && jitToggle.checked), box = jitTTL.closest('.ref-num');
      jitTTL.disabled = !enabled; jitTTL.setAttribute('aria-disabled', String(!enabled));
      if (box) { box.classList.toggle('is-disabled', !enabled); box.title = enabled ? '' : t('settings.developer.jitTtlDisabled'); }
    }
    if (jitToggle) jitToggle.addEventListener('change', function () {
      const controller = ensureJitController();
      if (controller) controller.save(!!jitToggle.checked, state.prefs.jitTTL);
    });
    if (jitTTL) jitTTL.addEventListener('change', function () {
      const controller = ensureJitController();
      if (controller) controller.save(!!state.prefs.jitEnabled, jitTTL.value);
    });
    const jit = ensureJitController();
    if (jit) jitSyncControls(jit.snapshot()); else paintJitDependency();
    const se = $('#setServerEnabled', root);
    if (se) se.onchange = async function () {
      se.disabled = true;
      try {
        AS.server = await AS.api('/api/server/toggle', { method: 'POST', body: { enabled: se.checked } });
        state.prefs.localServer = se.checked; AS.saveNow();
        S.devMessage = se.checked ? t('settings.developer.serverEnabled') : t('settings.developer.serverDisabled'); S.devMsgType = 'ok';
      } catch (e) { se.checked = !se.checked; S.devMessage = t('settings.developer.serverToggleFailed') + ((e && e.message) || e); S.devMsgType = 'bad'; }
      se.disabled = false; AS.paintSettings(true);
    };
    $$('[data-act="refresh-engine"]', root).forEach(function (b) { b.onclick = async function () { await AS.refreshEngine(true); AS.paintSettings(true); }; });
    $$('[data-act="copy-api"]', root).forEach(function (b) { b.onclick = function () { AS.copy((AS.server || {}).base_url || '', t('settings.developer.apiCopied')); }; });
  }

  /* ---------- Chat ---------- */
  function renderChat() {
    return section(esc(t('settings.chat.section.title')),
      card(
        row(esc(t('settings.chat.singleEmpty')), switchFor('singleEmptyChat', t('settings.chat.singleEmptySwitch')), { desc: esc(t('settings.chat.singleEmptyDesc')) }) +
        row(esc(t('settings.chat.trashChats')), switchFor('trashChats', t('settings.chat.trashChatsSwitch'))) +
        row(esc(t('settings.chat.dblclickEdit')), switchFor('dblclickEditMsg', t('settings.chat.dblclickEditSwitch')), { desc: esc(t('settings.chat.dblclickEditDesc')) }) +
        row(esc(t('settings.chat.showTokens')), switchFor('showTokenCount', t('settings.chat.showTokensSwitch')), { desc: esc(t('settings.chat.showTokensDesc')) }) +
        row(esc(t('settings.chat.dblclickRename')), switchFor('dblclickRename', t('settings.chat.dblclickRenameSwitch'))) +
        row(esc(t('settings.chat.sidebarSort')), selectFor('sidebarSort', [['created', t('settings.chat.sortCreated')], ['updated', t('settings.chat.sortUpdated')], ['title', t('settings.chat.sortTitle')]], { label: t('settings.chat.sidebarSortAria') }) + segFor('sidebarSortDir', [['asc', t('settings.chat.sortAsc')], ['desc', t('settings.chat.sortDesc')]], { label: t('settings.chat.sortDirAria') }))
      )
    ) +
    section(esc(t('settings.chat.section.keys')),
      card(
        row(esc(t('settings.chat.enterSend')), switchFor('enterToSend', t('settings.chat.enterSendSwitch')), { desc: esc(t('settings.chat.enterSendDesc')) }) +
        row(esc(t('settings.chat.ctrlR')), switchFor('ctrlRRegenerate', t('settings.chat.ctrlRSwitch')))
      )
    ) +
    section(esc(t('settings.chat.section.autoNaming')),
      card(
        '<div class="ref-radio-group">' +
          '<div class="ref-radio-title">' + esc(t('settings.chat.autoNamingTitle')) + '</div>' +
          '<label class="ref-radio"><input type="radio" name="refAutoNaming" value="off" data-auto-naming' + (state.prefs.autoNaming === 'off' ? ' checked' : '') + '><span>' + esc(t('settings.chat.autoNamingOff')) + '</span><em>' + esc(t('settings.chat.autoNamingOffDesc')) + '</em></label>' +
          '<label class="ref-radio is-disabled"><input type="radio" name="refAutoNaming" value="model" data-auto-naming disabled><span>' + esc(t('settings.chat.autoNamingModel')) + '</span><em>' + esc(t('settings.chat.autoNamingModelDesc')) + '</em></label>' +
        '</div>'
      )
    );
  }
  function bindChat(root) {
    $$('[data-auto-naming]', root).forEach(function (el) { el.onchange = function () { if (el.disabled) return; state.prefs.autoNaming = el.value; AS.saveNow(); }; });
  }

  /* ---------- Integrations (shared data source with the composer popover) ---------- */
  const intSubs = new Set();
  function intTool(value) { const tool = typeof value === 'string' ? value.trim() : ''; return tool || '*'; }
  function normalizeIntList(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [], seen = Object.create(null);
    raw.forEach(function (x) {
      if (!x || Object.prototype.toString.call(x) !== '[object Object]') return;
      const plugin = typeof x.plugin === 'string' ? x.plugin.trim() : '';
      if (!plugin) return;
      const tool = intTool(x.tool), key = plugin + '\u0000' + tool;
      if (seen[key]) return;
      seen[key] = true; out.push({ plugin: plugin, tool: tool });
    });
    return out;
  }
  function intList() { return normalizeIntList(state.prefs.toolAllowlist); }
  function intNotify() { intSubs.forEach(function (fn) { try { fn(intList()); } catch (_) {} }); }
  function intSet(list) { state.prefs.toolAllowlist = normalizeIntList(list); AS.saveNow(); intNotify(); }
  // Compatibility API for the persisted preference list. These entries are
  // intents only; no MCP execution or authorization consumer exists here.
  window.AilaIntegrations = {
    mode: 'intent-only',
    executionAvailable: false,
    list: function () { return intList().map(function (x) { return { plugin: x.plugin, tool: x.tool }; }); },
    allow: function (plugin, tool) {
      plugin = String(plugin || '').trim(); tool = String(tool || '*').trim() || '*';
      if (!plugin) return false;
      if (intList().some(function (x) { return x.plugin === plugin && x.tool === tool; })) return true;
      intSet(intList().concat([{ plugin: plugin, tool: tool }])); return true;
    },
    remove: function (plugin, tool) {
      plugin = String(plugin || '').trim(); if (!plugin) return;
      tool = String(tool == null || tool === '' ? '*' : tool).trim() || '*';
      intSet(intList().filter(function (x) { return !(x.plugin === plugin && x.tool === tool); }));
    },
    subscribe: function (fn) { if (typeof fn !== 'function') return function () {}; intSubs.add(fn); return function () { intSubs.delete(fn); }; },
    openSettings: function () { AS.openSettings('integrations'); }
  };
  function renderIntegrations() {
    const list = intList();
    return section(esc(t('settings.integrations.section')),
      card(
        '<div class="ref-int-label">' + esc(t('settings.integrations.allowLabel')) + '</div>' +
        (list.length ? list.map(function (x, i) {
          return '<div class="ref-set-row ref-int-row"><span class="ref-int-chip">' + esc(x.plugin) + '</span><span class="ref-int-sep">:</span><span class="ref-int-tool">' + esc(x.tool === '*' ? t('settings.integrations.allTools') : x.tool) + '</span><span class="ref-int-grow"></span><span class="badge outline" title="' + esc(t('settings.integrations.intentTitle')) + '">' + esc(t('settings.integrations.intentBadge')) + '</span><button type="button" class="ref-icon-x" data-int-remove="' + i + '" title="' + esc(t('settings.integrations.removeAria')) + '" aria-label="' + esc(t('settings.integrations.removeAria')) + '">' + icon('x', 'sm') + '</button></div>';
        }).join('') : '<div class="ref-int-empty">' + icon('tool') + '<div><strong>' + esc(t('settings.integrations.emptyTitle')) + '</strong><span>' + esc(t('settings.integrations.emptyDesc')) + '</span></div></div>')
      )
    );
  }
  function bindIntegrations(root) {
    $$('[data-int-remove]', root).forEach(function (b) {
      b.onclick = function () {
        const i = +b.dataset.intRemove; const list = intList().slice();
        if (!list[i]) return;
        const removed = list[i]; list.splice(i, 1); intSet(list);
        AS.toast(t('settings.integrations.removed') + removed.plugin + ' / ' + removed.tool, 'ok', 1600);
        AS.paintSettings(true);
      };
    });
  }

  /* ---------- live locale refresh ---------- */
  function refreshSettingsShell() {
    const modal = $('#modalRoot .ref-settings-modal'); if (!modal) return;
    const heading = $('.ref-set-side h2', modal); if (heading) heading.textContent = t('settings.shell.heading');
    const nav = $('.ref-set-nav', modal); if (nav) nav.setAttribute('aria-label', t('settings.shell.navAria'));
    const group = $('.ref-set-group-label', modal); if (group) group.textContent = t('settings.shell.groupSystem');
    $$('[data-set-page]', modal).forEach(function (b) { const label = $('.ref-set-navlabel', b); if (label) label.textContent = t('settings.nav.' + b.dataset.setPage); });
    const acct = $('.ref-set-acct-name', modal); if (acct) acct.textContent = t('settings.shell.account');
    const sub = $('.ref-set-acct-sub', modal); if (sub) sub.textContent = t('settings.shell.accountSub');
    const close = $('#setClose', modal); if (close) close.setAttribute('aria-label', t('settings.shell.closeAria'));
    const body = $('#settingsBody', modal); if (body) body.setAttribute('aria-label', t('settings.shell.bodyAria'));
    const title = $('#setTitle', modal); if (title) title.textContent = pageTitle(S.page);
  }
  if (AS.i18n) AS.i18n.onChange(function () {
    const ae = document.activeElement;
    const langFocused = !!(ae && ae.closest && ae.closest('.ui-select') && ae.closest('.ui-select').querySelector('select[data-pref="language"]'));
    refreshSettingsShell();
    if ($('#settingsBody')) AS.paintSettings(true);
    if (langFocused) {
      const select = $('[data-pref="language"]');
      const proxy = select && select.closest('.ui-select') && select.closest('.ui-select').querySelector('.ui-select-proxy');
      if (proxy) { try { proxy.focus({ preventScroll: true }); } catch (_) {} }
    }
  });

  /* ---------- public handle for sibling modules ---------- */
  window.AilaSettingsApp = {
    open: function (page) { return AS.openSettings(page); },
    repaint: function () { if ($('#settingsBody')) AS.paintSettings(true); },
    close: function () { AS.closeModal(); },
    page: function () { return S.page; }
  };
})();
