export function createSettings({
  state, writes, $, tr, i18n, esc, DEFAULT_PREFS, api, toast, hasUnsaved, savedThen, closeDrawer,
  renderLibrary, renderEditor, renderList, loadSystem, loadActivity, copyText
}) {
  function loadSettings(apply, signal = undefined) {
    return api('/settings', { signal }).then(function (res) {
      if (signal?.aborted) return;
      state.prefs = Object.assign({}, DEFAULT_PREFS, res.settings || {});
      if (apply !== false) i18n.applyPrefs(state.prefs);
      syncSettingControls();
      return state.prefs;
    }).catch(function () {
      if (signal?.aborted) return;
      // An older binary without /api/settings still runs with defaults.
      state.prefs = Object.assign({}, DEFAULT_PREFS);
      if (apply !== false) i18n.applyPrefs(state.prefs);
      syncSettingControls();
    });
  }

  function saveSetting(key, value) {
    var patch = {};
    patch[key] = value;
    return api('/settings', { method: 'PUT', body: patch }).then(function (res) {
      state.prefs = Object.assign({}, DEFAULT_PREFS, res.settings || {});
      if (key === 'theme') i18n.setTheme(value);
      else if (key === 'fontSize') i18n.setFontSize(value);
      else if (key === 'language') i18n.setLang(value); // fires ln:language -> refreshLanguage
      else if (key === 'showAiBadge') { renderList(); renderEditor(); }
      else if (key === 'editorMode') renderEditor();
      syncSettingControls();
      renderSettingsInfo();
      return state.prefs;
    }).catch(function (err) { toast(err.message); });
  }

  var settingControls = {
    language: 'setLanguage', editorMode: 'setEditorMode',
    fontSize: 'setFontSize', aiNotebook: 'setAiNotebook'
  };

  function syncSettingControls() {
    Object.keys(settingControls).forEach(function (key) {
      var el = $(settingControls[key]);
      if (el) el.value = state.prefs[key] || '';
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-theme-choice]'), function (button) {
      button.setAttribute('aria-pressed', String(button.dataset.themeChoice === state.prefs.theme));
    });
    var badge = $('setAiBadge');
    if (badge) badge.checked = state.prefs.showAiBadge !== 'false';
  }

  function renderSettingsInfo() {
    var sys = state.system || {};
    $('setDbPath').textContent = sys.dbPath || '—';
    $('setStatus').textContent = sys.mcpUrl ? tr('运行中 · 本机监听') : tr('MCP 未连接');
    $('setEndpoint').textContent = sys.mcpUrl || '—';
    $('setProtocol').textContent = sys.protocolVersion || '2025-06-18';
    $('setToolCount').textContent = (sys.tools || []).length + tr(' 个工具');
    $('trashTotal').textContent = (state.stats && state.stats.trash || 0) + tr(' 篇笔记');
    window.LNReactUI.renderRegion($('settingsAbout'), i18n.aboutHTML(sys));

    var sel = $('setAiNotebook');
    var cur = state.prefs.aiNotebook || '';
    var names = state.notebooks.map(function (nb) { return nb.name; });
    if (cur && names.indexOf(cur) < 0) names.unshift(cur);
    window.LNReactUI.renderRegion(sel, '<option value="">' + tr('未指定（未分类）') + '</option>' +
      names.map(function (n) { return '<option value="' + esc(n) + '">' + esc(n) + '</option>'; }).join(''));
    sel.value = cur;
  }

  function openSettings(tab) {
    if (writes.saving || writes.external || hasUnsaved()) return savedThen(function () { openSettings(tab); });
    closeDrawer();
    $('workspace').classList.remove('focus');
    setSettingsTab(tab || state.settingsTab || 'general');
    syncSettingControls();
    renderSettingsInfo();
    $('settingsPage').classList.remove('hidden');
    $('workspace').classList.add('settings-open');
    Array.prototype.forEach.call(document.querySelectorAll('.rail button'), function (button) {
      button.classList.toggle('active', button.id === 'settingsNav');
    });
    $('settingsTitle').setAttribute('tabindex', '-1');
    $('settingsTitle').focus();
  }
  function closeSettings() {
    var wasOpen = settingsOpen();
    $('settingsPage').classList.add('hidden');
    $('workspace').classList.remove('settings-open');
    $('settingsNav').classList.remove('active');
    renderLibrary();
    if (wasOpen) $('settingsNav').focus();
  }
  function settingsOpen() { return !$('settingsPage').classList.contains('hidden'); }

  function setSettingsTab(tab) {
    state.settingsTab = tab;
    Array.prototype.forEach.call($('settingsTabs').children, function (b) {
      b.classList.toggle('active', b.dataset.settingsTab === tab);
    });
    Array.prototype.forEach.call($('settingsPanels').children, function (p) {
      p.classList.toggle('hidden', p.dataset.panel !== tab);
    });
  }

  // Re-render every string that is produced at runtime when the language flips.
  function refreshLanguage() {
    i18n.apply(document);
    loadSystem();
    renderLibrary();
    renderList();
    renderEditor();
    renderSettingsInfo();
    syncSettingControls();
    if (state.tab === 'activity') loadActivity();
  }

  function bindSettings() {
    $('settingsClose').addEventListener('click', closeSettings);
    $('themeSwatches').addEventListener('click', function (e) {
      var button = e.target.closest('[data-theme-choice]');
      if (button) saveSetting('theme', button.dataset.themeChoice);
    });
    $('settingsTabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-settings-tab]');
      if (b) setSettingsTab(b.dataset.settingsTab);
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-setting]'), function (el) {
      el.addEventListener('change', function () {
        var key = el.dataset.setting;
        var value = el.type === 'checkbox' ? (el.checked ? 'true' : 'false') : el.value;
        saveSetting(key, value);
      });
    });

    $('copyDbPath').addEventListener('click', function () {
      copyText((state.system || {}).dbPath || '');
    });
  }

  return { loadSettings, refreshLanguage, renderSettingsInfo, openSettings, closeSettings, settingsOpen, bindSettings };
}
