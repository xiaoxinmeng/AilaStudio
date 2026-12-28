/* Aila Studio · JIT idle TTL settings: validation, persisted API shape, and serialized controller. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AilaJitSettings = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';
  const DEFAULTS = Object.freeze({ enabled: true, ttlMinutes: 60 });
  const MIN_MINUTES = 1, MAX_MINUTES = 1440;
  function clampMinutes(value) {
    if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return DEFAULTS.ttlMinutes;
    const number = Number(value);
    if (!Number.isFinite(number)) return DEFAULTS.ttlMinutes;
    return Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.round(number)));
  }
  function fromSettings(payload) {
    const settings = payload && payload.settings && typeof payload.settings === "object" ? payload.settings : {};
    const enabled = typeof settings.jit_auto_unload === "boolean" ? settings.jit_auto_unload : DEFAULTS.enabled;
    const seconds = settings.jit_idle_ttl_seconds;
    const ttlMinutes = typeof seconds === "number" && Number.isFinite(seconds) ? clampMinutes(seconds / 60) : DEFAULTS.ttlMinutes;
    return Object.freeze({ enabled, ttlMinutes });
  }
  function patch(enabled, ttlMinutes) {
    return { jit_auto_unload: !!enabled, jit_idle_ttl_seconds: clampMinutes(ttlMinutes) * 60 };
  }
  function createController(options) {
    const opts = options || {};
    const initial = opts.initial || {};
    let displayed = Object.freeze({
      enabled: typeof initial.enabled === "boolean" ? initial.enabled : DEFAULTS.enabled,
      ttlMinutes: clampMinutes(initial.ttlMinutes == null ? DEFAULTS.ttlMinutes : initial.ttlMinutes)
    });
    let loading = false, saving = false, desired = null, serial = 0;
    function snapshot() {
      const value = desired || displayed;
      return Object.freeze({ enabled: value.enabled, ttlMinutes: value.ttlMinutes, busy: loading || saving, loading, saving });
    }
    function emit() { try { if (typeof opts.onChange === "function") opts.onChange(snapshot()); } catch (_) {} }
    function notify(kind, error) { try { if (typeof opts.notify === "function") opts.notify(kind, error); } catch (_) {} }
    async function load() {
      if (saving) return snapshot();
      const token = ++serial; loading = true; emit();
      try {
        const payload = await opts.api("/api/settings");
        if (token !== serial) return snapshot();
        displayed = fromSettings(payload); loading = false; emit(); return snapshot();
      } catch (error) {
        if (token !== serial) return snapshot();
        loading = false; emit(); notify("load", error); return snapshot();
      }
    }
    async function save(enabled, ttlMinutes) {
      if (loading || saving) return snapshot();
      const next = Object.freeze({ enabled: !!enabled, ttlMinutes: clampMinutes(ttlMinutes) });
      const token = ++serial; saving = true; desired = next; emit();
      try {
        const payload = await opts.api("/api/settings", { method: "PUT", body: patch(next.enabled, next.ttlMinutes) });
        if (token !== serial) return snapshot();
        displayed = fromSettings(payload); saving = false; desired = null; emit(); return snapshot();
      } catch (error) {
        if (token !== serial) return snapshot();
        saving = false; desired = null; emit(); notify("save", error); return snapshot();
      }
    }
    return { load: load, save: save, snapshot: snapshot };
  }
  return { DEFAULTS: DEFAULTS, MIN_MINUTES: MIN_MINUTES, MAX_MINUTES: MAX_MINUTES, clampMinutes: clampMinutes, fromSettings: fromSettings, patch: patch, createController: createController };
});
