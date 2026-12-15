const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const vm=require('node:vm');
test('frontend milestones are unique and report to the desktop binding',()=>{
 const marks=[],reports=[];const window={go:{main:{desktop:{StartupMark:(...args)=>{reports.push(args)}}}}};
 vm.runInNewContext(fs.readFileSync('src/frontend/src/runtime/startup.js','utf8'),{window,performance:{now:()=>123,mark:name=>marks.push(name),measure(){}},Promise});
 window.LNStartup.mark('frontend.workspace.start');window.LNStartup.mark('frontend.workspace.start');
 assert.deepEqual(marks,['frontend.entry','frontend.workspace.start']);assert.equal(reports.length,2);
});
test('Escape leaves history in control and closes the context menu before settings', async () => {
  const { createNavigation } = await import('../src/frontend/src/workspace/navigation.js');
  let historyOpen = true;
  const closed = [];
  const { handleShortcut } = createNavigation({
    window: { LNHistory: { isOpen: () => historyOpen } },
    $: () => ({ classList: { contains: name => name === 'hidden' } }),
    contextOpen: () => !closed.length, closeCtxMenu: () => closed.push('menu'),
    settingsOpen: () => true, closeSettings: () => closed.push('settings')
  });
  handleShortcut({ key: 'Escape' });
  assert.deepEqual(closed, []);
  historyOpen = false;
  handleShortcut({ key: 'Escape' });
  assert.deepEqual(closed, ['menu']);
  handleShortcut({ key: 'Escape' });
  assert.deepEqual(closed, ['menu', 'settings']);
});
test('history and plugin settings are absent from eager imports',()=>{
 const app=fs.readFileSync('src/frontend/src/App.tsx','utf8');assert.ok(app.includes('lazy('));
 const plugins=fs.readFileSync('src/frontend/src/plugins/PluginWorkspace.tsx','utf8');assert.ok(!plugins.includes("import { PluginDialog } from './PluginSettings'"));
});
test('boot readiness waits for deep-linked and initial note data, with statistics deferred',()=>{
 const controller=fs.readFileSync('src/frontend/src/controller.js','utf8');
 assert.ok(controller.includes('return selectNote(noteId, { boot: true })'));
 assert.ok(controller.includes('if (opts && opts.boot) throw err;'));
 assert.ok(controller.includes('if (!boot) tasks.push(loadStats())'));
});
test('boot list waits for the initial selection and propagates its failure', async () => {
  const { createNoteList } = await import('../src/frontend/src/workspace/note-list.js');
  const { createWorkspaceState, createListRequests } = await import('../src/frontend/src/workspace/state.js');
  const state = createWorkspaceState(60);
  const element = { scrollTop: 0, classList: { toggle() {} }, querySelectorAll: () => [] };
  const list = createNoteList({
    state, listRequests: createListRequests(state), $: () => element, document: {},
    window: { LNListPerformance: require('./runtime-helper.cjs'), LNReactUI: { renderRegion() {} } },
    tr: text => text, esc: String, clampChars: String, dateLabel: () => '', scopeLabel: () => '', toast() {},
    api: async () => ({ notes: [{ id: 'first', source: 'web' }], total: 1 }),
    selectNote: async (id, options) => {
      assert.equal(id, 'first');
      assert.deepEqual(options, { read: true, boot: true });
      throw new Error('selection failed');
    }
  });
  await assert.rejects(list.loadNotes({ boot: true }), /selection failed/);
});
