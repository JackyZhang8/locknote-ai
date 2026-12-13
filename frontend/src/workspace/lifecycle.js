export function createLifecycle({
  window, writes, bind, refreshLanguage, hasUnsaved, savedThen, discardSessionDraft,
  pluginEvent, connectEvents, disconnectEvents, handleChange
}) {
  let started = false;
  let loaded = false;
  let paused = false;
  let disposed = false;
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
    window.removeEventListener('beforeunload', beforeUnload);
    window.removeEventListener('ln:language', refreshLanguage);
    unsubscribe?.();
    releaseBindings?.();
  }

  function show(event) {
    if (!event.persisted || !paused || disposed) return;
    paused = false;
    if (!loaded) return;
    connectEvents();
    handleChange({ type: 'library.changed' });
  }

  function start() {
    if (started) return;
    started = true;
    window.addEventListener('ln:language', refreshLanguage);
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    unsubscribe = window.runtime?.EventsOn?.('locknote:before-close', beforeClose);
    releaseBindings = bind();
  }

  function ready() {
    if (disposed || loaded) return;
    loaded = true;
    if (!paused) connectEvents();
  }

  return { start, ready };
}
