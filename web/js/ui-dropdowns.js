/* Aila Studio · UI Kit / global dropdown enhancer.
 * Finds native selects wherever a page renders them and classifies floating menu surfaces.
 * See docs/UI-KIT.md for the ownership contract and extension points. */
(function () {
  'use strict';
  const AS = window.AS; if (!AS) return;
  const SELECTOR = 'select:not([multiple]):not([size]):not([data-ui-enhanced])';
  const SURFACES = ['.menu', '.popover', '.ref-quick-models', '.ref-integrations', '.dlx-pop', '.downloads-popover', '.update-pop', '.mp-menu', '.ref-split-menu'];
  let active = null, layer = null, seq = 0, queued = false, observer = null;
  let typeText = '', typeAt = 0;
  const $ = (s, r = document) => r.querySelector(s);
  const setAttr = (el, name, value) => { if (!el) return; const v = String(value); if (el.getAttribute(name) !== v) el.setAttribute(name, v); };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const check = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function ensureLayer() {
    if (layer && layer.isConnected) return layer;
    layer = document.getElementById('uiKitLayer');
    if (!layer) { layer = document.createElement('div'); layer.id = 'uiKitLayer'; layer.className = 'ui-kit-layer'; document.body.appendChild(layer); }
    return layer;
  }

  function enabledIndexes(select) {
    const out = [];
    for (let i = 0; i < select.options.length; i++) { const o = select.options[i]; if (!o.disabled && !(o.parentElement && o.parentElement.disabled)) out.push(i); }
    return out;
  }

  function sync(select) {
    const wrap = select.closest('.ui-select'); if (!wrap) return;
    const disabled = !!select.disabled, proxy = wrap.querySelector('.ui-select-proxy');
    wrap.classList.toggle('is-disabled', disabled);
    setAttr(wrap, 'data-ui-value', select.value == null ? '' : String(select.value));
    if (proxy) {
      if (proxy.disabled !== disabled) proxy.disabled = disabled;
      const label = select.getAttribute('aria-label') || (select.labels && select.labels[0] && select.labels[0].textContent) || '选择选项';
      const valueText = select.selectedOptions && select.selectedOptions[0] ? select.selectedOptions[0].text : '';
      setAttr(proxy, 'aria-label', valueText ? label + ': ' + valueText : label);
      setAttr(proxy, 'aria-expanded', active && active.select === select ? 'true' : 'false');
    }
    if (active && active.select === select && disabled) close(false);
  }

  function setActive(index) {
    if (!active) return;
    const opts = Array.from(active.menu.querySelectorAll('.ui-select-option'));
    active.index = index;
    opts.forEach(o => { const on = Number(o.dataset.uiIndex) === index; o.classList.toggle('is-active', on); });
    const current = opts.find(o => Number(o.dataset.uiIndex) === index);
    if (current) { setAttr(active.proxy, 'aria-activedescendant', current.id); try { current.scrollIntoView({ block: 'nearest' }); } catch (_) {} }
  }

  function typeahead(select, k) {
    const now = Date.now();
    if (now - typeAt > 700) typeText = '';
    typeAt = now; typeText += k.toLowerCase();
    const enabled = enabledIndexes(select);
    const match = list => list.find(i => (select.options[i].text || '').trim().toLowerCase().startsWith(typeText));
    let hit = match(enabled);
    if (hit == null && typeText.length > 1) { typeText = k.toLowerCase(); hit = match(enabled); }
    return hit;
  }

  function move(delta) {
    if (!active) return;
    const enabled = active.enabled; if (!enabled.length) return;
    let at = enabled.indexOf(active.index); if (at < 0) at = delta > 0 ? -1 : 0;
    setActive(enabled[(at + delta + enabled.length) % enabled.length]);
  }

  function close(restoreFocus) {
    if (!active) return;
    const a = active; active = null;
    typeText = ''; typeAt = 0;
    if (a.proxy) { a.proxy.setAttribute('aria-expanded', 'false'); a.proxy.removeAttribute('aria-activedescendant'); }
    const menu = a.menu;
    if (!menu || !menu.isConnected) return;
    menu.classList.remove('is-active-surface');
    const remove = () => { if (menu.parentNode) menu.remove(); };
    if (AS.animateDismiss) { menu.__opener = a.proxy; AS.animateDismiss(menu, remove); } else remove();
    if (restoreFocus && a.proxy && a.proxy.isConnected) { try { a.proxy.focus({ preventScroll: true }); } catch (_) {} }
  }

  function choose(index) {
    if (!active) return;
    const select = active.select, option = select.options[index];
    if (!option || option.disabled) return;
    close(false);
    select.selectedIndex = index;
    try { select.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
    try { select.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
    sync(select);
  }

  function position(menu, select) {
    const r = select.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
    const cap = Math.min(380, vw - 16);
    menu.style.minWidth = Math.min(Math.max(96, Math.round(r.width)), cap) + 'px';
    menu.style.maxWidth = cap + 'px';
    menu.style.left = '8px'; menu.style.top = '8px';
    // offsetWidth/Height are the final layout box, unaffected by the opening transform scale.
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    let left = Math.max(8, Math.min(r.left, vw - mw - 8));
    let top = r.bottom + 6;
    if (top + mh > vh - 8 && r.top - mh - 6 >= 8) top = r.top - mh - 6;
    top = Math.max(8, Math.min(top, vh - mh - 8));
    menu.style.left = Math.round(left) + 'px'; menu.style.top = Math.round(top) + 'px';
    menu.style.setProperty('--ui-origin-x', Math.round(r.left + r.width / 2 - left) + 'px');
    menu.dataset.uiPlacement = top < r.top ? 'top' : 'bottom';
  }

  function open(select, preferLast) {
    if (!select || select.disabled) return;
    if (active && active.select === select) return;
    close(false);
    const enabled = enabledIndexes(select); if (!enabled.length) return;
    const proxy = select.closest('.ui-select') && select.closest('.ui-select').querySelector('.ui-select-proxy');
    ensureLayer();
    // One live menu per layer; a fading predecessor is replaced immediately on rapid switches.
    Array.from(layer.children).forEach(n => n.remove());
    const menu = document.createElement('div'); const listId = 'ui-select-list-' + (++seq);
    menu.className = 'ui-select-menu ui-dropdown-surface'; menu.id = listId; menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-label', select.getAttribute('aria-label') || select.labels && select.labels[0] && select.labels[0].textContent.trim() || '选择选项');
    menu.dataset.uiShell = 'dropdown'; menu.dataset.uiSurface = 'select';
    // Keep global page dismissors (core.js checks [data-keep-menu]) from closing the menu mid-click.
    menu.setAttribute('data-keep-menu', '');
    // Pointer parity with the keyboard path: keep focus on the proxy, follow hover, commit on click.
    menu.addEventListener('mousedown', e => { if (e.target && e.target.closest && e.target.closest('.ui-select-option')) e.preventDefault(); });

    Array.from(select.children).forEach(child => {
      if (child.tagName === 'OPTGROUP') {
        const head = document.createElement('div'); head.className = 'ui-select-group'; head.setAttribute('role', 'presentation'); head.textContent = child.label; menu.appendChild(head);
        Array.from(child.children).forEach(addOption);
      } else if (child.tagName === 'OPTION') addOption(child);
    });
    function addOption(opt) {
      const index = opt.index, button = document.createElement('button'); button.type = 'button'; button.id = listId + '-' + index;
      button.className = 'ui-select-option'; button.dataset.uiIndex = String(index); button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(index === select.selectedIndex));
      button.disabled = !!opt.disabled || !!(opt.parentElement && opt.parentElement.disabled);
      const label = document.createElement('span'); label.className = 'ui-select-option-label'; label.textContent = opt.label || opt.textContent || '';
      const tick = document.createElement('span'); tick.className = 'ui-select-check'; tick.innerHTML = check;
      button.append(label, tick); menu.appendChild(button);
      button.addEventListener('mousedown', e => e.preventDefault());
      button.addEventListener('mouseover', () => { if (!button.disabled) setActive(index); });
      button.addEventListener('click', e => { e.preventDefault(); if (!button.disabled) choose(index); });
    }
    layer.appendChild(menu);
    typeText = ''; typeAt = 0;
    let start = enabled.includes(select.selectedIndex) ? select.selectedIndex : enabled[0];
    if (preferLast) start = enabled[enabled.length - 1];
    active = { select, proxy, menu, enabled, index: start };
    try { proxy.focus({ preventScroll: true }); } catch (_) {}
    if (proxy) { proxy.setAttribute('aria-expanded', 'true'); proxy.setAttribute('aria-controls', listId); }
    setActive(start); position(menu, select);
    // Keep the native select as the visible, focusable trigger; it remains the single source of truth.
    if (!select.__uiBound) bindSelect(select);
    requestAnimationFrame(() => { if (active && active.menu === menu) menu.classList.add('is-active-surface'); });
  }

  function menuKey(e) {
    if (!active) return;
    const k = e.key;
    if (k === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (k === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (k === 'Home') { e.preventDefault(); const en = active.enabled; if (en.length) setActive(en[0]); }
    else if (k === 'End') { e.preventDefault(); const en = active.enabled; if (en.length) setActive(en[en.length - 1]); }
    else if (k === 'Enter' || k === ' ' || k === 'Spacebar') { e.preventDefault(); if (active.enabled.includes(active.index)) choose(active.index); }
    else if (k === 'Escape') { e.preventDefault(); close(true); }
    else if (k === 'Tab') { close(false); }
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const match = typeahead(active.select, k); if (match != null) setActive(match);
    }
  }

  function bindSelect(select) {
    const wrap = select.closest('.ui-select'), proxy = wrap && wrap.querySelector('.ui-select-proxy');
    if (!proxy || select.__uiBound) return;
    select.__uiBound = true;
    // The transparent proxy owns pointer/keyboard input so the browser's unstyled native popup never opens.
    select.tabIndex = -1; select.setAttribute('aria-hidden', 'true');
    proxy.addEventListener('mousedown', e => { if (e.button !== 0 || proxy.disabled) return; e.preventDefault(); e.stopPropagation(); if (active && active.select === select) close(true); else { if (AS.closeMenus) AS.closeMenus(); open(select); } });
    proxy.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); });
    proxy.addEventListener('keydown', e => {
      if (proxy.disabled) return;
      if (active && active.select === select) {
        if (e.key === 'Tab') { close(false); return; } // Let the browser move focus; Tab only dismisses.
        if (!['Shift','Control','Alt','Meta'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); menuKey(e); }
        return;
      }
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'F4' || (e.altKey && e.key === 'ArrowDown')) { e.preventDefault(); e.stopPropagation(); open(select, e.key === 'ArrowUp'); }
    });
    // label[for] and other programmatic focus must land on the proxy, never the aria-hidden native select.
    select.addEventListener('focus', () => { try { proxy.focus({ preventScroll: true }); } catch (_) {} });
    proxy.addEventListener('blur', () => setTimeout(() => {
      if (!active || active.select !== select) return;
      const ae = document.activeElement;
      if (ae && (ae === proxy || active.menu.contains(ae))) return;
      close(false);
    }, 0));
    select.addEventListener('change', () => sync(select));
  }

  function enhance(select) {
    if (!select || !select.parentNode || select.dataset.uiEnhanced) return;
    // A select owned by a wrapper was already handled; mark before DOM moves so the observer is idempotent.
    select.dataset.uiEnhanced = '1';
    // Mirror layout-critical computed flex values onto the wrapper: the native select keeps painting,
    // but its flex sizing (e.g. .mp-select.mp-wide { flex: 1 1 auto }) must apply to the new flex item.
    let layout = null;
    try { const cs = getComputedStyle(select); if (cs && (cs.flexGrow !== '0' || cs.flexShrink !== '1' || cs.flexBasis !== 'auto')) layout = { flex: cs.flex, minWidth: cs.minWidth, maxWidth: cs.maxWidth, alignSelf: cs.alignSelf }; } catch (_) {}
    const wrap = document.createElement('span'); wrap.className = 'ui-select ui-shell'; wrap.dataset.uiShell = 'select';
    select.parentNode.insertBefore(wrap, select); wrap.appendChild(select); select.classList.add('ui-native-select');
    if (layout) { wrap.style.flex = layout.flex; if (layout.minWidth && layout.minWidth !== 'auto') wrap.style.minWidth = layout.minWidth; if (layout.maxWidth && layout.maxWidth !== 'none') wrap.style.maxWidth = layout.maxWidth; if (layout.alignSelf && layout.alignSelf !== 'auto') wrap.style.alignSelf = layout.alignSelf; select.style.width = '100%'; select.style.maxWidth = '100%'; select.style.minWidth = '0'; }
    const proxy = document.createElement('button'); proxy.type = 'button'; proxy.className = 'ui-select-proxy'; proxy.setAttribute('role', 'combobox'); proxy.setAttribute('aria-haspopup', 'listbox'); proxy.setAttribute('aria-expanded', 'false'); proxy.tabIndex = 0; wrap.appendChild(proxy);
    bindSelect(select); sync(select);
  }

  function classify(el) {
    if (!el || el.nodeType !== 1) return;
    const matches = SURFACES.some(s => { try { return el.matches(s); } catch (_) { return false; } });
    if (matches && !el.classList.contains('ui-dropdown-surface')) {
      el.classList.add('ui-dropdown-surface'); el.dataset.uiShell = 'dropdown';
      if (!el.dataset.uiSurface) el.dataset.uiSurface = el.classList.contains('menu') ? 'menu' : el.className.split(/\s+/)[0] || 'popover';
    }
  }

  function scan(scope) {
    const base = scope && scope.nodeType === 1 ? scope : document;
    if (base !== document && base.matches && base.matches(SELECTOR)) enhance(base);
    if (base.querySelectorAll) base.querySelectorAll(SELECTOR).forEach(enhance);
    if (base !== document && base.matches) classify(base);
    if (base.querySelectorAll) base.querySelectorAll(SURFACES.join(',')).forEach(classify);
    if (base.matches && base.matches('select.ui-native-select')) sync(base);
    if (base.querySelectorAll) base.querySelectorAll('select.ui-native-select').forEach(sync);
  }
  function schedule() { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; scan(document); }); }

  // Pointer, scroll and viewport lifecycle. Capturing mousedown runs before page-level dismissors.
  document.addEventListener('mousedown', e => { if (active && !active.menu.contains(e.target) && e.target !== active.proxy && e.target !== active.select) close(false); }, true);
  document.addEventListener('scroll', e => { if (active && !active.menu.contains(e.target)) close(false); }, true);
  window.addEventListener('resize', () => close(false));
  window.addEventListener('blur', () => close(false));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  function init() {
    if (!document.body || observer) return;
    scan(document);
    observer = new MutationObserver(records => {
      let needsScan = false;
      for (const rec of records) {
        if (rec.type === 'attributes') {
          if (rec.target.matches && rec.target.matches('select.ui-native-select')) sync(rec.target);
          else needsScan = true;
        }
        if (rec.addedNodes && rec.addedNodes.length) { for (const n of rec.addedNodes) if (n.nodeType === 1) scan(n); }
      }
      // Added subtrees are scanned exactly once above; only unmatched attribute changes need a batched rescan.
      if (needsScan) schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'class', 'style', 'hidden', 'value'] });
  }

  AS.uiKit = { version: '1.0.0', scan, enhance, sync, classify, refresh: schedule, close: restoreFocus => close(!!restoreFocus), getActive: () => active ? { select: active.select, menu: active.menu, index: active.index } : null };
  AS.uiDropdowns = AS.uiKit;
})();