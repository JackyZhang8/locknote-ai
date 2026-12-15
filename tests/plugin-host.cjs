const {test}=require('node:test');
const assert=require('node:assert/strict');
async function harness(overrides = {}) {
  const { createPluginHost } = await import('../src/frontend/src/workspace/plugin-host.js');
  const fields = { docTitle: { value: 'Saved' }, docBody: { value: 'Unsaved body' } };
  const element = id => fields[id] || { classList: { contains: () => false } };
  const state = { selectedId: 'n1', note: { id: 'n1', title: 'Saved', content: 'Saved body', version: 3 } };
  const deps = {
    state, $: element, writes: {}, tr: String, window: {},
    hasUnsaved: () => fields.docTitle.value !== state.note.title || fields.docBody.value !== state.note.content,
    ...overrides
  };
  return { ...deps, element, ...createPluginHost(deps) };
}
test('plugin current note reads the editor buffer without losing revision identity',async()=>{
 const {host}=await harness();assert.ok(host,'workspace must expose plugin host');
 const note=await host.notes.current('test.plugin');assert.equal(note.content,'Unsaved body');assert.equal(note.version,3);assert.equal(note.unsaved,true);
});
test('plugin update refuses unsaved editor and missing expectedVersion before requesting backend',async()=>{
 const {host,element}=await harness();assert.ok(host,'workspace must expose plugin host');
 await assert.rejects(()=>host.notes.update('n1',{content:'Replacement',expectedVersion:3},'test.plugin'),/未保存|unsaved/);
 element('docBody').value='Saved body';
 await assert.rejects(()=>host.notes.update('n1',{content:'Replacement'},'test.plugin'),/expectedVersion/);
});

test('plugin updates serialize with history and preserve edits made while waiting', async () => {
  const { createWriteCoordinator } = await import('../src/frontend/src/workspace/write-coordinator.js');
  const writes = {};
  let finish, saves = 0;
  const coordinator = createWriteCoordinator({ writes, tr: String, performSave: async () => { saves++; } });
  const { host, element } = await harness({
    writes, ...coordinator, scheduleSave() {}, toast() {}, refreshAll: async () => {},
    window: { LNPluginTransport: { request: () => new Promise(resolve => { finish = resolve; }) } }
  });
  element('docBody').value = 'Saved body';
  const update = host.notes.update('n1', { expectedVersion: 3, content: 'remote' }, 'p');
  const queued = coordinator.flushSave();
  await assert.rejects(coordinator.runExternalWrite(assert.fail), /写入/);
  assert.equal(saves, 0);
  element('docBody').value = 'local';
  finish({ id: 'n1', title: 'Saved', content: 'remote', version: 4 });
  await update;
  await queued;
  assert.equal(saves, 1);
  assert.equal(element('docBody').value, 'local');
  assert.equal(writes.external, null);
});

test('plugin save retries keep their original version and never fall back to ordinary writes', async () => {
  const { createAutosave } = await import('../src/frontend/src/workspace/autosave.js');
  const { createWriteCoordinator } = await import('../src/frontend/src/workspace/write-coordinator.js');
  const requests = [];
  const deps = await harness({
    window: { LNPluginTransport: { async request(id, path, method, body) {
      requests.push({ id, path, method, version: body.expectedVersion });
      throw new Error('409 conflict');
    } } },
    api: assert.fail, toast() {}, persistDraft() {}, showDraftDownload() {}
  });
  deps.writes.pluginSource = { pluginId: 'test.plugin', noteId: 'n1', expectedVersion: 3 };
  const { performSave } = createAutosave(deps);
  const { flushSave } = createWriteCoordinator({ ...deps, performSave });
  await assert.rejects(flushSave(), /409/);
  deps.state.note.version = 4;
  await assert.rejects(flushSave(), /409/);
  assert.deepEqual(requests, Array(2).fill({ id: 'test.plugin', path: '/notes/n1', method: 'PATCH', version: 3 }));
});

test('local and desktop note notifications are delivered once in either order', async () => {
  const { createPluginHost } = await import('../src/frontend/src/workspace/plugin-host.js');
  const events = [];
  const { pluginEvent } = createPluginHost({ window: { dispatchEvent: event => events.push(event.detail) } });
  const emit = payload => pluginEvent('note:change', payload);
  for (const first of ['local', 'desktop']) {
    const local = { type: 'note.updated', note: { id: first, version: 2 }, source: 'plugin:test.plugin', pluginId: 'test.plugin' };
    const desktop = { type: 'note.updated', noteId: first, version: 2, source: 'plugin:test.plugin' };
    emit(first === 'local' ? local : desktop);
    emit(first === 'local' ? desktop : local);
    emit({ ...desktop, version: 3 });
    emit({ ...desktop, type: 'note.deleted', version: 3 });
  }
  assert.equal(events.length, 6);
});

async function notifySelected(type, api) {
  const { createWorkspaceEvents } = await import('../src/frontend/src/workspace/events.js');
  const versions = [];
  const deps = await harness({
    window: {
      LNListPerformance: { createQueue: () => () => {} },
      dispatchEvent: () => versions.push(deps.state.note?.version ?? null)
    },
    api, refreshAll: async () => {}, selectionVersion: () => 1, renderEditor() {},
    hasUnsaved: () => false, toast() {}, listRequests: { cancel() {} }
  });
  const events = createWorkspaceEvents(deps);
  events.handleChange({ type, noteId: 'n1', version: 4, source: 'web' });
  await events.refreshChanges();
  events.disconnectEvents();
  return versions;
}

test('desktop change reaches plugins after the selected note buffer refreshes', async () => {
  const versions = await notifySelected('note.updated', async () => ({ id: 'n1', version: 4 }));
  assert.deepEqual(versions, [4]);
});

test('deleted note notifications survive a failed refresh or a missing selected note', async () => {
  for (const status of [503, 404]) {
    const versions = await notifySelected('note.deleted', async () => {
      throw Object.assign(new Error('unavailable'), { status });
    });
    assert.deepEqual(versions, [status === 404 ? null : 3]);
  }
});

test('search navigation stays selected through rerenders and switches back on note navigation', async () => {
  const { createSidebar } = await import('../src/frontend/src/workspace/sidebar.js');
  const { createNavigation } = await import('../src/frontend/src/workspace/navigation.js');
  const { createWorkspaceState } = await import('../src/frontend/src/workspace/state.js');
  const active = new Set();
  const deps = {
    state: createWorkspaceState(60), writes: {}, tr: String, icon: String, esc: String, clampChars: String,
    $: id => ({ classList: { toggle(name, on) { if (on) active.add(id); else active.delete(id); } } }),
    window: { LNReactUI: { renderRegion() {} } }, document: { querySelector: () => null },
    settingsOpen: () => false, closeSettings() {}, hasUnsaved: () => false,
    discardSessionDraft() {}, invalidateSelection() {}, loadNotes() {}
  };
  const { renderLibrary } = createSidebar(deps);
  const { navigate } = createNavigation({ ...deps, renderLibrary });
  navigate('all', true);
  renderLibrary();
  assert.deepEqual([...active], ['searchNav']);
  navigate('recent');
  assert.deepEqual([...active], ['recentNav']);
  navigate('all');
  assert.deepEqual([...active], ['notesNav']);
});

test('write failures release the queue and reported errors do not produce duplicate notices', async () => {
  const { createWriteCoordinator } = await import('../src/frontend/src/workspace/write-coordinator.js');
  const writes = {};
  const notices = [];
  let failure = new Error('sync failure');
  const coordinator = createWriteCoordinator({
    writes, tr: String, toast: message => notices.push(message), hasUnsaved: () => false,
    performSave() { if (failure) throw failure; return Promise.resolve(); }
  });
  await assert.rejects(coordinator.flushSave(), /sync failure/);
  assert.equal(writes.saving, null);
  await assert.rejects(coordinator.runExternalWrite(() => { throw failure; }), /sync failure/);
  assert.equal(writes.external, null);
  await coordinator.savedThen(assert.fail);
  failure.saveReported = true;
  await coordinator.savedThen(assert.fail);
  assert.deepEqual(notices, ['sync failure']);
  failure = null;
  assert.equal(await coordinator.savedThen(() => 'done'), 'done');
});

async function historyHarness() {
  const { createHistory } = await import('../src/frontend/src/workspace/history.js');
  const { createWriteCoordinator } = await import('../src/frontend/src/workspace/write-coordinator.js');
  const state = { note: { id: 'n1', title: 'Title', content: 'Original', version: 3 } };
  const fields = { docTitle: { value: 'Title' }, docBody: { value: 'Original' } };
  const writes = {};
  const saves = [];
  let bridge, resolve, reject;
  const request = new Promise((accept, fail) => { resolve = accept; reject = fail; });
  const coordinator = createWriteCoordinator({
    writes, performSave: async () => { saves.push(state.note.version); }, hasUnsaved: () => false,
    toast: assert.fail, tr: String
  });
  const { showHistory } = createHistory({
    state, writes, ...coordinator, $: id => fields[id], api: () => request, tr: String,
    window: { LNHistory: { open(value) { bridge = value; } } }, hasUnsaved: () => false,
    refreshAll: async () => {}, scheduleSave() {}, renderEditor() {
      fields.docTitle.value = state.note.title;
      fields.docBody.value = state.note.content;
    }
  });
  await showHistory();
  saves.length = 0;
  return { bridge, fields, state, resolve, reject, saves, flushSave: coordinator.flushSave };
}

test('history restore preserves edits entered while response is pending', async () => {
  const { bridge, fields, state, resolve } = await historyHarness();
  const pending = bridge.restore('r1', 3);
  fields.docBody.value = 'New input while waiting';
  resolve({ id: 'n1', title: 'Old title', content: 'Restored', version: 4 });
  await pending;
  assert.equal(fields.docBody.value, 'New input while waiting');
  assert.equal(fields.docTitle.value, 'Old title');
  assert.equal(state.note.version, 4);
});

test('autosave waits for history writes before saving a newer editor buffer', async () => {
  for (const operation of ['restore', 'undo', 'failed-restore']) {
    const { bridge, fields, resolve, reject, saves, flushSave } = await historyHarness();
    const pending = operation === 'undo'
      ? bridge.undo({ title: 'Before', content: 'Before body' }, 3) : bridge.restore('r1', 3);
    fields.docBody.value = 'New edit';
    const queued = flushSave();
    await Promise.resolve();
    assert.deepEqual(saves, []);
    if (operation === 'failed-restore') {
      reject(new Error('Version conflict'));
      await assert.rejects(pending, /Version conflict/);
    } else {
      resolve({ id: 'n1', title: 'Old title', content: 'Restored', version: 4 });
      await pending;
    }
    await queued;
    assert.deepEqual(saves, [operation === 'failed-restore' ? 3 : 4]);
  }
});

test('placeholder cleanup protects notes referenced by pending AI drafts', async () => {
  const { createNoteActions } = await import('../src/frontend/src/workspace/note-actions.js');
  const state = { scope: 'all', chosen: new Set(), notes: [] };
  let protectedNote = true;
  const removed = [];
  const actions = createNoteActions({
    state, writes: {}, window: { LNHasPendingNoteChange: id => protectedNote && id === 'blank' },
    $: () => ({ focus() {} }), tr: text => text, toast() {}, hasUnsaved: () => false,
    nextSelection: () => 1, selectionVersion: () => 1, closeSettings() {}, renderEditor() {},
    refreshAll: async () => {}, renderList() {}, loadMeta() {}, loadStats() {},
    api: async path => {
      if (path === '/notes') return { id: 'blank', title: '未命名笔记', content: '', tags: [], version: 1 };
      removed.push(path);
    }
  });
  await actions.newNote();
  await actions.discardSessionDraft();
  assert.deepEqual(removed, []);
  protectedNote = false;
  await actions.discardSessionDraft();
  await actions.discardSessionDraft();
  assert.deepEqual(removed, ['/notes/blank/discard-placeholder']);
});

test('committed plugin create still returns its receipt if refreshing the list fails', async () => {
  const notices = [], events = [];
  const { host } = await harness({
    window: {
      LNPluginTransport: { request: async () => ({ id: 'created', title: 'N', content: 'Body', version: 1 }) },
      dispatchEvent: event => events.push(event.detail)
    },
    refreshAll: async () => { throw new Error('refresh failed'); }, toast: message => notices.push(message)
  });
  const saved = await host.notes.create({ content: 'Body' }, 'p');
  assert.equal(saved.id, 'created');
  assert.equal(events[0].payload.note.id, 'created');
  assert.equal(notices.length, 1);
});
test('plugin echo cache expires and remains bounded across a long session', async t => {
  let now = 1000, delivered = 0;
  t.mock.method(Date, 'now', () => now);
  const {pluginEvent} = await harness({window:{dispatchEvent() { delivered++; }}});
  const emit = noteId => pluginEvent('note:change', {noteId, version:1});
  emit('first'); emit('first');
  assert.equal(delivered, 1);
  now += 60000;
  emit('first');
  assert.equal(delivered, 2);
  for (let index = 0; index < 512; index++) emit(String(index));
  emit('first'); emit('511');
  assert.equal(delivered, 515);
  now = 0;
  emit('first');
  assert.equal(delivered, 516);
});
