/* Coordinates the launch overlay with the real boot sequence. No timing-based readiness claims. */
(function () {
  const root = document.getElementById('appSplash');
  if (!root) return;
  const status = root.querySelector('[data-splash-status]');
  const guard = () => window.AilaBootGuard;
  const bootFailed = () => !!(guard() && guard().failed && guard().failed());
  let settled = false;
  let removed = false;
  function honest(text) {
    const next = String(text);
    if (next !== '准备就绪') return next;
    const engine = window.AS && window.AS.engine;
    return engine && engine.ready ? next : '界面已载入，引擎状态以界面为准';
  }
  function say(text) {
    if (bootFailed() || settled || removed || !status || !text) return;
    const next = honest(text);
    if (status.textContent !== next) status.textContent = next;
    if (guard() && guard().progress) guard().progress();
  }
  function dismiss() {
    if (bootFailed() || settled || removed) return;
    settled = true;
    window.clearInterval(watchdog);
    if (guard() && guard().done) guard().done();
    root.classList.add('is-leaving');
    root.setAttribute('aria-hidden', 'true');
    root.removeAttribute('aria-busy');
    const finish = function () {
      if (removed) return;
      removed = true;
      root.hidden = true;
      root.classList.remove('is-leaving');
    };
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) finish(); else window.setTimeout(finish, 190);
  }
  root.removeAttribute('hidden');
  root.setAttribute('aria-busy', bootFailed() ? 'false' : 'true');
  const watchdog = window.setInterval(function () {
    if (bootFailed() || settled || removed) { window.clearInterval(watchdog); return; }
    if (status && status.textContent === '正在打开界面…') status.textContent = '仍在载入，请稍候…';
  }, 12000);
  window.AilaSplash = Object.freeze({ say: say, dismiss: dismiss });
})();
