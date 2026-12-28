/* Native radio/checkbox glyphs must stay still on hover/press; custom-painted controls keep feedback. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log('PASS ' + name); }
const motion = fs.readFileSync(path.join(root, 'web/brand/ref-motion.css'), 'utf8');
const rules = motion.replace(/\/\*[\s\S]*?\*\//g, '');
test('global motion rules never animate generic native radio or checkbox inputs', () => {
  assert.equal(rules.includes('input[type="radio"]'), false);
  assert.equal(rules.includes('input[type="checkbox"]'), false);
  assert.equal(rules.includes(',.mp-slider,input['), false);
});
test('custom-painted parameter checkboxes retain hover, active and transition feedback', () => {
  assert.ok(rules.includes('.mp-check,.mp-slider,'));
  assert.ok(rules.includes('.mp-check:not(:disabled):hover,.mp-check-label:hover .mp-check{'));
  assert.ok(rules.includes('.mp-check:not(:disabled):active{'));
  assert.ok(rules.includes('.rd-row[tabindex]:active,.mp-check:active,'));
});
test('model-default and chat radio controls remain native accent-colored selections', () => {
  const system = fs.readFileSync(path.join(root, 'web/js/ref-settings-system.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'web/brand/ref-settings-system.css'), 'utf8');
  assert.ok(system.includes('class="ssys-radio"'));
  assert.ok(system.includes('type="radio"'));
  assert.ok(css.includes('.ssys-radio input { margin: 3px 0 0; flex-shrink: 0; }'));
  assert.ok(css.includes('.ssys-page input[type="radio"], .ssys-page input[type="checkbox"] { accent-color: var(--ssys-accent); }'));
});
console.log('SUMMARY ' + passed + ' PASS');
