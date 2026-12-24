/* Aila Studio · reference chat surface: sidebar, conversation area, composer, pickers */
(function () {
  'use strict';
  const AS = window.AS, state = AS.state, $ = AS.$, $$ = AS.$$, icon = AS.icon, esc = AS.esc;
  const tr = function (key) { return AS.i18n ? AS.i18n.t(key) : key; };
  const NS = window.AilaRefChat = window.AilaRefChat || {};
  NS.version = 'chat-1';
  NS.integrations = NS.integrations || [];
  const PANEL_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/></svg>';
  // Hover tips replace native title bubbles so they can sit on the exact side of their trigger.
  function tipHTML(text, iconName, placement, white) {
    return '<span class="ref-tip' + (placement === 'bottom' ? ' ref-tip-bottom' : '') + (white ? ' is-white' : '') + '" aria-hidden="true">' +
      (iconName ? icon(iconName, 'sm') : '') + '<span>' + esc(text) + '</span></span>';
  }

  function modelReady() {
    const e = AS.engine;
    if (!e || !e.ready || e.modelsStale === true || !Array.isArray(e.models) || !e.models.length) return false;
    const active = state.activeModel || e.modelId || '';
    return !!active && e.models.some(function (m) { return (typeof m === 'string' ? m : (m && m.id)) === active; });
  }
  function modelUnavailableLabel() {
    const e = AS.engine || {};
    if (!e.ready) return '';
    if (e.modelsStale === true) return '模型清单陈旧';
    if (!Array.isArray(e.models) || !e.models.length) return '模型不可用';
    if (!modelReady()) return '模型不可用';
    return '';
  }
  function splitSide() { return state.ui.chatSplit === 'left' ? 'left' : 'right'; }
  function uiState() {
    if (state.ui.chatSplit !== 'left') state.ui.chatSplit = 'right';
    if (['recency', 'size', 'downloaded'].indexOf(state.ui.modelSort) < 0) state.ui.modelSort = 'recency';
    if (!state.ui.modelSeen || typeof state.ui.modelSeen !== 'object') state.ui.modelSeen = {};
    if (!state.ui.loadConfigs || typeof state.ui.loadConfigs !== 'object') state.ui.loadConfigs = {};
    if (state.prefs.loadAdvanced == null) state.prefs.loadAdvanced = true;
  }
  function onReady(fn) { if (document.readyState === 'complete') fn(); else window.addEventListener('load', fn, { once: true }); }

  onReady(function () {
    if (NS.__mounted) return;
    NS.__mounted = true;
    uiState();
    const orig = {
      renderChat: AS.renderChat,
      renderSidebar: AS.renderSidebar,
      sendPrompt: AS.sendPrompt,
      stopGeneration: AS.stopGeneration,
      refreshSystem: AS.refreshSystem,
      refreshEngine: AS.refreshEngine
    };
    let lastQuickEngineSig = null;
    if (typeof orig.refreshEngine === 'function' && !orig.refreshEngine.__refChatQuickRefresh) {
      const wrappedRefreshEngine = async function () {
        const result = await orig.refreshEngine.apply(this, arguments);
        const sig = quickEngineSignature();
        if (sig !== lastQuickEngineSig) { lastQuickEngineSig = sig; if ($('.ref-quick-models')) paintQuickModels(); }
        return result;
      };
      wrappedRefreshEngine.__refChatQuickRefresh = true;
      AS.refreshEngine = wrappedRefreshEngine;
      lastQuickEngineSig = quickEngineSignature();
    }

    /* ---------- chat surface ---------- */
    AS.renderChat = function () {
      orig.renderChat.apply(this, arguments);
      decorateChat();
    };

    /* ---------- populated answer: real model, thinking, usage, finish ---------- */
    function statsHtml(m) {
      if (m.error || m.streaming && !m.usage) return '';
      if (!m.content && !m.elapsedMs) return '';
      const u = m.usage || {}, bits = [];
      const rawMs = Number(m.elapsedMs), sec = m.elapsedMs != null && Number.isFinite(rawMs) && rawMs >= 0 ? rawMs / 1000 : null;
      const ctk = Number(u.completion_tokens), validTokens = u.completion_tokens != null && Number.isFinite(ctk) && ctk >= 0;
      if (validTokens && sec > 0) bits.push(['zap', (ctk / sec).toFixed(2) + ' token/s']);
      if (validTokens) bits.push(['cube', String(u.completion_tokens) + ' token']);
      if (sec != null) bits.push(['clock', sec.toFixed(2) + ' s']);
      if (m.cancelled) bits.push(['stop', '停止原因：已取消生成']);
      else if (m.finish_reason) {
        const why = m.finish_reason === 'stop' ? '检测到 EOS token' : m.finish_reason === 'length' ? '达到长度上限' : m.finish_reason === 'tool_calls' ? '工具调用' : String(m.finish_reason);
        bits.push(['stop', '停止原因：' + why]);
      }
      if (!bits.length) return '';
      return bits.map(function (b) { return '<span class="ref-stat">' + icon(b[0], 'sm') + '<span>' + esc(b[1]) + '</span></span>'; }).join('');
    }
    // Called both after full renders and from the real streaming paint loop.
    NS.decorateMessage = function (m, el) {
      if (!m || m.role !== 'assistant' || !el) return;
      const body = el.querySelector('.body'); if (!body) return;
      if (m.model) {
        let tag = body.querySelector(':scope > .ref-msg-model');
        if (!tag) { tag = document.createElement('div'); tag.className = 'ref-msg-model'; body.insertBefore(tag, body.firstChild); }
        tag.textContent = m.model; tag.title = '此回复使用的模型：' + m.model;
      }
      let think = body.querySelector(':scope > .reasoning');
      if (m.reasoning) {
        if (!think) { think = document.createElement('details'); think.className = 'reasoning ref-reasoning'; think.open = !!state.prefs.reasoningDefaultOpen; think.innerHTML = '<summary></summary><div class="reasoning-body"></div>'; body.insertBefore(think, body.firstChild); }
        think.classList.add('ref-reasoning');
        const sum = think.querySelector('summary'), text = think.querySelector('.reasoning-body');
        if (sum) {
          const live = m.streaming && m.reasoningMs == null;
          const ms = m.reasoningMs != null ? m.reasoningMs : (m.reasoningStarted != null ? Math.max(0, performance.now() - m.reasoningStarted) : 0);
          sum.textContent = (live ? 'Thinking… ' : 'Thought for ') + (ms / 1000).toFixed(2) + ' seconds';
        }
        if (text) text.textContent = m.reasoning;
      } else if (think) think.remove();
      let stats = body.querySelector(':scope > .ref-msg-stats');
      const html = statsHtml(m);
      if (html) {
        if (!stats) { stats = document.createElement('div'); stats.className = 'ref-msg-stats'; const tools = body.querySelector(':scope > .msg-tools'); if (tools) body.insertBefore(stats, tools); else body.appendChild(stats); }
        if (stats.dataset.sig !== html) { stats.innerHTML = html; stats.dataset.sig = html; }
      } else if (stats) stats.remove();
      const oldMeta = body.querySelector('.msg-tools .msg-meta'); if (oldMeta) oldMeta.remove();
    };
    function decorateMessages() {
      const view = $('#chatView'), c = AS.current(); if (!view || !c || !Array.isArray(c.messages)) return;
      const byId = {}; c.messages.forEach(function (m) { byId[m.id] = m; });
      $$('.msg.assistant[data-msg]', view).forEach(function (el) { NS.decorateMessage(byId[el.dataset.msg], el); });
    }

    function decorateChat() {
      const view = $('#chatView'); if (!view) return;
      const col = view.querySelector('.chat-col'); if (!col) return;
      const c = AS.current();
      // A new-window tab promoted to the main pane (for example from the sidebar) must not render twice.
      if (state.ui.chatSplitId) {
        const pane = state.conversations.find(function (x) { return x.id === state.ui.chatSplitId; });
        if (!pane || pane.id === state.currentId) { state.ui.chatSplitId = null; AS.saveNow(); }
      }
      const head = col.querySelector('.chat-head');
      if (head) {
        head.className = 'chat-head ref-chat-head';
        head.innerHTML = '<div class="chat-title" id="chatTitle">' + esc(c ? c.title : '新聊天') + '</div>' +
          '<div class="head-actions">' +
            '<button class="icon-btn ref-tip-host" id="refNewWindowToggle" type="button" aria-label="新建对话窗口" aria-haspopup="menu">' + PANEL_ICON + tipHTML('新建对话窗口', '', 'bottom') + '</button>' +
            '<button class="icon-btn" id="refChatMore" title="更多" aria-label="更多会话操作" aria-haspopup="menu">' + icon('more') + '</button>' +
          '</div>';
        $('#refNewWindowToggle').onclick = function (e) { openSplitMenu(e.currentTarget); };
        $('#refChatMore').onclick = function (e) { openChatMoreMenu(e.currentTarget); };
      }
      const oldPanel = $('#chatParams'); if (oldPanel) oldPanel.remove();
      let panel = null;
      if (state.ui.paramsOpen) {
        panel = document.createElement('aside');
        panel.id = 'modelParamsPanel'; panel.className = 'ref-params-panel'; panel.setAttribute('aria-label', '模型参数');
        view.appendChild(panel);
        try { if (window.AilaRefParams && typeof window.AilaRefParams.mount === 'function') window.AilaRefParams.mount(); } catch (e) { console.error('AilaRefParams.mount failed', e); }
      }
      renderNewPane(view, col, panel);
      decorateComposer();
      decorateMessages();
    }

    /* ---------- new conversation window: separate from the left list and right parameter sidebar ---------- */
    function paneConversation() {
      const id = state.ui.chatSplitId;
      return id ? state.conversations.find(function (x) { return x.id === id; }) || null : null;
    }
    function renderNewPane(view, col, panel) {
      view.classList.toggle('ref-split-left', !!paneConversation() && splitSide() === 'left');
      view.classList.toggle('ref-split-right', !!paneConversation() && splitSide() === 'right');
      const old = view.querySelector(':scope > .ref-new-pane'); if (old) old.remove();
      if (!paneConversation()) return;
      const pane = document.createElement('section');
      pane.id = 'refNewPane'; pane.className = 'ref-new-pane'; pane.setAttribute('aria-label', '新建对话窗口');
      pane.innerHTML = '<div class="ref-new-pane-head"><span class="ref-new-pane-mark">' + icon('chat') + '</span><span class="ref-new-pane-title">新对话</span><button class="ref-new-pane-close" id="refNewPaneClose" type="button" title="关闭窗口" aria-label="关闭新对话窗口">' + icon('x') + '</button></div>' +
        '<div class="ref-new-pane-body"><span class="ref-new-pane-art">' + icon('chat') + '</span><button class="ref-new-pane-start" id="refNewPaneStart" type="button">' + icon('edit3') + '<span>新建对话</span></button></div>';
      if (splitSide() === 'left') view.insertBefore(pane, col); else view.insertBefore(pane, panel || null);
      $('#refNewPaneClose').onclick = closeNewPane;
      $('#refNewPaneStart').onclick = activatePaneConversation;
    }
    function newChatWindow(side) {
      const oldPane = paneConversation();
      if (oldPane && oldPane.id !== state.currentId && !oldPane.messages.length) state.conversations = state.conversations.filter(function (x) { return x.id !== oldPane.id; });
      const keepCurrent = state.currentId;
      const nc = AS.newConversation();
      state.currentId = keepCurrent;
      state.ui.chatSplit = side === 'left' ? 'left' : 'right';
      state.ui.chatSplitId = nc.id;
      AS.saveNow(); AS.renderSidebar(); AS.renderChat();
    }
    function closeNewPane() {
      const pane = paneConversation();
      state.ui.chatSplitId = null;
      if (pane && pane.id !== state.currentId && !pane.messages.length) state.conversations = state.conversations.filter(function (x) { return x.id !== pane.id; });
      AS.saveNow(); AS.renderSidebar(); AS.renderChat();
    }
    function activatePaneConversation() {
      const pane = paneConversation(); if (!pane || state.generating) return;
      if (AS.cancelEditMessage) AS.cancelEditMessage({ render: false, save: false, focus: false });
      state.currentId = pane.id; state.ui.chatSplitId = null;
      AS.saveNow(); AS.renderSidebar(); AS.renderChat();
      const ta = $('#prompt'); if (ta) ta.focus();
    }

    function decorateComposer() {
      const composer = $('#composer'); if (!composer) return;
      composer.classList.add('ref-composer');
      const bar = composer.querySelector('.composer-bar');
      if (bar) {
        bar.innerHTML = '<button class="composer-tool ref-tip-host" id="attachBtn" aria-label="添加附件">' + icon('plus') + tipHTML('添加附件', 'paperclip', 'top', true) + '</button>' +
          '<button class="composer-tool" id="refIntegrationsBtn" title="Integrations" aria-label="Integrations" aria-haspopup="dialog">' + icon('wrench') + '</button>' +
          '<span class="grow"></span>' +
          '<span class="ref-composer-meta" id="refComposerMeta">N/A</span>' +
          '<span class="ref-composer-sep" aria-hidden="true"></span>' +
          '<button class="send-btn" id="sendBtn" title="发送 (Enter)" aria-label="发送消息">' + icon(state.generating ? 'stop' : 'send') + '</button>';
        $('#attachBtn').onclick = function () { const fi = $('#fileInput'); if (fi) fi.click(); };
        const ib = $('#refIntegrationsBtn');
        ib.addEventListener('mousedown', function (e) { e.stopPropagation(); });
        ib.onclick = function (e) { toggleIntegrations(e.currentTarget); };
        $('#sendBtn').onclick = onSendClick;
      }
      const ta = $('#prompt');
      if (ta) ta.addEventListener('input', paintMeta);
      paintMeta();
    }

    function onSendClick() {
      if (state.generating) { AS.stopGeneration(); return; }
      if (!modelReady()) { AS.openModelMenu(); AS.toast('先选择并加载一个模型', 'info', 2000); return; }
      AS.sendPrompt();
    }

    function paintMeta() {
      const el = $('#refComposerMeta'); if (!el) return;
      const ta = $('#prompt'); const val = ta ? ta.value : '';
      if (!modelReady()) { el.textContent = modelUnavailableLabel() || 'N/A'; el.classList.add('is-muted'); }
      else if (state.generating) { el.textContent = '生成中…'; el.classList.remove('is-muted'); }
      else { el.textContent = val.trim() ? '约 ' + AS.estTokens(val) + ' tokens' : '0 tokens'; el.classList.remove('is-muted'); }
      const composer = $('#composer'); if (composer) composer.classList.toggle('ref-model-na', !modelReady());
    }

    AS.sendPrompt = async function () {
      if (!modelReady()) {
        paintMeta();
        const e = AS.engine || {};
        let message = '当前模型不可用，请先加载模型后再发送';
        if (e.ready && e.modelsStale === true) message = '模型清单已陈旧，请刷新或重新加载模型后再发送';
        else if (e.ready && (!Array.isArray(e.models) || !e.models.length)) message = '未发现已验证的可用模型，暂不可发送';
        else if (e.ready) message = '当前选择的模型不在已验证模型清单中，请重新选择';
        if (AS.toast) AS.toast(message, 'warn', 2600);
        return;
      }
      const run = orig.sendPrompt.apply(this, arguments);
      paintMeta();
      try { return await run; } finally { paintMeta(); }
    };
    AS.stopGeneration = async function () {
      const run = orig.stopGeneration.apply(this, arguments);
      paintMeta();
      try { return await run; } finally { paintMeta(); }
    };

    document.addEventListener('keydown', function (e) {
      const t = e.target;
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !t || t.id !== 'prompt' || state.generating || modelReady()) return;
      e.preventDefault(); e.stopPropagation();
      AS.openModelMenu();
      AS.toast('先选择并加载一个模型', 'info', 2000);
    }, true);
    document.addEventListener('keydown', function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || String(e.key).toLowerCase() !== 'k') return;
      if (state.view !== 'chat' || ($('#modalRoot') && $('#modalRoot').children.length)) return;
      e.preventDefault(); e.stopPropagation();
      newChatWindow('right');
    });

    function openChatMoreMenu(btn) {
      const r = btn.getBoundingClientRect();
      AS.openMenu([
        { icon: 'edit3', label: '重命名会话', onClick: function () { AS.renameConversation(AS.current()); } },
        { icon: 'file', label: '导出为 Markdown', onClick: function () { exportConversation('md'); } },
        { icon: 'code', label: '导出为 JSON', onClick: function () { exportConversation('json'); } }
      ], r.right, r.bottom + 4, { align: 'right', minWidth: 200 });
    }
    function openSplitMenu(btn) {
      const r = btn.getBoundingClientRect();
      const menu = AS.openMenu([
        { label: '在右侧新建对话窗口', right: 'Ctrl+K →', onClick: function () { newChatWindow('right'); } },
        { label: '在左侧新建对话窗口', right: 'Ctrl+K ←', onClick: function () { newChatWindow('left'); } }
      ], r.right, r.bottom + 4, { align: 'right' });
      if (menu) menu.classList.add('ref-split-menu');
    }

    function exportConversation(kind) {
      if (AS.exportConversation) AS.exportConversation(kind);
    }

    function openIntegrationsSettings() {
      if (typeof AS.openIntegrationsSettings === 'function') AS.openIntegrationsSettings();
      else if (typeof AS.openSettings === 'function') AS.openSettings('integrations');
    }

    /* ---------- integrations popover ---------- */
    function toggleIntegrations(btn) {
      const pop = $('#popRoot'); if (!pop) return;
      const oldPanel = pop.querySelector('.ref-integrations');
      if (oldPanel) {
        btn.classList.remove('active');
        if (oldPanel.classList.contains('is-closing')) oldPanel.remove();
        else { AS.animateDismiss(oldPanel, function () { if (pop.firstElementChild === oldPanel) pop.replaceChildren(); }); return; }
      }
      pop.replaceChildren();
      const r = btn.getBoundingClientRect();
      pop.innerHTML = '<div class="ref-integrations" role="dialog" aria-label="Integrations">' +
        '<div class="ri-head"><span class="ri-title">' + icon('wrench') + ' Integrations</span><button class="icon-btn" id="riAdd" title="添加集成" aria-label="添加集成">' + icon('plus') + '</button></div>' +
        '<div class="ri-filter"><input id="riFilter" placeholder="Type to filter plugins..." aria-label="过滤集成"></div>' +
        '<div class="ri-body" id="riBody"></div>' +
      '</div>';
      const panel = pop.firstElementChild;
      panel.style.left = Math.max(12, Math.min(r.left, innerWidth - 342)) + 'px';
      // The reference popup floats just above its wrench button and overlaps the composer's upper edge.
      panel.style.bottom = Math.max(12, innerHeight - r.top + 10) + 'px';
      btn.classList.add('active');
      panel.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      paintIntegrations('');
      $('#riFilter').addEventListener('input', function () { paintIntegrations(this.value); });
      $('#riAdd').onclick = function () { btn.classList.remove('active'); AS.animateDismiss(panel, function () { if (pop.firstElementChild === panel) pop.replaceChildren(); }); openIntegrationsSettings(); };
      setTimeout(function () { const f = $('#riFilter'); if (f) f.focus(); }, 20);
    }
    function paintIntegrations(q) {
      const body = $('#riBody'); if (!body) return;
      const needle = String(q || '').toLowerCase();
      const list = (NS.integrations || []).filter(function (it) { return !needle || String(it.name || '').toLowerCase().indexOf(needle) >= 0; });
      // Entries are local intents until an execution/authorization runtime
      // consumes them. Never turn a saved preference into a confirmation bypass.
      if (!list.length) { body.innerHTML = ''; return; }
      const status = esc(tr('settings.integrations.intentBadge'));
      const detail = esc(tr('settings.integrations.intentTitle'));
      body.innerHTML = list.map(function (it) {
        return '<div class="ri-item"><span class="ri-ico">' + icon(it.icon || 'plug') + '</span><span class="ri-name">' + esc(it.name) + '</span><span class="badge outline" title="' + detail + '">' + status + '</span><button class="icon-btn" data-ri-name="' + esc(it.name) + '" title="' + status + '" aria-label="' + esc(tr('settings.integrations.removeAria')) + '">' + icon('x') + '</button></div>';
      }).join('');
      $$('[data-ri-name]', body).forEach(function (b) { b.onclick = function () { removeIntegration(b.dataset.riName); }; });
    }
    function syncIntegrationAllowlist() {
      const ai = window.AilaIntegrations; if (!ai) return;
      NS.integrations = (ai.list() || []).map(function (x) { return { name: x.tool === '*' ? x.plugin : x.plugin + ':' + x.tool, intentOnly: true, icon: 'plug' }; });
      const f = $('#riFilter');
      if ($('#riBody')) paintIntegrations(f ? f.value : '');
    }
    function removeIntegration(name) {
      const ai = window.AilaIntegrations;
      const hit = ai ? (ai.list() || []).find(function (x) { return (x.tool === '*' ? x.plugin : x.plugin + ':' + x.tool) === name; }) : null;
      if (ai && hit) { ai.remove(hit.plugin, hit.tool); syncIntegrationAllowlist(); return; }
      NS.setIntegrations((NS.integrations || []).filter(function (x) { return x.name !== name; }));
    }
    NS.setIntegrations = function (list) {
      NS.integrations = Array.isArray(list) ? list.slice() : [];
      const f = $('#riFilter');
      if ($('#riBody')) paintIntegrations(f ? f.value : '');
    };
    NS.openIntegrations = toggleIntegrations;
    /* settings-app owns the persisted allowlist; both surfaces read the same store. */
    if (window.AilaIntegrations) { window.AilaIntegrations.subscribe(syncIntegrationAllowlist); syncIntegrationAllowlist(); }
    else window.addEventListener('load', function () { if (window.AilaIntegrations) { window.AilaIntegrations.subscribe(syncIntegrationAllowlist); syncIntegrationAllowlist(); } });

    /* ---------- sidebar ---------- */
    AS.renderSidebar = renderSidebar;

    function sidebarOrder(a, b) {
      const key = state.prefs.sidebarSort || 'created';
      const direction = state.prefs.sidebarSortDir === 'asc' ? 1 : -1;
      const title = c => String(c.title || '新聊天');
      const created = c => Number(c.createdAt) || 0;
      const updated = c => Number(c.updatedAt || c.createdAt) || 0;
      let order = key === 'title' ? title(a).localeCompare(title(b), 'zh-CN', { numeric: true, sensitivity: 'base' }) : key === 'updated' ? updated(a) - updated(b) : created(a) - created(b);
      if (order === 0) order = updated(b) - updated(a) || title(a).localeCompare(title(b), 'zh-CN', { numeric: true }) || String(a.id || '').localeCompare(String(b.id || ''));
      return order * direction;
    }

    function convRow(c, nested) {
      const active = state.currentId === c.id;
      return '<div class="conv-row' + (active ? ' active' : '') + (nested ? ' nested' : '') + '" data-cid="' + esc(c.id) + '" draggable="true" title="' + esc(c.title) + '">' +
        '<span class="conv-title">' + esc(c.title || '新聊天') + '</span>' +
        (state.generating && state.generating.convId === c.id ? '<span class="gen-mark" title="生成中">●</span>' : '') +
        '<button class="conv-more" data-conv-more="' + esc(c.id) + '" title="会话操作" aria-label="会话操作">' + icon('more', 'sm') + '</button></div>';
    }

    function folderRow(f, kids, open) {
      return '<div class="conv-row folder ref-folder" data-folder-row="' + esc(f.id) + '" data-folder-drop="' + esc(f.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' +
        '<span class="folder-caret" data-folder-toggle="' + esc(f.id) + '">' + icon(open ? 'chevrondown' : 'chevronright', 'sm') + '</span>' +
        '<span class="ref-folder-main" data-folder-toggle="' + esc(f.id) + '">' + icon('folder', 'sm') + '<span class="conv-title">' + esc(f.name) + '</span></span>' +
        '<span class="folder-count">' + kids.length + '</span>' +
        '<button class="conv-more" data-folder-more="' + esc(f.id) + '" title="文件夹操作" aria-label="文件夹操作">' + icon('more', 'sm') + '</button></div>' +
        (open ? kids.map(function (c) { return convRow(c, true); }).join('') : '');
    }

    function sidebarListHTML(rawQuery) {
      const q = String(rawQuery || '').trim().toLowerCase();
      const convs = state.conversations.slice().sort(sidebarOrder);
      const expanded = state.ui.expandedFolders || [];
      if (q) {
        const hits = convs.filter(function (c) {
          if ((c.title || '').toLowerCase().indexOf(q) >= 0) return true;
          return (c.messages || []).some(function (m) { return (m.content || '').toLowerCase().indexOf(q) >= 0; });
        });
        return hits.length ? hits.map(function (c) { return convRow(c, false); }).join('') : '<div class="ref-side-empty">没有匹配的聊天</div>';
      }
      const folders = state.folders.map(function (f) {
        const kids = convs.filter(function (c) { return c.folderId === f.id; });
        return folderRow(f, kids, expanded.indexOf(f.id) >= 0);
      }).join('');
      return folders + convs.filter(function (c) { return !c.folderId; }).map(function (c) { return convRow(c, false); }).join('');
    }

    function refreshSidebarList(sb) {
      const inp = $('#sideSearch', sb); if (!inp) return;
      const listEl = $('.ref-side-list', sb); if (listEl) listEl.innerHTML = sidebarListHTML(inp.value);
      const wrap = inp.closest ? inp.closest('.ref-side-search') : null; if (wrap) wrap.classList.toggle('has-value', !!inp.value);
      bindSidebarList(sb);
    }
    function renderSidebar() {
      const sb = $('#sidebar'); if (!sb) return;
      uiState();
      const listHTML = sidebarListHTML(state.ui.chatSearch || '');
      AS.setSidebarContent('chat', '<div class="side-head ref-side-head">' +
          '<div class="side-title">聊天列表</div>' +
          '<div class="side-actions">' +
            '<button class="icon-btn" id="sbHeadMore" title="更多" aria-label="更多">' + icon('more', 'sm') + '</button>' +
            '<button class="icon-btn" id="sbNewChat" title="新建聊天 (Ctrl+N)" aria-label="新建聊天">' + icon('edit3', 'sm') + '</button>' +
          '</div></div>' +
        '<div class="side-search ref-side-search' + (state.ui.chatSearch ? ' has-value' : '') + '">' + icon('search') +
          '<input id="sideSearch" placeholder="搜索聊天..." value="' + esc(state.ui.chatSearch || '') + '" aria-label="搜索聊天">' +
          '<button class="clear-search" id="clearSideSearch" aria-label="清除搜索">' + icon('x', 'sm') + '</button></div>' +
        '<button class="side-command ref-new-folder" id="sbNewFolder"><span class="icon">' + icon('folderplus', 'sm') + '</span><span>新建文件夹</span></button>' +
        '<div class="side-list ref-side-list">' + listHTML + '</div>' +
        '<div class="ref-side-foot"><div class="ref-side-stats">' +
          '<button class="icon-btn" id="sideSettings" title="App Settings" aria-label="应用设置">' + icon('settings', 'sm') + '</button>' +
          '<span class="mem-pill" id="refMemPill" title="已用内存">' + icon('drive', 'sm') + '<span>0 GB</span></span>' +
          '<span class="mem-pill" id="refCpuPill" title="CPU 占用">' + icon('cpu', 'sm') + '<span>0.0%</span></span>' +
        '</div></div>');
      bindSidebar(sb);
      paintSideStats();
      if ($('.ref-quick-models')) paintQuickModels();
    }

    function bindSidebar(sb) {
      const nb = $('#sbNewChat', sb); if (nb) nb.onclick = function () { AS.newChat(); };
      const hm = $('#sbHeadMore', sb); if (hm) hm.onclick = function (e) { openSidebarMore(e.currentTarget); };
      const nf = $('#sbNewFolder', sb); if (nf) nf.onclick = function () { AS.newFolderModal(); };
      const st = $('#sideSettings', sb); if (st) st.onclick = function () { AS.openSettings('general'); };
      const inp = $('#sideSearch', sb);
      if (inp) {
        inp.addEventListener('input', function () { state.ui.chatSearch = inp.value; AS.save(); refreshSidebarList(sb); });
        inp.addEventListener('keydown', function (e) { if (e.key === 'Escape') { state.ui.chatSearch = ''; inp.value = ''; AS.save(); refreshSidebarList(sb); } });
      }
      const clr = $('#clearSideSearch', sb); if (clr) clr.onclick = function () { state.ui.chatSearch = ''; AS.save(); const ni = $('#sideSearch', sb); if (ni) ni.value = ''; refreshSidebarList(sb); if (ni) ni.focus(); };
      bindSidebarList(sb);
    }

    function bindSidebarList(sb) {
      $$('[data-conv-more]', sb).forEach(function (b) {
        b.onclick = function (e) {
          e.stopPropagation();
          const c = state.conversations.find(function (x) { return x.id === b.dataset.convMore; });
          if (c) openConvMenu(c, b);
        };
      });
      $$('[data-cid]', sb).forEach(function (row) {
        const c = state.conversations.find(function (x) { return x.id === row.dataset.cid; }); if (!c) return;
        row.onclick = function (e) { if (e.target.closest('[data-conv-more]')) return; openConversation(c); };
        row.ondblclick = function (e) { if (e.target.closest('[data-conv-more]')) return; AS.renameConversation(c); };
        row.ondragstart = function (e) { AS._dragCid = c.id; try { e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'move'; } catch (err) {} };
        row.ondragend = function () { AS._dragCid = null; $$('.drop-target', sb).forEach(function (x) { x.classList.remove('drop-target'); }); };
      });
      $$('[data-folder-toggle]', sb).forEach(function (el) {
        el.onclick = function (e) {
          e.stopPropagation();
          const id = el.dataset.folderToggle;
          const ex = state.ui.expandedFolders || (state.ui.expandedFolders = []);
          const i = ex.indexOf(id); if (i >= 0) ex.splice(i, 1); else ex.push(id);
          AS.saveNow(); renderSidebar();
        };
      });
      $$('[data-folder-more]', sb).forEach(function (b) {
        b.onclick = function (e) {
          e.stopPropagation();
          const f = state.folders.find(function (x) { return x.id === b.dataset.folderMore; });
          if (f) openFolderMenu(f, b);
        };
      });
      $$('[data-folder-drop]', sb).forEach(function (row) {
        row.addEventListener('dragover', function (e) { e.preventDefault(); row.classList.add('drop-target'); try { e.dataTransfer.dropEffect = 'move'; } catch (err) {} });
        row.addEventListener('dragleave', function () { row.classList.remove('drop-target'); });
        row.addEventListener('drop', function (e) {
          e.preventDefault(); row.classList.remove('drop-target');
          const cid = AS._dragCid || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
          const c = state.conversations.find(function (x) { return x.id === cid; }); if (!c) return;
          c.folderId = row.dataset.folderDrop;
          const ex = state.ui.expandedFolders || (state.ui.expandedFolders = []); if (ex.indexOf(c.folderId) < 0) ex.push(c.folderId);
          AS.touch(c); AS.saveNow(); renderSidebar(); AS.toast('已移动到文件夹', 'ok');
        });
      });
    }

    function openConversation(c) {
      if (!c) return;
      AS.closeMenus();
      if (state.currentId === c.id && state.view === 'chat') {
        const active = $('#prompt'); if (active && !window.matchMedia('(max-width: 860px)').matches) active.focus();
        return;
      }
      if (AS.cancelEditMessage) AS.cancelEditMessage({ render: false, save: false, focus: false });
      state.currentId = c.id;
      AS.saveNow();
      renderSidebar();
      AS.showView('chat');
      const ta = $('#prompt');
      if (ta && !window.matchMedia('(max-width: 860px)').matches) ta.focus();
    }

    function openSidebarMore(btn) {
      const r = btn.getBoundingClientRect();
      AS.openMenu([
        { icon: 'edit3', label: '新建聊天', right: 'Ctrl N', onClick: function () { AS.newChat(); } },
        { icon: 'folderplus', label: '新建文件夹', onClick: function () { AS.newFolderModal(); } },
        '-',
        { icon: 'chevronup', label: '折叠所有文件夹', disabled: !(state.ui.expandedFolders || []).length, onClick: function () { state.ui.expandedFolders = []; AS.saveNow(); renderSidebar(); } }
      ], r.right, r.bottom + 4, { align: 'right', minWidth: 190 });
    }

    function openConvMenu(c, btn) {
      const r = btn.getBoundingClientRect();
      AS.openMenu([
        { icon: 'edit3', label: '重命名', onClick: function () { AS.renameConversation(c); } },
        { icon: 'copy', label: '复制聊天', onClick: function () { duplicateConversation(c); } },
        { icon: 'folder', label: c.folderId ? '移动到其他文件夹…' : '移动到文件夹…', onClick: function () { moveConvModal(c); } },
        '-',
        { icon: 'trash', label: '删除聊天', danger: true, onClick: function () { deleteConversation(c); } }
      ], Math.max(8, r.right - 196), r.bottom + 4, { minWidth: 196 });
    }

    function openFolderMenu(f, btn) {
      const r = btn.getBoundingClientRect();
      AS.openMenu([
        { icon: 'plus', label: '在此文件夹新建聊天', onClick: function () {
          const c = AS.newConversation(); c.folderId = f.id;
          const ex = state.ui.expandedFolders || (state.ui.expandedFolders = []); if (ex.indexOf(f.id) < 0) ex.push(f.id);
          AS.saveNow(); AS.showView('chat');
        } },
        { icon: 'edit3', label: '重命名文件夹', onClick: function () { AS.newFolderModal(f); } },
        '-',
        { icon: 'trash', label: '删除文件夹', danger: true, onClick: async function () {
          if (!await AS.confirm('删除文件夹', '将删除文件夹“' + f.name + '”。其中的聊天会保留并移回聊天列表。', '删除', true)) return;
          state.folders = state.folders.filter(function (x) { return x.id !== f.id; });
          state.conversations.forEach(function (c) { if (c.folderId === f.id) c.folderId = null; });
          state.ui.expandedFolders = (state.ui.expandedFolders || []).filter(function (x) { return x !== f.id; });
          AS.saveNow(); renderSidebar();
        } }
      ], Math.max(8, r.right - 200), r.bottom + 4, { minWidth: 200 });
    }

    function duplicateConversation(c) {
      if (AS.cancelEditMessage) AS.cancelEditMessage({ render: false, save: false, focus: false });
      const nc = AS.clone(c);
      nc.id = AS.uid('c');
      nc.title = c.title + ' (副本)';
      nc.createdAt = Date.now(); nc.updatedAt = Date.now();
      nc.draft = ''; nc.draftAttachments = [];
      (nc.messages || []).forEach(function (m) {
        if (!m || m.role !== 'assistant') return;
        delete m.reasoningStarted; delete m.reasoningMs;
        if (m.streaming) { m.streaming = false; m.cancelled = true; if (!m.content) m.content = '（已停止生成）'; }
      });
      state.conversations.unshift(nc);
      AS.saveNow(); renderSidebar(); AS.toast('已复制聊天', 'ok');
    }

    function moveConvModal(c) {
      AS.openModal('<div class="modal-header"><h2>移动到文件夹</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div>' +
        '<div class="modal-body"><div class="form-field"><label>选择文件夹</label><select class="app-select" id="moveFolderSel"><option value="">（无文件夹）</option>' +
        state.folders.map(function (f) { return '<option value="' + esc(f.id) + '"' + (c.folderId === f.id ? ' selected' : '') + '>' + esc(f.name) + '</option>'; }).join('') +
        '</select></div><p class="set-desc">还没有文件夹？先在侧栏点击“新建文件夹”。</p></div>' +
        '<div class="modal-footer"><button class="btn outline" data-x>取消</button><button class="btn primary" id="moveFolderOk">移动</button></div>', { cls: 'small' });
      $$('#modalRoot [data-x]').forEach(function (b) { b.onclick = function () { AS.closeModal(); }; });
      $('#moveFolderOk').onclick = function () {
        const v = $('#moveFolderSel').value;
        c.folderId = v || null;
        if (v) { const ex = state.ui.expandedFolders || (state.ui.expandedFolders = []); if (ex.indexOf(v) < 0) ex.push(v); }
        AS.touch(c); AS.saveNow(); AS.closeModal(); renderSidebar(); AS.toast('已移动聊天', 'ok');
      };
    }

    async function deleteConversation(c) {
      if (!await AS.confirm('删除聊天', '将删除“' + c.title + '”及其全部消息。此操作不可撤销。', '删除', true)) return;
      if (state.currentId === c.id && AS.cancelEditMessage) AS.cancelEditMessage({ restoreDraft: false, render: false, save: false, focus: false });
      const generating = state.generating;
      if (generating && generating.convId === c.id) {
        generating.cancelled = true;
        try { generating.abort.abort(); } catch (e) {}
        if (state.generating === generating) state.generating = null;
        try { await AS.api('/api/chat/cancel', { method: 'POST', body: { request_id: generating.requestId } }); } catch (e) {}
      }
      state.conversations = state.conversations.filter(function (x) { return x.id !== c.id; });
      if (state.currentId === c.id) state.currentId = state.conversations[0] ? state.conversations[0].id : null;
      AS.saveNow(); renderSidebar();
      if (state.view === 'chat') AS.renderChat();
      AS.toast('已删除聊天', 'ok');
    }

    function paintSideStats() {
      const mem = $('#refMemPill span'), cpu = $('#refCpuPill span');
      if (!mem || !cpu) return;
      const sys = AS.settings && AS.settings.sys;
      if (!sys) { mem.textContent = '0 GB'; cpu.textContent = '0.0%'; return; }
      const used = Math.max(0, (sys.memory_total || 0) - (sys.memory_available || 0));
      mem.textContent = AS.bytes(used);
      cpu.textContent = (sys.cpu_usage != null ? Math.round(sys.cpu_usage) : 0) + '%';
      const mp = $('#refMemPill'); if (mp) mp.title = '已用内存 ' + AS.bytes(used) + ' / ' + AS.bytes(sys.memory_total || 0);
      const cp = $('#refCpuPill'); if (cp) cp.title = (sys.cpu_name || 'CPU') + ' · ' + (sys.cores || '?') + ' 核心';
    }
    AS.refreshSystem = async function () {
      const r = await orig.refreshSystem.apply(this, arguments);
      paintSideStats();
      return r;
    };

    /* ---------- quick model picker ---------- */
    function openQuickModels() {
      const pop = $('#popRoot'), btn = $('#modelPicker');
      if (!pop || !btn) return;
      const oldQuick = pop.querySelector('.ref-quick-models');
      if (oldQuick) {
        if (oldQuick.classList.contains('is-closing')) oldQuick.remove();
        else { AS.animateDismiss(oldQuick, function () { if (pop.querySelector('.ref-quick-models') === oldQuick) pop.replaceChildren(); }); return; }
      }
      uiState();
      pop.innerHTML = '';
      if (AS.lib && !AS.lib.loaded && !AS.lib.loading) AS.fetchLibrary();
      const r = btn.getBoundingClientRect();
      const width = Math.min(748, window.innerWidth - 24);const manualDefault = state.prefs.chatManualLoad !== false;
      pop.innerHTML = '<div class="ref-quick-models" role="dialog" aria-label="快速选择模型">' +
          '<div class="qm-search">' + icon('search') +
            '<input id="qmFilter" placeholder="Type to filter models..." aria-label="过滤模型">' +
            '<button class="qm-clear" id="qmClear" title="关闭" aria-label="关闭">' + icon('x') + '</button></div>' +
          '<div id="qmLoaded"></div>' +
          '<div class="qm-head"><span class="qm-title">Your Models</span><div class="qm-sort" role="group" aria-label="排序">' +
            '<button data-qm-sort="recency" title="按最近修改排序">Recency ↓</button>' +
            '<button data-qm-sort="size" title="按模型体积排序">Size</button>' +
            '<button data-qm-sort="downloaded" title="按本机首次发现时间排序（后端不提供下载时间）">Downloaded</button>' +
          '</div></div>' +
          '<div class="qm-list" id="qmList" role="listbox" aria-label="可用模型"></div>' +
          '<div class="qm-foot"><label class="switch qm-manual-switch"><input type="checkbox" id="qmManual"' + (manualDefault ? ' checked' : '') + '><span></span></label>' +
            '<label for="qmManual">手动选择模型加载参数</label><span class="qm-alt-hint">（或按住</span><kbd class="kbd">Alt</kbd><span class="qm-alt-hint">）</span></div>' +
        '</div>';
      const panel = pop.firstElementChild;
      panel.style.width = width + 'px';
      panel.style.left = Math.max(12, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - 12)) + 'px';
      panel.style.top = Math.min(r.bottom + 34, Math.max(12, window.innerHeight - 120)) + 'px';
      panel.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      paintQuickModels();
      $('#qmFilter').addEventListener('input', function () { const cl = $('#qmClear'), f = $('#qmFilter'); if (cl) { const has = !!(f && f.value); cl.title = has ? '清除筛选' : '关闭'; cl.setAttribute('aria-label', cl.title); } paintQuickModels(); });
      $('#qmClear').onclick = function () { const f = $('#qmFilter'); if (f && f.value) { f.value = ''; f.focus(); paintQuickModels(); } else { AS.closeMenus(); } };
      $$('[data-qm-sort]').forEach(function (b) { b.onclick = function () { state.ui.modelSort = b.dataset.qmSort; AS.saveNow(); paintQuickModels(); }; });
      $('#qmManual').onchange = function () { state.prefs.chatManualLoad = this.checked; AS.saveNow(); };
      setTimeout(function () { const f = $('#qmFilter'); if (f) f.focus(); }, 20);
    }

    function collectModels() {
      const list = [], byId = {};
      const publisherOf = function (m) {
        if (!m) return '';
        if (m.publisher || m.author || m.owner) return m.publisher || m.author || m.owner;
        const repo = String(m.repo || m.repo_id || '');
        return repo.indexOf('/') > 0 ? repo.split('/')[0] : '';
      };
      const capsOf = function (m) {
        let c = m && (m.capabilities != null ? m.capabilities : m.caps);
        if (typeof c === 'string') c = c.split(/[,\s]+/);
        return Array.isArray(c) ? c.filter(Boolean).map(String) : [];
      };
      ((AS.lib && AS.lib.models) || []).forEach(function (m) {
        const item = { key: 'lib:' + m.id, id: m.id, name: m.name || m.id, quant: m.quantization || '', format: m.format || '', size: m.size_bytes || 0, modified: m.modified || 0, architecture: m.architecture || '', contextMax: m.context_max || 0, type: m.type || 'LLM', configured: !!m.configured, publisher: publisherOf(m), capabilities: capsOf(m), params: m.params || m.parameters || m.parameter_size || '', lib: m, loaded: false };
        list.push(item); byId[m.id] = item;
      });
      ((AS.engine && AS.engine.models) || []).forEach(function (m) {
        const hit = byId[m.id];
        if (hit) { hit.loaded = true; return; }
        const item = { key: 'eng:' + m.id, id: m.id, name: m.name || m.id, loaded: true, configured: !!m.configured, quant: m.quantization || '', format: m.format || '', architecture: m.architecture || '', contextMax: m.context_max || m.contextMax || 0, publisher: publisherOf(m), capabilities: capsOf(m), params: m.params || m.parameters || m.parameter_size || '', engine: m, size: Number(m.size_bytes) || 0, modified: 0, type: m.type || 'LLM' };
        list.push(item); byId[m.id] = item;
      });
      return list;
    }

    function paintQuickModels() {
      const listEl = $('#qmList'); if (!listEl) return;
      const loadedEl = $('#qmLoaded');
      const listScroll = listEl.scrollTop, loadedScroll = loadedEl ? loadedEl.scrollTop : 0;
      const restoreScroll = function () { listEl.scrollTop = listScroll; if (loadedEl) loadedEl.scrollTop = loadedScroll; };
      const filterEl = $('#qmFilter');
      const q = (filterEl ? filterEl.value : '').trim().toLowerCase();
      const clearEl = $('#qmClear');
      if (clearEl) { const label = q ? '清除筛选' : '关闭'; clearEl.title = label; clearEl.setAttribute('aria-label', label); }
      const sort = state.ui.modelSort || 'recency';
      const models = collectModels();
      models.forEach(function (m) { if (m.id && !state.ui.modelSeen[m.id]) state.ui.modelSeen[m.id] = Date.now(); });
      const rank = {
        recency: function (m) { return m.loaded ? Number.MAX_SAFE_INTEGER : (m.modified || 0); },
        size: function (m) { return m.size || 0; },
        downloaded: function (m) { return m.loaded ? Number.MAX_SAFE_INTEGER : (state.ui.modelSeen[m.id] || m.modified || 0); }
      };
      const matches = function (m) { return !q || [m.name, m.id, m.quant, m.format, m.architecture, m.publisher, (m.capabilities || []).join(' ')].join(' ').toLowerCase().indexOf(q) >= 0; };
      // The real engine inventory is always surfaced first, as in the reference.
      const loadedShown = models.filter(function (m) { return m.loaded && matches(m); });
      const shown = models.filter(function (m) { return !m.loaded && matches(m); }).sort(function (a, b) {
        const d = rank[sort](b) - rank[sort](a);
        return d || String(a.name).localeCompare(String(b.name));
      });
      $$('[data-qm-sort]').forEach(function (b) { b.classList.toggle('active', b.dataset.qmSort === sort); });
      if (loadedEl) {
        if (!loadedShown.length) loadedEl.innerHTML = '';
        else {
          const st = AS.engine.status || {}, used = st.memory_used_bytes != null ? st.memory_used_bytes : st.vram_used_bytes, total = st.memory_total_bytes != null ? st.memory_total_bytes : st.vram_total_bytes;
          const memoryBytes = function (n) {
            n = Number(n) || 0; if (n <= 0) return ''; if (n < 1024) return Math.round(n) + ' B';
            const u = ['KB', 'MB', 'GB', 'TB']; let at = -1;
            do { n /= 1024; at++; } while (n >= 1024 && at < u.length - 1);
            return n.toFixed(2).replace(/\.00$/, '') + ' ' + u[at];
          };
          const memory = used != null && total ? '<span class="qm-memory">Memory Consumption: <b>' + esc(memoryBytes(used)) + '</b> <i>/</i> ' + esc(memoryBytes(total)) + '</span>' : '';
          const pct = engineLoading() ? engineProgress() : null;
          const progress = pct != null ? '<div class="qm-progress" role="progressbar" aria-label="模型加载进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><i style="width:' + pct + '%"></i></div>' : '';
          loadedEl.innerHTML = progress + '<div class="qm-loaded-head"><span>Currently Loaded (' + loadedShown.length + ')</span>' + memory + '</div>' + loadedShown.map(quickRowHTML).join('');
          $$('[data-qm-key]', loadedEl).forEach(function (row) {
            const select = function (e) { if (e.target.closest('.qm-eject')) return; const m = loadedShown.find(function (x) { return x.key === row.dataset.qmKey; }); if (m) chooseQuickModel(m, e); };
            row.onclick = select;
            row.onkeydown = function (e) { if (e.target.closest('.qm-eject')) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(e); } };
          });
          $$('.qm-eject', loadedEl).forEach(function (b) { b.onclick = async function (e) { e.stopPropagation(); if (b.disabled) return; b.disabled = true; try { await AS.api('/api/engine/stop', { method: 'POST', body: {} }); AS.toast('已请求卸载模型', 'ok'); AS.refreshEngine(); paintQuickModels(); } catch (err) { AS.toast('卸载失败：' + err.message, 'error'); b.disabled = false; } }; });
        }
      }
      if (!shown.length) { listEl.innerHTML = ''; if (!loadedShown.length) {
        listEl.innerHTML = quickEmptyHTML(q, models.length);
        bindQuickEmpty();
        } restoreScroll(); return;
      }
      listEl.innerHTML = shown.map(quickRowHTML).join('');
      $$('[data-qm-key]', listEl).forEach(function (row) {
        const select = function (e) {
          const m = shown.find(function (x) { return x.key === row.dataset.qmKey; });
          if (m) chooseQuickModel(m, e);
        };
        row.onclick = select;
        row.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(e); } };
      });
      restoreScroll();
    }

    function quickEngineSignature() {
      const e = AS.engine || {}, st = e.status || {}, h = st.health || {};
      return JSON.stringify([!!e.ready, e.loading === true, e.managed === true, e.modelsStale === true, e.modelId || '', e.model || '', e.error || '', e.state || '', (e.models || []).map(function (m) { return m && m.id; }), st.state || '', st.status || '', st.loading === true, st.progress, st.loading_progress, h.progress, st.memory_used_bytes, st.vram_used_bytes, st.memory_total_bytes, st.vram_total_bytes, st.error || '']);
    }
    function engineLoading() {
      const st = AS.engine.status || {};
      return st.state === 'loading' || st.loading === true || AS.engine.loading === true;
    }
    // Only real status values: no progress is invented when the backend reports none.
    function engineProgress() {
      const st = AS.engine.status || {}, health = st.health || {};
      const raw = st.progress != null ? st.progress : (st.loading_progress != null ? st.loading_progress : health.progress);
      if (raw == null || raw === '') return null;
      const n = Number(raw);
      if (!isFinite(n) || n < 0) return null;
      return Math.min(100, Math.round(n <= 1 ? n * 100 : n));
    }
    function qmSize(n) {
      n = Number(n) || 0; if (n <= 0) return ''; if (n < 1024) return Math.round(n) + ' B';
      const u = ['KB', 'MB', 'GB', 'TB']; let at = -1; do { n /= 1024; at++; } while (n >= 1024 && at < u.length - 1);
      return n.toFixed(2) + ' ' + u[at];
    }
    // Optional capability icons are shown only when the library/engine row really reports them.
    function capChipsHTML(m) {
      return (m.capabilities || []).map(function (raw) {
        const k = String(raw).toLowerCase().replace(/[-\s]+/g, '_');
        let glyph = 'check', tone = 'neutral', label = String(raw).replace(/_/g, ' ');
        if (k === 'vision' || k === 'multimodal') { glyph = 'eye'; tone = 'vision'; label = 'Vision'; }
        else if (k === 'tool_use' || k === 'tools' || k === 'function_calling') { glyph = 'tool'; tone = 'tool'; label = 'Tool Use'; }
        else if (k === 'reasoning' || k === 'thinking') { glyph = 'zap'; tone = 'reason'; label = 'Reasoning'; }
        return '<span class="qm-cap qm-cap-' + tone + '" title="' + esc(label) + '" aria-label="' + esc(label) + '">' + icon(glyph, 'sm') + '</span>';
      }).join('');
    }
    // Metadata columns: each chip is a real library field, empty ones collapse.
    function metaChipsHTML(m) {
      const chips = [];
      if (!m.loaded && m.quant) chips.push('<span class="qm-chip qm-quant" title="量化方式">' + esc(m.quant) + '</span>');
      if (m.loaded && m.contextMax) chips.push('<span class="qm-chip qm-active-tag" title="最大上下文（config.json 声明）">Context: ' + esc(m.contextMax) + '</span>');
      if (m.format) chips.push(m.loaded ? '<span class="qm-chip qm-active-tag" title="权重格式">' + esc(m.format) + '</span>' : '');
      return chips.join('');
    }

    function quickRowHTML(m) {
      const active = m.loaded && (state.activeModel === m.id || (!state.activeModel && AS.engine.modelId === m.id) || AS.engine.modelId === m.id);
      const isLoading = active && engineLoading();
      const pct = isLoading ? engineProgress() : null;
      const publisher = m.publisher || '';
      const params = m.params || '';
      const format = m.format ? '<span class="qm-format-chip" title="权重格式">' + esc(m.format) + '</span>' : '';
      const canEject = m.loaded && !isLoading && AS.engine && AS.engine.managed;
      return '<div class="qm-row' + (active ? ' active' : '') + (m.loaded ? ' loaded' : '') + '" tabindex="0" role="option" aria-selected="' + (active ? 'true' : 'false') + '" data-qm-key="' + esc(m.key) + '" title="' + esc(m.id) + '">' +
        '<span class="qm-ident"><span class="qm-name">' + esc(m.name) + '</span><span class="qm-meta">' + metaChipsHTML(m) + '</span><span class="qm-caps">' + capChipsHTML(m) + '</span></span>' +
        '<span class="qm-pub" title="' + esc(publisher) + '">' + esc(publisher) + '</span>' +
        '<span class="qm-params">' + esc(params) + '</span>' +
        '<span class="qm-arch">' + (m.architecture ? '<span class="qm-arch-badge">' + esc(m.architecture) + '</span>' : '') + '</span>' +
        (isLoading ? '<span class="qm-loading">Loading' + (pct != null ? ' ' + pct + '%' : '...') + '</span>' : '') +
        (!m.loaded ? format : '') +
        (m.loaded && !isLoading ? '<button type="button" class="qm-eject"' + (canEject ? '' : ' disabled title="此模型由外部上游管理，无法在此卸载"') + '>' + icon('upload', 'sm') + '<span>Eject</span></button>' : '') +
        '<span class="qm-size">' + qmSize(m.size) + '</span>' +
        (!m.loaded ? '<span class="qm-chev">' + icon('chevronright', 'sm') + '</span>' : '') + '</div>';
    }

    function chooseQuickModel(m, e) {
      const pref = state.prefs.chatManualLoad;const manual = (pref === undefined ? true : !!pref) || !!(e && e.altKey);
      const pop = $('#popRoot'), oldQuick = pop && pop.querySelector('.ref-quick-models');
      if (oldQuick && AS.animateDismiss) AS.animateDismiss(oldQuick, function () { if (pop.querySelector('.ref-quick-models') === oldQuick) pop.replaceChildren(); });
      if (m.lib) {
        // Only the configured LLM can be started by the managed engine; never show a load dialog that would start a different model.
        if (m.lib.type !== 'LLM' || !m.lib.configured) { AS.useLibraryModel(m.lib); return; }
        if (manual) { openLoadModal(m.lib); return; }
        AS.useLibraryModel(m.lib); return;
      }
      if (manual) { openLoadModal(m.engine || { id: m.id, name: m.name }); return; }
      state.activeModel = m.id; AS.saveNow();
      if (AS.updateComposer) AS.updateComposer();
      AS.toast('当前对话模型：' + m.name, 'ok', 1800);
    }

    function quickEmptyHTML(q, total) {
      const lib = AS.lib || {};
      if (q && total) return '<div class="qm-empty">' + icon('search') + '<strong>没有匹配的模型</strong><span>换个关键词，或清除过滤查看全部。</span></div>';
      if (!lib.loaded && !lib.error) return '<div class="qm-empty"><span class="ref-spinner"></span><strong>正在扫描本地模型…</strong><span>读取模型目录后会在这里列出。</span></div>';
      if (lib.error) return '<div class="qm-empty">' + icon('alert') + '<strong>读取模型目录失败</strong><span>' + esc(lib.error) + '</span><button class="btn outline sm" id="qmRetry">重试</button></div>';
      return '<div class="qm-empty">' + icon('cube') + '<strong>尚未下载模型</strong><span>本地模型目录中没有可加载的语言模型。</span><div class="qm-empty-actions"><button class="btn outline sm" id="qmOpenLibrary">打开模型库</button><button class="btn outline sm" id="qmOpenDiscover">浏览模型发现</button></div></div>';
    }
    function bindQuickEmpty() {
      const retry = $('#qmRetry'); if (retry) retry.onclick = function () { AS.fetchLibrary().then(function () { if ($('.ref-quick-models')) paintQuickModels(); }); };
      const lib = $('#qmOpenLibrary'); if (lib) lib.onclick = function () { AS.closeMenus(); AS.showView('library'); };
      const disc = $('#qmOpenDiscover'); if (disc) disc.onclick = function () { AS.closeMenus(); AS.showView('discover'); };
    }
    AS.openModelMenu = openQuickModels;

    /* ---------- load configuration modal (X01) ---------- */
    function openLoadModal(model, draft) {
      if (AS.guardModelLoad && !AS.guardModelLoad(model)) return;
      Promise.all([
        AS.api('/api/settings').catch(function (e) { return { __error: e }; }),
        AS.api('/api/engine/config').catch(function (e) { return { __error: e }; })
      ]).then(function (res) { paintLoadModal(model, draft, res[0] || {}, res[1] || {}); });
    }

    function paintLoadModal(model, draft, settingsRes, cfgRes) {
      if (settingsRes.__error && cfgRes.__error) {
        AS.openModal('<div class="modal-header"><h2>加载模型</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div><div class="modal-body"><p class="set-desc">读取本地服务配置失败：' + esc(settingsRes.__error.message || '未知错误') + '</p></div><div class="modal-footer"><button class="btn" data-x>关闭</button><button class="btn primary" id="lmRetry">重试</button></div>', { cls: 'small' });
        $$('#modalRoot [data-x]').forEach(function (b) { b.onclick = function () { AS.closeModal(); }; });
        const retry = $('#lmRetry'); if (retry) retry.onclick = function () { AS.closeModal(); openLoadModal(model, draft); };
        return;
      }
      const cfg = cfgRes && !cfgRes.__error ? cfgRes : {};
      const st = AS.engine.status || {};
      const managed = cfg.managed != null ? !!cfg.managed : !!st.managed;
      const ready = !!AS.engine.ready;
      const settings = (settingsRes && settingsRes.settings) || AS.settings || {};
      const schema = (settingsRes && settingsRes.schema) || {};
      const name = (model && (model.name || model.id)) || cfg.model_id || AS.engine.modelId || ((AS.lib.models.find(function (m) { return m.configured; }) || {}).name) || '本地模型';
      const key = (model && (model.id || model.name)) || cfg.model_id || 'default';
      const saved = state.ui.loadConfigs[key] || {};
      const ctx = draft ? draft.context : (saved.context || settings.context_length || 4096);
      const cpu = draft ? draft.cpu : (saved.cpu != null ? saved.cpu : (settings.cpu_threads != null ? settings.cpu_threads : 0));
      const remember = draft ? draft.remember : saved.remember === true;
      const advanced = !!state.prefs.loadAdvanced;
      const maxCtx = (model && model.context_max) || 0;
      const mem = { gpu: (model && typeof model.estimated_gpu_bytes === 'number') ? model.estimated_gpu_bytes : (Number.isFinite(st.estimated_gpu_bytes) ? st.estimated_gpu_bytes : null), total: (model && typeof model.estimated_total_bytes === 'number') ? model.estimated_total_bytes : (Number.isFinite(st.estimated_total_bytes) ? st.estimated_total_bytes : null) };
      const ext = Object.assign({ gpu: 24, evalBatch: 2048, physicalBatch: 512, maxConcurrent: 4, contextCheckpoints: 32, unifiedKV: true, kvGpu: true, keepMemory: true, mmap: true, reasoningBudget: '', ropeFreqBase: 'auto', ropeFreqScale: 'auto', ropeFreqBaseManual: false, ropeFreqScaleManual: false, onDemand: 'auto', seedManual: false, seed: '', speculative: 'off', chatTemplate: 'auto', flashAttention: true, kQuantEnabled: false, kQuantType: '', vQuantEnabled: false, vQuantType: '', llamaOverride: false, llamaArgs: '' }, saved.extras || {});
      const ctxSpec = schema.context_length || { min: 512, max: 1048576 };
      const cpuSpec = schema.cpu_threads || { min: 0, max: 18 };
      const HELP = { context: '模型上下文窗口上限', gpu: '卸载到 GPU 的层数', cpu: '推理使用的 CPU 线程数', evalBatch: '一次评估的 token 批量', physicalBatch: '物理批处理大小', maxConcurrent: '最大并发预测数', unifiedKV: '统一 KV 缓存（实验性）', contextCheckpoints: '上下文检查点数量', reasoningBudget: '推理预算提示消息', ropeFreqBase: '默认自动；勾选后可手动覆盖', ropeFreqScale: '默认自动；勾选后可手动覆盖', kvGpu: '把 KV 缓存放在 GPU 显存', keepMemory: '加载后不释放模型内存', mmap: '使用内存映射读取权重', seed: '固定随机种子；关闭时每次随机', speculative: '投机解码开关', chatTemplate: '聊天模板；仅保存在本机', flashAttention: '快速注意力实现', kQuant: 'K 缓存量化类型（实验性）', vQuant: 'V 缓存量化类型（实验性）' };
      const withHelp = function (id, label) { return label + (HELP[id] ? ' <span class="lm-help" title="' + HELP[id] + '">?</span>' : ''); };
      const fieldNum = function (id, label, val, min, max) {
        return '<div class="lm-field"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label><input class="lm-num" id="lm-' + id + '" data-lm-extra="' + id + '" type="number" min="' + min + '" max="' + max + '" value="' + esc(val) + '"></div></div>';
      };
      const fieldToggle = function (id, label) {
        return '<div class="lm-field lm-toggle-row"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label><label class="lm-demo-switch"><input id="lm-' + id + '" data-lm-toggle="' + id + '" type="checkbox"' + (ext[id] ? ' checked' : '') + '><span></span></label></div></div>';
      };
      const fieldText = function (id, label, val, placeholder) {
        return '<div class="lm-field"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label></div><input class="lm-text-input" id="lm-' + id + '" data-lm-extra="' + id + '" type="text" placeholder="' + placeholder + '" value="' + esc(val) + '"></div>';
      };
      const fieldRope = function (id, label) {
        return '<div class="lm-field lm-rope-row"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label><input class="lm-mini-check" id="lm-' + id + 'Manual" data-lm-toggle="' + id + 'Manual" type="checkbox"' + (ext[id + 'Manual'] ? ' checked' : '') + '><span class="grow"></span><span class="lm-rope-state">自动</span></div><input class="lm-text-input lm-rope-val" id="lm-' + id + '" data-lm-extra="' + id + '" type="text" placeholder="auto" value="' + esc(ext[id]) + '"' + (ext[id + 'Manual'] ? '' : ' hidden') + '></div>';
      };
      const CHAT_TEMPLATES = [['auto', 'Auto'], ['chatml', 'ChatML'], ['llama3', 'Llama 3'], ['mistral', 'Mistral'], ['qwen', 'Qwen'], ['gemma', 'Gemma']];
      const QUANT_TYPES = [['', 'Experimental'], ['f16', 'F16'], ['q8_0', 'Q8_0'], ['q4_0', 'Q4_0'], ['q4_1', 'Q4_1'], ['q5_0', 'Q5_0'], ['q5_1', 'Q5_1']];
      const fieldSelect = function (id, label, val, options) {
        return '<div class="lm-field"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label><select class="lm-select-live lm-select-sm" id="lm-' + id + '" data-lm-extra="' + id + '">' + options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(val) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></div></div>';
      };
      const fieldSeed = function () {
        const manual = !!ext.seedManual;
        return '<div class="lm-field lm-seed-row"><div class="lm-field-head"><label for="lm-seedManual">' + withHelp('seed', '种子') + '</label><input class="lm-mini-check" id="lm-seedManual" data-lm-toggle="seedManual" type="checkbox"' + (manual ? ' checked' : '') + '><span class="grow"></span><input class="lm-num lm-seed-val" id="lm-seed" data-lm-extra="seed" type="number" min="0" max="4294967295" step="1" value="' + esc(ext.seed) + '" aria-label="随机种子值"' + (manual ? '' : ' hidden') + '><span class="lm-seed-random" id="lm-seedRandom"' + (manual ? ' hidden' : '') + '>随机种子</span></div></div>';
      };
      const fieldQuant = function (id, label) {
        const on = !!ext[id + 'Enabled'];
        return '<div class="lm-field lm-quant-row"><div class="lm-field-head"><label for="lm-' + id + 'Enabled">' + withHelp(id, label) + '</label><input class="lm-mini-check" id="lm-' + id + 'Enabled" data-lm-toggle="' + id + 'Enabled" type="checkbox"' + (on ? ' checked' : '') + '><select class="lm-quant-select" id="lm-' + id + 'Type" data-lm-extra="' + id + 'Type" aria-label="' + esc(label) + '"' + (on ? '' : ' disabled') + '>' + QUANT_TYPES.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(ext[id + 'Type'] || '') === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select><span class="grow"></span></div></div>';
      };
      const fieldTemplate = function () {
        const current = ext.chatTemplate || 'auto';
        const hit = CHAT_TEMPLATES.find(function (pair) { return pair[0] === current; }) || CHAT_TEMPLATES[0];
        return '<div class="lm-field lm-template-row"><div class="lm-field-head"><label for="lm-chatTemplate">' + withHelp('chatTemplate', 'Chat Template') + '</label><button type="button" class="lm-row-btn" id="lm-chatTemplate" data-lm-template="' + esc(current) + '" title="Chat Template: ' + esc(hit[1]) + '" aria-label="Chat Template: ' + esc(hit[1]) + '" aria-haspopup="menu">' + icon('chevronright', 'sm') + '</button></div></div>';
      };
      // Reference order: context, GPU, CPU, then the advanced fields in this exact sequence.
      // All advanced values are local UI preferences under state.ui.loadConfigs; the backend does not consume them.
      const advHTML = !advanced ? '' : '<div class="lm-adv">' +
        fieldNum('evalBatch', '评估批处理大小', ext.evalBatch, 32, 16384) +
        fieldNum('physicalBatch', 'Physical Batch Size', ext.physicalBatch, 1, 4096) +
        fieldNum('maxConcurrent', 'Max Concurrent Predictions <span class="lm-mini">Experimental</span>', ext.maxConcurrent, 1, 64) +
        fieldToggle('unifiedKV', 'Unified KV Cache <span class="lm-mini">Experimental</span>') +
        fieldNum('contextCheckpoints', 'Context Checkpoints', ext.contextCheckpoints, 1, 256) +
        fieldText('reasoningBudget', 'Reasoning Budget Message', ext.reasoningBudget, 'Enter text here') +
        fieldRope('ropeFreqBase', 'RoPE 频率基') +
        fieldRope('ropeFreqScale', 'RoPE 频率比例') +
        fieldToggle('kvGpu', '将 KV 缓存卸载到 GPU 内存') +
        fieldToggle('keepMemory', '保持模型在内存中') +
        fieldToggle('mmap', '尝试 mmap()') +
        '<div class="lm-field"><div class="lm-field-head"><label for="lmOnDemand">On-Demand Tensor Loading</label><select class="lm-select-live lm-select-sm" id="lmOnDemand" data-lm-extra="onDemand"><option value="auto"' + (ext.onDemand === 'auto' ? ' selected' : '') + '>Auto</option><option value="on"' + (ext.onDemand === 'on' ? ' selected' : '') + '>On</option><option value="off"' + (ext.onDemand === 'off' ? ' selected' : '') + '>Off</option></select></div></div>' +
        fieldSeed() +
        fieldSelect('speculative', 'Speculative Decoding', ext.speculative, [['off', 'Off'], ['on', 'On']]) +
        fieldTemplate() +
        fieldToggle('flashAttention', '快速注意力') +
        fieldQuant('kQuant', 'K 缓存量化类型') +
        fieldQuant('vQuant', 'V 缓存量化类型') +
        '<div class="lm-field lm-override-row"><div class="lm-field-head"><label for="lm-llamaOverride">llama.cpp Arguments Override</label><label class="lm-demo-switch"><input id="lm-llamaOverride" data-lm-toggle="llamaOverride" type="checkbox"' + (ext.llamaOverride ? ' checked' : '') + '><span></span></label></div><input class="lm-text-input lm-override-args" id="lm-llamaArgs" data-lm-extra="llamaArgs" type="text" placeholder="--arg value" value="' + esc(ext.llamaArgs) + '" aria-label="llama.cpp arguments"' + (ext.llamaOverride ? '' : ' hidden') + '></div>' +
        '</div>';
      AS.openModal(
        '<div class="lm-head"><button class="icon-btn" id="lmBack" title="返回快速选择" aria-label="返回">' + icon('chevronleft') + '</button>' +
          '<h2>' + esc(name) + '</h2>' +
          '</div>' +
        '<div class="lm-body">' +
          '<div class="lm-mem"><div class="lm-mem-title"><span>Estimated Memory Usage</span><span class="lm-beta">Beta</span><span class="grow"></span><span class="lm-mem-vals"><span>GPU <b>' + (mem.gpu != null ? esc(AS.bytes(mem.gpu)) : '不可用') + '</b></span><span>Total <b>' + (mem.total != null ? esc(AS.bytes(mem.total)) : '不可用') + '</b></span></span></div>' +
            '</div>' +
          '<div class="lm-field"><div class="lm-field-head"><label for="lmContext">上下文长度 <span class="lm-help" title="模型上下文窗口上限">?</span></label><input class="lm-num" id="lmContext" type="number" min="' + esc(ctxSpec.min || 512) + '" max="' + esc(ctxSpec.max || 1048576) + '" step="256" value="' + esc(ctx) + '"></div>' +
            '<div class="lm-hint">' + (maxCtx ? '模型支持最多 <span class="lm-inline-value">' + esc(maxCtx) + '</span> 个 token' : '受管引擎下次启动时使用此值') + '</div>' +
            '<input class="lm-range" id="lmContextRange" aria-label="上下文长度滑块" type="range" min="' + esc(ctxSpec.min || 512) + '" max="' + esc(ctxSpec.max || 1048576) + '" step="256" value="' + esc(ctx) + '"></div>' +
          '<div class="lm-field"><div class="lm-field-head"><label for="lmGpu">GPU 卸载 <span class="lm-help" title="卸载到 GPU 的层数">?</span></label><input class="lm-num" id="lmGpu" data-lm-extra="gpu" type="number" min="0" max="999" value="' + esc(ext.gpu) + '" aria-label="GPU 卸载"></div>' +
            '<input class="lm-range" data-lm-range="gpu" aria-label="GPU 卸载滑块" type="range" min="0" max="99" value="' + esc(Math.min(99, ext.gpu)) + '"></div>' +
          '<div class="lm-field"><div class="lm-field-head"><label for="lmCpu">CPU 线程池大小 <span class="lm-help" title="推理使用的 CPU 线程数">?</span></label><input class="lm-num" id="lmCpu" type="number" min="' + esc(cpuSpec.min || 0) + '" max="' + esc(cpuSpec.max || 18) + '" value="' + esc(cpu) + '"></div>' +
            '<input class="lm-range" id="lmCpuRange" aria-label="CPU 线程池大小滑块" type="range" min="' + esc(cpuSpec.min || 0) + '" max="' + esc(cpuSpec.max || 18) + '" value="' + esc(cpu) + '"></div>' +
          advHTML +
        '</div>' +
        '<div class="lm-foot">' +
          '<label class="lm-check"><input type="checkbox" id="lmRemember"' + (remember ? ' checked' : '') + '><span>Remember settings for <span class="lm-inline-value">' + esc(name) + '</span></span></label>' +
          '<span class="grow"></span>' +
          '<button class="btn" data-x>取消</button>' +
          (!managed ? '' : (ready ? '<button class="btn outline" id="lmUnload">卸载模型</button>' : '<button class="btn primary" id="lmLoad">加载模型 <span class="kbd-in-btn">Ctrl+Enter</span></button>')) +
          '<label class="lm-check lm-advanced-check"><input type="checkbox" id="lmAdvanced"' + (advanced ? ' checked' : '') + '><span>Show advanced settings</span></label>' +
        '</div>', { cls: 'ref-load-modal' }
      );
      $$('#modalRoot [data-x]').forEach(function (b) { b.onclick = function () { AS.closeModal(); }; });
      const back = $('#lmBack'); if (back) back.onclick = function () { AS.closeModal(); openQuickModels(); };
      const range = $('#lmContextRange'), num = $('#lmContext'), cpuEl = $('#lmCpu'), cpuRange = $('#lmCpuRange'), rememberEl = $('#lmRemember');
      if (cpuRange && cpuEl) { cpuRange.oninput = function () { cpuEl.value = cpuRange.value; }; cpuEl.oninput = function () { cpuRange.value = cpuEl.value; }; }
      if (range && num) {
        range.oninput = function () { num.value = range.value; };
        num.oninput = function () { range.value = num.value; };
      }
      const advEl = $('#lmAdvanced');
      if (advEl) advEl.onchange = function () {
        state.prefs.loadAdvanced = advEl.checked; AS.saveNow();
        openLoadModal(model, { context: Number(num.value), cpu: Number(cpuEl.value), remember: !!(rememberEl && rememberEl.checked) });
      };
      function saveExtras() {
        const root = $('#modalRoot') || document;
        const extras = Object.assign({}, (state.ui.loadConfigs[key] || {}).extras || {});
        $$('[data-lm-extra]', root).forEach(function (el) { extras[el.dataset.lmExtra] = el.type === 'number' ? Number(el.value) : el.value; });
        $$('[data-lm-toggle]', root).forEach(function (el) { extras[el.dataset.lmToggle] = el.checked; });
        state.ui.loadConfigs[key] = Object.assign({}, state.ui.loadConfigs[key] || {}, { extras: extras }); AS.saveNow();
      }
      const modalRoot = $('#modalRoot') || document;
      $$('[data-lm-extra],[data-lm-toggle]', modalRoot).forEach(function (el) { el.addEventListener('change', saveExtras); });
      $$('.lm-rope-row', $('#modalRoot') || document).forEach(function (row) {
        const cb = row.querySelector('.lm-mini-check'), val = row.querySelector('.lm-rope-val'), st = row.querySelector('.lm-rope-state');
        const sync = function () { if (val) val.hidden = !(cb && cb.checked); if (st) st.textContent = cb && cb.checked ? '手动' : '自动'; };
        if (cb) cb.addEventListener('change', sync);
        sync();
      });
      const seedCb = $('#lm-seedManual');
      if (seedCb) {
        const seedVal = $('#lm-seed'), seedRandom = $('#lm-seedRandom');
        const syncSeed = function () { if (seedVal) seedVal.hidden = !seedCb.checked; if (seedRandom) seedRandom.hidden = seedCb.checked; };
        seedCb.addEventListener('change', syncSeed);
        syncSeed();
      }
      [['kQuant'], ['vQuant']].forEach(function (pair) {
        const cb = $('#lm-' + pair[0] + 'Enabled'), sel = $('#lm-' + pair[0] + 'Type');
        if (!cb || !sel) return;
        const syncQuant = function () { sel.disabled = !cb.checked; };
        cb.addEventListener('change', syncQuant);
        syncQuant();
      });
      const overrideCb = $('#lm-llamaOverride'), overrideArgs = $('#lm-llamaArgs');
      if (overrideCb && overrideArgs) {
        const syncOverride = function () { overrideArgs.hidden = !overrideCb.checked; };
        overrideCb.addEventListener('change', syncOverride);
        syncOverride();
      }
      const tplBtn = $('#lm-chatTemplate');
      if (tplBtn) tplBtn.onclick = function () {
        const r = tplBtn.getBoundingClientRect();
        const current = ((state.ui.loadConfigs[key] || {}).extras || {}).chatTemplate || 'auto';
        AS.openMenu(CHAT_TEMPLATES.map(function (pair) {
          return { label: pair[1], selected: pair[0] === current, onClick: function () {
            const extras = Object.assign({}, (state.ui.loadConfigs[key] || {}).extras || {}, { chatTemplate: pair[0] });
            state.ui.loadConfigs[key] = Object.assign({}, state.ui.loadConfigs[key] || {}, { extras: extras }); AS.saveNow();
            tplBtn.dataset.lmTemplate = pair[0]; tplBtn.title = 'Chat Template: ' + pair[1]; tplBtn.setAttribute('aria-label', 'Chat Template: ' + pair[1]);
            AS.toast('聊天模板已保存到本机：' + pair[1], 'ok', 1800);
          } };
        }), Math.max(8, r.right - 200), r.bottom + 4, { minWidth: 200 });
      };
      $$('[data-lm-range]', document).forEach(function (el) { el.addEventListener('input', function () { const n = $('#lm' + el.dataset.lmRange.charAt(0).toUpperCase() + el.dataset.lmRange.slice(1)); if (n) n.value = el.value; saveExtras(); }); });
      function readValues() {
        const c = Number(num.value), t = Number(cpuEl.value);
        if (!isFinite(c) || c < (ctxSpec.min || 512) || c > (ctxSpec.max || 1048576)) { AS.toast('上下文长度范围：' + (ctxSpec.min || 512) + ' – ' + (ctxSpec.max || 1048576), 'warn'); return null; }
        if (!isFinite(t) || t < (cpuSpec.min || 0) || t > (cpuSpec.max || 18)) { AS.toast('CPU 线程范围：' + (cpuSpec.min || 0) + ' – ' + (cpuSpec.max || 18), 'warn'); return null; }
        return { context: Math.round(c), cpu: Math.round(t) };
      }
      const loadBtn = $('#lmLoad');
      if (loadBtn) loadBtn.onclick = async function () {
        if (!managed) return;
        const values = readValues(); if (!values) return;
        if (rememberEl && rememberEl.checked) state.ui.loadConfigs[key] = Object.assign({}, state.ui.loadConfigs[key] || {}, { context: values.context, cpu: values.cpu, remember: true });
        state.params.context_length = values.context; state.params.cpuThreads = values.cpu; AS.saveNow();
        loadBtn.disabled = true; loadBtn.textContent = '正在保存…';
        try {
          await AS.api('/api/settings', { method: 'PUT', body: { context_length: values.context, cpu_threads: values.cpu } });
          await AS.api('/api/engine/start', { method: 'POST', body: { wait: false } });
          AS.closeModal(); AS.toast('已请求加载模型，引擎正在启动…', 'ok'); AS.refreshEngine(); AS.refreshLogs();
        } catch (e) { AS.toast('加载失败：' + e.message, 'error', 5000); loadBtn.disabled = false; loadBtn.textContent = '加载模型'; }
      };
      const unload = $('#lmUnload');
      if (unload) unload.onclick = async function () {
        if (!await AS.confirm('卸载模型', '将停止由 Aila Studio 启动的引擎进程并释放显存。', '卸载')) return;
        unload.disabled = true;
        try { await AS.api('/api/engine/stop', { method: 'POST', body: {} }); AS.toast('已请求卸载模型', 'ok'); AS.closeModal(); AS.refreshEngine(); AS.refreshLogs(); }
        catch (e) { AS.toast('卸载失败：' + e.message, 'error'); unload.disabled = false; }
      };
      if (NS._loadKeyHandler) document.removeEventListener('keydown', NS._loadKeyHandler);
      NS._loadKeyHandler = function (e) {
        if (!$('#lmContext')) { document.removeEventListener('keydown', NS._loadKeyHandler); NS._loadKeyHandler = null; return; }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); const b = $('#lmLoad'); if (b && !b.disabled) b.click(); }
      };
      document.addEventListener('keydown', NS._loadKeyHandler);
    }
    AS.openLoadModal = openLoadModal;

    /* ---------- mount ---------- */
    if (typeof AS.updateComposer === 'function') {
      const origUpdateComposer = AS.updateComposer;
      AS.updateComposer = function () {
        const r = origUpdateComposer.apply(this, arguments);
        paintMeta();
        return r;
      };
    }
    const picker = $('#modelPicker');
    if (picker) {
      picker.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      picker.onclick = function () { AS.openModelMenu(); };
    }
    document.addEventListener('mousedown', function () {
      setTimeout(function () {
        const pop = $('#popRoot');
        if (!pop || !pop.children.length) { const b = $('#refIntegrationsBtn'); if (b) b.classList.remove('active'); }
      }, 0);
    });
    NS.openLoadModal = openLoadModal;
    NS.openQuickModels = openQuickModels;
    NS.openIntegrations = toggleIntegrations;
    NS.getState = function () { return { split: splitSide(), newWindowOpen: !!paneConversation(), newWindowId: state.ui.chatSplitId || null, paramsOpen: !!state.ui.paramsOpen, manualLoad: !!state.prefs.chatManualLoad, sort: state.ui.modelSort }; };
    AS.renderSidebar();
    if (state.view === 'chat') AS.renderChat();
    paintMeta();
  });
})();
