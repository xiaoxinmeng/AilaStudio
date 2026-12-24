/* Aila Studio · synchronous i18n runtime.
   Locale dictionaries are plain scripts loaded before this file (see locales/),
   so no fetch, bundler, or build step is needed and the first paint is not delayed.

   AS.i18n API:
     t(key, params)          translate + interpolate {placeholders}
     setLocale(locale, opts) switch, persist, update <html lang>, notify; returns id or false
     getLocale()             active locale id
     define(locale, messages) register or extend a dictionary
     available()             [{ id, label }] for every loaded locale
     format(template, params) interpolate without a dictionary lookup
     has(key, locale?)       whether a key resolves
     onChange(fn)            subscribe to locale changes; returns unsubscribe
     validate()              key/placeholder parity report for tests */
(function () {
  'use strict';
  const AS = window.AS; if (!AS) return;
  const BASE = 'zh-CN';
  const registry = window.AILA_I18N_LOCALES || (window.AILA_I18N_LOCALES = {});
  const listeners = [];
  let current = BASE;

  function canonical(locale) {
    const raw = String(locale == null ? '' : locale).trim();
    if (!raw) return '';
    const low = raw.toLowerCase().replace(/_/g, '-');
    const ids = Object.keys(registry);
    const exact = ids.find(id => id.toLowerCase() === low);
    if (exact) return exact;
    if (low === 'zh') return ids.includes('zh-CN') ? 'zh-CN' : '';
    if (low === 'en') return ids.includes('en-US') ? 'en-US' : '';
    const parts = low.split('-');
    return parts[0] + (parts[1] ? '-' + parts[1].toUpperCase() : '');
  }
  function normalize(locale) {
    const id = canonical(locale);
    if (id && registry[id]) return id;
    const lang = String(id || '').split('-')[0];
    if (!lang) return '';
    return Object.keys(registry).find(x => x.toLowerCase().split('-')[0] === lang) || '';
  }
  function messages(locale) { const entry = registry[locale]; return entry && entry.messages ? entry.messages : {}; }
  function own(locale, key) { return Object.prototype.hasOwnProperty.call(messages(locale), key); }
  function placeholders(value) {
    const out = [];
    String(value == null ? '' : value).replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, name) => { if (!out.includes(name)) out.push(name); return match; });
    return out.sort();
  }
  function format(template, params) {
    if (template == null) return '';
    if (!params) return String(template);
    return String(template).replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match);
  }
  function t(key, params) {
    const k = String(key == null ? '' : key);
    const value = own(current, k) ? messages(current)[k] : own(BASE, k) ? messages(BASE)[k] : k;
    return format(value, params);
  }
  function applyDocument() {
    const root = document.documentElement; if (!root) return;
    const entry = registry[current] || {};
    root.lang = current;
    root.setAttribute('data-locale', current);
    root.setAttribute('dir', entry.dir || 'ltr');
  }
  function setLocale(locale, opts) {
    opts = opts || {};
    const id = normalize(locale);
    if (!id) return false;
    // A floating menu keeps labels from the old locale; dismiss it before any repaint.
    if (AS.closeMenus) { try { AS.closeMenus(); } catch (_) {} }
    const changed = id !== current;
    current = id;
    const prefs = AS.state && AS.state.prefs;
    if (prefs) {
      prefs.language = id;
      if (opts.persist !== false) { if (AS.saveNow) AS.saveNow(); else if (AS.save) AS.save(); }
    }
    applyDocument();
    if (changed || opts.force) listeners.slice().forEach(fn => { try { fn(id); } catch (err) { console.error('i18n listener failed', err); } });
    return id;
  }
  function define(locale, dict, opts) {
    opts = opts || {};
    const id = canonical(locale); if (!id) return api;
    const entry = registry[id] || (registry[id] = { messages: {} });
    entry.messages = entry.messages || {};
    if (dict && typeof dict === 'object') Object.keys(dict).forEach(k => { entry.messages[k] = dict[k]; });
    if (opts.label) entry.label = opts.label;
    if (opts.dir) entry.dir = opts.dir;
    return api;
  }
  function available() {
    return Object.keys(registry).map(id => ({ id, label: (registry[id] && registry[id].label) || id, dir: (registry[id] && registry[id].dir) || 'ltr' }));
  }
  function onChange(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.push(fn);
    return function () { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
  }
  function validate() {
    const report = { ok: true, base: BASE, locales: {}, missing: {}, extra: {}, placeholders: [] };
    const baseKeys = Object.keys(messages(BASE)).sort();
    Object.keys(registry).forEach(id => {
      const keys = Object.keys(messages(id)).sort();
      const missing = baseKeys.filter(k => !keys.includes(k));
      const extra = keys.filter(k => !baseKeys.includes(k));
      report.locales[id] = { keys: keys.length, missing: missing.length, extra: extra.length };
      if (missing.length) report.missing[id] = missing;
      if (extra.length) report.extra[id] = extra;
      baseKeys.forEach(k => {
        if (missing.includes(k)) return;
        const want = placeholders(messages(BASE)[k]);
        const got = placeholders(messages(id)[k]);
        if (want.join('|') !== got.join('|')) report.placeholders.push({ locale: id, key: k, expected: want, actual: got });
      });
    });
    report.ok = !Object.keys(report.missing).length && !Object.keys(report.extra).length && !report.placeholders.length;
    return report;
  }

  const api = AS.i18n = {
    t, setLocale, getLocale: () => current, define, available, format,
    has: (key, locale) => own(locale ? normalize(locale) : current, key),
    onChange, validate, placeholders,
    label: locale => { const id = normalize(locale) || current; const entry = registry[id]; return (entry && entry.label) || id; },
    normalize, supported: () => Object.keys(registry)
  };

  const saved = AS.state && AS.state.prefs && AS.state.prefs.language;
  current = normalize(saved) || (registry[BASE] ? BASE : Object.keys(registry)[0] || BASE);
  if (AS.state && AS.state.prefs) AS.state.prefs.language = current;
  applyDocument();
})();