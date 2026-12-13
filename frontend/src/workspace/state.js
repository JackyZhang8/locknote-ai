export const DEFAULT_PREFS = Object.freeze({
  theme: 'green', language: 'zh-CN', editorMode: 'auto',
  fontSize: 'medium', aiNotebook: '', showAiBadge: 'true'
});

export function createWorkspaceState(sidebarPage) {
  return {
    scope: 'all',
    searchActive: false,
    notes: [],
    total: 0,
    hasMore: false,
    loadingMore: false,
    listKey: '',
    stats: null,
    notebooks: [],
    tags: [],
    folderLimit: sidebarPage,
    tagLimit: sidebarPage,
    selectedId: null,
    note: null,
    query: '',
    sort: 'updated',
    multi: false,
    chosen: new Set(),
    preview: false,
    system: null,
    tab: 'connect',
    client: 'claude',
    loading: false,
    saveTimer: null,
    saveDeadline: null,
    savePhase: 'clean',
    lastLocalEdit: 0,
    prefs: Object.assign({}, DEFAULT_PREFS),
    settingsTab: 'general'
  };
}

export function createLatestRead() {
  let current = null;
  function cancel() {
    current?.abort();
    current = null;
  }
  async function run(read, apply) {
    cancel();
    const request = new AbortController();
    current = request;
    try {
      const value = await read(request.signal);
      if (current === request) apply(value);
    } catch (error) {
      if (current === request) throw error;
    } finally {
      if (current === request) current = null;
      request.abort();
    }
  }
  return { run, cancel };
}

export function createListRequests(state) {
  let current = null;
  let controller = null;

  function cancel() {
    current = null;
    if (controller) controller.abort();
    controller = null;
    state.loading = false;
    state.loadingMore = false;
  }

  function begin(append) {
    cancel();
    state.loading = !append;
    state.loadingMore = append;
    controller = typeof AbortController === 'function' ? new AbortController() : null;
    const request = {
      signal: controller && controller.signal,
      finish() {
        if (current !== request) return false;
        controller = null;
        state.loading = false;
        state.loadingMore = false;
        return true;
      }
    };
    current = request;
    return request;
  }

  return { begin, cancel };
}
