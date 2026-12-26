/* Aila Studio · reference chat surface: sidebar, conversation area, composer, pickers */
(function () {
  'use strict';
  const AS = window.AS, state = AS.state, $ = AS.$, $$ = AS.$$, icon = AS.icon, esc = AS.esc;
  const tr = function (key) { return AS.i18n ? AS.i18n.t(key) : key; };
  const NS = window.AilaRefChat = window.AilaRefChat || {};
  NS.version = 'chat-1';
  const Vision = window.AilaVision;
  NS.vision = Vision;
  // Factory targets for the load editor. A row is "modified" only when its
  // current editor value differs from this object; trash restores the target.
  // These are deliberately independent from persisted globals or presets.
  const MODEL_LOAD_DEFAULTS = Object.freeze({
    context: 4096, gpu: 24, cpu: 0, evalBatch: 2048, physicalBatch: 512, maxConcurrent: 4,
    unifiedKV: true, contextCheckpoints: 32, reasoningBudget: '', ropeFreqBase: 'auto', ropeFreqScale: 'auto',
    ropeFreqBaseManual: false, ropeFreqScaleManual: false, onDemand: 'auto', kvGpu: true, keepMemory: true,
    mmap: true, seedManual: false, seed: '', speculative: 'auto', mtpMaxContext: 262144, dflash2Quant: 'nf4',
    dflash2GpuCodebooks: false, chatTemplate: 'auto', flashAttention: true, kQuantEnabled: false, kQuantType: 'f16',
    vQuantEnabled: false, vQuantType: 'f16', llamaOverride: false, llamaArgs: ''
  });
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
    if (state.activeInstanceId) {
      const chosen = (e.instances || []).find(function (i) { return i && i.instance_id === state.activeInstanceId; });
      return !!(chosen && AS.modelRuntime.phaseOf(chosen) === 'ready' && (!active || chosen.model_id === active));
    }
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
  // The Aila engine reports its resident model footprint plus per-session device/host reservations in /health.
  // Derive the load estimate from that telemetry for the model that is actually loaded; never borrow one model's
  // numbers for another model or invent a value when the engine did not report the required fields.
  function reportedBytes(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  }
  function sameLoadedModel(status, model) {
    if (!model || !status) return false;
    const health = status.health && typeof status.health === 'object' ? status.health : {};
    const modalMods = health.modality_models && typeof health.modality_models === 'object' ? health.modality_models : {};
    const normalize = function (value) { return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); };
    const active = [status.model_id, status.model_name, status.model, health.model, modalMods.llm].filter(function (value) { return typeof value === 'string' && value.trim(); }).map(normalize);
    if (!active.length) return false;
    const paths = [model.path, model.dir, model.model_path].filter(function (value) { return typeof value === 'string' && value.trim(); }).map(normalize);
    const activePaths = active.filter(function (value) { return value.indexOf('/') >= 0; });
    if (paths.length && activePaths.length) return paths.some(function (path) { return activePaths.indexOf(path) >= 0; });
    const ids = [model.id, model.name].filter(function (value) { return typeof value === 'string' && value.trim(); }).map(normalize);
    return active.some(function (name) { return ids.indexOf(name) >= 0 || ids.indexOf(name.split('/').pop()) >= 0; });
  }
  function modelMemoryUsage(model, status) {
    const m = model && typeof model === 'object' ? model : {}, st = status && typeof status === 'object' ? status : {};
    let gpu = reportedBytes(m.estimated_gpu_bytes); if (gpu == null) gpu = reportedBytes(st.estimated_gpu_bytes);
    let total = reportedBytes(m.estimated_total_bytes); if (total == null) total = reportedBytes(st.estimated_total_bytes);
    const health = st.health && typeof st.health === 'object' ? st.health : {};
    const mem = health.memory && typeof health.memory === 'object' ? health.memory : null;
    const resident = mem && reportedBytes(mem.model_resident_device_bytes_at_load),
      perSessionGpu = mem && reportedBytes(mem.session_device_reservation_bytes),
      perSessionHost = mem && reportedBytes(mem.session_host_reservation_bytes),
      sessions = health.max_sessions != null ? health.max_sessions : health.per_worker_sessions;
    if ((gpu == null || total == null) && st.ready === true && sameLoadedModel(st, m) && mem && resident > 0 &&
        perSessionGpu != null && perSessionHost != null && Number.isInteger(sessions) && sessions > 0) {
      const telemetryGpu = resident + sessions * perSessionGpu;
      // Total includes the host-side session reservations in addition to what is resident on the device.
      const telemetryTotal = telemetryGpu + sessions * perSessionHost;
      if (gpu == null) gpu = telemetryGpu;
      if (total == null) total = telemetryTotal;
    }
    return { gpu: gpu, total: total };
  }
  NS.modelMemoryUsage = modelMemoryUsage;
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
        paintMeta();
        dismissResidentLoadDialog();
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
    function debugHtml(m) {
      if (!m || m.role !== "assistant" || state.prefs.showDebugBlocks === false) return "";
      const d = m.debug && typeof m.debug === "object" ? m.debug : null;
      const u = m.usage && typeof m.usage === "object" ? m.usage : {};
      if (!d && m.elapsedMs == null && !Object.keys(u).length) return "";
      const rows = [];
      const add = function (key, label, value) { rows.push("<div class='ref-debug-row'><dt>" + esc(label) + "</dt><dd data-debug-key='" + esc(key) + "'>" + esc(value) + "</dd></div>"); };
      if (d) {
        add("requestId", "请求 ID", d.requestId || "—");
        add("endpoint", "传输", "POST /api/chat/completions · SSE");
      }
      add("model", "模型", m.model || "—");
      const status = m.streaming ? "streaming" : m.cancelled ? "cancelled" : m.error ? "error" : "completed";
      add("status", "状态", status);
      const ms = Number(m.elapsedMs);
      add("elapsed", "总耗时", m.elapsedMs != null && Number.isFinite(ms) && ms >= 0 ? (ms / 1000).toFixed(2) + " s · " + Math.round(ms) + " ms" : m.streaming ? "生成中…" : "—");
      if (d) {
        const first = Number(d.firstDeltaMs);
        add("firstDelta", "首个增量", d.firstDeltaMs != null && Number.isFinite(first) && first >= 0 ? Math.round(first) + " ms" : m.streaming ? "等待响应…" : "—");
        add("reasoningDuration", "推理耗时", m.reasoningMs != null && Number.isFinite(Number(m.reasoningMs)) ? (Number(m.reasoningMs) / 1000).toFixed(2) + " s" : "—");
        add("deltas", "增量分片", String(Number(d.deltaChunks) || 0) + " · 正文 " + String(Number(d.contentChunks) || 0) + " · 推理 " + String(Number(d.reasoningChunks) || 0));
      }
      const usageBits = [];
      if (u.prompt_tokens != null) usageBits.push("输入 " + u.prompt_tokens);
      if (u.completion_tokens != null) usageBits.push("输出 " + u.completion_tokens);
      if (u.total_tokens != null) usageBits.push("总计 " + u.total_tokens);
      add("usage", "Token 用量", usageBits.length ? usageBits.join(" · ") : "—");
      add("finish", "结束原因", m.finish_reason != null ? String(m.finish_reason) : m.cancelled ? "cancelled" : m.error ? "error" : m.streaming ? "—" : "—");
      return "<details class='ref-debug-block' data-ref-debug><summary><span class='ref-debug-tag'>DEBUG INFO</span><span>请求诊断</span></summary><dl>" + rows.join("") + "</dl></details>";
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
        if (!think) {
          think = document.createElement('details'); think.className = 'reasoning ref-reasoning'; think.open = !!state.prefs.reasoningDefaultOpen;
          think.innerHTML = '<summary><span class="rr-icon" aria-hidden="true">' + icon('zap', 'sm') + '</span><span class="rr-label"></span><span class="rr-time"></span><span class="rr-hint" aria-hidden="true"></span></summary><div class="reasoning-body"></div>';
          const modelTag = body.querySelector(':scope > .ref-msg-model');
          if (modelTag) modelTag.insertAdjacentElement('afterend', think); else body.insertBefore(think, body.firstChild);
        }
        think.classList.add('ref-reasoning');
        const sum = think.querySelector('summary'), text = think.querySelector('.reasoning-body');
        // Base renderer already emits a plain <summary>思考过程</summary>. Upgrade
        // that markup in place on full renders instead of leaving mixed styles.
        if (sum && !sum.querySelector('.rr-label')) sum.innerHTML = '<span class="rr-icon" aria-hidden="true">' + icon('zap', 'sm') + '</span><span class="rr-label"></span><span class="rr-time"></span><span class="rr-hint" aria-hidden="true"></span>';
        const live = !!m.streaming && m.reasoningMs == null;
        think.classList.toggle('is-thinking', live);
        if (sum) {
          const ms = m.reasoningMs != null ? m.reasoningMs : (m.reasoningStarted != null ? Math.max(0, performance.now() - m.reasoningStarted) : 0);
          const label = sum.querySelector('.rr-label'), time = sum.querySelector('.rr-time');
          if (label) label.textContent = live ? 'Thinking…' : 'Thought for';
          if (time) time.textContent = (ms / 1000).toFixed(2) + ' seconds';
        }
        if (text) {
          const value = m.reasoning;
          if (text.textContent !== value) {
            const stick = live && think.open && text.dataset.filled === '1' && text.scrollHeight - text.scrollTop - text.clientHeight < 36;
            text.textContent = value;
            if (live && think.open && (stick || text.dataset.filled !== '1')) text.scrollTop = text.scrollHeight;
            text.dataset.filled = '1';
          }
        }
      } else if (think) think.remove();
      // A disabled content channel is a transport/model limitation. Never leave
      // a blank reply: either show the recovered final section above, or explain
      // that only the thought stream arrived and offer the process disclosure.
      const md = body.querySelector(':scope > .md'); let notice = body.querySelector(':scope > .ref-answer-notice');
      // Once the user saves an edit it is no longer an automatic extraction:
      // drop the provenance treatment, and never call an intentionally emptied
      // edited reply a model-side missing answer.
      const recovered = !!m.recoveredFromReasoning && !m.edited && !m.streaming && !m.error && !!m.content;
      const thoughtOnly = !m.streaming && !m.error && !m.cancelled && !m.edited && !!m.reasoning && !m.content;
      if (md && (recovered || thoughtOnly)) {
        const kind = recovered ? 'recovered' : 'thought-only';
        if (!notice) { notice = document.createElement('div'); notice.className = 'ref-answer-notice'; notice.setAttribute('role', 'status'); md.insertAdjacentElement('beforebegin', notice); }
        if (notice.dataset.kind !== kind) {
          notice.dataset.kind = kind;
          notice.innerHTML = recovered
            ? icon('zap', 'sm') + '<span class="ra-label">回答</span><span class="ra-origin">已从思考记录末尾整理</span>'
            : icon('info', 'sm') + '<span class="ra-label">未收到最终回答</span><span class="ra-origin">模型只返回了思考过程，可展开上方记录查看或重试。</span>';
        }
      } else if (notice) notice.remove();
      el.classList.toggle('has-recovered-answer', recovered);
      let stats = body.querySelector(':scope > .ref-msg-stats');
      const html = statsHtml(m);
      if (html) {
        if (!stats) { stats = document.createElement('div'); stats.className = 'ref-msg-stats'; const tools = body.querySelector(':scope > .msg-tools'); if (tools) body.insertBefore(stats, tools); else body.appendChild(stats); }
        if (stats.dataset.sig !== html) { stats.innerHTML = html; stats.dataset.sig = html; }
      } else if (stats) stats.remove();
      let debug = body.querySelector(':scope > .ref-debug-block');
      const debugMarkup = debugHtml(m);
      if (debugMarkup) {
        if (!debug) { debug = document.createElement('details'); body.insertBefore(debug, body.querySelector(':scope > .msg-tools')); }
        if (debug.dataset.sig !== debugMarkup) { debug.className = 'ref-debug-block'; debug.innerHTML = debugMarkup.replace(/^<details[^>]*>/, '').replace(/<\/details>$/, ''); debug.dataset.sig = debugMarkup; }
      } else if (debug) debug.remove();
      const oldMeta = body.querySelector('.msg-tools .msg-meta'); if (oldMeta) oldMeta.remove();
    };
    function decorateMessages() {
      const view = $('#chatView'), c = AS.current(); if (!view || !c || !Array.isArray(c.messages)) return;
      const byId = {}; c.messages.forEach(function (m) { byId[m.id] = m; });
      $$('.msg.assistant[data-msg]', view).forEach(function (el) { NS.decorateMessage(byId[el.dataset.msg], el); });
    }
    NS.decorateMessages = decorateMessages;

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
      let panel = document.createElement('aside');
      panel.id = 'modelParamsPanel'; panel.className = 'ref-params-panel'; panel.setAttribute('aria-label', '模型参数');
      const shellDock = !!(AS.shell && typeof AS.shell.setRightDockContent === 'function');
      if (shellDock) {
        // The shell owns one persistent right dock. Chat supplies only its pane content.
        AS.shell.setRightDockContent('chat', panel);
      } else view.appendChild(panel);
      try { if (window.AilaRefParams && typeof window.AilaRefParams.mount === 'function') window.AilaRefParams.mount(); } catch (e) { console.error('AilaRefParams.mount failed', e); }
      renderNewPane(view, col, shellDock ? null : panel);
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
      if (AS.restoreConversationModel) AS.restoreConversationModel(pane);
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
          '<span class="composer-caps" id="composerCaps" aria-label="当前模型的快捷能力标签"></span>' +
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
      const wrap = composer.parentElement;
      let recall = wrap && wrap.querySelector(':scope > #reloadLastModel');
      if (wrap && !recall) {
        recall = document.createElement('button'); recall.type = 'button'; recall.id = 'reloadLastModel'; recall.className = 'ref-reload-model'; recall.hidden = true;
        recall.innerHTML = icon('refresh', 'sm') + '<span>重新加载上次使用的模型</span><kbd>Ctrl+R</kbd>';
        wrap.insertBefore(recall, composer);
      }
      if (recall) recall.onclick = function () { reloadRememberedModel(); };
      const ta = $('#prompt');
      if (ta) ta.addEventListener('input', paintMeta);
      paintMeta();
    }

    function onSendClick() {
      if (state.generating) { AS.stopGeneration(); return; }
      if (!modelReady()) { AS.openModelMenu(); AS.toast('先选择并加载一个模型', 'info', 2000); return; }
      AS.sendPrompt();
    }

    function activeContextLimit() {
      const inst = instanceFor(state.activeModel, state.activeInstanceId); const h = (inst && inst.health) || {};
      const candidates = [h.context_tokens, h.context_length, h.context, inst && inst.context_length, inst && inst.contextTokens];
      for (let i = 0; i < candidates.length; i++) { const n = Number(candidates[i]); if (isFinite(n) && n > 0) return Math.floor(n); }
      const model = ((AS.engine && AS.engine.models) || []).find(function (m) { return m && m.id === state.activeModel; });
      const fallback = Number(model && (model.context_length || model.context_tokens)); return isFinite(fallback) && fallback > 0 ? Math.floor(fallback) : null;
    }
    function declaredCapabilities(obj) {
      let c = obj && (obj.capabilities != null ? obj.capabilities : obj.caps); if (typeof c === 'string') c = c.split(/[,\s]+/);
      return Array.isArray(c) ? c.filter(Boolean).map(function (x) { return String(x).toLowerCase(); }) : [];
    }
    function activeCapabilities() {
      if (!modelReady()) return [];
      const inst = instanceFor(state.activeModel, state.activeInstanceId) || {}; const h = inst.health || {};
      const lib = ((AS.lib && AS.lib.models) || []).find(function (m) { return m && m.id === state.activeModel; }) || {};
      const declared = declaredCapabilities(lib).concat(declaredCapabilities(inst), declaredCapabilities(h));
      const has = function (words) { return words.some(function (w) { return declared.some(function (d) { return d === w || d.indexOf(w) >= 0; }); }); };
      const levels = h.reasoning_effort_levels || h.reasoning_levels || h.reasoning_modes;
      const think = h.reasoning_effort_supported === true || h.supports_reasoning === true || h.reasoning === true || h.default_reasoning_effort != null || (Array.isArray(levels) && levels.length > 0) || has(['reasoning', 'thinking', 'think']);
      const caps = []; if (think) caps.push('think'); return caps;
    }
    // This is what the running engine actually reports, not a catalogue guess or a promise from a future mode.
    function runtimeVisionReady() {
      if (!modelReady()) return false;
      const inst = instanceFor(state.activeModel, state.activeInstanceId) || {}; const h = inst.health || {}; const top = AS.engine || {};
      return [h.modalities, inst.modalities, top.health && top.health.modalities, top.modalities].some(function (m) { return !!(m && m.vision === true); });
    }
    AS.visionRuntimeReady = function () { return NS.vision.capabilityState(state.params, runtimeVisionReady()).canSeeImages; };
    function paintCapabilityTags() {
      const host = $('#composerCaps'); if (!host) return;
      const caps = activeCapabilities(); const on = !!state.params.reasoningEnabled; const vision = NS.vision.capabilityState(state.params, runtimeVisionReady());
      const sig = caps.join(',') + '|' + (on ? '1' : '0') + '|' + (vision.available ? '1' : '0') + (vision.wanted ? '1' : '0');
      if (host.dataset.sig === sig) return; host.dataset.sig = sig;
      let html = '';
      if (caps.indexOf('think') >= 0) html += '<button type="button" id="capThinkBtn" class="composer-cap cap-think' + (on ? ' is-on' : '') + '" aria-label="Think 思考模式" aria-pressed="' + (on ? 'true' : 'false') + '" title="' + (on ? '思考模式已开启；点击关闭' : '点击开启思考模式') + '"><svg class="icon sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4M8.5 15.5a6 6 0 1 1 7 0c-.8.6-1.5 1.3-1.5 2.5h-4c0-1.2-.7-1.9-1.5-2.5Z"/></svg><span>Think</span></button>';
      if (modelReady()) {
        const visionTitle = !vision.available ? '当前加载未启用视觉编码器，模型只能收到图片路径；重新加载模型以启用视觉后可用' : (vision.canSeeImages ? '视觉已开启：模型可以查看图片内容；点击关闭' : '视觉已关闭：模型只会收到图片路径，无法查看图片内容；点击开启');
        html += '<button type="button" id="capVisionBtn" class="composer-cap cap-vision' + (vision.canSeeImages ? ' is-on' : '') + (!vision.available ? ' is-unavailable' : '') + '" aria-label="视觉输入：' + (vision.canSeeImages ? '已开启，模型可以查看图片' : '已关闭，仅传递图片路径') + '" aria-pressed="' + (vision.canSeeImages ? 'true' : 'false') + '"' + (!vision.available ? ' disabled aria-disabled="true"' : '') + ' title="' + visionTitle + '">' + icon('eye', 'sm') + '<span>Vision</span></button>';
      }
      host.innerHTML = html; const think = $('#capThinkBtn');
      if (think) think.onclick = function () { state.params.reasoningEnabled = !state.params.reasoningEnabled; AS.saveNow(); if (typeof AS.renderParams === 'function') AS.renderParams(); if (AS.updateComposer) AS.updateComposer(); };
      const visionBtn = $('#capVisionBtn');
      if (visionBtn) visionBtn.onclick = function () { if (!runtimeVisionReady()) return; state.params.visionEnabled = !state.params.visionEnabled; AS.saveNow(); if (AS.updateComposer) AS.updateComposer(); if (AS.toast) AS.toast(state.params.visionEnabled ? '视觉已开启：模型可以查看图片内容' : '视觉已关闭：模型只会收到图片路径', 'info', 2400); };
    }
    function reloadRememberedModel() {
      const c = AS.current(); const id = AS.conversationModel ? AS.conversationModel(c) : ''; if (!id || loadingRequests.has(id)) return false;
      const inst = instanceFor(id); if (state.activeModel === id && modelReady()) return true;
      if (instanceReady(inst) && state.activeModel !== id) { rememberSelectedModel(id, inst.instance_id); if (AS.updateComposer) AS.updateComposer(); return true; }
      if (instanceLoading(inst)) return false; loadModelForChat(id); return true;
    }
    NS.reloadRememberedModel = reloadRememberedModel;
    function paintRecallModel() {
      const btn = $('#reloadLastModel'); if (!btn) return;
      const c = AS.current(); const id = c && AS.conversationModel ? AS.conversationModel(c) : '';
      const inst = id ? instanceFor(id) : null; const loading = !!id && (loadingRequests.has(id) || instanceLoading(inst));
      const readyHere = !!id && state.activeModel === id && modelReady();
      btn.hidden = !id || loading || readyHere; btn.dataset.model = id || '';
      btn.disabled = !btn.hidden && loading;
      btn.title = id ? '重新加载 ' + id + ' 并用于当前对话' : '';
      btn.setAttribute('aria-label', id ? '重新加载上次使用的模型：' + id + '，快捷键 Ctrl+R' : '重新加载上次使用的模型');
    }
    function paintMeta() {
      const el = $('#refComposerMeta'); if (!el) return;
      const ta = $('#prompt'); const val = ta ? ta.value : ''; const count = val.trim() ? AS.estTokens(val) : 0; const limit = activeContextLimit();
      el.textContent = String(count) + '/' + (limit == null ? '—' : String(limit));
      el.title = '估算输入 tokens / 当前已加载模型的上下文窗口上限' + (limit == null ? '（模型就绪后显示上限）' : '');
      el.classList.toggle('is-muted', limit == null); el.classList.toggle('is-over', limit != null && count > limit);
      const composer = $('#composer'); if (composer) composer.classList.toggle('ref-model-na', !modelReady());
      paintCapabilityTags(); paintRecallModel();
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

    // Capture before the optional regenerate binding: when this conversation needs its saved model back, Ctrl+R reloads that model.
    document.addEventListener('keydown', function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || String(e.key).toLowerCase() !== 'r') return;
      if (state.view !== 'chat' || ($('#modalRoot') && $('#modalRoot').children.length)) return;
      const c = AS.current(); const id = c && AS.conversationModel ? AS.conversationModel(c) : ''; if (!id) return;
      const inst = instanceFor(id); if (loadingRequests.has(id) || instanceLoading(inst)) return;
      if (state.activeModel === id && modelReady()) return;
      if (!reloadRememberedModel()) return;
      e.preventDefault(); e.stopPropagation();
    }, true);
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
        '<div class="side-list ref-side-list">' + listHTML + '</div>');
      bindSidebar(sb);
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
      if (AS.restoreConversationModel) AS.restoreConversationModel(c);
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
          const recycle = state.prefs.trashChats === true;
          const message = recycle ? '将把文件夹“' + f.name + '”移到系统回收站；其中的聊天会保留并移回聊天列表。' : '将删除文件夹“' + f.name + '”。其中的聊天会保留并移回聊天列表。';
          if (!await AS.confirm('删除文件夹', message, recycle ? '移到回收站' : '删除', true)) return;
          if (recycle) {
            try { await AS.moveToSystemRecycleBin('folder', f); }
            catch (e) { AS.toast('无法移到系统回收站，文件夹未删除：' + ((e && e.message) || e), 'error', 5500); return; }
          }
          state.folders = state.folders.filter(function (x) { return x.id !== f.id; });
          state.conversations.forEach(function (c) { if (c.folderId === f.id) c.folderId = null; });
          state.ui.expandedFolders = (state.ui.expandedFolders || []).filter(function (x) { return x !== f.id; });
          AS.saveNow(); renderSidebar();
          AS.toast(recycle ? '文件夹已移到系统回收站，聊天已保留' : '已删除文件夹', 'ok');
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
      const recycle = state.prefs.trashChats === true;
      const message = recycle ? '将把“' + c.title + '”及其全部消息移到 Windows 系统回收站，之后可从回收站还原备份文件。' : '将删除“' + c.title + '”及其全部消息。此操作不可撤销。';
      if (!await AS.confirm('删除聊天', message, recycle ? '移到回收站' : '删除', true)) return;
      if (recycle) {
        try { await AS.moveToSystemRecycleBin('chat', AS.clone(c)); }
        catch (e) { AS.toast('无法移到系统回收站，聊天未删除：' + ((e && e.message) || e), 'error', 5500); return; }
      }
      if (state.currentId === c.id && AS.cancelEditMessage) AS.cancelEditMessage({ restoreDraft: false, render: false, save: false, focus: false });
      const generating = state.generating;
      if (generating && generating.convId === c.id) {
        generating.cancelled = true;
        try { generating.abort.abort(); } catch (e) {}
        if (state.generating === generating) state.generating = null;
        try { await AS.api('/api/chat/cancel', { method: 'POST', body: { request_id: generating.requestId } }); } catch (e) {}
      }
      state.conversations = state.conversations.filter(function (x) { return x.id !== c.id; });
      if (state.currentId === c.id) { state.currentId = state.conversations[0] ? state.conversations[0].id : null; if (AS.restoreConversationModel) AS.restoreConversationModel(AS.current()); }
      AS.saveNow(); renderSidebar();
      if (state.view === 'chat') AS.renderChat();
      AS.toast(recycle ? '聊天已移到 Windows 系统回收站' : '已删除聊天', 'ok');
    }

    function paintSideStats() {
      if (typeof AS.paintSidebarStats === 'function') AS.paintSidebarStats();
    }
    AS.refreshSystem = async function () {
      const r = await orig.refreshSystem.apply(this, arguments);
      paintSideStats();
      return r;
    };

    /* ---------- quick model picker ---------- */
    let quickAltHeld = false;
    const loadingRequests = new Set();
    function manualPreference() { return state.prefs.chatManualLoad === true; }
    // The physical Alt key previews the opposite choice: the switch slides and Alt lights up.
    function syncQuickAlt(held) {
      quickAltHeld = !!held; const panel = $('.ref-quick-models'); if (!panel) return;
      const effective = manualPreference() !== quickAltHeld; const box = $('#qmManual');
      if (box) box.checked = effective;
      panel.classList.toggle('qm-alt-held', quickAltHeld); panel.classList.toggle('qm-manual-effective', effective);
      const key = panel.querySelector('.qm-alt-key'); if (key) { key.classList.toggle('is-active', quickAltHeld); key.setAttribute('aria-pressed', quickAltHeld ? 'true' : 'false'); }
      const foot = panel.querySelector('.qm-foot'); if (foot) foot.title = quickAltHeld ? (effective ? '已按住 Alt：临时切换为手动选择加载参数' : '已按住 Alt：临时切换为自动加载') : '';
    }
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Alt' || !$('.ref-quick-models')) return;
      syncQuickAlt(true); if (e.preventDefault) e.preventDefault();
    }, true);
    document.addEventListener('keyup', function (e) { if (e.key === 'Alt') syncQuickAlt(false); }, true);
    window.addEventListener('blur', function () { if (quickAltHeld) syncQuickAlt(false); });
    function runtimeView(id, instanceId) { return AS.modelRuntime.view(id, AS.engine, instanceId); }
    function instanceFor(id, instanceId) { return id ? runtimeView(id, instanceId).instance : null; }
    function instanceReady(inst) { return !!(inst && AS.modelRuntime.phaseOf(inst) === 'ready'); }
    function instanceLoading(inst) { return !!(inst && AS.modelRuntime.phaseOf(inst) === 'loading'); }
    let quickAnchor = null;
    function openQuickModels(anchor) {
      const pop = $('#popRoot');
      const btn = anchor && typeof anchor.getBoundingClientRect === 'function' ? anchor : $('#modelPicker');
      if (!pop || !btn) return;
      const oldQuick = pop.querySelector('.ref-quick-models');
      if (oldQuick) {
        if (oldQuick.classList.contains('is-closing')) oldQuick.remove();
        else if (quickAnchor === btn) { AS.animateDismiss(oldQuick, function () { if (pop.querySelector('.ref-quick-models') === oldQuick) pop.replaceChildren(); }); return; }
        else pop.replaceChildren();
      }
      quickAnchor = btn;
      if (AS.closeMenus) AS.closeMenus();
      uiState();
      pop.innerHTML = '';
      if (AS.lib && !AS.lib.loaded && !AS.lib.loading) AS.fetchLibrary();
      const r = btn.getBoundingClientRect();
      const width = Math.min(748, window.innerWidth - 24);const manualDefault = manualPreference(); quickAltHeld = false;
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
            '<label for="qmManual">手动选择模型加载参数</label><span class="qm-alt-hint">（或按住</span><kbd class="kbd qm-alt-key" aria-pressed="false">Alt</kbd><span class="qm-alt-hint">）</span></div>' +
        '</div>';
      const panel = pop.firstElementChild;
      panel.style.width = width + 'px';
      // The shared picker can be opened from the chat toolbar or the service
      // toolbar. Keep the chat position unchanged; anchor other callers below
      // their own button and align the right edge so the panel stays readable.
      const fromOtherTrigger = btn.id !== 'modelPicker';
      const left = fromOtherTrigger ? r.right - width : r.left + r.width / 2 - width / 2;
      panel.style.left = Math.max(12, Math.min(left, window.innerWidth - width - 12)) + 'px';
      panel.style.top = Math.min(r.bottom + (fromOtherTrigger ? 6 : 34), Math.max(12, window.innerHeight - 120)) + 'px';
      panel.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      paintQuickModels();
      $('#qmFilter').addEventListener('input', function () { const cl = $('#qmClear'), f = $('#qmFilter'); if (cl) { const has = !!(f && f.value); cl.title = has ? '清除筛选' : '关闭'; cl.setAttribute('aria-label', cl.title); } paintQuickModels(); });
      $('#qmClear').onclick = function () { const f = $('#qmFilter'); if (f && f.value) { f.value = ''; f.focus(); paintQuickModels(); } else { AS.closeMenus(); } };
      $$('[data-qm-sort]').forEach(function (b) { b.onclick = function () { state.ui.modelSort = b.dataset.qmSort; AS.saveNow(); paintQuickModels(); }; });
      $('#qmManual').onchange = function () { if (quickAltHeld) { syncQuickAlt(true); return; } state.prefs.chatManualLoad = this.checked; AS.saveNow(); syncQuickAlt(false); };
      syncQuickAlt(false);
      setTimeout(function () { const f = $('#qmFilter'); if (f) f.focus(); }, 20);
    }

    // Draft/embedding companions stay in the library but are not selectable chat models.
    function pickerModel(m) {
      return !!(m && typeof m === 'object' && String(m.type || 'LLM').toLowerCase() === 'llm' && !m.role && m.draft !== true && m.is_draft !== true);
    }

    function collectModels() {
      // This is the fixed library list. Loading never removes an entry from it.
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
      ((AS.lib && AS.lib.models) || []).filter(pickerModel).forEach(function (m) {
        const item = { key: 'lib:' + m.id, id: m.id, name: m.name || m.id, quant: m.quantization || '', format: m.format || '', size: m.size_bytes || 0, modified: m.modified || 0, architecture: m.architecture || '', contextMax: m.context_max || 0, type: m.type || 'LLM', configured: !!m.configured, publisher: publisherOf(m), capabilities: capsOf(m), params: m.params || m.parameters || m.parameter_size || '', lib: m, loaded: false };
        list.push(item); byId[m.id] = item;
      });
      // External bridges may expose models without a local library entry. They still belong to the fixed list.
      ((AS.engine && AS.engine.models) || []).forEach(function (m) {
        if (!pickerModel(m) || byId[m.id]) return;
        const item = { key: 'eng:' + m.id, id: m.id, name: m.name || m.id, loaded: false, configured: !!m.configured, quant: m.quantization || '', format: m.format || '', architecture: m.architecture || '', contextMax: m.context_max || m.contextMax || 0, publisher: publisherOf(m), capabilities: capsOf(m), params: m.params || m.parameters || m.parameter_size || '', engine: m, size: Number(m.size_bytes) || 0, modified: 0, type: m.type || 'LLM' };
        list.push(item); byId[m.id] = item;
      });
      return list;
    }

    // One row per real instance, including multiple independent copies of the same model.
    function collectInstances(models) {
      const e = AS.engine || {}, raw = Array.isArray(e.instances) ? e.instances : [];
      const byId = {}; models.forEach(function (m) { byId[m.id] = m; });
      if (!raw.length) {
        if (e.managed !== false) return [];
        return ((e.models || [])).filter(pickerModel).map(function (m) {
          const base = byId[m.id] || {}; const rv = AS.modelRuntime.view(m.id, e);
          return Object.assign({}, base, { key: 'eng:' + m.id, id: m.id, name: m.name || m.id, engine: m, instance: null, instance_id: '', view: rv, phase: rv.phase, progress: rv.progress, loaded: rv.ready, loading: rv.loading, stopping: rv.stopping, error: rv.error, resident: rv.phase !== 'absent', active: state.activeModel === m.id });
        });
      }
      const counts = {}; raw.forEach(function (inst) { const id = inst && (inst.model_id || inst.id); if (id) counts[id] = (counts[id] || 0) + 1; });
      const ordinals = {}, firstReady = {};
      return raw.filter(function (inst) { return inst && (inst.model_id || inst.id) && pickerModel({ type: inst.type || 'LLM', draft: inst.draft, role: inst.role }); }).map(function (inst) {
        const id = inst.model_id || inst.id, iid = String(inst.instance_id || id), base = byId[id] || {};
        ordinals[id] = (ordinals[id] || 0) + 1;
        const rv = AS.modelRuntime.view(id, e, iid);
        if (rv.ready && !firstReady[id]) firstReady[id] = iid;
        const h = inst.health || {};
        return Object.assign({}, base, { key: 'inst:' + iid, id: id, name: inst.model_name || base.name || id, instance: inst, instance_id: iid, instanceOrdinal: counts[id] > 1 ? ordinals[id] : 0, view: rv, phase: rv.phase, progress: rv.progress, loaded: rv.ready, loading: rv.loading, stopping: rv.stopping, error: rv.error, resident: rv.phase !== 'absent', contextMax: h.context_tokens || base.contextMax || 0, engine: inst, lib: null });
      }).map(function (m) {
        m.active = !!(m.loaded && (state.activeInstanceId ? state.activeInstanceId === m.instance_id : (state.activeModel === m.id && firstReady[m.id] === m.instance_id)));
        return m;
      });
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
      const instances = collectInstances(models);
      models.forEach(function (m) { if (m.id && !state.ui.modelSeen[m.id]) state.ui.modelSeen[m.id] = Date.now(); });
      const rank = {
        recency: function (m) { return m.modified || 0; },
        size: function (m) { return m.size || 0; },
        downloaded: function (m) { return state.ui.modelSeen[m.id] || m.modified || 0; }
      };
      const matches = function (m) { return !q || [m.name, m.id, m.quant, m.format, m.architecture, m.publisher, (m.capabilities || []).join(' ')].join(' ').toLowerCase().indexOf(q) >= 0; };
      // Loaded instances live above; the library below is fixed and never filtered by residency.
      const residentAny = instances.filter(matches);
      const shown = models.filter(matches).sort(function (a, b) {
        const d = rank[sort](b) - rank[sort](a);
        return d || String(a.name).localeCompare(String(b.name));
      });
      $$('[data-qm-sort]').forEach(function (b) { b.classList.toggle('active', b.dataset.qmSort === sort); });
      if (loadedEl) {
        // READY and LOADING are separate groups. Every loading row owns its own real progress.
        const readyShown = instances.filter(function (m) { return m.loaded && matches(m); });
        const loadingShown = instances.filter(function (m) { return m.loading && matches(m); });
        const stoppingShown = instances.filter(function (m) { return m.stopping && matches(m); });
        const errorShown = instances.filter(function (m) { return m.error && matches(m); });
        const resident = readyShown.concat(loadingShown, stoppingShown, errorShown);
        if (!resident.length) loadedEl.innerHTML = '';
        else {
          const st = AS.engine.status || {}, used = st.memory_used_bytes != null ? st.memory_used_bytes : st.vram_used_bytes, total = st.memory_total_bytes != null ? st.memory_total_bytes : st.vram_total_bytes;
          const memoryBytes = function (n) {
            if (n == null || !isFinite(Number(n)) || Number(n) < 0) return '';
            n = Number(n); if (n < 1024) return Math.round(n) + ' B';
            const u = ['KB', 'MB', 'GB', 'TB']; let at = -1;
            do { n /= 1024; at++; } while (n >= 1024 && at < u.length - 1);
            return n.toFixed(2).replace(/\.00$/, '') + ' ' + u[at];
          };
          const usedText = memoryBytes(used), totalText = memoryBytes(total);
          const memory = usedText && totalText ? '<span class="qm-memory">Memory Consumption: <b>' + esc(usedText) + '</b> <i>/</i> ' + esc(totalText) + '</span>' : '';
          const statusParts = [];
          if (loadingShown.length) statusParts.push('加载中 ' + loadingShown.length);
          if (stoppingShown.length) statusParts.push('卸载中 ' + stoppingShown.length);
          if (errorShown.length) statusParts.push('异常 ' + errorShown.length);
          const statusCount = statusParts.length ? '<span class="qm-loading-count"> · ' + statusParts.join(' · ') + '</span>' : '';
          loadedEl.innerHTML = '<div class="qm-loaded-head"><span>Currently Loaded (' + readyShown.length + ')</span>' + statusCount + memory + '</div>' + resident.map(quickRowHTML).join('');
          $$('[data-qm-key]', loadedEl).forEach(function (row) {
            const m = readyShown.find(function (x) { return x.key === row.dataset.qmKey; });
            if (!m) return;
            row.onclick = function (e) { if (e.target.closest('.qm-eject')) return; chooseQuickModel(m, e); };
            row.onkeydown = function (e) { if (e.target.closest('.qm-eject')) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); chooseQuickModel(m, e); } };
          });
          $$('.qm-eject', loadedEl).forEach(function (b) {
            const row = b.closest('[data-qm-key]');
            const target = readyShown.find(function (x) { return row && x.key === row.dataset.qmKey; });
            b.onclick = async function (e) {
              e.stopPropagation(); if (b.disabled || !target) return; b.disabled = true;
              try { await AS.modelRuntime.stopModel(target.id, target.instance_id); AS.toast('正在卸载 ' + target.name, 'info'); await AS.refreshEngine(true); paintQuickModels(); }
              catch (err) { AS.toast('卸载失败：' + ((err && err.message) || err), 'error'); b.disabled = false; await AS.refreshEngine(true); }
            };
          });
          $$('.qm-cancel', loadedEl).forEach(function (b) {
            const row = b.closest('[data-qm-key]');
            const target = loadingShown.find(function (x) { return row && x.key === row.dataset.qmKey; });
            b.onclick = async function (e) {
              e.stopPropagation(); if (b.disabled || !target) return; b.disabled = true;
              try { await AS.modelRuntime.stopModel(target.id, target.instance_id); AS.toast('正在取消加载 ' + target.name, 'info'); await AS.refreshEngine(true); paintQuickModels(); }
              catch (err) { AS.toast('取消失败：' + ((err && err.message) || err), 'error'); await AS.refreshEngine(true); paintQuickModels(); }
            };
          });
          $$('.qm-retry', loadedEl).forEach(function (b) {
            const row = b.closest('[data-qm-key]');
            const target = errorShown.find(function (x) { return row && x.key === row.dataset.qmKey; });
            b.onclick = async function (e) {
              e.stopPropagation(); if (b.disabled || !target) return; b.disabled = true; b.textContent = '正在重试…';
              try {
                if (target.view && target.view.canCleanup) await AS.modelRuntime.stopModel(target.id, target.instance_id);
                const config = target.instance && target.instance.load_profile;
                const started = await loadModelForChat(target.id, config ? JSON.parse(JSON.stringify(config)) : undefined, { newInstance: true });
                if (started) { AS.toast('已重新开始加载 ' + target.name, 'info', 2400); AS.closeMenus(); }
              } catch (err) { AS.toast('重新加载失败：' + ((err && err.message) || err), 'error', 5500); }
              finally { await AS.refreshEngine(true); if ($('.ref-quick-models')) paintQuickModels(); }
            };
          });
          $$('.qm-load-settings', loadedEl).forEach(function (b) {
            const row = b.closest('[data-qm-key]');
            const target = errorShown.find(function (x) { return row && x.key === row.dataset.qmKey; });
            b.onclick = function (e) { e.stopPropagation(); if (!target) return; AS.closeMenus(); if (AS.openLoadModal) AS.openLoadModal(target.instance || target); };
          });
        }
      }
      if (!shown.length) { listEl.innerHTML = ''; if (!residentAny.length) {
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
      return JSON.stringify([!!e.ready, e.loading === true, e.managed === true, e.modelsStale === true, e.modelId || '', e.model || '', e.error || '', e.state || '', (e.models || []).map(function (m) { return m && m.id; }), (e.instances || []).map(function (i) { return i && [i.instance_id || '', i.model_id || i.id, i.generation || '', i.state, !!i.ready, i.stop_kind || '', i.reason || '', i.pid || '', i.port || '', i.progress, i.loading_progress, (i.health || {}).progress]; }), st.state || '', st.status || '', st.loading === true, st.progress, st.loading_progress, h.progress, st.memory_used_bytes, st.vram_used_bytes, st.memory_total_bytes, st.vram_total_bytes, st.error || '']);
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
      if (m.instanceOrdinal) chips.push('<span class="qm-chip qm-instance-tag" title="同一模型的独立加载实例">实例 ' + esc(m.instanceOrdinal) + '</span>');
      if (!m.loaded && m.quant) chips.push('<span class="qm-chip qm-quant" title="量化方式">' + esc(m.quant) + '</span>');
      if (m.loaded && m.contextMax) chips.push('<span class="qm-chip qm-active-tag" title="最大上下文（config.json 声明）">Context: ' + esc(m.contextMax) + '</span>');
      if (m.format) chips.push(m.loaded ? '<span class="qm-chip qm-active-tag" title="权重格式">' + esc(m.format) + '</span>' : '');
      return chips.join('');
    }

    function loadFailureText(inst) {
      const raw = String((inst && (inst.error_detail || inst.error || inst.message)) || '').trim();
      // Cleanup is the action now required even if the preserved cause was a failed allocation.
      if ((inst && inst.reason === 'cleanup_failed') || /cleanup_failed|still owns resources/i.test(raw)) return '上次失败实例仍占用资源，请先清理，再重新加载。';
      if (/win32_error=1455|ERROR_COMMITMENT_LIMIT|MEM_LARGE_PAGES|allocation failed|out of memory|cudaErrorMemoryAllocation/i.test(raw)) return '可用内存或页面文件不足，推理引擎未能启动。减少其他程序的内存占用后可重试。';
      return raw ? raw.slice(0, 220) : '推理引擎已退出，没有返回详细原因。可以重新加载，或打开加载设置调整参数。';
    }
    function quickRowHTML(m) {
      const isStatus = !!(m.loading || m.stopping || m.error);
      const active = !!m.active;
      const meta = '<span class="qm-ident"><span class="qm-name">' + esc(m.name) + '</span><span class="qm-meta">' + metaChipsHTML(m) + '</span><span class="qm-caps">' + capChipsHTML(m) + '</span></span>';
      if (m.error) {
        const why = loadFailureText(m.instance), raw = String((m.instance && (m.instance.error_detail || m.instance.error || m.instance.message)) || why);
        const canCleanup = !!(m.view && m.view.canCleanup), canManage = !!(AS.engine && AS.engine.managed);
        const actions = canManage ? '<span class="qm-error-actions">' + '<button type="button" class="qm-retry" title="' + esc(canCleanup ? '释放上次失败实例的资源，再按原配置重新加载' : '按刚才的配置重新开始加载') + '">' + (canCleanup ? '清理并重新加载' : '重新加载') + '</button>' + (!canCleanup ? '<button type="button" class="qm-load-settings" title="打开加载页面，调整参数后再加载">加载设置</button>' : '') + '</span>' : '';
        return '<div class="qm-row qm-loading-item qm-error-item" role="group" aria-label="' + esc(m.name + ' 加载失败') + '" data-qm-key="' + esc(m.key) + '" data-instance-id="' + esc(m.instance_id || '') + '" data-qm-state="error" title="' + esc(raw) + '">' + meta + '<span class="qm-loading qm-error-title">加载失败</span>' + actions + '<div class="qm-error-detail">' + esc(why) + '</div></div>';
      }
      if (isStatus) {
        const pv = m.progress || AS.modelRuntime.progressView(m.instance && m.instance.progress);
        const bar = m.loading ? (pv.hasValue ? '<div class="qm-progress" role="progressbar" aria-label="' + esc(m.id + ' 加载进度') + '" aria-valuemin="' + pv.ariaMin + '" aria-valuemax="' + pv.ariaMax + '" aria-valuenow="' + pv.ariaNow + '" aria-valuetext="' + esc(pv.ariaText) + '"><i style="width:' + pv.percent + '%"></i></div>' : '<div class="qm-progress is-indeterminate" role="progressbar" aria-label="' + esc(m.id + ' 加载进度') + '" aria-valuetext="' + esc(pv.label) + '"><i></i></div>') : '';
        const cancel = m.loading && AS.engine && AS.engine.managed ? '<button type="button" class="qm-cancel" title="只取消这个模型的加载" aria-label="取消加载 ' + esc(m.id) + '">取消</button>' : '';
        const text = m.loading ? pv.label : m.stopping ? (m.view && m.view.stopKind === 'cancel' ? '正在取消加载' : m.view && m.view.stopKind === 'cleanup' ? '正在清理失败实例' : '正在卸载') : '加载失败';
        const dataState = m.stopping ? 'stopping' : 'loading';
        return '<div class="qm-row qm-loading-item" role="status" aria-live="polite" data-qm-key="' + esc(m.key) + '" data-instance-id="' + esc(m.instance_id || '') + '" data-qm-state="' + dataState + '" title="' + esc(m.id + (m.instanceOrdinal ? ' · 实例 ' + m.instanceOrdinal + ' · 端口 ' + (m.instance && m.instance.port || '') : '')) + '">' + meta + '<span class="qm-loading">' + esc(text) + '</span>' + cancel + bar + '</div>';
      }
      const publisher = m.publisher || '';
      const params = m.params || '';
      const format = m.format ? '<span class="qm-format-chip" title="权重格式">' + esc(m.format) + '</span>' : '';
      const canEject = m.loaded && AS.engine && AS.engine.managed;
      return '<div class="qm-row' + (active ? ' active' : '') + (m.loaded ? ' loaded' : '') + '" tabindex="0" role="option" aria-selected="' + (active ? 'true' : 'false') + '" data-qm-key="' + esc(m.key) + '" data-instance-id="' + esc(m.instance_id || '') + '" title="' + esc(m.id + (m.instanceOrdinal ? ' · 实例 ' + m.instanceOrdinal + ' · 端口 ' + (m.instance && m.instance.port || '') : '')) + '">' +
        meta +
        (!m.loaded ? '<span class="qm-pub" title="' + esc(publisher) + '">' + esc(publisher) + '</span>' +
          '<span class="qm-params">' + esc(params) + '</span>' +
          '<span class="qm-arch">' + (m.architecture ? '<span class="qm-arch-badge">' + esc(m.architecture) + '</span>' : '') + '</span>' : '') +
        (!m.loaded ? format : '') +
        (m.loaded ? '<button type="button" class="qm-eject"' + (canEject ? '' : ' disabled title="此模型由外部上游服务管理，无法在此卸载"') + '>' + icon('upload', 'sm') + '<span>Eject</span></button>' : '') +
        (!m.loaded ? '<span class="qm-size">' + qmSize(m.size) + '</span><span class="qm-chev">' + icon('chevronright', 'sm') + '</span>' : '') + '</div>';
    }
    function rememberSelectedModel(id, instanceId) { if (AS.rememberConversationModel) AS.rememberConversationModel(id, null, instanceId); else { state.activeModel = id; state.activeInstanceId = instanceId || ''; } AS.saveNow(); }
    // Shared by automatic picker choice, the conversation recall capsule and Ctrl+R.
    // It starts only the requested model; other resident instances stay untouched.
    async function loadModelForChat(id, retryConfig, options) {
      if (!id) return false;
      const forceNew = !!(options && options.newInstance);
      let inst = instanceFor(id);
      if (!forceNew && instanceReady(inst)) { rememberSelectedModel(id, inst.instance_id); if (AS.updateComposer) AS.updateComposer(); return true; }
      if (!forceNew && instanceLoading(inst)) { rememberSelectedModel(id, inst.instance_id); if (AS.updateComposer) AS.updateComposer(); return true; }
      const libModel = ((AS.lib && AS.lib.models) || []).find(function (m) { return m && m.id === id; }) || { id: id, name: id, type: 'LLM' };
      // Capacity advice never vetoes a launch; the engine reports the real outcome.
      if (typeof AS.guardModelLoad === 'function') AS.guardModelLoad(libModel);
      rememberSelectedModel(id); loadingRequests.add(id); if (AS.updateComposer) AS.updateComposer();
      try {
        const started = await AS.modelRuntime.startModel(id, retryConfig);
        if (started && started.instance_id) rememberSelectedModel(id, started.instance_id);
        await AS.refreshEngine(true);
        return true;
      } catch (err) {
        AS.toast('模型加载未完成：' + ((err && err.message) || err || '引擎未返回就绪状态'), 'error', 5500);
        try { await AS.refreshEngine(true); } catch (_) {}
        return false;
      } finally {
        loadingRequests.delete(id); if (AS.updateComposer) AS.updateComposer();
      }
    }
    AS.loadModelForChat = loadModelForChat;
    function chooseQuickModel(m, e) {
      if (m.loading) { AS.toast('模型正在加载中：' + (m.name || m.id), 'info', 2200); return; }
      const manual = manualPreference() !== (quickAltHeld || !!(e && e.altKey));
      const pop = $('#popRoot'), oldQuick = pop && pop.querySelector('.ref-quick-models');
      if (oldQuick && AS.animateDismiss) AS.animateDismiss(oldQuick, function () { if (pop.querySelector('.ref-quick-models') === oldQuick) pop.replaceChildren(); });
      // Switching between resident models is immediate. Only an unloaded model needs a load dialog.
      if (!m.loaded) {
        if (m.lib) {
          if (m.lib.type !== 'LLM' || m.lib.role) return;
          if (manual) { openLoadModal(m.lib, undefined, { newInstance: true }); return; }
          loadModelForChat(m.id, undefined, { newInstance: true }); return;
        }
        if (manual) { openLoadModal(m.engine || { id: m.id, name: m.name }, undefined, { newInstance: true }); return; }
        loadModelForChat(m.id, undefined, { newInstance: true }); return;
      }
      rememberSelectedModel(m.id, m.instance_id || undefined);
      if (AS.updateComposer) AS.updateComposer();
      if (window.AilaRefChat && window.AilaRefChat.paintQuickModels) window.AilaRefChat.paintQuickModels();
      AS.toast('当前对话模型：' + m.name + (m.instanceOrdinal ? ' · 实例 ' + m.instanceOrdinal : ''), 'ok', 1800);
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
    let editableLoadTarget = null;
    // A model can become resident outside this dialog (another tab/client or a background start).
    // Engine refreshes call this to dismiss a stale editor instead of leaving it editable.
    function loadPhaseOf(target) {
      const id = typeof target === 'string' ? target : (target && (target.id || target.name || target.model_id)) || '';
      const iid = typeof target === 'object' && target ? (target.instance_id || target.instanceId || '') : '';
      return id ? AS.modelRuntime.view(id, AS.engine, iid || undefined).phase : 'absent';
    }
    function dismissResidentLoadDialog() {
      if (!editableLoadTarget) return false;
      const dialog = document.querySelector('#modalRoot .modal.ref-load-modal');
      if (!dialog) { editableLoadTarget = null; return false; }
      // A failed instance owns no editable running configuration; keep the form
      // (and its retry controls) available. Ready/loading/stopping remain locked.
      if (['ready', 'loading', 'stopping'].indexOf(loadPhaseOf(editableLoadTarget)) < 0) return false;
      editableLoadTarget = null;
      AS.closeModal();
      AS.toast('模型已加载或正在加载，加载参数已锁定；请卸载模型后再修改。', 'info', 3800);
      return true;
    }
    function openLoadModal(model, draft, options) {
      const allowNew = !!(options && options.newInstance);
      // Lock status comes before the memory reminder: a resident model cannot be loaded or edited again,
      // so asking to reconfigure it must explain the Eject-first rule rather than emit an unrelated warning.
      // Load parameters are start-up options. Once an instance is resident (or still loading), the
      // dialog must stay closed: changing these fields cannot reconfigure that running process.
      // No-argument callers target the current conversation/engine model, so guard those too.
      const target = model || { id: state.activeModel || (AS.engine && (AS.engine.modelId || AS.engine.model)) || '', name: state.activeModel || (AS.engine && (AS.engine.modelId || AS.engine.model)) || '' };
      if (!allowNew && ['ready', 'loading', 'stopping'].indexOf(loadPhaseOf(target)) >= 0) {
        AS.toast('模型已加载或正在加载，加载参数已锁定；请先卸载模型，再修改加载参数。', 'info', 3800);
        return false;
      }
      // Memory estimate is a non-blocking reminder and runs only for a loadable target.
      if (typeof AS.guardModelLoad === 'function') AS.guardModelLoad(model);
      Promise.all([
        AS.api('/api/settings').catch(function (e) { return { __error: e }; }),
        AS.api('/api/engine/config').catch(function (e) { return { __error: e }; })
      ]).then(function (res) { paintLoadModal(model, draft, res[0] || {}, res[1] || {}, allowNew); });
    }

    function paintLoadModal(model, draft, settingsRes, cfgRes, allowNew) {
      if (settingsRes.__error && cfgRes.__error) {
        AS.openModal('<div class="modal-header"><h2>加载模型</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div><div class="modal-body"><p class="set-desc">读取本地服务配置失败：' + esc(settingsRes.__error.message || '未知错误') + '</p></div><div class="modal-footer"><button class="btn" data-x>关闭</button><button class="btn primary" id="lmRetry">重试</button></div>', { cls: 'small' });
        $$('#modalRoot [data-x]').forEach(function (b) { b.onclick = function () { AS.closeModal(); }; });
        const retry = $('#lmRetry'); if (retry) retry.onclick = function () { AS.closeModal(); openLoadModal(model, draft); };
        return;
      }
      const cfg = cfgRes && !cfgRes.__error ? cfgRes : {};
      const instances = (AS.engine && Array.isArray(AS.engine.instances)) ? AS.engine.instances : [];
      const targetId = (model && (model.id || model.name)) || cfg.model_id || AS.engine.modelId || '';
      const requested = model || { id: targetId, name: targetId };
      const wantedInstance = model && (model.instance_id || model.instanceId || '');
      const thisInstance = targetId && instances.find(function (i) { return i && (wantedInstance ? i.instance_id === wantedInstance : String(i.model_id || i.id || '') === String(targetId)); });
      const st = thisInstance || AS.engine.status || {};
      const managed = cfg.managed != null ? !!cfg.managed : !!st.managed;
      const modelLive = !allowNew && (['ready', 'loading', 'stopping'].indexOf(loadPhaseOf(requested)) >= 0 || !!(thisInstance && (thisInstance.ready === true || ['loading', 'stopping'].indexOf(String(thisInstance.state || '').toLowerCase()) >= 0)) || (!instances.length && !!AS.engine.ready && (!targetId || String(targetId) === String(AS.engine.modelId || ''))));
      // Recheck after the asynchronous config reads too: an instance may have started meanwhile.
      // Never leave an editable parameter form open against a live model.
      if (modelLive) {
        editableLoadTarget = null;
        if (typeof AS.closeModal === 'function') AS.closeModal();
        AS.toast('模型已加载或正在加载，运行参数已锁定；请先卸载模型，再编辑加载参数。', 'info', 3800);
        return;
      }
      editableLoadTarget = allowNew ? null : requested;
      const settings = (settingsRes && settingsRes.settings) || AS.settings || {};
      const schema = (settingsRes && settingsRes.schema) || {};
      const name = (model && (model.name || model.id)) || cfg.model_id || AS.engine.modelId || ((AS.lib.models.find(function (m) { return m.configured; }) || {}).name) || '本地模型';
      const key = (model && (model.id || model.name)) || cfg.model_id || 'default';
      const saved = state.ui.loadConfigs[key] || {};
      const ctx = draft ? draft.context : (saved.context || settings.context_length || 4096);
      const cpu = draft ? draft.cpu : (saved.cpu != null ? saved.cpu : (settings.cpu_threads != null ? settings.cpu_threads : 0));
      const remember = draft ? draft.remember : saved.remember === true;
      const advanced = !!state.prefs.loadAdvanced;
      const draftPath = cfg.dflash2_model || cfg.dflash_model_dir || '';
      const draftReady = cfg.dflash2_configured != null ? cfg.dflash2_configured === true : cfg.dflash2_enabled === true;
      const draftName = draftPath ? String(draftPath).split(/[\\/]/).filter(Boolean).pop() : '';
      const maxCtx = (model && model.context_max) || 0;
      const mem = modelMemoryUsage(model, st);
      const ext = Object.assign({}, MODEL_LOAD_DEFAULTS, saved.extras || {});
      delete ext.context; delete ext.cpu;
      // Speculative decoding is executed by the real Aila engine. Its saved launch settings are authoritative; the other advanced rows above remain local UI preferences.
      ext.speculative = settings.speculative_mode || 'auto';
      ext.mtpMaxContext = settings.mtp_max_context != null ? settings.mtp_max_context : 262144;
      ext.dflash2Quant = settings.dflash2_quant || 'nf4';
      ext.dflash2GpuCodebooks = settings.dflash2_gpu_codebooks === true;
      ext.kvGpu = settings.kv_cache_gpu !== false;
      // Older builds coerced the blank random-seed input to 0 when saving
      // unrelated extras. Treat that legacy sentinel as unset while manual
      // seeding is off, so it does not appear as a user modification.
      if (!ext.seedManual && ext.seed === 0) ext.seed = '';
      const ctxSpec = schema.context_length || { min: 512, max: 1048576 };
      const cpuSpec = schema.cpu_threads || { min: 0, max: 18 };
      const HELP = { context: '模型上下文窗口上限', gpu: '卸载到 GPU 的层数', cpu: '推理使用的 CPU 线程数', evalBatch: '一次评估的 token 批量', physicalBatch: '物理批处理大小', maxConcurrent: '最大并发预测数', unifiedKV: '统一 KV 缓存（实验性）', contextCheckpoints: '上下文检查点数量', reasoningBudget: '推理预算提示消息', ropeFreqBase: '默认自动；勾选后可手动覆盖', ropeFreqScale: '默认自动；勾选后可手动覆盖', kvGpu: '开启时要求 KV 缓存常驻显存；关闭时允许 Aila 将长上下文 KV 流式卸载到主机内存。下次加载模型时生效', keepMemory: '加载后不释放模型内存', mmap: '使用内存映射读取权重', seed: '固定随机种子；关闭时每次随机', speculative: 'Aila 引擎启动时的投机解码方式', mtpMaxContext: '内置 MTP 跟踪的最大上下文长度', chatTemplate: '聊天模板；仅保存在本机', flashAttention: '快速注意力实现', kQuant: 'K 缓存量化类型（实验性）', vQuant: 'V 缓存量化类型（实验性）' };
      const withHelp = function (id, label) { return label + (HELP[id] ? ' <span class="lm-help" title="' + HELP[id] + '">?</span>' : ''); };
      const resetBtn = function (keys, label) {
        const plain = String(label || keys).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        return '<button type="button" class="lm-row-btn lm-reset-btn" data-lm-reset="' + keys + '" title="恢复默认参数：' + esc(plain) + '" aria-label="恢复默认参数：' + esc(plain) + '" hidden>' + icon('trash', 'sm') + '</button>';
      };
      const actions = function (HTML, keys, label) { return '<span class="lm-field-actions">' + HTML + resetBtn(keys, label) + '</span>'; };
      const fieldNum = function (id, label, val, min, max) {
        return '<div class="lm-field" data-lm-mod="' + id + '"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label>' + actions('<input class="lm-num" id="lm-' + id + '" data-lm-extra="' + id + '" type="number" min="' + min + '" max="' + max + '" value="' + esc(val) + '">', id, label) + '</div></div>';
      };
      const fieldToggle = function (id, label) {
        return '<div class="lm-field lm-toggle-row" data-lm-mod="' + id + '"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label>' + actions('<label class="lm-demo-switch"><input id="lm-' + id + '" data-lm-toggle="' + id + '" type="checkbox"' + (ext[id] ? ' checked' : '') + '><span></span></label>', id, label) + '</div></div>';
      };
      const fieldText = function (id, label, val, placeholder) {
        return '<div class="lm-field" data-lm-mod="' + id + '"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label>' + resetBtn(id, label) + '</div><input class="lm-text-input" id="lm-' + id + '" data-lm-extra="' + id + '" type="text" placeholder="' + placeholder + '" value="' + esc(val) + '"></div>';
      };
      const fieldRope = function (id, label) {
        return '<div class="lm-field lm-rope-row" data-lm-mod="' + id + ',' + id + 'Manual"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label><input class="lm-mini-check" id="lm-' + id + 'Manual" data-lm-toggle="' + id + 'Manual" type="checkbox"' + (ext[id + 'Manual'] ? ' checked' : '') + '><span class="grow"></span><span class="lm-rope-state">自动</span>' + resetBtn(id + ',' + id + 'Manual', label) + '</div><input class="lm-text-input lm-rope-val" id="lm-' + id + '" data-lm-extra="' + id + '" type="text" placeholder="auto" value="' + esc(ext[id]) + '"' + (ext[id + 'Manual'] ? '' : ' hidden') + '></div>';
      };
      const CHAT_TEMPLATES = [['auto', 'Auto'], ['chatml', 'ChatML'], ['llama3', 'Llama 3'], ['mistral', 'Mistral'], ['qwen', 'Qwen'], ['gemma', 'Gemma']];
      // Effective KV cache types shown by the reference selector. Older local entries may contain '' or the name in a different case.
      const QUANT_TYPES = [['f32', 'F32'], ['f16', 'F16'], ['q8_0', 'Q8_0'], ['q4_0', 'Q4_0'], ['q4_1', 'Q4_1'], ['iq4_nl', 'IQ4_NL'], ['q5_0', 'Q5_0'], ['q5_1', 'Q5_1']];
      const quantType = function (value) { const key = String(value == null ? '' : value).toLowerCase(); return QUANT_TYPES.some(function (o) { return o[0] === key; }) ? key : 'f16'; };
      const fieldSelect = function (id, label, val, options) {
        return '<div class="lm-field" data-lm-mod="' + id + '"><div class="lm-field-head"><label for="lm-' + id + '">' + withHelp(id, label) + '</label>' + actions('<select class="lm-select-live lm-select-sm" id="lm-' + id + '" data-lm-extra="' + id + '">' + options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(val) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>', id, label) + '</div></div>';
      };
      const fieldSpeculative = function () {
        const modes = [
          ['auto', 'Auto'],
          ['off', 'Off'],
          ['mtp', 'MTP'],
          ['__draft_unavailable', 'Draft model（Aila 暂不支持）', true],
          ['dflash2', 'DFlash 2'],
          ['__dspark_unavailable', 'DSpark（Aila 暂不支持）', true]
        ];
        const draftOptions = draftReady && draftPath
          ? '<option value="' + esc(draftPath) + '" selected>' + esc(draftName || 'DFlash 2 draft') + '</option>'
          : '<option value="">Choose draft model…</option>';
        const warning = draftReady ? '' : 'Select a draft model to use DFlash 2 speculation. 请先在 Runtime 设置中配置 DFlash 2 草稿模型。';
        const quantOptions = [['nf4', 'NF4 (default)'], ['q2', 'Q2'], ['q1', 'Q1'], ['q3', 'Q3'], ['bf16', 'BF16']];
        return '<div class="lm-field lm-spec-field" id="lmSpecField" data-lm-mod="speculative,mtpMaxContext,dflash2Quant,dflash2GpuCodebooks">' +
          '<div class="lm-field-head"><label for="lm-speculative">' + withHelp('speculative', 'Speculative Decoding') + '</label>' +
            actions('<select class="lm-select-live lm-select-sm lm-spec-select" id="lm-speculative" data-lm-extra="speculative">' + modes.map(function (m) { return '<option value="' + esc(m[0]) + '"' + (String(ext.speculative) === String(m[0]) ? ' selected' : '') + (m[2] ? ' disabled' : '') + '>' + esc(m[1]) + '</option>'; }).join('') + '</select>', 'speculative,mtpMaxContext,dflash2Quant,dflash2GpuCodebooks', 'Speculative Decoding') + '</div>' +
          '<div class="lm-spec-details">' +
            '<div class="lm-spec-note" data-spec-only="auto">' + (draftReady ? 'Auto：使用 Aila 默认策略；已配置 DFlash 2 草稿模型。' : 'Auto：使用 Aila 默认策略；未配置外部草稿模型时尝试模型内置 MTP。') + '</div>' +
            '<div class="lm-spec-note" data-spec-only="off">关闭投机解码，使用标准逐 token 解码（--no-mtp）。</div>' +
            '<div class="lm-spec-group" data-spec-only="mtp"><div class="lm-field lm-spec-number" data-lm-mod="mtpMaxContext"><div class="lm-field-head"><label for="lm-mtpMaxContext">MTP Max Context ' + (HELP.mtpMaxContext ? '<span class="lm-help" title="' + HELP.mtpMaxContext + '">?</span>' : '') + '</label>' + actions('<input class="lm-num" id="lm-mtpMaxContext" data-lm-extra="mtpMaxContext" type="number" min="2" max="1048576" step="1024" value="' + esc(ext.mtpMaxContext) + '">', 'mtpMaxContext', 'MTP Max Context') + '</div></div><div class="lm-spec-hint">原生 MTP 草稿解码；仅模型本身支持 MTP 时生效。</div></div>' +
            '<div class="lm-spec-group" data-spec-only="dflash2">' +
              '<div class="lm-spec-warning" id="lmDraftWarning" role="alert"' + (draftReady ? ' hidden' : '') + '>' + icon('alert', 'sm') + '<span>' + esc(warning) + '</span></div>' +
              '<div class="lm-field lm-draft-row"><div class="lm-field-head"><label for="lmDraftModel">Choose draft model</label><select class="lm-select-live lm-draft-select" id="lmDraftModel" aria-label="Choose draft model"' + (draftReady ? '' : ' disabled') + '>' + draftOptions + '</select></div></div>' +
              '<div class="lm-field lm-spec-quant" data-lm-mod="dflash2Quant"><div class="lm-field-head"><label for="lm-dflash2Quant">DFlash 2 Draft Precision <span class="lm-help" title="外部 DFlash 2 草稿模型权重精度">?</span></label>' + actions('<select class="lm-select-live lm-spec-select" id="lm-dflash2Quant" data-lm-extra="dflash2Quant">' + quantOptions.map(function (o) { return '<option value="' + o[0] + '"' + (String(ext.dflash2Quant) === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>', 'dflash2Quant', 'DFlash 2 Draft Precision') + '</div></div>' +
              '<div class="lm-field lm-toggle-row" data-lm-mod="dflash2GpuCodebooks"><div class="lm-field-head"><label for="lm-dflash2GpuCodebooks">DFlash 2 GPU Codebooks <span class="lm-help" title="把 DFlash 2 选择器码本放在显存；关闭时放在主机内存">?</span></label>' + actions('<label class="lm-demo-switch"><input id="lm-dflash2GpuCodebooks" data-lm-toggle="dflash2GpuCodebooks" type="checkbox"' + (ext.dflash2GpuCodebooks ? ' checked' : '') + '><span></span></label>', 'dflash2GpuCodebooks', 'DFlash 2 GPU Codebooks') + '</div></div>' +
              '<div class="lm-spec-hint">外部 DFlash 2 草稿由 Aila 原生执行；Max/Min draft tokens 与 Draft probability 不适用于此引擎。</div>' +
            '</div>' +
          '</div></div>';
      };
      const fieldSeed = function () {
        const manual = !!ext.seedManual;
        return '<div class="lm-field lm-seed-row" data-lm-mod="seedManual,seed"><div class="lm-field-head"><label for="lm-seedManual">' + withHelp('seed', '种子') + '</label><input class="lm-mini-check" id="lm-seedManual" data-lm-toggle="seedManual" type="checkbox"' + (manual ? ' checked' : '') + '><span class="grow"></span><input class="lm-num lm-seed-val" id="lm-seed" data-lm-extra="seed" type="number" min="0" max="4294967295" step="1" value="' + esc(ext.seed) + '" aria-label="随机种子值"' + (manual ? '' : ' hidden') + '><span class="lm-seed-random" id="lm-seedRandom"' + (manual ? ' hidden' : '') + '>随机种子</span>' + resetBtn('seedManual,seed', '种子') + '</div></div>';
      };
      const fieldQuant = function (id, label) {
        const on = !!ext[id + 'Enabled'], current = quantType(ext[id + 'Type']);
        const resetLabel = '恢复默认参数：' + label + '（关闭量化并使用 F16）';
        return '<div class="lm-field lm-quant-row' + (on ? ' is-enabled' : '') + '" data-lm-mod="' + id + 'Enabled,' + id + 'Type"><div class="lm-field-head"><label for="lm-' + id + 'Enabled">' + withHelp(id, label) + '</label><input class="lm-mini-check lm-quant-check" id="lm-' + id + 'Enabled" data-lm-toggle="' + id + 'Enabled" type="checkbox"' + (on ? ' checked' : '') + '><span class="lm-quant-badge">Experimental</span><span class="grow"></span><button type="button" class="lm-row-btn lm-quant-reset lm-reset-btn" id="lm-' + id + 'Reset" data-lm-reset="' + id + 'Enabled,' + id + 'Type" title="' + esc(resetLabel) + '" aria-label="' + esc(resetLabel) + '" hidden>' + icon('trash', 'sm') + '</button><select class="lm-quant-select" id="lm-' + id + 'Type" data-lm-extra="' + id + 'Type" aria-label="' + esc(label) + '"' + (on ? '' : ' disabled') + '>' + QUANT_TYPES.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (current === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></div></div>';
      };
      const fieldTemplate = function () {
        const current = ext.chatTemplate || 'auto';
        const hit = CHAT_TEMPLATES.find(function (pair) { return pair[0] === current; }) || CHAT_TEMPLATES[0];
        return '<div class="lm-field lm-template-row" data-lm-mod="chatTemplate"><div class="lm-field-head"><label for="lm-chatTemplate">' + withHelp('chatTemplate', 'Chat Template') + '</label><button type="button" class="lm-row-btn" id="lm-chatTemplate" data-lm-template="' + esc(current) + '" title="Chat Template: ' + esc(hit[1]) + '" aria-label="Chat Template: ' + esc(hit[1]) + '" aria-haspopup="menu">' + icon('chevronright', 'sm') + '</button>' + resetBtn('chatTemplate', 'Chat Template') + '</div></div>';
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
        '<div class="lm-field" data-lm-mod="onDemand"><div class="lm-field-head"><label for="lmOnDemand">On-Demand Tensor Loading</label>' + actions('<select class="lm-select-live lm-select-sm" id="lmOnDemand" data-lm-extra="onDemand"><option value="auto"' + (ext.onDemand === 'auto' ? ' selected' : '') + '>Auto</option><option value="on"' + (ext.onDemand === 'on' ? ' selected' : '') + '>On</option><option value="off"' + (ext.onDemand === 'off' ? ' selected' : '') + '>Off</option></select>', 'onDemand', 'On-Demand Tensor Loading') + '</div></div>' +
        fieldSeed() +
        fieldSpeculative() +
        fieldTemplate() +
        fieldToggle('flashAttention', '快速注意力') +
        fieldQuant('kQuant', 'K 缓存量化类型') +
        fieldQuant('vQuant', 'V 缓存量化类型') +
        '<div class="lm-quant-warning" role="note">KV 缓存量化是一项实验性功能，可能会导致某些模型出现问题。V 缓存量化必须启用 Flash Attention。如果遇到问题，请将默认值设为 F16。</div>' +
        '<div class="lm-field lm-override-row" data-lm-mod="llamaOverride,llamaArgs"><div class="lm-field-head"><label for="lm-llamaOverride">llama.cpp Arguments Override</label>' + actions('<label class="lm-demo-switch"><input id="lm-llamaOverride" data-lm-toggle="llamaOverride" type="checkbox"' + (ext.llamaOverride ? ' checked' : '') + '><span></span></label>', 'llamaOverride,llamaArgs', 'llama.cpp Arguments Override') + '</div><input class="lm-text-input lm-override-args" id="lm-llamaArgs" data-lm-extra="llamaArgs" type="text" placeholder="--arg value" value="' + esc(ext.llamaArgs) + '" aria-label="llama.cpp arguments"' + (ext.llamaOverride ? '' : ' hidden') + '></div>' +
        '</div>';

      const priorFailure = thisInstance && AS.modelRuntime.phaseOf(thisInstance) === 'error' ? '<div class="lm-load-error" role="alert">' + icon('alert', 'sm') + '<span><b>上次加载失败：</b>' + esc(loadFailureText(thisInstance)) + ' 可调整参数后重新加载。</span></div>' : '';
      AS.openModal(
        '<div class="lm-head"><button class="icon-btn" id="lmBack" title="返回快速选择" aria-label="返回">' + icon('chevronleft') + '</button>' +
          '<h2>' + esc(name) + '</h2>' +
          '</div>' +
        '<div class="lm-body">' + priorFailure +
          '<div class="lm-mem"><div class="lm-mem-title"><span>Estimated Memory Usage</span><span class="lm-beta">Beta</span><span class="grow"></span>' + ((mem.gpu == null && mem.total == null) ? '<span class="lm-mem-unavailable">Memory estimate unavailable for this model</span>' : '<span class="lm-mem-vals"><span>GPU <b>' + (mem.gpu != null ? esc(AS.bytes(mem.gpu)) : '不可用') + '</b></span><span>Total <b>' + (mem.total != null ? esc(AS.bytes(mem.total)) : '不可用') + '</b></span></span>') + '</div>' +
            '</div>' +
          '<div class="lm-field" data-lm-mod="context"><div class="lm-field-head"><label for="lmContext">上下文长度 <span class="lm-help" title="模型上下文窗口上限">?</span></label>' + actions('<input class="lm-num" id="lmContext" type="number" min="' + esc(ctxSpec.min || 512) + '" max="' + esc(ctxSpec.max || 1048576) + '" step="256" value="' + esc(ctx) + '">', 'context', '上下文长度') + '</div>' +
            '<div class="lm-hint">' + (maxCtx ? '模型支持最多 <span class="lm-inline-value">' + esc(maxCtx) + '</span> 个 token' : '受管引擎下次启动时使用此值') + '</div>' +
            '<input class="lm-range" id="lmContextRange" aria-label="上下文长度滑块" type="range" min="' + esc(ctxSpec.min || 512) + '" max="' + esc(ctxSpec.max || 1048576) + '" step="256" value="' + esc(ctx) + '"></div>' +
          '<div class="lm-field" data-lm-mod="gpu"><div class="lm-field-head"><label for="lmGpu">GPU 卸载 <span class="lm-help" title="卸载到 GPU 的层数">?</span></label>' + actions('<input class="lm-num" id="lmGpu" data-lm-extra="gpu" type="number" min="0" max="999" value="' + esc(ext.gpu) + '" aria-label="GPU 卸载">', 'gpu', 'GPU 卸载') + '</div>' +
            '<input class="lm-range" data-lm-range="gpu" aria-label="GPU 卸载滑块" type="range" min="0" max="99" value="' + esc(Math.min(99, ext.gpu)) + '"></div>' +
          '<div class="lm-field" data-lm-mod="cpu"><div class="lm-field-head"><label for="lmCpu">CPU 线程池大小 <span class="lm-help" title="推理使用的 CPU 线程数">?</span></label>' + actions('<input class="lm-num" id="lmCpu" type="number" min="' + esc(cpuSpec.min || 0) + '" max="' + esc(cpuSpec.max || 18) + '" value="' + esc(cpu) + '">', 'cpu', 'CPU 线程池大小') + '</div>' +
            '<input class="lm-range" id="lmCpuRange" aria-label="CPU 线程池大小滑块" type="range" min="' + esc(cpuSpec.min || 0) + '" max="' + esc(cpuSpec.max || 18) + '" value="' + esc(cpu) + '"></div>' +
          advHTML +
        '</div>' +
        '<div class="lm-foot">' +
          '<label class="lm-check"><input type="checkbox" id="lmRemember"' + (remember ? ' checked' : '') + '><span>Remember settings for <span class="lm-inline-value">' + esc(name) + '</span></span></label>' +
          '<span class="grow"></span>' +
          '<button class="btn" data-x>取消</button>' +
          (!managed ? '' : ((modelLive ? '<button class="btn outline" id="lmUnload">卸载模型</button>' : '') + (!modelLive ? '<button class="btn primary" id="lmLoad">加载模型 <span class="kbd-in-btn">Ctrl+Enter</span></button>' : ''))) +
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
        $$('[data-lm-extra]', root).forEach(function (el) { extras[el.dataset.lmExtra] = el.type === 'number' ? (el.value === '' ? '' : Number(el.value)) : el.value; });
        $$('[data-lm-toggle]', root).forEach(function (el) { extras[el.dataset.lmToggle] = el.checked; });
        state.ui.loadConfigs[key] = Object.assign({}, state.ui.loadConfigs[key] || {}, { extras: extras }); AS.saveNow();
      }
      const modalRoot = $('#modalRoot') || document;
      const loadSurface = modalRoot.querySelector('.ref-load-modal') || modalRoot;
      const loadControl = function (k) {
        if (k === 'context') return num;
        if (k === 'cpu') return cpuEl;
        if (k === 'gpu') return loadSurface.querySelector('#lmGpu');
        if (k === 'onDemand') return loadSurface.querySelector('#lmOnDemand');
        if (k === 'chatTemplate') return loadSurface.querySelector('#lm-chatTemplate');
        return loadSurface.querySelector('#lm-' + k);
      };
      const loadKeyIsDefault = function (k) {
        const def = MODEL_LOAD_DEFAULTS[k], el = loadControl(k);
        if (k === 'chatTemplate') return !el || String(el.dataset.lmTemplate || 'auto') === String(def);
        if (!el) return false;
        if (el.type === 'checkbox') return !!el.checked === !!def;
        if (el.type === 'number') {
          if (typeof def !== 'number') return String(el.value) === String(def);
          if (String(el.value).trim() === '') return false;
          const n = Number(el.value); return Number.isFinite(n) && n === def;
        }
        return String(el.value) === String(def);
      };
      const refreshLoadMods = function () {
        $$('[data-lm-mod]', loadSurface).forEach(function (el) {
          const mod = String(el.dataset.lmMod || '').split(',').some(function (k) { return !loadKeyIsDefault(k); });
          el.classList.toggle('is-modified', mod);
        });
        $$('[data-lm-reset]', loadSurface).forEach(function (btn) {
          btn.hidden = !String(btn.dataset.lmReset || '').split(',').some(function (k) { return !loadKeyIsDefault(k); });
        });
      };
      $$('[data-lm-extra],[data-lm-toggle]', modalRoot).forEach(function (el) { el.addEventListener('change', saveExtras); });
      loadSurface.addEventListener('input', refreshLoadMods);
      loadSurface.addEventListener('change', refreshLoadMods);
      const specSel = $('#lm-speculative'), specField = $('#lmSpecField');
      if (specSel && specField) {
        const syncSpec = function () {
          const mode = specSel.value;
          specField.dataset.speculativeMode = mode;
          $$('[data-spec-only]', specField).forEach(function (el) { el.hidden = el.dataset.specOnly !== mode; });
          const warn = $('#lmDraftWarning', specField); if (warn) warn.hidden = draftReady || mode !== 'dflash2';
        };
        specSel.addEventListener('change', syncSpec);
        syncSpec();
      }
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
      ['kQuant', 'vQuant'].forEach(function (id) {
        const cb = $('#lm-' + id + 'Enabled'), sel = $('#lm-' + id + 'Type'), row = cb && cb.closest('.lm-quant-row');
        if (!cb || !sel) return;
        const syncQuant = function () { sel.disabled = !cb.checked; if (row) row.classList.toggle('is-enabled', cb.checked); };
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
            tplBtn.dataset.lmTemplate = pair[0]; tplBtn.title = 'Chat Template: ' + pair[1]; tplBtn.setAttribute('aria-label', 'Chat Template: ' + pair[1]); refreshLoadMods();
            AS.toast('聊天模板已保存到本机：' + pair[1], 'ok', 1800);
          } };
        }), Math.max(8, r.right - 200), r.bottom + 4, { minWidth: 200 });
      };
      $$('[data-lm-range]', loadSurface).forEach(function (el) { el.addEventListener('input', function () { const n = $('#lm' + el.dataset.lmRange.charAt(0).toUpperCase() + el.dataset.lmRange.slice(1)); if (n) n.value = el.value; saveExtras(); }); });
      $$('[data-lm-reset]', loadSurface).forEach(function (btn) {
        btn.addEventListener('click', function () {
          const keys = String(btn.dataset.lmReset || '').split(',').filter(Boolean);
          let persistDraft = false;
          keys.forEach(function (k) {
            if (!Object.prototype.hasOwnProperty.call(MODEL_LOAD_DEFAULTS, k)) return;
            const def = MODEL_LOAD_DEFAULTS[k], el = loadControl(k);
            if (!el) return;
            if (k === 'chatTemplate') {
              const hit = CHAT_TEMPLATES.find(function (pair) { return pair[0] === def; }) || CHAT_TEMPLATES[0];
              const extras = Object.assign({}, (state.ui.loadConfigs[key] || {}).extras || {}, { chatTemplate: def });
              state.ui.loadConfigs[key] = Object.assign({}, state.ui.loadConfigs[key] || {}, { extras: extras }); AS.saveNow();
              el.dataset.lmTemplate = def; el.title = 'Chat Template: ' + hit[1]; el.setAttribute('aria-label', 'Chat Template: ' + hit[1]);
              return;
            }
            if (el.type === 'checkbox') el.checked = !!def; else el.value = String(def);
            if (k === 'context' || k === 'cpu') {
              // These two launch-draft fields live under loadConfigs rather than
              // extras. Reset is an explicit local preference edit, so it must
              // survive closing the editor; Remember itself stays unchanged.
              const nextConfig = Object.assign({}, state.ui.loadConfigs[key] || {});
              nextConfig[k] = def;
              state.ui.loadConfigs[key] = nextConfig;
              persistDraft = true;
            }
            if (k === 'context') { const range = $('#lmContextRange', loadSurface); if (range) range.value = def; }
            if (k === 'cpu') { const range = $('#lmCpuRange', loadSurface); if (range) range.value = def; }
            if (k === 'gpu') { const range = loadSurface.querySelector('[data-lm-range="gpu"]'); if (range) range.value = Math.min(99, def); }
          });
          // Run the controls' own sync/persistence handlers only after the whole
          // group has been restored (e.g. disable K quantization, then set F16).
          keys.forEach(function (k) {
            if (k === 'chatTemplate') return;
            const el = loadControl(k); if (el) el.dispatchEvent(new Event('change', { bubbles: true }));
          });
          if (persistDraft) AS.saveNow();
          refreshLoadMods();
          if (AS.toast) AS.toast('已恢复默认参数', 'info', 1400);
        });
      });
      refreshLoadMods();
      function readValues() {
        const c = Number(num.value), t = Number(cpuEl.value);
        if (!isFinite(c) || c < (ctxSpec.min || 512) || c > (ctxSpec.max || 1048576)) { AS.toast('上下文长度范围：' + (ctxSpec.min || 512) + ' – ' + (ctxSpec.max || 1048576), 'warn'); return null; }
        if (!isFinite(t) || t < (cpuSpec.min || 0) || t > (cpuSpec.max || 18)) { AS.toast('CPU 线程范围：' + (cpuSpec.min || 0) + ' – ' + (cpuSpec.max || 18), 'warn'); return null; }
        const mode = specSel ? specSel.value : (settings.speculative_mode || 'auto');
        if (['auto', 'off', 'mtp', 'dflash2'].indexOf(mode) < 0) { AS.toast('请选择 Aila 支持的投机解码方式', 'warn'); return null; }
        const kvEl = $('#lm-kvGpu');
        const launch = { speculative_mode: mode, kv_cache_gpu: kvEl ? !!kvEl.checked : ext.kvGpu === true };
        if (mode === 'mtp') {
          const mtpEl = $('#lm-mtpMaxContext'), mtp = Number(mtpEl && mtpEl.value);
          if (!Number.isInteger(mtp) || mtp < 2 || mtp > 1048576) { AS.toast('MTP Max Context 范围：2 – 1048576', 'warn'); return null; }
          launch.mtp_max_context = mtp;
        }
        if (mode === 'dflash2') {
          if (!draftReady) { AS.toast('DFlash 2 草稿模型未就绪，请先在 Runtime 设置中配置有效的草稿模型。', 'warn', 5000); return null; }
          const quantEl = $('#lm-dflash2Quant'), quant = quantEl ? quantEl.value : 'nf4';
          if (['nf4', 'q2', 'q1', 'q3', 'bf16'].indexOf(quant) < 0) { AS.toast('请选择 Aila 支持的 DFlash 2 草稿精度', 'warn'); return null; }
          const codeEl = $('#lm-dflash2GpuCodebooks');
          launch.dflash2_quant = quant;
          launch.dflash2_gpu_codebooks = !!(codeEl && codeEl.checked);
        }
        return Object.assign({ context: Math.round(c), cpu: Math.round(t) }, launch);
      }
      const loadBtn = $('#lmLoad');
      if (loadBtn) loadBtn.onclick = async function () {
        // Commit pending advanced-input edits before Ctrl+Enter/click can close
        // the editor; programmatic clicks do not blur inputs or fire change.
        saveExtras();
        if (!managed) return;
        const values = readValues(); if (!values) return;
        if (rememberEl && rememberEl.checked) state.ui.loadConfigs[key] = Object.assign({}, state.ui.loadConfigs[key] || {}, { context: values.context, cpu: values.cpu, remember: true });
        state.params.context_length = values.context; state.params.cpuThreads = values.cpu; AS.saveNow();
        loadBtn.disabled = true; loadBtn.textContent = '正在保存…';
        const modelId = (model && (model.id || model.name)) || cfg.model_id;
        try {
          const saveBody = { context_length: values.context, cpu_threads: values.cpu, speculative_mode: values.speculative_mode };
          saveBody.kv_cache_gpu = values.kv_cache_gpu;
          if (values.speculative_mode === 'mtp') saveBody.mtp_max_context = values.mtp_max_context;
          if (values.speculative_mode === 'dflash2') { saveBody.dflash2_quant = values.dflash2_quant; saveBody.dflash2_gpu_codebooks = values.dflash2_gpu_codebooks; }
          const persistLaunch = !!(rememberEl && rememberEl.checked);
          // One-shot choices must not mutate the legacy global fallback used by
          // other models. Global settings update only with Remember selected.
          if (persistLaunch) await AS.api('/api/settings', { method: 'PUT', body: saveBody });
          const profileBody = Object.assign({}, saveBody);
          delete profileBody.speculative_mode; profileBody.speculative_mode = values.speculative_mode;
          delete profileBody.mtp_max_context; if (values.speculative_mode === 'mtp') profileBody.mtp_max_context = values.mtp_max_context;
          delete profileBody.dflash2_quant; delete profileBody.dflash2_gpu_codebooks;
          if (values.speculative_mode === 'dflash2') { profileBody.dflash2_quant = values.dflash2_quant; profileBody.dflash2_gpu_codebooks = values.dflash2_gpu_codebooks; }
          // Remembered choices belong to this model on the backend, not whichever
          // model happened to be loaded last. Without Remember they apply once.
          if (persistLaunch) await AS.api('/api/model-load-configs/' + encodeURIComponent(modelId), { method: 'PUT', body: profileBody });
          loadBtn.textContent = '正在加载模型…';
          // Loading another model creates another independent instance. Existing models stay resident until ejected individually.
          const started = await AS.modelRuntime.startModel(modelId, persistLaunch ? undefined : profileBody);
          rememberSelectedModel(modelId, started && started.instance_id); if (AS.updateComposer) AS.updateComposer();
          AS.closeModal(); AS.toast('已请求加载 ' + (name || modelId) + '，已加载的其他模型会继续保持。', 'ok', 3200); AS.refreshEngine(true); AS.refreshLogs();
        } catch (e) {
          AS.toast('加载失败：' + e.message, 'error', 5500);
          loadBtn.disabled = false; loadBtn.textContent = '加载模型';
        }
      };
      const unload = $('#lmUnload');
      if (unload) unload.onclick = async function () {
        if (!await AS.confirm('卸载模型', '将停止由 Aila Studio 启动的引擎进程并释放显存。', '卸载')) return;
        unload.disabled = true;
        try { await AS.modelRuntime.stopModel(modelId, thisInstance && thisInstance.instance_id); AS.toast('正在卸载 ' + (name || modelId) + '…', 'info'); AS.closeModal(); await AS.refreshEngine(true); AS.refreshLogs(); }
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
    NS.paintQuickModels = paintQuickModels;
    NS.openIntegrations = toggleIntegrations;
    NS.getState = function () { return { split: splitSide(), newWindowOpen: !!paneConversation(), newWindowId: state.ui.chatSplitId || null, paramsOpen: !!state.ui.paramsOpen, manualLoad: manualPreference(), manualEffective: manualPreference() !== quickAltHeld, altHeld: quickAltHeld, sort: state.ui.modelSort }; };
    if (AS.restoreConversationModel) AS.restoreConversationModel(AS.current());
    AS.renderSidebar();
    if (state.view === 'chat') AS.renderChat();
    paintMeta();
  });
})();
