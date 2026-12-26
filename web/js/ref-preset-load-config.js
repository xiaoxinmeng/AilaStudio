/* Aila Studio · real native launch settings that a preset may carry when the
   Developer → Experimental Settings opt-in is enabled. No unsupported engine
   CLI flags or placeholder UI-only extras are captured here. */
(function () {
  "use strict";
  const AS = window.AS;
  if (!AS) return;
  const SPECS = {
    context_length: { type: "integer", min: 512, max: 1048576 },
    cpu_threads: { type: "integer", min: 0, max: 18 },
    speculative_mode: { type: "enum", values: ["auto", "off", "mtp", "dflash2"] },
    mtp_max_context: { type: "integer", min: 2, max: 1048576 },
    dflash2_quant: { type: "enum", values: ["nf4", "q2", "q1", "q3", "bf16"] },
    dflash2_gpu_codebooks: { type: "boolean" },
    kv_cache_gpu: { type: "boolean" }
  };
  const KEYS = Object.keys(SPECS);
  function valid(key, value) {
    const spec = SPECS[key];
    if (spec.type === "boolean") return typeof value === "boolean";
    if (spec.type === "enum") return typeof value === "string" && spec.values.indexOf(value) >= 0;
    return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= spec.min && value <= spec.max;
  }
  function sanitize(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const out = {};
    KEYS.forEach(function (key) { if (Object.prototype.hasOwnProperty.call(raw, key) && valid(key, raw[key])) out[key] = raw[key]; });
    return Object.keys(out).length ? out : null;
  }
  async function capture() {
    const result = await AS.api("/api/settings", { timeout: 20000 });
    const config = sanitize(result && result.settings);
    if (!config) throw new Error("后端未返回可保存的加载设置");
    return config;
  }
  function activeModelKey() {
    const state = AS.state, engine = AS.engine || {};
    const models = (AS.lib && AS.lib.models) || [];
    const configured = models.find(function (m) { return m && m.configured; }) || {};
    return state.activeModel || engine.modelId || (engine.config && engine.config.model_id) || configured.name || "default";
  }
  async function apply(raw) {
    const config = sanitize(raw);
    if (!config) throw new Error("预设中没有有效的加载配置");
    const result = await AS.api("/api/settings", { method: "PUT", body: config, timeout: 20000 });
    const saved = sanitize(result && result.settings);
    if (!saved) throw new Error("后端未确认加载配置");
    const state = AS.state;
    if (!state.ui.loadConfigs || typeof state.ui.loadConfigs !== "object") state.ui.loadConfigs = {};
    const key = activeModelKey(), prev = state.ui.loadConfigs[key] || {};
    state.ui.loadConfigs[key] = Object.assign({}, prev, {
      context: saved.context_length != null ? saved.context_length : prev.context,
      cpu: saved.cpu_threads != null ? saved.cpu_threads : prev.cpu
    });
    AS.saveNow();
    return saved;
  }
  AS.PresetLoadConfig = { keys: KEYS.slice(), sanitize: sanitize, capture: capture, apply: apply };
})();
