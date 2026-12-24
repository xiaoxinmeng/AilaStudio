(function () {
  'use strict';
  const AS = window.AS;
  if (!AS) return;
  const esc = AS.esc, icon = AS.icon, $ = AS.$;
  const t = (key) => (AS.i18n ? AS.i18n.t(key) : key);
  const NS = window.AilaGeneralSettings = window.AilaGeneralSettings || {};
  const G = NS.state = { info: null, error: '', loading: null, busy: '', actionError: '' };
  let copiedTimer = null;
  function repaint() {
    if (AS.settings && AS.settings.page === 'general' && typeof AS.paintSettings === 'function' && $('#settingsBody')) {
      try { AS.paintSettings(true); } catch (err) { console.error('General settings repaint failed:', err); }
    }
  }
  NS.repaint = repaint;

  function validInfo(r) {
    return !!(r && r.ok === true && typeof r.models_dir === 'string' && r.models_dir &&
      typeof r.app_home === 'string' && r.app_home && typeof r.logs_dir === 'string' && r.logs_dir);
  }

  NS.load = function (force) {
    if (G.loading) return G.loading;
    if (G.info && !force) return Promise.resolve(G.info);
    const task = AS.api('/api/general/info').then(function (r) {
      if (!validInfo(r)) throw new Error('目录信息响应不完整');
      G.info = r; G.error = ''; G.actionError = '';
      return r;
    }).catch(function (e) {
      G.error = (e && e.message) || String(e);
      return null;
    }).finally(function () {
      if (G.loading === task) G.loading = null;
      repaint();
    });
    G.loading = task;
    return task;
  };

  function safeFeedbackUrl(info) {
    try {
      const url = new URL(info && info.feedback_url || 'https://github.com/xiaoxinmeng/AilaStudio/issues/new');
      if (url.protocol === 'https:' && url.hostname === 'github.com') return url.href;
    } catch (_) {}
    return 'https://github.com/xiaoxinmeng/AilaStudio/issues/new';
  }

  NS.render = function () {
    const info = G.info, waiting = !info && !G.error;
    const models = info ? info.models_dir : (waiting ? t('settings.general.storage.loading') : '—');
    const home = info ? info.app_home : '—';
    const logsBusy = G.busy === 'logs';
    const disabled = waiting ? ' disabled' : '';
    const error = G.error ? '<div class="rg-general-error" role="alert"><span>' + esc(t('settings.general.storage.error')) + esc(G.error) + '</span><button type="button" class="rg-link-btn" data-general-act="retry">' + esc(t('settings.general.storage.retry')) + '</button></div>' : '';
    const actionError = G.actionError ? '<div class="rg-general-error" role="alert"><span>' + esc(G.actionError) + '</span></div>' : '';
    return '<section class="ref-set-group rg-models-section" data-general-models>' +
      '<h3 class="ref-set-grouptitle">' + esc(t('settings.general.storage.modelsTitle')) + '</h3>' +
      '<div class="ref-set-card rg-models-card">' +
        '<div class="rg-models-desc">' + esc(t('settings.general.storage.modelsDesc')) + '</div>' +
        '<div class="rg-models-path"><span class="rg-path-text" data-general-models-path title="' + esc(info ? info.models_dir : '') + '">' + esc(models) + '</span>' +
          '<button type="button" class="rg-more-btn" data-general-act="change-models-dir" title="' + esc(t('settings.general.storage.changeDir')) + '" aria-label="' + esc(t('settings.general.storage.changeDir')) + '"' + disabled + '>' + icon('more', 'sm') + '</button></div>' +
      '</div>' + error +
    '</section>' +
    '<section class="ref-set-group rg-appinfo-section">' +
      '<h3 class="ref-set-grouptitle">' + esc(t('settings.general.appInfo.title')) + '</h3>' +
      '<div class="ref-set-card rg-appinfo-card">' +
        '<div class="ref-set-row"><div class="sr-main"><div class="sr-title">' + esc(t('settings.general.appInfo.openLogs')) + '</div></div><div class="sr-control"><button type="button" class="rg-action-btn" data-general-act="open-logs"' + (logsBusy ? ' disabled' : '') + '>' + esc(logsBusy ? t('settings.general.appInfo.opening') : t('settings.general.appInfo.open')) + '</button></div></div>' +
        '<div class="ref-set-row"><div class="sr-main"><div class="sr-title">' + esc(t('settings.general.appInfo.home')) + '</div></div><div class="sr-control rg-home-control"><span class="rg-home-path" data-general-home-path title="' + esc(info ? info.app_home : '') + '">' + esc(home) + '</span><button type="button" class="rg-copy-btn" data-general-act="copy-home" title="' + esc(t('settings.general.appInfo.copy')) + '" aria-label="' + esc(t('settings.general.appInfo.copy')) + '"' + (info ? '' : ' disabled') + '>' + icon('copy', 'sm') + '</button></div></div>' +
        '<div class="ref-set-row"><div class="sr-main"><div class="sr-title">' + esc(t('settings.general.appInfo.feedback')) + '</div></div><div class="sr-control"><a class="rg-feedback-link" data-general-feedback href="' + esc(safeFeedbackUrl(info)) + '" target="_blank" rel="noopener noreferrer">' + esc(t('settings.general.appInfo.browser')) + ' <span aria-hidden="true">↗</span></a></div></div>' +
      '</div>' + actionError +
    '</section>' +
    '<footer class="rg-footer"><img src="brand/aila-mark.svg" width="20" height="20" alt=""><span>' + esc(t('settings.general.footer')) + '</span></footer>';
  };

  async function copyHome(button) {
    const path = G.info && G.info.app_home;
    if (!path) return;
    const ok = await AS.copy(path, t('settings.general.appInfo.copied'), t('settings.general.appInfo.copyFailed'));
    if (!ok) return;
    if (button && button.isConnected) {
      button.classList.add('is-copied'); button.innerHTML = icon('check', 'sm');
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(function () { if (button.isConnected) { button.classList.remove('is-copied'); button.innerHTML = icon('copy', 'sm'); } }, 1600);
    }
  }

  async function openLogs() {
    if (G.busy) return;
    G.busy = 'logs'; G.actionError = ''; repaint();
    try {
      const r = await AS.api('/api/general/open-logs', { method: 'POST', body: {} });
      AS.toast(t('settings.general.appInfo.logsOpened') + (r && r.path ? ': ' + r.path : ''), 'ok', 3200);
    } catch (e) {
      G.actionError = t('settings.general.appInfo.logsFailed') + ((e && e.message) || String(e));
      AS.toast(G.actionError, 'error', 4200);
    } finally { G.busy = ''; repaint(); }
  }

  function editModelsDir() {
    if (!G.info) return;
    const host = $('.ref-settings-modal'), side = $('.ref-set-side', host), main = $('.ref-set-main', host);
    if (!host || !side || !main || $('.rg-dir-layer', host)) return;
    const current = G.info.models_dir, opener = document.activeElement;
    const layer = document.createElement('div');
    layer.className = 'rg-dir-layer';
    layer.innerHTML = '<div class="modal small rg-dir-modal" role="dialog" aria-modal="true" aria-labelledby="rgModelsDirTitle">' +
      '<div class="modal-header"><h2 id="rgModelsDirTitle">' + esc(t('settings.general.storage.changeDir')) + '</h2><button type="button" class="icon-btn" data-dir-close>' + icon('x') + '</button></div>' +
      '<div class="modal-body rg-dir-dialog"><p class="rg-dir-desc">' + esc(t('settings.general.storage.dialogDesc')) + '</p><label for="rgModelsDirInput">' + esc(t('settings.general.storage.pathLabel')) + '</label><input class="app-input" id="rgModelsDirInput" type="text" spellcheck="false" autocomplete="off" value="' + esc(current) + '"><div class="rg-dir-hint">' + esc(t('settings.general.storage.dialogHint')) + '</div><div class="rg-dir-error" id="rgModelsDirError" role="alert" hidden></div></div>' +
      '<div class="modal-footer"><button type="button" class="btn" data-dir-close>' + esc(t('settings.general.storage.cancel')) + '</button><button type="button" class="btn primary" id="rgModelsDirSave">' + esc(t('settings.general.storage.apply')) + '</button></div>' +
    '</div>';
    host.appendChild(layer); side.inert = true; main.inert = true;
    let saving = false;
    function closeDialog() { layer.remove(); side.inert = false; main.inert = false; if (opener && opener.isConnected && typeof opener.focus === 'function') { try { opener.focus({ preventScroll: true }); } catch (_) {} } }
    layer.querySelectorAll('[data-dir-close]').forEach(function (b) { b.onclick = function () { if (!saving) closeDialog(); }; });
    layer.addEventListener('mousedown', function (e) { if (e.target === layer && !saving) closeDialog(); });
    layer.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!saving) closeDialog(); return; }
      if (e.key !== 'Tab') return;
      const nodes = Array.from(layer.querySelectorAll('button:not(:disabled),input:not(:disabled)'));
      if (!nodes.length) { e.preventDefault(); return; }
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    const input = $('#rgModelsDirInput', layer), save = $('#rgModelsDirSave', layer), error = $('#rgModelsDirError', layer);
    function fail(message) { error.textContent = message; error.hidden = false; input.classList.add('invalid'); }
    input.addEventListener('input', function () { input.classList.remove('invalid'); error.hidden = true; });
    async function submit() {
      if (saving) return;
      const value = input.value.trim();
      if (!value) { fail(t('settings.general.storage.pathRequired')); input.focus(); return; }
      saving = true; save.disabled = true; save.textContent = t('settings.general.storage.applying'); error.hidden = true;
      try {
        const r = await AS.api('/api/general/models-dir', { method: 'POST', body: { path: value } });
        if (!validInfo(r)) throw new Error(t('settings.general.storage.dialogIncomplete'));
        G.info = r; G.error = ''; G.actionError = '';
        closeDialog(); repaint();
        AS.toast(t('settings.general.storage.changed'), 'ok', 2400);
        window.dispatchEvent(new CustomEvent('aila:models-dir-changed', { detail: r }));
        if (AS.downloads && typeof AS.downloads.refresh === 'function') { try { Promise.resolve(AS.downloads.refresh()).catch(function () {}); } catch (_) {} }
      } catch (e) { fail(t('settings.general.storage.saveFailed') + ((e && e.message) || String(e))); }
      finally { saving = false; if (save.isConnected) { save.disabled = false; save.textContent = t('settings.general.storage.apply'); } }
    }
    save.onclick = submit;
    setTimeout(function () { if (input.isConnected) { input.focus(); input.select(); } }, 30);
  }

  NS.bind = function (root) {
    if (!root) return;
    const change = $('[data-general-act="change-models-dir"]', root); if (change) change.onclick = editModelsDir;
    const logs = $('[data-general-act="open-logs"]', root); if (logs) logs.onclick = openLogs;
    const copy = $('[data-general-act="copy-home"]', root); if (copy) copy.onclick = function () { copyHome(copy); };
    const retry = $('[data-general-act="retry"]', root); if (retry) retry.onclick = function () { G.error = ''; NS.load(true); };
    if (!G.info && !G.error && !G.loading) NS.load(false);
  };
})();
