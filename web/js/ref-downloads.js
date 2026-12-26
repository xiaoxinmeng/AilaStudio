/* Aila Studio · downloads center: real managed download tasks from the local backend */
(function () {
  'use strict';
  const AS = window.AS, state = AS.state, $ = AS.$, $$ = AS.$$, icon = AS.icon, esc = AS.esc;
  const D = AS.downloads = AS.downloads || {};
  /* Discover calls the provider with one request object; keep one implementation. */
  window.AilaRefDownloads = {
    get canDownload() { return available(); },
    get reason() { return D.error || D.reason || ""; },
    start: function (request) {
      const r = request || {};
      if (!r.repo || !r.file) return Promise.reject(new Error("缺少模型仓库或文件名"));
      return D.enqueue(r.repo, r.file, { revision: r.revision || "main" });
    },
    enqueue: function (repo, file, options) { return D.enqueue(repo, file, options); },
    open: function () { return D.open(); }
  };

  const PAUSE_GLYPH = '<svg class="icon dlx-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>';
  const ACTIVE_STATES = ['queued', 'downloading', 'pausing', 'paused', 'cancelling'];
  const STATE_LABEL = { queued: '排队中', downloading: '下载中', pausing: '正在暂停', paused: '已暂停', cancelling: '正在取消', completed: '已完成', failed: '失败' };
  D.snapshot = D.snapshot || null;
  D.error = D.error || '';
  D.reason = D.reason || '';
  D.filter = D.filter || '';
  let pollTimer = null, badgeTimer = null, inflight = false;
  let panelOpener = null;

  const tasks = () => (D.snapshot && Array.isArray(D.snapshot.tasks)) ? D.snapshot.tasks : [];
  const available = () => D.canDownload !== false && !D.error;
  const taskById = id => tasks().find(t => t.id === id) || null;
  const isDone = t => t.state === 'completed';
  const isActive = t => ACTIVE_STATES.indexOf(t.state) >= 0;
  const rootEl = () => $('#downloadsRoot');
  const isOpen = () => { const root = rootEl(); return !!(root && root.querySelector('.dlx-pop:not(.is-closing)')); };

  function fmtSpeed(value) {
    const n = Number(value) || 0;
    if (n <= 0) return '';
    return AS.bytes(n) + '/s';
  }
  function fmtEta(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    if (s < 60) return s + ' 秒';
    const mins = Math.ceil(s / 60);
    if (mins < 60) return mins + ' 分钟';
    const h = Math.floor(mins / 60), m = mins % 60;
    return h + ' 小时' + (m ? ' ' + m + ' 分' : '');
  }
  function fmtWhen(ts) {
    if (!ts) return '';
    try { return new Date(ts * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }); } catch (_) { return ''; }
  }
  function matches(task) {
    const query = (D.filter || '').trim().toLowerCase();
    if (!query) return true;
    const haystack = [task.name, task.repo, task.file, task.file_name, STATE_LABEL[task.state] || task.state, task.error].join(' ').toLowerCase();
    return query.split(/\s+/).every(term => haystack.indexOf(term) >= 0);
  }

  function paintBadge() {
    const badge = $('#downloadBadge');
    if (!badge) return;
    const active = available() ? tasks().filter(isActive).length : 0;
    badge.textContent = String(active);
    badge.classList.toggle('hidden', active === 0);
  }

  D.refresh = async function () {
    if (inflight) return;
    inflight = true;
    const wasAvailable = available();
    try {
      D.snapshot = await AS.api('/api/downloads');
      D.error = '';
    } catch (e) {
      D.error = e && e.message ? e.message : '下载服务不可用';
    } finally {
      inflight = false;
      paintBadge();
      if (isOpen()) renderPanel();
      if (wasAvailable !== available()) { try { window.dispatchEvent(new Event('aila:downloads-ready')); } catch (_) {} }
    }
  };

  function startPoll() {
    stopPoll();
    pollTimer = setInterval(() => {
      if (!isOpen()) { stopPoll(); return; }
      if (document.hidden) return;
      const menu = $('#menuRoot');
      if (menu && menu.children.length) return;
      if (document.activeElement && document.activeElement.id === 'dlxFilter') return;
      D.refresh();
    }, 1000);
  }
  function stopPoll() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }

  D.open = function () {
    const root = rootEl();
    if (!root) return;
    if (AS.closeMenus) AS.closeMenus();
    if (state.ui.paramsOpen && AS.setRightSidebar) AS.setRightSidebar(false);
    const active = document.activeElement;
    const opener = active && active !== document.body ? active : null;
    const stale = root.querySelector('.dlx-pop.is-closing'); if (stale) stale.remove();
    const created = !root.querySelector('.dlx-pop');
    if (created) { panelOpener = opener; renderPanel(); }
    const filter = created && $('#dlxFilter');
    if (filter) { try { filter.focus({ preventScroll: true }); } catch (_) { try { filter.focus(); } catch (__) {} } }
    startPoll();
    D.refresh();
  };
  D.openPanel = D.open;
  D.close = function () {
    stopPoll(); const root = rootEl(), el = root && root.querySelector('.dlx-pop'); if (!el) return;
    if (AS.animateDismiss) AS.animateDismiss(el, function () { if (root.querySelector('.dlx-pop') === el) root.replaceChildren(); });
    else root.replaceChildren();
  };

  AS.toggleDownloads = function () { if (isOpen()) D.close(); else D.open(); };
  AS.renderDownloads = function () { D.open(); };

  function ongoingSub(task) {
    const bits = [task.file_name || task.file];
    if (task.state === 'queued') bits.push('排队中');
    else if (task.state === 'pausing') bits.push('正在暂停…');
    else if (task.state === 'cancelling') bits.push('正在取消…');
    else if (task.state === 'paused') bits.push('已暂停');
    else if (task.state === 'failed') bits.push('失败');
    else bits.push('下载中');
    if (task.downloaded_bytes > 0 || task.state === 'paused') {
      bits.push(task.total_bytes ? AS.bytes(task.downloaded_bytes) + ' / ' + AS.bytes(task.total_bytes) : AS.bytes(task.downloaded_bytes) + ' / 大小未知');
    }
    if (task.state === 'downloading' && task.speed_bps > 0) {
      bits.push(fmtSpeed(task.speed_bps));
      if (task.eta_seconds != null) bits.push('剩余 ' + fmtEta(task.eta_seconds));
    }
    return bits.join(' · ');
  }

  function ongoingRow(task, stale) {
    const pct = task.progress == null ? null : Math.max(0, Math.min(100, task.progress * 100));
    const failed = task.state === 'failed';
    const cancelling = task.state === 'cancelling';
    const paused = task.state === 'paused';
    const actions = [];
    if (!stale && failed) {
      actions.push('<button class="icon-btn" data-act="retry" title="重试" aria-label="重试">' + icon('refresh') + '</button>');
      actions.push('<button class="icon-btn" data-act="remove" title="从列表移除" aria-label="从列表移除">' + icon('x') + '</button>');
    } else if (!stale && !cancelling) {
      actions.push('<button class="dlx-round" data-act="cancel" title="取消下载" aria-label="取消下载">' + icon('x') + '</button>');
      if (paused) actions.push('<button class="dlx-round primary" data-act="resume" title="继续下载" aria-label="继续下载">' + icon('play') + '</button>');
      else if (task.state === 'downloading') actions.push('<button class="dlx-round primary" data-act="pause" title="暂停下载" aria-label="暂停下载">' + PAUSE_GLYPH + '</button>');
      else if (task.state === 'queued') actions.push('<button class="dlx-round" data-act="pause" title="暂停排队" aria-label="暂停排队">' + PAUSE_GLYPH + '</button>');
    }
    return '<div class="dlx-item' + (stale ? ' is-stale' : '') + '" data-task="' + esc(task.id) + '"' + (stale ? ' aria-disabled="true"' : '') + '>' +
      '<div class="dlx-ico' + (failed ? ' failed' : '') + '">' + icon(failed ? 'alert' : 'cube') + '</div>' +
      '<div class="dlx-main">' +
        '<div class="dlx-name" title="' + esc(task.repo + ' / ' + task.file) + '">' + esc(task.name) + '</div>' +
        '<div class="dlx-sub">' + esc(ongoingSub(task)) + '</div>' +
        (failed ? '<div class="dlx-error">' + esc(task.error || '下载失败') + '</div>' : '<div class="dlx-progress' + (pct == null ? ' indeterminate' : '') + '"' + (pct == null ? '' : ' role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(pct) + '"') + '><i' + (pct == null ? '' : ' style="width:' + pct.toFixed(1) + '%"') + '></i></div>') +
      '</div>' +
      '<div class="dlx-actions">' + actions.join('') + '</div>' +
    '</div>';
  }

  function completedRow(task, stale) {
    const exists = task.file_exists !== false;
    const sub = [task.file_name, task.total_bytes ? AS.bytes(task.total_bytes) : '', fmtWhen(task.completed_at)].filter(Boolean).join(' · ') + (exists ? '' : ' · 文件已不存在');
    return '<div class="dlx-item' + (stale ? ' is-stale' : '') + '" data-task="' + esc(task.id) + '"' + (stale ? ' aria-disabled="true"' : '') + '>' +
      '<div class="dlx-ico done">' + icon(exists ? 'cube' : 'alert') + '</div>' +
      '<div class="dlx-main"><div class="dlx-name" title="' + esc(task.repo + ' / ' + task.file) + '">' + esc(task.name) + '</div>' +
      '<div class="dlx-sub' + (exists ? '' : ' is-missing') + '">' + esc(sub) + '</div></div>' +
      '<div class="dlx-actions">' + (stale ? '' :
        (exists ? '<button class="icon-btn" data-act="reveal" title="打开文件位置" aria-label="打开文件位置">' + icon('folder') + '</button>' : '') +
        '<button class="icon-btn" data-act="menu" title="更多操作" aria-label="更多操作">' + icon('more') + '</button>') + '</div>' +
    '</div>';
  }

  function emptyState() {
    return '<div class="dlx-empty">' + icon('download') + '<strong>暂无下载任务</strong><span>从模型搜索中选择文件下载，进度与完成历史会显示在这里。</span></div>';
  }

  function errorState() {
    return '<div class="dlx-empty dlx-error-state">' + icon('alert') + '<strong>下载服务不可用</strong><span>' + esc(D.error || '无法连接本地服务') + '</span><button class="btn outline sm" id="dlxRetry">重试</button></div>';
  }
  function staleBanner() {
    return '<div class="dlx-stale" role="alert">' + icon('alert', 'sm') +
      '<div class="dlx-stale-main"><strong>下载服务暂时不可用，以下为上次同步的过期记录</strong><span>' + esc(D.error) + '</span></div>' +
      '<button type="button" class="btn outline xs" id="dlxRetry">重试</button></div>';
  }

  function panelHTML() {
    const all = tasks();
    const visible = all.filter(matches);
    const ongoing = visible.filter(t => !isDone(t));
    const completed = visible.filter(isDone);
    const dir = (D.snapshot && D.snapshot.download_dir) || '';
    const stale = !!D.error && !!D.snapshot && all.length > 0;
    let body = '';
    if (D.error && (!D.snapshot || !all.length)) body = errorState();
    else if (!all.length) body = emptyState();
    else if (!visible.length) body = (stale ? staleBanner() : '') + '<div class="dlx-empty"><strong>没有匹配的下载任务</strong><span>调整筛选关键词后再试。</span></div>';
    else {
      if (stale) body += staleBanner();
      if (ongoing.length) {
        body += '<div class="dlx-sec-head"><span>进行中</span><span class="dlx-count">' + ongoing.length + '</span></div>' + ongoing.map(t => ongoingRow(t, stale)).join('');
      }
      if (completed.length) {
        body += '<div class="dlx-sec-head"><span>已完成</span><span class="dlx-count">' + completed.length + '</span><span class="grow"></span>' + (stale ? '' : '<button class="dlx-clear" id="dlxClearDone">清除</button>') + '</div>' + completed.map(t => completedRow(t, stale)).join('');
      }
    }
    return '<div class="dlx-head"><h3>下载</h3><span class="grow"></span>' +
      '<button class="icon-btn" id="dlxOpenDir" title="打开下载文件夹' + (dir ? ' · ' + esc(dir) : '') + '" aria-label="打开下载文件夹">' + icon('folder') + '</button>' +
      '<button class="icon-btn" id="dlxClose" title="关闭" aria-label="关闭">' + icon('x') + '</button></div>' +
      '<div class="dlx-search">' + icon('search') + '<input id="dlxFilter" placeholder="筛选下载任务..." value="' + esc(D.filter) + '" aria-label="筛选下载任务">' +
      '<button class="dlx-filter-clear' + (D.filter ? '' : ' hidden') + '" id="dlxClearFilter" title="清除筛选" aria-label="清除筛选">' + icon('x', 'sm') + '</button></div>' +
      '<div class="dlx-body">' + body + '</div>';
  }

  function capturePanelFocus(root) {
    const el = document.activeElement;
    if (!el || !root.contains(el)) return null;
    if (el.id === 'dlxFilter') return { kind: 'filter', start: el.selectionStart, end: el.selectionEnd };
    const item = el.closest ? el.closest('[data-task]') : null;
    if (item && root.contains(item) && el.dataset && el.dataset.act) return { kind: 'act', task: item.dataset.task, act: el.dataset.act };
    if (el.id) return { kind: 'id', value: el.id };
    return null;
  }
  function panelAction(root, taskId, actName) {
    const item = $$('[data-task]', root).find(node => node.dataset.task === taskId);
    if (!item || !item.querySelectorAll) return null;
    return Array.from(item.querySelectorAll('[data-act]')).find(btn => btn.dataset.act === actName) || null;
  }
  function restorePanelFocus(state, root) {
    if (!state) return;
    let el = null;
    if (state.kind === 'filter') el = $('#dlxFilter');
    else if (state.kind === 'id') el = $('#' + state.value);
    else if (state.kind === 'act') {
      el = panelAction(root, state.task, state.act);
      if (!el) {
        const successors = { resume: ['pause', 'cancel'], retry: ['pause', 'resume'], pause: ['resume', 'pause', 'cancel'] }[state.act] || [];
        for (const name of successors) { el = panelAction(root, state.task, name); if (el) break; }
      }
    }
    if (!el && state.kind === 'id' && state.value === 'dlxClearFilter') el = $('#dlxFilter');
    if (!el) el = $('#dlxFilter');
    if (!el) return;
    try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (__) {} }
    if (state.kind === 'filter') {
      const end = state.end == null ? el.value.length : state.end;
      const start = state.start == null ? end : state.start;
      try { el.setSelectionRange(start, end); } catch (_) {}
    }
  }
  function renderPanel() {
    const root = rootEl(), btn = $('#downloadsBtn');
    if (!root || !btn) return;
    const rect = btn.getBoundingClientRect();
    const focus = capturePanelFocus(root);
    const body = root.querySelector('.dlx-body');
    const scrollTop = body ? body.scrollTop : 0;
    root.innerHTML = '<div class="downloads-popover dlx-pop" role="dialog" aria-label="下载中心" style="position:fixed;top:' + Math.round(rect.bottom + 6) + 'px;right:' + Math.max(8, innerWidth - rect.right) + 'px">' + panelHTML() + '</div>';
    const pop = root.querySelector('.dlx-pop');
    if (pop && panelOpener) pop.__opener = panelOpener;
    bindPanel(root);
    const nextBody = root.querySelector('.dlx-body');
    if (nextBody) nextBody.scrollTop = scrollTop;
    restorePanelFocus(focus, root);
  }

  function bindPanel(root) {
    const close = $('#dlxClose'); if (close) close.onclick = () => D.close();
    const openDir = $('#dlxOpenDir');
    if (openDir) openDir.onclick = async () => { try { await AS.api('/api/downloads/open-dir', { method: 'POST', body: {} }); } catch (e) { AS.toast('无法打开下载文件夹：' + e.message, 'error'); } };
    const filter = $('#dlxFilter');
    if (filter) {
      filter.oninput = () => { D.filter = filter.value; renderPanel(); };
      filter.onkeydown = e => { if (e.key === 'Escape' && D.filter) { e.stopPropagation(); D.filter = ''; renderPanel(); } };
    }
    const clearFilter = $('#dlxClearFilter');
    if (clearFilter) clearFilter.onclick = () => { D.filter = ''; renderPanel(); };
    const clear = $('#dlxClearDone');
    if (clear) clear.onclick = async () => {
      try { const result = await AS.api('/api/downloads/clear', { method: 'POST', body: {} }); if (result && result.snapshot) D.snapshot = result.snapshot; AS.toast('已清除完成记录，文件仍保留在下载目录', 'ok'); await D.refresh(); }
      catch (e) { AS.toast('清除失败：' + e.message, 'error'); }
    };
    const retry = $('#dlxRetry'); if (retry) retry.onclick = () => D.refresh();
    $$('[data-act]', root).forEach(button => {
      button.onclick = event => {
        event.stopPropagation();
        const item = button.closest('[data-task]');
        act(item && item.dataset.task, button.dataset.act, button);
      };
    });
  }

  async function act(id, action, button) {
    const task = taskById(id);
    if (!task || !action) return;
    try {
      if (action === 'menu') { openRowMenu(task, button); return; }
      if (action === 'reveal') { await AS.api('/api/downloads/' + encodeURIComponent(id) + '/reveal', { method: 'POST', body: {} }); return; }
      if (action === 'remove') { await AS.api('/api/downloads/' + encodeURIComponent(id), { method: 'DELETE' }); AS.toast('已从列表移除', 'ok'); }
      else if (action === 'cancel') { await AS.api('/api/downloads/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} }); AS.toast('已取消下载', 'ok'); }
      else if (action === 'pause') await AS.api('/api/downloads/' + encodeURIComponent(id) + '/pause', { method: 'POST', body: {} });
      else if (action === 'resume') await AS.api('/api/downloads/' + encodeURIComponent(id) + '/resume', { method: 'POST', body: {} });
      else if (action === 'retry') { await AS.api('/api/downloads/' + encodeURIComponent(id) + '/retry', { method: 'POST', body: {} }); AS.toast('已重新加入下载队列', 'ok'); }
      await D.refresh();
    } catch (e) { AS.toast('操作失败：' + e.message, 'error', 4000); }
  }

  function openRowMenu(task, button) {
    const rect = button.getBoundingClientRect();
    const items = [
      { label: '打开文件位置', icon: 'folder', onClick: () => act(task.id, 'reveal') },
      { label: '复制文件路径', icon: 'copy', onClick: () => AS.copy(task.dest, '已复制文件路径') },
    ];
    if (task.file_exists) items.push({ divider: true }, { label: '删除已下载文件', icon: 'trash', danger: true, onClick: async () => {
      const ok = await AS.confirm('删除已下载文件', '将删除“' + task.file_name + '”及其下载记录，此操作不可撤销。', '删除', true);
      if (!ok) return;
      try { await AS.api('/api/downloads/' + encodeURIComponent(task.id) + '?file=1', { method: 'DELETE' }); AS.toast('已删除下载文件', 'ok'); await D.refresh(); }
      catch (e) { AS.toast('删除失败：' + e.message, 'error'); }
    } });
    items.push({ label: '从列表移除', icon: 'x', onClick: async () => { try { await AS.api('/api/downloads/' + encodeURIComponent(task.id), { method: 'DELETE' }); await D.refresh(); } catch (e) { AS.toast('移除失败：' + e.message, 'error'); } } });
    AS.openMenu(items, rect.left, rect.bottom + 4, { align: 'right', minWidth: 190 });
  }

  D.enqueue = async function (repo, file, options) {
    const opts = options || {};
    try {
      const result = await AS.api('/api/downloads', { method: 'POST', body: { repo: repo, file: file, revision: opts.revision || 'main', use_proxy: state.prefs.hfProxy === true } });
      AS.toast('已加入下载队列', 'ok');
      if (state.prefs.openDownloadsOnStart === true) D.open();
      await D.refresh();
      return result.task;
    } catch (e) {
      AS.toast('无法开始下载：' + e.message, 'error', 5000);
      throw e;
    }
  };

  document.addEventListener('mousedown', event => {
    if (!isOpen()) return;
    if (event.target.closest('.dlx-pop') || event.target.closest('#downloadsBtn') || event.target.closest('#menuRoot')) return;
    D.close();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !isOpen()) return;
    const menu = $('#menuRoot');
    if (menu && menu.children.length) return;
    D.close();
  });

  function boot() {
    D.refresh();
    if (!badgeTimer) badgeTimer = setInterval(() => { if (!document.hidden) D.refresh(); }, 20000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 900));
  else setTimeout(boot, 900);
})();
