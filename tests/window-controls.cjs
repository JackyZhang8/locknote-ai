const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
test('only the macOS desktop reserves space above the logo',()=>{
 for (const [platform,desktop,mac] of [['MacIntel',true,true],['Win32',true,false],['Linux x86_64',true,false],['MacIntel',false,false]]) {
  const classes=new Set();
  const window={navigator:{platform},runtime:desktop?{}:undefined};
  const document={documentElement:{classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name)}}},addEventListener(){}};
  vm.runInNewContext(fs.readFileSync('src/frontend/src/runtime/window-controls.js','utf8'),{window,document});
  window.LNWindowControls.syncDesktopLayout();
  assert.equal(classes.has('desktop'),desktop,platform);
  assert.equal(classes.has('desktop-macos'),mac,platform);
 }
 const css=fs.readFileSync('src/frontend/src/styles.css','utf8');
 assert.ok(css.includes('html.desktop.desktop-macos .titlebar-strip'));
 assert.ok(!css.includes('html.desktop .titlebar-strip'));
 const controller=fs.readFileSync('src/frontend/src/controller.js','utf8');
 assert.ok(controller.includes('window.LNWindowControls.syncDesktopLayout()'));
});
test('double-click titlebar toggles native maximize only on blank titlebar',()=>{
 let listener, calls=0;
 const window={runtime:{WindowToggleMaximise(){calls++}}};
 vm.runInNewContext(fs.readFileSync('src/frontend/src/runtime/window-controls.js','utf8'),{window,document:{addEventListener(name,fn){assert.equal(name,'dblclick');listener=fn}}});
 const target=(strip,interactive)=>({closest(selector){return selector==='.titlebar-strip'?strip:interactive}});
 listener({target:target(true,false),preventDefault(){}}); assert.equal(calls,1);
 listener({target:target(false,false),preventDefault(){}}); assert.equal(calls,1);
 listener({target:target(true,true),preventDefault(){}}); assert.equal(calls,1);
 delete window.runtime;
 listener({target:target(true,false),preventDefault(){}}); assert.equal(calls,1);
});
test('workspace resumes once from the page cache and releases desktop resources on final exit', async () => {
  const { createLifecycle } = await import('../src/frontend/src/workspace/lifecycle.js');
  const window = new EventTarget();
  const calls = [];
  window.runtime = { EventsOn: () => () => calls.push('unsubscribe') };
  const lifecycle = createLifecycle({
    window, writes: {}, refreshLanguage() {}, hasUnsaved: () => false,
    bind: () => { calls.push('bind'); return () => calls.push('dispose'); },
    connectEvents: () => calls.push('connect'), disconnectEvents: () => calls.push('disconnect'),
    handleChange: event => calls.push(event.type)
  });
  const send = (name, persisted) => window.dispatchEvent(Object.assign(new Event(name), { persisted }));
  lifecycle.start();
  lifecycle.start();
  lifecycle.ready();
  lifecycle.ready();
  send('pagehide', true);
  send('pageshow', true);
  send('pageshow', true);
  send('pagehide', false);
  send('pageshow', true);
  assert.deepEqual(calls, ['bind', 'connect', 'disconnect', 'connect', 'library.changed', 'disconnect', 'unsubscribe', 'dispose']);
});
test('viewport resize updates visible content synchronously without an extra animation frame',()=>{
 const handlers={};let observe,updates=0,disconnected=false;
 const window={
  addEventListener(name,fn){handlers[name]=fn},
  removeEventListener(name,fn){assert.equal(handlers[name],fn);delete handlers[name]},
  ResizeObserver:class {constructor(fn){observe=fn} observe(node){assert.equal(node.id,'rows')} disconnect(){disconnected=true}},
  requestAnimationFrame(){assert.fail('resize must not wait for another frame')}
 };
 const context={window,document:{addEventListener(){}}};
 vm.runInNewContext(fs.readFileSync('src/frontend/src/runtime/window-controls.js','utf8'),context);
 assert.equal(typeof window.LNWindowControls?.observeViewport,'function');
 const release=window.LNWindowControls.observeViewport({id:'rows'},()=>updates++);
 handlers.resize();assert.equal(updates,1);
 observe();assert.equal(updates,2);
 release();assert.equal(disconnected,true);assert.equal(handlers.resize,undefined);
});
test('resume before initial readiness and repeated online events reconcile once per interruption', async () => {
  const {createLifecycle} = await import('../src/frontend/src/workspace/lifecycle.js');
  const window = new EventTarget();
  const calls = [];
  const lifecycle = createLifecycle({window, bind() {}, refreshLanguage() {},
    connectEvents:() => calls.push('connect'), disconnectEvents:() => calls.push('disconnect'),
    handleChange:change => calls.push(change.type)});
  const send = (name, persisted = false) => window.dispatchEvent(Object.assign(new Event(name), {persisted}));
  lifecycle.start();
  send('pagehide', true); send('pageshow', true);
  lifecycle.ready(); lifecycle.ready();
  send('offline'); send('offline'); send('online'); send('online');
  send('pagehide'); send('offline'); send('online');
  assert.deepEqual(calls, ['disconnect','connect','library.changed','library.changed','disconnect']);
});
test('desktop close merges requests and flushes edits made during placeholder cleanup', async () => {
  const {createLifecycle} = await import('../src/frontend/src/workspace/lifecycle.js');
  const window = new EventTarget(), calls = [];
  let close, finish, dirty = false;
  window.runtime = {EventsOn(_, callback) { close = callback; }, EventsEmit:name => calls.push(name)};
  const lifecycle = createLifecycle({window, writes:{}, bind() {}, refreshLanguage() {}, hasUnsaved:() => dirty,
    savedThen:async action => { calls.push('save'); dirty = false; await action(); },
    discardSessionDraft:() => new Promise(resolve => { finish = resolve; }), pluginEvent:name => calls.push(name)});
  lifecycle.start();
  const pending = close();
  assert.equal(close(), pending);
  dirty = true;
  finish();
  await pending;
  await close();
  assert.deepEqual(calls, ['save','save','workspace:closing','locknote:close-ready']);
});
test('degraded startup connects once and queues reconciliation only after bindings exist', async () => {
  const {createLifecycle} = await import('../src/frontend/src/workspace/lifecycle.js');
  const calls = [];
  const lifecycle = createLifecycle({window:new EventTarget(), bind() {}, refreshLanguage() {},
    connectEvents:() => calls.push('connect'), handleChange:change => calls.push(change)});
  lifecycle.ready(true);
  assert.deepEqual(calls, []);
  lifecycle.start();
  lifecycle.ready(true); lifecycle.ready(true);
  assert.deepEqual(calls, ['connect', {type:'library.changed', reconcile:true}]);
});
test('a failed close save can retry and a disposed window never acknowledges late cleanup', async () => {
  const {createLifecycle} = await import('../src/frontend/src/workspace/lifecycle.js');
  const {createWriteCoordinator} = await import('../src/frontend/src/workspace/write-coordinator.js');
  for (const exit of [false, true]) {
    const window = new EventTarget(), writes = {}, calls = [];
    let close, finish, attempts = 0;
    window.runtime = {EventsOn(_, callback) { close = callback; }, EventsEmit:name => calls.push(name)};
    const hasUnsaved = () => attempts < 2;
    const {savedThen} = createWriteCoordinator({writes, hasUnsaved, tr:String, toast:msg => calls.push(msg),
      performSave:async () => { if (++attempts === 1) throw Error('disk full'); }});
    const cleanup = new Promise(resolve => { finish = resolve; });
    let started;
    const cleaning = new Promise(resolve => { started = resolve; });
    const lifecycle = createLifecycle({window, writes, savedThen, hasUnsaved, bind() {}, refreshLanguage() {},
      disconnectEvents() {}, pluginEvent() {}, discardSessionDraft() { started(); return cleanup; }});
    lifecycle.start();
    await close();
    assert.deepEqual(calls, ['disk full']);
    const retry = close();
    await cleaning;
    if (exit) window.dispatchEvent(new Event('pagehide'));
    finish();
    await retry;
    assert.deepEqual(calls, exit ? ['disk full'] : ['disk full','locknote:close-ready']);
  }
});
