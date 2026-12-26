/* Aila Studio · Discover / Model Search (reference layout)
   Owns the three-column Discover view and overrides the AS.discover* hooks from pages.js.
   Data comes only from /api/discover/search and /api/discover/model; no model, README,
   size or download state is hard-coded. */
(function () {
  'use strict';
  const AS = window.AS;
  if (!AS || AS._refDiscoverInstalled) return;
  AS._refDiscoverInstalled = true;
  const $ = AS.$, $$ = AS.$$, esc = AS.esc, icon = AS.icon;
  const d = AS.discover = AS.discover || {};
  const PREF_KEY = 'aila-discover-prefs-v1';

  /* ---------- persisted filters ---------- */
  function readPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      return raw && typeof raw === 'object' ? raw : {};
    } catch (_) { return {}; }
  }
  const saved = readPrefs();
  d.prefs = {
    gguf: saved.gguf !== false,
    fits: !!saved.fits,
    sort: ['relevance', 'likes', 'downloads', 'modified'].indexOf(saved.sort) >= 0 ? saved.sort : 'relevance'
  };
  d.sort = d.prefs.sort;
  d.query = typeof d.query === 'string' ? d.query : '';
  d.results = Array.isArray(d.results) ? d.results : [];
  d.selected = d.selected || '';
  d.detail = d.detail || null;
  d.detailLoading = !!d.detailLoading;
  d.detailError = d.detailError || '';
  d.error = d.error || '';
  d.loading = !!d.loading;
  d.searched = !!d.searched;
  d.requestId = 0;
  d.detailRequestId = 0;
  d.detailCache = new Map();
  d.authorCache = new Map();
  d.moreFrom = { author: '', loading: false, error: '', items: [], tried: false };
  d.hardware = { info: null, loading: false, error: '' };
  d.quant = d.quant || '';
  d.readmeExpanded = false;
  d.lastQuery = null;
  d.lastSort = null;

  function savePrefs() {
    try { localStorage.setItem(PREF_KEY, JSON.stringify(d.prefs)); } catch (_) {}
  }

  /* ---------- formatting ---------- */
  function nfmt(n) { return (Number(n) || 0).toLocaleString('en-US'); }
  function nshort(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'K';
    return String(n);
  }
  function ago(iso) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    if (!isFinite(t)) return String(iso).slice(0, 10);
    const days = Math.floor(Math.max(0, Date.now() - t) / 86400000);
    if (days <= 0) return '今天';
    if (days === 1) return '昨天';
    if (days < 30) return days + ' 天前';
    if (days < 365) return Math.floor(days / 30) + ' 个月前';
    return Math.floor(days / 365) + ' 年前';
  }
  function authorOf(id) { return String(id || '').split('/')[0] || ''; }
  function shortName(id) { const p = String(id || '').split('/'); return p.length > 1 ? p[1] : (p[0] || ''); }
  function hueOf(s) { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.codePointAt(0)) % 360; return h; }

  const PIPELINES = {
    'text-generation': '文本生成', 'image-text-to-text': '图文理解', 'text-to-image': '图像生成',
    'automatic-speech-recognition': '语音识别', 'feature-extraction': '特征提取',
    'sentence-similarity': '句向量', 'text-classification': '文本分类', 'text-to-speech': '语音合成',
    'image-to-text': '图像理解', 'any-to-any': '多模态'
  };
  function pipelineLabel(p) { return p ? (PIPELINES[p] || p) : ''; }

  const CAP_DEFS = [
    { label: '视觉', icon: 'eye', re: /(^|[-_])(vision|multimodal|image-text-to-text|image-to-text|any-to-any)([-_]|$)/i },
    { label: '工具调用', icon: 'wrench', re: /(function-calling|tool-calling|tool_use|tools|agent)/i },
    { label: '推理', icon: 'zap', re: /(reasoning|thinking|chain-of-thought)/i },
    { label: '向量', icon: 'branch', re: /(feature-extraction|sentence-similarity|embedding)/i },
    { label: '音频', icon: 'monitor', re: /(^|[-_])(audio|speech|asr|tts)([-_]|$)/i }
  ];
  function capsOf(tags) {
    const list = (tags || []).map(String);
    const out = [];
    for (const c of CAP_DEFS) if (list.some(t => c.re.test(t))) out.push(c);
    return out;
  }

  function formatOf(r) {
    const tags = (r && r.tags) || [];
    if (tags.some(t => /^gguf$/i.test(t)) || /gguf/i.test((r && r.id) || '')) return 'GGUF';
    if (tags.some(t => /^safetensors$/i.test(t))) return 'Safetensors';
    if (tags.some(t => /^mlx$/i.test(t))) return 'MLX';
    if (tags.some(t => /^onnx$/i.test(t))) return 'ONNX';
    return '';
  }
  function isGguf(r) { return formatOf(r) === 'GGUF'; }

  function paramCount(id) {
    const s = String(id || '');
    const moe = s.match(/(\d+(?:\.\d+)?)\s*[xX]\s*(\d+(?:\.\d+)?)\s*[bB](?![A-Za-z0-9])/);
    if (moe) return parseFloat(moe[1]) * parseFloat(moe[2]);
    const m = s.match(/(?:^|[^0-9A-Za-z])(\d+(?:\.\d+)?)\s*[bB](?![A-Za-z0-9])/);
    return m ? parseFloat(m[1]) : 0;
  }
  function capacityGb() {
    const info = d.hardware.info;
    if (!info) return 0;
    const avail = Number(info.memory_available) || Number(info.memory_total) || 0;
    const vram = Number(info.vram_total) || 0;
    const gb = (avail + vram) / 1073741824;
    return gb > 0 ? gb : 0;
  }
  function estimateGb(id) {
    const p = paramCount(id);
    return p ? p * 0.7 + 1.5 : 0;
  }

  /* ---------- hardware (real /api/system) ---------- */
  function hardwareText() {
    if (d.hardware.loading) return '正在读取本机硬件…';
    if (d.hardware.error) return '硬件信息不可用：' + d.hardware.error;
    const i = d.hardware.info;
    if (!i) return '尚未读取本机硬件';
    const parts = [];
    if (i.memory_available || i.memory_total) parts.push('可用内存 ' + AS.bytes(i.memory_available || i.memory_total));
    if (i.vram_total) parts.push((i.gpu_name ? i.gpu_name + ' · ' : '') + AS.bytes(i.vram_total) + ' 显存');
    if (!parts.length && i.cpu_name) parts.push(i.cpu_name);
    return parts.length ? parts.join(' · ') : '未检测到可用硬件信息';
  }
  function paintHardware() {
    const line = $('[data-rd-hw]');
    if (line) line.textContent = hardwareText();
    const retry = $('#rdHwRetry'); if (retry) retry.hidden = !d.hardware.error;
    const box = $('#rdFit');
    if (box) {
      const can = !!d.hardware.info && capacityGb() > 0;
      box.disabled = !can;
      box.title = can
        ? '按模型名中的参数量与 4-bit 量化粗略估算，只隐藏明显超出本机内存 + 显存的模型'
        : (d.hardware.error || (d.hardware.loading ? '正在读取本机硬件信息' : (!d.hardware.info ? '尚未读取本机硬件信息' : '后端未返回可用的内存或显存容量')));
    }
  }
  async function ensureHardware() {
    if (d.hardware.loading || d.hardware.info) return;
    d.hardware.loading = true;
    d.hardware.error = '';
    paintHardware();
    try { d.hardware.info = await AS.api('/api/system'); }
    catch (e) { d.hardware.error = (e && e.message) || '读取失败'; }
    d.hardware.loading = false;
    paintHardware();
    if (d.hardware.info && d.prefs.fits && AS.state.view === 'discover') renderDiscover();
  }

  function visibleResults() {
    let rows = d.results.slice();
    if (d.prefs.gguf) rows = rows.filter(isGguf);
    const cap = capacityGb();
    if (d.prefs.fits && cap > 0) rows = rows.filter(r => { const est = estimateGb(r.id); return !est || est <= cap; });
    return rows;
  }

  /* ---------- search ---------- */
  AS.fetchDiscover = async function (opts) {
    opts = opts || {};
    const q = opts.query != null ? String(opts.query) : d.query;
    const sort = opts.sort || d.sort;
    const limit = Math.max(1, Math.min(40, Number(opts.limit) || 40));
    const res = await AS.api('/api/discover/search?q=' + encodeURIComponent(q.trim()) + '&sort=' + encodeURIComponent(sort) + '&limit=' + limit, opts.signal ? { signal: opts.signal } : {});
    return Array.isArray(res && res.data) ? res.data : [];
  };

  let searchAbort = null;
  let searchTimer = null;
  let activeSearchQuery = '';
  let activeSearchSort = '';
  function clearScheduledSearch() { if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; } }
  async function runSearch(opts) {
    opts = opts || {};
    if (AS.state.view !== 'discover' && !opts.force) return;
    const q = opts.query != null ? String(opts.query) : d.query;
    const key = q.trim(), sort = d.sort;
    if (d.loading && key === activeSearchQuery && sort === activeSearchSort && !opts.force) return;
    clearScheduledSearch();
    d.query = q;
    d.searched = true;
    d.error = '';
    d.loading = true;
    activeSearchQuery = key;
    activeSearchSort = sort;
    const rid = ++d.requestId;
    if (searchAbort) { try { searchAbort.abort(); } catch (_) {} }
    searchAbort = new AbortController();
    renderDiscover();
    try {
      const rows = await AS.fetchDiscover({ query: q, sort: sort, limit: 40, signal: searchAbort.signal });
      if (rid !== d.requestId) return;
      d.results = rows;
      d.lastQuery = key;
      d.lastSort = sort;
      if (!rows.some(r => r.id === d.selected)) {
        d.selected = rows.length ? rows[0].id : '';
        d.detail = null;
        d.detailError = '';
        d.quant = '';
        if (d.selected) runDetail(d.selected);
      }
    } catch (e) {
      if (rid !== d.requestId || (e && e.name === 'AbortError')) return;
      d.results = [];
      d.selected = '';
      d.detail = null;
      d.detailError = '';
      d.error = e && e.code === 'discover_unreachable' ? (e.message || '无法连接 Hugging Face') : ((e && e.message) || '搜索失败');
    }
    activeSearchQuery = '';
    activeSearchSort = '';
    d.loading = false;
    if (AS.state.view === 'discover') renderDiscover();
  }

  function scheduleSearch() {
    clearScheduledSearch();
    searchTimer = setTimeout(function () {
      searchTimer = null;
      const q = String(d.query || '').trim();
      if (d.loading && q === activeSearchQuery && d.sort === activeSearchSort) return;
      if (!d.loading && !d.error && q === d.lastQuery && d.sort === d.lastSort) return;
      runSearch();
    }, 380);
  }

  /* ---------- detail ---------- */
  async function runDetail(repo) {
    repo = String(repo || '');
    if (!repo) return;
    if (AS.state.view !== 'discover') return;
    const rid = ++d.detailRequestId;
    d.selected = repo;
    d.readmeExpanded = false;
    d.quant = '';
    if (d.detailCache.has(repo)) {
      d.detail = d.detailCache.get(repo);
      d.detailLoading = false;
      d.detailError = '';
      ensureMoreFrom(authorOf(repo));
      renderDiscover();
      return;
    }
    d.detail = null;
    d.detailError = '';
    d.detailLoading = true;
    d.moreFrom = { author: authorOf(repo), loading: false, error: '', items: [], tried: false };
    renderDiscover();
    try {
      const m = await AS.api('/api/discover/model?repo=' + encodeURIComponent(repo));
      if (rid !== d.detailRequestId) return;
      d.detail = m;
      d.detailCache.set(repo, m);
      ensureMoreFrom(authorOf(repo));
    } catch (e) {
      if (rid !== d.detailRequestId) return;
      d.detailError = e && e.code === 'discover_gated' ? '该仓库需要登录或授权，无法读取模型卡。' : ((e && e.message) || '读取模型详情失败');
    }
    d.detailLoading = false;
    if (AS.state.view === 'discover') renderDiscover();
  }

  /* ---------- more from creator ---------- */
  function ensureMoreFrom(author) {
    if (!author) return;
    const cached = d.authorCache.get(author);
    if (cached) {
      d.moreFrom = { author: author, loading: false, error: cached.error || '', items: cached.items || [], tried: true };
      paintMoreFrom();
      return;
    }
    if (d.moreFrom.loading && d.moreFrom.author === author) return;
    d.moreFrom = { author: author, loading: true, error: '', items: [], tried: true };
    paintMoreFrom();
    AS.fetchDiscover({ query: author, sort: 'downloads', limit: 40 }).then(rows => {
      const items = rows.filter(r => authorOf(r.id) === author && r.id !== d.selected).slice(0, 5);
      d.authorCache.set(author, { items: items });
      if (d.moreFrom.author === author) {
        d.moreFrom = { author: author, loading: false, error: '', items: items, tried: true };
        paintMoreFrom();
      }
    }).catch(e => {
      const msg = (e && e.message) || '读取失败';
      d.authorCache.set(author, { items: [], error: msg });
      if (d.moreFrom.author === author) {
        d.moreFrom = { author: author, loading: false, error: msg, items: [], tried: true };
        paintMoreFrom();
      }
    });
  }
  function moreFromInner() {
    const m = d.moreFrom;
    if (!m.author) return '';
    let body;
    if (m.loading) body = '<div class="rd-more-state"><span class="rd-spinner"></span>正在读取更多模型…</div>';
    else if (m.error) body = '<div class="rd-more-state">' + esc(m.error) + ' <button type="button" class="rd-link" id="rdMoreRetry">重试</button></div>';
    else if (m.items.length) body = '<div class="rd-more-list">' + m.items.map(r => '<button type="button" class="rd-more-row" data-rd-more-repo="' + esc(r.id) + '"><span class="rd-more-name">' + esc(shortName(r.id)) + '</span><span class="rd-grow"></span><span class="rd-more-num">' + icon('download', 'sm') + nshort(r.downloads) + '</span><span class="rd-more-num">' + icon('heart', 'sm') + nshort(r.likes) + '</span></button>').join('') + '</div>';
    else body = '<div class="rd-more-state">没有更多来自该创建者的模型。</div>';
    return '<h3 class="rd-section-title">More from ' + esc(m.author) + '</h3>' + body;
  }
  function paintMoreFrom() {
    const host = $('[data-rd-more]');
    if (!host) return;
    host.innerHTML = moreFromInner();
    bindMore(host);
  }

  /* ---------- downloads namespace ---------- */
  function downloadsProvider() {
    const p = window.AilaRefDownloads;
    if (!p || typeof p.start !== 'function') return null;
    return { start: p.start.bind(p), can: p.canDownload !== false, reason: p.reason || '' };
  }
  function startDownload(entry) {
    const prov = downloadsProvider();
    const m = d.detail;
    if (!prov || !prov.can || !m || !entry || entry.split || !entry.file) return Promise.resolve(null);
    try { return Promise.resolve(prov.start({ repo: m.id, file: entry.file.name })); }
    catch (e) { return Promise.reject(e); }
  }

  function ggufFiles(m) {
    return ((m && m.files) || []).filter(f => /\.gguf$/i.test(String(f.name || ''))).map(f => {
      const name = String(f.name);
      const base = name.split('/').pop();
      const split = base.match(/^(.*)-(\d+)-of-(\d+)\.gguf$/i);
      const stem = split ? split[1] : base.slice(0, -5);
      const qm = stem.match(/(?:^|[-_.])((?:I?Q\d[\w.]*|F16|BF16|F32|FP16|FP32))$/i);
      const quant = qm ? qm[1].toUpperCase() : 'GGUF';
      const prefix = name.slice(0, name.length - base.length);
      return {
        name: name, base: base, quant: quant, split: !!split,
        splitIndex: split ? Number(split[2]) : 0, splitTotal: split ? Number(split[3]) : 0,
        key: split ? 'split:' + prefix + stem : quant
      };
    }).sort((a, b) => a.quant.localeCompare(b.quant) || a.base.localeCompare(b.base));
  }
  function quantOptions(files) {
    const groups = new Map();
    for (const f of files) {
      if (!groups.has(f.key)) groups.set(f.key, []);
      groups.get(f.key).push(f);
    }
    return Array.from(groups.values()).map(list => {
      list.sort((a, b) => a.splitIndex - b.splitIndex || a.base.localeCompare(b.base));
      const first = list[0], split = first.split;
      let complete = true, reason = '';
      if (split) {
        const nums = list.map(f => f.splitIndex).sort((a, b) => a - b);
        const total = first.splitTotal;
        complete = total > 1 && list.every(f => f.splitTotal === total) && nums.length === total && nums.every((n, i) => n === i + 1);
        reason = complete
          ? '此量化为 ' + total + ' 个分片，当前下载接口一次只能提交一个文件，已禁用以避免只下载部分分片'
          : '分片不完整或命名不一致（找到 ' + list.length + ' 个文件），无法作为完整模型下载';
      }
      return { key: first.key, quant: first.quant, file: first, files: list, split: split, complete: complete, reason: reason };
    }).sort((a, b) => a.quant.localeCompare(b.quant) || Number(a.split) - Number(b.split) || a.file.base.localeCompare(b.file.base));
  }
  function activeQuantEntry() {
    const opts = d.detail ? quantOptions(ggufFiles(d.detail)) : [];
    return opts.find(o => o.key === d.quant) || opts.find(o => !o.split) || opts[0] || null;
  }
  function downloadAvailability(entry, prov) {
    if (entry && entry.split) return { can: false, label: '分片暂不可下载', reason: entry.reason };
    if (!prov) return { can: false, label: '下载不可用', reason: '下载后端尚未接入' };
    if (!prov.can) return { can: false, label: '下载不可用', reason: prov.reason || '下载管理器当前不可用' };
    return { can: true, label: '下载', reason: '' };
  }
  function downloadFileHtml(entry) {
    return icon('file', 'sm') + '<span>' + esc(entry.file.name) + (entry.files.length > 1 ? '（共 ' + entry.files.length + ' 个分片）' : '') + '</span>';
  }
  function paintDownloadOption() {
    const entry = activeQuantEntry();
    if (!entry) return;
    const avail = downloadAvailability(entry, downloadsProvider());
    const host = $('[data-rd-file]');
    if (host) host.innerHTML = downloadFileHtml(entry);
    const btn = $('#rdDownload');
    if (btn) {
      btn.disabled = !avail.can;
      btn.title = avail.can ? '' : avail.reason;
      btn.innerHTML = icon('download', 'sm') + esc(avail.label);
    }
    const note = $('[data-rd-note]');
    if (note) {
      note.hidden = avail.can;
      note.textContent = avail.can ? '' : avail.reason + '。可通过 Model Card 在 Hugging Face 获取文件，放入本地模型目录后在模型库重新扫描。';
    }
  }

  /* ---------- rendering: left ---------- */
  function leftHtml() {
    const sorts = [['relevance', '最佳匹配'], ['likes', '最多点赞'], ['downloads', '最多下载'], ['modified', '最近更新']];
    return '<aside class="rd-filters" aria-label="筛选与排序">'
      + '<div class="rd-group"><h3 class="rd-label">FORMAT</h3>'
      + '<label class="rd-check"><input type="checkbox" id="rdFmtGguf"' + (d.prefs.gguf ? ' checked' : '') + '><span>GGUF</span></label>'
      + '</div>'
      + '<div class="rd-group"><h3 class="rd-label">HARDWARE</h3>'
      + '<label class="rd-check"><input type="checkbox" id="rdFit"' + (d.prefs.fits ? ' checked' : '') + '><span>Fits on this device</span></label>'
      + '<div class="rd-hw"><span data-rd-hw>' + esc(hardwareText()) + '</span>'
      + ' <button type="button" class="rd-link" id="rdHwRetry"' + (d.hardware.error ? '' : ' hidden') + '>重试</button></div>'
      + '</div>'
      + '<div class="rd-group"><h3 class="rd-label">排序依据</h3><div class="rd-sort" role="listbox" aria-label="排序方式">'
      + sorts.map(s => '<button type="button" class="rd-sort-item' + (d.sort === s[0] ? ' is-active' : '') + '" data-rd-sort="' + s[0] + '" role="option" aria-selected="' + (d.sort === s[0]) + '"><span>' + s[1] + '</span>' + (d.sort === s[0] ? icon('check', 'sm') : '') + '</button>').join('')
      + '</div></div>'
      + '</aside>';
  }

  /* ---------- rendering: middle ---------- */
  function logoHtml(id) {
    const org = authorOf(id);
    const letter = (org || '?').slice(0, 1).toUpperCase();
    return '<span class="rd-logo" style="--rd-h:' + hueOf(org) + '" aria-hidden="true"><span>' + esc(letter) + '</span></span>';
  }
  function rowHtml(r) {
    const active = d.selected === r.id;
    const caps = capsOf(r.tags);
    const fmt = formatOf(r);
    const sub = [pipelineLabel(r.pipeline), r.library || ''].filter(Boolean).join(' · ');
    return '<button type="button" class="rd-row' + (active ? ' is-active' : '') + '" data-rd-repo="' + esc(r.id) + '" aria-pressed="' + active + '">'
      + logoHtml(r.id)
      + '<span class="rd-row-main">'
      + '<span class="rd-row-name"><span class="rd-name">' + esc(r.id) + '</span>'
      + (r.gated ? '<span class="rd-gate" title="需要授权访问">' + icon('lock', 'sm') + '</span>' : '')
      + (fmt ? '<span class="rd-fmt">' + esc(fmt) + '</span>' : '')
      + '</span>'
      + '<span class="rd-row-sub">' + esc(sub || '未提供模型类型信息') + '</span>'
      + (caps.length ? '<span class="rd-row-caps">' + caps.map(c => '<span class="rd-cap">' + icon(c.icon, 'sm') + c.label + '</span>').join('') + '</span>' : '')
      + '</span>'
      + '<span class="rd-row-end">'
      + '<span class="rd-row-nums"><span title="下载量">' + icon('download', 'sm') + nshort(r.downloads) + '</span><span title="点赞">' + icon('heart', 'sm') + nshort(r.likes) + '</span></span>'
      + '<span class="rd-row-date">' + esc(ago(r.modified)) + '</span>'
      + '</span></button>';
  }
  function skeletonHtml(n) {
    let out = '';
    for (let i = 0; i < n; i++) out += '<div class="rd-skel"><span class="rd-skel-logo"></span><span class="rd-skel-lines"><span class="rd-skel-line w70"></span><span class="rd-skel-line w45"></span></span></div>';
    return out;
  }
  function stateHtml(iconName, title, text, action) {
    return '<div class="rd-state">' + icon(iconName) + '<h3>' + esc(title) + '</h3>' + (text ? '<p>' + esc(text) + '</p>' : '') + (action || '') + '</div>';
  }
  function resultsHtml() {
    const rows = visibleResults();
    const hasQuery = !!String(d.query || '').trim();
    let head;
    if (d.error) head = '<span class="rd-results-title">搜索失败</span>';
    else if (d.loading && !d.searched) head = '<span class="rd-results-title">模型搜索</span>';
    else head = '<span class="rd-results-title">' + (hasQuery ? rows.length + ' 个模型' : '热门模型') + '</span>'
      + (rows.length !== d.results.length ? '<span class="rd-filtered" title="已按左侧筛选条件过滤">已筛选</span>' : '');
    head += '<span class="rd-grow"></span><span class="rd-info" title="结果来自 Hugging Face 公共模型索引">' + icon('info', 'sm') + '</span>';

    let body;
    if (d.loading) body = skeletonHtml(6);
    else if (d.error) body = stateHtml('alert', '搜索失败', d.error, '<button type="button" class="rd-btn primary" id="rdRetry">重试</button>');
    else if (!rows.length) {
      let title = '没有找到模型', text = '试试更短的关键词，或调整左侧排序与筛选。', action = '';
      if (d.results.length && d.prefs.gguf) { title = '没有 GGUF 结果'; text = '当前结果中没有带 GGUF 标签的仓库。'; action = '<button type="button" class="rd-btn" id="rdDropGguf">关闭 GGUF 筛选</button>'; }
      else if (d.results.length && d.prefs.fits) { title = '没有适配本机内存的模型'; text = '按参数量估算，当前结果都超出了本机可用内存 + 显存。'; action = '<button type="button" class="rd-btn" id="rdDropFit">关闭适配筛选</button>'; }
      else if (hasQuery) { title = '没有找到模型'; text = '换个关键词，或清空搜索查看热门模型。'; action = '<button type="button" class="rd-btn" id="rdClearEmpty">清空搜索</button>'; }
      else if (d.searched) { title = '没有返回模型'; text = 'Hugging Face 没有返回结果，可以重试。'; action = '<button type="button" class="rd-btn primary" id="rdRetry">重试</button>'; }
      else { title = '模型搜索'; text = '输入关键词搜索 Hugging Face 上的模型。'; }
      body = stateHtml('search', title, text, action);
    } else body = rows.map(rowHtml).join('');

    return '<section class="rd-results" aria-label="模型结果">'
      + '<div class="rd-search-wrap"><div class="rd-search"><span class="rd-search-ico">' + icon('search') + '</span>'
      + '<input id="rdQuery" type="search" autocomplete="off" spellcheck="false" placeholder="在 Hugging Face 上搜索模型…" value="' + esc(d.query) + '" aria-label="搜索模型">'
      + '<button type="button" class="rd-clear" id="rdClear" aria-label="清除搜索"' + (String(d.query || '').trim() ? '' : ' hidden') + '>' + icon('x', 'sm') + '</button>'
      + '</div></div>'
      + '<div class="rd-results-head" aria-live="polite">' + head + '</div>'
      + '<div class="rd-list" aria-busy="' + (d.loading ? 'true' : 'false') + '">' + body + '</div>'
      + '</section>';
  }

  /* ---------- rendering: right ---------- */
  function formatParams(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number' && isFinite(v)) {
      if (v >= 1e9) return (v / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
      if (v >= 1e6) return (v / 1e6).toFixed(0) + 'M';
      return String(v);
    }
    const s = String(v).trim();
    if (/^\d+$/.test(s) && s.length >= 7) {
      const n = Number(s);
      return n >= 1e9 ? (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B' : (n / 1e6).toFixed(0) + 'M';
    }
    return s;
  }
  function detailStats(m, small) {
    return '<div class="rd-detail-stats' + (small ? ' rd-skeleton-stats' : '') + '">'
      + '<span class="rd-stat">' + icon('download', 'sm') + nfmt(m.downloads) + '</span>'
      + '<span class="rd-stat">' + icon('heart', 'sm') + nfmt(m.likes) + '</span>'
      + '<span class="rd-stat rd-stat-muted">最近更新：' + esc(ago(m.modified) || '未知') + '</span>'
      + '<span class="rd-grow"></span>'
      + (m.url ? '<a class="rd-modelcard" href="' + esc(m.url) + '" target="_blank" rel="noopener noreferrer">' + icon('book', 'sm') + 'Model Card' + icon('external', 'sm') + '</a>' : '')
      + '</div>';
  }
  function summaryHtml(m) {
    const tags = m.tags || [];
    const caps = capsOf(tags);
    const fmt = formatOf(m);
    const params = formatParams(m.params);
    const arch = (m.architectures && m.architectures[0]) || '';
    const rows = [];
    if (fmt) rows.push('<div class="rd-summary-row"><span class="rd-k">FORMAT</span><span class="rd-chip rd-chip-accent">' + esc(fmt) + '</span></div>');
    if (params) rows.push('<div class="rd-summary-row"><span class="rd-k">PARAMS</span><span class="rd-v">' + esc(params) + '</span></div>');
    if (arch) rows.push('<div class="rd-summary-row"><span class="rd-k">ARCH</span><span class="rd-v rd-mono">' + esc(arch) + '</span></div>');
    if (m.pipeline) rows.push('<div class="rd-summary-row"><span class="rd-k">TASK</span><span class="rd-v">' + esc(pipelineLabel(m.pipeline)) + '</span></div>');
    if (caps.length) rows.push('<div class="rd-summary-row"><span class="rd-k">CAPABILITIES</span><span class="rd-caps">' + caps.map(c => '<span class="rd-cap">' + icon(c.icon, 'sm') + c.label + '</span>').join('') + '</span></div>');
    if (m.gated) rows.push('<div class="rd-summary-row"><span class="rd-k">ACCESS</span><span class="rd-v">' + icon('lock', 'sm') + ' 需要登录或授权</span></div>');
    if (!rows.length) rows.push('<div class="rd-summary-row"><span class="rd-k">INFO</span><span class="rd-v">该仓库没有返回格式、任务或能力标签。</span></div>');
    return '<section class="rd-summary" aria-label="模型信息">' + rows.join('') + '</section>';
  }
  function downloadHtml(m) {
    const files = ggufFiles(m);
    const opts = quantOptions(files);
    const active = opts.find(o => o.key === d.quant) || opts.find(o => !o.split) || opts[0] || null;
    const avail = downloadAvailability(active, downloadsProvider());
    let inner;
    if (opts.length) {
      inner = '<div class="rd-dl-row">'
        + '<span class="rd-chip rd-chip-accent">GGUF</span>'
        + '<select class="rd-dl-select" id="rdQuant" aria-label="选择量化文件">' + opts.map(o => '<option value="' + esc(o.key) + '"' + (o.key === active.key ? ' selected' : '') + '>' + esc(o.quant) + (o.split ? ' · ' + o.files.length + ' 个分片' : '') + '</option>').join('') + '</select>'
        + '<span class="rd-dl-size" title="后端只返回文件名，未提供文件大小">大小未知</span>'
        + '<span class="rd-grow"></span>'
        + '<button type="button" class="rd-dl-btn" id="rdDownload"' + (avail.can ? '' : ' disabled title="' + esc(avail.reason) + '"') + ' aria-describedby="rdDlNote">' + icon('download', 'sm') + esc(avail.label) + '</button>'
        + '</div>'
        + '<div class="rd-dl-file" data-rd-file>' + downloadFileHtml(active) + '</div>'
        + '<div class="rd-dl-note" id="rdDlNote" data-rd-note' + (avail.can ? ' hidden' : '') + '>' + (avail.can ? '' : esc(avail.reason) + '。可通过 Model Card 在 Hugging Face 获取文件，放入本地模型目录后在模型库重新扫描。') + '</div>';
    } else if ((m.files || []).length) {
      inner = '<div class="rd-dl-empty">' + icon('file') + '<span>此仓库提供 ' + m.file_count + ' 个文件，没有 GGUF 量化。</span><a href="' + esc((m.url || '') + '/tree/main') + '" target="_blank" rel="noopener noreferrer">在 Hugging Face 查看文件</a></div>';
    } else {
      inner = '<div class="rd-dl-empty">' + icon('file') + '<span>未返回文件列表。</span></div>';
    }
    return '<h3 class="rd-section-title">Download Options</h3><div class="rd-dl">' + inner + '</div>';
  }
  // Hugging Face READMEs frequently mix Markdown with HTML badges/centered images.
  // AS.markdown intentionally escapes HTML; turn the harmless presentation tags
  // into Markdown first, and drop remote-only/dangerous markup. Everything is
  // still escaped by AS.markdown afterwards, so this adds no HTML injection path.
  function readmeSegment(part) {
    let t = String(part || '');
    t = t.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|svg|iframe|object|template)\b[\s\S]*?<\/\1>/gi, '');
    t = t.replace(/<(https?:\/\/[^>\s]+)>/g, '$1');
    // Linked badges are usually data: SVG images. They cannot be loaded as
    // remote images here; discard the badge rather than leaking its markup.
    t = t.replace(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, function (_, url, inner) {
      if (/<img\b/i.test(inner) || /data:image/i.test(inner)) return '';
      const label = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      return label && /^(https?:\/\/|mailto:)/i.test(url) ? '[' + label + '](' + url + ')' : label;
    });
    t = t.replace(/<img\b[^>]*>/gi, function (tag) {
      const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
      if (!src || !/^https?:\/\//i.test(src[1])) return '';
      const alt = tag.match(/\balt\s*=\s*["']([^"']*)["']/i);
      return '![' + (alt ? alt[1] : 'image').replace(/[\[\]]/g, '') + '](' + src[1] + ')';
    });
    t = t.replace(/<br\s*\/?>/gi, '\n').replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/?(p|div|center|h[1-6]|li|ul|ol|tr|td|th|table|details|summary|section|picture|source|span)\b[^>]*>/gi, '\n').replace(/<[^>\r\n]*>/g, '');
    t = t.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
    return t.split('\n').map(function (line) { return line.replace(/[ \t]+$/g, ''); }).join('\n').replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
  }
  function readmeSource(raw) {
    return String(raw || '').replace(/\r\n?/g, '\n').split(/(```[\s\S]*?```)/g).map(function (part, i) { return i % 2 ? part : readmeSegment(part); }).join('\n').trim();
  }
  function readmeHtml(m) {
    const text = readmeSource(m.readme);
    if (!text) return '<h3 class="rd-section-title">README</h3><div class="rd-readme-card"><p class="rd-muted">此仓库未提供 README。</p></div>';
    const LIMIT = 24000;
    const expanded = d.readmeExpanded || text.length <= LIMIT;
    const shown = expanded ? text : text.slice(0, LIMIT);
    return '<h3 class="rd-section-title">README</h3><div class="rd-readme-card" data-rd-readme tabindex="-1"><div class="rd-readme">' + AS.markdown(shown) + '</div>'
      + (expanded ? '' : '<button type="button" class="rd-readme-more" id="rdReadmeMore">显示完整 README（' + nshort(text.length) + ' 字符）</button>')
      + '</div>';
  }
  function detailHtml() {
    const repo = d.selected;
    if (!repo) {
      return '<section class="rd-detail" aria-label="模型详情"><div class="rd-detail-empty">' + icon('search') + '<h2>模型搜索</h2><p>从中间列表选择一个模型，查看仓库信息、下载选项与 README。</p></div></section>';
    }
    const head = '<header class="rd-detail-head"><h2 class="rd-repo-title">' + esc(repo) + '</h2><button type="button" class="rd-icon-btn" id="rdCopyRepo" title="复制仓库名" aria-label="复制仓库名">' + icon('copy', 'sm') + '</button></header>';
    if (d.detailLoading || (!d.detail && !d.detailError)) {
      return '<section class="rd-detail" aria-busy="true">' + head
        + '<div class="rd-detail-stats rd-skeleton-stats"><span class="rd-skel-line w25"></span><span class="rd-skel-line w15"></span><span class="rd-skel-line w30"></span></div>'
        + '<div class="rd-dl is-loading"><span class="rd-spinner"></span>正在读取模型卡…</div>'
        + '<div class="rd-readme-card rd-skeleton-readme"><span class="rd-skel-line w60"></span><span class="rd-skel-line w90"></span><span class="rd-skel-line w80"></span><span class="rd-skel-line w40"></span></div>'
        + '</section>';
    }
    if (d.detailError) {
      return '<section class="rd-detail">' + head
        + '<div class="rd-state rd-detail-state">' + icon('alert') + '<h3>读取详情失败</h3><p>' + esc(d.detailError) + '</p><button type="button" class="rd-btn primary" id="rdRetryDetail">重试</button></div>'
        + '</section>';
    }
    const m = d.detail;
    return '<section class="rd-detail">' + head
      + detailStats(m)
      + summaryHtml(m)
      + downloadHtml(m)
      + readmeHtml(m)
      + '<section class="rd-more" data-rd-more>' + moreFromInner() + '</section>'
      + '</section>';
  }

  /* ---------- main render ---------- */
  function captureDiscoverFocus(root) {
    const el = document.activeElement;
    if (!el || el === document.body || !root.contains(el)) return null;
    if (el.id === 'rdQuery') return { kind: 'query', start: el.selectionStart, end: el.selectionEnd };
    if (el.dataset && el.dataset.rdSort) return { kind: 'sort', value: el.dataset.rdSort };
    if (el.dataset && el.dataset.rdRepo) return { kind: 'repo', value: el.dataset.rdRepo };
    if (el.dataset && el.dataset.rdMoreRepo) return { kind: 'more', value: el.dataset.rdMoreRepo };
    if (el.id) return { kind: 'id', value: el.id };
    return null;
  }
  function discoverFocusNode(state) {
    if (!state) return null;
    if (state.kind === 'query') return $('#rdQuery');
    if (state.kind === 'sort') return $$('[data-rd-sort]').find(el => el.dataset.rdSort === state.value) || null;
    if (state.kind === 'repo') return $$('[data-rd-repo]').find(el => el.dataset.rdRepo === state.value) || null;
    if (state.kind === 'more') return $$('[data-rd-more-repo]').find(el => el.dataset.rdMoreRepo === state.value) || null;
    if (state.kind === 'id') return $('#' + state.value);
    return null;
  }
  function discoverFocusFallback(state) {
    if (state.kind === 'id') {
      if (state.value === 'rdReadmeMore') return $('[data-rd-readme]');
      if (state.value === 'rdRetryDetail') return $('#rdCopyRepo');
      if (state.value === 'rdDropGguf') return $('[data-rd-repo]') || $('#rdFmtGguf');
      if (state.value === 'rdDropFit') return $('[data-rd-repo]') || $('#rdFit');
    }
    if (state.kind === 'more') return $('#rdCopyRepo') || $('#rdQuery');
    return $('#rdQuery');
  }
  function restoreDiscoverFocus(state) {
    if (!state) return;
    const el = discoverFocusNode(state) || discoverFocusFallback(state);
    if (!el) return;
    try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (__) {} }
    if (state.kind === 'query' && el.id === 'rdQuery') {
      const end = state.end == null ? (state.start == null ? el.value.length : state.start) : state.end;
      const start = state.start == null ? end : state.start;
      try { el.setSelectionRange(start, end); } catch (_) {}
    }
  }
  function renderDiscover() {
    const main = $('#main');
    if (!main) return;
    const focus = captureDiscoverFocus(main);
    main.innerHTML = '<div class="rd-view">' + leftHtml() + resultsHtml() + detailHtml() + '</div>';
    bind();
    paintHardware();
    restoreDiscoverFocus(focus);
    if (!d.hardware.info && !d.hardware.loading && !d.hardware.error) ensureHardware();
    if (d.searched && d.selected && !d.detail && !d.detailError && !d.detailLoading) runDetail(d.selected);
    if (!d.searched && !d.loading && !d.error) setTimeout(() => { if (AS.state.view === 'discover' && !d.searched && !d.loading) runSearch(); }, 0);
  }

  /* ---------- events ---------- */
  function bindMore(scope) {
    if (!scope) return;
    const retry = scope.querySelector ? scope.querySelector('#rdMoreRetry') : null;
    if (retry) retry.onclick = () => { if (d.moreFrom.author) { d.authorCache.delete(d.moreFrom.author); ensureMoreFrom(d.moreFrom.author); } };
    $$('[data-rd-more-repo]', scope).forEach(b => b.onclick = () => runDetail(b.dataset.rdMoreRepo));
  }
  function bind() {
    const inp = $('#rdQuery');
    if (inp) {
      inp.oninput = () => { d.query = inp.value; toggleClear(); scheduleSearch(); };
      inp.onkeydown = e => {
        if (e.key === 'Enter') { e.preventDefault(); runSearch(); }
        else if (e.key === 'Escape') { e.preventDefault(); d.query = ''; inp.value = ''; toggleClear(); runSearch(); }
      };
    }
    const clr = $('#rdClear');
    if (clr) clr.onclick = () => { d.query = ''; const i = $('#rdQuery'); if (i) { i.value = ''; i.focus(); } runSearch(); };
    $$('[data-rd-sort]').forEach(b => b.onclick = () => {
      const s = b.dataset.rdSort;
      if (s === d.sort) return;
      d.sort = s; d.prefs.sort = s; savePrefs(); runSearch();
    });
    const fg = $('#rdFmtGguf');
    if (fg) fg.onchange = () => { d.prefs.gguf = fg.checked; savePrefs(); renderDiscover(); };
    const ff = $('#rdFit');
    if (ff) ff.onchange = () => { d.prefs.fits = ff.checked; savePrefs(); renderDiscover(); };
    const hwRetry = $('#rdHwRetry'); if (hwRetry) hwRetry.onclick = () => ensureHardware();
    $$('[data-rd-repo]').forEach(b => b.onclick = () => runDetail(b.dataset.rdRepo));
    const rt = $('#rdRetry'); if (rt) rt.onclick = () => runSearch();
    const rtd = $('#rdRetryDetail'); if (rtd) rtd.onclick = () => { d.detailCache.delete(d.selected); runDetail(d.selected); };
    const cr = $('#rdCopyRepo'); if (cr) cr.onclick = () => AS.copy(d.selected, '已复制仓库名');
    const rmm = $('#rdReadmeMore'); if (rmm) rmm.onclick = () => { d.readmeExpanded = true; renderDiscover(); };
    const qs = $('#rdQuant'); if (qs) qs.onchange = () => { d.quant = qs.value; paintDownloadOption(); };
    const dl = $('#rdDownload'); if (dl && !dl.disabled) dl.onclick = () => { const entry = activeQuantEntry(); if (entry) startDownload(entry).catch(() => {}); };
    const dropG = $('#rdDropGguf'); if (dropG) dropG.onclick = () => { d.prefs.gguf = false; savePrefs(); renderDiscover(); };
    const dropF = $('#rdDropFit'); if (dropF) dropF.onclick = () => { d.prefs.fits = false; savePrefs(); renderDiscover(); };
    const clearEmpty = $('#rdClearEmpty'); if (clearEmpty) clearEmpty.onclick = () => { d.query = ''; runSearch(); };
    bindMore($('[data-rd-more]'));
  }
  function toggleClear() { const c = $('#rdClear'); if (c) c.hidden = !String(d.query || '').trim(); }

  /* ---------- public hooks ---------- */
  AS.searchDiscover = function () { return runSearch(); };
  AS.loadDiscoverDetail = function (repo) { return runDetail(repo); };
  AS.discoverOpenFromLibrary = function () { AS.state.view = 'discover'; AS.showView('discover'); };
  AS.renderDiscover = renderDiscover;
  AS.refDiscover = {
    open: () => AS.discoverOpenFromLibrary(),
    search: runSearch,
    load: runDetail,
    render: renderDiscover,
    fetch: (opts) => AS.fetchDiscover(opts),
    state: d,
    downloadsProvider: downloadsProvider
  };

  window.addEventListener('aila:downloads-ready', () => {
    if (AS.state.view === 'discover' && d.detail) paintDownloadOption();
  });
})();
