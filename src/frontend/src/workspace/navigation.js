export function createNavigation({
  state, writes, $, window, closeSettings, settingsOpen, hasUnsaved, savedThen, discardSessionDraft,
  invalidateSelection, renderLibrary, loadNotes, flushSave, reportActionError, newNote, closeTagPicker,
  contextOpen, closeCtxMenu, closeForm, closeDrawer, closeDialog, openNotebookMenu, openTagMenu, openNoteMenu
}) {
  function navigate(scope, searchActive) {
    closeSettings();
    if (writes.saving || writes.external || hasUnsaved()) return savedThen(function () { navigate(scope, searchActive); });
    discardSessionDraft();
    invalidateSelection();
    state.scope = scope;
    state.searchActive = !!searchActive;
    state.multi = false;
    state.chosen.clear();
    state.query = '';
    $('search').value = '';
    renderLibrary();
    loadNotes();
  }

  function handleShortcut(e) {
    if (window.LNHistory && window.LNHistory.isOpen && window.LNHistory.isOpen()) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault(); closeSettings(); $('search').focus(); $('search').select(); return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault(); flushSave().catch(reportActionError); return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault(); newNote(); return;
    }
    if (e.key === 'Escape') {
      if (!$('noteTagPicker').classList.contains('hidden')) { closeTagPicker(); $('addNoteTag').focus(); return; }
      if (contextOpen()) { closeCtxMenu(); return; }
      if ($('formOverlay').classList.contains('show')) { closeForm(); return; }
      if (settingsOpen()) { closeSettings(); return; }
      if ($('drawer').classList.contains('show')) { closeDrawer(); return; }
      if ($('exportOverlay').classList.contains('show')) { $('exportCancel').click(); return; }
      if ($('trashOverlay').classList.contains('show')) { $('trashCancel').click(); return; }
      if ($('dialogOverlay').classList.contains('show')) { closeDialog(); return; }
      $('workspace').classList.remove('focus');
      return;
    }
    // 键盘也能唤出右键菜单（macOS 上用 Shift+F10 或菜单键）
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      var target = e.target.closest && e.target.closest('[data-kind], .note[data-id]');
      if (target) {
        e.preventDefault();
        var r = target.getBoundingClientRect();
        var x = r.left + 12, y = r.top + 24;
        if (target.dataset.kind === 'notebook') openNotebookMenu(target.dataset.ref, x, y);
        else if (target.dataset.kind === 'tag') openTagMenu(target.dataset.ref, x, y);
        else openNoteMenu(target.dataset.id, x, y);
      }
      return;
    }
    var row = e.target.closest('[data-id]');
    if (row && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault(); row.click();
    }
  }

  function bindNavigation() {
    $('notesNav').addEventListener('click', function () { navigate('all'); });
    $('recentNav').addEventListener('click', function () { navigate('recent'); });
    $('aiNav').addEventListener('click', function () { navigate('ai'); });
    $('searchNav').addEventListener('click', function () { navigate('all', true); $('search').focus(); });
  }

  return { navigate, handleShortcut, bindNavigation };
}
