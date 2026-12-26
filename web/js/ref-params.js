/* Aila Studio · Model parameter drawer, preset management and parameter interaction.
   Owns #modelParamsPanel. Exposes window.AilaRefParams = { mount, refresh, destroy }. */
(function () {
  'use strict';
  const AS = window.AS, state = AS.state, $ = AS.$, $$ = AS.$$, icon = AS.icon, esc = AS.esc;
  const MIGRATION_KEY = 'aila-params-defaults-v2';
  const NUMERIC_LIMITS = {
    temperature: { min: 0, max: 2, step: 0.01 },
    max_tokens: { min: 1, max: 131072, step: 1, integer: true },
    top_k: { min: 0, max: 200, step: 1, integer: true },
    repetition_penalty: { min: 0.1, max: 3, step: 0.01 },
    frequency_penalty: { min: -2, max: 2, step: 0.05 },
    presence_penalty: { min: -2, max: 2, step: 0.05 },
    top_p: { min: 0, max: 1, step: 0.01 },
    min_p: { min: 0, max: 1, step: 0.01 },
    reasoningBudget: { min: 1, max: 65536, step: 1, integer: true },
    context_length: { min: 512, max: 1048576, step: 1, integer: true },
    cpuThreads: { min: 0, max: 18, step: 1, integer: true }
  };
  function normalizeNumber(k, value) {
    const spec = NUMERIC_LIMITS[k];
    if (!spec) return null;
    if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    let v = Math.min(spec.max, Math.max(spec.min, n));
    if (spec.integer) v = Math.round(v);
    return Object.is(v, -0) ? 0 : v;
  }
  function normalizeParamValues(params) {
    if (!params || typeof params !== 'object') return false;
    let changed = false;
    for (const k of Object.keys(NUMERIC_LIMITS)) {
      if (!(k in params)) continue;
      const next = normalizeNumber(k, params[k]);
      const v = next === null ? normalizeNumber(k, AS.DEFAULT_PARAMS[k]) : next;
      if (!Object.is(params[k], v)) { params[k] = v; changed = true; }
    }
    return changed;
  }
  AS.normalizeParamValues = normalizeParamValues;
  (function normalizeStoredParams() {
    let changed = normalizeParamValues(state.params);
    (state.presets || []).forEach(pr => { if (pr && normalizeParamValues(pr.params)) changed = true; });
    if (changed) AS.save();
  })();

  /* The factory default keeps response limiting off (max_tokens is dormant).
     This one-time migration corrects stale persisted default presets; the
     user can enable a limit explicitly, which is then shown as modified. */
  (function migrateDefaults() {
    try {
      if (localStorage.getItem(MIGRATION_KEY)) return;
      let changed = false;
      const def = state.presets.find(pr => pr.id === 'default');
      // Repair the built-in preset even when a custom preset is selected.
      if (def && def.builtin && def.params && def.params.limitEnabled === true && Number(def.params.max_tokens) === 512) {
        def.params.limitEnabled = false;
        changed = true;
      }
      // A stale built-in selection stays on the old effective default; custom
      // presets are user data and are never rewritten by this migration.
      if (state.activePresetId === 'default' && state.params.limitEnabled === true && Number(state.params.max_tokens) === 512) {
        state.params.limitEnabled = false;
        changed = true;
      }
      if (changed) AS.saveNow();
      localStorage.setItem(MIGRATION_KEY, '1');
    } catch (_) { /* storage unavailable: keep the persisted values */ }
  })();

  const p = () => state.params;
  const tab = () => (state.ui.paramsTab === 'wrench' ? 'wrench' : 'sliders');
  const fmt = (v) => (typeof v === 'number' && !Number.isInteger(v)) ? String(+v.toFixed(4)) : String(v);
  const isMod = (k) => !AS.eq(p()[k], AS.DEFAULT_PARAMS[k]);
  /* A row can own several linked parameters (for example an enable flag and
     its numeric value). It is modified when any of them differs from factory. */
  const anyMod = (keys) => String(keys || '').split(',').filter(Boolean).some(isMod);
  function resetButton(keys, label) {
    return '<button type="button" class="mp-icon-btn mp-reset-btn" data-mp-reset="' + keys + '" title="恢复默认参数：' + esc(label) + '" aria-label="恢复默认参数：' + esc(label) + '"' + (anyMod(keys) ? '' : ' hidden') + '>' + icon('trash', 'sm') + '</button>';
  }
  const currentPreset = () => AS.activePreset ? AS.activePreset() : (state.presets.find(x => x.id === state.activePresetId) || null);
  const loadConfigEnabled = () => state.prefs.presetLoadConfigs === true && !!AS.PresetLoadConfig;
  const dirty = () => AS.isDirty ? !!AS.isDirty() : false;
  const isCollapsed = (g) => !!(state.ui.paramsCollapsed && state.ui.paramsCollapsed[g]);
  const notesOpen = () => state.ui.paramsNotesOpen !== false;

  function chevron(open) { return icon(open ? 'chevrondown' : 'chevronright', 'sm'); }
  function dblChevron() { return '<span class="mp-dblchev" aria-hidden="true">' + icon('chevronup', 'xs') + icon('chevrondown', 'xs') + '</span>'; }
  function checkbox(k, on, label) { return '<input class="mp-check" type="checkbox" data-mp-check="' + k + '"' + (on ? ' checked' : '') + (label ? ' aria-label="' + esc(label) + '"' : '') + '>'; }
  function num(k, attrs) {
    const spec = NUMERIC_LIMITS[k];
    const bounds = spec ? 'min="' + spec.min + '" max="' + spec.max + '" step="' + spec.step + '"' + (attrs ? ' ' + attrs : '') : (attrs || '');
    return '<input class="mp-num' + (isMod(k) ? ' is-modified' : '') + '" type="number" inputmode="decimal" data-mp-num="' + k + '" value="' + esc(fmt(p()[k])) + '" ' + bounds + ' aria-label="' + k + '">';
  }
  function range(k) {
    const spec = NUMERIC_LIMITS[k];
    return '<div class="mp-range-wrap"><input class="mp-slider" type="range" data-mp-range="' + k + '" min="' + spec.min + '" max="' + spec.max + '" step="' + spec.step + '" value="' + esc(p()[k]) + '" aria-label="' + k + '"></div>';
  }
  function row(labelHTML, rightHTML, opts) {
    opts = opts || {};
    const keys = opts.keys || '';
    return '<div class="mp-row' + (opts.mod ? ' is-modified' : '') + (opts.cls ? ' ' + opts.cls : '') + '"' + (keys ? ' data-mp-mod="' + keys + '"' : '') + '>' +
      '<div class="mp-label">' + labelHTML + '</div>' + (rightHTML || '') + (opts.reset ? resetButton(keys, opts.reset) : '') + '</div>';
  }
  function groupHead(id, iconName, label, extra) {
    const open = !isCollapsed(id);
    return '<button type="button" class="mp-group-head" data-mp-group="' + id + '" aria-expanded="' + open + '">' +
      icon(iconName, 'sm') + '<span class="mp-group-label">' + label + '</span><span class="mp-grow"></span>' + (extra || '') + chevron(open) + '</button>';
  }
  function group(id, iconName, label, body, extra) {
    const open = !isCollapsed(id);
    return '<section class="mp-group" data-mp-section="' + id + '">' + groupHead(id, iconName, label, extra) +
      (open ? '<div class="mp-group-body">' + body + '</div>' : '') + '</section>';
  }
  function tokenLabel(v) { return v && String(v).trim() ? 'token数: 约 ' + AS.estTokens(v) : 'token数: N/A'; }

  /* ---------- header, preset block ---------- */
  function renderHead() {
    const t = tab();
    return '<div class="mp-head">' +
      '<div class="mp-tabs" role="tablist" aria-label="参数面板视图" data-mp-active="' + t + '">' +
        '<button type="button" class="mp-tab' + (t === 'wrench' ? ' active' : '') + '" role="tab" aria-selected="' + (t === 'wrench') + '" data-mp-tab="wrench" title="引擎与上下文">' + icon('wrench') + '</button>' +
        '<button type="button" class="mp-tab' + (t === 'sliders' ? ' active' : '') + '" role="tab" aria-selected="' + (t === 'sliders') + '" data-mp-tab="sliders" title="模型参数">' + icon('sliders') + '</button>' +
      '</div>' +
      '<div class="mp-title">' + (t === 'wrench' ? '引擎与上下文' : 'Model Parameters') + '</div>' +
    '</div>';
  }
  function renderPreset() {
    const pr = currentPreset(), d = dirty();
    return '<div class="mp-preset">' +
      '<div class="mp-preset-head"><span class="mp-preset-caption">' + icon('cube', 'sm') + '预设</span>' +
        '<button type="button" class="mp-discard" id="mpDiscard"' + (d ? '' : ' disabled') + '>Discard unsaved</button></div>' +
      '<div class="mp-select-row">' +
        '<button type="button" class="mp-preset-select" id="mpPresetSelect" aria-haspopup="listbox" aria-expanded="false" title="切换或管理预设">' +
          '<span class="mp-preset-name">' + esc(pr ? pr.name : '自定义参数') + '</span>' +
          (d ? '<span class="mp-dot" title="有未保存的更改"></span>' : '') + dblChevron() +
        '</button>' +
        '<button type="button" class="mp-clear" id="mpPresetClear" title="清除选择" aria-label="清除预设选择"' + (state.activePresetId ? '' : ' disabled') + '>' + icon('x', 'sm') + '</button>' +
      '</div>' +
      '<div class="mp-save-row">' +
        '<button type="button" class="mp-save" id="mpSave">' + icon('save', 'sm') + '<span>Save</span></button>' +
        '<button type="button" class="mp-more" id="mpPresetMore" title="更多预设操作" aria-label="更多预设操作">' + icon('more') + '</button>' +
      '</div></div>';
  }
  /* ---------- groups ---------- */
  function renderSystem() {
    const v = p().systemPrompt || '';
    const mod = anyMod('systemPrompt');
    const body = '<div class="mp-block' + (mod ? ' is-modified' : '') + '" data-mp-block="systemPrompt">' +
      '<div class="mp-row mp-row-tight"><span class="mp-sub-label">系统提示</span><span class="mp-grow"></span>' +
        '<button type="button" class="mp-icon-btn mp-reset-btn" id="mpSysClear" data-mp-reset="systemPrompt" title="恢复默认参数：系统提示" aria-label="恢复默认参数：系统提示"' + (mod ? '' : ' hidden') + '>' + icon('trash', 'sm') + '</button>' +
        '<button type="button" class="mp-editor-btn" id="mpSysEditor">编辑器 <kbd>Ctrl + E</kbd></button>' +
      '</div>' +
      '<div class="mp-pad"><textarea class="mp-textarea" id="mpSysPrompt" rows="4" placeholder="例如：始终输出中文" spellcheck="false" aria-label="系统提示">' + esc(v) + '</textarea></div>' +
      '<div class="mp-token-line" id="mpSysTokens">' + tokenLabel(v) + '<span class="mp-info" title="token 数为本地估算，实际以模型分词器为准">' + icon('info', 'sm') + '</span></div>' +
    '</div>';
    return group('system', 'book', '系统提示', body);
  }
  function renderReasoning() {
    const on = !!p().reasoningEnabled, mode = p().reasoningMode;
    const keys = 'reasoningEnabled,reasoningMode,reasoningBudget,reasoningEffort';
    let body = '<div class="mp-row' + (anyMod(keys) ? ' is-modified' : '') + '" data-mp-mod="' + keys + '"><label class="mp-check-label"><span>Reasoning Budget</span>' + checkbox('reasoningEnabled', on, 'Reasoning Budget') + '</label><span class="mp-grow"></span>' +
      (on ? '<select class="mp-select" data-mp-select="reasoningMode" aria-label="Reasoning Budget 模式"><option value="unrestricted"' + (mode === 'unrestricted' ? ' selected' : '') + '>Unrestricted</option><option value="budget"' + (mode === 'budget' ? ' selected' : '') + '>限制预算</option></select>' : '<span class="mp-muted">Unrestricted</span>') + resetButton(keys, 'Reasoning Budget') + '</div>';
    if (on && mode === 'budget') body += row('最大思考 tokens', num('reasoningBudget'), { mod: isMod('reasoningBudget'), keys: 'reasoningBudget', reset: '最大思考 tokens' });
    if (on && mode !== 'budget') body += row('思考强度', '<select class="mp-select" data-mp-select="reasoningEffort" aria-label="思考强度"><option value="low"' + (p().reasoningEffort === 'low' ? ' selected' : '') + '>低</option><option value="medium"' + (p().reasoningEffort === 'medium' ? ' selected' : '') + '>中</option><option value="high"' + (p().reasoningEffort === 'high' ? ' selected' : '') + '>高</option></select>', { mod: isMod('reasoningEffort'), keys: 'reasoningEffort', reset: '思考强度' });
    return group('reasoning', 'clock', 'Reasoning', body);
  }
  function renderSettings() {
    const lim = !!p().limitEnabled;
    const limitKeys = 'limitEnabled,max_tokens';
    let body = '';
    body += row('温度', num('temperature'), { mod: isMod('temperature'), keys: 'temperature', reset: '温度' });
    body += range('temperature');
    body += '<div class="mp-row' + (anyMod(limitKeys) ? ' is-modified' : '') + '" data-mp-mod="' + limitKeys + '"><label class="mp-check-label"><span>限制响应长度</span>' + checkbox('limitEnabled', lim, '限制响应长度') + '</label><span class="mp-grow"></span>' + (lim ? num('max_tokens') : '') + resetButton(limitKeys, '限制响应长度') + '</div>';
    body += '<div class="mp-row' + (isMod('contextOverflow') ? ' is-modified' : '') + '" data-mp-mod="contextOverflow"><span class="mp-label">上下文溢出</span><select class="mp-select" data-mp-select="contextOverflow" aria-label="上下文溢出策略"><option value="middle"' + (p().contextOverflow === 'middle' ? ' selected' : '') + '>截断中间</option><option value="start"' + (p().contextOverflow === 'start' ? ' selected' : '') + '>丢弃最早消息</option><option value="error"' + (p().contextOverflow === 'error' ? ' selected' : '') + '>报错</option></select>' + resetButton('contextOverflow', '上下文溢出') + '</div>';
    body += '<div class="mp-row' + (anyMod('stopStrings') ? ' is-modified' : '') + '" data-mp-mod="stopStrings"><span class="mp-label">停止字符串</span><input class="mp-text" id="mpStopInput" placeholder="输入一个字符串并按 ↵" aria-label="添加停止字符串">' + resetButton('stopStrings', '停止字符串') + '</div>';
    if (p().stopStrings.length) body += '<div class="mp-pad mp-chips">' + p().stopStrings.map((s, i) => '<span class="mp-chip"><span title="' + esc(s) + '">' + esc(s) + '</span><button type="button" data-mp-rm-stop="' + i + '" aria-label="移除停止字符串">' + icon('x', 'xs') + '</button></span>').join('') + '</div>';
    body += row('CPU 线程', num('cpuThreads'), { mod: isMod('cpuThreads'), keys: 'cpuThreads', reset: 'CPU 线程' });
    return group('settings', 'sliders', '设置', body);
  }
  function renderSampling() {
    let body = '';
    const topKKeys = 'top_k,topKEnabled';
    body += '<div class="mp-row' + (anyMod(topKKeys) ? ' is-modified' : '') + '" data-mp-mod="' + topKKeys + '"><span class="mp-label">Top K 采样</span><span class="mp-grow"></span>' + num('top_k', 'title="编辑数值将启用 Top K 采样"') + resetButton(topKKeys, 'Top K 采样') + '</div>';
    const repKeys = 'repEnabled,repetition_penalty';
    body += '<div class="mp-row' + (anyMod(repKeys) ? ' is-modified' : '') + '" data-mp-mod="' + repKeys + '"><label class="mp-check-label"><span>重复惩罚</span>' + checkbox('repEnabled', p().repEnabled, '重复惩罚') + '</label><span class="mp-grow"></span>' + resetButton(repKeys, '重复惩罚') + (p().repEnabled ? num('repetition_penalty') : '') + '</div>';
    const penaltyRows = [
      ['presence', '存在惩罚'], ['frequency', '频率惩罚'], ['topP', 'Top P 采样'], ['minP', '最小 P 采样']
    ];
    const penaltyFields = { presence: ['presence_penalty', 'presenceEnabled'], frequency: ['frequency_penalty', 'frequencyEnabled'], topP: ['top_p', 'topPEnabled'], minP: ['min_p', 'minPEnabled'] };
    penaltyRows.forEach(function (pair) {
      const id = pair[0], keys = penaltyFields[id].join(',');
      const enabled = !!p()[keys.split(',')[1]];
      body += '<div class="mp-row' + (anyMod(keys) ? ' is-modified' : '') + '" data-mp-mod="' + keys + '"><label class="mp-check-label"><span>' + pair[1] + '</span>' + checkbox(keys.split(',')[1], enabled, pair[1]) + '</label><span class="mp-grow"></span>' + resetButton(keys, pair[1]) + (enabled ? num(penaltyFields[id][0]) : '') + '</div>';
      if (enabled && (id === 'topP' || id === 'minP')) body += range(penaltyFields[id][0]);
    });
    return group('sampling', 'branch', '采样', body);
  }
  function renderStructured() {
    const on = !!p().structuredEnabled, schema = p().structuredSchema || '';
    const err = AS._paramsError != null ? AS._paramsError : '';
    const keys = 'structuredEnabled,structuredSchema';
    const mod = anyMod(keys);
    let body = '<div class="mp-block' + (mod ? ' is-modified' : '') + '" data-mp-block="' + keys + '">';
    body += '<div class="mp-row"><span class="mp-label">结构化输出</span><span class="mp-grow"></span>' +
      '<button type="button" class="mp-icon-btn mp-reset-btn" id="mpStructuredReset" data-mp-reset="' + keys + '" title="恢复默认参数：结构化输出" aria-label="恢复默认参数：结构化输出"' + (mod ? '' : ' hidden') + '>' + icon('trash', 'sm') + '</button>' +
      '<label class="mp-switch"><input type="checkbox" id="mpStructuredToggle"' + (on ? ' checked' : '') + ' aria-label="启用结构化输出"><span></span></label></div>';
    body += '<div class="mp-hint">高级：将 Schema 作为 JSON 输出要求写入系统提示，并在本地校验。当前未接入引擎级强制约束。<button type="button" class="mp-link" id="mpSchemaSample">填入示例</button></div>';
    if (on) body += '<div class="mp-pad"><textarea class="mp-textarea mp-code' + (err ? ' invalid' : '') + '" id="mpSchema" placeholder="Enter a valid JSON schema..." spellcheck="false" aria-label="JSON Schema">' + esc(schema) + '</textarea><div class="mp-hint' + (err ? ' bad' : '') + '" id="mpSchemaHint">' + esc(err || (schema.trim() ? 'JSON Schema 语法有效；发送前会再次校验，响应仍可能不合规。' : '仅本地校验；模型仍可能输出不合规内容。')) + '</div></div>';
    body += '</div>';
    return group('structured', 'code', '结构化输出', body);
  }
  function renderSpeculative() {
    const eng = AS.engine || {};
    const ready = !!eng.ready;
    const draft = ready ? (eng.draftName || '') : '';
    let body = '';
    if (!ready) {
      const loading = eng.state === 'loading';
      body += '<div class="mp-spec-state">' + icon(loading ? 'clock' : 'info', 'sm') + '<span>' + (loading ? '主模型加载中，草稿模型将在就绪后启用。' : '请先加载主模型，加载时再配置草稿模型。') + '</span></div>';
      body += '<div class="mp-hint mp-spec-guide">投机解码跟随模型加载配置：请在“加载模型”中打开高级加载参数，再在“投机解码”中选择与主模型兼容的草稿模型。</div>';
    } else if (draft) {
      body += '<div class="mp-row"><span class="mp-label">草稿模型已启用</span><span class="mp-value" title="' + esc(draft) + '">' + esc(draft) + '</span></div>';
      body += '<div class="mp-hint">当前草稿模型随主模型一起加载；投机阈值与最小草稿长度由引擎加载配置决定。</div>';
    } else {
      body += '<div class="mp-row"><span class="mp-label">草稿模型</span><span class="mp-muted">未配置</span></div>';
      body += '<div class="mp-hint">当前主模型未启用投机解码。如需草稿模型，请在下次加载模型时通过高级加载参数配置并重新加载。</div>';
    }
    return group('speculative', 'zap', '投机解码', body, draft ? '<span class="mp-badge">' + esc(draft) + '</span>' : '');
  }
  function renderEngine() {
    const eng = AS.engine || {};
    const model = state.activeModel || eng.modelId || '';
    const status = eng.ready ? '就绪' : (eng.state === 'loading' ? '加载中' : (eng.error ? '错误' : '未加载'));
    let body = '';
    body += '<div class="mp-kv"><span>状态</span><span>' + esc(status) + '</span></div>';
    body += '<div class="mp-kv"><span>当前模型</span><span title="' + esc(model || '未加载') + '">' + esc(model || '未加载') + '</span></div>';
    body += '<div class="mp-kv"><span>草稿模型</span><span>' + esc(eng.draftName || '未配置') + '</span></div>';
    body += '<div class="mp-kv"><span>本地服务</span><span title="' + esc((AS.server && AS.server.base_url) || '') + '">' + esc((AS.server && AS.server.base_url) || '未连接') + '</span></div>';
    body += row('上下文长度', num('context_length'), { mod: isMod('context_length'), keys: 'context_length', reset: '上下文长度' });
    body += '<div class="mp-hint">发送消息时用于估算上下文预算；下次加载模型时生效。</div>';
    body += '<div class="mp-pad mp-btn-stack"><button type="button" class="mp-wide-btn" id="mpOpenServer">打开本地服务</button><button type="button" class="mp-wide-btn" id="mpOpenSettings">打开设置</button></div>';
    return group('engine', 'cpu', '引擎', body);
  }
  function renderNotes() {
    const c = AS.current ? AS.current() : null;
    const open = notesOpen();
    const notes = (c && Array.isArray(c.notes)) ? c.notes : [];
    let body = '';
    if (open) {
      body += notes.map((n, i) => '<div class="mp-note"><div class="mp-note-meta"><span>' + esc(new Date(n.createdAt || Date.now()).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })) + '</span><button type="button" class="mp-icon-btn" data-mp-rm-note="' + i + '" title="删除笔记" aria-label="删除笔记">' + icon('x', 'sm') + '</button></div><textarea data-mp-note="' + i + '" rows="2" placeholder="写下笔记…" aria-label="对话笔记">' + esc(n.text || '') + '</textarea></div>').join('');
      body += '<button type="button" class="mp-add-note" id="mpAddNote"' + (c ? '' : ' disabled') + ' title="' + (c ? '添加笔记' : '先开始一个会话') + '">' + icon('plus', 'sm') + '添加笔记</button>';
    }
    return '<div class="mp-notes"><div class="mp-notes-card"><div class="mp-notes-head"><button type="button" class="mp-notes-toggle" data-mp-notes-toggle aria-expanded="' + open + '">' + icon('list', 'sm') + '<span>对话笔记</span><span class="mp-info" title="笔记保存在当前会话中">' + icon('info', 'sm') + '</span><span class="mp-grow"></span>' + chevron(open) + '</button></div>' + (open ? '<div class="mp-notes-body">' + body + '</div>' : '') + '</div></div>';
  }
  function renderGroups() {
    if (tab() === 'wrench') return renderEngine();
    return renderSystem() + renderReasoning() + renderSettings() + renderSampling() + renderStructured() + renderSpeculative();
  }
  function renderPanel() {
    return renderHead() + renderPreset() + '<div class="mp-groups" id="mpGroups">' + renderGroups() + '</div>' + renderNotes();
  }
  /* ---------- mount, focus, preset menu ---------- */
  let menuEl = null, menuAnchor = null, menuCleanup = null, releaseBindings = null;
  function panelEl(container) {
    const box = container ? (typeof container === 'string' ? $(container) : container) : ($('#modelParamsPanel') || $('#chatParams'));
    return box && box.nodeType === 1 ? box : null;
  }
  function dataAttr(name) { return 'data-' + name.replace(/[A-Z]/g, m => '-' + m.toLowerCase()); }
  function captureFocus(box) {
    const el = document.activeElement;
    if (!el || el === box || !box.contains(el)) return null;
    if (el.id) return { id: el.id, start: el.selectionStart, end: el.selectionEnd };
    for (const a of ['mpNum', 'mpRange', 'mpCheck', 'mpSelect', 'mpNote', 'mpField']) {
      if (el.dataset && el.dataset[a] != null) return { attr: a, value: el.dataset[a], start: el.selectionStart, end: el.selectionEnd };
    }
    return null;
  }
  function restoreFocus(box, f) {
    if (!f) return;
    let el = null;
    if (f.id) el = box.querySelector('#' + f.id);
    else if (f.attr) el = box.querySelector('[' + dataAttr(f.attr) + '="' + f.value + '"]');
    if (!el) return;
    try { el.focus({ preventScroll: true }); if (f.start != null && el.setSelectionRange) el.setSelectionRange(f.start, f.end); } catch (_) {}
  }
  function mount(container) {
    const box = panelEl(container);
    if (!box) return null;
    if (normalizeParamValues(state.params)) AS.save();
    const old = box.querySelector('.mp-groups');
    const scroll = old ? old.scrollTop : 0;
    const focus = captureFocus(box);
    box.classList.add('mp-panel');
    box.innerHTML = renderPanel();
    bind(box);
    const groups = box.querySelector('.mp-groups');
    if (groups) groups.scrollTop = scroll;
    restoreFocus(box, focus);
    return box;
  }
  function refresh() { return mount(); }
  function destroy() {
    closeMenu(false);
    if (releaseBindings) { releaseBindings(); releaseBindings = null; }
    const box = panelEl();
    if (box) { box.classList.remove('mp-panel'); box.innerHTML = ''; }
  }
  function closeMenu(restore, animate) {
    if (menuCleanup) { menuCleanup(); menuCleanup = null; }
    if (menuEl) {
      const el = menuEl; menuEl = null;
      if (animate && AS.animateDismiss) AS.animateDismiss(el, function () { el.remove(); }); else el.remove();
    }
    if (menuAnchor) {
      menuAnchor.setAttribute('aria-expanded', 'false');
      if (restore) { try { menuAnchor.focus({ preventScroll: true }); } catch (_) {} }
      menuAnchor = null;
    }
  }
  function togglePresetMenu(anchor) {
    if (menuEl && menuAnchor === anchor) { closeMenu(true, true); return; }
    openPresetMenu(anchor);
  }
  function openPresetMenu(anchor) {
    anchor = anchor || $('#mpPresetSelect');
    if (!anchor) return;
    closeMenu(false);
    const entries = [
      { icon: 'plus', label: 'New Preset', act: createPreset },
      { icon: 'upload', label: 'Import Preset', act: importPreset },
      { sep: true }
    ];
    state.presets.forEach(pr => entries.push({ label: pr.name, check: pr.id === state.activePresetId, act: () => choosePreset(pr.id) }));
    entries.push({ sep: true });
    entries.push({ icon: 'x', label: 'Clear Selection', act: clearPreset });
    const el = document.createElement('div');
    el.className = 'mp-menu';
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', '预设');
    el.tabIndex = -1;
    el.innerHTML = entries.map((it, i) => it.sep ? '<div class="mp-menu-sep"></div>' :
      '<button type="button" class="mp-menu-item" role="option" aria-selected="' + (!!it.check) + '" data-mp-mi="' + i + '">' +
        (it.icon ? icon(it.icon, 'sm') : '<span class="mp-menu-check">' + (it.check ? icon('check', 'sm') : '') + '</span>') +
        '<span class="mp-menu-label">' + esc(it.label) + '</span></button>').join('');
    document.body.appendChild(el);
    const r = anchor.getBoundingClientRect();
    const w = Math.max(r.width, 240);
    let left = Math.min(r.left, innerWidth - w - 8);
    let top = r.bottom + 4;
    const h = el.getBoundingClientRect().height;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 4);
    el.style.width = w + 'px';
    el.style.left = Math.max(8, left) + 'px';
    el.style.top = top + 'px';
    menuEl = el; menuAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    const buttons = Array.from(el.querySelectorAll('[data-mp-mi]'));
    const run = (b) => { const it = entries[+b.dataset.mpMi]; if (!it) return; closeMenu(false, true); if (it.act) it.act(); };
    buttons.forEach(b => b.addEventListener('click', () => run(b)));
    const onKey = (e) => {
      const idx = buttons.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); closeMenu(true, true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); (buttons[(idx + 1) % buttons.length] || buttons[0]).focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (buttons[(idx - 1 + buttons.length) % buttons.length] || buttons[buttons.length - 1]).focus(); }
      else if (e.key === 'Home') { e.preventDefault(); if (buttons[0]) buttons[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); if (buttons.length) buttons[buttons.length - 1].focus(); }
      else if (e.key === 'Tab') closeMenu(false, true);
    };
    const onDown = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closeMenu(false, true); };
    const onScroll = () => closeMenu(false, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    menuCleanup = () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
    requestAnimationFrame(() => {
      const sel = buttons.find(b => b.getAttribute('aria-selected') === 'true') || buttons[0];
      if (sel) sel.focus();
    });
  }
  /* ---------- binding ---------- */
  function markBlock(el, mod) { const b = el.closest('.mp-block'); if (b) b.classList.toggle('is-modified', mod); }
  function paintRowReset(el, box) {
    const r = el && el.closest ? el.closest('.mp-row') : null;
    const keys = r && r.dataset ? r.dataset.mpMod : '';
    if (!keys) return;
    const mod = anyMod(keys);
    r.classList.toggle('is-modified', mod);
    const rb = r.querySelector('[data-mp-reset]'); if (rb) rb.hidden = !mod;
  }
  function paintDirty(box) {
    const d = dirty(), pr = currentPreset();
    const disc = $('#mpDiscard', box); if (disc) disc.disabled = !d;
    const save = $('#mpSave', box); if (save) save.disabled = !d && !!pr;
    const dot = $('#mpPresetSelect .mp-dot', box);
    if (d && !dot) { const name = $('#mpPresetSelect .mp-preset-name', box); if (name) name.insertAdjacentHTML('afterend', '<span class="mp-dot" title="有未保存的更改"></span>'); }
    else if (!d && dot) dot.remove();
  }
  function bindNumber(inp, box) {
    const k = inp.dataset.mpNum;
    const owner = p();
    inp.addEventListener('input', () => {
      if (p() !== owner) return;
      const v = normalizeNumber(k, inp.value);
      if (v === null) return;
      owner[k] = v;
      if (k === 'top_k') owner.topKEnabled = true;
      const sl = box.querySelector('[data-mp-range="' + k + '"]'); if (sl) sl.value = v;
      const mod = isMod(k);
      inp.classList.toggle('is-modified', mod);
      paintRowReset(inp, box);
      AS.save(); paintDirty(box);
    });
    inp.addEventListener('change', () => {
      if (p() !== owner) return;
      const v = normalizeNumber(k, inp.value);
      if (v === null) { inp.value = fmt(owner[k]); return; }
      owner[k] = v; inp.value = fmt(v);
      const sl = box.querySelector('[data-mp-range="' + k + '"]'); if (sl) sl.value = v;
      AS.saveNow(); paintDirty(box);
    });
  }
  function bindRange(sl, box) {
    const k = sl.dataset.mpRange;
    const owner = p();
    sl.addEventListener('input', () => {
      if (p() !== owner) return;
      const v = normalizeNumber(k, sl.value); if (v === null) return;
      owner[k] = v;
      const inp = box.querySelector('[data-mp-num="' + k + '"]');
      if (inp) { inp.value = fmt(v); const mod = isMod(k); inp.classList.toggle('is-modified', mod); paintRowReset(inp, box); }
      AS.save(); paintDirty(box);
    });
  }
  function bind(box) {
    if (releaseBindings) { releaseBindings(); releaseBindings = null; }
    let schemaTimer = 0;
    const clearSchemaTimer = () => { if (schemaTimer) { clearTimeout(schemaTimer); schemaTimer = 0; } };
    $$('[data-mp-tab]', box).forEach(b => b.addEventListener('click', () => {
      const next = b.dataset.mpTab, previous = tab();
      if (next === previous) return;
      state.ui.paramsTab = next; AS.save();
      mount();
      const tabs = box.querySelector('.mp-tabs');
      if (tabs) { tabs.setAttribute('data-mp-active', next); tabs.setAttribute('data-mp-from', previous); }
    }));
    const disc = $('#mpDiscard', box); if (disc) disc.addEventListener('click', discardParams);
    const save = $('#mpSave', box); if (save) save.addEventListener('click', saveParams);
    const sel = $('#mpPresetSelect', box);
    if (sel) {
      sel.addEventListener('click', () => togglePresetMenu(sel));
      sel.addEventListener('keydown', e => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePresetMenu(sel); } });
    }
    const clear = $('#mpPresetClear', box); if (clear) clear.addEventListener('click', clearPreset);
    const more = $('#mpPresetMore', box); if (more) more.addEventListener('click', () => presetMoreMenu(more));
    $$('[data-mp-group]', box).forEach(b => b.addEventListener('click', () => {
      state.ui.paramsCollapsed = state.ui.paramsCollapsed || {};
      const g = b.dataset.mpGroup;
      state.ui.paramsCollapsed[g] = !state.ui.paramsCollapsed[g];
      AS.save(); mount();
    }));
    $$('[data-mp-notes-toggle]', box).forEach(b => b.addEventListener('click', () => { state.ui.paramsNotesOpen = !notesOpen(); AS.save(); mount(); }));
    const sys = $('#mpSysPrompt', box);
    if (sys) sys.addEventListener('input', () => {
      p().systemPrompt = sys.value; AS.save();
      const tl = $('#mpSysTokens', box);
      if (tl) tl.innerHTML = tokenLabel(sys.value) + '<span class="mp-info" title="token 数为本地估算，实际以模型分词器为准">' + icon('info', 'sm') + '</span>';
      const mod = anyMod('systemPrompt'); markBlock(sys, mod); const reset = $('#mpSysClear', box); if (reset) reset.hidden = !mod; paintDirty(box);
    });
    const sysEd = $('#mpSysEditor', box); if (sysEd) sysEd.addEventListener('click', openSystemEditor);
    $$('[data-mp-check]', box).forEach(cb => cb.addEventListener('change', () => { p()[cb.dataset.mpCheck] = cb.checked; AS.saveNow(); mount(); }));
    $$('[data-mp-select]', box).forEach(s => s.addEventListener('change', () => { p()[s.dataset.mpSelect] = s.value; AS.saveNow(); mount(); }));
    $$('[data-mp-num]', box).forEach(inp => bindNumber(inp, box));
    $$('[data-mp-range]', box).forEach(sl => bindRange(sl, box));
    $$('[data-mp-reset]', box).forEach(b => b.addEventListener('click', () => {
      const keys = String(b.dataset.mpReset || '').split(',').filter(Boolean);
      const owner = p();
      keys.forEach(k => { if (Object.prototype.hasOwnProperty.call(AS.DEFAULT_PARAMS, k)) owner[k] = AS.clone(AS.DEFAULT_PARAMS[k]); });
      if (keys.some(k => k.indexOf('structured') === 0)) AS._paramsError = '';
      AS.saveNow(); mount();
      if (AS.toast) AS.toast('已恢复默认参数', 'info', 1400);
    }));
    const stop = $('#mpStopInput', box);
    if (stop) stop.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addStopString(stop.value.trim()); }
      else if (e.key === 'Backspace' && !stop.value && p().stopStrings.length) { p().stopStrings.pop(); AS.saveNow(); mount(); }
    });
    $$('[data-mp-rm-stop]', box).forEach(b => b.addEventListener('click', () => { p().stopStrings.splice(+b.dataset.mpRmStop, 1); AS.saveNow(); mount(); }));
    const structured = $('#mpStructuredToggle', box); if (structured) structured.addEventListener('change', () => { p().structuredEnabled = structured.checked; AS._paramsError = ''; AS.saveNow(); mount(); });
    const sample = $('#mpSchemaSample', box);
    if (sample) sample.addEventListener('click', () => { p().structuredEnabled = true; p().structuredSchema = '{\n  "type": "object",\n  "properties": {\n    "answer": { "type": "string" }\n  },\n  "required": ["answer"]\n}'; AS._paramsError = ''; AS.saveNow(); mount(); });
    const schema = $('#mpSchema', box);
    if (schema) {
      const schemaParams = p();
      const validate = () => {
        if (schemaParams !== p() || !schema.isConnected) return;
        const err = schema.value.trim() ? AS.schemaError(schema.value) : '';
        AS._paramsError = err;
        schema.classList.toggle('invalid', !!err);
        const hint = $('#mpSchemaHint', box);
        if (hint) { hint.className = 'mp-hint' + (err ? ' bad' : ''); hint.textContent = err || (schema.value.trim() ? 'JSON Schema 语法有效；发送前会再次校验，响应仍可能不合规。' : '仅本地校验；模型仍可能输出不合规内容。'); }
      };
      schema.addEventListener('input', () => {
        if (schemaParams !== p()) return;
        schemaParams.structuredSchema = schema.value;
        const mod = anyMod('structuredEnabled,structuredSchema'); markBlock(schema, mod); const reset = $('#mpStructuredReset', box); if (reset) reset.hidden = !mod;
        AS.save(); paintDirty(box);
        clearSchemaTimer();
        schemaTimer = setTimeout(() => { schemaTimer = 0; validate(); }, 180);
      });
      schema.addEventListener('blur', () => { clearSchemaTimer(); validate(); });
    }
    const addNote = $('#mpAddNote', box);
    if (addNote) addNote.addEventListener('click', () => {
      const c = AS.current(); if (!c) { AS.toast('先开始一个会话来添加笔记', 'info'); return; }
      c.notes = Array.isArray(c.notes) ? c.notes : [];
      c.notes.push({ id: AS.uid('n'), text: '', createdAt: Date.now() });
      AS.saveNow(); mount();
      const areas = $$('[data-mp-note]', box); const last = areas[areas.length - 1]; if (last) last.focus();
    });
    $$('[data-mp-note]', box).forEach(ta => {
      const owner = AS.current();
      const note = owner && Array.isArray(owner.notes) ? owner.notes[+ta.dataset.mpNote] : null;
      if (!owner || !note) return;
      ta.addEventListener('input', () => {
        if (!state.conversations.includes(owner) || !Array.isArray(owner.notes) || owner.notes.indexOf(note) < 0) return;
        note.text = ta.value; AS.save();
      });
    });
    $$('[data-mp-rm-note]', box).forEach(b => b.addEventListener('click', () => { const c = AS.current(); if (!c || !Array.isArray(c.notes)) return; c.notes.splice(+b.dataset.mpRmNote, 1); AS.saveNow(); mount(); }));
    const pick = $('#mpOpenModelPicker', box); if (pick) pick.addEventListener('click', () => { if (AS.openModelMenu) AS.openModelMenu(); });
    const server = $('#mpOpenServer', box); if (server) server.addEventListener('click', () => { if (AS.showView) AS.showView('server'); });
    const settings = $('#mpOpenSettings', box); if (settings) settings.addEventListener('click', () => { if (AS.openSettings) AS.openSettings('general'); });
    if (!box.__mpKeydown) {
      box.__mpKeydown = true;
      box.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') { e.preventDefault(); openSystemEditor(); } });
    }
    releaseBindings = clearSchemaTimer;
  }
  function addStopString(v) {
    if (!v) return;
    if (p().stopStrings.includes(v)) { AS.toast('该停止字符串已存在', 'warn'); return; }
    if (p().stopStrings.length >= 4) { AS.toast('最多添加 4 个停止字符串', 'warn'); return; }
    p().stopStrings.push(v); AS.saveNow(); mount();
    const ni = $('#mpStopInput'); if (ni) ni.focus();
  }
  function openSystemEditor() {
    const value = p().systemPrompt || '';
    AS.openModal('<div class="modal-header"><h2>编辑系统提示</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div><div class="modal-body"><textarea class="mp-editor-area" id="mpSysEditorArea" rows="10" spellcheck="false" placeholder="例如：始终输出中文" aria-label="系统提示">' + esc(value) + '</textarea><div class="mp-token-line" id="mpEditorTokens">' + tokenLabel(value) + '</div></div><div class="modal-footer"><button class="btn" data-x>取消</button><button class="btn primary" id="mpSysEditorOk">应用</button></div>', { cls: 'medium' });
    $$('#modalRoot [data-x]').forEach(b => b.onclick = () => AS.closeModal());
    const area = $('#mpSysEditorArea'), tokens = $('#mpEditorTokens');
    const paint = () => { if (tokens) tokens.textContent = tokenLabel(area.value); };
    area.addEventListener('input', paint); paint();
    const apply = () => { p().systemPrompt = area.value; AS.saveNow(); AS.closeModal(); mount(); };
    $('#mpSysEditorOk').onclick = apply;
    area.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); apply(); } });
    setTimeout(() => { area.focus(); try { area.setSelectionRange(area.value.length, area.value.length); } catch (_) {} }, 30);
  }
  /* ---------- parameter and preset actions ---------- */
  function discardParams() {
    const pr = currentPreset();
    if (pr) normalizeParamValues(pr.params);
    state.params = pr ? { ...AS.DEFAULT_PARAMS, ...AS.clone(pr.params) } : { ...AS.DEFAULT_PARAMS, stopStrings: [] };
    if (!Array.isArray(state.params.stopStrings)) state.params.stopStrings = [];
    normalizeParamValues(state.params);
    AS._paramsError = '';
    AS.saveNow(); mount();
    AS.toast('已放弃未保存的更改', 'info', 1600);
  }
  async function saveParams() {
    const params = p();
    normalizeParamValues(params);
    if (params.structuredEnabled && String(params.structuredSchema || '').trim()) {
      const err = AS.schemaError(params.structuredSchema);
      if (err) { AS._paramsError = err; mount(); AS.toast('先修正 JSON Schema：' + err, 'error'); return; }
    }
    let pr = currentPreset();
    if (pr && state.prefs.confirmPreset) {
      const changed = Object.keys(AS.DEFAULT_PARAMS).filter(k => JSON.stringify(params[k]) !== JSON.stringify(pr.params[k]));
      if (changed.length) {
        const names = changed.slice(0, 6).join(', ') + (changed.length > 6 ? ' +' + (changed.length - 6) : '');
        const ok = await AS.confirm('保存预设更改', '将 ' + changed.length + ' 个新字段保存到预设 “' + pr.name + '”：' + names + '。是否继续？', '保存更改');
        if (!ok) return;
        if (currentPreset() !== pr) return;
      }
    }
    if (!pr) { pr = { id: AS.uid('p'), name: '自定义预设', params: AS.clone(params) }; state.presets.push(pr); state.activePresetId = pr.id; }
    pr.params = AS.clone(params);
    let syncError = '';
    try {
      // Sync sampling/launch fields first so a captured launch snapshot describes the
      // actual final backend settings, not a stale value just before this save.
      await AS.api('/api/settings', { method: 'PUT', body: { temperature: params.temperature, top_p: params.top_p, max_tokens: params.max_tokens, presence_penalty: params.presence_penalty, frequency_penalty: params.frequency_penalty, top_k: params.top_k, repetition_penalty: params.repetition_penalty, min_p: params.min_p, context_length: Math.round(params.context_length), cpu_threads: Math.round(params.cpuThreads) } });
    } catch (e) { syncError = (e && e.message) || String(e); }
    let loadWarning = '';
    if (loadConfigEnabled()) {
      try { pr.loadConfig = await AS.PresetLoadConfig.capture(); }
      catch (e) { delete pr.loadConfig; loadWarning = '加载配置未保存：' + ((e && e.message) || e); }
    } else delete pr.loadConfig;
    AS.saveNow(); mount();
    if (syncError) AS.toast('仅保存到本地预设，同步服务设置失败：' + syncError, 'warn', 4200);
    else AS.toast(loadConfigEnabled() && pr.loadConfig ? '参数和模型加载配置已保存到预设，已同步到本地服务' : '参数已保存到预设，已同步到本地服务', 'ok', 1900);
    if (loadWarning) AS.toast(loadWarning + '；下次加载模型时生效', 'warn', 4200);
  }
  async function choosePreset(id) {
    if (id === state.activePresetId) return;
    const pr = state.presets.find(x => x.id === id);
    if (!pr) return;
    if (dirty() && state.prefs.confirmPreset) {
      const ok = await AS.confirm('切换预设', '当前参数有未保存的更改，切换预设会放弃这些更改。', '放弃并切换');
      if (!ok) return;
    }
    state.activePresetId = id;
    normalizeParamValues(pr.params);
    state.params = { ...AS.DEFAULT_PARAMS, ...AS.clone(pr.params) };
    if (!Array.isArray(state.params.stopStrings)) state.params.stopStrings = [];
    normalizeParamValues(state.params);
    AS._paramsError = '';
    AS.saveNow();
    let restored = false, loadError = '';
    if (loadConfigEnabled() && pr.loadConfig) {
      try { await AS.PresetLoadConfig.apply(pr.loadConfig); restored = true; }
      catch (e) { loadError = (e && e.message) || String(e); }
    }
    mount();
    if (loadError) AS.toast('已切换预设参数，但恢复加载配置失败：' + loadError, 'error', 4800);
    else if (restored) AS.toast('已切换预设并恢复模型加载配置；重新加载模型后生效', 'ok', 3000);
  }
  function clearPreset() {
    state.activePresetId = '';
    AS.saveNow(); mount();
    AS.toast('已清除预设选择，当前参数作为自定义值保留', 'info', 2200);
  }
  function nameModal(title, label, initial, okLabel, cb) {
    AS.openModal('<div class="modal-header"><h2>' + esc(title) + '</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div><div class="modal-body"><div class="form-field"><label for="mpNameInput">' + esc(label) + '</label><input class="app-input" id="mpNameInput" maxlength="60" autofocus></div></div><div class="modal-footer"><button class="btn" data-x>取消</button><button class="btn primary" id="mpNameOk">' + esc(okLabel) + '</button></div>', { cls: 'small' });
    $$('#modalRoot [data-x]').forEach(b => b.onclick = () => AS.closeModal());
    const inp = $('#mpNameInput'); inp.value = initial || '';
    const ok = () => { const v = inp.value.trim(); if (!v) { inp.classList.add('invalid'); inp.focus(); return; } AS.closeModal(); cb(v); };
    $('#mpNameOk').onclick = ok;
    inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
  }
  function createPreset() {
    nameModal('新建预设', '预设名称', '', '创建预设', async name => {
      const pr = { id: AS.uid('p'), name, params: AS.clone(p()) };
      state.presets.push(pr); state.activePresetId = pr.id;
      let loadWarning = '';
      if (loadConfigEnabled()) {
        try { pr.loadConfig = await AS.PresetLoadConfig.capture(); }
        catch (e) { loadWarning = (e && e.message) || String(e); }
      }
      AS.saveNow(); mount(); AS.toast('已创建预设 “' + name + '”' + (pr.loadConfig ? '（含模型加载配置）' : ''), 'ok');
      if (loadWarning) AS.toast('新预设未包含加载配置：' + loadWarning, 'warn', 4200);
    });
  }
  function duplicatePreset() {
    const pr = currentPreset(); if (!pr) return;
    normalizeParamValues(pr.params);
    nameModal('复制预设', '新预设名称', pr.name + ' 副本', '复制', name => {
      const n = { id: AS.uid('p'), name, params: AS.clone(pr.params) };
      if (loadConfigEnabled() && pr.loadConfig) n.loadConfig = AS.clone(pr.loadConfig);
      state.presets.push(n); state.activePresetId = n.id;
      AS.saveNow(); mount(); AS.toast('已复制预设', 'ok');
    });
  }
  function renamePreset() {
    const pr = currentPreset(); if (!pr || pr.builtin) return;
    nameModal('重命名预设', '预设名称', pr.name, '保存', name => { pr.name = name; AS.saveNow(); mount(); AS.toast('已重命名预设', 'ok'); });
  }
  async function deletePreset() {
    const pr = currentPreset(); if (!pr || pr.builtin) return;
    if (!await AS.confirm('删除预设', '将删除预设 “' + pr.name + '”。当前参数保持不变。', '删除', true)) return;
    state.presets = state.presets.filter(x => x.id !== pr.id);
    state.activePresetId = '';
    AS.saveNow(); mount(); AS.toast('已删除预设', 'ok');
  }
  function exportPreset() {
    const pr = currentPreset(); if (!pr) return;
    const unsafe = [92, 47, 58, 42, 63, 34, 60, 62, 124];
    const safe = Array.from(pr.name).map(ch => unsafe.indexOf(ch.charCodeAt(0)) >= 0 ? '_' : ch).join('');
    const exported = AS.clone(pr);
    if (loadConfigEnabled() && exported.loadConfig) {
      const config = AS.PresetLoadConfig.sanitize(exported.loadConfig);
      if (config) exported.loadConfig = config; else delete exported.loadConfig;
    } else delete exported.loadConfig;
    AS.copyTextToFile(safe + '.aila-preset.json', JSON.stringify({ format: 'aila-preset', version: exported.loadConfig ? 2 : 1, preset: exported }, null, 2));
    AS.toast('已导出预设', 'ok');
  }
  function importPreset() {
    const inp = $('#importInput');
    if (!inp) { AS.toast('导入入口不可用', 'warn'); return; }
    inp.click();
  }
  function presetMoreMenu(btn) {
    const pr = currentPreset(); if (!btn) return;
    const r = btn.getBoundingClientRect();
    AS.openMenu([
      { icon: 'file', label: '导出当前预设为 JSON', disabled: !pr, onClick: exportPreset },
      { icon: 'copy', label: '复制当前预设', disabled: !pr, onClick: duplicatePreset },
      { icon: 'edit', label: '重命名当前预设', disabled: !pr || pr.builtin, onClick: renamePreset },
      '-',
      { icon: 'x', label: '删除当前预设', danger: true, disabled: !pr || pr.builtin, onClick: deletePreset }
    ], r.right - 230, r.bottom + 4, { align: 'right', minWidth: 230 });
  }

  /* ---------- public namespace + integration ---------- */
  const NS = window.AilaRefParams = { mount, refresh, destroy, openPresetMenu, render: renderPanel };
  AS.renderParams = function () { return NS.mount(); };
  AS.refreshParams = function () { return NS.refresh(); };
  AS.openPresetMenu = function (anchor) { return NS.openPresetMenu(anchor || $('#mpPresetSelect')); };
  AS.openSystemPromptEditor = openSystemEditor;
})();
