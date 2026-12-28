/* Runtime selectors must flow through the global UI Kit enhancer, not paint a native popup. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log('PASS ' + name); }
test('runtime and developer-runtime controls leave enhancement to ui-dropdowns', () => {
  const runtime = read('web/js/ref-settings-runtime.js'), developer = read('web/js/ref-developer-runtime.js');
  assert.equal(runtime.includes('data-ui-enhanced'), false);
  assert.equal(developer.includes('data-ui-enhanced'), false);
  assert.equal((runtime.match(/<select id=/g) || []).length, 5);
  assert.ok(developer.includes("<select class='dev-rt-select'"));
  // Only the enhancer itself may write this idempotency marker.
  const enhancer = read('web/js/ui-dropdowns.js');
  assert.ok(enhancer.includes("select.dataset.uiEnhanced = '1'"));
});
test('generated assets preserve stylesheet cascade and load enhancer after deferred runtime renderers', () => {
  const html = read('web/index.html');
  const manifest = read('packaging/build_boot.py');
  const at = (text, token) => { const i = text.indexOf(token); assert.ok(i > 0, token); return i; };
  assert.ok(html.includes('brand/aila.boot.css?v=') && html.includes('js/aila.boot.js?v='));
  assert.ok(html.includes('name="aila-deferred-bundle" content="js/aila.lazy.js?v='));
  assert.ok(at(manifest, '"brand/ref-settings-runtime.css"') < at(manifest, '"brand/ref-developer-runtime.css"'));
  assert.ok(at(manifest, '"brand/ref-developer-runtime.css"') < at(manifest, '"brand/ui-kit.css"'));
  const lazy = read('web/js/aila.lazy.js');
  assert.ok(lazy.includes('ui-select-proxy') && lazy.includes('uiEnhanced'));
  assert.ok(lazy.lastIndexOf('ui-select-proxy') > lazy.indexOf('dev-rt-select'));
});
test('runtime pages bridge the enhanced wrapper dimensions and interaction states', () => {
  const runtime = read('web/brand/ref-settings-runtime.css'), developer = read('web/brand/ref-developer-runtime.css');
  for (const css of [runtime, developer]) {
    assert.ok(css.includes('.ui-select-proxy:focus-visible'));
    assert.ok(css.includes('.ui-select-proxy[aria-expanded="true"]'));
    assert.ok(css.includes('.ui-select:hover > select:not(:disabled)') || css.includes('.ui-select > .dev-rt-select:not(:disabled)'));
  }
  assert.ok(runtime.includes('.rtui-select > .ui-select { flex: 1 1 auto; width: 100%; min-width: 0; }'));
  assert.ok(developer.includes('.dev-rt-selectwrap > .ui-select { flex: 0 1 auto; min-width: 0; max-width: 100%; }'));
});
console.log('SUMMARY ' + passed + ' PASS');
