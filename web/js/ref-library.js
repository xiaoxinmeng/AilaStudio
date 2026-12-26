/* Aila Studio · Library (My Models): one-column model navigation, real scan state, no mascot. */
(function () {
  'use strict';
  const AS = window.AS;
  if (!AS) return;
  const state = AS.state, $ = AS.$, $$ = AS.$$, icon = AS.icon, esc = AS.esc;

  const TYPE_LABEL = { LLM: '语言模型', Embedding: '文本嵌入', Drafter: '草稿模型', Decision: '决策模型' };
  const CATS = [
    { id: 'all', label: 'View All' },
    { id: 'LLM', label: 'LLMs' },
    { id: 'Embedding', label: 'Text Embedding' },
    { id: 'Decision', label: 'Decision Models' },
    { id: 'Drafter', label: 'Drafters' }
  ];

  const typeLabel = t => TYPE_LABEL[t] || t || '模型';
  const glyphFor = m => m.type === 'Drafter' ? 'zap' : m.type === 'Embedding' ? 'file' : m.type === 'Decision' ? 'branch' : 'cube';

  /* The model inspector is the right-hand sidebar on Library, not a modal substitute. */
  let infoOverlayKey = null, searchTimer = 0;
  function cancelSearchTimer() { if (searchTimer) { clearTimeout(searchTimer); searchTimer = 0; } }
  const infoOpen = () => AS.shell && typeof AS.shell.isRightDockOpen === 'function' ? AS.shell.isRightDockOpen() : state.ui.libInfoOpen !== false;
  const infoOverlayMq = window.matchMedia('(max-width:1000px)');
  const infoFocusable = aside => [...aside.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])')].filter(el => el.getClientRects().length && !el.closest('[inert]'));
  function detachInfoOverlay() { if (infoOverlayKey) { document.removeEventListener('keydown', infoOverlayKey, true); infoOverlayKey = null; } }
  function wireInfoOverlay(open) {
    detachInfoOverlay();
    if (!open || !infoOverlayMq.matches) return;
    infoOverlayKey = e => {
      const aside = $('#libInfoAside'); if (!aside || !aside.isConnected) return;
      // A modal opened from the inspector is the top layer while it exists.
      if ($('#modalRoot').firstElementChild) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); toggleInfoAside(); return; }
      if (e.key !== 'Tab') return;
      const items = infoFocusable(aside); if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1], active = document.activeElement;
      if (e.shiftKey && (active === first || !aside.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !aside.contains(active))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', infoOverlayKey, true);
  }
  function syncInfoToggle(open) {
    const b = $('#libInfoToggle'); if (!b) return;
    b.setAttribute('aria-expanded', String(open)); b.title = open ? '收起右侧栏' : '展开右侧栏'; b.setAttribute('aria-label', b.title);
  }
  function toggleInfoAside() {
    const open = infoOpen(), nextOpen = !open, trigger = $('#libInfoToggle'), aside = $('#libInfoAside');
    const hadFocus = !!(aside && aside.contains(document.activeElement)), triggerHadFocus = document.activeElement === trigger;
    if (AS.shell && typeof AS.shell.setRightDockOpen === 'function') AS.shell.setRightDockOpen(nextOpen);
    syncInfoToggle(nextOpen); wireInfoOverlay(nextOpen && !!aside);
    if (AS.shell && AS.shell.placeRightDockToggle) AS.shell.placeRightDockToggle();
    const next = $('#libInfoToggle');
    if (nextOpen) {
      if (infoOverlayMq.matches) { const inside = ($('#libInfoDismiss')) || infoFocusable($('#libInfoAside'))[0]; if (inside) inside.focus({ preventScroll: true }); else if (next) next.focus({ preventScroll: true }); }
      else if (next) next.focus({ preventScroll: true });
    } else if ((hadFocus || triggerHadFocus) && next) { try { next.focus({ preventScroll: true }); } catch (_) {} }
  }
  function infoAsideHTML(m, open) {
    const MP = AS.modelPanel;
    let inner;
    if (!m) {
      inner = MP.head(null, { dismiss: true, fallbackTitle: 'Model Details', glyph: 'info', className: 'li-head' }) + '<div class="li-empty">' + icon('info') + '<h3>选择一个模型</h3><p>点击模型卡片，在这里查看架构、量化、上下文与文件详情。</p></div>';
    } else {
      const tab = MP.tabFor('lib', m);
      inner = MP.head(m, { dismiss: true }) + MP.actions(m, 'library') + MP.tabsHTML('lib', m, tab) + MP.pane('lib', m, tab);
    }
    return '<aside id="libInfoAside" class="lib-aside' + (open ? '' : ' is-collapsed') + '" aria-label="模型信息"' + (open ? '' : ' inert aria-hidden="true"') + '><div class="li-surface">' + inner + '</div></aside>';
  }

  infoOverlayMq.addEventListener('change', () => wireInfoOverlay(infoOpen() && !!$('#libInfoAside')));
  AS.renderLibrary = function () {
    cancelSearchTimer();
    const main = $('#main');
    if (!main) return;
    const lib = AS.lib;
    const rawQuery = String(state.ui.libSearch || '');
    const q = rawQuery.trim().toLowerCase();
    const hasDecision = lib.models.some(m => m.type === 'Decision');
    let filter = state.ui.libFilter || 'all';
    if (filter === 'Decision' && !hasDecision) filter = 'all';
    if (!CATS.some(c => c.id === filter)) filter = 'all';
    const showFilenames = state.prefs.showFilenames !== false;
    const weightFile = m => {
      const files = Array.isArray(m.files) ? m.files : [];
      const weight = files.find(f => f && typeof f.name === 'string' && /\.(gguf|safetensors|bin|pt|onnx)$/i.test(f.name));
      return weight ? weight.name : '';
    };
    const modelLabel = m => (showFilenames && weightFile(m)) || m.name;
    const matchText = m => [m.name, weightFile(m), m.architecture, m.quantization, m.format, m.path, m.type].filter(Boolean).join(' ').toLowerCase();
    const shown = lib.models.filter(m => (filter === 'all' || m.type === filter) && (!q || matchText(m).includes(q)));
    const total = lib.models.reduce((n, m) => n + (Number(m.size_bytes) || 0), 0);
    const path = (lib.roots && lib.roots[0]) || lib.downloads_dir || '';
    const openInfo = infoOpen();
    const selectedModel = lib.models.find(m => m.id === state.ui.libSelected) || null;
    // A hidden card must not leave active-looking actions in the inspector.
    const inspected = selectedModel && shown.some(m => m.id === selectedModel.id) ? selectedModel : null;
    const engine = AS.engine || {};
    const engineReady = !!engine.ready;
    const upstream = engineReady && !engine.managed ? (engine.modelId || (engine.models && engine.models[0] && engine.models[0].id) || '') : '';
    const runtimeView = m => AS.modelRuntime.view(m.id, AS.engine);

    const nav = CATS.map(cat => {
      const on = filter === cat.id;
      const off = cat.id === 'Decision' && !hasDecision;
      return '<button type="button" class="lib-item' + (on ? ' active' : '') + '" data-lib-cat="' + cat.id + '"' +
        (on ? ' aria-current="page"' : '') + (off ? ' disabled aria-disabled="true" title="当前引擎不提供决策模型"' : '') + '>' + esc(cat.label) + '</button>';
    }).join('');

    /* Library uses the same persistent sidebar host as the other three views. */
    if (state.view === 'library' && typeof AS.setSidebarContent === 'function') {
      AS.setSidebarContent('library', '<div class="rl-nav-title">My Models</div>' + nav);
    }

    const cards = shown.map(m => {
      const selected = state.ui.libSelected === m.id;
      const rv = runtimeView(m);
      const loaded = rv.ready;
      const flag = loaded
        ? '<span class="badge green">已加载</span>'
        : rv.loading ? '<span class="badge outline">加载中</span>'
        : rv.stopping ? '<span class="badge outline">' + (rv.stopKind === 'cancel' ? '正在取消' : '正在卸载') + '</span>'
        : rv.error ? '<span class="badge outline">' + (rv.canCleanup ? '等待清理' : '加载失败') + '</span>'
        : m.configured ? '<span class="badge green">默认模型</span>' : (m.role ? '<span class="badge purple">' + esc(m.role) + '</span>' : '');
      const ctx = AS.modelPanel.contextLabel(m.context_max);
      const canLoad = m.type === 'LLM';
      // Loading/stopping/error are read-only navigation here; lifecycle commands stay in Server/quick picker.
      const useLabel = loaded ? '对话' : rv.loading ? '查看进度' : rv.stopping ? '查看状态' : rv.error ? '查看原因' : (canLoad ? '加载设置' : '不可用');
      const label = modelLabel(m);
      const useAria = esc(label) + ' ' + useLabel;
      const useCls = loaded ? 'btn primary sm' : rv.absent ? 'btn sm' : 'btn outline sm';
      const useBtn = !canLoad
        ? '<button class="btn sm" disabled title="当前引擎仅加载语言模型，草稿等配套模型由父模型管理">使用</button>'
        : '<button class="' + useCls + '" data-lib-act="use" data-id="' + esc(m.id) + '" aria-label="' + useAria + '">' + useLabel + '</button>';
      return '<article class="rl-card' + (selected ? ' selected' : '') + (showFilenames && weightFile(m) ? ' show-filename' : '') + '" data-lib-card="' + esc(m.id) + '" tabindex="0"' + (selected ? ' aria-current="true"' : '') + ' aria-label="' + esc(label + ' · ' + typeLabel(m.type)) + '">' +
        '<div class="rl-card-top"><span class="rl-glyph">' + icon(glyphFor(m)) + '</span>' +
          '<div class="rl-card-id"><div class="rl-card-name" title="' + esc(label) + '">' + esc(label) + '</div>' +
          '<div class="rl-card-sub" title="' + esc(m.path || m.name) + '">' + esc(m.architecture || '本地模型目录') + '</div></div>' +
          (flag ? '<span class="rl-flag">' + flag + '</span>' : '') + '</div>' +
        '<div class="rl-card-meta"><span class="rl-chip">' + esc(m.format || 'Safetensors') + '</span>' +
          (m.quantization ? '<span class="rl-chip">' + esc(m.quantization) + '</span>' : '') +
          (ctx ? '<span class="rl-chip">上下文 ' + esc(ctx) + '</span>' : '') +
          '<span class="rl-chip rl-chip-type">' + esc(typeLabel(m.type)) + '</span></div>' +
        '<div class="rl-card-foot"><span class="rl-size">' + AS.bytes(m.size_bytes) + '</span><span class="rl-grow"></span>' +
          '<button class="btn outline sm" data-lib-act="details" data-id="' + esc(m.id) + '">详情</button>' + useBtn + '</div></article>';
    }).join('');

    let body;
    if (lib.error && !lib.models.length) {
      body = '<div class="rl-empty"><span class="rl-error-ico">' + icon('alert') + '</span><h2>模型库读取失败</h2><p>' + esc(lib.error) + '</p><button class="btn outline sm rl-retry" id="libRetry">重试</button></div>';
    } else if ((!lib.loaded || lib.loading) && !lib.models.length) {
      body = '<div class="rl-empty"><span class="rl-spinner" aria-hidden="true"></span><h2>正在扫描本地模型…</h2><p>读取模型目录与配置文件。</p></div>';
    } else if (shown.length) {
      body = (lib.error ? '<div class="rl-banner">' + icon('alert', 'sm') + '<span>模型目录读取失败：' + esc(lib.error) + '</span><button type="button" id="libBannerRetry">重试</button></div>' : '') + '<div class="rl-grid">' + cards + '</div>';
    } else if (q) {
      body = '<div class="rl-empty"><h2>没有匹配的模型</h2><p>没有找到与“' + esc(rawQuery) + '”匹配的本地模型。</p><p class="rl-empty-actions"><button type="button" class="rl-inline-link" id="libClearFilter">清除筛选</button></p></div>';
    } else if (filter !== 'all') {
      const cat = CATS.find(c => c.id === filter);
      body = '<div class="rl-empty"><h2>此分类暂无本地模型</h2><p>' + esc(cat ? cat.label : filter) + ' 分类下还没有模型。</p><p class="rl-empty-actions"><button type="button" class="rl-inline-link" id="libShowAll">查看全部模型</button></p></div>';
    } else {
      body = '<div class="rl-empty"><img class="rl-empty-mark" src="brand/aila-mark.svg" alt="" width="96" height="96">' +
        '<h2>您的本地模型将显示在这里。</h2>' +
        '<p>将模型文件夹放入模型目录后重新扫描，或 <button type="button" class="rl-inline-link" id="libEmptyDiscover">浏览模型库</button>。</p>' +
        (upstream ? '<div class="rl-upstream"><span class="rl-upstream-dot" aria-hidden="true"></span><span>推理服务已从上游加载 <strong title="' + esc(upstream) + '">' + esc(upstream) + '</strong>，它不计入本地模型库。</span></div>' : '') + '</div>';
    }

    const filteredScope = filter !== 'all' || !!q;
    const footCount = lib.error && !lib.models.length ? '模型库读取失败，数量未知。' : (filteredScope
      ? '当前筛选显示 ' + shown.length + ' 个；全库有 ' + lib.models.length + ' 个本地模型，共占用 ' + AS.bytes(total) + ' 磁盘空间。'
      : '您有 ' + lib.models.length + ' 个本地模型，共占用 ' + AS.bytes(total) + ' 磁盘空间。');
    const pathTitle = path ? ('点击复制模型目录' + (lib.scanned_at ? '\n上次扫描：' + lib.scanned_at : '')) : '未提供模型目录';
    const shellDock = !!(AS.shell && typeof AS.shell.setRightDockContent === 'function');
    const inlineAside = shellDock ? '' : infoAsideHTML(inspected, openInfo);
    if (shellDock) AS.shell.setRightDockContent('library', infoAsideHTML(inspected, true));
    main.innerHTML = '<div class="ref-lib' + (openInfo ? '' : ' is-info-collapsed') + '">' +
      '<section class="lib-main rl-main"><header class="rl-head"><h1 class="rl-title">My Models</h1><div class="rl-head-tools">' +
        '<div class="rl-search">' + icon('search') + '<input id="libSearchInput" type="text" placeholder="筛选模型... (Ctrl + F)" value="' + esc(rawQuery) + '" aria-label="筛选模型" autocomplete="off" spellcheck="false">' +
          (q ? '<button type="button" class="rl-search-clear" id="libSearchClear" aria-label="清除筛选">' + icon('x', 'sm') + '</button>' : '') + '</div>' +
        '<button type="button" class="icon-btn rl-info-toggle" id="libInfoToggle" aria-controls="libInfoAside" aria-expanded="' + openInfo + '" title="' + (openInfo ? '收起右侧栏' : '展开右侧栏') + '" aria-label="' + (openInfo ? '收起右侧栏' : '展开右侧栏') + '">' + icon('sidebar') + '</button>' +
        '<button type="button" class="icon-btn rl-rescan" id="libRescan" title="重新扫描模型目录" aria-label="重新扫描模型目录"' + (lib.loading ? ' disabled' : '') + '>' + icon('refresh', lib.loading ? 'spin' : '') + '</button>' +
      '</div></header><div class="rl-body">' + body + '</div>' +
      '<footer class="rl-foot"><span class="rl-foot-count">' + footCount + '</span><span class="rl-grow"></span>' +
        '<button type="button" class="rl-path" id="libPathBtn" title="' + esc(pathTitle) + '"' + (path ? '' : ' disabled') + '>' + icon('folder', 'sm') + '<span>' + esc(path || '未提供模型目录') + '</span></button>' +
      '</footer></section>' + inlineAside + '</div>';

    const re = () => AS.renderLibrary();
    wireInfoOverlay(openInfo);
    const infoBtn = $('#libInfoToggle', main); if (infoBtn) infoBtn.onclick = toggleInfoAside;
    const dismissInfo = $('#libInfoDismiss'); if (dismissInfo) dismissInfo.onclick = toggleInfoAside;
    $$('[data-lib-copy-path]', main).forEach(b => b.onclick = () => { const model = lib.models.find(x => x.id === b.dataset.libCopyPath); if (model && model.path) AS.copy(model.path, '已复制模型目录'); });
    const inp = $('#libSearchInput');
    if (inp) {
      inp.addEventListener('input', () => {
        state.ui.libSearch = inp.value; AS.save();
        cancelSearchTimer();
        const origin = inp;
        searchTimer = setTimeout(() => {
          searchTimer = 0;
          if (state.view !== 'library' || !origin.isConnected || origin !== $('#libSearchInput')) return;
          const pos = origin.selectionStart == null ? origin.value.length : origin.selectionStart;
          re();
          const ni = $('#libSearchInput');
          if (ni) { ni.focus(); try { ni.setSelectionRange(pos, pos); } catch (_) {} }
        }, 160);
      });
      inp.addEventListener('keydown', e => {
        if (e.key === 'Escape' && inp.value) { e.preventDefault(); state.ui.libSearch = ''; AS.save(); re(); const ni = $('#libSearchInput'); if (ni) ni.focus(); }
      });
    }
    const clear = $('#libSearchClear');
    if (clear) clear.onclick = () => { state.ui.libSearch = ''; AS.save(); re(); const ni = $('#libSearchInput'); if (ni) ni.focus(); };
    $$('[data-lib-cat]', $('#sidebar')).forEach(b => b.onclick = () => { state.ui.libFilter = b.dataset.libCat; AS.save(); re(); });
    const rescan = () => AS.fetchLibrary(true);
    ['libRescan', 'libRetry', 'libBannerRetry'].forEach(id => { const b = $('#' + id); if (b) b.onclick = rescan; });
    const discover = $('#libEmptyDiscover');
    if (discover) discover.onclick = () => { if (AS.discoverOpenFromLibrary) AS.discoverOpenFromLibrary(); else { state.view = 'discover'; AS.showView('discover'); } };
    const showAll = $('#libShowAll');
    if (showAll) showAll.onclick = () => { state.ui.libFilter = 'all'; AS.save(); re(); };
    const clearFilter = $('#libClearFilter');
    if (clearFilter) clearFilter.onclick = () => { state.ui.libSearch = ''; state.ui.libFilter = 'all'; AS.save(); re(); };
    const pathBtn = $('#libPathBtn');
    if (pathBtn) pathBtn.onclick = () => AS.copy(path, '已复制模型目录');
    $$('[data-lib-card]', main).forEach(card => {
      const pick = () => { const id = card.dataset.libCard; state.ui.libSelected = id; AS.save(); re(); const next = $$('[data-lib-card]', main).find(x => x.dataset.libCard === id); if (next) next.focus(); };
      card.addEventListener('click', e => { if (e.target.closest('button')) return; pick(); });
      card.addEventListener('keydown', e => { if (e.target !== card || (e.key !== 'Enter' && e.key !== ' ')) return; e.preventDefault(); pick(); });
    });
    $$('[data-lib-act]', main).forEach(b => b.onclick = e => {
      e.stopPropagation();
      const m = lib.models.find(x => x.id === b.dataset.id);
      if (!m) return;
      if (b.dataset.libAct === 'details') AS.openModelDetails(m); else AS.useLibraryModel(m);
    });
    const mi = $('#libInfoAside');
    if (mi && AS.modelPanel) AS.modelPanel.bind(mi, {
      scope: 'lib', model: inspected, rerender: () => AS.renderLibrary(),
      onAction: (act, model) => {
        if (act === 'use' || act === 'openchat') AS.useLibraryModel(model);
        else if (act === 'load') { if (AS.openLoadModal) AS.openLoadModal(model); else AS.toast('加载模型弹窗未就绪', 'warn'); }
      }
    });
  };
})();
