export function createAutosave({
  state, writes, $, tr, fmt, dateLabel, api, toast, hasUnsaved, persistDraft, clearSavedDraft,
  flushSave, reportActionError, openForm, closeForm, renderEditor, refreshAll, pluginRequest,
  pluginEvent, updateWordCount, renderList, showDraftDownload
}) {
  var retrySaveTimer = null, saveAttempts = 0, saveOwner = null;
  let disposed = false;
  function resetSavePhase(note) {
    clearTimeout(retrySaveTimer);
    retrySaveTimer = null;
    saveAttempts = 0;
    saveOwner = note && note.id;
    state.savePhase = 'clean';
  }
  function scheduleSave() {
    if (disposed || !state.note || state.note.deletedAt) return;
    if (saveOwner !== state.note.id) resetSavePhase(state.note);
    persistDraft();
    if (state.savePhase === 'conflict' && hasUnsaved()) return;
    if (state.savePhase === 'retrying' && hasUnsaved()) return;
    if (!hasUnsaved() && !writes.saving) resetSavePhase(state.note);
    state.savePhase = 'dirty';
    $('saveState').textContent = tr('未保存…');
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(runAutosave, 650);
    if (state.saveDeadline === null) state.saveDeadline = setTimeout(runAutosave, 5000);
  }

  function runAutosave() {
    clearSaveTimers();
    return flushSave().catch(reportActionError);
  }

  function clearSaveTimers() {
    clearTimeout(state.saveTimer);
    clearTimeout(state.saveDeadline);
    state.saveTimer = state.saveDeadline = null;
  }

  function offerDraftCopy(note) {
    openForm({
      mode: 'confirm', title: tr('保存冲突'), confirmText: tr('另存为副本'),
      hint: tr('原笔记已变化。另存副本可保留双方内容，取消则继续编辑本地草稿。'),
      onSubmit: function () {
        if (state.note !== note || writes.pluginSource) throw new Error(tr('笔记已变化，请重新保存'));
        var title = $('docTitle').value, content = $('docBody').value;
        const copyTitle = (title || tr('未命名笔记')) + tr('（副本）');
        return api('/notes', { method: 'POST', body: {
          title: copyTitle, content: content, tags: note.tags
        } }).then(function (copy) {
          if (typeof copy?.id !== 'string' || !copy.id || copy.id === note.id || copy.deletedAt ||
              copy.version !== 1 || copy.content !== content || copy.title !== copyTitle.trim()) {
            throw new Error(tr('服务器响应格式无效'));
          }
          clearSavedDraft(note, title, content);
          closeForm();
          if (state.note === note && $('docTitle').value === title && $('docBody').value === content) {
            state.selectedId = copy.id;
            state.note = copy;
            renderEditor();
          }
          return refreshAll({ keepSelection: true });
        });
      }
    });
  }

  function performSave() {
    clearSaveTimers();
    var n = state.note;
    if (saveOwner !== (n && n.id) || state.savePhase !== 'retrying') resetSavePhase(n);
    clearTimeout(retrySaveTimer);
    retrySaveTimer = null;
    if (!n || n.deletedAt) return Promise.resolve();
    var title = $('docTitle').value;
    var content = $('docBody').value;
    if (title === n.title && content === n.content) {
      clearSavedDraft(n, title, content);
      resetSavePhase(n);
      $('saveState').textContent = tr('已保存');
      showDraftDownload(false);
      writes.pluginSource = null;
      return Promise.resolve();
    }
    persistDraft();

    state.lastLocalEdit = Date.now();
    state.savePhase = 'saving';
    $('saveState').textContent = tr('保存中…');

    var pluginEdit = writes.pluginSource;
    if (pluginEdit && pluginEdit.noteId !== n.id) return Promise.reject(new Error('插件编辑所属笔记已变化，请先处理保存冲突'));
    var pluginSource = pluginEdit && pluginEdit.pluginId;
    const path = '/notes/' + encodeURIComponent(n.id);
    const expectedVersion = pluginEdit ? pluginEdit.expectedVersion : n.version;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      state.savePhase = 'failed';
      $('saveState').textContent = tr('保存失败');
      showDraftDownload(true);
      return Promise.reject(new Error(tr('服务器响应格式无效')));
    }
    const retry = saveAttempts > 0 && !pluginSource;
    var operation = pluginSource
      ? pluginRequest(pluginSource, path, 'PATCH', { title: title, content: content, expectedVersion: pluginEdit.expectedVersion })
      : api(path, { method: 'PATCH', body: { title, content, expectedVersion } });
    return operation
      .catch(async function (err) {
        if (!retry || err.status !== 409 || disposed || state.note !== n) throw err;
        const remote = await api(path).catch(() => null);
        if (!remote || remote.id !== n.id || remote.deletedAt || remote.version !== expectedVersion + 1 ||
            remote.title !== title || remote.content !== content) throw err;
        return remote;
      })
      .then(function (updated) {
        const unchanged = updated?.version === expectedVersion && updated.title === n.title && updated.content === n.content;
        if (updated?.id !== n.id || updated.deletedAt || updated.content !== content ||
            typeof updated.title !== 'string' || (title.trim() && updated.title !== title.trim()) ||
            (!unchanged && updated.version !== expectedVersion + 1)) {
          throw new Error(tr('服务器响应格式无效'));
        }
        clearSavedDraft(n, title, content, updated);
        if (writes.pluginSource === pluginEdit) writes.pluginSource = null;
        if (!state.note || state.note.id !== n.id || state.note.version > updated.version) return;
        showDraftDownload(false);
        state.note = updated;
        n.title = updated.title;
        n.content = updated.content;
        n.updatedAt = updated.updatedAt;
        n.version = updated.version;
        n.excerpt = updated.excerpt;
        n.tags = updated.tags;
        n.notebook = updated.notebook;
        $('crumbTitle').textContent = updated.title;
        if ($('docTitle').value === title) $('docTitle').value = updated.title;
        resetSavePhase(updated);
        if (hasUnsaved()) {
          state.savePhase = 'dirty';
          persistDraft();
          $('saveState').textContent = tr('未保存…');
        } else $('saveState').textContent = tr('已保存 · ') + dateLabel(updated.updatedAt);
        updateWordCount();
        pluginEvent('note:change', { note: updated, source: updated.source, pluginId: pluginSource || undefined });
        // patch the row in place instead of a full reload
        var idx = state.notes.findIndex(function (x) { return x.id === updated.id; });
        if (idx >= 0) { state.notes[idx] = Object.assign({}, state.notes[idx], {
          title: updated.title, excerpt: updated.excerpt, updatedAt: updated.updatedAt, tags: updated.tags, notebook: updated.notebook,
          version: updated.version
        }); }
        renderList();
      })
      .catch(function (err) {
        if (!state.note || state.note.id !== n.id) throw err;
        clearSaveTimers();
        var transient = err.networkFailure && err.name === 'TypeError' || [502, 503, 504].includes(err.status) ||
          (err.status === 500 && !err.code);
        if (!disposed && !pluginSource && transient && saveAttempts < 5 && state.note === n && hasUnsaved()) {
          var seconds = Math.pow(2, saveAttempts++);
          state.savePhase = 'retrying';
          $('saveState').textContent = fmt('保存失败，{0} 秒后重试', seconds);
          retrySaveTimer = setTimeout(function () {
            retrySaveTimer = null;
            if (state.note && state.note.id === n.id && state.savePhase === 'retrying') return runAutosave();
          }, seconds * 1000);
          err.saveReported = true;
          throw err;
        }
        state.savePhase = err.status === 409 ? 'conflict' : 'failed';
        $('saveState').textContent = tr('保存失败');
        showDraftDownload(true);
        if (!pluginSource && err.status === 409 && state.note === n) offerDraftCopy(n);
        else toast(tr('保存失败：') + err.message);
        err.saveReported = true;
        throw err;
      });
  }

  function disposeAutosave() {
    disposed = true;
    clearSaveTimers();
    clearTimeout(retrySaveTimer);
    retrySaveTimer = null;
  }

  return { scheduleSave, performSave, disposeAutosave };
}
