/* Bounded note-list rendering and single-flight background refreshes. */
(function (root) {
  'use strict';
  function createModel(notes) {
    const rowHeight = 146, headerHeight = 32, overscan = rowHeight * 3;
    const ordered = new Array(notes.length);
    let pinned = 0;
    for (const note of notes) if (note.pinned) pinned++;
    let first = 0, second = pinned;
    for (const note of notes) ordered[note.pinned ? first++ : second++] = note;
    const groups = [];
    let total = 0;
    function group(start, count, name) {
      if (!count) return;
      groups.push({ start, count, name, top: total });
      total += headerHeight + count * rowHeight;
    }
    group(0, pinned, 'pinned');
    group(pinned, notes.length - pinned, pinned ? 'others' : 'notes');
    return {
      notes: ordered, total: total,
      noteTop: function (index) {
        if (index < 0 || index >= ordered.length) return undefined;
        return index * rowHeight + headerHeight * (pinned && index >= pinned ? 2 : 1);
      },
      window: function (top, height) {
        const low = Math.max(0, top - overscan), high = top + height + overscan;
        const items = [];
        for (const group of groups) {
          const base = group.top + headerHeight;
          if (base > low && group.top < high) {
            items.push({ kind: 'group', name: group.name, count: group.count, top: group.top, height: headerHeight });
          }
          const start = Math.max(0, Math.floor((low - base) / rowHeight));
          const end = Math.min(group.count, Math.ceil((high - base) / rowHeight));
          for (let index = start; index < end; index++) {
            items.push({ kind: 'note', note: ordered[group.start + index], top: base + index * rowHeight, height: rowHeight });
          }
        }
        const before = items.length ? items[0].top : total;
        const last = items[items.length - 1];
        return { items, before, after: last ? total - last.top - last.height : 0 };
      }
    };
  }
  function createQueue(run, schedule, unschedule) {
    schedule = schedule || function (fn) { return setTimeout(fn, 250); };
    var pending = false, running = false, timer = null;
    function arm() {
      if (running || timer !== null || !pending) return;
      timer = schedule(function () {
        timer = null; pending = false; running = true;
        var result;
        try { result = run(); } catch (err) { result = Promise.reject(err); }
        Promise.resolve(result).catch(function () {}).then(function () {
          running = false; arm();
        });
      });
    }
    function enqueue() { pending = true; arm(); }
    enqueue.cancel = function () {
      pending = false;
      if (timer !== null) (unschedule || clearTimeout)(timer);
      timer = null;
    };
    return enqueue;
  }
  var api = { createModel: createModel, createQueue: createQueue };
  root.LNListPerformance = api;
})(typeof window !== 'undefined' ? window : globalThis);
