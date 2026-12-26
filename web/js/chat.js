/* Aila Studio · Chat, streaming, parameter panel and presets */
(function () {
  'use strict';
  const AS = window.AS, state = AS.state, $ = AS.$, $$ = AS.$$, icon = AS.icon, esc = AS.esc;
  AS.attach = AS.attach || [];
  const Vision = window.AilaVision;

  /* ---------- chat-scoped drafts/attachments + visible persistence state ---------- */
  const CHAT_STORAGE_KEY = 'aila-studio-state-v1';
  const CHAT_STORAGE_SOFT_CHARS = 3500000;
  const MAX_ATTACHMENTS = 5;
  const MAX_ATTACHMENT_BYTES = 1048576;
  let pendingUserEdit = null;
  let chatPersistFailed = false;
  function normalizeDraftFields(c) {
    if (!c || typeof c !== 'object') return null;
    if (typeof c.draft !== 'string') c.draft = '';
    if (!Array.isArray(c.draftAttachments)) c.draftAttachments = [];
    return c;
  }
  function liveDraftOwner() {
    const c = AS.current();
    if (c) return normalizeDraftFields(c);
    if (typeof state.ui.newChatDraft !== 'string') state.ui.newChatDraft = '';
    if (!Array.isArray(state.ui.newChatAttachments)) state.ui.newChatAttachments = [];
    return state.ui;
  }
  function ownerDraft(o) { return o === state.ui ? o.newChatDraft : o.draft; }
  function ownerAttachments(o) { return o === state.ui ? o.newChatAttachments : o.draftAttachments; }
  function setOwnerDraft(o, v) { const s = String(v == null ? '' : v); if (o === state.ui) o.newChatDraft = s; else o.draft = s; }
  function setOwnerAttachments(o, v) { if (o === state.ui) o.newChatAttachments = v; else o.draftAttachments = v; }
  function syncDraftScope() {
    const o = liveDraftOwner();
    AS._draft = ownerDraft(o);
    AS.attach = ownerAttachments(o);
    return o;
  }
  function resizePrompt(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(190, Math.max(27, Number(ta.scrollHeight) || 0)) + 'px';
  }
  function paintPersistWarning() {
    const el = $('#chatPersistWarn'); if (!el) return;
    el.hidden = !chatPersistFailed;
    el.style.display = chatPersistFailed ? 'block' : 'none';
    el.textContent = chatPersistFailed ? '本地存储空间不足：最新更改尚未保存。请先导出或清理大附件，再继续。' : '';
  }
  function setChatPersistFailed(failed, err) {
    chatPersistFailed = !!failed;
    AS.chatPersistFailed = chatPersistFailed;
    AS.chatPersistError = failed ? (err && (err.name || err.message) ? String(err.name || '') + ': ' + String(err.message || err) : String(err || 'storage')) : '';
    paintPersistWarning();
  }
  function attemptChatPersist() {
    try {
      const raw = JSON.stringify(state);
      localStorage.setItem(CHAT_STORAGE_KEY, raw);
      return { ok: true, raw: raw };
    } catch (e) { return { ok: false, error: e }; }
  }
  function persistChatNow(opts) {
    const quiet = !!(opts && opts.quiet);
    const wrote = attemptChatPersist();
    if (wrote.ok) {
      if (chatPersistFailed) setChatPersistFailed(false, null);
      paintPersistWarning();
      return true;
    }
    setChatPersistFailed(true, wrote.error);
    if (!quiet && AS.toast) AS.toast('本地存储空间不足，最新更改尚未保存；请先导出或清理大附件。', 'error', 5000);
    return false;
  }
  AS.chatPersistState = function () { return { ok: !chatPersistFailed, error: AS.chatPersistError || '' }; };
  AS.saveNow = persistChatNow;
  AS.save = AS.debounce(persistChatNow, 140);

  function attachmentCopy(a) { return Object.assign({}, a); }
  function sameAttachment(a, b) { return !!a && !!b && a.name === b.name && a.size === b.size && a.type === b.type && a.text === b.text && a.kind === b.kind && a.id === b.id; }
  function mergeAttachments(primary, extras) {
    const out = (primary || []).map(attachmentCopy);
    (extras || []).forEach(function (a) { if (!out.some(function (b) { return sameAttachment(a, b); })) out.push(attachmentCopy(a)); });
    return out;
  }
  function fitAttachmentInState(attachments, owner) {
    const before = ownerAttachments(owner);
    setOwnerAttachments(owner, attachments);
    let raw;
    try { raw = JSON.stringify(state); } catch (e) { setOwnerAttachments(owner, before); return { ok: false, error: e }; }
    if (raw.length > CHAT_STORAGE_SOFT_CHARS) { setOwnerAttachments(owner, before); return { ok: false, error: { name: 'QuotaExceededError', message: 'projected state exceeds safe local storage budget' } }; }
    try { localStorage.setItem(CHAT_STORAGE_KEY, raw); } catch (e) { setOwnerAttachments(owner, before); return { ok: false, error: e }; }
    return { ok: true };
  }

  /* ---------- schema validation (client-side for structured output) ---------- */
  function checkType(v, t) {
    if (Array.isArray(t)) return t.some(x => checkType(v, x));
    if (t === 'integer') return typeof v === 'number' && Number.isInteger(v);
    if (t === 'number') return typeof v === 'number' && isFinite(v);
    if (t === 'null') return v === null;
    if (t === 'array') return Array.isArray(v);
    if (t === 'object') return v !== null && typeof v === 'object' && !Array.isArray(v);
    return typeof v === t;
  }
  function validateNode(v, s, path, errs) {
    if (!s || typeof s !== 'object') return;
    if (s.type && !checkType(v, s.type)) { errs.push(path + ': 应为 ' + s.type); return; }
    if (s.enum && !s.enum.some(x => AS.eq(x, v))) errs.push(path + ': 不在 enum 列表内');
    if (typeof v === 'string') { if (s.minLength != null && v.length < s.minLength) errs.push(path + ': 长度不足'); if (s.maxLength != null && v.length > s.maxLength) errs.push(path + ': 长度超出'); }
    if (typeof v === 'number') { if (s.minimum != null && v < s.minimum) errs.push(path + ': 小于 minimum'); if (s.maximum != null && v > s.maximum) errs.push(path + ': 大于 maximum'); }
    if (Array.isArray(v)) { if (s.items) v.forEach((it, i) => validateNode(it, s.items, path + '[' + i + ']', errs)); if (s.minItems != null && v.length < s.minItems) errs.push(path + ': 元素太少'); if (s.maxItems != null && v.length > s.maxItems) errs.push(path + ': 元素太多'); }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      (s.required || []).forEach(k => { if (!(k in v)) errs.push(path + ': 缺少必填项 ' + k); });
      if (s.properties) Object.keys(s.properties).forEach(k => { if (k in v) validateNode(v[k], s.properties[k], path + '.' + k, errs); });
      if (s.additionalProperties === false && s.properties) Object.keys(v).forEach(k => { if (!(k in s.properties)) errs.push(path + ': 不允许的字段 ' + k); });
    }
  }
  AS.schemaError = function (src) {
    if (!src || !src.trim()) return '请输入有效的 JSON Schema';
    let s; try { s = JSON.parse(src); } catch (e) { return 'JSON 语法错误：' + e.message; }
    if (!s || typeof s !== 'object' || Array.isArray(s)) return 'Schema 必须是 JSON 对象';
    return '';
  };
  AS.validateJson = function (text, schemaSrc) {
    try {
      const schema = JSON.parse(schemaSrc), v = JSON.parse(String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, ''));
      const errs = []; validateNode(v, schema, '$', errs); return errs;
    } catch (e) { return ['输出不是有效 JSON：' + e.message]; }
  };

  /* ---------- messages ---------- */
  AS.renderChat = function () {
    const main = $('#main'); if (!main) return;
    const c = AS.current();
    if (pendingUserEdit && (!c || pendingUserEdit.convId !== c.id)) AS.cancelEditMessage({ render: false, save: true });
    const draftOwner = syncDraftScope();
    const useRefParams = !!(window.AilaRefParams && typeof window.AilaRefParams.mount === 'function');
    const visibleCount = c ? (pendingUserEdit && pendingUserEdit.convId === c.id ? pendingUserEdit.index : c.messages.length) : 0;
    main.innerHTML = '<div class="chat-view' + (state.ui.paramsOpen ? ' params-open' : '') + '" id="chatView">' +
      '<div class="chat-col"><div class="chat-head"><div class="chat-title" id="chatTitle">' + esc(c ? c.title : '新聊天') + '</div>' +
      '<div class="head-actions"><button class="icon-btn" id="paramsToggle" title="模型参数 (Ctrl+Shift+P)" aria-label="切换模型参数面板">' + icon('sliders') + '</button>' +
      '<button class="icon-btn" id="chatMore" title="更多会话操作" aria-label="会话操作">' + icon('more') + '</button></div></div>' +
      '<div class="messages' + (visibleCount ? '' : ' empty') + '" id="messages"></div>' +
      '<div class="composer-wrap"><div class="p-hint bad" id="chatPersistWarn" role="alert" style="display:none;margin:0 12px 4px"></div><div class="composer" id="composer"><div class="attach-row" id="attachRow"></div><textarea id="prompt" rows="1" placeholder="给模型发送消息..." spellcheck="false" aria-label="给模型发送消息"></textarea>' +
      '<div class="composer-bar"><button class="composer-tool" id="attachBtn" title="添加文本附件（≤ 1 MB）" aria-label="添加附件">' + icon('plus') + '</button><button class="composer-tool" id="composerParams" title="模型参数" aria-label="模型参数">' + icon('sliders') + '</button>' +
      '<div class="composer-meta"><span id="composerMeta">未提供</span></div><button class="send-btn" id="sendBtn" title="发送 (Enter)" aria-label="发送消息"></button></div></div></div></div>' +
      (useRefParams ? '' : '<aside class="chat-params" id="chatParams" aria-label="模型参数"></aside>') + '</div>';
    $('#paramsToggle').onclick = () => { if (AS.toggleRightSidebar) AS.toggleRightSidebar(); else { state.ui.paramsOpen = !state.ui.paramsOpen; AS.save(); AS.renderChat(); } };
    $('#composerParams').onclick = () => { if (AS.setRightSidebar) AS.setRightSidebar(true); else { state.ui.paramsOpen = true; AS.save(); AS.renderChat(); } };
    $('#chatMore').onclick = (e) => openChatMenu(e.currentTarget);
    $('#attachBtn').onclick = () => $('#fileInput').click();
    const ta = $('#prompt');
    ta.value = draftOwner === state.ui ? draftOwner.newChatDraft : draftOwner.draft;
    const autoGrow = () => resizePrompt(ta);
    ta.addEventListener('input', () => { const o = liveDraftOwner(); setOwnerDraft(o, ta.value); AS._draft = ta.value; autoGrow(); updateComposer(); AS.save(); });
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); AS.sendPrompt(); } else if (e.key === 'ArrowUp' && !ta.value && !state.generating) { const cur = AS.current(); if (cur && cur.messages.length) { const last = [...cur.messages].reverse().find(m => m.role === 'user'); if (last) { ta.value = last.content; const o = liveDraftOwner(); setOwnerDraft(o, ta.value); AS._draft = ta.value; autoGrow(); updateComposer(); AS.save(); } } } });
    $('#sendBtn').onclick = () => { if (state.generating) AS.stopGeneration(); else AS.sendPrompt(); };
    renderAttachments(); renderMessages(); if (!useRefParams) renderParams(); updateComposer(); autoGrow(); paintPersistWarning();
    if (state.pendingScrollToTop) { state.pendingScrollToTop = false; scrollAssistantTop(); }
  };
  function updateComposer() {
    const comp = $('#composer'); if (!comp) return; const ta = $('#prompt'); const val = ta ? ta.value : '';
    const has = !!val.trim() || AS.attach.length > 0;
    comp.classList.toggle('can-send', has && !state.generating); comp.classList.toggle('generating', !!state.generating);
    const b = $('#sendBtn'); if (b) { b.innerHTML = icon(state.generating ? 'stop' : 'send'); b.title = state.generating ? '停止生成' : '发送 (Enter)'; }
    const meta = $('#composerMeta'); if (meta) meta.textContent = state.est ? '约 ' + AS.estTokens(val) + ' tokens' : '未提供';
  }
  AS.updateComposer = updateComposer;
  function renderAttachments() {
    const r = $('#attachRow'); if (!r) return;
    const list = AS.attach || [];
    r.innerHTML = list.map((a, i) => { const image = a.kind === 'image'; return '<span class="file-chip' + (image ? ' image-chip' : '') + '" title="' + esc(image ? a.path : a.name) + '">' + icon(image ? 'eye' : 'file', 'sm') + '<span class="name">' + esc(a.name) + '</span><button class="chip-x" data-rm-att="' + i + '" aria-label="移除' + (image ? '图片' : '') + '附件 ' + esc(a.name) + '">' + icon('x', 'sm') + '</button></span>'; }).join('');
    $$('[data-rm-att]', r).forEach(b => b.onclick = () => {
      const o = liveDraftOwner(), arr = ownerAttachments(o);
      arr.splice(+b.dataset.rmAtt, 1); AS.attach = arr;
      renderAttachments(); updateComposer(); AS.save();
    });
  }
  AS.addAttachment = async function (file) {
    if (!file) return;
    if (Vision && Vision.isImageFile(file)) {
      const owner = liveDraftOwner();
      if (ownerAttachments(owner).length >= MAX_ATTACHMENTS) { AS.toast('最多添加 5 个附件', 'warn'); return; }
      try {
        AS.toast('正在处理图片 “' + file.name + '”…', 'info', 1600);
        const attachment = await Vision.uploadAttachment(file, { api: AS.api });
        // Re-read the live owner after the asynchronous upload: the user may have switched chats.
        const destination = liveDraftOwner(), current = ownerAttachments(destination);
        if (current.length >= MAX_ATTACHMENTS) { AS.toast('最多添加 5 个附件', 'warn'); return; }
        const candidate = current.concat([attachment]);
        const fit = fitAttachmentInState(candidate, destination);
        if (!fit.ok) { setChatPersistFailed(true, fit.error); AS.toast('图片未添加：本地存储空间不足，请减少附件或清理旧会话。', 'warn', 4800); return; }
        AS.attach = candidate; if (chatPersistFailed) setChatPersistFailed(false, null);
        paintPersistWarning(); renderAttachments(); updateComposer();
        AS.toast('已添加图片：' + attachment.name + '（' + attachment.width + '×' + attachment.height + '）', 'ok', 1900);
      } catch (e) { AS.toast('图片添加失败：' + ((e && e.message) || '读取失败'), 'error', 4800); }
      return;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) { AS.toast('附件 “' + file.name + '” 超过 1 MB，仅支持文本附件', 'warn', 3500); return; }
    if (!/^(text\/|application\/json|application\/xml|application\/javascript|image\/svg)/.test(file.type) && !/\.(txt|md|markdown|json|jsonl|csv|tsv|xml|yaml|yml|js|mjs|ts|py|css|html|htm|log|ini|toml|sql|svg)$/i.test(file.name)) { AS.toast('请选择文本类文件（如 .txt / .md / .json / .csv / 代码）', 'warn'); return; }
    try {
      const text = await file.text();
      const owner = liveDraftOwner(), current = ownerAttachments(owner);
      if (current.length >= MAX_ATTACHMENTS) { AS.toast('最多添加 5 个附件', 'warn'); return; }
      const candidate = current.concat([{ name: file.name, size: file.size, type: file.type || 'text/plain', text: text }]);
      const fit = fitAttachmentInState(candidate, owner);
      if (!fit.ok) {
        setChatPersistFailed(true, fit.error);
        AS.toast('附件未添加：附件与历史的总大小会超过本地安全存储上限，请减少附件或清理旧会话。', 'warn', 4800);
        return;
      }
      AS.attach = candidate;
      if (chatPersistFailed) setChatPersistFailed(false, null);
      paintPersistWarning(); renderAttachments(); updateComposer();
    }
    catch (e) { AS.toast('读取附件失败', 'error'); }
  };

  function genInfo(m) {
    const p = state.prefs.genInfo; if (p === 'hidden' || m.error) return '';
    if (p === 'last') { const c = AS.current(); if (!c) return ''; let last = null; for (let i = c.messages.length - 1; i >= 0; i--) { if (c.messages[i].role === 'assistant' && !c.messages[i].error) { last = c.messages[i]; break; } } if (last !== m) return ''; }
    if (m.streaming && !m.usage) return ''; if (!m.content && !m.elapsedMs) return '';
    const parts = []; const u = m.usage || {};
    if (u.completion_tokens) parts.push(u.completion_tokens + ' tokens'); else if (m.content) parts.push('约 ' + AS.estTokens(m.content) + ' tokens');
    if (m.elapsedMs) { parts.push((m.elapsedMs / 1000).toFixed(1) + ' s'); if (m.content && m.elapsedMs > 100) parts.push((AS.estTokens(m.content) / (m.elapsedMs / 1000)).toFixed(1) + ' tok/s'); }
    if (m.finish_reason === 'length') parts.push('达到长度上限'); if (m.cancelled) parts.push('已停止');
    if (m.schemaWarning) parts.push('结构化校验未通过');
    return parts.length ? '<span class="msg-meta">' + esc(parts.join(' · ')) + '</span>' : '';
  }
  // Some local reasoning models put their entire reply in reasoning_content and
  // never emit a separate content channel. Only when a completed assistant
  // message has no content at all, recover a clearly labelled final section.
  // Keep the analysis as reasoning, move only the answer suffix to content.
  const FINAL_ANSWER_MARKER = /(?:^|\r?\n)[ \t]*(?:(?<em>\*{1,2}|_{1,2})[ \t]*(?:final[ \t]+(?:answer|response|choice)|最终答案|最终回答)[ \t]*(?:\k<em>)?[ \t]*[:：][ \t]*(?:\k<em>)?|(?:final[ \t]+(?:answer|response|choice)|最终答案|最终回答)[ \t]*[:：][ \t]*)/gi;
  function recoverAssistantReply(m) {
    if (!m || m.role !== 'assistant' || m.streaming || m.error || m.cancelled || m.edited) return false;
    if (String(m.content == null ? '' : m.content).trim() || !m.reasoning) return false;
    const raw = String(m.reasoning); FINAL_ANSWER_MARKER.lastIndex = 0; let match, last = null;
    while ((match = FINAL_ANSWER_MARKER.exec(raw))) last = match;
    if (!last) return false;
    const answer = raw.slice(last.index + last[0].length).trim();
    if (!answer) return false;
    const thought = raw.slice(0, last.index).replace(/\s+$/, '');
    m.reasoning = thought; m.content = answer; m.recoveredFromReasoning = true;
    return true;
  }
  AS.recoverAssistantReply = recoverAssistantReply;
  function messageHTML(m, c, idx) {
    if (m.role === 'user') {
      return '<div class="msg user" data-msg="' + m.id + '"><div><div class="bubble">' + esc(m.content) + (m.attachments && m.attachments.length ? '<div class="msg-attachments">' + m.attachments.map(a => '<span class="file-chip' + (a.kind === 'image' ? ' image-chip' : '') + '" title="' + esc(a.kind === 'image' ? a.path : a.name) + '">' + icon(a.kind === 'image' ? 'eye' : 'file', 'sm') + '<span class="name">' + esc(a.name) + '</span></span>').join('') + '</div>' : '') + '</div><div class="msg-tools"><button class="icon-btn" data-act="copy" title="复制消息">' + icon('copy') + '</button><button class="icon-btn" data-act="edit" title="编辑并重新发送">' + icon('edit3') + '</button><button class="icon-btn" data-act="delete" title="删除消息">' + icon('trash') + '</button></div></div></div>';
    }
    const reasoning = m.reasoning ? '<details class="reasoning"' + (state.prefs.reasoningDefaultOpen ? ' open' : '') + '><summary>思考过程</summary><div class="reasoning-body">' + esc(m.reasoning) + '</div></details>' : '';
    const body = state.prefs.view === 'plain' ? esc(m.content) : AS.markdown(m.content);
    return '<div class="msg assistant' + (m.error ? ' error' : '') + (state.prefs.bubble ? ' mode-bubble' : '') + '" data-msg="' + m.id + '"><div class="avatar">' + icon(m.error ? 'alert' : 'cube') + '</div><div class="body">' + reasoning + '<div class="md">' + (m.error ? '<strong>生成失败</strong>' + (m.errorMessage ? '<div class="msg-error-detail">' + esc(m.errorMessage) + '</div>' + (m.content ? '<div class="msg-partial">' + esc(m.content) + '</div>' : '') : (m.content ? '<br>' + esc(m.content) : '')) : body) + (!m.content && !m.reasoning && m.streaming ? '<span class="stream-caret"></span>' : '') + '</div>' +
      (m.schemaWarning ? '<div class="p-hint bad" style="margin-top:6px">' + icon('alert', 'sm') + ' 结构化输出校验：' + esc(m.schemaWarning) + '</div>' : '') +
      '<div class="msg-tools">' + '<button class="icon-btn" data-act="branch" title="从此处分支">' + icon('branch') + '</button>' + '<button class="icon-btn" data-act="copy" title="复制">' + icon('copy') + '</button>' + '<button class="icon-btn" data-act="edit" title="编辑">' + icon('edit3') + '</button>' + '<button class="icon-btn" data-act="delete" title="删除">' + icon('trash') + '</button>' + genInfo(m) + '</div></div></div>';
  }
  function visibleMessages(c) {
    if (!c || !Array.isArray(c.messages)) return [];
    return pendingUserEdit && pendingUserEdit.convId === c.id ? c.messages.slice(0, pendingUserEdit.index) : c.messages;
  }
  function renderMessages() {
    const c = AS.current(), box = $('#messages'); if (!box) return;
    const list = visibleMessages(c);
    if (!c || !list.length) { box.classList.add('empty'); box.innerHTML = ''; return; }
    let recovered = false;
    list.forEach(m => { if (recoverAssistantReply(m)) recovered = true; });
    if (recovered) AS.save();
    box.classList.remove('empty');
    box.innerHTML = list.map((m, i) => messageHTML(m, c, i)).join('');
    box.querySelectorAll('.msg').forEach(el => { const m = list.find(x => x.id === el.dataset.msg); if (!m) return; el.querySelectorAll('[data-act]').forEach(b => b.onclick = () => messageAction(b.dataset.act, m, c, el)); });
    if (window.AilaRefChat && typeof window.AilaRefChat.decorateMessages === 'function') window.AilaRefChat.decorateMessages();
  }
  function findMsg(id) { const c = AS.current(); return c ? c.messages.find(m => m.id === id) : null; }
  AS.beginEditMessage = function (m, c) {
    if (!m || m.role !== 'user' || state.generating) return false;
    c = c || AS.current(); if (!c || !Array.isArray(c.messages)) return false;
    const index = c.messages.findIndex(x => x.id === m.id); if (index < 0) return false;
    if (pendingUserEdit) AS.cancelEditMessage({ render: false, save: false, focus: false });
    normalizeDraftFields(c);
    pendingUserEdit = { convId: c.id, index: index, messageId: m.id, draftBefore: c.draft, attachmentsBefore: c.draftAttachments.map(attachmentCopy) };
    c.draft = String(m.content || '');
    c.draftAttachments = mergeAttachments(m.attachments || [], pendingUserEdit.attachmentsBefore);
    AS._draft = state.currentId === c.id ? c.draft : AS._draft;
    if (state.currentId === c.id) {
      syncDraftScope();
      const ta = $('#prompt'); if (ta) { ta.value = c.draft; resizePrompt(ta); }
      renderAttachments(); updateComposer(); renderMessages();
      if (ta) ta.focus();
    }
    AS.save();
    return true;
  };
  AS.cancelEditMessage = function (opts) {
    opts = opts || {};
    const p = pendingUserEdit; if (!p) return false;
    pendingUserEdit = null;
    const c = state.conversations.find(x => x.id === p.convId);
    if (!c) return true;
    normalizeDraftFields(c);
    if (opts.restoreDraft !== false) { c.draft = p.draftBefore; c.draftAttachments = (p.attachmentsBefore || []).map(attachmentCopy); }
    if (state.currentId === c.id) {
      syncDraftScope();
      const ta = $('#prompt'); if (ta) { ta.value = c.draft; resizePrompt(ta); if (opts.focus === true) ta.focus(); }
      renderAttachments(); updateComposer();
      if (opts.render !== false) renderMessages();
    }
    if (opts.save !== false) AS.save();
    return true;
  };
  AS.isEditingMessage = function () { return !!pendingUserEdit; };
  function messageAction(act, m, c, el) {
    if (act === 'copy') { AS.copy(m.content, '已复制消息'); return; }
    if (pendingUserEdit && pendingUserEdit.convId === c.id) AS.cancelEditMessage({ render: false, save: false, focus: false });
    if (act === 'delete') { if (state.generating) return; c.messages = c.messages.filter(x => x.id !== m.id); AS.saveNow(); renderMessages(); return; }
    if (act === 'edit' && m.role === 'user') { AS.beginEditMessage(m, c); return; }
    if (act === 'edit' && m.role === 'assistant' && !m.streaming) {
      const md = el.querySelector('.md'); if (!md || el.querySelector('.ref-msg-editor')) return;
      const area = document.createElement('textarea'); area.className = 'ref-msg-editor'; area.value = m.content; area.setAttribute('aria-label', '编辑助手回复');
      const acts = document.createElement('div'); acts.className = 'ref-edit-actions'; acts.innerHTML = '<button class="btn primary sm" data-save-edit>保存</button><button class="btn sm" data-cancel-edit>取消</button>';
      md.style.display = 'none'; md.insertAdjacentElement('afterend', area); area.insertAdjacentElement('afterend', acts); area.focus();
      const close = function () { area.remove(); acts.remove(); md.style.display = ''; };
      acts.querySelector('[data-save-edit]').onclick = function () { m.content = area.value; m.edited = true; AS.touch(c); AS.saveNow(); renderMessages(); };
      acts.querySelector('[data-cancel-edit]').onclick = function () { close(); };
      area.onkeydown = function (e) { if (e.key === 'Escape') close(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) acts.querySelector('[data-save-edit]').click(); };
    }
    if (act === 'branch' && !state.generating) {
      const end = c.messages.indexOf(m); if (end < 0) return;
      const copy = JSON.parse(JSON.stringify(c.messages.slice(0, end + 1)));
      const nc = { id: AS.uid('c'), title: c.title + ' · 分支', model: AS.conversationModel ? AS.conversationModel(c) : (c.model || ''), createdAt: Date.now(), updatedAt: Date.now(), messages: copy, notes: JSON.parse(JSON.stringify(c.notes || [])) };
      copy.forEach(function (x) { x.id = AS.uid('m'); });
      state.conversations.unshift(nc); state.currentId = nc.id; if (AS.restoreConversationModel) AS.restoreConversationModel(nc); AS.touch(nc); AS.saveNow(); AS.renderSidebar(); AS.renderChat(); AS.toast('已从这里分支新聊天', 'ok');
    }
  }
  function scrollBottom(force) { const box = $('#messages'); if (!box) return; const near = box.scrollHeight - box.scrollTop - box.clientHeight < 140; if (force || near || (state.prefs.autolatch && state.generating)) box.scrollTop = box.scrollHeight; }
  function scrollAssistantTop() { const box = $('#messages'); if (!box) return; const el = box.querySelector('.msg.assistant:last-child .body'); if (el) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 8; }
  AS.scrollBottom = scrollBottom;
  function openChatMenu(btn) {
    const c = AS.current(); const r = btn.getBoundingClientRect();
    const items = [
      { icon: 'edit', label: '重命名会话', onClick: () => AS.renameConversation(c) },
      { icon: 'file', label: '导出为 Markdown', onClick: () => exportConversation('md') },
      { icon: 'code', label: '导出为 JSON', onClick: () => exportConversation('json') },
      '-',
      { icon: 'palette', label: '切换会话样式', sub: state.prefs.bubble ? '当前：气泡' : '当前：块', onClick: () => { state.prefs.bubble = !state.prefs.bubble; AS.saveNow(); AS.applyPrefs(); renderMessages(); } },
      { icon: 'trash', label: '清空所有消息', danger: true, disabled: !c || !c.messages.length || !!state.generating, onClick: async () => { if (await AS.confirm('清空消息', '将删除当前会话的所有消息，此操作不可撤销。', '清空', true)) { c.messages = []; AS.saveNow(); renderMessages(); } } }
    ];
    AS.openMenu(items, r.right, r.bottom + 4, { align: 'right' });
  }
  function exportConversation(kind) {
    const c = AS.current(), list = visibleMessages(c);
    if (!c || !list.length) { AS.toast('当前会话没有可导出的内容', 'warn'); return; }
    const base = (c.title || 'chat').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    if (kind === 'json') {
      AS.copyTextToFile(base + '.json', JSON.stringify({ title: c.title, exportedAt: new Date().toISOString(), messages: list.map(m => {
        const row = { role: m.role, content: m.content, reasoning: m.reasoning, usage: m.usage };
        if (m.error) row.error = true; if (m.errorMessage) row.errorMessage = m.errorMessage; if (m.edited) row.edited = true;
        return row;
      }) }, null, 2));
    } else {
      const rows = list.filter(m => m.role === 'user' || !m.error || (m.errorMessage && m.content)).map(m => {
        const note = m.role === 'assistant' && m.error ? (m.errorMessage ? '_生成中断：' + m.errorMessage + '_\n\n' : '') : '';
        return (m.role === 'user' ? '**User**\n\n' : '**Assistant**\n\n') + note + (m.content || '');
      });
      AS.copyTextToFile(base + '.md', '# ' + c.title + '\n\n' + rows.join('\n\n---\n\n'), 'text/markdown');
    }
    AS.toast('已导出 ' + kind.toUpperCase(), 'ok');
  }
  AS.exportConversation = exportConversation;

  /* ---------- send / stream ---------- */
  function budgetText(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.filter(part => part && part.type === 'text').map(part => String(part.text || '')).join('\n');
  }
  function buildPayload(c) {
    const p = state.params; const msgs = [];
    let system = (p.systemPrompt || '').trim();
    if (p.structuredEnabled && p.structuredSchema.trim()) system += (system ? '\n\n' : '') + 'Respond only with valid JSON that strictly conforms to this JSON Schema:\n' + p.structuredSchema.trim();
    if (system) msgs.push({ role: 'system', content: system });
    const visionOn = !!(AS.visionRuntimeReady && AS.visionRuntimeReady());
    let history = c.messages.filter(m => !m.error && (m.content || (m.attachments && m.attachments.length)) && !m.streaming).map(m => ({ role: m.role, content: m.role === 'user' ? Vision.messageContent(m, visionOn) : m.content }));
    // approximate context truncation
    const budget = Math.max(256, (Number(p.context_length) || 8192) - (p.limitEnabled ? Number(p.max_tokens) || 512 : 0) - 80);
    const tokenTotal = () => history.reduce((n, m) => n + AS.estTokens(budgetText(m.content)) + 4, 0);
    // Token counting and truncation concern the textual portion. Image bytes are never sliced or rewritten as text.
    if (p.contextOverflow === 'error' && tokenTotal() > budget) {
      const err = new Error('上下文过长：估算 ' + tokenTotal() + ' tokens，超过可用预算 ' + budget + ' tokens。请缩短当前消息、清理历史，或调整上下文长度/输出限制。');
      err.code = 'context_overflow'; err.estimatedTokens = tokenTotal(); err.budgetTokens = budget;
      throw err;
    }
    if (p.contextOverflow === 'start') { while (history.length > 1 && tokenTotal() > budget) history.shift(); }
    else if (p.contextOverflow === 'middle') { while (history.length > 3 && tokenTotal() > budget) { history.splice(1, 2); } }
    while (tokenTotal() > budget) { const m = history.find(x => x.role !== 'system' && !Array.isArray(x.content)); if (!m) break; const contentTokens = history.reduce((n, x) => n + AS.estTokens(budgetText(x.content)), 0); const allow = Math.max(160, m.content.length - (contentTokens - budget) * 3); if (m.content.length <= 200) { history.splice(history.indexOf(m), 1); continue; } const head = Math.floor(allow * 0.6), tail = allow - head; m.content = m.content.slice(0, head) + '\n\n[…上下文过长，中间内容已截断…]\n\n' + m.content.slice(m.content.length - tail); break; }
    msgs.push(...history);
    // Streaming OpenAI-compatible backends report final token usage only when asked.
    // Without this option llama.cpp/LM Studio finish with usage={} even though usage is available.
    const body = { model: state.activeModel || '', messages: msgs, stream: true, stream_options: { include_usage: true }, temperature: Number(p.temperature), max_tokens: Math.max(1, Math.round(Number(p.max_tokens) || 512)), enable_thinking: !!p.reasoningEnabled };
    if (state.activeInstanceId) body.instance_id = state.activeInstanceId;
    if (p.topPEnabled) body.top_p = Number(p.top_p);
    if (p.topKEnabled) body.top_k = Math.round(Number(p.top_k));
    if (p.repEnabled) body.repetition_penalty = Number(p.repetition_penalty);
    if (p.presenceEnabled) body.presence_penalty = Number(p.presence_penalty);
    if (p.frequencyEnabled) body.frequency_penalty = Number(p.frequency_penalty);
    if (p.minPEnabled) body.min_p = Number(p.min_p);
    if (p.stopStrings.length) body.stop = p.stopStrings.slice(0, 4);
    if (p.reasoningEnabled && p.reasoningMode === 'budget') { body.max_thinking_tokens = Math.max(1, Math.round(Number(p.reasoningBudget) || 2048)); }
    else if (p.reasoningEnabled && ['low', 'medium', 'high'].includes(p.reasoningEffort)) { body.reasoning_effort = p.reasoningEffort; }
    if (!p.limitEnabled) delete body.max_tokens;
    return body;
  }
  AS.sendPrompt = async function (opts = {}) {
    if (state.generating) return;
    const skipUser = !!opts.skipUser;
    let c = AS.current(), ta = $('#prompt');
    if (state.params.structuredEnabled && state.params.structuredSchema.trim()) {
      const err = AS.schemaError(state.params.structuredSchema);
      if (err) { AS._paramsError = err; if (typeof AS.renderParams === 'function') AS.renderParams(); else renderParams(); AS.toast('结构化输出 Schema 无效：' + err, 'error', 4000); return; }
    }
    if (skipUser) {
      if (pendingUserEdit) AS.cancelEditMessage({ render: false, save: false, focus: false });
      if (!c) return;
    } else if (!ta || (!ta.value.trim() && !(AS.attach && AS.attach.length))) return;

    const wasNew = !skipUser && !c;
    const previousCurrentId = state.currentId;
    let draftText = ta ? ta.value : '', attachmentsBefore = [], previousMessages = null, previousTitle = '';
    if (!skipUser) {
      const ownerBefore = liveDraftOwner();
      draftText = ta ? ta.value : ownerDraft(ownerBefore);
      attachmentsBefore = ownerAttachments(ownerBefore).slice();
      if (wasNew) {
        setOwnerDraft(state.ui, ''); state.ui.newChatAttachments = [];
        AS._draft = ''; AS.attach = state.ui.newChatAttachments;
        c = AS.newConversation(draftText.trim());
        normalizeDraftFields(c); c.draft = draftText; c.draftAttachments = attachmentsBefore.slice();
        AS.renderChat(); ta = $('#prompt');
      } else {
        normalizeDraftFields(c); previousMessages = c.messages.slice(); previousTitle = c.title;
        if (pendingUserEdit && pendingUserEdit.convId === c.id) c.messages = c.messages.slice(0, pendingUserEdit.index);
        AS.attach = c.draftAttachments;
      }
    } else { normalizeDraftFields(c); }

    const rollbackSend = function () {
      if (skipUser) return;
      if (wasNew) {
        state.conversations = state.conversations.filter(x => x !== c);
        state.currentId = previousCurrentId;
        state.ui.newChatDraft = draftText; state.ui.newChatAttachments = attachmentsBefore;
        syncDraftScope();
        if (state.view === 'chat') AS.renderChat();
        return;
      }
      c.messages = previousMessages; c.title = previousTitle;
      c.draft = draftText; c.draftAttachments = attachmentsBefore;
      syncDraftScope(); ta = $('#prompt');
      if (ta) { ta.value = draftText; resizePrompt(ta); }
      renderAttachments(); renderMessages(); updateComposer();
    };

    if (!skipUser) {
      const u = { id: AS.uid('m'), role: 'user', content: draftText.trim(), attachments: attachmentsBefore.slice(), ts: Date.now() };
      c.messages.push(u);
      if (c.title === '新聊天') c.title = AS.truncate(u.content || (attachmentsBefore[0] && attachmentsBefore[0].name) || '文件对话', 42);
      c.updatedAt = Date.now();
    }

    if (state.activeModel && AS.rememberConversationModel) AS.rememberConversationModel(state.activeModel, c, state.activeInstanceId);
    let payload;
    try { payload = buildPayload(c); }
    catch (e) {
      rollbackSend();
      AS.toast(e && e.message ? e.message : '构建请求失败，请缩短对话或调整参数', 'error', 5000);
      return;
    }
    if (!skipUser) {
      c.draft = ''; c.draftAttachments = []; AS.attach = c.draftAttachments; AS._draft = '';
      if (!persistChatNow()) { rollbackSend(); return; }
      pendingUserEdit = null;
      ta = $('#prompt'); if (ta) { ta.value = ''; ta.style.height = '27px'; }
      const titleEl = $('#chatTitle'); if (titleEl) titleEl.textContent = c.title;
      renderAttachments(); renderMessages();
    }

    const m = { id: AS.uid('m'), role: 'assistant', content: '', reasoning: '', streaming: true, ts: Date.now(), model: state.activeModel || (AS.engine && (AS.engine.modelId || AS.engine.model)) || '' };
    c.messages.push(m); renderMessages();
    if (state.prefs.scrollTop) scrollAssistantTop();
    const rid = AS.uid('req'); payload.request_id = rid;
    m.debug = { requestId: rid, startedAt: Date.now(), firstDeltaMs: null, deltaChunks: 0, reasoningChunks: 0, contentChunks: 0 };
    const ctrl = new AbortController();
    const g = { abort: ctrl, requestId: rid, convId: c.id, msgId: m.id, cancelled: false };
    state.generating = g;
    updateComposer(); scrollBottom(true);
    const started = performance.now(); let raf = 0;
    const paint = () => {
      if (state.view !== 'chat' || state.currentId !== c.id) return;
      const el = document.querySelector('.msg[data-msg="' + m.id + '"]');
      if (el && !el.classList.contains('error')) {
        const md = el.querySelector('.md');
        if (md) md.innerHTML = (state.prefs.view === 'plain' ? esc(m.content) : AS.markdown(m.content)) + (m.streaming && (m.content || !m.reasoning) ? '<span class="stream-caret"></span>' : '');
        if (window.AilaRefChat && typeof window.AilaRefChat.decorateMessage === 'function') window.AilaRefChat.decorateMessage(m, el);
      }
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); scrollBottom(false); }); };
    try {
      const res = await fetch('/api/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(window.AILA_TOKEN ? { 'X-AILI-Token': window.AILA_TOKEN } : {}) }, body: JSON.stringify(payload), signal: ctrl.signal });
      if (!res.ok) { let msg = '请求失败 (HTTP ' + res.status + ')'; try { const j = await res.json(); msg = (j.error && (j.error.message || j.error.code)) || msg; } catch (_) {} const e = new Error(msg); e.status = res.status; throw e; }
      const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true });
        let nl; while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim(); if (!data || data === '[DONE]') continue; let chunk; try { chunk = JSON.parse(data); } catch (_) { continue; }
          if (chunk.error) { const err = chunk.error; throw new Error(typeof err === 'string' ? err : (err.message || err.code || '生成失败')); }
          const ch = chunk.choices && chunk.choices[0];
          if (ch && ch.delta) {
            const delta = ch.delta, hasContent = !!delta.content, hasReasoning = !!delta.reasoning_content;
            if ((hasContent || hasReasoning) && m.debug.firstDeltaMs == null) m.debug.firstDeltaMs = Math.max(0, performance.now() - started);
            if (hasContent) { m.debug.contentChunks++; if (m.reasoningMs == null && m.reasoningStarted != null) m.reasoningMs = Math.max(0, performance.now() - m.reasoningStarted); m.content += delta.content; }
            if (hasReasoning) { m.debug.reasoningChunks++; if (m.reasoningStarted == null) m.reasoningStarted = performance.now(); m.reasoning += delta.reasoning_content; }
            if (hasContent || hasReasoning) m.debug.deltaChunks++;
            if (hasContent || hasReasoning) schedule();
          }
          if (chunk.cancelled) m.cancelled = true; if (ch && ch.finish_reason) m.finish_reason = ch.finish_reason; if (chunk.usage) m.usage = chunk.usage;
        }
      }
    } catch (e) {
      const aborted = !!(e && e.name === 'AbortError') || g.cancelled || !!(g.abort && g.abort.signal && g.abort.signal.aborted);
      if (aborted) m.cancelled = true;
      else {
        const errorText = e && e.message ? e.message : '生成失败';
        m.error = true;
        if (m.content) m.errorMessage = errorText;
        else { m.content = errorText; if (!(AS.engine && AS.engine.ready)) m.content += '\n请确认本地模型已加载：Server 页面可启动与查看状态。'; }
      }
    }
    if (m.cancelled && !m.content) m.content = '（已停止生成）';
    if (m.reasoning && m.reasoningMs == null) m.reasoningMs = Math.max(0, performance.now() - (m.reasoningStarted != null ? m.reasoningStarted : started));
    m.streaming = false; m.elapsedMs = performance.now() - started;
    if (m.debug) { m.debug.finishedAt = Date.now(); m.debug.elapsedMs = m.elapsedMs; }
    recoverAssistantReply(m);
    if (state.generating === g) state.generating = null;
    if (state.params.structuredEnabled && state.params.structuredSchema.trim() && m.content && !m.error && !m.cancelled) { const errs = AS.validateJson(m.content, state.params.structuredSchema); if (errs.length) m.schemaWarning = errs.slice(0, 2).join('；'); else m.schemaWarning = ''; }
    c.updatedAt = Date.now(); persistChatNow();
    if (state.currentId === c.id) { renderMessages(); updateComposer(); scrollBottom(false); }
    AS.refreshLogs && AS.refreshLogs();
  };
  AS.stopGeneration = async function () {
    const g = state.generating; if (!g) return;
    g.cancelled = true;
    setTimeout(() => { try { g.abort.abort(); } catch (_) {} }, 180);
    try { await AS.api('/api/chat/cancel', { method: 'POST', body: { request_id: g.requestId } }); } catch (_) {}
  };

  /* ---------- parameter panel ---------- */
  function num(val, attrs = '', cls = 'p-num') { return '<input type="number" class="' + cls + '" ' + attrs + ' value="' + esc(val) + '">'; }
  function slider(key, min, max, step) { return '<input type="range" class="p-slider" data-range="' + key + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + esc(state.params[key]) + '">'; }
  function renderParams() {
    const box = $('#chatParams'); if (!box) return; const p = state.params, c = AS.current(), dirty = AS.isDirty(), active = AS.activePreset();
    const notesOpen = state.ui.notesOpen;
    const schemaErr = AS._paramsError != null ? AS._paramsError : '';
    const reasoningOpen = p.reasoningEnabled;
    box.innerHTML =
      '<div class="panel-tabs"><button class="panel-tab' + (state.ui.paramsTab !== 'wrench' ? ' active' : '') + '" data-ptab="sliders" title="模型参数">' + icon('sliders') + '</button><button class="panel-tab' + (state.ui.paramsTab === 'wrench' ? ' active' : '') + '" data-ptab="wrench" title="推理与提示">' + icon('wrench') + '</button></div>' +
      '<div class="panel-title">模型参数</div>' +
      '<div class="preset-box"><div class="preset-line"><button class="preset-select" id="presetSelect">' + icon('cube') + '<span class="name">' + esc(active ? active.name : '自定义参数') + '</span>' + icon('chevrondown', 'sm') + '</button></div>' +
      '<div class="preset-actions">' + (dirty ? '<span class="dirty-dot">未保存的更改</span>' : '<span></span>') + '<button class="btn ghost xs" id="discardParams"' + (dirty ? '' : ' disabled') + '>放弃未保存的更改</button><button class="btn outline xs" id="saveParams"' + (dirty ? '' : ' disabled') + '>保存</button><button class="icon-xxs" id="presetMore" title="更多预设操作" style="width:22px;height:22px">' + icon('more') + '</button></div></div>' +
      '<div class="p-group no-line"><div class="p-group-title">' + icon('book') + '<span>系统提示</span><span class="grow"></span><button class="icon-xxs" id="toggleSys" title="折叠 / 展开">' + icon(state.ui.sysCollapsed ? 'chevronright' : 'chevrondown') + '</button></div>' +
      (state.ui.sysCollapsed ? '' : '<textarea class="p-textarea" id="sysPrompt" placeholder="例如：始终输出中文" spellcheck="false">' + esc(p.systemPrompt) + '</textarea><div class="p-inline-token">' + (p.systemPrompt ? '约 ' + AS.estTokens(p.systemPrompt) + ' tokens' : '未提供') + '</div>') + '</div>' +
      '<div class="p-group"><div class="p-group-title">' + icon('zap') + '<span>思考设置</span></div>' +
      '<div class="p-row"><label class="label"><input type="checkbox" data-pcheck="reasoningEnabled"' + (reasoningOpen ? ' checked' : '') + '><b>思考预算</b></label>' +
      '<select class="app-select" data-pfield="reasoningMode" style="height:25px;font-size:11px;padding-left:7px"' + (reasoningOpen ? '' : ' disabled') + '><option value="unrestricted"' + (p.reasoningMode === 'unrestricted' ? ' selected' : '') + '>不限制</option><option value="budget"' + (p.reasoningMode === 'budget' ? ' selected' : '') + '>限制预算</option></select></div>' +
      (reasoningOpen && p.reasoningMode === 'budget' ? '<div class="p-row"><span class="label">最大思考 tokens</span>' + num(p.reasoningBudget, 'data-pnum="reasoningBudget" min="1" max="65536" style="width:78px"') + '</div>' : '') +
      (reasoningOpen && p.reasoningMode !== 'budget' ? '<div class="p-row"><span class="label">思考强度</span><select class="app-select" data-pfield="reasoningEffort" style="height:25px;font-size:11px;padding-left:7px"><option value="low"' + (p.reasoningEffort === 'low' ? ' selected' : '') + '>低</option><option value="medium"' + (p.reasoningEffort === 'medium' ? ' selected' : '') + '>中</option><option value="high"' + (p.reasoningEffort === 'high' ? ' selected' : '') + '>高</option></select></div>' : '') +
      '<div class="p-hint">开启后向引擎请求思考输出（enable_thinking）；部分模型模板会忽略该选项。</div></div>' +
      '<div class="p-group"><div class="p-group-title">' + icon('sliders') + '<span>设置</span></div>' +
      rowRange('temperature', '温度', 0, 2, 0.01) +
      '<div class="p-row"><label class="label"><input type="checkbox" data-pcheck="limitEnabled"' + (p.limitEnabled ? ' checked' : '') + '>限制响应长度</label>' + (p.limitEnabled ? num(p.max_tokens, 'data-pnum="max_tokens" min="1" max="262144" style="width:78px"') : '<span class="muted small">无限制</span>') + '</div>' +
      '<div class="p-row"><span class="label">上下文溢出</span><select class="app-select" data-pfield="contextOverflow" style="height:25px;font-size:11px"><option value="middle"' + (p.contextOverflow === 'middle' ? ' selected' : '') + '>截断中间</option><option value="start"' + (p.contextOverflow === 'start' ? ' selected' : '') + '>丢弃最早消息</option><option value="error"' + (p.contextOverflow === 'error' ? ' selected' : '') + '>报错</option></select></div>' +
      '<div style="margin:7px 0 3px;font-size:11.5px;color:var(--text-2)">停止字符串</div><div class="p-tags" id="stopTags">' + p.stopStrings.map((s, i) => '<span class="tag-chip"><span>' + esc(s) + '</span><button data-rm-stop="' + i + '" aria-label="移除">' + icon('x', 'sm') + '</button></span>').join('') + '<input id="stopInput" placeholder="输入后回车" aria-label="添加停止字符串"></div>' +
      '<div class="p-hint">最多 4 个。收到停止字符串时引擎结束生成。</div>' +
      '<div class="p-row" style="margin-top:6px"><span class="label">上下文长度</span>' + num(p.context_length, 'data-pnum="context_length" min="32" max="1048576" style="width:78px"') + '</div>' +
      '<div class="p-row"><span class="label">CPU 线程</span>' + num(p.cpuThreads, 'data-pnum="cpuThreads" min="0" max="18" style="width:58px"') + '</div>' +
      '<div class="p-hint">上下文长度与 CPU 线程在保存后，随下次受管引擎启动生效。</div></div>' +
      '<div class="p-group' + (state.prefs.developerMode ? '' : ' dev-only') + '"><div class="p-group-title">' + icon('tool') + '<span>采样</span><span class="grow"></span>' + (state.prefs.developerMode ? '' : '<span class="badge outline">开发者</span>') + '</div>' +
      (state.prefs.developerMode ?
        checkRange('top_k', 'Top K', 'topKEnabled', 0, 200, 1, '') +
        '<div class="p-row"><label class="label"><input type="checkbox" data-pcheck="repEnabled"' + (p.repEnabled ? ' checked' : '') + '>重复惩罚</label>' + num(p.repetition_penalty, 'data-pnum="repetition_penalty" min="0.1" max="3" step="0.01"') + '</div>' +
        '<div class="p-row"><label class="label"><input type="checkbox" data-pcheck="presenceEnabled"' + (p.presenceEnabled ? ' checked' : '') + '>存在惩罚</label>' + num(p.presence_penalty, 'data-pnum="presence_penalty" min="-2" max="2" step="0.05"' + (p.presenceEnabled ? '' : ' disabled')) + '</div>' +
        '<div class="p-row"><label class="label"><input type="checkbox" data-pcheck="frequencyEnabled"' + (p.frequencyEnabled ? ' checked' : '') + '>频率惩罚</label>' + num(p.frequency_penalty, 'data-pnum="frequency_penalty" min="-2" max="2" step="0.05"' + (p.frequencyEnabled ? '' : ' disabled')) + '</div>' +
        checkRange('top_p', 'Top P', 'topPEnabled', 0, 1, 0.01, '') +
        checkRange('min_p', '最小 P', 'minPEnabled', 0, 1, 0.01, '<div class="p-hint">以 OpenAI 兼容扩展字段 min_p 转发；引擎不支持该字段时可能忽略。</div>')
      : '<div class="p-hint">高级采样选项（Top K、Top P、重复 / 存在 / 频率惩罚、最小 P）已隐藏。在“设置 → 开发者”中开启“开发者模式”后可调整。</div>') +
      '</div>' +
      '<div class="p-group"><div class="p-group-title">' + icon('code') + '<span>结构化输出</span><span class="grow"></span><label class="switch"><input type="checkbox" id="structuredToggle"' + (p.structuredEnabled ? ' checked' : '') + ' aria-label="启用结构化输出"><span></span></label></div>' +
      '<div class="p-hint">通过系统提示约束模型输出 JSON，并在本地按 Schema 校验响应。引擎 0.4.2 接口未声明强制约束解码，因此不保证输出合规。</div>' +
      (p.structuredEnabled ? '<textarea class="p-textarea code' + (schemaErr ? ' invalid' : '') + '" id="schemaInput" placeholder="输入有效的 JSON Schema..." spellcheck="false">' + esc(p.structuredSchema) + '</textarea><div class="p-hint' + (schemaErr ? ' bad' : '') + '" id="schemaHint">' + (schemaErr ? esc(schemaErr) : (p.structuredSchema.trim() ? 'JSON Schema 语法有效（发送前会再次校验）' : '示例：{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"]}')) + '</div>' : '') +
      '</div>' +
      '<div class="p-group"><div class="p-group-title">' + icon('zap') + '<span>投机解码</span><span class="grow"></span><span class="badge green">DFlash 2</span></div>' +
      '<div class="p-hint">受管引擎使用启动参数 <code>--dflash2-model</code> 配置的 DFlash 2 草稿模型，启动时由后端自动启用。</div>' +
      '<div class="p-row"><label class="label"><input type="checkbox" disabled>草稿模型</label><select class="app-select" disabled style="height:25px;font-size:11px;max-width:140px"><option>' + (AS.engine.draftName ? esc(AS.engine.draftName) : '随受管引擎配置') + '</option></select></div>' +
      '<div class="p-hint">投机阈值 / 最小草稿长度由引擎内部决定，此处不提供无效的调节项。</div></div>' +
      '<div class="p-group"><div class="p-group-title">' + icon('file') + '<span>对话笔记</span><span class="grow"></span><span class="badge outline">' + ((c && c.notes.length) || 0) + '</span></div>' +
      (c ? c.notes.map((n, i) => '<div class="note-card"><div class="note-meta"><span>' + AS.esc(new Date(n.createdAt || Date.now()).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })) + '</span><button class="icon-xxs" data-rm-note="' + i + '" title="删除笔记">' + icon('trash') + '</button></div><textarea data-note="' + i + '" placeholder="写下笔记…" rows="2">' + esc(n.text || '') + '</textarea></div>').join('') : '') +
      '<button class="p-note-add" id="addNote">' + icon('plus', 'sm') + ' 添加笔记</button></div>' +
      '<div style="height:8px"></div>';
    bindParams(box);
  }
  function rowRange(key, label, min, max, step) {
    const p = state.params; return '<div class="p-row"><span class="label">' + label + '</span>' + num(p[key], 'data-pnum="' + key + '" min="' + min + '" max="' + max + '" step="' + step + '"') + '</div>' + slider(key, min, max, step);
  }
  function checkRange(key, label, ck, min, max, step, extra) {
    const p = state.params; return '<div class="p-row"><label class="label"><input type="checkbox" data-pcheck="' + ck + '"' + (p[ck] ? ' checked' : '') + '>' + label + '</label>' + num(p[key], 'data-pnum="' + key + '" min="' + min + '" max="' + max + '" step="' + step + '"' + (p[ck] ? '' : ' disabled')) + '</div>' + slider(key, min, max, step) + (extra || '');
  }
  function bindParams(box) {
    box.querySelectorAll('[data-ptab]').forEach(b => b.onclick = () => { state.ui.paramsTab = b.dataset.ptab; renderParams(); });
    $('#presetSelect', box).onclick = (e) => openPresetMenu(e.currentTarget);
    $('#discardParams', box).onclick = () => { const a = AS.activePreset(); state.params = a ? AS.clone(a.params) : { ...AS.DEFAULT_PARAMS, stopStrings: [] }; AS._paramsError = ''; AS.saveNow(); renderParams(); updateComposer(); AS.toast('已放弃未保存的更改', 'info', 1600); };
    $('#saveParams', box).onclick = saveParams;
    $('#presetMore', box).onclick = (e) => presetMoreMenu(e.currentTarget);
    $('#toggleSys', box).onclick = () => { state.ui.sysCollapsed = !state.ui.sysCollapsed; renderParams(); };
    const sys = $('#sysPrompt', box); if (sys) sys.addEventListener('input', () => { state.params.systemPrompt = sys.value; AS.save(); const t = sys.parentElement.querySelector('.p-inline-token'); if (t) t.textContent = sys.value ? '约 ' + AS.estTokens(sys.value) + ' tokens' : '未提供'; refreshDirty(); });
    box.querySelectorAll('[data-pcheck]').forEach(cb => cb.onchange = () => { const k = cb.dataset.pcheck; state.params[k] = cb.checked; AS.saveNow(); renderParams(); updateComposer(); });
    box.querySelectorAll('[data-pfield]').forEach(s => s.onchange = () => { state.params[s.dataset.pfield] = s.value; AS.saveNow(); renderParams(); });
    box.querySelectorAll('[data-pnum]').forEach(inp => { inp.addEventListener('input', () => { const k = inp.dataset.pnum; const v = parseFloat(inp.value); if (isFinite(v)) { state.params[k] = v; const sl = box.querySelector('[data-range="' + k + '"]'); if (sl) sl.value = v; AS.save(); refreshDirty(); AS.updateComposer(); } }); inp.addEventListener('change', () => { const k = inp.dataset.pnum; let v = parseFloat(inp.value); if (!isFinite(v)) { inp.value = state.params[k]; return; } const min = +inp.min, max = +inp.max; v = Math.min(max, Math.max(min, v)); if (['max_tokens', 'top_k', 'reasoningBudget', 'context_length'].includes(k)) v = Math.round(v); state.params[k] = v; inp.value = v; const sl = box.querySelector('[data-range="' + k + '"]'); if (sl) sl.value = v; AS.saveNow(); updateComposer(); }); });
    box.querySelectorAll('[data-range]').forEach(sl => sl.addEventListener('input', () => { const k = sl.dataset.range; state.params[k] = parseFloat(sl.value); const inp = box.querySelector('[data-pnum="' + k + '"]'); if (inp) inp.value = sl.value; AS.save(); refreshDirty(); AS.updateComposer(); }));
    const si = $('#stopInput', box); if (si) { si.onkeydown = e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); const v = si.value.trim(); if (!v) return; if (state.params.stopStrings.includes(v)) { AS.toast('该停止字符串已存在', 'warn'); return; } if (state.params.stopStrings.length >= 4) { AS.toast('最多添加 4 个停止字符串', 'warn'); return; } state.params.stopStrings.push(v); AS.saveNow(); renderParams(); const ni = $('#stopInput'); if (ni) ni.focus(); } else if (e.key === 'Backspace' && !si.value && state.params.stopStrings.length) { state.params.stopStrings.pop(); AS.saveNow(); renderParams(); const ni = $('#stopInput'); if (ni) ni.focus(); } }; }
    box.querySelectorAll('[data-rm-stop]').forEach(b => b.onclick = () => { state.params.stopStrings.splice(+b.dataset.rmStop, 1); AS.saveNow(); renderParams(); });
    const st = $('#structuredToggle', box); if (st) st.onchange = () => { state.params.structuredEnabled = st.checked; AS._paramsError = ''; AS.saveNow(); renderParams(); };
    const sc = $('#schemaInput', box); if (sc) { sc.addEventListener('input', AS.debounce(() => { state.params.structuredSchema = sc.value; AS.save(); const err = sc.value.trim() ? AS.schemaError(sc.value) : ''; AS._paramsError = err; sc.classList.toggle('invalid', !!err); const hint = $('#schemaHint'); if (hint) { hint.textContent = err || (sc.value.trim() ? 'JSON Schema 语法有效（发送前会再次校验）' : 'Enter a valid JSON schema...'); } refreshDirty(); }, 200)); sc.addEventListener('blur', () => { const err = sc.value.trim() ? AS.schemaError(sc.value) : ''; AS._paramsError = err; sc.classList.toggle('invalid', !!err); const hint = $('#schemaHint'); if (hint) { hint.className = 'p-hint' + (err ? ' bad' : ''); hint.textContent = err || (sc.value.trim() ? 'JSON Schema 语法有效（发送前会再次校验）' : 'Enter a valid JSON schema...'); } }); }
    const an = $('#addNote', box); if (an) an.onclick = () => { const c = AS.current(); if (!c) { AS.toast('先开始一个会话来添加笔记', 'info'); return; } c.notes.push({ id: AS.uid('n'), text: '', createdAt: Date.now() }); AS.saveNow(); renderParams(); const ns = box.querySelectorAll('[data-note]'); const last = ns[ns.length - 1]; if (last) last.focus(); };
    box.querySelectorAll('[data-note]').forEach(ta => { ta.addEventListener('input', AS.debounce(() => { const c = AS.current(); if (!c) return; const n = c.notes[+ta.dataset.note]; if (n) { n.text = ta.value; AS.save(); } }, 200)); ta.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') ta.blur(); }); });
    box.querySelectorAll('[data-rm-note]').forEach(b => b.onclick = () => { const c = AS.current(); if (!c) return; c.notes.splice(+b.dataset.rmNote, 1); AS.saveNow(); renderParams(); });
  }
  function refreshDirty() {
    const box = $('#chatParams'); if (!box) return; const dirty = AS.isDirty();
    const save = $('#saveParams', box), disc = $('#discardParams', box), actions = box.querySelector('.preset-actions'); if (save) save.disabled = !dirty; if (disc) disc.disabled = !dirty;
    const dot = actions && actions.querySelector('.dirty-dot'); if (dot && !dirty) dot.outerHTML = '<span></span>'; else if (!dot && dirty && actions) actions.insertAdjacentHTML('afterbegin', '<span class="dirty-dot">未保存的更改</span>');
  }
  async function saveParams() {
    const p = state.params; if (p.structuredEnabled && p.structuredSchema.trim()) { const err = AS.schemaError(p.structuredSchema); if (err) { AS._paramsError = err; renderParams(); AS.toast('先修正 JSON Schema：' + err, 'error'); return; } }
    const active = AS.activePreset();
    if (active) { active.params = AS.clone(p); AS.saveNow(); } else { const n = { id: AS.uid('p'), name: '自定义预设', params: AS.clone(p) }; state.presets.push(n); state.activePresetId = n.id; AS.saveNow(); }
    renderParams(); AS.toast('参数已保存到预设', 'ok', 1600);
    try {
      await AS.api('/api/settings', { method: 'PUT', body: { temperature: p.temperature, top_p: p.top_p, max_tokens: p.max_tokens, presence_penalty: p.presence_penalty, frequency_penalty: p.frequency_penalty, top_k: p.top_k, repetition_penalty: p.repetition_penalty, min_p: p.min_p, context_length: Math.round(p.context_length), cpu_threads: Math.round(p.cpuThreads) } });
      AS.toast('已同步到本地服务；上下文长度与 CPU 线程将在下次加载模型时生效', 'info', 3500);
    } catch (e) { AS.toast('仅保存到本地预设，同步服务设置失败：' + e.message, 'warn', 4200); }
  }
  function openPresetMenu(btn) {
    const r = btn.getBoundingClientRect();
    const items = [{ icon: 'plus', label: '新建预设', sub: '用当前参数创建新预设', onClick: () => createPreset() }, { icon: 'upload', label: '导入预设', sub: '从 JSON 文件导入', onClick: () => { AS._importMode = 'preset'; $('#importInput').click(); } }, '-'];
    state.presets.forEach(pr => items.push({ label: pr.name, selected: pr.id === state.activePresetId, right: pr.builtin ? '内置' : '', onClick: () => choosePreset(pr.id) }));
    items.push('-'); items.push({ icon: 'x', label: '清除选择', sub: '保留当前参数，解除与预设的关联', onClick: () => { state.activePresetId = ''; AS.saveNow(); renderParams(); AS.toast('已清除预设选择，当前参数作为自定义值保留', 'info', 2200); } });
    AS.openMenu(items, r.left, r.bottom + 4, { minWidth: 300, flip: false });
  }
  async function choosePreset(id) {
    if (id === state.activePresetId) return;
    if (AS.isDirty() && state.prefs.confirmPreset) { const ok = await AS.confirm('切换预设', '当前参数有未保存的更改，切换预设会放弃这些更改。', '放弃并切换'); if (!ok) return; }
    state.activePresetId = id; state.params = AS.clone(AS.activePreset().params); AS._paramsError = ''; AS.saveNow(); renderParams(); updateComposer();
  }
  function createPreset() {
    AS.openModal('<div class="modal-header"><h2>新建预设</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div><div class="modal-body"><div class="form-field"><label for="newPresetName">预设名称</label><input class="app-input" id="newPresetName" placeholder="例如：创意写作" maxlength="60" autofocus></div><p class="set-desc">将使用当前模型参数作为新预设的内容。</p></div><div class="modal-footer"><button class="btn" data-x>取消</button><button class="btn primary" id="createPresetOk">创建预设</button></div>', { cls: 'small' });
    $$('#modalRoot [data-x]').forEach(b => b.onclick = () => AS.closeModal());
    const ok = () => { const name = $('#newPresetName').value.trim(); if (!name) { $('#newPresetName').classList.add('invalid'); return; } const pr = { id: AS.uid('p'), name, params: AS.clone(state.params) }; state.presets.push(pr); state.activePresetId = pr.id; AS.saveNow(); AS.closeModal(); renderParams(); AS.toast('已创建预设 “' + name + '”', 'ok'); };
    $('#createPresetOk').onclick = ok; $('#newPresetName').onkeydown = e => { if (e.key === 'Enter') ok(); };
  }
  function presetMoreMenu(btn) {
    const r = btn.getBoundingClientRect(), active = AS.activePreset();
    const items = [
      { icon: 'file', label: '导出当前预设为 JSON', disabled: !active, onClick: () => { AS.copyTextToFile(active.name.replace(/[\\/:*?"<>|]/g, '_') + '.aila-preset.json', JSON.stringify({ format: 'aila-preset', version: 1, preset: active }, null, 2)); AS.toast('已导出预设', 'ok'); } },
      { icon: 'copy', label: '复制当前预设', disabled: !active, onClick: () => { const name = prompt('新预设名称', active.name + ' 副本'); if (name && name.trim()) { const pr = { id: AS.uid('p'), name: name.trim(), params: AS.clone(active.params) }; state.presets.push(pr); state.activePresetId = pr.id; AS.saveNow(); renderParams(); } } },
      { icon: 'edit', label: '重命名当前预设', disabled: !active || active.builtin, onClick: () => { const name = prompt('预设名称', active.name); if (name && name.trim()) { active.name = name.trim(); AS.saveNow(); renderParams(); } } },
      '-',
      { icon: 'trash', label: '删除当前预设', danger: true, disabled: !active || active.builtin, onClick: async () => { if (await AS.confirm('删除预设', '将删除预设 “' + active.name + '”。当前参数保持不变。', '删除', true)) { state.presets = state.presets.filter(p => p.id !== active.id); state.activePresetId = ''; AS.saveNow(); renderParams(); } } }
    ];
    AS.openMenu(items, r.left, r.bottom + 4, { align: 'right', minWidth: 230 });
  }
  function sanitizeImportedPresetParams(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const defaults = AS.DEFAULT_PARAMS || {}, out = {};
    const enums = { contextOverflow: ['middle', 'start', 'error'], reasoningMode: ['unrestricted', 'budget'], reasoningEffort: ['low', 'medium', 'high'] };
    Object.keys(defaults).forEach(function (k) {
      const dv = defaults[k], v = raw[k];
      if (Array.isArray(dv)) {
        if (k === 'stopStrings') out[k] = Array.isArray(v) && v.every(function (x) { return typeof x === 'string'; }) ? v.filter(function (x) { return x.length > 0; }).slice(0, 4) : dv.slice();
        else out[k] = dv.slice();
      } else if (typeof dv === 'boolean') out[k] = typeof v === 'boolean' ? v : dv;
      else if (typeof dv === 'number') {
        const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
        out[k] = Number.isFinite(n) ? n : dv;
      } else if (typeof dv === 'string') out[k] = typeof v === 'string' ? v : dv;
      else out[k] = dv;
      if (enums[k] && enums[k].indexOf(out[k]) < 0) out[k] = dv;
    });
    // Preserve unknown legacy fields, but never treat reserved prototype names as data.
    Object.keys(raw).forEach(function (k) { if (!(k in out) && k !== '__proto__' && k !== 'prototype' && k !== 'constructor') out[k] = raw[k]; });
    if (typeof AS.normalizeParamValues === 'function') AS.normalizeParamValues(out);
    return out;
  }
  AS.importPresetFile = async function (file) {
    try {
      const data = JSON.parse(await file.text());
      const list = Array.isArray(data) ? data : (data && data.preset ? [data.preset] : (data && data.params ? [data] : []));
      const added = [];
      for (const pr of list) {
        if (!pr || typeof pr !== 'object' || typeof pr.params !== 'object' || pr.params === null) continue;
        const params = sanitizeImportedPresetParams(pr.params); if (!params) continue;
        const rawName = typeof pr.name === 'string' && pr.name.trim() ? pr.name.trim() : '导入的预设';
        const preset = { id: AS.uid('p'), name: AS.truncate(rawName, 60), params: params };
        if (state.prefs.presetLoadConfigs === true && AS.PresetLoadConfig) {
          const config = AS.PresetLoadConfig.sanitize(pr.loadConfig);
          if (config) preset.loadConfig = config;
        }
        state.presets.push(preset); added.push(preset);
      }
      if (!added.length) throw new Error('文件中没有有效的预设参数');
      if (AS.saveNow() === false) { state.presets = state.presets.filter(function (p) { return added.indexOf(p) < 0; }); AS.toast('导入失败：本地存储空间不足，已撤销本次导入', 'error', 3600); return; }
      AS.toast('已导入 ' + added.length + ' 个预设', 'ok');
      if (typeof AS.renderParams === 'function') AS.renderParams(); else renderParams();
    } catch (e) { AS.toast('导入预设失败：' + e.message, 'error', 3600); }
  };

  AS.renameConversation = function (c) {
    if (!c) return;
    AS.openModal('<div class="modal-header"><h2>重命名会话</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div><div class="modal-body"><div class="form-field"><label>会话标题</label><input class="app-input" id="renameConv" maxlength="80" autofocus></div></div><div class="modal-footer"><button class="btn" data-x>取消</button><button class="btn primary" id="renameOk">保存</button></div>', { cls: 'small' });
    $$('#modalRoot [data-x]').forEach(b => b.onclick = () => AS.closeModal()); const inp = $('#renameConv'); inp.value = c.title;
    const ok = () => { c.title = inp.value.trim() || c.title; AS.touch(c); AS.closeModal(); AS.renderSidebar && AS.renderSidebar(); const t = $('#chatTitle'); if (t) t.textContent = c.title; };
    $('#renameOk').onclick = ok; inp.onkeydown = e => { if (e.key === 'Enter') ok(); }; setTimeout(() => { inp.focus(); inp.select(); }, 30);
  };
  AS.bindChatGlobal = function () {
    const fi = $('#fileInput'); if (fi) { fi.accept = '.txt,.md,.markdown,.json,.jsonl,.csv,.tsv,.xml,.yaml,.yml,.js,.mjs,.ts,.py,.css,.html,.htm,.log,.ini,.toml,.sql,.svg,.png,.jpg,.jpeg,.webp,.gif,.bmp,text/*,application/json,image/png,image/jpeg,image/webp,image/gif,image/bmp'; fi.onchange = async () => { const files = Array.from(fi.files || []); fi.value = ''; for (const f of files) await AS.addAttachment(f); }; }
    const ii = $('#importInput'); if (ii) ii.onchange = async () => { const f = ii.files && ii.files[0]; ii.value = ''; if (!f) return; await AS.importPresetFile(f); };
    window.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey && e.key.toLowerCase() === 'f')) { /* reserved */ } });
  };
})();
