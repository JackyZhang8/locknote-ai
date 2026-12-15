export function createPluginHost({
  state, writes, $, window, document, tr, toast, hasUnsaved, flushSave, runExternalWrite, scheduleSave,
  renderEditor, refreshAll, applyMode, autosize, updateWordCount, closeSettings, selectNote,
  openForm, closeForm, closeCtxMenu
}) {
  var recentPluginChanges = new Map();
  const echoLifetime = 60000;
  function pluginEvent(name, payload) {
    if (name === 'note:change' && payload) {
      var noteId = payload.noteId || (payload.note && payload.note.id);
      var version = payload.version || (payload.note && payload.note.version);
      if (noteId && Number.isInteger(version)) {
        var key = JSON.stringify([noteId, version, payload.type || 'note.updated', payload.source || '']);
        const now = Date.now();
        const age = now - recentPluginChanges.get(key);
        if (age >= 0 && age < echoLifetime) return;
        recentPluginChanges.delete(key);
        recentPluginChanges.set(key, now);
        if (recentPluginChanges.size > 512) recentPluginChanges.delete(recentPluginChanges.keys().next().value);
      }
    }
    if (window.dispatchEvent && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('locknote:plugin-event', { detail: { name: name, payload: payload } }));
    }
  }
  function currentPluginNote() {
    if (!state.note || state.note.id !== state.selectedId) return null;
    return Object.assign({}, state.note, {
      title: $('docTitle').value, content: $('docBody').value,
      tags: (state.note.tags || []).slice(), unsaved: hasUnsaved()
    });
  }
  function pluginRequest(pluginId, path, method, body) {
    if (!window.LNPluginTransport) return Promise.reject(new Error('插件仅在桌面应用中可用'));
    return window.LNPluginTransport.request(pluginId, path, method || 'GET', body);
  }
  function pluginContextMenu(kind, payload, x, y) {
    if (window.dispatchEvent && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('locknote:plugin-context', {
        detail: { context: kind, payload: payload, x: x, y: y }
      }));
    }
  }
  function pluginMenuAction(kind, payload, x, y) {
    if (!window.LNPluginHasMenus || !window.LNPluginHasMenus(kind)) return null;
    return { label: tr('插件操作'), icon: 'sparkles', action: function () {
      closeCtxMenu(); setTimeout(function () { pluginContextMenu(kind, payload, x, y); }, 0);
    } };
  }
  async function pluginEditSelection(text, pluginId, insert) {
    if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) throw new Error('插件插入内容过大或格式无效');
    if (!state.note || state.note.deletedAt) throw new Error('请先打开可编辑的笔记');
    var id = state.note.id;
    await flushSave();
    if (!state.note || state.note.id !== id) throw new Error('笔记已切换，请重试');
    var ta = $('docBody');
    state.preview = false; applyMode(); ta.focus();
    if (insert) ta.selectionEnd = ta.selectionStart;
    writes.pluginSource = { pluginId: pluginId, noteId: id, expectedVersion: state.note.version };
    var inserted = false;
    if (document.execCommand) inserted = document.execCommand('insertText', false, text);
    if (!inserted) {
      ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    autosize(ta); updateWordCount();
    await flushSave();
    pluginEvent('editor:change', currentPluginNote());
  }

  const host = {
    notes: {
      current: async function () { return currentPluginNote(); },
      list: async function (query, pluginId) {
        var params = new URLSearchParams();
        Object.keys(query || {}).forEach(function (key) { params.set(key, String(query[key])); });
        return pluginRequest(pluginId, '/notes?' + params.toString());
      },
      get: function (id, pluginId) { return pluginRequest(pluginId, '/notes/' + encodeURIComponent(id)); },
      create: async function (input, pluginId) {
        var note = await pluginRequest(pluginId, '/notes', 'POST', input);
        try { await refreshAll({ keepSelection: true }); } catch (error) { toast(tr('笔记已保存，列表刷新失败，请重新选择笔记')); }
        pluginEvent('note:change', { type: 'note.created', note: note, source: 'plugin:' + pluginId, pluginId: pluginId });
        return note;
      },
      update: async function (id, patch, pluginId) {
        if (state.note && state.note.id === id && (hasUnsaved() || writes.saving)) {
          throw new Error('当前笔记有未保存编辑，请先保存后重试 / unsaved editor changes');
        }
        if (!patch || !Number.isInteger(patch.expectedVersion) || patch.expectedVersion < 1) {
          throw new Error('更新笔记必须提供读取时的 expectedVersion');
        }
        if (state.note && state.note.id === id && state.note.deletedAt) throw new Error('回收站笔记为只读');
        const current = state.note?.id === id;
        const previous = current ? currentPluginNote() : null;
        async function updateNote() {
          const updated = await pluginRequest(pluginId, '/notes/' + encodeURIComponent(id), 'PATCH', patch);
          if (state.note?.id !== id || state.selectedId !== id || state.note.version > updated.version) return updated;
          const changed = previous && ($('docTitle').value !== previous.title || $('docBody').value !== previous.content);
          if (changed || hasUnsaved() || writes.saving || (!current && writes.external)) {
            scheduleSave();
            toast(tr('插件已更新笔记，保留你正在编辑的内容'));
          } else {
            state.note = updated;
            try { renderEditor(); } catch (error) { toast(tr('笔记已保存，界面刷新失败，请重新选择笔记')); }
          }
          return updated;
        }
        const note = await (current ? runExternalWrite(updateNote) : updateNote());
        try { await refreshAll({ keepSelection: true }); } catch (error) { toast(tr('笔记已保存，列表刷新失败，请重新选择笔记')); }
        pluginEvent('note:change', { note: note, source: 'plugin:' + pluginId, pluginId: pluginId });
        return note;
      }
    },
    editor: {
      getSelection: async function () {
        var ta = $('docBody');
        return { noteId: state.note ? state.note.id : null, start: ta.selectionStart || 0, end: ta.selectionEnd || 0,
          text: ta.value.slice(ta.selectionStart || 0, ta.selectionEnd || 0) };
      },
      replaceSelection: function (text, pluginId) { return pluginEditSelection(text, pluginId, false); },
      insertText: function (text, pluginId) { return pluginEditSelection(text, pluginId, true); }
    },
    workspace: {
      openNote: async function (id) {
        await flushSave();
        closeSettings();
        if (window.dispatchEvent && typeof Event !== 'undefined') window.dispatchEvent(new Event('locknote:plugin-show-note'));
        return selectNote(id);
      },
      revealLine: function (line) {
        if (!state.note) return;
        var ta = $('docBody');
        if (window.dispatchEvent && typeof Event !== 'undefined') window.dispatchEvent(new Event('locknote:plugin-show-note'));
        state.preview = false; applyMode();
        var lines = ta.value.split('\n');
        var index = Math.max(0, Math.min(lines.length - 1, Math.floor(line) - 1));
        var offset = lines.slice(0, index).reduce(function (sum, value) { return sum + value.length + 1; }, 0);
        ta.focus(); ta.setSelectionRange(offset, offset + (lines[index] || '').length);
        $('document').scrollTop = Math.max(0, index * parseFloat(getComputedStyle(ta).lineHeight || '24'));
      }
    },
    ui: {
      notify: function (message) { toast(String(message)); },
      confirm: function (message) {
        return new Promise(function (resolve) {
          openForm({ title: tr('插件确认'), hint: String(message), mode: 'confirm',
            onCancel: function () { resolve(false); },
            onSubmit: function () { resolve(true); closeForm(); }
          });
        });
      }
    }
  };

  return { host, pluginEvent, currentPluginNote, pluginRequest, pluginMenuAction, pluginContextMenu };
}
