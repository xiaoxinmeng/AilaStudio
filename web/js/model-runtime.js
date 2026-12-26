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
  function progressView(raw) {
    var p = raw && typeof raw === 'object' && raw.kind ? raw : null;
    if (p && p.kind === 'measured') {
      var done = safeNumber(p.completed), total = safeNumber(p.total);
      if (done !== null && total !== null && total > 0 && done >= 0 && done <= total) {
        var ratio = done / total;
        var stage = stageLabel(p.stageKey || '');
        var amount = done + '/' + total + (p.unit ? ' ' + p.unit : '');
        return { kind:'measured', hasValue:true, completed:done, total:total, unit:String(p.unit || ''), ratio:ratio, percent:ratio * 100, label:amount + (p.stageKey ? ' · ' + stage : ''), ariaNow:done, ariaMin:0, ariaMax:total, ariaText:(p.stageKey ? stage + ' ' : '') + amount };
      }
      return { kind:'unknown', hasValue:false, ratio:null, percent:null, label:stageLabel('starting'), ariaRole:'status' };
    }
    if (p && p.kind === 'stages') {
      var c = Number(p.completed), t = Number(p.total);
      if (isFinite(c) && isFinite(t) && t > 0 && c >= 0 && c <= t && Math.floor(c) === c && Math.floor(t) === t) {
        var stageText = stageLabel(p.stageKey || '');
        return { kind:'stages', hasValue:true, completed:c, total:t, ratio:c/t, percent:c/t * 100, label:'阶段 ' + c + '/' + t + ' · ' + stageText, ariaNow:c, ariaMin:0, ariaMax:t, ariaText:'阶段 ' + c + '/' + t + ' · ' + stageText };
      }
      return { kind:'unknown', hasValue:false, ratio:null, percent:null, label:stageLabel('starting'), ariaRole:'status' };
    }
    if (p && p.kind === 'unknown') {
      return { kind:'unknown', hasValue:false, ratio:null, percent:null, label:stageLabel(p.stageKey || 'starting'), ariaRole:'status' };
    }
    // Deliberately do not interpret a bare number: 1 may mean 1% or 1/1. It is not evidence.
    return { kind:'unknown', hasValue:false, ratio:null, percent:null, label:stageLabel('starting'), ariaRole:'status' };
  }
  function view(modelOrId, snapshot) {
    var id = typeof modelOrId === 'string' ? modelOrId : (modelOrId && (modelOrId.id || modelOrId.model_id || modelOrId.name)) || '';
    var e = snapshot || (root && root.AS && root.AS.engine) || {};
    var list = Array.isArray(e.instances) ? e.instances : [];
    var rec = null;
    for (var i = 0; i < list.length; i++) {
      var r = list[i] || {};
      if ((r.model_id || r.id || r.model) === id) { rec = r; break; }
    }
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
      phase:phase, id:id, instance:rec || null, progress:progress, stopKind:stopKind, errorReason:errKind,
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
  async function stopModel(modelId) {
    var id = String(modelId || '').trim(); if (!id) throw new Error('model_id is required');
    var result = await commandTransport().api('/api/engine/stop', { method:'POST', body:{ model_id:id } });
    if (result && result.ok === false && result.state !== 'stopping') throw new Error(result.message || 'release command was not accepted');
    return result;
  }
  return { STAGE_LABELS:STAGE_LABELS, phaseOf:phaseOf, progressView:progressView, view:view, counts:counts, actionsFor:actionsFor, stageLabel:stageLabel, startModel:startModel, stopModel:stopModel };
});
