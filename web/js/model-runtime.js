/* Aila Studio · shared model-instance projection and command transport. Projection has no DOM or writes. */
(function (root, factory) {
  // Pass the host into the factory. A sibling function expression does not
  // capture the wrapper's parameters, so referencing root inside it would fail
  // in browsers even though explicit-snapshot Node tests still pass.
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.AilaModelRuntime = api;
    if (root.AS) root.AS.modelRuntime = api;
  }
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';
  var STAGE_LABELS = {
    starting: '正在启动推理进程',
    loading_llm: '正在加载模型权重',
    ready: '已就绪',
    stopping: '正在停止实例',
    cleanup_failed: '等待重试清理',
    exited: '引擎进程已退出'
  };
  var LOADING_STATES = { loading: true, starting: true, initializing: true, warmup: true };
  var ERROR_STATES = { error: true, failed: true, timeout: true, cleanup_failed: true };

  function stageLabel(key, fallbackLang) {
    return STAGE_LABELS[key] || String(key || (fallbackLang === 'en' ? 'Initializing' : '正在初始化'));
  }
  function safeNumber(value) {
    var n = typeof value === 'number' ? value : NaN;
    return isFinite(n) ? n : null;
  }
  function phaseOf(raw, reason) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var state = String(raw.state || raw.status || raw.phase || '').toLowerCase();
    var why = String(raw.reason || reason || '').toLowerCase();
    // stopping must win over any stale ready/loading fields from an older snapshot.
    if (state === 'stopping') return 'stopping';
    if (ERROR_STATES[state] || why === 'cleanup_failed') return 'error';
    if (raw.ready === true && (!state || state === 'ready')) return 'ready';
    if (LOADING_STATES[state] || raw.loading === true) return 'loading';
    return 'absent';
  }
  function memoryBytes(value) {
    var n = safeNumber(value);
    if (n === null || n < 0) return '';
    if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
    if (n >= 1048576) return Math.round(n / 1048576) + ' MB';
    return Math.round(n / 1024) + ' KB';
  }
  function progressView(raw) {
    var p = raw && typeof raw === 'object' && raw.kind ? raw : null;
    if (p && p.kind === 'measured') {
      var done = safeNumber(p.completed), total = safeNumber(p.total);
      if (done !== null && total !== null && total > 0 && done >= 0 && done <= total) {
        var ratio = done / total;
        var unit = String(p.unit || '');
        if (!unit) return { kind:'unknown', hasValue:false, ratio:null, percent:null, label:stageLabel('starting'), ariaRole:'status' };
        var stage = stageLabel(p.stageKey || '');
        if (unit === 'resident_bytes') {
          var amount = '模型进程常驻内存 ' + memoryBytes(done) + ' / ' + memoryBytes(total);
          // /health remains the authority for readiness. A recomputed peak can
          // meet or slightly exceed its learned baseline just before warmup ends.
          return { kind:'measured', hasValue:true, completed:done, total:total, unit:unit, ratio:ratio, percent:Math.min(99, ratio * 100), label:amount, ariaNow:done, ariaMin:0, ariaMax:total, ariaText:stage + ' · ' + amount };
        }
        var amountText = done + '/' + total + (unit ? ' ' + unit : '');
        return { kind:'measured', hasValue:true, completed:done, total:total, unit:unit, ratio:ratio, percent:ratio * 100, label:amountText + (p.stageKey ? ' · ' + stage : ''), ariaNow:done, ariaMin:0, ariaMax:total, ariaText:(p.stageKey ? stage + ' ' : '') + amountText };
      }
      return { kind:'unknown', hasValue:false, ratio:null, percent:null, label:stageLabel('starting'), ariaRole:'status' };
    }
    if (p && p.kind === 'stages') {
      // Stage 1/3 is a location in the startup sequence, not 33% of the work.
      // Keep native stages authoritative for the label, but never draw them as quantified progress.
      return { kind:'stages', hasValue:false, ratio:null, percent:null, label:stageLabel(p.stageKey || 'starting'), ariaRole:'status' };
    }
    if (p && p.kind === 'unknown') {
      var observed = memoryBytes(p.observedBytes);
      return { kind:'unknown', hasValue:false, ratio:null, percent:null, observedBytes:safeNumber(p.observedBytes), label:stageLabel(p.stageKey || 'starting') + (observed ? ' · 已常驻 ' + observed : ''), ariaRole:'status' };
    }
    // Deliberately do not interpret a bare number: 1 may mean 1% or 1/1. It is not evidence.
    return { kind:'unknown', hasValue:false, ratio:null, percent:null, label:stageLabel('starting'), ariaRole:'status' };
  }
  function view(modelOrId, snapshot, instanceId) {
    var id = typeof modelOrId === 'string' ? modelOrId : (modelOrId && (modelOrId.id || modelOrId.model_id || modelOrId.name)) || '';
    var e = snapshot || (root && root.AS && root.AS.engine) || {};
    var list = Array.isArray(e.instances) ? e.instances : [];
    var rec = null;
    var firstMatch = null;
    for (var i = 0; i < list.length; i++) {
      var r = list[i] || {};
      if (instanceId) { if (r.instance_id === instanceId && (r.model_id || r.id || r.model) === id) { rec = r; break; } }
      else if ((r.model_id || r.id || r.model) === id) { if (!firstMatch) firstMatch = r; if (phaseOf(r) === 'ready') { rec = r; break; } }
    }
    if (!rec && !instanceId) rec = firstMatch;
    if (!rec && !list.length && e.managed === false) {
      const legacy = e.status || e;
      const legacyId = legacy.model_id || legacy.modelId || legacy.model || '';
      if (legacyId && legacyId !== id) rec = null;
      else if (e.ready === true || phaseOf(legacy) !== 'absent') rec = Object.assign({}, legacy, { managed:false, state:phaseOf(legacy), ready:phaseOf(legacy) === 'ready' });
    }
    var phase = rec ? phaseOf(rec) : 'absent';
    var progress = rec ? progressView(rec.progress) : progressView(null);
    var stopKind = rec ? String(rec.stop_kind || '') : '';
    var errKind = rec ? String(rec.reason || '').toLowerCase() : '';
    var builtin = {
      phase:phase, id:id, instanceId:rec ? String(rec.instance_id || '') : '', instance:rec || null, progress:progress, stopKind:stopKind, errorReason:errKind,
      ready:phase === 'ready', loading:phase === 'loading', stopping:phase === 'stopping', error:phase === 'error', absent:phase === 'absent',
      canChat:phase === 'ready', canLoad:phase === 'absent', canEject:phase === 'ready', canCancel:phase === 'loading', canCleanup:phase === 'error' && errKind === 'cleanup_failed'
    };
    return builtin;
  }
  function counts(snapshot) {
    var out = { ready:0, loading:0, stopping:0, error:0, total:0 };
    var list = snapshot && Array.isArray(snapshot.instances) ? snapshot.instances : [];
    list.forEach(function (rec) { var p = phaseOf(rec); if (out[p] !== undefined) out[p] += 1; out.total += 1; });
    return out;
  }
  function actionsFor(v) {
    if (!v) return [];
    if (v.ready) return ['model.eject'];
    if (v.loading) return ['model.cancel'];
    if (v.error) return [v.canCleanup ? 'model.cleanup.retry' : 'model.retry'];
    if (v.absent) return ['model.load'];
    return [];
  }
  // Shared command layer for every UI surface. These functions only send a command;
  // they never mutate phase locally. The backend ACK + authoritative snapshot decide stopping/loading.
  function commandTransport() {
    var AS = root && root.AS;
    if (!AS || typeof AS.api !== 'function') throw new Error('Aila API transport is unavailable');
    return AS;
  }
  async function startModel(modelId, loadConfig) {
    var id = String(modelId || '').trim(); if (!id) throw new Error('model_id is required');
    var body = { wait:false, model_id:id };
    if (loadConfig && typeof loadConfig === 'object') body.load_config = loadConfig;
    return commandTransport().api('/api/engine/start', { method:'POST', body:body });
  }
  async function stopModel(modelId, instanceId) {
    var id = String(modelId || '').trim(); if (!id) throw new Error('model_id is required');
    var body = { model_id:id }; if (instanceId) body.instance_id = String(instanceId);
    var result = await commandTransport().api('/api/engine/stop', { method:'POST', body:body });
    if (result && result.ok === false && result.state !== 'stopping') throw new Error(result.message || 'release command was not accepted');
    return result;
  }
  return { STAGE_LABELS:STAGE_LABELS, phaseOf:phaseOf, progressView:progressView, view:view, counts:counts, actionsFor:actionsFor, stageLabel:stageLabel, startModel:startModel, stopModel:stopModel };
});
