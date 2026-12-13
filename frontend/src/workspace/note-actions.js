export function createNoteActions({
  state, writes, window, $, tr, api, toast, hasUnsaved, savedThen, nextSelection, selectionVersion,
  closeSettings, renderEditor, renderList, loadMeta, loadStats, refreshAll, metaChanged,
  openForm, closeForm, closeCtxMenu, reportActionError
}) {
  var sessionDrafts = new Set();
  function discardSessionDraft(exceptId) {
    var note = state.note;
    if (!note || note.id === exceptId || !sessionDrafts.has(note.id) || hasUnsaved()) return;
    if (window.LNHasPendingNoteChange && window.LNHasPendingNoteChange(note.id)) return;
    sessionDrafts.delete(note.id);
    if (note.title === '未命名笔记' && !note.content.trim() && !(note.tags || []).length && !note.pinned && note.version === 1) {
      return api('/notes/' + note.id + '/discard-placeholder', { method: 'POST' }).then(async () => {
        state.notes = state.notes.filter(item => item.id !== note.id);
        renderList();
        await Promise.all([loadMeta(), loadStats()]);
      }).catch(reportActionError);
    }
  }

  function newNote() {
    if (writes.saving || writes.external || hasUnsaved()) return savedThen(newNote);
    var token = nextSelection();
    var original = state.note;
    discardSessionDraft();
    closeSettings();
    var body = { title: '', content: '', tags: [] };
    if (state.scope.indexOf('notebook:') === 0) body.notebookId = state.scope.slice(9);
    if (state.scope.indexOf('tag:') === 0) body.tags = [state.scope.slice(4)];
    return api('/notes', { method: 'POST', body: body }).then(function (note) {
      if (token !== selectionVersion() || (original && original.id) !== (state.note && state.note.id) || writes.saving || writes.external || hasUnsaved()) {
        return api('/notes/' + note.id + '/discard-placeholder', { method:'POST' }).then(function () {
          return refreshAll({ keepSelection: true });
        });
      }
      sessionDrafts.add(note.id);
      state.scope = body.notebookId ? state.scope : (state.scope === 'trash' ? 'all' : state.scope);
      state.query = '';
      $('search').value = '';
      state.multi = false;
      state.chosen.clear();
      state.selectedId = note.id;
      state.note = note;
      state.preview = false;
      renderEditor();
      return refreshAll({ keepSelection: true }).then(function () {
        if (token !== selectionVersion() || state.selectedId !== note.id) return;
        $('docTitle').focus();
        toast(tr('已新建笔记') + (note.notebook ? ' · ' + note.notebook : ''));
      });
    }).catch(function (err) { toast(err.message); });
  }

  function deleteOrRestore(ids) {
    if (!ids.length) { toast(tr('请先选择笔记')); return; }
    var restoring = state.scope === 'trash';
    var request = ids.length > 1
      ? api('/notes/batch', { method: 'POST', body: { ids: ids, action: restoring ? 'restore' : 'delete' } })
      : api('/notes/' + ids[0] + (restoring ? '/restore' : ''), { method: restoring ? 'POST' : 'DELETE' });
    return request.then(function () {
      state.chosen.clear();
      state.multi = false;
      toast(restoring ? tr('已恢复 ') + ids.length + tr(' 篇笔记') : tr('已移到回收站，可前往恢复'), restoring ? {} : { ms: 8000, undo: ids.slice() });
      return refreshAll();
    }).catch(function (err) { toast(err.message); });
  }

  function togglePin() {
    var n = state.note;
    if (!n) return;
    return setNotePinned(n);
  }

  function applyMetadata(updated) {
    var current = state.note;
    if (!current || current.id !== updated.id || current.version > updated.version) return;
    if (hasUnsaved() || writes.saving || writes.external) {
      if (current.title === updated.title && current.content === updated.content) state.note = updated;
      return;
    }
    state.note = updated;
    renderEditor();
  }

  async function patchMetadata(note, patch) {
    closeCtxMenu();
    if (!Number.isSafeInteger(note.version) || note.version < 1) throw new Error(tr('笔记已变化，请重新保存'));
    return api('/notes/' + encodeURIComponent(note.id), {
      method: 'PATCH', body: { ...patch, expectedVersion: note.version }
    });
  }

  function setNotePinned(n) {
    return patchMetadata(n, { pinned: !n.pinned })
      .then(function (updated) {
        applyMetadata(updated);
        return metaChanged(updated.pinned ? tr('已置顶') : tr('已取消置顶'));
      }).catch(function (err) { toast(err.message); });
  }

  function moveNote(note, notebookId, label) {
    return patchMetadata(note, { notebookId })
      .then(function (updated) {
        applyMetadata(updated);
        return refreshAll({ keepSelection: true });
      })
      .then(function () { toast(tr('已移动到「') + label + tr('」')); })
      .catch(function (err) { toast(err.message); });
  }

  function confirmDeleteNotes(notes) {
    closeCtxMenu();
    var ids = notes.map(function (n) { return n.id; });
    openForm({
      title: tr('删除笔记'), mode: 'confirm', danger: true, confirmText: tr('删除'),
      hint: ids.length === 1
        ? tr('「') + (notes[0].title || tr('未命名笔记')) + tr('」会被移到回收站，可以在回收站里恢复。')
        : tr('选中的 ') + ids.length + tr(' 篇笔记会被移到回收站，可以在回收站里恢复。'),
      onSubmit: function () { closeForm(); return deleteOrRestore(ids); }
    });
  }

  function hardDeleteNote(n) {
    closeCtxMenu();
    openForm({
      title: tr('彻底删除'), mode: 'confirm', danger: true, confirmText: tr('永久删除'),
      hint: tr('「') + (n.title || tr('未命名笔记')) + tr('」将被永久删除，无法恢复。'),
      onSubmit: function () {
        return api('/notes/' + encodeURIComponent(n.id) + '?hard=1', { method: 'DELETE' }).then(function () {
          closeForm(); toast(tr('已彻底删除')); return refreshAll();
        });
      }
    });
  }

  function bindBatchActions() {
    $('batchToggle').addEventListener('click', function () {
      state.multi = !state.multi;
      state.chosen.clear();
      renderList();
    });
    $('cancelBatch').addEventListener('click', function () {
      state.multi = false; state.chosen.clear(); renderList();
    });
    $('batchDelete').addEventListener('click', function () {
      var ids = Array.from(state.chosen);
      if (state.scope === 'trash') deleteOrRestore(ids);
      else {
        var notes = state.notes.filter(function (note) { return state.chosen.has(note.id); });
        if (!notes.length) { toast(tr('请先选择笔记')); return; }
        confirmDeleteNotes(notes);
      }
    });
    $('batchPin').addEventListener('click', function () {
      if (!state.chosen.size) { toast(tr('请先选择笔记')); return; }
      var ids = Array.from(state.chosen);
      api('/notes/batch', { method: 'POST', body: { ids: ids, action: 'pin' } }).then(function () {
        state.multi = false; state.chosen.clear();
        toast(tr('已置顶 ') + ids.length + tr(' 篇'));
        return refreshAll();
      }).catch(function (err) { toast(err.message); });
    });
    $('batchMove').addEventListener('change', function (e) {
      if (!state.chosen.size) { toast(tr('请先选择笔记')); e.target.value = ''; return; }
      var v = e.target.value;
      if (!v) return;
      var ids = Array.from(state.chosen);
      var notebookId = v === '__none' ? '' : v;
      api('/notes/batch', { method: 'POST', body: { ids: ids, action: 'move', notebookId: notebookId } }).then(function () {
        state.multi = false; state.chosen.clear();
        toast(tr('已移动所选笔记'));
        return refreshAll();
      }).catch(function (err) { toast(err.message); });
    });
  }

  return { newNote, discardSessionDraft, deleteOrRestore, togglePin, setNotePinned, moveNote,
    confirmDeleteNotes, hardDeleteNote, bindBatchActions };
}
