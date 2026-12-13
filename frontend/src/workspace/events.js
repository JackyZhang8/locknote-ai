export function createWorkspaceEvents({
  state, writes, listRequests, $, tr, window, api, toast, hasUnsaved, selectionVersion,
  refreshAll, renderEditor, pluginEvent, loadActivity, loadSystem, loadSettings, refreshLanguage
}) {
  // 桌面窗口里 Wails 的 asset server 不支持流式响应，所以用 Wails 事件；
  // 浏览器里仍然用 SSE。
  var importedNotesChanged = false;
  var latestAIChange = null;
  var pendingPluginChanges = new Map();
  const pendingLimit = 1024;
  let overflow = null;
  var refreshRetry = null;
  var retryDelay = 1000;
  let paused = false;
  let generation = 0;
  let reads = new AbortController();
  var queueChangeRefresh = window.LNListPerformance.createQueue(refreshChanges);
  const queueSystem = window.LNListPerformance.createQueue(() => {
    if (!paused) return loadSystem();
  });
  const queueSettings = window.LNListPerformance.createQueue(async () => {
    if (paused) return;
    const signal = reads.signal;
    await loadSettings(true, signal);
    if (!signal.aborted) refreshLanguage();
  });
  function retryChangesLater() {
    if (paused || refreshRetry !== null) return;
    refreshRetry = setTimeout(function () {
      refreshRetry = null;
      queueChangeRefresh();
    }, retryDelay);
  }
  function refreshChanges() {
    if (paused) return Promise.resolve();
    // Preserve notifications while typing; retry after the save has settled.
    if (state.saveTimer || writes.saving || writes.external || hasUnsaved()) {
      retryChangesLater();
      return Promise.resolve();
    }
    const current = generation;
    const invalidation = overflow;
    var imported = importedNotesChanged || !!invalidation;
    var aiChange = latestAIChange;
    var pluginChanges = Array.from(pendingPluginChanges.values());
    function notifyPlugin(change) {
      if (pendingPluginChanges.get(change.noteId) !== change) return;
      pendingPluginChanges.delete(change.noteId);
      pluginEvent('note:change', change);
    }
    latestAIChange = null;
    importedNotesChanged = false;
    return refreshAll({ keepSelection: true, retryChanges: true }).then(function () {
      if (generation !== current) return;
      var selected = state.note && state.note.id;
      var token = selectionVersion();
      if (selected && (imported || pluginChanges.some(change => change.noteId === selected))) {
        return api('/notes/' + selected, { signal: reads.signal }).then(function (note) {
          if (generation !== current) return;
          if (token === selectionVersion() && state.selectedId === selected && state.note && state.note.id === selected &&
              state.note.version <= note.version && !hasUnsaved() && !writes.saving && !writes.external) {
            state.note = note; renderEditor();
          }
        }, function (err) {
          if (generation !== current) return;
          if (err.status !== 404) throw err;
          if (token === selectionVersion() && state.selectedId === selected && !hasUnsaved() && !writes.saving && !writes.external) {
            state.selectedId = null;
            state.note = null;
            renderEditor();
          }
        });
      }
    }).then(function () {
      if (generation !== current) return;
      clearTimeout(refreshRetry);
      refreshRetry = null;
      retryDelay = 1000;
      if (aiChange) toast(tr('AI 写入《') + aiChange.title + tr('》'), { ai: true });
      pluginChanges.forEach(notifyPlugin);
      if (invalidation && overflow === invalidation) {
        overflow = null;
        pluginEvent('note:change', invalidation);
      }
      if ($('drawer').classList.contains('show') && state.tab === 'activity') return loadActivity();
    }, function (err) {
      if (generation !== current) return;
      pluginChanges.filter(function (change) { return change.type === 'note.deleted'; }).forEach(notifyPlugin);
      importedNotesChanged = true;
      latestAIChange = latestAIChange || aiChange;
      if (retryDelay === 1000) toast(err.message);
      retryChangesLater();
      retryDelay = Math.min(30000, retryDelay * 2);
    });
  }

  function handleChange(data) {
    if (paused) return;
    if (data.type === 'token.changed') { queueSystem(); return; }
    if (data.type === 'settings.changed') { queueSettings(); return; }
    if (data.type === 'library.changed' && data.reconcile) {
      queueSettings();
      queueSystem();
    }
    if (data.noteId) {
      pendingPluginChanges.delete(data.noteId);
      pendingPluginChanges.set(data.noteId, data);
      if (pendingPluginChanges.size > pendingLimit) {
        const keys = pendingPluginChanges.keys();
        const oldest = keys.next().value;
        pendingPluginChanges.delete(oldest === state.selectedId ? keys.next().value : oldest);
        overflow = {type:'library.changed', overflow:true};
      }
    }
    if (data.noteId && data.source && data.source !== 'web' && !data.source.startsWith('plugin:')) latestAIChange = data;
    if (data.type === 'notes.imported' || data.type === 'notes.batch' || data.type === 'library.changed') importedNotesChanged = true;
    queueChangeRefresh();
  }

  var stopEvents = null;
  let permanentBridge = false;
  function disconnectEvents() {
    if (paused) return;
    paused = true;
    generation++;
    reads.abort();
    queueChangeRefresh.cancel?.();
    queueSystem.cancel?.();
    queueSettings.cancel?.();
    const stop = stopEvents;
    stopEvents = null;
    clearTimeout(refreshRetry);
    refreshRetry = null;
    listRequests.cancel();
    stop?.();
  }

  function connectEvents() {
    if (paused) reads = new AbortController();
    paused = false;
    if (stopEvents || permanentBridge) return;
    const current = generation;
    if (window.runtime && window.runtime.EventsOn) {
      $('mcpStatus').classList.remove('offline');
      const unsubscribe = window.runtime.EventsOn('locknote:change', function (data) {
        if (!paused && (permanentBridge || current === generation) && typeof data?.type === 'string') handleChange(data);
      });
      if (typeof unsubscribe === 'function') stopEvents = unsubscribe;
      else permanentBridge = true;
      return;
    }
    if (!window.EventSource) return;
    var es = new window.EventSource('/api/events');
    let interrupted = false;
    stopEvents = function () { es.close(); };
    es.addEventListener('ready', function () {
      if (current !== generation) return;
      $('mcpStatus').classList.remove('offline');
      if (interrupted) {
        interrupted = false;
        handleChange({ type: 'library.changed' });
      }
    });
    es.addEventListener('change', function (e) {
      if (current !== generation) return;
      var data;
      try { data = JSON.parse(e.data); } catch (err) { return; }
      if (data && typeof data.type === 'string') handleChange(data);
    });
    es.onerror = function () {
      if (current !== generation) return;
      interrupted = true;
      $('mcpStatus').classList.add('offline');
    };
  }

  return { handleChange, refreshChanges, connectEvents, disconnectEvents };
}
