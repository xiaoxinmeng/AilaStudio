/* JIT idle-unload settings: defaults, validation, durable API requests, ordering and rollback. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const api = require('../web/js/jit-settings.js');
const root = path.resolve(__dirname, '..');
let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log('PASS ' + name); }
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
(async () => {
  await test('official defaults are enabled with a 60 minute TTL', () => {
    assert.deepEqual(api.DEFAULTS, { enabled: true, ttlMinutes: 60 });
    assert.deepEqual(api.fromSettings({ settings: {} }), { enabled: true, ttlMinutes: 60 });
    assert.deepEqual(api.fromSettings(null), { enabled: true, ttlMinutes: 60 });
  });
  await test('backend seconds convert to minutes and malformed capacities fall back safely', () => {
    assert.deepEqual(api.fromSettings({ settings: { jit_auto_unload: false, jit_idle_ttl_seconds: 90 } }), { enabled: false, ttlMinutes: 2 });
    assert.deepEqual(api.fromSettings({ settings: { jit_auto_unload: 1, jit_idle_ttl_seconds: 'bad' } }), { enabled: true, ttlMinutes: 60 });
    for (const bad of [0, -4, 0.4, NaN, Infinity, '', null, undefined]) assert.equal(api.clampMinutes(bad), typeof bad === 'number' && Number.isFinite(bad) && bad <= 0.4 ? 1 : 60);
    for (const [input, expected] of [[1,1],[1.49,1],[1.5,2],[60,60],[1440,1440],[1441,1440],[99999,1440],['15',15]]) assert.equal(api.clampMinutes(input), expected);
  });
  await test('PUT payload uses only real backend keys with seconds, not placeholder preferences', () => {
    assert.deepEqual(api.patch(true, 60), { jit_auto_unload: true, jit_idle_ttl_seconds: 3600 });
    assert.deepEqual(api.patch(false, 0), { jit_auto_unload: false, jit_idle_ttl_seconds: 60 });
    assert.deepEqual(api.patch(true, 99999), { jit_auto_unload: true, jit_idle_ttl_seconds: 86400 });
  });
  await test('load fetches authoritative settings, disables controls while waiting and reflects server normalization', async () => {
    const pending = deferred(), calls = [], changes = [], errors = [];
    const controller = api.createController({ initial: { enabled: false, ttlMinutes: 15 }, api: (url, init) => { calls.push([url, init]); return pending.promise; }, onChange: s => changes.push(s), notify: (...a) => errors.push(a) });
    const loading = controller.load();
    assert.deepEqual(controller.snapshot(), { enabled: false, ttlMinutes: 15, busy: true, loading: true, saving: false });
    assert.deepEqual(calls, [['/api/settings', undefined]]);
    pending.resolve({ settings: { jit_auto_unload: true, jit_idle_ttl_seconds: 120 } });
    assert.deepEqual(await loading, { enabled: true, ttlMinutes: 2, busy: false, loading: false, saving: false });
    assert.deepEqual(changes.at(-1), controller.snapshot()); assert.equal(errors.length, 0);
  });
  await test('save publishes optimistic values, persists clamped minutes as seconds and ignores duplicate input while busy', async () => {
    const pending = deferred(), calls = [], changes = [], errors = [];
    const controller = api.createController({ initial: { enabled: true, ttlMinutes: 60 }, api: (url, init) => { calls.push([url, init]); return pending.promise; }, onChange: s => changes.push(s), notify: (...a) => errors.push(a) });
    const saving = controller.save(false, 99999);
    assert.deepEqual(controller.snapshot(), { enabled: false, ttlMinutes: 1440, busy: true, loading: false, saving: true });
    assert.equal(calls.length, 1); assert.equal(calls[0][0], '/api/settings'); assert.equal(calls[0][1].method, 'PUT');
    assert.deepEqual(calls[0][1].body, { jit_auto_unload: false, jit_idle_ttl_seconds: 86400 });
    await controller.save(true, 5); assert.equal(calls.length, 1); assert.equal(changes.length, 1);
    pending.resolve({ settings: { jit_auto_unload: false, jit_idle_ttl_seconds: 7200 } });
    assert.deepEqual(await saving, { enabled: false, ttlMinutes: 120, busy: false, loading: false, saving: false });
    assert.deepEqual(changes.at(-1), controller.snapshot()); assert.equal(errors.length, 0);
  });
  await test('failed save rolls back displayed and local values and reports the failure', async () => {
    const pending = deferred(), changes = [], errors = [], error = new Error('offline');
    const controller = api.createController({ initial: { enabled: true, ttlMinutes: 30 }, api: () => pending.promise, onChange: s => changes.push(s), notify: (...a) => errors.push(a) });
    const saving = controller.save(false, 1); const optimistic = controller.snapshot();
    assert.deepEqual(optimistic, { enabled: false, ttlMinutes: 1, busy: true, loading: false, saving: true });
    pending.reject(error);
    assert.deepEqual(await saving, { enabled: true, ttlMinutes: 30, busy: false, loading: false, saving: false });
    assert.deepEqual(changes.map(x => [x.enabled, x.ttlMinutes, x.busy]), [[false,1,true],[true,30,false]]);
    assert.deepEqual(errors, [['save', error]]);
  });
  await test('failed load keeps the last applied values editable and reports the failure', async () => {
    const error = new Error('settings unavailable'), errors = [], changes = [];
    const controller = api.createController({ initial: { enabled: false, ttlMinutes: 12 }, api: () => Promise.reject(error), onChange: s => changes.push(s), notify: (...a) => errors.push(a) });
    assert.deepEqual(await controller.load(), { enabled: false, ttlMinutes: 12, busy: false, loading: false, saving: false });
    assert.equal(changes[0].busy, true); assert.deepEqual(errors, [['load', error]]);
  });
  await test('a stale load response cannot overwrite a newer one', async () => {
    const first = deferred(), second = deferred(), queue = [first, second], changes = [];
    const controller = api.createController({ initial: { enabled: true, ttlMinutes: 60 }, api: () => queue.shift().promise, onChange: s => changes.push(s) });
    const one = controller.load(), two = controller.load();
    second.resolve({ settings: { jit_auto_unload: false, jit_idle_ttl_seconds: 7200 } });
    assert.deepEqual(await two, { enabled: false, ttlMinutes: 120, busy: false, loading: false, saving: false });
    const count = changes.length; first.resolve({ settings: { jit_auto_unload: true, jit_idle_ttl_seconds: 60 } });
    assert.deepEqual(await one, { enabled: false, ttlMinutes: 120, busy: false, loading: false, saving: false }); assert.equal(changes.length, count);
  });
  await test('developer page is wired to real module, has no pending badge and keeps both locales active', () => {
    const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
    const app = fs.readFileSync(path.join(root, 'web/js/ref-settings-app.js'), 'utf8');
    const core = fs.readFileSync(path.join(root, 'web/js/core.js'), 'utf8');
    const manifest = fs.readFileSync(path.join(root, 'packaging/build_boot.py'), 'utf8');
    assert.ok(html.includes('aila.boot.js') && html.includes('aila-deferred-bundle'));
    assert.ok(!html.includes('js/jit-settings.js'), 'secondary modules are generated, not direct blocking tags');
    assert.ok(manifest.includes('"js/jit-settings.js", "js/ref-settings-app.js"'), 'JIT controller must precede the settings UI in the deferred bundle');
    const lazy = fs.readFileSync(path.join(root, 'web/js/aila.lazy.js'), 'utf8');
    assert.ok(lazy.includes('loadJitSettings') && lazy.includes('settings.developer.section.jit'));
    assert.ok(app.includes("section(esc(t('settings.developer.section.jit')),"));
    assert.ok(!app.includes("pendingBadge(t('settings.developer.jitPending'))"));
    assert.ok(app.includes("controller.save(!!jitToggle.checked, state.prefs.jitTTL)"));
    assert.ok(app.includes("controller.save(!!state.prefs.jitEnabled, jitTTL.value)"));
    assert.ok(app.includes("AS.loadJitSettings = function"));
    assert.ok(core.includes("jitEnabled: true, jitTTL: 60, jitDefaultsRev: 1"));
    for (const id of ['zh-CN', 'en-US']) {
      const registry = {}, code = fs.readFileSync(path.join(root, 'web/locales', id + '.js'), 'utf8'); new Function('window', code)({ AILA_I18N_LOCALES: registry });
      const messages = registry[id].messages; assert.equal(messages['settings.developer.jitPending'], undefined);
      assert.ok((messages['settings.developer.jitEnabledDesc'] + messages['settings.developer.jitTtlDesc']).includes(id === 'zh-CN' ? '手动加载' : 'Manually loaded'));
      assert.ok((messages['settings.developer.jitEnabledDesc'] + messages['settings.developer.jitTtlDesc']).includes(id === 'zh-CN' ? '请求' : 'request'));
    }
  });
  console.log('SUMMARY ' + passed + ' PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
