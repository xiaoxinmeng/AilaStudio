/* Aila Studio · Library state and shared settings data probes.
   View-specific Server / Discover / Downloads / Settings UI lives in the ref modules
   loaded after this file; keep only exports that those modules or app.js consume. */
(function () {
  'use strict';
  const AS = window.AS, state = AS.state, $ = AS.$, $$ = AS.$$, icon = AS.icon, esc = AS.esc;
  const modelTypeLabel = t => ({ LLM: '语言模型', Embedding: '文本嵌入', Drafter: '草稿模型' }[t] || t);

  /* ======================= LIBRARY DATA ======================= */
  AS.lib = { loading: false, loaded: false, models: [], roots: [], downloads_dir: '', error: '', scanned_at: '' };
  let libraryRefreshQueued = false;
  AS.fetchLibrary = async function (force) {
    if (AS.lib.loading) { if (force) libraryRefreshQueued = true; return; }
    AS.lib.loading = true; AS.lib.error = '';
    if (state.view === 'library') AS.renderLibrary();
    try {
      const r = await AS.api('/api/library');
      AS.lib.models = r.models || []; AS.lib.roots = r.roots || []; AS.lib.downloads_dir = r.downloads_dir || ''; AS.lib.scanned_at = r.scanned_at || ''; AS.lib.loaded = true;
      // Open a fresh Library on a real model, just as the Server opens on its
      // first loaded model. Do not override an explicit or still-valid selection.
      const models = AS.lib.models || [];
      const picked = models.find(x => x.type !== 'Drafter') || models[0];
      if (picked && !models.some(x => x.id === state.ui.libSelected)) { state.ui.libSelected = picked.id; if (AS.save) AS.save(); }
    } catch (e) { AS.lib.error = e.message || '读取模型目录失败'; }
    AS.lib.loading = false;
    if (state.view === 'library') AS.renderLibrary(); else AS.renderSidebar();
    if (libraryRefreshQueued) { libraryRefreshQueued = false; AS.fetchLibrary(); }
  };
  // General's Models Directory editor dispatches this after the backend committed the new root.
  window.addEventListener('aila:models-dir-changed', function () {
    AS.lib.loaded = false; AS.lib.models = []; AS.lib.roots = []; AS.lib.downloads_dir = '';
    AS.fetchLibrary(true);
  });
  AS.openModelDetails = function (m) {
    AS.openModal('<div class="modal-header"><h2>' + esc(m.name) + '</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div><div class="modal-body"><div class="chips" style="margin-bottom:10px"><span class="badge purple">' + esc(modelTypeLabel(m.type)) + '</span><span class="badge outline">' + esc(m.format) + '</span>' + (m.quantization ? '<span class="badge outline">' + esc(m.quantization) + '</span>' : '') + (m.configured ? '<span class="badge green">受管默认模型</span>' : '') + '</div><div class="update-meta"><div><b>目录</b>　' + esc(m.path) + '</div><div><b>架构</b>　' + esc(m.architecture || '未声明') + '</div><div><b>占用大小</b>　' + AS.bytes(m.size_bytes) + '</div><div><b>最大上下文（config 声明）</b>　' + (m.context_max || '未声明') + '</div><div><b>修改时间</b>　' + esc(new Date(m.modified * 1000).toLocaleString('zh-CN')) + '</div></div><h3 style="font-size:12.5px;margin:15px 0 6px">文件（' + (m.files || []).length + '）</h3><div class="file-list">' + (m.files || []).map(f => '<div class="file-row"><span class="fname">' + icon('file', 'sm') + ' ' + esc(f.name) + '</span><span class="fsize">' + AS.bytes(f.size) + '</span></div>').join('') + '</div>' + (m.type !== 'LLM' ? '<p class="set-desc" style="margin-top:10px">此条目被识别为“' + esc(modelTypeLabel(m.type)) + '”，不提供直接加载。</p>' : (!m.configured && m.type === 'LLM' ? '<p class="set-desc" style="margin-top:10px">可在模型选择器中按需加载本地语言模型；已加载的模型会保留，可同时使用多个。</p>' : '')) + '</div><div class="modal-footer"><button class="btn outline" id="copyModelPath">复制目录</button><button class="btn primary" data-x>关闭</button></div>', { cls: 'medium' });
    $$('#modalRoot [data-x]').forEach(b => b.onclick = () => AS.closeModal());
    $('#copyModelPath').onclick = () => AS.copy(m.path, '已复制模型目录');
  };
  AS.useLibraryModel = function (m) {
    if (m.type !== 'LLM') { AS.toast('该条目类型为“' + modelTypeLabel(m.type) + '”，受管引擎仅加载已配置的语言模型', 'info'); return; }
    const engine = AS.engine || {};
    const label = m.name || m.id || '此模型';
    const rv = AS.modelRuntime.view(m.id, engine);
    if (rv.ready) { if (AS.rememberConversationModel) AS.rememberConversationModel(m.id); else state.activeModel = m.id; state.view = 'chat'; AS.saveNow(); AS.showView('chat'); return; }
    if (rv.loading) { AS.toast(label + ' 正在加载：' + rv.progress.label, 'info', 2600); if (AS.showView) AS.showView('server'); return; }
    if (rv.stopping) { AS.toast(label + ' 正在' + (rv.stopKind === 'cancel' ? '取消' : '卸载') + '，不会再次发送停止命令', 'info', 2600); if (AS.showView) AS.showView('server'); return; }
    if (rv.error) { AS.toast(label + ' 当前失败：' + (rv.errorReason || '请在服务页查看原因'), 'warn', 3600); if (AS.showView) AS.showView('server'); return; }
    if (engine.ready && engine.managed === false) { AS.toast('当前推理服务由外部上游引擎提供，未加载本地模型“' + label + '”；请改用受管引擎加载后再对话。', 'warn', 5000); return; }
    if (!rv.absent) return;
    AS.openLoadModal(m);
  };

  /* ======================= SETTINGS DATA ======================= */
  // ref-settings-app keeps this object by reference; ref-settings-system reads these
  // fields. View rendering, update polling and page bindings belong to those modules.
  AS.settings = { page: 'general', update: null, checkResult: null, checking: false, applying: false, message: '', msgType: 'info', sys: null, sysError: '', runtime: null, runtimeError: '', saveMsg: '' };
  AS.loadUpdateConfig = async function () {
    try { AS.settings.update = await AS.api('/api/update/config'); AS.settings.runtime = AS.settings.update; AS.settings.runtimeError = ''; }
    catch (e) { AS.settings.runtimeError = e.message || '读取更新配置失败'; }
    if ($('#settingsBody') && AS.settings.page === 'general') AS.paintSettings();
    if (AS.settings.page === 'runtime') AS.paintSettings();
    AS.refreshUpdatePill && AS.refreshUpdatePill();
  };
  AS.fetchSystem = async function () {
    try { AS.settings.sys = await AS.api('/api/system'); AS.settings.sysError = ''; }
    catch (e) { AS.settings.sysError = (e && e.message) || '无法读取硬件信息'; }
    if ($('#settingsBody') && ['hardware', 'runtime'].includes(AS.settings.page)) AS.paintSettings();
  };
})();
