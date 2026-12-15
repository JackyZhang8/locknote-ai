const {test} = require('node:test');
const assert = require('node:assert/strict');
const workspaceSource = require('./workspace-source.cjs');
const vm = require('node:vm');
const performanceTools = require('./runtime-helper.cjs');

function appHarness(fetch, timers = {setTimeout, clearTimeout}) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      innerHTML:'', textContent:'', value:'', scrollTop:0, clientHeight:600,
      classList:{toggle(){},contains(){return false}},
      querySelectorAll(){return []}
    });
    return elements.get(id);
  }
  const window = {LNListPerformance:{...performanceTools, createQueue: () => () => {}},LNI18N:{tr:s=>s},LNReactUI:{renderRegion(el,html){el.innerHTML=html;}}};
  let source = workspaceSource();
  source=source.replace('  init();', `
    renderEditor = renderLibrary = closeTagPicker = closeSettings = function () {};
    toast = function (message) { window.testApp.message = message; };
    openForm = function (options) { window.testApp.form = options; };
    closeForm = function () {};
    refreshAll = function () { return Promise.resolve(); };
    window.testApp = {state, selectNote, newNote, flushSave, savedThen, handleChange, refreshChanges, scheduleSave,
      loadNotes, bindNoteList, loadMeta, loadStats, renderPreview, applyMode, updateWordCount, render:renderList, window:renderListWindow};`);
  source += '; startWorkspace();';
  vm.runInNewContext(source,{window, fetch, TextEncoder, AbortController, URLSearchParams, document:{getElementById:element,activeElement:null},...timers,console});
  return {app:window.testApp,rows:element('rows'),element,window};
}
test('editor shortcuts respect composition and read-only notes, then replace the selected range', async () => {
  const { createEditorControls } = await import('../src/frontend/src/workspace/editor-controls.js');
  const state = { note: { deletedAt: 'yesterday' } };
  const body = { value: 'abc', selectionStart: 1, selectionEnd: 2, focus() {} };
  let saves = 0;
  const controls = createEditorControls({
    state, $: () => body, tr: String, toast() {}, autosize() {}, queueEditorScrollbarSync() {},
    scheduleSave: () => saves++, updateWordCount() {}, pluginEvent() {}, currentPluginNote() {}
  });
  const key = { key: 'Tab', target: body, preventDefault: assert.fail };
  controls.handleEditorKey(key);
  controls.insertMarkdown('bold');
  state.note.deletedAt = null;
  controls.handleEditorKey({ ...key, isComposing: true });
  assert.equal(body.value, 'abc');
  assert.equal(saves, 0);
  controls.handleEditorKey({ ...key, preventDefault() {} });
  assert.equal(body.value, 'a  c');
  assert.equal(body.selectionStart, 3);
  assert.equal(saves, 1);
});
test('opening activity requests once and ignores older results', async () => {
  const { createMcpDrawer } = await import('../src/frontend/src/workspace/mcp-drawer.js');
  const pending = [], rendered = [];
  const drawer = createMcpDrawer({
    state: {}, tr: String, esc: String, dateLabel: String,
    $: () => ({ children: [], classList: { toggle() {}, add() {} } }),
    window: { LNReactUI: { renderRegion: (node, html) => rendered.push(html) } },
    api: () => new Promise(resolve => pending.push(resolve))
  });
  const first = drawer.openDrawer('activity');
  assert.equal(pending.length, 1);
  const second = drawer.loadActivity();
  pending[1]({ activity: [{ kind: 'note.created', noteTitle: 'new' }] });
  await second;
  pending[0]({ activity: [] });
  await first;
  assert.equal(rendered.length, 1);
  assert.match(rendered[0], /new/);
});
test('form submissions are single-flight and stale failures cannot change the next dialog', async () => {
  const { createForms } = await import('../src/frontend/src/workspace/forms.js');
  const fields = new Map();
  function element(id) {
    if (!fields.has(id)) fields.set(id, { classList: { add() {}, remove() {}, toggle() {} }, focus() {} });
    return fields.get(id);
  }
  const forms = createForms({ $: element, tr: String });
  let submissions = 0, reject;
  forms.openForm({ mode: 'confirm', onSubmit() {
    submissions++;
    return new Promise((resolve, fail) => { reject = fail; });
  } });
  const first = forms.submitForm();
  await forms.submitForm();
  assert.equal(submissions, 1);
  forms.closeForm();
  forms.openForm({ mode: 'confirm' });
  reject(new Error('old error'));
  await first;
  assert.equal(element('formError').textContent, '');
  assert.equal(element('formConfirm').disabled, false);
  forms.closeForm();
});
test('superseded sidebar reads cannot roll back newer tags or counts', async () => {
  const pending = [];
  const {app} = appHarness((url, {signal}) => new Promise((resolve, reject) => {
    pending.push({url, signal, reject, finish:data => resolve({ok:true, json:async () => data})});
  }));
  const old = Promise.all([app.loadMeta(), app.loadStats()]);
  const latest = Promise.all([app.loadMeta(), app.loadStats()]);
  assert.ok(pending.slice(0, 3).every(request => request.signal.aborted));
  assert.ok(pending.slice(3).every(request => !request.signal.aborted));
  pending[3].finish({notebooks:['new']});
  pending[4].finish({tags:['new']});
  pending[5].finish({total:9});
  await latest;
  pending[0].finish({notebooks:['old']});
  pending[1].finish({tags:['old']});
  pending[2].finish({total:2});
  await old;
  assert.equal(app.state.notebooks[0], 'new');
  assert.equal(app.state.tags[0], 'new');
  assert.equal(app.state.stats.total, 9);
});
test('workspace deadlines cover body reads and distinguish cancellation from timeout', async () => {
  const { createApi } = await import('../src/frontend/src/workspace/api.js');
  const api = createApi({ tr: String, fetch: async (url, { signal }) => ({
    ok: true, status: 200, json: () => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    })
  }) });
  await assert.rejects(api('/notes', { timeoutMs: 5 }), { name: 'TimeoutError', code: 'request_timeout' });
  const caller = new AbortController();
  const pending = api('/notes', { signal: caller.signal });
  await Promise.resolve();
  caller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(api('/notes', { signal: caller.signal }), { name: 'AbortError' });
});
test('workspace requests preserve HTTP errors and reject malformed success responses', async () => {
  const { createApi } = await import('../src/frontend/src/workspace/api.js');
  const request = response => createApi({ tr: String, fetch: async () => response })('/notes');
  assert.equal(await request({ status: 204 }), null);
  await assert.rejects(request({ status: 409, ok: false, json: async () => ({ code: 'conflict', error: 'changed' }) }),
    { status: 409, code: 'conflict', message: 'changed' });
  const json = async () => { throw new SyntaxError('invalid'); };
  await assert.rejects(request({ status: 200, ok: true, json }), { status: 200, code: 'invalid_response' });
  await assert.rejects(request({ status: 503, ok: false, json }), { status: 503 });
  for (const name of ['AbortError', 'TypeError']) {
    const error = Object.assign(new Error('offline'), { name });
    const api = createApi({ tr: String, fetch: async () => { throw error; } });
    await assert.rejects(api('/notes'), error);
    assert.equal(!!error.networkFailure, name !== 'AbortError');
  }
});
test('library transfers reject unsupported files before requesting a write', async () => {
  const {createLibraryTransfers} = await import('../src/frontend/src/workspace/library-transfers.js');
  const notices = [];
  const transfers = createLibraryTransfers({tr:text => text, toast:text => notices.push(text)});
  await transfers.importNoteFiles([{name:'sample.pdf'}]);
  assert.deepEqual(notices, ['只支持 Markdown 或 ZIP']);
});
test('trash cleanup requires a terminal record and surfaces storage errors', async t => {
  const {createLibraryTransfers} = await import('../src/frontend/src/workspace/library-transfers.js');
  const messages = [], responses = [
    '{"total":3,"deleted":1,"remaining":2}\n',
    '{"total":3,"deleted":1,"remaining":2,"error":"磁盘空间不足，请释放空间后重试。"}\n',
    '{"cancelled":true}\n'
  ];
  let refreshed = 0;
  t.mock.method(globalThis, 'fetch', async () => new Response(responses.shift()));
  const transfers = createLibraryTransfers({
    $:() => ({style:{}, classList:{add() {}, remove() {}}, addEventListener() {}, removeEventListener() {}}),
    tr:String, fmt:String, toast:message => messages.push(message), renderSettingsInfo() {},
    refreshAll:async () => { refreshed++; }
  });
  for (let index = 0; index < 3; index++) await transfers.emptyTrashWithProgress();
  assert.deepEqual(messages, ['清空回收站失败', '磁盘空间不足，请释放空间后重试。', '已停止']);
  assert.equal(refreshed, 3);
});
test('a failed import unlocks retry and only a successful batch refreshes the workspace', async t => {
  const {createLibraryTransfers} = await import('../src/frontend/src/workspace/library-transfers.js');
  const fields = {importPick:{}, importStatus:{}, importDuplicates:{value:'replace'}};
  const calls = [];
  let refreshed = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method, options.body.get('files').name]);
    return {ok:calls.length > 1, json:async () => ({error:'failed', created:1, skipped:0})};
  });
  const transfers = createLibraryTransfers({
    $:id => fields[id], tr:text => text, toast() {}, renderSettingsInfo() {},
    refreshAll(options) { assert.equal(options.keepSelection, true); refreshed++; }
  });
  const files = [Object.assign(new Blob(['note']), {name:'note.md'})];
  await transfers.importNoteFiles(files);
  assert.equal(fields.importPick.disabled, false);
  assert.equal(refreshed, 0);
  await transfers.importNoteFiles(files);
  assert.equal(refreshed, 1);
  assert.deepEqual(calls, Array(2).fill(['/api/import?atomic=1&duplicates=replace', 'POST', 'note.md']));
});
test('workspace preferences, selection and pending pages belong to one instance', async () => {
  const {createWorkspaceState, createListRequests} = await import('../src/frontend/src/workspace/state.js');
  const first = createWorkspaceState(60);
  const second = createWorkspaceState(60);
  first.prefs.theme = 'changed';
  first.chosen.add('note');
  const requests = createListRequests(first);
  const page = requests.begin(true);
  assert.equal(first.loadingMore, true);
  assert.equal(second.loadingMore, false);
  assert.equal(second.chosen.size, 0);
  assert.equal(second.prefs.theme, 'green');
  const refresh = requests.begin(false);
  assert.equal(page.signal.aborted, true);
  assert.equal(page.finish(), false);
  assert.equal(first.loading, true);
  requests.cancel();
  assert.equal(refresh.finish(), false);
  assert.equal(first.loading, false);
});
test('sidebar expands to the selected tag and keeps scroll position when growing', async () => {
  const { createSidebar } = await import('../src/frontend/src/workspace/sidebar.js');
  const { createWorkspaceState } = await import('../src/frontend/src/workspace/state.js');
  const state = createWorkspaceState(2);
  state.tags = Array.from({ length: 8 }, (_, id) => ({ id, name: 'tag' + id, count: 1 }));
  state.scope = 'tag:' + state.tags[4].name;
  const listeners = {};
  const library = { scrollTop: 80, addEventListener(name, callback) { listeners[name] = callback; } };
  const tags = {};
  const sidebar = createSidebar({
    state, SIDEBAR_PAGE: 2, $: id => id === 'tags' ? tags : { classList: { toggle() {} } },
    tr: String, esc: String, fmt: String, icon: String, clampChars: String, settingsOpen: () => false,
    document: { querySelector: selector => selector === '.library' ? library : null },
    window: { LNReactUI: { renderRegion(node, html) { node.html = html; library.scrollTop = 0; } } }
  });
  sidebar.bindSidebar();
  sidebar.renderLibrary();
  assert.match(tags.html, /navrow active[^>]+data-scope="tag:tag4"/);
  assert.equal(state.tagLimit, 5);
  library.scrollTop = 80;
  listeners.click({ target: { closest: () => ({ dataset: { sidebarMore: 'tags' } }) } });
  assert.equal(state.tagLimit, 7);
  assert.equal(library.scrollTop, 80);
});
test('search cancels immediately, waits for composition and drops debounce after navigation', async () => {
  const timers = new Map(), requests = [], handlers = {};
  const {app, element} = appHarness((url, {signal}) => new Promise((resolve, reject) => {
    requests.push({url, signal, resolve});
    signal.addEventListener('abort', () => reject(signal.reason));
  }), {
    setTimeout(callback, delay) { timers.set(callback, delay); return callback; },
    clearTimeout(callback) { timers.delete(callback); }
  });
  const search = element('search');
  search.addEventListener = (name, callback) => { handlers[name] = callback; };
  element('sort').addEventListener = element('rows').addEventListener = () => {};
  const release = app.bindNoteList(new AbortController().signal);
  const previous = app.loadNotes({keepSelection:true});
  search.value = 'zhong';
  handlers.input({target:search, isComposing:true});
  assert.equal(requests[0].signal.aborted, true);
  await previous;
  assert.equal(timers.size, 0);
  search.value = '中文';
  handlers.compositionend({target:search});
  handlers.input({target:search});
  assert.equal(timers.size, 1);
  const fire = () => { const [callback] = timers.keys(); timers.delete(callback); callback(); };
  app.state.scope = 'recent';
  search.value = '';
  fire();
  assert.equal(requests.length, 1);
  assert.equal(app.state.query, '');
  search.value = '中文';
  handlers.input({target:search});
  fire();
  assert.equal(new URL(requests[1].url, 'http://localhost').searchParams.get('q'), '中文');
  release();
  assert.equal(requests[1].signal.aborted, true);
});
test('superseded searches abort without resetting the next loading state', async () => {
  const pending = [];
  const {app} = appHarness((url, {signal}) => new Promise((resolve, reject) => {
    pending.push({signal, resolve});
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const first = app.loadNotes();
  app.state.query = 'next';
  const second = app.loadNotes();
  await first;
  assert.equal(pending[0].signal.aborted, true);
  assert.equal(app.state.loading, true);
  assert.equal(app.message, undefined);
  pending[1].resolve({ok:true,json:async () => ({notes:[],total:0})});
  await second;
  assert.equal(app.state.loading, false);
});
test('workspace subscriptions release once and reconnect on resume', async () => {
  const { createWorkspaceEvents } = await import('../src/frontend/src/workspace/events.js');
  const window = { LNListPerformance: performanceTools };
  const app = createWorkspaceEvents({
    window, listRequests: { cancel() {} }, $: () => ({ classList: { remove() {} } })
  });
  let active = 0;
  window.runtime = {EventsOn() { active++; return () => active--; }};
  app.connectEvents(); app.connectEvents();
  assert.equal(active, 1);
  app.disconnectEvents(); app.disconnectEvents();
  assert.equal(active, 0);
  app.connectEvents();
  assert.equal(active, 1);
});
test('SSE ready reconciles missed changes once after repeated connection errors', async () => {
  const {createWorkspaceEvents} = await import('../src/frontend/src/workspace/events.js');
  let stream, queued = 0, refreshed = 0;
  const state = {selectedId:'n', note:{id:'n', version:1}};
  const events = createWorkspaceEvents({
    state, writes:{}, listRequests:{cancel() {}}, selectionVersion:() => 1,
    hasUnsaved:() => false, refreshAll:async () => { refreshed++; }, renderEditor() {},
    api:async () => ({id:'n', version:2}),
    $:() => ({classList:{add() {}, remove() {}, contains:() => false}}),
    window:{
      EventSource:class {
        constructor() { stream = this; }
        addEventListener(name, callback) { this[name] = callback; }
        close() {}
      },
      LNListPerformance:{createQueue:() => () => { queued++; }}
    }
  });
  events.connectEvents();
  stream.ready();
  assert.equal(queued, 0);
  stream.onerror(); stream.onerror(); stream.ready(); stream.ready();
  assert.equal(queued, 1);
  await events.refreshChanges();
  assert.equal(refreshed, 1);
  assert.equal(state.note.version, 2);
  events.disconnectEvents();
  stream.onerror(); stream.ready();
  assert.equal(queued, 1);
});
test('preview size checks use UTF-8 bytes including pairs and unpaired surrogates', async () => {
  const {exceedsPreviewLimit} = await import('../src/frontend/src/workspace/editor.js');
  for (const text of ['ASCII', '中文', 'é', 'a😀b', '\ud800', '\udc00']) {
    const bytes = Buffer.byteLength(text);
    assert.equal(exceedsPreviewLimit(text, bytes), false);
    assert.equal(exceedsPreviewLimit(text, bytes - 1), true);
  }
});
test('editor counts all Unicode whitespace like the original counter', () => {
  const {app, element} = appHarness();
  app.state.note = {content:''};
  const characters = Array.from({length:65536}, (_, code) => String.fromCharCode(code)).join('');
  for (const text of [characters, 'abc😀中文', 'a\t b\n\u3000c\ufeff']) {
    element('docBody').value = text;
    app.updateWordCount();
    assert.equal(parseInt(element('wordCount').textContent, 10), text.replace(/\s/g, '').length);
  }
});
test('preview and character count use unsaved editor text', () => {
  const {app, element, window} = appHarness();
  app.state.note = {content:'old'};
  app.state.preview = true;
  window.requestAnimationFrame = () => 1;
  element('docBody').value = '字 '.repeat(280000);
  app.applyMode();
  app.updateWordCount();
  assert.equal(element('preview').innerHTML, '<pre>' + element('docBody').value + '</pre>');
  assert.match(element('wordCount').textContent, /^280000 /);
});
test('large preview bypasses Markdown and escapes HTML', () => {
  const {app, element} = appHarness();
  app.renderPreview('<script>' + '字'.repeat(360000));
  assert.ok(element('preview').innerHTML.startsWith('<pre>&lt;script&gt;'));
});
test('autosave backs off five times and pauses on permanent errors', async () => {
  const pending = new Map();
  let status = 503;
  const {app, element} = appHarness(async () => ({ok:false,status,json:async () => ({error:'unavailable'})}), {
    setTimeout(callback, delay) { const handle = {callback}; pending.set(handle, delay); return handle; },
    clearTimeout(handle) { pending.delete(handle); }
  });
  app.state.note = {id:'one',title:'',content:'',version:1};
  element('docBody').value = 'dirty';
  await assert.rejects(app.flushSave());
  for (const delay of [1000,2000,4000,8000,16000]) {
    assert.equal(app.state.savePhase,'retrying');
    const [handle] = pending.keys();
    assert.equal(pending.get(handle),delay);
    pending.delete(handle);
    await handle.callback();
  }
  assert.equal(app.state.savePhase,'failed');
  assert.equal(pending.size,0);
  status = 409;
  await assert.rejects(app.flushSave());
  app.scheduleSave();
  assert.equal(app.state.savePhase,'conflict');
  assert.equal(pending.size,0);
  assert.equal(element('docBody').value,'dirty');
});
function draftStorage() {
  const data = new Map();
  return {get length() { return data.size; }, key:index => [...data.keys()][index],
    getItem:key => data.get(key), setItem:(key,value) => data.set(key,value), removeItem:key => data.delete(key)};
}
test('copying a draft keeps changes written by another window during the request', async () => {
  const { createDrafts } = await import('../src/frontend/src/workspace/drafts.js');
  const storage = draftStorage();
  const key = 'locknote.draft.v1:db:other:n1';
  const draft = { noteId: 'n1', baseVersion: 1, title: '', content: 'first' };
  storage.setItem(key, JSON.stringify(draft));
  const drafts = createDrafts({
    state: { system: { dbPath: 'db' } }, window: { localStorage: storage }, tr: text => text,
    api: async (_, {body}) => {
      storage.setItem(key, JSON.stringify({ ...draft, content: 'second' }));
      return { ...body, id: 'copy', version:1 };
    }
  });
  await drafts.recoverDraft(drafts.recoveryDrafts()[0], 'copy');
  assert.equal(drafts.recoveryDrafts()[0].content, 'second');
});
async function draftHarness(storage, api) {
  const { createDrafts } = await import('../src/frontend/src/workspace/drafts.js');
  const state = {};
  const fields = { docTitle: { value: '' }, docBody: { value: '' } };
  const element = id => fields[id];
  const drafts = createDrafts({
    state, api, writes: {}, $: element, tr: text => text, window: { localStorage: storage },
    hasUnsaved: () => !!state.note && fields.docBody.value !== state.note.content
  });
  return { app: { state, ...drafts }, element };
}
test('draft recovery isolates libraries and sessions and a late save preserves newer edits', async () => {
  const storage = draftStorage();
  const {app, element} = await draftHarness(storage);
  app.state.system = {dbPath:'first'};
  const note = app.state.note = {id:'note',title:'',content:'',version:2};
  element('docBody').value = 'first edit';
  app.persistDraft();
  element('docBody').value = 'latest';
  app.persistDraft();
  app.clearSavedDraft(note, '', 'first edit');
  const {app: next} = await draftHarness(storage);
  next.state.system = {dbPath:'other'};
  assert.equal(next.recoveryDrafts().length, 0);
  next.state.system = app.state.system;
  assert.equal(next.recoveryDrafts()[0].content, 'latest');
  next.clearSavedDraft(note, '', 'latest');
  assert.equal(storage.length, 1);
  app.clearSavedDraft(note, '', 'latest');
  assert.equal(storage.length, 0);
});
test('draft recovery rejects mismatched keys, switched libraries and unconfirmed writes', async () => {
  const storage = draftStorage();
  const raw = JSON.stringify({noteId:'n', title:'Title', content:'unsaved', baseVersion:4});
  storage.setItem('locknote.draft.v1:db:previous:other', raw);
  storage.setItem('locknote.draft.v1:db:previous:n', raw);
  let calls = 0;
  const {app} = await draftHarness(storage, async () => { calls++; return {id:'wrong', version:5}; });
  app.state.system = {dbPath:'db'};
  const drafts = app.recoveryDrafts();
  assert.equal(drafts.length, 1);
  app.state.system = {dbPath:'another'};
  for (const action of ['copy', 'restore', 'discard']) await assert.rejects(app.recoverDraft(drafts[0], action));
  assert.equal(calls, 0);
  app.state.system = {dbPath:'db'};
  await assert.rejects(app.recoverDraft(drafts[0], 'restore'));
  assert.equal(calls, 1);
  assert.equal(storage.length, 2);
});
test('recovery checks the original version and never discards a changed draft', async () => {
  const storage = draftStorage();
  const prior = await draftHarness(storage);
  prior.app.state.system = {dbPath:'library'};
  prior.app.state.note = {id:'original',title:'',content:'',version:4};
  prior.element('docBody').value = 'recover me';
  prior.app.persistDraft();
  const requests = [];
  const {app} = await draftHarness(storage, async (url, init) => {
    requests.push(init.body);
    if (init.method === 'PATCH') throw Object.assign(new Error('changed'), { status: 409 });
    return {...init.body, id:'copy', version:1};
  });
  app.state.system = prior.app.state.system;
  const draft = app.recoveryDrafts()[0];
  await assert.rejects(app.recoverDraft(draft,'restore'), /changed/);
  assert.equal(requests[0].expectedVersion, 4);
  assert.equal(storage.length, 1);
  prior.element('docBody').value = 'new text';
  prior.app.persistDraft();
  await assert.rejects(app.recoverDraft(draft,'discard'));
  await app.recoverDraft(app.recoveryDrafts()[0],'copy');
  assert.equal(requests[1].content, 'new text');
  assert.equal(storage.length, 0);
});
test('save failure blocks closing and subsequent action errors are visible', async () => {
  const {app, element} = appHarness(async () => { throw new Error('offline'); });
  app.state.note = {id:'original', title:'', content:'original', version:7};
  element('docBody').value = 'draft';
  let closed = false;
  await app.savedThen(() => { closed = true; });
  assert.equal(closed, false);
  assert.match(app.message, /offline/);
  element('docBody').value = 'original';
  await app.savedThen(async () => { throw new Error('close failed'); });
  assert.match(app.message, /close failed/);
});
test('a retry reconciles a lost save response only for an identical newer note', async () => {
  for (const remote of ['local', 'other window']) {
    const calls = [];
    const {app, element} = appHarness(async (url, init) => {
      calls.push(init.method);
      if (calls.length === 1) return {ok:false, status:503, json:async () => ({})};
      if (init.method === 'PATCH') return {ok:false, status:409, json:async () => ({error:'changed'})};
      return {ok:true, json:async () => ({id:'n', title:'Title', content:remote, version:3, tags:[]})};
    });
    app.state.note = {id:'n', title:'Title', content:'old', version:2};
    element('docTitle').value = 'Title';
    element('docBody').value = 'local';
    await assert.rejects(app.flushSave(), {status:503});
    if (remote === 'local') {
      await app.flushSave();
      assert.equal(app.state.note.version, 3);
      assert.equal(app.state.savePhase, 'clean');
    } else {
      await assert.rejects(app.flushSave(), {status:409});
      assert.equal(app.state.note.version, 2);
      assert.equal(app.state.savePhase, 'conflict');
    }
    assert.equal(element('docBody').value, 'local');
    assert.deepEqual(calls, ['PATCH', 'PATCH', 'GET']);
  }
});
test('editor conflict retains local draft and saves a copy only after confirmation', async () => {
  const requests = [];
  const {app, element} = appHarness(async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({url, body});
    if (init.method === 'PATCH') return {ok:false, status:409, json:async () => ({error:'conflict'})};
    return {ok:true, json:async () => ({...body, id:'copy', version:1})};
  });
  app.state.note = {id:'original', title:'test', content:'original', version:7};
  app.state.selectedId = 'original';
  element('docTitle').value = 'test';
  element('docBody').value = 'my draft';
  await assert.rejects(app.flushSave(), /conflict/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.expectedVersion, 7);
  assert.equal(element('docBody').value, 'my draft');
  assert.equal(app.state.note.version, 7);
  await app.form.onSubmit();
  assert.equal(requests[1].url, '/api/notes');
  assert.equal(requests[1].body.content, 'my draft');
  assert.equal(app.state.note.id, 'copy');
});
test('pin and move use the menu snapshot version and never replay a conflict', async () => {
  const {createNoteActions} = await import('../src/frontend/src/workspace/note-actions.js');
  const requests = [], messages = [];
  const state = {note:{id:'n', version:8}};
  const actions = createNoteActions({
    state, tr:String, closeCtxMenu() {}, toast:message => messages.push(message),
    api:async (path, options) => {
      requests.push(options.body);
      throw Object.assign(new Error('changed'), {status:409});
    }
  });
  const menuNote = {id:'n', version:7, pinned:false};
  await actions.setNotePinned(menuNote);
  await actions.moveNote(menuNote, 'work', 'Work');
  await actions.setNotePinned({id:'missing-version'});
  assert.deepEqual(requests, [{pinned:true, expectedVersion:7}, {notebookId:'work', expectedVersion:7}]);
  assert.equal(messages.length, 3);
  assert.equal(state.note.version, 8);
});
test('continuous typing keeps a single fixed autosave deadline', async () => {
  const timers = new Map();
  const {app, element} = appHarness(async () => { throw new Error('offline'); }, {
    setTimeout(callback, delay) {
      const handle = {callback};
      timers.set(handle, delay);
      return handle;
    },
    clearTimeout(handle) { timers.delete(handle); }
  });
  app.state.note = {id:'id',version:1,title:'',content:''};
  element('docBody').value = 'editing';
  app.scheduleSave();
  const deadline = [...timers.keys()].find(callback => timers.get(callback) === 5000);
  for (let index = 0; index < 20; index++) app.scheduleSave();
  assert.equal(timers.get(deadline), 5000);
  assert.equal(timers.size, 2);
  deadline.callback();
  assert.deepEqual([...timers.values()], [120000]);
  await assert.rejects(app.flushSave(), /offline/);
  assert.equal(timers.size, 0);
});
test('refresh retries failed events and ignores stale versions', async () => {
  let attempts = 0;
  const {app} = appHarness(async () => {
    if (++attempts === 1) throw new Error('offline');
    return {ok:true,json:async () => ({id:'id',version:attempts === 2 ? 3 : 2,title:'',content:''})};
  });
  app.state.selectedId = 'id';
  app.state.note = {id:'id',version:1,title:'',content:''};
  app.handleChange({noteId:'id'});
  await app.refreshChanges();
  await app.refreshChanges();
  assert.equal(app.state.note.version, 3);
  app.handleChange({noteId:'id'});
  await app.refreshChanges();
  assert.equal(app.state.note.version, 3);
});
test('slow creation does not steal focus from a later selection', async () => {
  let finish;
  const {app} = appHarness((url, init) => url === '/api/notes' && init.method === 'POST'
    ? new Promise(resolve => { finish = resolve; })
    : Promise.resolve({ok:true,json:async () => ({id:'selected',source:'web'})}));
  const creating = app.newNote();
  await app.selectNote('selected');
  finish({ok:true,json:async () => ({id:'late'})});
  await creating;
  assert.equal(app.state.note.id, 'selected');
  assert.equal(app.state.selectedId, 'selected');
});
test('only the final click loads a note after a pending save', async () => {
  const reads = [];
  let finish;
  const { app, element } = appHarness((url, options) => {
    if (options.method === 'PATCH') return new Promise(resolve => { finish = resolve; });
    reads.push(url);
    return Promise.resolve({ ok: true, json: async () => ({ id: 'last', source: 'web' }) });
  });
  app.state.note = { id: 'original', title: '', content: '', version: 1 };
  app.state.selectedId = 'original';
  element('docBody').value = 'edited';
  const first = app.selectNote('first');
  const last = app.selectNote('last');
  assert.deepEqual(reads, []);
  finish({ ok: true, json: async () => ({ id: 'original', title: '', content: 'edited', version: 2 }) });
  await Promise.all([first, last]);
  assert.deepEqual(reads, ['/api/notes/last']);
  assert.equal(app.state.selectedId, 'last');
});
test('write timeout survives restart and recovery preserves the competing version', async () => {
  const timers = new Map();
  const storage = draftStorage();
  let calls = 0;
  const { app, element, window } = appHarness((url, { signal }) => new Promise((resolve, reject) => {
    calls++;
    signal.addEventListener('abort', () => reject(signal.reason));
  }), {
    setTimeout(callback, delay) { timers.set(callback, delay); return callback; },
    clearTimeout(callback) { timers.delete(callback); }
  });
  window.localStorage = storage;
  app.state.system = {dbPath:'timeout-library'};
  app.state.note = { id: 'original', title: '', content: '', version: 1 };
  element('docBody').value = 'keep this';
  const pending = app.flushSave();
  timers.keys().next().value();
  await assert.rejects(pending, { name: 'TimeoutError', code: 'request_timeout' });
  assert.equal(timers.size, 0);
  assert.equal(calls, 1);
  assert.equal(app.state.savePhase, 'failed');
  assert.equal(element('docBody').value, 'keep this');
  const remote = {id:'original', version:2, content:'other window'};
  const restarted = await draftHarness(storage, async (path, {method, body}) => {
    if (method === 'PATCH') {
      assert.equal(path, '/notes/original?checkpoint=true');
      assert.equal(body.expectedVersion, 1);
      throw Object.assign(new Error('changed'), {status:409});
    }
    assert.equal(method, 'POST');
    assert.equal(path, '/notes');
    return {...body, id:'recovered', version:1};
  });
  restarted.app.state.system = app.state.system;
  restarted.app.state.note = remote;
  restarted.element('docBody').value = remote.content;
  const [draft] = restarted.app.recoveryDrafts();
  assert.equal(draft.content, 'keep this');
  await assert.rejects(restarted.app.recoverDraft(draft, 'restore'), {status:409});
  assert.equal(storage.length, 1);
  const copy = await restarted.app.recoverDraft(draft, 'copy');
  assert.equal(copy.content, 'keep this');
  assert.equal(restarted.app.state.note.content, 'other window');
  assert.equal(storage.length, 0);
});
test('disconnect invalidates old desktop callbacks and pending detail responses', async () => {
  const { createWorkspaceEvents } = await import('../src/frontend/src/workspace/events.js');
  const subscriptions = [];
  const state = { selectedId: 'n', note: { id: 'n', version: 1 } };
  let readSignal;
  let finish, queued = 0;
  const events = createWorkspaceEvents({
    state, writes: {}, listRequests: { cancel() {} }, selectionVersion: () => 1,
    hasUnsaved: () => false, refreshAll: async () => {}, renderEditor: assert.fail,
    api: (_, options) => new Promise(resolve => { readSignal = options.signal; finish = resolve; }),
    $: () => ({ classList: { remove() {} } }),
    window: {
      runtime: { EventsOn(name, callback) { subscriptions.push(callback); return () => {}; } },
      LNListPerformance: { createQueue: () => () => { queued++; } }
    }
  });
  events.connectEvents();
  subscriptions[0]({ type: 'note.updated', noteId: 'n' });
  const pending = events.refreshChanges();
  await Promise.resolve();
  events.disconnectEvents();
  assert.equal(readSignal.aborted, true);
  events.connectEvents();
  subscriptions[0]({ type: 'library.changed' });
  assert.equal(queued, 1);
  subscriptions[1]({ type: 'library.changed' });
  assert.equal(queued, 2);
  finish({ id: 'n', version: 9 });
  await pending;
  assert.equal(state.note.version, 1);
  events.disconnectEvents();
});
test('disposed autosave cannot schedule a retry after a late network failure', async () => {
  const { createAutosave } = await import('../src/frontend/src/workspace/autosave.js');
  let reject;
  const state = { note: { id: 'n', title: '', content: '', version: 1 } };
  const autosave = createAutosave({
    state, writes: {}, tr: String, $: () => ({ value: 'editing' }), hasUnsaved: () => true,
    persistDraft() {}, toast() {}, showDraftDownload() {},
    api: () => new Promise((resolve, fail) => { reject = fail; })
  });
  const pending = autosave.performSave();
  autosave.disposeAutosave();
  reject(Object.assign(new Error('offline'), { status: 503 }));
  await assert.rejects(pending, /offline/);
  autosave.scheduleSave();
  assert.notEqual(state.savePhase, 'retrying');
  assert.equal(state.saveTimer, null);
  assert.equal(state.saveDeadline, null);
});
test('switching notes aborts the previous request without showing an error', async () => {
  const { app } = appHarness((url, { signal }) => {
    if (url.endsWith('/first')) return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });
    return Promise.resolve({ ok: true, json: async () => ({ id: 'last', source: 'web' }) });
  });
  await Promise.all([app.selectNote('first'), app.selectNote('last')]);
  assert.equal(app.state.note.id, 'last');
  assert.equal(app.message, undefined);
});
test('reselecting a note never rolls back a newer revision', async () => {
  const { app } = appHarness(async () => ({ ok: true, json: async () => ({ id: 'same', version: 2 }) }));
  app.state.note = { id: 'same', title: '', content: '', version: 3 };
  await app.selectNote('same');
  assert.equal(app.state.note.version, 3);
});
test('late note response cannot replace a newer selection', async () => {
  const requests = [];
  const {app} = appHarness(() => new Promise(resolve => requests.push(resolve)));
  const first = app.selectNote('first');
  const last = app.selectNote('last');
  requests[1]({ok:true, json:async () => ({id:'last', source:'web'})});
  await last;
  requests[0]({ok:true, json:async () => ({id:'first', source:'web'})});
  await first;
  assert.equal(app.state.note.id, 'last');
  assert.equal(app.state.selectedId, 'last');
});
test('actual app renders bounded HTML, selected and checked notes after deep scrolling',()=>{
  const {app,rows}=appHarness();
  app.state.notes=Array.from({length:30000},(_,i)=>({
    id:String(i),title:'标题 '+i,pinned:i<2,source:'web',tags:['tag'],
    excerpt:'正文',updatedAt:new Date().toISOString()
  }));
  app.state.total=30000;
  app.render();
  assert.ok((rows.innerHTML.match(/data-id=/g)||[]).length<20);
  const target=20000;
  const model = performanceTools.createModel(app.state.notes);
  rows.scrollTop=model.noteTop(target);
  app.state.selectedId=String(target);app.state.multi=true;app.state.chosen.add(String(target));
  app.render();
  assert.match(rows.innerHTML,/class="note active"[^>]*data-id="20000"/);
  assert.match(rows.innerHTML,/type="checkbox" tabindex="-1" checked/);
  assert.ok((rows.innerHTML.match(/data-id=/g)||[]).length<20);
  rows.scrollTop=model.total-600;app.window();
  assert.match(rows.innerHTML,/data-id="29999"/);
  rows.scrollTop=0;app.window();
  assert.match(rows.innerHTML,/data-id="0"/);
  assert.doesNotMatch(rows.innerHTML,/data-id="20000"/);
  app.state.notes=[];app.render();
  assert.doesNotMatch(rows.innerHTML, /data-id=/);
});
test('growing the viewport fills new rows immediately and unchanged windows preserve DOM',()=>{
 const {app,rows}=appHarness();
 app.state.notes=Array.from({length:100},(_,i)=>({id:String(i),title:'note',source:'web',tags:[],updatedAt:new Date().toISOString()}));
 rows.clientHeight=300;app.render();
 const initialCount=(rows.innerHTML.match(/data-id=/g)||[]).length;
 let html=rows.innerHTML,writes=0;
 Object.defineProperty(rows,'innerHTML',{get(){return html},set(value){html=value;writes++}});
 app.window();assert.equal(writes,0);
 rows.clientHeight=1500;app.window();
 assert.equal(writes,1);
 assert.ok((rows.innerHTML.match(/data-id=/g)||[]).length>initialCount);
 rows.clientHeight=300;app.window();
 assert.equal((rows.innerHTML.match(/data-id=/g)||[]).length,initialCount);
});
test('backup reader checks the Go ZIP footer and releases the stream', async () => {
  const {readBackup} = await import('../src/frontend/src/workspace/backup-stream.js');
  const bytes = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(26), Buffer.from('PK\x01\x02'), Buffer.alloc(42),
    Buffer.from('504b050600000000010001002e0000001e0000000000', 'hex')]);
  for (const [body, length] of [[bytes.subarray(0,-1), 0], [bytes, bytes.length+1], [bytes, 0]]) {
    const response = new Response(body);
    const result = readBackup(response, length, () => {}, 'incomplete');
    if (body === bytes && !length) assert.equal((await result).size, bytes.length);
    else await assert.rejects(result, /incomplete/);
    assert.equal(response.body.locked, false);
    const writes = [];
    const stream = new ReadableStream({start(controller) {
      controller.enqueue(body.slice(0, -5)); controller.enqueue(body.slice(-5)); controller.close();
    }});
    const save = readBackup(new Response(stream), length, () => {}, 'incomplete', {
      async write(chunk) { writes.push(chunk); }, async close() { writes.push('close'); }, async abort() { writes.push('abort'); }
    });
    if (body === bytes && !length) await save;
    else await assert.rejects(save, /incomplete/);
    assert.equal(writes.pop(), body === bytes && !length ? 'close' : 'abort');
    assert.deepEqual(Buffer.concat(writes), body);
  }
});
test('import distinguishes unknown outcome, storage rejection and refresh failure', async t => {
  const {createLibraryTransfers} = await import('../src/frontend/src/workspace/library-transfers.js');
  const fields = {importPick:{}, importStatus:{}, importDuplicates:{value:'skip'}};
  const responses = [new Response('{}'), new Response('', {status:507}), Response.json({created:1, skipped:0})];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  const transfers = createLibraryTransfers({$:id => fields[id], tr:String, toast() {},
    refreshAll:async () => { throw Error('offline'); }});
  for (const expected of [/结果未知/, /磁盘空间不足/, /已导入 1.*刷新失败/]) {
    await transfers.importNoteFiles([Object.assign(new Blob(['note']), {name:'note.md'})]);
    assert.match(fields.importStatus.textContent, expected);
    assert.equal(fields.importPick.disabled, false);
  }
});
test('disposing transfers aborts an import and ignores a late success', async t => {
  const {createLibraryTransfers} = await import('../src/frontend/src/workspace/library-transfers.js');
  const fields = {importPick:{}, importStatus:{}, importDuplicates:{value:'skip'}};
  let signal, finish;
  const events = [];
  t.mock.method(globalThis, 'fetch', (_, init) => new Promise(resolve => {signal = init.signal; finish = resolve;}));
  const transfers = createLibraryTransfers({$:id => fields[id], tr:String, toast:msg => events.push(msg), refreshAll:() => events.push('refresh')});
  const pending = transfers.importNoteFiles([Object.assign(new Blob(['note']), {name:'note.md'})]);
  transfers.dispose();
  assert.equal(signal.aborted, true);
  finish(Response.json({created:1, skipped:0}));
  await pending;
  assert.deepEqual(events, []);
});
test('trash cleanup rejects malformed terminal records with or without streaming', async t => {
  const {createLibraryTransfers} = await import('../src/frontend/src/workspace/library-transfers.js');
  const messages = [];
  const records = ['{"done":true}', '{"total":1,"deleted":1,"remaining":0,"done":true}\nbroken'];
  const responses = records.flatMap(text => [new Response(text), {ok:true, text:async () => text}]);
  const bodies = responses.map(response => response.body).filter(Boolean);
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  const transfers = createLibraryTransfers({
    $:() => ({style:{}, classList:{add() {}, remove() {}}, addEventListener() {}, removeEventListener() {}}),
    tr:String, fmt:String, toast:message => messages.push(message), renderSettingsInfo() {}, refreshAll:async () => {}
  });
  while (responses.length) await transfers.emptyTrashWithProgress();
  assert.deepEqual(messages, Array(4).fill('清空回收站失败'));
  assert.ok(bodies.every(body => !body.locked));
});
test('backup disconnect, disk failure and cancellation abort the writer and unlock the stream', async () => {
  const {readBackup} = await import('../src/frontend/src/workspace/backup-stream.js');
  for (const fault of ['network', 'disk', 'cancel']) {
    const events = [];
    const controller = new AbortController();
    const stream = new ReadableStream({start(source) {
      if (fault === 'network') source.error(Error('network'));
      else { source.enqueue(new Uint8Array(30)); source.enqueue(new Uint8Array(12)); source.close(); }
    }});
    const writer = {
      async write() {
        events.push('write');
        if (fault === 'disk') throw Error('disk');
        controller.abort(Error('cancel'));
      },
      async abort() { events.push('abort'); throw Error('cleanup'); },
      async close() { events.push('close'); }
    };
    await assert.rejects(readBackup(new Response(stream), 0, () => {}, 'invalid', writer, controller.signal), {message:fault});
    assert.deepEqual(events, fault === 'network' ? ['abort'] : ['write', 'abort']);
    assert.equal(stream.locked, false);
  }
});
test('export rejects duplicate requests and allows retry after truncated fallback download', async t => {
  const {createLibraryTransfers} = await import('../src/frontend/src/workspace/library-transfers.js');
  const messages = [];
  const element = {style:{}, classList:{add() {}, remove() {}}, addEventListener() {}, removeEventListener() {}, querySelector:() => element};
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({ok:true, headers:new Headers(), blob:async () => new Blob(['short'])}));
  const transfers = createLibraryTransfers({$:() => element, tr:String, fmt:String, toast:msg => messages.push(msg)});
  await Promise.all([transfers.exportBackup(), transfers.exportBackup()]);
  await transfers.exportBackup();
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.deepEqual(messages, Array(2).fill('备份文件不完整，请重新导出'));
});
test('desktop subscriptions stay single even when the bridge returns no disposer', async () => {
  const {createWorkspaceEvents} = await import('../src/frontend/src/workspace/events.js');
  const callbacks = [];
  let queued = 0, cancelled = 0;
  const events = createWorkspaceEvents({
    window:{runtime:{EventsOn(name, callback) { callbacks.push(callback); }}, LNListPerformance:{createQueue:() => () => { queued++; }}},
    listRequests:{cancel() { cancelled++; }}, $:() => ({classList:{remove() {}}})
  });
  events.connectEvents(); events.connectEvents();
  events.disconnectEvents(); events.disconnectEvents();
  events.connectEvents();
  callbacks.forEach(callback => callback({type:'library.changed'}));
  assert.deepEqual([callbacks.length, queued, cancelled], [1, 1, 1]);
});
test('cancelled preference reads never restore defaults or apply stale settings', async () => {
  const {createSettings} = await import('../src/frontend/src/workspace/settings.js');
  for (const fail of [false, true]) {
    const state = {prefs:{theme:'dark'}};
    const controller = new AbortController();
    const settings = createSettings({state, i18n:{applyPrefs:assert.fail}, api:async (_, options) => {
      assert.equal(options.signal, controller.signal);
      if (fail) throw Error('aborted');
      return {settings:{theme:'green'}};
    }});
    const pending = settings.loadSettings(true, controller.signal);
    controller.abort();
    await pending;
    assert.equal(state.prefs.theme, 'dark');
  }
});
test('preferences and token bursts use independent cancellable refresh queues', async () => {
  const {createWorkspaceEvents} = await import('../src/frontend/src/workspace/events.js');
  const jobs = new Set(), calls = [];
  const events = createWorkspaceEvents({
    window:{LNListPerformance:{createQueue(run) {
      const enqueue = () => jobs.add(run);
      enqueue.cancel = () => jobs.delete(run);
      return enqueue;
    }}},
    loadSettings:async () => calls.push('settings'), refreshLanguage:() => calls.push('language'),
    loadSystem:async () => calls.push('system'), listRequests:{cancel() {}}
  });
  for (let index = 0; index < 100; index++) {
    events.handleChange({type:'settings.changed'});
    events.handleChange({type:'token.changed'});
  }
  assert.equal(jobs.size, 2);
  assert.deepEqual(calls, []);
  await Promise.all([...jobs].map(run => run()));
  assert.deepEqual(calls, ['settings','system','language']);
  events.disconnectEvents();
  assert.equal(jobs.size, 0);
});
test('long-running workspace coalesces 50000 changes and releases 1000 paused queues', async () => {
  const {createWorkspaceEvents} = await import('../src/frontend/src/workspace/events.js');
  const jobs = new Set(), delivered = new Map();
  let subscriber, refreshes = 0, subscriptions = 0;
  const events = createWorkspaceEvents({
    state:{}, writes:{}, hasUnsaved:() => false, selectionVersion:() => 0,
    listRequests:{cancel() {}}, $:() => ({classList:{remove() {}, contains:() => false}}),
    refreshAll:async () => { refreshes++; },
    pluginEvent:(_, change) => delivered.set(change.noteId, change.version),
    window:{
      runtime:{EventsOn(_, callback) {
        subscriber = callback;
        subscriptions++;
        return () => { subscriptions--; };
      }},
      LNListPerformance:{createQueue:run => performanceTools.createQueue(run,
        callback => { jobs.add(callback); return callback; }, callback => jobs.delete(callback))}
    }
  });
  for (let cycle = 0; cycle < 1000; cycle++) {
    events.connectEvents(); events.connectEvents();
    assert.equal(subscriptions, 1);
    subscriber({type:'settings.changed'}); subscriber({type:'token.changed'});
    subscriber({type:'library.changed'});
    assert.equal(jobs.size, 3);
    events.disconnectEvents();
    subscriber({type:'library.changed'});
    assert.equal(jobs.size, 0);
    assert.equal(subscriptions, 0);
  }
  events.connectEvents();
  for (let index = 0; index < 50000; index++) {
    subscriber({type:'note.updated', noteId:String(index % 100), version:index});
  }
  assert.equal(jobs.size, 1);
  const [flush] = jobs;
  jobs.clear();
  flush();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refreshes, 1);
  assert.equal(delivered.size, 100);
  for (const [id, version] of delivered) assert.equal(version, 49900 + Number(id));
  events.disconnectEvents();
  assert.equal(subscriptions, 0);
  assert.equal(jobs.size, 0);
});
test('recovery keeps the draft until the server confirms the exact write', async () => {
  const storage = draftStorage();
  storage.setItem('locknote.draft.v1:db:old:n', JSON.stringify({noteId:'n', title:'Title', content:'draft', baseVersion:4}));
  let response;
  const {app} = await draftHarness(storage, async () => response);
  app.state.system = {dbPath:'db'};
  const [draft] = app.recoveryDrafts();
  const saved = {id:'n', title:'Title', content:'draft', version:5};
  for (const invalid of [{version:3}, {content:'other'}, {deletedAt:'today'}, {title:'other'}]) {
    response = {...saved, ...invalid};
    await assert.rejects(app.recoverDraft(draft, 'restore'), /服务器响应格式无效/);
    assert.equal(storage.length, 1);
  }
  response = saved;
  await app.recoverDraft(draft, 'restore');
  assert.equal(storage.length, 0);
});
test('draft cleanup only reclaims bounded batches of expired confirmed duplicates', async () => {
  const storage = draftStorage();
  const {app} = await draftHarness(storage);
  app.state.system = {dbPath:'db'};
  const saved = {id:'n', title:'Title', content:'confirmed', version:5};
  const old = {noteId:'n', baseVersion:4, title:saved.title, content:saved.content, updatedAt:Date.now()-31*86400000};
  const put = (session, change) => storage.setItem(`locknote.draft.v1:db:${session}:n`, JSON.stringify({...old, ...change}));
  for (let index = 0; index < 35; index++) put(index, {});
  put('new', {updatedAt:Date.now()}); put('different', {content:'only copy'});
  put('future', {baseVersion:6}); put('plugin', {plugin:true}); put('unknown', {updatedAt:null});
  storage.setItem('locknote.draft.v1:other:old:n', JSON.stringify(old));
  app.clearSavedDraft(saved, saved.title, saved.content, saved);
  assert.equal(storage.length, 9);
  app.clearSavedDraft(saved, saved.title, saved.content, saved);
  assert.equal(storage.length, 6);
  assert.ok(app.recoveryDrafts().some(draft => draft.content === 'only copy'));
});
test('autosave refuses unversioned writes and inconsistent acknowledgements without losing drafts', async () => {
  for (const invalid of [{id:'other'}, {version:4}, {version:2}, {deletedAt:'now'}, {content:'other'}, {title:'other'}]) {
    const {app, element, window} = appHarness(async () => ({ok:true, json:async () => ({id:'n', title:'Title', content:'draft', version:3, ...invalid})}));
    window.localStorage = draftStorage();
    app.state.system = {dbPath:'db'};
    app.state.note = {id:'n', title:'Title', content:'old', version:2};
    element('docTitle').value = 'Title';
    element('docBody').value = 'draft';
    await assert.rejects(app.flushSave(), /服务器响应格式无效/);
    assert.equal(window.localStorage.length, 1);
    assert.equal(app.state.note.content, 'old');
  }
  const {app, element} = appHarness(assert.fail);
  app.state.note = {id:'n', title:'', content:''};
  element('docBody').value = 'draft';
  await assert.rejects(app.flushSave(), /服务器响应格式无效/);
});
test('restart after a late save recovers the newer edit against the committed version', async () => {
  let finish;
  const {app, element, window} = appHarness(() => new Promise(resolve => { finish = resolve; }), {
    setTimeout:() => 1, clearTimeout() {}
  });
  window.localStorage = draftStorage();
  app.state.system = {dbPath:'db'};
  app.state.note = {id:'n', title:'Title', content:'old', version:7};
  element('docTitle').value = 'Title';
  element('docBody').value = 'first';
  const saving = app.flushSave();
  element('docBody').value = 'second';
  app.scheduleSave();
  finish({ok:true, json:async () => ({id:'n', title:'Title', content:'first', version:8})});
  await saving;
  const {app:restarted} = await draftHarness(window.localStorage, async (_, {body}) => {
    assert.equal(body.expectedVersion, 8);
    return {...body, id:'n', version:9};
  });
  restarted.state.system = app.state.system;
  const [draft] = restarted.recoveryDrafts();
  assert.equal(draft.content, 'second');
  await restarted.recoverDraft(draft, 'restore');
  assert.equal(window.localStorage.length, 0);
});
test('normalized no-op title saves accept an unchanged revision', async () => {
  const saved = {id:'n', title:'Title', content:'text', version:7};
  const {app, element} = appHarness(async () => ({ok:true, json:async () => ({...saved})}));
  app.state.note = saved;
  element('docTitle').value = ' Title ';
  element('docBody').value = 'text';
  await app.flushSave();
  assert.equal(element('docTitle').value, 'Title');
  assert.equal(app.state.savePhase, 'clean');
});
test('draft quota failure preserves the previous checkpoint and offers download until storage recovers', async () => {
  const {createDrafts} = await import('../src/frontend/src/workspace/drafts.js');
  const storage = draftStorage(), notices = [], downloads = [];
  const state = {system:{dbPath:'isolated'}, note:{id:'n',version:1}};
  let text = 'first';
  const drafts = createDrafts({state, writes:{}, window:{localStorage:storage}, $:() => ({value:text}),
    hasUnsaved:() => true, tr:String, toast:msg => notices.push(msg), showDraftDownload:value => downloads.push(value)});
  drafts.persistDraft();
  const write = storage.setItem;
  storage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  text = 'second'; drafts.persistDraft(); drafts.persistDraft();
  assert.equal(notices.length, 1);
  assert.equal(downloads.at(-1), true);
  assert.equal(JSON.parse(storage.getItem(storage.key(0))).content, 'first');
  storage.setItem = write; drafts.persistDraft();
  assert.equal(JSON.parse(storage.getItem(storage.key(0))).content, 'second');
  assert.equal(downloads.at(-1), false);
});
test('backup buffer limit rejects oversized headers and stops unknown-length downloads', async () => {
  const {readBackup} = await import('../src/frontend/src/workspace/backup-stream.js');
  for (const total of [0, 9]) {
    let cancelled = false;
    const body = new ReadableStream({pull(controller) { controller.enqueue(new Uint8Array(5)); }, cancel() { cancelled = true; }});
    await assert.rejects(readBackup({body}, total, () => {}, 'invalid', null, null, 8), {code:'backup_too_large'});
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
  }
  await assert.rejects(readBackup({blob:assert.fail}, 9, () => {}, 'invalid', null, null, 8), {code:'backup_too_large'});
});
test('event overflow keeps selected note, recent changes and one library invalidation', async () => {
  const {createWorkspaceEvents} = await import('../src/frontend/src/workspace/events.js');
  const changes = [], state = {selectedId:'selected', note:{id:'selected', version:1}};
  const events = createWorkspaceEvents({state, writes:{}, window:{LNListPerformance:{createQueue:() => () => {}}},
    hasUnsaved:() => false, refreshAll:async () => {}, selectionVersion:() => 1, renderEditor() {},
    api:async () => ({id:'selected', version:2}), pluginEvent:(_, change) => changes.push(change),
    $:() => ({classList:{contains:() => false}})});
  events.handleChange({noteId:'selected', type:'note.updated'});
  for (let index=0; index<5000; index++) events.handleChange({noteId:String(index), type:'note.updated'});
  await events.refreshChanges();
  await events.refreshChanges();
  assert.equal(state.note.version, 2);
  assert.equal(changes.length, 1025);
  assert.ok(changes.some(change => change.noteId === 'selected'));
  assert.ok(changes.some(change => change.noteId === '4999'));
  assert.equal(changes.filter(change => change.type === 'library.changed').length, 1);
});
