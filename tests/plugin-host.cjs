const {test}=require('node:test');
const assert=require('node:assert/strict');
const workspaceSource = require('./workspace-source.cjs');
const vm=require('node:vm');
function harness() {
 const els=new Map();
 const element=id=>{ if(!els.has(id))els.set(id,{value:'',classList:{contains(){return false}}});return els.get(id); };
 const window={LNListPerformance:require('./runtime-helper.cjs'),LNI18N:{tr:x=>x}};
 let src=workspaceSource().replace('  init();','  window.testState = state;');
 vm.runInNewContext(src+';startWorkspace();',{window,document:{getElementById:element},setTimeout,clearTimeout,console,URLSearchParams});
 window.testState.note={id:'n1',title:'Saved',content:'Saved body',version:3};window.testState.selectedId='n1';
 element('docTitle').value='Saved';element('docBody').value='Unsaved body';
 return {window,host:window.LNPluginHost,element};
}
test('plugin current note reads the editor buffer without losing revision identity',async()=>{
 const {host}=harness();assert.ok(host,'workspace must expose plugin host');
 const note=await host.notes.current('test.plugin');assert.equal(note.content,'Unsaved body');assert.equal(note.version,3);assert.equal(note.unsaved,true);
});
test('plugin update refuses unsaved editor and missing expectedVersion before requesting backend',async()=>{
 const {host,element}=harness();assert.ok(host,'workspace must expose plugin host');
 await assert.rejects(()=>host.notes.update('n1',{content:'Replacement',expectedVersion:3},'test.plugin'),/未保存|unsaved/);
 element('docBody').value='Saved body';
 await assert.rejects(()=>host.notes.update('n1',{content:'Replacement'},'test.plugin'),/expectedVersion/);
});

test('plugin save retries keep their original version and never fall back to ordinary writes',async()=>{
 const els=new Map();const element=id=>{if(!els.has(id))els.set(id,{value:'',textContent:'',classList:{contains(){return false},add(){},remove(){}}});return els.get(id)};
 const requests=[];
 const window={LNReactUI:{renderRegion(){}},LNListPerformance:require('./runtime-helper.cjs'),LNI18N:{tr:x=>x},LNPluginTransport:{request:async(id,path,method,body)=>{requests.push({kind:'plugin',id,body});throw new Error('409 conflict')}}};
 let src=workspaceSource().replace('  init();','  window.review={state,flushSave,setSource(id){writes.pluginSource={pluginId:id,noteId:state.note.id,expectedVersion:state.note.version}}};');
 vm.runInNewContext(src+';startWorkspace();',{window,document:{getElementById:element},setTimeout:()=>0,clearTimeout,console,URLSearchParams,fetch:async()=>{requests.push({kind:'normal'});throw new Error('unexpected normal write')}});
 window.review.state.note={id:'n1',title:'Saved',content:'Old',version:3};window.review.state.selectedId='n1';element('docTitle').value='Saved';element('docBody').value='Plugin edit';window.review.setSource('test.plugin');
 await assert.rejects(()=>window.review.flushSave(),/409/);
 window.review.state.note.version=4;
 await assert.rejects(()=>window.review.flushSave(),/409/);
 assert.deepEqual(requests.map(request=>request.kind),['plugin','plugin']);
 assert.deepEqual(requests.map(request=>request.body.expectedVersion),[3,3]);
 assert.deepEqual(requests.map(request=>request.id),['test.plugin','test.plugin']);
});

test('local and desktop note notifications are delivered once in either order', async () => {
  const { createPluginHost } = await import('../frontend/src/workspace/plugin-host.js');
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

test('desktop change reaches plugins after the selected note buffer refreshes',async()=>{
 let runRefresh;const versions=[];
 const window={LNListPerformance:{...require('./runtime-helper.cjs'),createQueue(run){runRefresh=run;return ()=>{}}},LNI18N:{tr:x=>x},dispatchEvent(){versions.push(window.review.state.note.version)}};
 let src=workspaceSource().replace('  init();',"  window.review={state,handleChange}; refreshAll=async function(){}; api=async function(){return {id:'n1',title:'Note',content:'Body',version:2}}; renderEditor=function(){};");
 const el={value:'Body',classList:{contains(){return false}}};
 vm.runInNewContext(src+';startWorkspace();',{window,document:{getElementById:id=>id==='docTitle'?{value:'Note'}:el},setTimeout:()=>0,clearTimeout,console,URLSearchParams,CustomEvent:class{constructor(type,options){this.detail=options.detail}}});
 window.review.state.note={id:'n1',title:'Note',content:'Body',version:1};window.review.state.selectedId='n1';
 window.review.handleChange({type:'note.updated',noteId:'n1',version:2,source:'web'});
 await runRefresh();
 assert.deepEqual(versions,[2]);
});

test('deleted note notifications survive a missing selected note during refresh',async()=>{
 let runRefresh;const versions=[];
 const window={LNListPerformance:{...require('./runtime-helper.cjs'),createQueue(run){runRefresh=run;return ()=>{}}},LNI18N:{tr:x=>x},dispatchEvent(){versions.push(window.review.state.note.version)}};
 let src=workspaceSource().replace('  init();',"  window.review={state,handleChange}; refreshAll=async function(){}; api=async function(){throw new Error('404 note removed')}; toast=function(){}; renderEditor=function(){};");
 const el={value:'Body',classList:{contains(){return false}}};
 vm.runInNewContext(src+';startWorkspace();',{window,document:{getElementById:id=>id==='docTitle'?{value:'Note'}:el},setTimeout:()=>0,clearTimeout,console,URLSearchParams,CustomEvent:class{constructor(type,options){this.detail=options.detail}}});
 window.review.state.note={id:'n1',title:'Note',content:'Body',version:1};window.review.state.selectedId='n1';
 window.review.handleChange({type:'note.deleted',noteId:'n1',version:1,source:'web'});
 await runRefresh();
 assert.deepEqual(versions,[1]);
});

test('search navigation stays selected through rerenders and switches back on note navigation',()=>{
 const elements=new Map();
 const element=id=>{if(!elements.has(id)){const classes=new Set(id==='settingsPage'?['hidden']:[]);elements.set(id,{value:'',classList:{contains:c=>classes.has(c),add:c=>classes.add(c),remove:c=>classes.delete(c),toggle(c,on){if(on)classes.add(c);else classes.delete(c)}},focus(){}})}return elements.get(id)};
 const window={LNListPerformance:require('./runtime-helper.cjs'),LNI18N:{tr:x=>x},LNReactUI:{renderRegion(){}}};
 let src=workspaceSource().replace('  init();','  window.review={state,navigate,renderLibrary}; loadNotes=function(){};');
 vm.runInNewContext(src+';startWorkspace();',{window,document:{getElementById:element,querySelector(){return null}},setTimeout,clearTimeout,console,URLSearchParams});
 window.review.navigate('all',true);
 for(let i=0;i<3;i++)window.review.renderLibrary();
 assert.equal(element('searchNav').classList.contains('active'),true);
 assert.equal(element('notesNav').classList.contains('active'),false);
 window.review.navigate('recent');
 assert.equal(element('searchNav').classList.contains('active'),false);
 assert.equal(element('recentNav').classList.contains('active'),true);
 window.review.navigate('all');
 assert.equal(element('notesNav').classList.contains('active'),true);
});

test('write failures release the queue and reported errors do not produce duplicate notices', async () => {
  const { createWriteCoordinator } = await import('../frontend/src/workspace/write-coordinator.js');
  const writes = {};
  const notices = [];
  let failure = new Error('sync failure');
  const coordinator = createWriteCoordinator({
    writes, tr: String, toast: message => notices.push(message), hasUnsaved: () => false,
    performSave() { if (failure) throw failure; return Promise.resolve(); }
  });
  await assert.rejects(coordinator.flushSave(), /sync failure/);
  assert.equal(writes.saving, null);
  await assert.rejects(coordinator.runHistoryWrite(() => { throw failure; }), /sync failure/);
  assert.equal(writes.history, null);
  await coordinator.savedThen(assert.fail);
  failure.saveReported = true;
  await coordinator.savedThen(assert.fail);
  assert.deepEqual(notices, ['sync failure']);
  failure = null;
  assert.equal(await coordinator.savedThen(() => 'done'), 'done');
});

async function historyHarness() {
  const { createHistory } = await import('../frontend/src/workspace/history.js');
  const { createWriteCoordinator } = await import('../frontend/src/workspace/write-coordinator.js');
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
  const { createNoteActions } = await import('../frontend/src/workspace/note-actions.js');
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

test('committed plugin create still returns its receipt if refreshing the list fails',async()=>{
 const notices=[],events=[];
 const window={LNListPerformance:require('./runtime-helper.cjs'),LNI18N:{tr:x=>x},LNPluginTransport:{request:async()=>({id:'created',title:'N',content:'Body',version:1})},dispatchEvent:e=>events.push(e.detail)};
 let src=workspaceSource().replace('  init();',"  refreshAll=async function(){throw Error('refresh failed')};toast=function(message){notices.push(message)};")
 vm.runInNewContext(src+';startWorkspace();',{window,notices,document:{getElementById:()=>({})},setTimeout,clearTimeout,console,CustomEvent:class{constructor(_type,options){this.detail=options.detail}}})
 const saved=await window.LNPluginHost.notes.create({content:'Body'},'p')
 assert.equal(saved.id,'created');assert.equal(events[0].payload.note.id,'created');assert.ok(notices.length>0)
})
