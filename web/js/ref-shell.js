/* Aila Studio · shell: titlebar, global navigation, toolbar context,
   update pill + popover and sidebar collapse. Owns ref-shell.css. */
(function () {
  'use strict';
  const AS = window.AS;
  if (!AS) return;
  const $ = AS.$, $$ = AS.$$, icon = AS.icon, esc = AS.esc, state = AS.state;
  const VIEW_TITLES = { library: 'Library', server: 'Model Server', discover: 'Model Search' };
  let updatePop = null, updateOpen = false, updateFocusIntent = '';
  let updateCheckTask = null, updateApplyTask = null;

  /* ---------- shell-local icon symbols ---------- */
  function ensureSymbol(id, inner) {
    if (document.getElementById(id)) return;
    const defs = document.querySelector('body > svg defs');
    if (!defs) return;
    const sym = document.createElementNS('http://www.w3.org/2000/svg', 'symbol');
    sym.setAttribute('id', id); sym.setAttribute('viewBox', '0 0 24 24'); sym.innerHTML = inner;
    defs.appendChild(sym);
  }
  ensureSymbol('i-panel-right', '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>');

  /* ---------- shared fixed sidebar footer ---------- */
  function paintSidebarStats() {
    const footer = document.getElementById('shellSideFooter'); if (!footer) return;
    const showResources = !(state.prefs && state.prefs.showResourceWidget === false);
    const pills = footer.querySelectorAll('.mem-pill');
    pills.forEach(function (pill) { pill.style.display = showResources ? '' : 'none'; });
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
  AS.paintSidebarStats = paintSidebarStats;
  function ensureSidebarFooter(sb) {
    let footer = sb.querySelector(':scope > #shellSideFooter');
    if (!footer) {
      footer = document.createElement('footer');
      footer.id = 'shellSideFooter';
      footer.className = 'ref-side-foot';
      footer.setAttribute('aria-label', '应用设置与资源状态');
      footer.innerHTML = '<div class="ref-side-stats">' +
        '<button class="icon-btn" id="sideSettings" title="App Settings" aria-label="应用设置">' + icon('settings', 'sm') + '</button>' +
        '<span class="mem-pill" id="refMemPill" title="已用内存">' + icon('drive', 'sm') + '<span>0 GB</span></span>' +
        '<span class="mem-pill" id="refCpuPill" title="CPU 占用">' + icon('cpu', 'sm') + '<span>0.0%</span></span>' +
        '</div>';
      sb.appendChild(footer);
      const settings = footer.querySelector('#sideSettings');
      if (settings) settings.onclick = function () { if (typeof AS.openSettings === 'function') AS.openSettings('general'); };
    }
    paintSidebarStats();
    return footer;
  }

  /* ---------- one persistent sidebar surface for Chat / Server / Library ---------- */
  const SIDEBAR_LABELS = { chat: '聊天列表', server: '服务导航', library: '模型库导航' };
  let sidebarPainted = false, sidebarMotionTimer = 0;
  AS.setSidebarContent = function (owner, html) {
    const sb = document.getElementById('sidebar'); if (!sb) return null;
    let pane = sb.querySelector(':scope > #sidebarPane');
    if (!pane) {
      // Legacy app.js paints one bootstrap frame before the visual modules mount.
      // Replace that stale frame so there is only ever one sidebar surface.
      pane = document.createElement('div'); pane.id = 'sidebarPane'; pane.className = 'sidebar-pane';
      sb.replaceChildren(pane);
    }
    const changed = pane.dataset.owner !== owner;
    if (changed) {
      pane.classList.remove('is-switching');
      pane.dataset.owner = owner;
      sb.dataset.sidebarOwner = owner;
      sb.setAttribute('aria-label', SIDEBAR_LABELS[owner] || '侧栏');
    }
    pane.innerHTML = html;
    ensureSidebarFooter(sb);
    if (changed && sidebarPainted) {
      void pane.offsetWidth;
      pane.classList.add('is-switching');
      clearTimeout(sidebarMotionTimer);
      sidebarMotionTimer = setTimeout(function () { pane.classList.remove('is-switching'); }, 300);
    }
    sidebarPainted = true;
    return pane;
  };

  /* ---------- view title / toolbar context ---------- */
  let topTabsAnimated = false;
  function syncTopTabIndicator() {
    const bar = document.getElementById('topTabs'); if (!bar) return;
    let ind = bar.querySelector(':scope > .top-tabs-indicator');
    if (!ind) { ind = document.createElement('span'); ind.className = 'top-tabs-indicator'; ind.setAttribute('aria-hidden', 'true'); bar.appendChild(ind); }
    const active = bar.querySelector('.tab.active'); if (!active) { ind.classList.remove('is-ready'); return; }
    ind.style.width = active.offsetWidth + 'px';
    ind.style.height = active.offsetHeight + 'px';
    ind.style.transform = 'translate3d(' + active.offsetLeft + 'px,' + active.offsetTop + 'px,0)';
    ind.classList.add('is-ready');
    if (!topTabsAnimated) { topTabsAnimated = true; requestAnimationFrame(function () { requestAnimationFrame(function () { ind.classList.add('is-animating'); }); }); }
  }
  function syncToolbar() {
    const view = document.body.dataset.view || 'chat';
    syncTopTabIndicator();
    syncRightSidebarToggle();
    placeRightDockToggle();
    const title = document.getElementById('shellViewTitle');
    if (title) title.textContent = VIEW_TITLES[view] || '';
  }
  function observeView() {
    syncToolbar();
    new MutationObserver(syncToolbar).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  }

  /* ---------- titlebar ---------- */
  function cleanupTitlebar() {
    const cap = document.querySelector('#titlebar .titlebar-caption');
    if (cap) cap.remove();
  }

  /* ---------- toolbar DOM: keep the real nodes, only regroup them ---------- */
  function restructureToolbar() {
    const bar = document.getElementById('toolbar');
    if (!bar || bar.querySelector('.toolbar-center')) return;
    syncTopTabIndicator();
    const center = document.createElement('div'); center.className = 'toolbar-center';
    const title = document.createElement('div'); title.className = 'tb-view-title'; title.id = 'shellViewTitle';
    const picker = document.getElementById('modelPicker');
    if (picker) center.appendChild(picker);
    center.appendChild(title);
    const spacer = bar.querySelector('.toolbar-spacer');
    bar.insertBefore(center, spacer || null);
    const right = document.createElement('div'); right.className = 'toolbar-right';
    ['topUpdateBtn', 'discoverBtn', 'downloadsBtn', 'rightSidebarToggle'].forEach(id => { const el = document.getElementById(id); if (el) right.appendChild(el); });
    bar.appendChild(right);
    if (spacer) spacer.remove();
  }

  /* ---------- symmetric right-hand controls: Server/Library use the same top-right slot as Chat ---------- */
  function placeRightDockToggle() {
    const right = document.querySelector('#toolbar .toolbar-right'); if (!right) return;
    const view = document.body.dataset.view || 'chat';
    const id = view === 'server' ? 'devAsideToggle' : view === 'library' ? 'libInfoToggle' : null;
    // Only the active view keeps a trigger in the top toolbar.
    Array.from(right.querySelectorAll('.page-dock-toggle')).forEach(el => { if (el.id !== id) el.remove(); });
    if (!id) return;
    const old = right.querySelector('#' + id);
    // Render functions recreate a fresh local trigger; prefer it and discard the previous moved node.
    const fresh = document.querySelector('#main #' + id);
    const el = fresh || old;
    if (!el) return;
    if (fresh && old && old !== fresh) old.remove();
    el.classList.add('page-dock-toggle', 'right-dock-toggle');
    if (el.parentElement !== right) right.appendChild(el);
  }
  function observeRightDockToggle() {
    placeRightDockToggle();
    const main = document.getElementById('main');
    if (main && !main.__dockToggleObserver) {
      const observer = new MutationObserver(() => placeRightDockToggle());
      observer.observe(main, { childList: true, subtree: true });
      main.__dockToggleObserver = observer;
    }
  }

  /* ---------- sidebar collapse ---------- */
  function syncSidebarToggle() {
    const btn = document.getElementById('sidebarToggle');
    if (!btn) return;
    const hidden = !!state.ui.sidebarHidden;
    btn.setAttribute('aria-pressed', String(hidden));
    btn.setAttribute('aria-label', hidden ? '展开侧栏' : '收起侧栏');
    btn.title = (hidden ? '展开侧栏' : '收起侧栏') + ' (Ctrl+B)';
    const rail = document.getElementById('sidebar');
    if (rail) {
      const hadFocus = rail.contains(document.activeElement);
      rail.setAttribute('aria-hidden', String(hidden)); rail.inert = hidden;
      if (hidden && hadFocus) { try { btn.focus({ preventScroll: true }); } catch (_) {} }
    }
  }
  function bindSidebarToggle() {
    const btn = document.getElementById('sidebarToggle');
    if (btn) btn.onclick = () => AS.toggleSidebar();
    const orig = AS.toggleSidebar;
    if (typeof orig === 'function' && !orig.__shellWrapped) {
      const wrapped = function () { const r = orig.apply(this, arguments); syncSidebarToggle(); return r; };
      wrapped.__shellWrapped = true;
      AS.toggleSidebar = wrapped;
    }
    syncSidebarToggle();
  }

  /* ---------- one persistent right dock shared by Chat / Server / Library ---------- */
  let rightDockPainted = false, rightDockMotionTimer = 0;
  function rightDockOpen() { return state.ui.rightDockOpen !== false; }
  function syncRightDockFrame() {
    const open = rightDockOpen();
    const ws = document.querySelector('.workspace'), dock = document.getElementById('rightSidebar');
    if (ws) ws.classList.toggle('right-dock-collapsed', !open);
    if (dock) {
      dock.inert = !open;
      if (open) dock.removeAttribute('aria-hidden'); else dock.setAttribute('aria-hidden', 'true');
      const pane = dock.querySelector('#rightSidebarPane');
      if (pane && pane.dataset.owner) dock.dataset.owner = pane.dataset.owner;
    }
    // Compatibility mirrors for older modules/tests. The single source is rightDockOpen.
    state.ui.paramsOpen = open; state.ui.libInfoOpen = open; state.ui.devAsideHidden = !open;
    [['rightSidebarToggle', true], ['devAsideToggle', false], ['libInfoToggle', false]].forEach(function (pair) {
      const btn = document.getElementById(pair[0]); if (!btn) return;
      if (pair[1]) btn.setAttribute('aria-pressed', String(open)); else btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', open ? '收起右侧栏' : '展开右侧栏');
      btn.title = open ? '收起右侧栏' : '展开右侧栏';
    });
  }
  function setRightDockOpen(open) {
    open = !!open;
    const changed = rightDockOpen() !== open;
    state.ui.rightDockOpen = open;
    if (changed) { try { AS.saveNow(); } catch (_) {} }
    syncRightDockFrame();
    return open;
  }
  function setRightDockContent(owner, content, opts) {
    const pane = document.getElementById('rightSidebarPane'); if (!pane) return null;
    const nextOwner = String(owner || '');
    const changed = pane.dataset.owner !== nextOwner;
    if (changed) {
      pane.classList.remove('is-switching');
      pane.dataset.owner = nextOwner;
      const dock = document.getElementById('rightSidebar'); if (dock) dock.dataset.owner = nextOwner;
    }
    if (typeof content === 'string') pane.innerHTML = content;
    else if (content && content.nodeType === 1) pane.replaceChildren(content);
    else pane.replaceChildren();
    if (changed && rightDockPainted && rightDockOpen()) {
      void pane.offsetWidth;
      pane.classList.add('is-switching');
      clearTimeout(rightDockMotionTimer);
      rightDockMotionTimer = setTimeout(function () { pane.classList.remove('is-switching'); }, 300);
    }
    rightDockPainted = true;
    syncRightDockFrame();
    return pane;
  }
  // Replaces the older chat-only implementation in app.js. All right-hand toggles use this one state.
  AS.setRightSidebar = function (open) { return setRightDockOpen(open); };
  AS.toggleRightSidebar = function () { return setRightDockOpen(!rightDockOpen()); };
  function syncRightSidebarToggle() { syncRightDockFrame(); }
  function bindRightSidebarToggle() {
    if (!rightDockPainted && typeof state.ui.rightDockOpen !== 'boolean') state.ui.rightDockOpen = state.ui.paramsOpen !== false;
    const btn = document.getElementById('rightSidebarToggle');
    if (btn) {
      btn.innerHTML = icon('sidebar');
      btn.onclick = function () { AS.toggleRightSidebar(); syncRightDockFrame(); };
    }
    syncRightDockFrame();
  }

  /* ---------- update pill ---------- */
  function updateStatus() {
    const s = AS.settings || {}, cfg = s.update || {}, r = s.checkResult;
    if (s.checking) return 'checking';
    if (r && r.ok === false) return 'error';
    if (r && r.ok && r.update_available) return 'available';
    if (r && r.ok && !r.update_available) return 'latest';
    if (cfg.repo_url) return 'idle';
    return 'unconfigured';
  }
  const PILL_TEXT = { checking: '正在检查…', error: '更新检查失败', available: '有可用更新', latest: '已是最新', idle: '检查更新', unconfigured: '检查更新' };
  function refreshUpdatePill() {
    const btn = document.getElementById('topUpdateBtn'), txt = document.getElementById('topUpdateText');
    if (!btn || !txt) return;
    const key = updateStatus();
    btn.classList.remove('is-latest', 'is-outdated', 'is-error', 'is-checking', 'is-neutral');
    if (key === 'available') btn.classList.add('is-outdated');
    else if (key === 'latest') btn.classList.add('is-latest');
    else if (key === 'error') btn.classList.add('is-error');
    else if (key === 'checking') btn.classList.add('is-checking');
    else btn.classList.add('is-neutral');
    txt.textContent = PILL_TEXT[key] || '检查更新';
    btn.setAttribute('aria-expanded', String(updateOpen));
    btn.title = key === 'available' ? '发现新提交，打开更新浮层' : key === 'latest' ? '源码工作副本已是最新' : key === 'error' ? '更新检查失败，打开查看原因' : '检查更新';
  }

  /* ---------- update popover ---------- */
  function shortRepo(url) { return String(url || '').replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, ''); }
  function fmtTime(v) { const d = new Date(v); return isNaN(d.getTime()) ? String(v || '') : d.toLocaleString('zh-CN', { hour12: false }); }
  function metaHTML(r, cfg) {
    const rows = [];
    if (cfg.repo_url) rows.push('更新源 <code>' + esc(cfg.repo_url) + '</code>');
    if (r && r.branch) rows.push('分支 <code>' + esc(r.branch) + '</code>');
    if (r && r.current) rows.push('当前提交 <code>' + esc(String(r.current).slice(0, 12)) + '</code>');
    if (r && r.latest) rows.push('远端提交 <code>' + esc(String(r.latest).slice(0, 12)) + '</code>');
    if (r && r.checked_at) rows.push('检查时间 ' + esc(fmtTime(r.checked_at)));
    if (r && r.has_checkout === false) rows.push('本地尚无源码工作副本；首次更新会先克隆。');
    if (cfg.source_dir) rows.push('工作副本 <code>' + esc(cfg.source_dir) + '</code>');
    return rows.length ? '<div class="up-meta">' + rows.map(x => '<div>' + x + '</div>').join('') + '</div>' : '';
  }
  function notesHTML(r, cfg) {
    const notes = r && (r.release_notes || r.releaseNotes || r.notes || r.changelog);
    if (notes) return '<div class="up-notes"><div class="up-notes-label">Release notes</div>' + (AS.markdown ? AS.markdown(String(notes)) : '<p>' + esc(notes) + '</p>') + '</div>';
    return '<div class="up-notes"><div class="up-notes-label">版本说明</div><h4>' + esc(cfg.branch || 'main') + ' · 新的提交</h4>' +
      '<p>本地更新服务未提供发布说明，因此这里只显示可验证的提交信息：</p>' +
      '<p><code>' + esc(String((r && r.current) || '尚无工作副本').slice(0, 12)) + '</code> → <code>' + esc(String((r && r.latest) || '未知').slice(0, 12)) + '</code></p>' +
      '<p>更新只会快进源码工作副本，不会替换或重启当前运行的安装。</p></div>';
  }
  function updateAnnouncement(key, s, r) {
    if (s.applying) return '正在更新源码工作副本…';
    if (s.message && (s.msgType === 'ok' || s.msgType === 'bad')) return s.message;
    if (key === 'checking') return '正在检查更新…';
    if (key === 'error') return '更新检查失败：' + ((r && r.error) || s.message || '请稍后重试');
    if (key === 'available') return '发现可拉取的新提交。' + ((r && r.summary) || '');
    if (key === 'latest') return '已是最新，源码工作副本与远端分支一致。';
    if (key === 'unconfigured') return '尚未配置更新源。';
    return '更新源已配置，等待检查。';
  }
  function updatePopHTML() {
    const s = AS.settings || {}, cfg = s.update || {}, r = s.checkResult, ver = AS.version || '0.3.2';
    const key = updateStatus();
    const head = '<div><div class="up-name">Aila Studio</div>' +
      '<div class="up-current">当前版本 ' + esc(ver) + (cfg.branch ? ' · ' + esc(cfg.branch) : '') + (cfg.repo_url ? ' · ' + esc(shortRepo(cfg.repo_url)) : '') + '</div></div>';
    let body = '', foot = '';
    if (key === 'checking') {
      body = '<div class="up-state"><span class="up-spinner"></span><span>正在连接远端仓库检查提交…</span></div>';
      foot = '<button class="btn" data-up-close data-up-action="close">提醒稍后</button>';
    } else if (key === 'unconfigured') {
      body = '<div class="up-state">' + icon('info') + '<span>尚未配置更新源。此安装不会把“待配置”伪装成更新通知；配置 GitHub 仓库或本地测试仓库后才能检查与拉取。</span></div>';
      foot = '<button class="btn" data-up-close data-up-action="close">关闭</button><button class="btn primary" data-up-settings data-up-action="settings">打开更新设置</button>';
    } else if (key === 'error') {
      body = '<div class="up-state bad">' + icon('alert') + '<span>' + esc((r && r.error) || s.message || '检查更新失败') + '</span></div>';
      foot = '<button class="btn" data-up-close data-up-action="close">关闭</button><button class="btn" data-up-settings data-up-action="settings">更新设置</button><button class="btn primary" data-up-check data-up-action="check">重试检查</button>';
    } else if (key === 'latest') {
      body = '<div class="up-state ok">' + icon('check') + '<span>源码工作副本与远端分支一致，没有可拉取的提交。</span></div>' + metaHTML(r, cfg);
      foot = '<button class="btn" data-up-close data-up-action="close">关闭</button><button class="btn primary" data-up-check data-up-action="check">重新检查</button>';
    } else if (key === 'available') {
      body = '<div class="up-state">' + icon('download') + '<span>' + esc((r && r.summary) || '远端分支有新提交，可拉取到源码工作副本。') + '</span></div>' + notesHTML(r, cfg) + metaHTML(r, cfg);
      foot = '<button class="btn" data-up-close data-up-action="close">提醒稍后</button><button class="btn primary" data-up-apply data-up-action="apply"' + (s.applying ? ' disabled' : '') + '>' + (s.applying ? '正在更新…' : '更新') + '</button>';
    } else {
      body = '<div class="up-state">' + icon('refresh') + '<span>更新源已配置，尚未检查远端。</span></div>' + metaHTML(r, cfg);
      foot = '<button class="btn" data-up-close data-up-action="close">关闭</button><button class="btn primary" data-up-check data-up-action="check">检查更新</button>';
    }
    if (s.message && key !== 'error') body += '<div class="up-state ' + (s.msgType === 'bad' ? 'bad' : s.msgType === 'ok' ? 'ok' : '') + '">' + icon(s.msgType === 'bad' ? 'alert' : 'info') + '<span>' + esc(s.message) + '</span></div>';
    return head + body + '<div class="up-foot">' + foot + '</div><div class="sr-only" role="status" aria-live="polite" aria-atomic="true">' + esc(updateAnnouncement(key, s, r)) + '</div>';
  }
  function positionUpdatePopover() {
    if (!updatePop) return;
    const btn = document.getElementById('topUpdateBtn'); if (!btn) return;
    const r = btn.getBoundingClientRect();
    updatePop.style.right = Math.max(8, window.innerWidth - r.right - 2) + 'px';
    updatePop.style.top = (r.bottom + 6) + 'px';
    updatePop.style.left = 'auto';
  }
  function renderUpdatePopover() {
    if (!updateOpen) return;
    let el = document.getElementById('updatePop');
    if (!el) {
      el = document.createElement('div'); el.id = 'updatePop'; el.className = 'update-pop';
      el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', '应用更新'); el.tabIndex = -1;
      document.body.appendChild(el);
    }
    updatePop = el;
    const active = document.activeElement, keepFocus = !!(active && el.contains(active));
    const s = AS.settings || {};
    el.setAttribute('aria-busy', String(!!(s.checking || s.applying)));
    el.innerHTML = updatePopHTML();
    $$('[data-up-close]', el).forEach(b => b.onclick = () => closeUpdatePopover());
    const check = $('[data-up-check]', el); if (check) check.onclick = () => runUpdateCheck();
    const apply = $('[data-up-apply]', el); if (apply) apply.onclick = () => applyUpdate();
    const settings = $('[data-up-settings]', el); if (settings) settings.onclick = () => { closeUpdatePopover(); AS.openSettings && AS.openSettings('general'); };
    positionUpdatePopover();
    if (keepFocus) {
      let target = updateFocusIntent ? $('[data-up-action="' + updateFocusIntent + '"]:not([disabled])', el) : null;
      if (!target) target = $('[data-up-action]:not([disabled])', el) || el;
      try { target.focus({ preventScroll: true }); } catch (_) {}
    }
  }
  function onDocDown(e) { if (updatePop && !updatePop.contains(e.target) && !e.target.closest('#topUpdateBtn')) closeUpdatePopover(); }
  function hasHigherLayer() {
    return ['menuRoot', 'modalRoot', 'popRoot'].some(id => { const root = document.getElementById(id); return !!(root && root.children.length); });
  }
  function onDocKey(e) {
    if (e.key === 'Escape') {
      // Other overlays sit above #updatePop and own their Escape handling.
      if (hasHigherLayer()) return;
      e.stopPropagation(); closeUpdatePopover(); return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = String(e.key || '').toLowerCase();
    if (k === ',' || k === 'l' || k === 'n' || k === 'b' || k === 'f' || (k === 'p' && e.shiftKey)) closeUpdatePopover();
  }
  function openUpdatePopover() {
    if (updateOpen) return;
    updateOpen = true; updateFocusIntent = '';
    const stale = document.getElementById('updatePop');
    if (stale && stale.classList.contains('is-closing')) stale.remove();
    renderUpdatePopover();
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onDocKey, true);
    window.addEventListener('resize', positionUpdatePopover);
    refreshUpdatePill();
    if (AS.settings && AS.settings.update == null) loadUpdateConfig();
    const pop = document.getElementById('updatePop'); if (pop) { try { pop.focus(); } catch (_) {} }
  }
  function closeUpdatePopover() {
    if (!updateOpen) return;
    updateOpen = false; updateFocusIntent = '';
    const closing = updatePop; updatePop = null;
    if (closing) {
      if (AS.animateDismiss) AS.animateDismiss(closing, function () { closing.remove(); });
      else closing.remove();
    }
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onDocKey, true);
    window.removeEventListener('resize', positionUpdatePopover);
    const btn = document.getElementById('topUpdateBtn'); if (btn) { try { btn.focus({ preventScroll: true }); } catch (_) {} }
    refreshUpdatePill();
  }
  function toggleUpdatePopover() { if (updateOpen) closeUpdatePopover(); else openUpdatePopover(); }

  async function loadUpdateConfig() {
    if (!AS.api) return;
    try {
      const cfg = await AS.api('/api/update/config');
      if (AS.settings) { AS.settings.update = cfg; AS.settings.runtime = cfg; AS.settings.runtimeError = ''; }
      if (AS.settings && AS.settings.page === 'general' && document.getElementById('settingsBody') && typeof AS.paintSettings === 'function') {
        try { AS.paintSettings(false); } catch (err) { console.error('Aila Studio update settings refresh failed:', err); }
      }
    } catch (e) { if (AS.settings) AS.settings.runtimeError = e.message; }
    renderUpdatePopover(); refreshUpdatePill();
  }
  function syncUpdateViews(s) {
    try { renderUpdatePopover(); } catch (err) { console.error('Aila Studio update popover refresh failed:', err); }
    try { refreshUpdatePill(); } catch (err) { console.error('Aila Studio update pill refresh failed:', err); }
    if (s && document.getElementById('settingsBody') && s.page === 'general' && typeof AS.paintSettings === 'function') {
      try { AS.paintSettings(true); } catch (err) { console.error('Aila Studio update settings refresh failed:', err); }
    }
  }
  AS.checkForUpdate = function () {
    const s = AS.settings;
    if (!s) return Promise.resolve(null);
    if (updateCheckTask) return updateCheckTask;
    if (s.checking || s.applying || updateApplyTask) return Promise.resolve(null);
    s.checking = true; s.message = ''; s.msgType = 'info';
    syncUpdateViews(s);
    updateCheckTask = (async function () {
      let result;
      try { result = await AS.api('/api/update/check', { method: 'POST', body: {} }); }
      catch (e) { result = { ok: false, error: (e && e.message) || '检查更新失败' }; }
      s.checkResult = result; s.checking = false; updateCheckTask = null;
      syncUpdateViews(s);
      return result;
    })();
    return updateCheckTask;
  };
  AS.applyUpdate = function () {
    const s = AS.settings;
    if (!s) return Promise.resolve(null);
    if (updateApplyTask) return updateApplyTask;
    if (s.applying || s.checking || updateCheckTask) return Promise.resolve(null);
    s.applying = true; s.message = ''; s.msgType = 'info';
    syncUpdateViews(s);
    updateApplyTask = (async function () {
      let outcome;
      try {
        const r = (await AS.api('/api/update/apply', { method: 'POST', body: { force: false } })) || {};
        outcome = { ok: true, result: r };
        s.message = r.message || (r.updated ? '已更新源码工作副本' : '已是最新');
        s.msgType = r.updated ? 'ok' : 'info';
        s.checkResult = { ok: true, update_available: false, current: r.current, latest: r.current, branch: r.branch, repo_url: (s.update || {}).repo_url || '', has_checkout: true, checked_at: new Date().toISOString() };
      } catch (e) {
        const error = (e && e.message) || '未知错误';
        outcome = { ok: false, error };
        s.message = '更新失败：' + error; s.msgType = 'bad';
      }
      s.applying = false; updateApplyTask = null;
      syncUpdateViews(s);
      if (typeof AS.refreshLogs === 'function') {
        try { const pending = AS.refreshLogs(); if (pending && typeof pending.catch === 'function') pending.catch(() => {}); } catch (_) {}
      }
      return outcome;
    })();
    return updateApplyTask;
  };
  function runUpdateCheck() { updateFocusIntent = 'check'; return AS.checkForUpdate(); }
  function applyUpdate() { updateFocusIntent = 'apply'; return AS.applyUpdate(); }
  function bindUpdate() {
    const btn = document.getElementById('topUpdateBtn');
    if (btn) {
      btn.setAttribute('aria-haspopup', 'dialog');
      btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); toggleUpdatePopover(); };
    }
    if (!AS.refreshUpdatePill || !AS.refreshUpdatePill.__shellOwned) {
      refreshUpdatePill.__shellOwned = true;
      AS.refreshUpdatePill = refreshUpdatePill;
    }
    refreshUpdatePill();
  }

  /* ---------- boot ---------- */
  function boot() {
    cleanupTitlebar();
    restructureToolbar();
    bindSidebarToggle();
    bindRightSidebarToggle();
    observeRightDockToggle();
    bindUpdate();
    if (AS.settings && AS.settings.update == null) loadUpdateConfig();
    observeView();
    syncTopTabIndicator();
    window.addEventListener('resize', syncTopTabIndicator);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 0));
  else setTimeout(boot, 0);

  /* ---------- public interface for root / sibling modules ---------- */
  AS.shell = {
    refreshUpdatePill,
    openUpdatePopover,
    closeUpdatePopover,
    toggleUpdatePopover,
    syncToolbar,
    syncSidebarToggle,
    syncRightSidebarToggle,
    placeRightDockToggle,
    isRightDockOpen: rightDockOpen,
    setRightDockOpen,
    setRightDockContent,
    syncRightDockFrame
  };
})();
