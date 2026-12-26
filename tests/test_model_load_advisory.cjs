/* The capacity estimate is advice: it may warn, silence or fail, but never denies a load. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const moduleCode = fs.readFileSync(path.join(root, 'web/js/ref-settings-system.js'), 'utf8');
const chatCode = fs.readFileSync(path.join(root, 'web/js/ref-chat.js'), 'utf8');
function locales() {
  const registry = {};
  for (const id of ['zh-CN', 'en-US']) vm.runInNewContext(fs.readFileSync(path.join(root, 'web/locales', id + '.js'), 'utf8'), { window: { AILA_I18N_LOCALES: registry } });
  return registry;
}
const catalogs = locales();
function format(template, params) { return String(template).replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, key) => params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match); }
function harness(language) {
  const messages = catalogs[language].messages;
  const toasts = [], opened = [], timers = [];
  const AS = {
    state: { prefs: { guardMode: 'balanced', bypassWarnings: false, guardCustomGb: 24 }, activeModel: 'A' },
    settings: { sys: { memory_available: 10e9, vram_total: 0 } },
    lib: { models: [{ id: 'A', name: 'A', size_bytes: 20e9 }] }, engine: {},
    esc: String, icon: () => '', bytes: n => (n / 1e9).toFixed(1) + ' GB',
    i18n: { t: (key, params) => format(messages[key] == null ? key : messages[key], params) },
    toast: (msg, type, ms) => toasts.push({ msg, type, ms }), saveNow: () => {},
    openLoadModal: model => { opened.push(model); return 'opened'; }
  };
  const window = { AS, addEventListener: () => {} };
  const context = { window, AS, console, CustomEvent: function () {}, setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: () => {}, document: { readyState: 'complete', querySelector: () => null, addEventListener: () => {}, dispatchEvent: () => {} } };
  vm.runInNewContext(moduleCode, context);
  for (const fn of timers.splice(0)) fn();
  return { AS, SS: window.AilaRefSettingsSystem, toasts, opened };
}
let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log('PASS ' + name); }
(async () => {
  const zh = harness('zh-CN');
  await test('over-limit estimate warns but returns permission and keeps the real modal entry point', () => {
    const model = { id:'A', size_bytes:20e9 };
    assert.equal(zh.AS.guardModelLoad(model), true);
    assert.equal(zh.toasts.length, 1);
    assert.equal(zh.toasts[0].type, 'warn');
    assert.match(zh.toasts[0].msg, /加载内存提醒/);
    assert.match(zh.toasts[0].msg, /仍会尝试加载，结果以引擎报告为准/);
    assert.doesNotMatch(zh.toasts[0].msg, /绕过|保护限额/);
    assert.equal(zh.AS.openLoadModal(model), 'opened');
    assert.equal(zh.opened.length, 1);
    assert.equal(zh.AS.openLoadModal.name, 'openLoadModal');
  });
  await test('balanced threshold is strictly advisory and exact boundary is silent', () => {
    assert.equal(zh.SS.guard(10e9).warning, false);
    assert.equal(zh.SS.guard(10e9 + 1).warning, true);
    assert.equal(zh.SS.guard(0).warning, false);
    assert.equal(zh.SS.guard(-1).warning, false);
    assert.equal(zh.SS.guard(20e9).size, 20e9);
    assert.equal(zh.SS.guard(20e9).limit, 10e9);
  });
  await test('relaxed, strict and custom only change when the reminder appears', () => {
    const s = zh.SS.guard;
    zh.AS.state.prefs.guardMode = 'relaxed'; assert.equal(s(12e9).warning, false); assert.equal(s(12e9 + 1).warning, true);
    zh.AS.state.prefs.guardMode = 'strict'; assert.equal(s(8e9).warning, false); assert.equal(s(8e9 + 1).warning, true);
    zh.AS.state.prefs.guardMode = 'custom'; zh.AS.state.prefs.guardCustomGb = 24; const limit = 24 * 1024 ** 3; assert.equal(s(limit).warning, false); assert.equal(s(limit + 1).warning, true);
    assert.equal(zh.AS.guardModelLoad({ id:'A', size_bytes:25e9 }), true);
  });
  await test('the reminder switch controls presentation only: on silences warning, off restores it', () => {
    zh.AS.state.prefs.guardMode = 'balanced'; zh.AS.state.prefs.bypassWarnings = true; const before = zh.toasts.length;
    assert.equal(zh.SS.guard(20e9).warning, false);
    assert.equal(zh.AS.guardModelLoad({ id:'A', size_bytes:20e9 }), true);
    assert.equal(zh.toasts.length, before);
    zh.AS.state.prefs.bypassWarnings = false;
    assert.equal(zh.AS.guardModelLoad({ id:'A', size_bytes:20e9 }), true);
    assert.equal(zh.toasts.length, before + 1);
  });
  await test('off, unknown size and unavailable memory stay non-blocking and silent', () => {
    const local = harness('zh-CN'); local.AS.state.prefs.guardMode = 'off';
    assert.equal(local.AS.guardModelLoad({ id:'A', size_bytes:20e9 }), true); assert.equal(local.toasts.length, 0);
    local.AS.state.prefs.guardMode = 'balanced'; local.AS.guardModelLoad({ id:'Z' }); assert.equal(local.toasts.length, 0);
    local.AS.settings.sys = null; assert.equal(local.SS.guard(20e9).warning, false); assert.equal(local.AS.guardModelLoad({ id:'A', size_bytes:20e9 }), true); assert.equal(local.toasts.length, 0);
  });
  await test('estimator, getter and toast exceptions are contained and still return true', () => {
    const local = harness('zh-CN');
    const hostile = new Proxy({}, { get() { throw new Error('estimate failed'); } });
    assert.equal(local.AS.guardModelLoad(hostile), true); assert.equal(local.toasts.length, 0);
    local.AS.toast = () => { throw new Error('presentation failed'); };
    assert.equal(local.AS.guardModelLoad({ id:'A', size_bytes:20e9 }), true);
  });
  await test('English advisory explicitly says loading will still be attempted', () => {
    const en = harness('en-US');
    assert.equal(en.AS.guardModelLoad({ id:'A', size_bytes:20e9 }), true);
    assert.match(en.toasts[0].msg, /Model Load Memory Reminder/);
    assert.match(en.toasts[0].msg, /loading will still be attempted and the engine result is authoritative/);
  });
  await test('both callers invoke the reminder without a veto branch', () => {
    assert.equal((chatCode.match(/if \(typeof AS\.guardModelLoad === 'function'\) AS\.guardModelLoad\(/g) || []).length, 2);
    assert.doesNotMatch(chatCode, /!AS\.guardModelLoad\(/);
    assert.doesNotMatch(moduleCode, /installLoadGuard|__ssysGuardWrapped/);
  });
  console.log('SUMMARY ' + passed + ' PASS');
})().catch(err => { console.error(err.stack || err); process.exitCode = 1; });