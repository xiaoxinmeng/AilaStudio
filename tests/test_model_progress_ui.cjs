/* Real measured progress must drive percentages; startup stages are labels only. */
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const runtime = require(path.resolve(__dirname, '../web/js/model-runtime.js'));
let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log('PASS ' + name); }
test('resident-byte progress fills from real measured work and labels its unit', () => {
  const v = runtime.progressView({ kind:'measured', completed:5*1024**3, total:8*1024**3, unit:'resident_bytes', stageKey:'loading_llm' });
  assert.equal(v.hasValue, true); assert.equal(v.kind, 'measured'); assert.equal(v.percent, 62.5); assert.equal(v.completed, 5*1024**3); assert.equal(v.total, 8*1024**3);
  assert.match(v.label, /模型进程常驻内存 5\.0 GB \/ 8\.0 GB/); assert.match(v.ariaText, /正在加载模型权重/);
});
test('a met prior peak stays below 100 until the engine becomes ready', () => {
  const at = runtime.progressView({ kind:'measured', completed:8*1024**3, total:8*1024**3, unit:'resident_bytes', stageKey:'loading_llm' });
  assert.equal(at.percent, 99); assert.equal(at.ariaNow, 8*1024**3); assert.equal(at.ariaMax, 8*1024**3);
});
test('startup stages never become a percentage or 1-of-3 fraction', () => {
  const v = runtime.progressView({ kind:'stages', completed:1, total:3, stageKey:'loading_llm' });
  assert.equal(v.kind, 'stages'); assert.equal(v.hasValue, false); assert.equal(v.percent, null); assert.equal(v.hasOwnProperty('ratio'), true); assert.equal(v.ratio, null);
  assert.equal(v.label, '正在加载模型权重'); assert.doesNotMatch(v.label, /阶段|1\/3/);
});
test('unknown progress may show measured resident bytes but no percent', () => {
  const v = runtime.progressView({ kind:'unknown', stageKey:'loading_llm', observedBytes:2*1024**3 });
  assert.equal(v.hasValue, false); assert.equal(v.percent, null); assert.equal(v.label, '正在加载模型权重 · 已常驻 2.0 GB');
  assert.equal(runtime.progressView({ kind:'unknown', stageKey:'starting' }).label, '正在启动推理进程');
});
test('future native measured counters keep their original generic projection', () => {
  const v = runtime.progressView({ kind:'measured', completed:2, total:8, unit:'experts', stageKey:'loading_llm' });
  assert.equal(v.hasValue, true); assert.equal(v.percent, 25); assert.equal(v.label, '2/8 experts · 正在加载模型权重');
});
test('malformed measurements and bare numbers stay unknown', () => {
  for (const p of [{ kind:'measured', completed:9, total:8, unit:'x' }, { kind:'measured', completed:-1, total:8, unit:'x' }, { kind:'measured', completed:1, total:0, unit:'x' }, { kind:'measured', completed:1, total:2, unit:'' }, 1, null]) assert.equal(runtime.progressView(p).hasValue, false);
});
test('failed runtime phases expose retry and cleanup actions distinctly', () => {
  const view = (reason) => runtime.view('A', { managed:true, instances:[{model_id:'A', state:'error', ready:false, reason}] });
  assert.deepEqual(runtime.actionsFor(view('engine_process_exited')), ['model.retry']);
  assert.deepEqual(runtime.actionsFor(view('cleanup_failed')), ['model.cleanup.retry']);
});
console.log('SUMMARY ' + passed + ' PASS');