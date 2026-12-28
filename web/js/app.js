/* Aila Studio · application shell, sidebar, engine polling and shortcuts */
(function () {
  'use strict';
  const AS = window.AS, state = AS.state, $ = AS.$, $$ = AS.$$, icon = AS.icon, esc = AS.esc;
  AS.version = '0.1.1';
  AS.logs = []; AS._logLast = 0;
  AS.engine = { ready: false, state: 'unknown', status: null, config: {}, models: [], instances: [], modelsStale: false, modelId: '', draftName: '', error: '', managed: false };
  AS.server = { base_url: 'http://127.0.0.1:' + (location.port || '8134') };
  let engineRefreshSeq = 0, latestEngineRefresh = null, modelFetchSeq = 0;
  state.view = ['chat', 'server', 'library', 'discover'].includes(state.ui.view) ? state.ui.view : 'chat';
  state.ui.view = state.view;
  // The top-level Service page is the operational Loaded Models view. Developer Docs
  // overview is reachable from its sidebar but is not the default / legacy landing state.
  state.serverPage = (!state.serverPage || state.serverPage === 'developer-overview' || state.serverPage === 'overview') ? 'local' : state.serverPage;
  state.ui.serverPage = state.serverPage;
  // Legacy persisted mirror; model availability is owned by AS.engine.models.
  delete state.models;

  /* ---------- shell ---------- */
  AS.showView = function (view) {
    if (!['chat', 'server', 'library', 'discover'].includes(view)) view = 'chat';
    if (view === 'server' && AS.engine && Array.isArray(AS.engine.instances) && AS.engine.instances.length && (state.serverPage === 'overview' || state.ui.serverPage === 'overview')) { state.serverPage = 'local'; state.ui.serverPage = 'local'; }
    state.view = view; state.ui.view = view; AS.save();
    document.body.dataset.view = view;
    $$('#topTabs .tab').forEach(t => t.classList.toggle('active', t.dataset.view === view));
    const db = $('#discoverBtn'); if (db) db.classList.toggle('is-active', view === 'discover');
    const renderer = { server: 'renderServer', library: 'renderLibrary', discover: 'renderDiscover' }[view];
    if (renderer && typeof AS[renderer] !== 'function' && window.AilaDeferredReady && !deferredInstalled) {
      const fallback = (error) => {
        if (error) console.error('Aila Studio deferred view failed:', error);
        if (state.view === view) AS.showView('chat');
        if (AS.toast) AS.toast('界面扩展载入失败，已返回聊天。', 'warn', 4000);
      };
      return window.AilaDeferredReady.then(() => {
        if (typeof AS[renderer] === 'function') return AS.showView(view);
        fallback(new Error('deferred renderer missing: ' + renderer));
      }).catch(fallback);
    }
    if (view === 'chat') { AS.renderChat(); AS.renderSidebar(); }
    else if (view === 'server') { AS.renderServer(); AS.renderSidebar(); }
    else if (view === 'library') { if (!AS.lib.loaded) AS.fetchLibrary(); else AS.renderLibrary(); }
    else if (view === 'discover') AS.renderDiscover();
  };
  AS.toggleSidebar = function () { state.ui.sidebarHidden = !state.ui.sidebarHidden; document.body.classList.toggle('sidebar-hidden', !!state.ui.sidebarHidden); AS.save(); };
  AS.setRightSidebar = function (open, opts) {
    // The shell owns one persistent right dock across Chat / Server / Library.
    if (AS.shell && typeof AS.shell.setRightDockOpen === 'function') return AS.shell.setRightDockOpen(open);
    if (state.view !== 'chat') { if (!open && state.ui.paramsOpen) { state.ui.paramsOpen = false; AS.saveNow(); } return false; }
    open = !!open;
    if (!!state.ui.paramsOpen === open) return open;
    const panel = $('#modelParamsPanel'), trigger = $('#rightSidebarToggle');
    const focusedInside = !!(panel && panel.contains(document.activeElement));
    const triggerHadFocus = document.activeElement === trigger;
    state.ui.paramsOpen = open; AS.saveNow();
    AS.renderChat();
    if (!open && (focusedInside || triggerHadFocus) && trigger && trigger.isConnected) { try { trigger.focus({ preventScroll: true }); } catch (_) {} }
    return open;
  };
  AS.toggleRightSidebar = function () { return AS.setRightSidebar(AS.shell && AS.shell.isRightDockOpen ? !AS.shell.isRightDockOpen() : !state.ui.paramsOpen); };

  /* ---------- sidebar ---------- */
  AS.focusSidebarSearch = function () { const i = $('#sideSearch'); if (i) { i.focus(); i.select(); } };
  AS.renderSidebar = function () {
    const sb = $('#sidebar'); if (!sb) return;
    const q = (state.ui.chatSearch || '').trim().toLowerCase();
    const byTime = (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
    const conversations = state.conversations.slice().sort(byTime);
    const expanded = state.ui.expandedFolders || [];
    let rows = '';
    const convRow = (c, nested) => '<div class="conv-row' + (state.currentId === c.id ? ' active' : '') + (nested ? ' nested' : '') + '" data-cid="' + esc(c.id) + '" draggable="true" title="' + esc(c.title) + '"><span class="conv-title">' + esc(c.title || '新聊天') + '</span>' + (state.generating && state.generating.convId === c.id ? '<span class="gen-mark" title="生成中">●</span>' : '') + '<button class="conv-more" data-conv-more="' + esc(c.id) + '" title="会话操作" aria-label="会话操作">' + icon('more', 'sm') + '</button></div>';
    if (q) {
      const hits = conversations.filter(c => (c.title || '').toLowerCase().includes(q) || c.messages.some(m => (m.content || '').toLowerCase().includes(q)));
      rows = '<div class="side-section-label">搜索结果 · ' + hits.length + '</div><div class="side-list">' + (hits.length ? hits.map(c => convRow(c, false)).join('') : '<div class="side-empty">没有匹配的聊天</div>') + '</div>';
    } else {
      const foldersHTML = state.folders.map(f => {
        const kids = conversations.filter(c => c.folderId === f.id); const open = expanded.includes(f.id);
        return '<div class="conv-row folder" data-folder-row="' + esc(f.id) + '" data-folder-drop="' + esc(f.id) + '"><span class="folder-caret" data-folder-toggle="' + esc(f.id) + '">' + icon(open ? 'chevrondown' : 'chevronright', 'sm') + '</span><span data-folder-toggle="' + esc(f.id) + '" style="display:flex;align-items:center;flex:1;gap:6px;min-width:0">' + icon(open ? 'folder' : 'folder') + '<span class="conv-title">' + esc(f.name) + '</span></span><span class="folder-count">' + kids.length + '</span><button class="conv-more" data-folder-more="' + esc(f.id) + '" title="文件夹操作" style="opacity:.75">' + icon('more', 'sm') + '</button></div>' + (open ? kids.map(c => convRow(c, true)).join('') : '');
      }).join('');
      const loose = conversations.filter(c => !c.folderId);
      rows = '<div class="side-section-label">文件夹</div>' + (foldersHTML || '<div class="side-empty" style="padding:6px 12px 8px;text-align:left">用 + 文件夹按钮整理会话，或将聊天拖入文件夹。</div>') + '<div class="side-section-label">聊天</div><div class="side-list">' + (loose.length ? loose.map(c => convRow(c, false)).join('') : (conversations.length ? '<div class="side-empty">所有聊天都已整理到文件夹中。</div>' : '<div class="side-empty">还没有聊天。<br>点击上方的“新建聊天”开始。</div>')) + '</div>';
    }
    sb.innerHTML = '<div class="side-head"><div class="side-title">聊天</div><div class="side-actions"><button class="icon-btn" id="sbNewFolder" title="新建文件夹" aria-label="新建文件夹">' + icon('folderplus', 'sm') + '</button><button class="icon-btn" id="sbNewChat" title="新建聊天 (Ctrl+N)" aria-label="新建聊天">' + icon('plus', 'sm') + '</button></div></div>' +
      '<div class="side-search' + (state.ui.chatSearch ? ' has-value' : '') + '">' + icon('search') + '<input id="sideSearch" placeholder="搜索聊天..." value="' + esc(state.ui.chatSearch || '') + '" aria-label="搜索聊天"><button class="clear-search" id="clearSideSearch" aria-label="清除搜索">' + icon('x', 'sm') + '</button></div>' +
      '<button class="side-command" id="sideNew"><span class="icon">' + icon('edit3', 'sm') + '</span><span>新建聊天</span><span class="cmd-plus">Ctrl N</span></button>' + rows +
      '<div class="side-foot"><span id="sideSys" class="muted small">本地服务连接中…</span><button class="icon-btn" id="sideSettings" title="设置 (Ctrl+,)" aria-label="设置">' + icon('settings', 'sm') + '</button></div>';
    paintSideStats(); bindSidebar(sb);
  };
  function paintSideStats() {
    const el = $('#sideSys'); if (!el) return; const sys = AS.settings && AS.settings.sys;
    if (!sys) { el.textContent = AS.server && AS.server.ok ? 'CPU — · RAM —' : '本地服务连接中…'; return; }
    const used = Math.max(0, (sys.memory_total || 0) - (sys.memory_available || 0)); el.textContent = 'CPU ' + (sys.cpu_usage != null ? Math.round(sys.cpu_usage) + '%' : '—') + ' · RAM ' + AS.bytes(used) + ' / ' + AS.bytes(sys.memory_total || 0); el.title = (sys.cpu_name || '') + '\n' + (sys.gpu_name || '');
  }
  AS.newChat = function () { if (state.view !== 'chat' && state.ui.paramsOpen === undefined) state.ui.paramsOpen = false; AS.newConversation(); AS._draft = ''; AS.saveNow(); AS.showView('chat'); const ta = $('#prompt'); if (ta) ta.focus(); };
  function openConv(c) { state.currentId = c.id; if (AS.restoreConversationModel) AS.restoreConversationModel(c); AS._draft = ''; AS.saveNow(); AS.renderSidebar(); AS.showView('chat'); const ta = $('#prompt'); if (ta && !window.matchMedia('(max-width: 860px)').matches) ta.focus(); }
  function openConvMenu(c, btn) {
    const r = btn.getBoundingClientRect();
    AS.openMenu([
      { icon: 'edit3', label: '重命名', onClick: () => AS.renameConversation(c) },
      { icon: 'copy', label: '复制聊天', onClick: () => { const nc = AS.clone(c); nc.id = AS.uid('c'); nc.title = c.title + ' (副本)'; nc.createdAt = Date.now(); nc.updatedAt = Date.now(); state.conversations.unshift(nc); AS.saveNow(); AS.renderSidebar(); AS.toast('已复制聊天', 'ok'); } },
      { icon: 'folder', label: c.folderId ? '移动到其他文件夹…' : '移动到文件夹…', onClick: () => moveConvModal(c) },
      '-', { icon: 'trash', label: '删除聊天', danger: true, onClick: async () => { if (!await AS.confirm('删除聊天', '将删除「' + c.title + '」及其全部消息。此操作不可撤销。', '删除', true)) return; if (state.generating && state.generating.convId === c.id) { try { await AS.api('/api/chat/cancel', { method: 'POST', body: { request_id: state.generating.requestId } }); } catch (_) {} try { state.generating.abort.abort(); } catch (_) {} state.generating = null; } state.conversations = state.conversations.filter(x => x.id !== c.id); if (state.currentId === c.id) { state.currentId = state.conversations[0] ? state.conversations[0].id : null; AS._draft = ''; } AS.saveNow(); AS.renderSidebar(); if (state.view === 'chat') AS.renderChat(); AS.toast('已删除聊天', 'ok'); } }
    ], Math.min(r.right - 200, innerWidth - 230), r.bottom + 4, { minWidth: 200, flip: true });
  }
  function moveConvModal(c) {
    AS.openModal('<div class="modal-header"><h2>移动到文件夹</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div><div class="modal-body"><div class="form-field"><label>选择文件夹</label><select class="app-select" id="moveFolderSel"><option value="">（无文件夹）</option>' + state.folders.map(f => '<option value="' + esc(f.id) + '"' + (c.folderId === f.id ? ' selected' : '') + '>' + esc(f.name) + '</option>').join('') + '</select></div><p class="set-desc">还没有文件夹？先在侧栏点击文件夹 + 按钮创建。</p></div><div class="modal-footer"><button class="btn outline" data-x>取消</button><button class="btn primary" id="moveFolderOk">移动</button></div>', { cls: 'small' });
    $$('#modalRoot [data-x]').forEach(b => b.onclick = () => AS.closeModal());
    $('#moveFolderOk').onclick = () => { const v = $('#moveFolderSel').value; c.folderId = v || null; if (v && !(state.ui.expandedFolders || []).includes(v)) (state.ui.expandedFolders = state.ui.expandedFolders || []).push(v); AS.touch(c); AS.saveNow(); AS.closeModal(); AS.renderSidebar(); AS.toast('已移动聊天', 'ok'); };
  }
  AS.newFolderModal = function (existing) {
    AS.openModal('<div class="modal-header"><h2>' + (existing ? '重命名文件夹' : '新建文件夹') + '</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div><div class="modal-body"><div class="form-field"><label>文件夹名称</label><input class="app-input" id="folderName" maxlength="60" placeholder="例如：代码助手" value="' + esc(existing ? existing.name : '') + '"></div></div><div class="modal-footer"><button class="btn outline" data-x>取消</button><button class="btn primary" id="folderOk">' + (existing ? '保存' : '创建') + '</button></div>', { cls: 'small' });
    $$('#modalRoot [data-x]').forEach(b => b.onclick = () => AS.closeModal());
    const inp = $('#folderName'), ok = $('#folderOk'); const run = () => { const name = inp.value.trim(); if (!name) { inp.classList.add('invalid'); inp.focus(); return; } if (existing) existing.name = name; else { const f = { id: AS.uid('f'), name, createdAt: Date.now() }; state.folders.push(f); (state.ui.expandedFolders = state.ui.expandedFolders || []).push(f.id); } AS.saveNow(); AS.closeModal(); AS.renderSidebar(); AS.toast(existing ? '已重命名文件夹' : '已创建文件夹', 'ok'); };
    ok.onclick = run; inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); run(); } }; setTimeout(() => { inp.focus(); inp.select(); }, 30);
  };
  function bindSidebar(sb) {
    $('#sbNewChat', sb).onclick = AS.newChat; $('#sideNew', sb).onclick = AS.newChat;
    $('#sbNewFolder', sb).onclick = () => AS.newFolderModal(); $('#sideSettings', sb).onclick = () => AS.openSettings('general');
    const inp = $('#sideSearch', sb);
    inp.addEventListener('input', () => { state.ui.chatSearch = inp.value; AS.save(); AS.renderSidebar(); const ni = $('#sideSearch'); if (ni) { ni.focus(); try { ni.setSelectionRange(ni.value.length, ni.value.length); } catch (_) {} } });
    inp.addEventListener('keydown', e => { if (e.key === 'Escape') { state.ui.chatSearch = ''; AS.save(); AS.renderSidebar(); } });
    $('#clearSideSearch', sb).onclick = () => { state.ui.chatSearch = ''; AS.save(); AS.renderSidebar(); AS.focusSidebarSearch(); };
    $$('[data-conv-more]', sb).forEach(b => b.onclick = e => { e.stopPropagation(); const c = state.conversations.find(x => x.id === b.dataset.convMore); if (c) openConvMenu(c, b); });
    $$('[data-cid]', sb).forEach(row => {
      const c = state.conversations.find(x => x.id === row.dataset.cid); if (!c) return;
      row.onclick = e => { if (e.target.closest('[data-conv-more]')) return; openConv(c); };
      row.ondblclick = e => { if (e.target.closest('[data-conv-more]')) return; AS.renameConversation(c); };
      row.ondragstart = e => { AS._dragCid = c.id; try { e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'move'; } catch (_) {} };
      row.ondragend = () => { AS._dragCid = null; $$('.drop-target', sb).forEach(x => x.classList.remove('drop-target')); };
    });
    $$('[data-folder-toggle]', sb).forEach(el => el.onclick = e => { e.stopPropagation(); const id = el.dataset.folderToggle; const ex = state.ui.expandedFolders || (state.ui.expandedFolders = []); const i = ex.indexOf(id); if (i >= 0) ex.splice(i, 1); else ex.push(id); AS.save(); AS.renderSidebar(); });
    $$('[data-folder-more]', sb).forEach(b => b.onclick = e => { e.stopPropagation(); const f = state.folders.find(x => x.id === b.dataset.folderMore); if (!f) return; const r = b.getBoundingClientRect(); AS.openMenu([{ icon: 'plus', label: '在此文件夹新建聊天', onClick: () => { const c = AS.newConversation(); c.folderId = f.id; if (!(state.ui.expandedFolders || []).includes(f.id)) (state.ui.expandedFolders = state.ui.expandedFolders || []).push(f.id); AS.saveNow(); AS.showView('chat'); } }, { icon: 'edit3', label: '重命名', onClick: () => AS.newFolderModal(f) }, '-', { icon: 'trash', label: '删除文件夹', danger: true, onClick: async () => { if (!await AS.confirm('删除文件夹', '将删除文件夹「' + f.name + '」。其中的聊天会保留并移回 Chats。', '删除', true)) return; state.folders = state.folders.filter(x => x.id !== f.id); state.conversations.forEach(c => { if (c.folderId === f.id) c.folderId = null; }); state.ui.expandedFolders = (state.ui.expandedFolders || []).filter(x => x !== f.id); AS.saveNow(); AS.renderSidebar(); } }], r.right - 200, r.bottom + 4, { minWidth: 190, flip: true }); });
    $$('[data-folder-drop]', sb).forEach(row => { row.ondragover = e => { if (!AS._dragCid) return; e.preventDefault(); row.classList.add('drop-target'); }; row.ondragleave = () => row.classList.remove('drop-target'); row.ondrop = e => { e.preventDefault(); row.classList.remove('drop-target'); const c = state.conversations.find(x => x.id === AS._dragCid); const fid = row.dataset.folderDrop; if (!c) return; c.folderId = fid; if (!(state.ui.expandedFolders || []).includes(fid)) (state.ui.expandedFolders = state.ui.expandedFolders || []).push(fid); AS.touch(c); AS.saveNow(); AS.renderSidebar(); AS.toast('已移入文件夹', 'ok', 1400); }; });
  }

  /* ---------- engine / model picker ---------- */
  function sameModels(a, b) {
    return a.length === b.length && a.every((m, i) => m.id === b[i].id && m.name === b[i].name && m.owned_by === b[i].owned_by && m.configured === b[i].configured);
  }
  function pickerPaint() {
    const btn = $('#modelPicker'), name = $('#pickerName'); if (!btn || !name) return; const e = AS.engine;
    const instances = Array.isArray(e.instances) ? e.instances : [];
    const pending = state.activeModel ? instances.find(i => i && (i.model_id || i.id) === state.activeModel && (i.state === 'loading' || i.status === 'loading' || i.loading === true)) : null;
    // Measured worker residency drives a determinate bar. Before the first
    // successful calibration (or outside Windows) the bar is explicitly
    // indeterminate: activity is visible, but no numerical percent is implied.
    const wholeLoading = !e.ready && e.state === 'loading';
    const loading = !!pending || wholeLoading;
    const progress = loading ? AS.modelRuntime.progressView((pending || (wholeLoading ? (e.status || {}) : null) || {}).progress) : null;
    btn.classList.toggle('ready', !!e.ready); btn.classList.toggle('loading', loading); btn.classList.toggle('error', !!(e.status && !e.ready && e.state === 'error') || (!loading && !!e.error));
    let bar = btn.querySelector(':scope > .picker-progress');
    if (!bar) { bar = document.createElement('span'); bar.id = 'pickerProgress'; bar.className = 'picker-progress'; bar.appendChild(document.createElement('i')); btn.appendChild(bar); }
    const showBar = !!(loading && progress);
    bar.hidden = !showBar; bar.classList.toggle('is-indeterminate', !!loading && !progress.hasValue);
    if (showBar) {
      bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', '模型加载进度'); bar.setAttribute('aria-valuetext', progress.ariaText || progress.label);
      if (progress.hasValue) { bar.setAttribute('aria-valuemin', String(progress.ariaMin)); bar.setAttribute('aria-valuemax', String(progress.ariaMax)); bar.setAttribute('aria-valuenow', String(progress.ariaNow)); bar.firstElementChild.style.width = progress.percent + '%'; }
      else { bar.removeAttribute('aria-valuemin'); bar.removeAttribute('aria-valuemax'); bar.removeAttribute('aria-valuenow'); bar.firstElementChild.style.width = ''; }
    } else {
      bar.removeAttribute('role'); bar.removeAttribute('aria-label'); bar.removeAttribute('aria-valuemin'); bar.removeAttribute('aria-valuemax'); bar.removeAttribute('aria-valuenow'); bar.removeAttribute('aria-valuetext'); bar.firstElementChild.style.width = '0%';
    }
    btn.setAttribute('aria-busy', loading ? 'true' : 'false'); btn.title = loading ? ('正在加载 ' + (state.activeModel || e.modelId || '模型') + ' · ' + (progress ? progress.label : '正在初始化')) : ((e.state === 'error' && e.error) ? String(e.error) : '选择要加载的模型 (Ctrl+L)');
    let label;
    if (e.ready) {
      // A just-requested model stays selected while loading; show that real target
      // instead of an older ready model so the picker label matches chat routing.
      if (pending) { label = state.activeModel + '（加载中…）'; name.title = state.activeModel + ' 正在加载，完成后即可对话'; }
      else {
        const models = Array.isArray(e.models) ? e.models : [];
        const activeReady = !!state.activeModel && models.some(m => m.id === state.activeModel);
        const id = activeReady ? state.activeModel : (!state.activeModel && e.modelId && models.some(m => m.id === e.modelId) ? e.modelId : '');
        if (id) { label = id; name.title = id + ' · 已加载' + (e.modelsStale ? '（刷新模型清单时出错，显示上次结果）' : ''); }
        else if (state.activeModel) { label = '选择要加载的模型 (Ctrl + L)'; name.title = '此对话上次使用的 ' + state.activeModel + ' 尚未加载；可在输入框上方重新加载，其他已加载模型会保留'; }
        else if (e.modelsStale) { label = '模型清单不可用'; name.title = '引擎已就绪，但模型清单刷新失败'; }
        else { label = '未发现可用模型'; name.title = '引擎已就绪，但可用模型清单为空'; }
      }
    }
    else if (wholeLoading) { label = e.modelId ? e.modelId + '（加载中…）' : '模型加载中…'; name.title = '模型正在加载，进度显示在胶囊内'; }
    else if (!e.status && !e.error) { label = '正在检测本地服务…'; name.title = ''; }
    else if (e.error) { label = '模型加载失败 · 点击重新加载'; name.title = e.error; }
    else { label = '选择要加载的模型 (Ctrl + L)'; name.title = '选择本地模型；加载前不会占用显存'; }
    const short = label.length > 44 ? label.slice(0, 43) + '…' : label; name.textContent = short;
  }
  // Conversation switches can change which model is active without changing engine readiness.
  AS.paintModelPicker = pickerPaint;
  AS.fetchModels = async function (expectedRefresh) {
    const seq = ++modelFetchSeq;
    const isCurrent = () => seq === modelFetchSeq && (expectedRefresh == null || expectedRefresh === engineRefreshSeq);
    let r;
    try { r = await AS.api('/api/models'); }
    catch (e) { if (!isCurrent()) return null; AS.engine.modelsStale = true; pickerPaint(); return null; }
    if (!isCurrent()) return null;
    const raw = Array.isArray(r && r.data) ? r.data : Array.isArray(r && r.models) ? r.models : null;
    if (!raw) { AS.engine.modelsStale = true; pickerPaint(); return null; }
    const list = raw.filter(m => m && m.id).map(m => ({ id: m.id, name: m.name || m.id, owned_by: m.owned_by || m.ownedBy || '', configured: !!m.configured, context_length: Number(m.context_length) || 0, max_sessions: Number(m.max_sessions) || 0, port: Number(m.port) || 0 }));
    const e = AS.engine, changed = !sameModels(Array.isArray(e.models) ? e.models : [], list);
    let selected = false;
    if (changed) e.models = list;
    e.modelsStale = false;
    if (e.ready) {
      // /api/models lists ready models only. Keep a just-requested selection while its
      // own instance is still loading; otherwise this refresh would silently send the
      // next chat back to the first resident model. Failed/stopped models are not kept.
      const pendingActive = !!state.activeModel && Array.isArray(e.instances) && e.instances.some(i => (i.model_id || i.id) === state.activeModel && (i.state === 'loading' || i.status === 'loading' || i.loading === true));
      // A conversation remembers its own model even while it is stopped. Do not
      // discard that intentional selection just because a different model is resident.
      const rememberedActive = !!state.activeModel && typeof AS.conversationModel === 'function' && AS.conversationModel(AS.current()) === state.activeModel;
      if (!list.length) {
        if (state.activeModel && !pendingActive && !rememberedActive) { state.activeModel = ''; selected = true; }
      } else if (!state.activeModel || (!list.some(m => m.id === state.activeModel) && !pendingActive && !rememberedActive)) {
        const pref = (e.config || {}).model_id;
        const next = list.some(m => m.id === e.modelId) ? e.modelId : (list.some(m => m.id === pref) ? pref : list[0].id);
        if (state.activeModel !== next) { state.activeModel = next; selected = true; }
      }
    }
    if (changed || selected) AS.save();
    pickerPaint();
    return list;
  };
  AS.refreshEngine = function (force) {
    const token = ++engineRefreshSeq;
    const task = (async function () {
      const settleStale = () => latestEngineRefresh && latestEngineRefresh !== task ? latestEngineRefresh.catch(() => {}) : undefined;
      let st;
      try { st = await AS.api('/api/engine/status'); }
      catch (e) {
        if (token !== engineRefreshSeq) return settleStale();
        AS.engine.error = '本地后端未响应'; AS.engine.ready = false; AS.engine.state = 'error'; AS.engine.status = null; state.est = false;
        pickerPaint(); if (AS.updateComposer) AS.updateComposer(); return;
      }
      if (token !== engineRefreshSeq) return settleStale();
      const e = AS.engine; const wasReady = e.ready, wasState = e.state, hadStatus = !!e.status;
      const prevInstanceSig = e._instanceSig || '';
      e.status = st; e.ready = !!st.ready; e.state = st.state || (st.ready ? 'ready' : 'stopped'); e.error = st.error || (st.state === 'error' ? (st.message || '引擎启动失败，请查看服务日志') : ''); e.managed = !!st.managed; e.instances = Array.isArray(st.instances) ? st.instances.filter(function (i) { return i && (i.model_id || i.id); }) : []; e.modelId = st.model_id || st.model || st.model_name || e.modelId || (e.config || {}).model_id || '';
      if (state.activeInstanceId && !e.instances.some(function (i) { return i.instance_id === state.activeInstanceId && ['ready', 'loading'].includes(AS.modelRuntime.phaseOf(i)); })) state.activeInstanceId = '';
      // /api/models only describes currently ready upstream models. Without a ready
      // engine an old inventory makes ejected/resident rows look ghost-loaded and
      // unclickable in the picker. Invalidate any older model request as well.
      if (!e.ready) { modelFetchSeq++; e.models = []; e.modelsStale = false; }
      const instanceSig = JSON.stringify(e.instances.map(function (i) { return [i.instance_id || '', i.model_id || i.id, i.generation, i.state, i.ready, i.stop_kind, i.reason, i.progress, i.pid, i.port]; }));
      e._instanceSig = instanceSig; e.revision = st.revision || 0;
      if (!AS.lib.loaded && !AS.lib.loading) AS.fetchLibrary();
      const cfgModel = AS.lib.models.find(m => m.configured); if (cfgModel) { e.modelId = (e.config || {}).model_id || e.modelId || cfgModel.name; }
      state.est = !!e.ready;
      const changed = force || wasReady !== e.ready || wasState !== e.state || hadStatus !== !!e.status || prevInstanceSig !== instanceSig;
      if (e.ready) await AS.fetchModels(token);
      if (token !== engineRefreshSeq) return settleStale();
      pickerPaint(); if (AS.updateComposer) AS.updateComposer();
      if (changed) {
        if (state.view === 'server' && state.serverPage === 'overview' && $('#main')) AS.renderServer();
        if ($('#settingsBody') && ['runtime', 'hardware'].includes(AS.settings.page)) AS.paintSettings();
        if (state.view === 'library' && AS.lib.loaded) AS.renderLibrary();
      }
    })();
    latestEngineRefresh = task;
    return task;
  };
  AS.openModelMenu = function () {
    const btn = $('#modelPicker'); if (!btn) return; const r = btn.getBoundingClientRect(); const e = AS.engine;
    let items = [];
    if (!e.ready) { items.push({ title: e.state === 'loading' ? '模型正在加载' : '本地模型未加载' }); items.push({ icon: 'info', label: e.state === 'loading' ? '引擎正在初始化，稍候将自动刷新状态' : '当前没有可供对话的已加载模型', disabled: true }); items.push('-'); items.push({ icon: 'server', label: '查看本地服务状态', onClick: () => AS.showView('server') }); if (e.managed) items.push({ icon: 'play', label: '加载模型…', onClick: () => AS.openLoadModal() }); else items.push({ icon: 'play', label: '加载说明…', onClick: () => AS.openLoadModal() }); }
    else {
      items.push({ title: '已加载的模型' });
      if (!e.models.length) items.push({ icon: 'info', label: e.modelsStale ? '模型清单刷新失败，请稍后重试' : '未发现可用模型', disabled: true });
      else e.models.forEach(m => { const id = m.id; const sel = state.activeModel === id; items.push({ icon: 'cube', label: id, sub: m.owned_by ? 'Aila Engine · ' + m.owned_by : '已加载', selected: sel, right: sel ? '当前' : undefined, onClick: () => { if (AS.rememberConversationModel) AS.rememberConversationModel(id); else state.activeModel = id; AS.saveNow(); pickerPaint(); AS.toast('当前对话模型：' + id, 'ok', 1800); } }); });
      items.push('-'); items.push({ icon: 'sliders', label: '模型参数…', onClick: () => { state.ui.paramsOpen = true; AS.saveNow(); AS.showView('chat'); } }); items.push({ icon: 'server', label: '本地服务…', onClick: () => AS.showView('server') });
    }
    AS.openMenu(items, Math.min(r.left, innerWidth - 380), r.bottom + 6, { minWidth: Math.max(340, r.width), flip: true });
  };

  /* ---------- refresh loops ---------- */
  AS.refreshLogs = async function () {
    try {
      let r = await AS.api('/api/server/logs?after=' + (AS._logLast || 0));
      if ((r.latest || 0) < (AS._logLast || 0)) { AS.logs = []; AS._logLast = 0; r = await AS.api('/api/server/logs?after=0'); }
      if (Array.isArray(r.logs) && r.logs.length) { const seen = new Set(AS.logs.map(l => l.id)); r.logs.forEach(l => { if (!seen.has(l.id)) AS.logs.push(l); }); AS.logs.sort((a, b) => a.id - b.id); if (AS.logs.length > 400) AS.logs = AS.logs.slice(-400); }
      AS._logLast = Math.max(AS._logLast || 0, r.latest || 0); AS.paintLogs();
    } catch (_) { /* keep last logs */ }
  };
  AS.refreshSystem = async function () { try { AS.settings.sys = await AS.api('/api/system'); AS.settings.sysError = ''; } catch (e) { AS.settings.sysError = e.message || '系统信息不可用'; } paintSideStats(); };

  /* ---------- native borderless window ---------- */
  function initWindowChrome() {
    const bridge = window.chrome && window.chrome.webview;
    const preview = new URLSearchParams(location.search).get('shell-preview') === '1';
    if (!bridge && !preview) return;
    document.documentElement.classList.add('native-shell');
    if (!bridge) return;
    const min = $('#winMinBtn'), max = $('#winMaxBtn'), close = $('#winCloseBtn');
    const setMaximized = (value) => {
      const on = !!value;
      document.documentElement.classList.toggle('is-maximized', on);
      if (max) { max.title = on ? '还原' : '最大化'; max.setAttribute('aria-label', on ? '还原窗口' : '最大化'); }
    };
    bridge.addEventListener('message', (event) => {
      const d = event.data; if (d && d.type === 'aila:window-state') setMaximized(d.maximized);
    });
    if (min) min.addEventListener('click', () => bridge.postMessage('aila:window:minimize'));
    if (max) max.addEventListener('click', () => bridge.postMessage('aila:window:toggle-maximize'));
    if (close) close.addEventListener('click', () => bridge.postMessage('aila:window:close'));
    bridge.postMessage('aila:window:ready');
  }
  initWindowChrome();
  function notifyNativeInteractive() {
    try { const bridge = window.chrome && window.chrome.webview; if (bridge && window.top === window.self) bridge.postMessage('aila:app:interactive:' + ((window.AilaStartup && window.AilaStartup.interactiveAt) || Math.round(performance.now() * 10) / 10)); } catch (_) {}
  }
  function notifyNativeFailure() {
    try { const bridge = window.chrome && window.chrome.webview; if (bridge && window.top === window.self) bridge.postMessage('aila:app:failed'); } catch (_) {}
  }

  /* ---------- progressive secondary features ---------- */
  // Basic chat is complete in aila.boot.js. Settings and other views live in a
  // separate versioned file so parsing them never delays the first input.
  let deferredLoading = null, deferredInstalled = false;
  function loadDeferredFeatures() {
    if (deferredLoading) return deferredLoading;
    deferredLoading = new Promise((resolve, reject) => {
      const meta = document.querySelector('meta[name="aila-deferred-bundle"]');
      const src = meta && meta.content;
      if (!src) { reject(new Error('deferred bundle is not configured')); return; }
      const script = document.createElement('script');
      script.src = src; script.async = true; script.dataset.ailaDeferred = 'js';
      script.onload = () => {
        try {
          if (typeof AS.installSettingsWrappers === 'function') AS.installSettingsWrappers();
          if (typeof AS.refreshUpdatePill === 'function') AS.refreshUpdatePill();
          if (typeof AS.renderParams === 'function') AS.renderParams();
          if (typeof AS.renderSidebar === 'function') AS.renderSidebar();
          deferredInstalled = true;
          resolve();
        } catch (error) { reject(error); }
      };
      script.onerror = () => reject(new Error('deferred startup bundle failed to load'));
      document.head.appendChild(script);
    });
    window.AilaDeferredReady = deferredLoading;
    deferredLoading.catch(error => console.error('Aila Studio deferred features failed:', error));
    return deferredLoading;
  }
  // Calls made during the tiny async-load window run as soon as their module is ready.
  function deferredStub(name) {
    return function () {
      const args = arguments;
      const impl = AS[name];
      if (typeof impl === 'function' && !impl.__ailaDeferredStub) return impl.apply(AS, args);
      return window.AilaDeferredReady
        .then(() => {
          const ready = AS[name];
          if (typeof ready !== 'function' || ready.__ailaDeferredStub) throw new Error('Aila Studio ' + name + ' failed to load');
          return ready.apply(AS, args);
        })
        .catch(error => {
          console.error('Aila Studio deferred action failed:', error);
          if (AS.toast) AS.toast('设置模块尚未就绪，请稍后重试。', 'warn', 4000);
        });
    };
  }
  const openSettingsStub = deferredStub('openSettings');
  openSettingsStub.__ailaDeferredStub = true;
  const toggleDownloadsStub = deferredStub('toggleDownloads');
  toggleDownloadsStub.__ailaDeferredStub = true;
  if (typeof AS.openSettings !== 'function') AS.openSettings = openSettingsStub;
  if (typeof AS.toggleDownloads !== 'function') AS.toggleDownloads = toggleDownloadsStub;
  AS.discover = AS.discover || { searched: false };

  /* ---------- boot ---------- */
  async function boot() {
    const splash = window.AilaSplash;
    const startup = window.AilaStartup = { interactiveAt: null, hydratedAt: null };
    try {
    if (splash) splash.say('正在初始化界面…');
    // Start fetching secondary modules now. Only a persisted non-chat view waits for them.
    const deferred = loadDeferredFeatures();
    if (state.view !== 'chat') await deferred;
    AS.engine = { ready: false, state: 'unknown', status: null, config: {}, models: [], instances: [], modelsStale: false, modelId: '', draftName: '', error: '', managed: false };
    AS.applyPrefs(); document.body.classList.toggle('sidebar-hidden', !!state.ui.sidebarHidden);
    $('#sidebarToggle').innerHTML = icon('sidebar'); $('#topUpdateBtn .pill-ico').innerHTML = icon('refresh'); $('#discoverBtn').innerHTML = icon('search'); $('#downloadsBtn').insertAdjacentHTML('afterbegin', icon('download')); $('#modelPicker .picker-chev').innerHTML = icon('chevrondown');
    $$('#topTabs .tab').forEach(t => { t.querySelector('.tab-ico').innerHTML = icon(t.dataset.view === 'chat' ? 'chat' : t.dataset.view === 'server' ? 'server' : 'library'); t.onclick = () => AS.showView(t.dataset.view); });
    $('#sidebarToggle').onclick = AS.toggleSidebar; $('#discoverBtn').onclick = () => { if (state.view === 'discover') AS.showView('chat'); else { AS.discover.searched = false; AS.showView('discover'); } };
    $('#downloadsBtn').onclick = e => { e.stopPropagation(); AS.openSettings.update = AS.openSettings.update; AS.toggleDownloads(); }; $('#topUpdateBtn').onclick = () => AS.openSettings('general'); $('#modelPicker').onclick = AS.openModelMenu;
    AS.bindChatGlobal(); AS.renderSidebar(); AS.showView(state.view);
    if (splash) splash.say('正在同步服务与模型…');
    // Hydration and secondary modules run in parallel, but the launch screen stays
    // until both the visible data and every initially available feature are ready.
    const hydration = (async function () {
      const [version, config, server, update] = await Promise.all([
        AS.api('/api/version').catch(() => null), AS.api('/api/engine/config').catch(() => null),
        AS.api('/api/server/status').catch(() => null), AS.api('/api/update/config').catch(() => null)
      ]);
      if (version && version.version) { AS.version = version.version; $('#versionLabel').textContent = AS.version; document.title = 'Aila Studio ' + AS.version; }
      if (config) AS.engine.config = config;
      if (server) AS.server = server;
      if (update) { AS.settings.update = update; AS.settings.runtime = update; }
      if (typeof AS.refreshUpdatePill === 'function') AS.refreshUpdatePill();
      const jobs = [
        async () => { await AS.refreshEngine(true); },
        async () => { await AS.refreshLogs(); },
        async () => { await AS.refreshSystem(); }
      ];
      await Promise.all(jobs.map(job => Promise.resolve().then(job).catch(error => console.error('Aila Studio background refresh failed:', error))));
      if (AS.engine.managed) { const mcfg = AS.lib.models.find(m => m.configured); AS.engine.modelId = AS.engine.modelId || AS.engine.config.model_id || (mcfg && mcfg.name) || ''; AS.engine.draftName = AS.engine.config.dflash_model_dir ? String(AS.engine.config.dflash_model_dir).replace(/[\\/]+$/, '').split(/[\\/]/).pop() : ''; }
      // One self-scheduling poller: faster only while an instance or command is active.
      let enginePollTimer = null;
      const scheduleEnginePoll = function () {
        clearTimeout(enginePollTimer);
        const active = !!(AS.engine && ((AS.engine.instances || []).some(function (i) { return i && ['loading','stopping'].includes(i.state); })));
        enginePollTimer = setTimeout(async function () {
          if (!document.hidden) { try { await AS.refreshEngine(false); } catch (_) {} }
          scheduleEnginePoll();
        }, active ? 900 : 2800);
      };
      scheduleEnginePoll();
      setInterval(() => { if (!document.hidden && state.view === 'server') AS.refreshLogs(); }, 3200);
      setInterval(() => { if (!document.hidden) AS.refreshSystem(); }, 7000);
      window.addEventListener('focus', () => AS.refreshEngine(false));
      if (state.prefs.startupDownloads) { /* explicit opt-in only; default is off */ AS.toggleDownloads(); }
      startup.hydratedAt = Math.round(performance.now() * 10) / 10;
      try { performance.mark('aila:hydrated'); } catch (_) {}
    })();
    await Promise.all([hydration, deferred]);
    if (splash) splash.say('正在准备界面…');
    // Commit the complete, hydrated view before starting the fade. The timer is a
    // fallback for occluded WebView frames; both paths wait for real readiness above.
    await new Promise(resolve => {
      let released = false;
      const commit = () => { if (released) return; released = true; resolve(); };
      try { requestAnimationFrame(() => requestAnimationFrame(commit)); } catch (_) {}
      setTimeout(commit, 180);
    });
    startup.paintedAt = Math.round(performance.now() * 10) / 10;
    if (splash) splash.dismiss();
    // Keep the native animation in front through the overlay's 180ms fade. This is
    // one-way handoff from the single native animation to a finished application.
    await new Promise(resolve => setTimeout(resolve, 220));
    startup.interactiveAt = Math.round(performance.now() * 10) / 10;
    try { performance.mark('aila:interactive'); } catch (_) {}
    notifyNativeInteractive();
    // Initial paint stays quiet; newChat/openConversation explicitly focus the composer.
    } catch (error) {
      console.error('Aila Studio boot failed:', error);
      if (splash) splash.say('载入未完成，请查看诊断信息');
      // Convert rejected boot work into the existing actionable retry screen; the
      // global handlers only cover script errors and unhandled rejections.
      if (window.AilaBootGuard && !window.AilaBootGuard.failed()) window.AilaBootGuard.fail('boot: ' + ((error && error.message) || error));
      // Do not leave the native animation covering the actionable web error screen.
      notifyNativeFailure();
    }
  }
  document.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return; const k = e.key.toLowerCase(); const modalOpen = !!($('#modalRoot') && $('#modalRoot').children.length);
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '');
    if (k === 'n' && !e.shiftKey) { e.preventDefault(); if (!modalOpen && !typing) AS.newChat(); }
    else if (k === 'b' && !e.shiftKey) { e.preventDefault(); AS.toggleSidebar(); }
    else if (k === 'l' && !e.shiftKey) { e.preventDefault(); if (!modalOpen && !typing) AS.openModelMenu(); }
    else if (k === ',' && !e.shiftKey) { e.preventDefault(); if (!modalOpen) AS.openSettings('general'); }
    else if (k === 'f' && !e.shiftKey) { if (state.view === 'chat' || state.view === 'server') { e.preventDefault(); AS.focusSidebarSearch(); } else if (state.view === 'library') { e.preventDefault(); const i = $('#libSearchInput'); if (i) i.focus(); } }
    else if (k === 'p' && e.shiftKey) { e.preventDefault(); if (!modalOpen && !typing) AS.toggleRightSidebar(); }
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();