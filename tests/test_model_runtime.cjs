/* Regression: the browser shared runtime must reach AS.api, not lose its host binding. */
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const runtimePath = path.resolve(__dirname, '../web/js/model-runtime.js');
const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
const oldWindow = globalThis.window;
function loadFresh() { delete require.cache[require.resolve(runtimePath)]; return require(runtimePath); }
async function main() {
  let passed = 0;
  async function test(name, fn) { await fn(); passed += 1; console.log('PASS ' + name); }
  try {
    delete globalThis.window;
    const pure = loadFresh();
    await test('Node projection without a browser host or snapshot remains safe', () => {
      const v = pure.view('A');
      assert.equal(v.phase, 'absent');
      assert.equal(v.canLoad, true);
    });
    await test('missing browser transport reports its own contract error', async () => {
      await assert.rejects(pure.startModel('A'), /Aila API transport is unavailable/);
      await assert.rejects(pure.stopModel('A'), /Aila API transport is unavailable/);
    });
    const calls = [];
    const transport = {
      engine: { managed: true, instances: [{ model_id: 'A', state: 'ready', ready: true }, { model_id: 'B', state: 'loading', progress: { kind: 'stages', completed: 1, total: 3, stageKey: 'loading_llm' } }] },
      async api(url, opts) { calls.push({ url, method: opts.method, body: opts.body }); return { ok: true }; }
    };
    globalThis.window = { AS: transport };
    const browser = loadFresh();
    await test('browser global registration exposes the same runtime API', () => {
      assert.equal(globalThis.window.AilaModelRuntime, browser);
      assert.equal(transport.modelRuntime, browser);
    });
    await test('view without explicit snapshot reads the browser engine state', () => {
      assert.equal(browser.view('A').phase, 'ready');
      assert.equal(browser.view('B').phase, 'loading');
      assert.equal(browser.view('C').phase, 'absent');
    });
    await test('startModel posts model id and one-shot load config through the browser API', async () => {
      const config = { context_length: 8192, cpu_threads: 4 };
      assert.deepEqual(await browser.startModel(' A ', config), { ok: true });
      assert.deepEqual(calls.at(-1), { url: '/api/engine/start', method: 'POST', body: { wait: false, model_id: 'A', load_config: config } });
      assert.equal(typeof browser.startModel, 'function');
    });
    await test('startModel omits load_config for a saved or fallback launch', async () => {
      await browser.startModel('A');
      assert.deepEqual(calls.at(-1), { url: '/api/engine/start', method: 'POST', body: { wait: false, model_id: 'A' } });
      assert.equal('load_config' in calls.at(-1).body, false);
    });
    await test('stopModel posts only the requested resident model', async () => {
      await browser.stopModel(' B ');
      assert.deepEqual(calls.at(-1), { url: '/api/engine/stop', method: 'POST', body: { model_id: 'B' } });
      assert.equal(calls.length, 3);
    });
    await test('same-model instances project independently and default view prefers a ready sibling', () => {
      transport.engine.instances = [
        { instance_id: 'i1', model_id: 'A', state: 'ready', ready: true, port: 8123 },
        { instance_id: 'i2', model_id: 'A', state: 'loading', ready: false, port: 8124 },
        { instance_id: 'i3', model_id: 'A', state: 'ready', ready: true, port: 8125 }
      ];
      assert.equal(browser.view('A', null, 'i2').phase, 'loading');
      assert.equal(browser.view('A', null, 'i2').instanceId, 'i2');
      assert.equal(browser.view('A', null, 'i3').instance.port, 8125);
      assert.equal(browser.view('A').instanceId, 'i1');
      assert.equal(browser.view('A', null, 'missing').phase, 'absent');
      assert.equal(browser.view('A', null, 'missing').instance, null);
    });
    await test('stopModel can release one exact instance without naming its siblings', async () => {
      await browser.stopModel('A', 'i2');
      assert.deepEqual(calls.at(-1), { url: '/api/engine/stop', method: 'POST', body: { model_id: 'A', instance_id: 'i2' } });
    });
    console.log('SUMMARY ' + passed + ' PASS');
  } finally {
    delete require.cache[require.resolve(runtimePath)];
    if (hadWindow) globalThis.window = oldWindow; else delete globalThis.window;
  }
}
main().catch(err => { console.error(err.stack || err); process.exitCode = 1; });
