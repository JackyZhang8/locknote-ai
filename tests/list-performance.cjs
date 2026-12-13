const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createModel, createQueue} = require('./runtime-helper.cjs');

test('100k notes keep 2000 random jumps bounded and keyboard targets visible', context => {
  const notes = Array.from({length:100000}, (_, id) => ({id, pinned:id % 31 === 0}));
  const start = performance.now();
  const model = createModel(notes);
  const built = performance.now();
  let maxRows = 0;
  for (let step = 0; step < 2000; step++) {
    const index = step * 7919 % notes.length;
    const top = model.noteTop(index);
    const view = model.window(top, 900);
    const target = view.items.find(item => item.top === top);
    assert.equal(target?.note, model.notes[index]);
    assert.equal(view.before + view.after + view.items.reduce((sum, item) => sum + item.height, 0), model.total);
    maxRows = Math.max(maxRows, view.items.length);
  }
  assert.ok(maxRows <= 15);
  context.diagnostic(`100k build ${(built-start).toFixed(1)} ms; 2000 jumps ${(performance.now()-built).toFixed(1)} ms; peak rows ${maxRows}`);
});
test('30000 notes keep the rendered window bounded at top, middle and end', () => {
  const model = createModel(Array.from({length:30000},(_,i)=>({id:String(i),pinned:i<2})));
  for (const top of [0,2000000,model.total-600]) {
    const view = model.window(top,600);
    assert.ok(view.items.length < 20);
    assert.equal(view.before + view.items.reduce((n,item)=>n+item.height,0) + view.after, model.total);
  }
  assert.equal(model.window(0,600).items[0].kind,'group');
  assert.equal(model.window(model.total-600,600).items.at(-1).note.id,'29999');
});
test('virtual windows preserve group boundaries and exact spacer heights', () => {
  for (const pinned of [0, 1, 7, 24]) {
    const notes = Array.from({length:24}, (_, index) => ({id:index, pinned:index < pinned})).reverse();
    const model = createModel(notes);
    const reference = [];
    let total = 0;
    for (const group of [true, false]) {
      const members = notes.filter(note => note.pinned === group);
      if (!members.length) continue;
      reference.push({top:total, height:32, id:group ? 'pinned' : pinned ? 'others' : 'notes'});
      total += 32;
      for (const note of members) {
        reference.push({top:total, height:146, id:note.id});
        total += 146;
      }
    }
    for (const top of [0, 438, 470, 616, 1492, total-1, total+500]) {
      const expected = reference.filter(row => row.top+row.height > top-438 && row.top < top+438+300);
      const view = model.window(top, 300);
      assert.deepEqual(Array.from(view.items, item => ({top:item.top, height:item.height, id:item.note?.id ?? item.name})), expected);
      assert.equal(view.before, expected[0]?.top ?? total);
      assert.equal(view.before + view.after + expected.reduce((sum, item) => sum + item.height, 0), total);
    }
  }
});
test('keyboard positions account for both pinned and normal group headers', () => {
  const model = createModel([{id:'a',pinned:true},{id:'b',pinned:false}]);
  assert.equal(model.noteTop(0),32);
  assert.equal(model.noteTop(1),32+146+32);
  assert.equal(model.notes[1].id,'b');
  assert.equal(createModel([]).total,0);
});
test('event bursts merge and changes during refresh cause exactly one trailing pass', async () => {
  const tasks=[]; let calls=0, active=0, maxActive=0, finish;
  const queue=createQueue(()=>{calls++;active++;maxActive=Math.max(maxActive,active);return new Promise(r=>{finish=()=>{active--;r();};});},
    fn=>{tasks.push(fn);return tasks.length;},()=>{});
  for(let i=0;i<100;i++) queue();
  assert.equal(tasks.length,1);
  tasks.shift()(); assert.equal(calls,1);
  for(let i=0;i<100;i++) queue();
  finish(); await new Promise(setImmediate);
  assert.equal(tasks.length,1);
  tasks.shift()();assert.equal(calls,2);assert.equal(maxActive,1);
  finish();await new Promise(setImmediate);assert.equal(tasks.length,0);
});
test('cancelling a queued refresh drops pending work and allows reuse', async () => {
  const scheduled = new Map();
  let calls = 0;
  const queue = createQueue(() => { calls++; }, callback => {
    scheduled.set(callback, callback);
    return callback;
  }, handle => scheduled.delete(handle));
  queue();
  queue.cancel();
  assert.equal(scheduled.size, 0);
  queue();
  scheduled.keys().next().value();
  await Promise.resolve();
  assert.equal(calls, 1);
});
