export function createLifecycle({
  window, writes, bind, refreshLanguage, hasUnsaved, savedThen, discardSessionDraft,
  pluginEvent, connectEvents, disconnectEvents, handleChange
}) {
  let started = false;
  let loaded = false;
  let paused = false;
  let disposed = false;
  let reconcilePending = false;
  let offline = window.navigator?.onLine === false;
  let releaseBindings;
  let unsubscribe;

  function beforeClose() {
    return savedThen(async () => {
      await discardSessionDraft();
      pluginEvent('workspace:closing', {});
      window.runtime.EventsEmit('locknote:close-ready');
    });
  }

  function beforeUnload(event) {
    if (hasUnsaved() || writes.saving || writes.external) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  function hide(event) {
    if (!paused) disconnectEvents();
    paused = true;
    if (event.persisted) return;
    disposed = true;
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', show);
    window.removeEventListener('offline', markOffline);
    window.removeEventListener('online', restoreNetwork);
    window.removeEventListener('beforeunload', beforeUnload);
    window.removeEventListener('ln:language', refreshLanguage);
    unsubscribe?.();
    releaseBindings?.();
  }

  function markOffline() {
    offline = true;
  }

  function restoreNetwork() {
    if (!offline) return;
    offline = false;
    reconcilePending = true;
    reconcile();
  }

  function reconcile() {
    if (!loaded || paused || disposed || !reconcilePending) return;
    reconcilePending = false;
    handleChange({ type: 'library.changed', reconcile: true });
  }

  function show(event) {
    if (!event.persisted || !paused || disposed) return;
    paused = false;
    reconcilePending = true;
    if (!loaded) return;
    connectEvents();
    reconcile();
  }

  function start() {
    if (started) return;
    started = true;
    window.addEventListener('ln:language', refreshLanguage);
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    window.addEventListener('offline', markOffline);
    window.addEventListener('online', restoreNetwork);
    unsubscribe = window.runtime?.EventsOn?.('locknote:before-close', beforeClose);
    releaseBindings = bind();
  }

  function ready() {
    if (disposed || loaded) return;
    loaded = true;
    if (!paused) connectEvents();
    reconcile();
  }

  return { start, ready };
}
