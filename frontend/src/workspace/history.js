export function createHistory({
  state, writes, $, window, api, tr, toast, hasUnsaved, savedThen, runExternalWrite,
  renderEditor, scheduleSave, refreshAll
}) {
  function showHistory() {
    if (!state.note) { toast(tr('请先选择一篇笔记')); return; }
    return savedThen(function () {
      var noteId = state.note.id;
      function replaceCurrent(note, previous) {
        if (state.note && state.note.id === noteId) {
          // Do not regress a more recent notification or overwrite input typed after request.
          if (state.note.version <= note.version) {
            var title = $('docTitle').value, body = $('docBody').value;
            state.note = note;
            if (title === previous.title && body === previous.content) renderEditor();
            else {
              if (title === previous.title) $('docTitle').value = note.title;
              if (body === previous.content) $('docBody').value = note.content;
              scheduleSave();
            }
          }
        }
        return refreshAll({ keepSelection: true }).then(function () { return note; });
      }
      function checkEditor(expectedVersion) {
        if (!state.note || state.note.id !== noteId || hasUnsaved() || writes.saving || writes.external || state.note.version !== expectedVersion) {
          throw new Error(tr('笔记已变化，请关闭对比并重新打开后操作'));
        }
      }
      function writeHistory(path, options, previous) {
        return runExternalWrite(() => api(path, options).then(note => replaceCurrent(note, previous)));
      }
      window.LNHistory.open({
        note: Object.assign({}, state.note),
        request: api,
        restore: function (revisionId, expectedVersion) {
          checkEditor(expectedVersion);
          var previous = { title: $('docTitle').value, content: $('docBody').value };
          return writeHistory('/notes/' + noteId + '/revisions/' + revisionId + '/restore', { method: 'POST', body: { expectedVersion: expectedVersion } }, previous);
        },
        undo: function (before, expectedVersion) {
          checkEditor(expectedVersion);
          var previous = { title: $('docTitle').value, content: $('docBody').value };
          return writeHistory('/notes/' + noteId + '?checkpoint=true', { method: 'PATCH', body: { title: before.title, content: before.content, expectedVersion: expectedVersion } }, previous);
        }
      });
    });
  }

  return { showHistory };
}
