export function createDrafts({
  state, writes, $, tr, api, toast, hasUnsaved, handleChange, window, showDraftDownload
}) {
  var draftSession = window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : Date.now() + '-' + Math.random();
  var draftWarning = false;
  function draftPrefix() {
    return state.system && state.system.dbPath ? 'locknote.draft.v1:' + encodeURIComponent(state.system.dbPath) + ':' : '';
  }
  function draftKey(note) { return draftPrefix() + draftSession + ':' + note.id; }
  function warnDraftStorage() {
    if (!draftWarning) toast(tr('无法写入或读取本地恢复草稿，请及时保存或导出正文。'));
    draftWarning = true;
  }
  function persistDraft() {
    var note = state.note;
    if (!note || note.deletedAt) return;
    if (!draftPrefix()) {
      if (hasUnsaved()) showDraftDownload?.(true);
      return;
    }
    try {
      var key = draftKey(note);
      if (!hasUnsaved() && !writes.saving && !writes.external) {
        window.localStorage.removeItem(key);
        return;
      }
      window.localStorage.setItem(key, JSON.stringify({
        noteId: note.id, baseVersion: note.version, title: $('docTitle').value,
        content: $('docBody').value, updatedAt: Date.now(), plugin: !!writes.pluginSource
      }));
      if (draftWarning && !['failed', 'conflict'].includes(state.savePhase)) showDraftDownload?.(false);
      draftWarning = false;
    } catch (err) {
      showDraftDownload?.(true);
      warnDraftStorage();
    }
  }
  function reclaimDuplicates(saved) {
    const storage = window.localStorage;
    const cutoff = Date.now() - 30 * 86400000;
    const candidates = [];
    for (let index = 0; index < storage.length && candidates.length < 32; index++) {
      const key = storage.key(index);
      if (!key || !belongsToLibrary(key, saved.id)) continue;
      const raw = storage.getItem(key);
      let draft;
      try { draft = JSON.parse(raw); } catch { continue; }
      if (draft?.noteId !== saved.id || draft.plugin || draft.title !== saved.title || draft.content !== saved.content ||
          !Number.isSafeInteger(draft.baseVersion) || draft.baseVersion < 1 || draft.baseVersion >= saved.version ||
          !Number.isSafeInteger(draft.updatedAt) || draft.updatedAt <= 0 || draft.updatedAt > cutoff) continue;
      candidates.push({key, raw});
    }
    for (const {key, raw} of candidates) {
      if (storage.getItem(key) === raw) storage.removeItem(key);
    }
  }
  function clearSavedDraft(note, title, content, saved = null) {
    if (!draftPrefix()) return;
    try {
      var key = draftKey(note);
      var draft = JSON.parse(window.localStorage.getItem(key) || 'null');
      if (draft && draft.title === title && draft.content === content) window.localStorage.removeItem(key);
      if (saved && saved.id === note.id && !saved.deletedAt && saved.content === content &&
          Number.isSafeInteger(saved.version)) reclaimDuplicates(saved);
    } catch (err) { warnDraftStorage(); }
  }
  function belongsToLibrary(key, noteId) {
    const prefix = draftPrefix();
    if (!prefix || !key.startsWith(prefix) || !noteId) return false;
    const suffix = key.slice(prefix.length);
    const separator = suffix.indexOf(':');
    return separator > 0 && suffix.slice(0, separator) !== draftSession && suffix.slice(separator + 1) === noteId;
  }
  function recoveryDrafts() {
    var prefix = draftPrefix(), drafts = [];
    if (!prefix) return drafts;
    try {
      var storage = window.localStorage;
      for (var index = 0; index < storage.length; index++) {
        var key = storage.key(index);
        if (!key || !key.startsWith(prefix) || key.startsWith(prefix + draftSession + ':')) continue;
        var raw = storage.getItem(key), draft;
        try { draft = JSON.parse(raw); } catch (err) { continue; }
        if (!draft || !belongsToLibrary(key, draft.noteId) || typeof draft.title !== 'string' ||
            typeof draft.content !== 'string' || !Number.isSafeInteger(draft.baseVersion) || draft.baseVersion < 1) continue;
        drafts.push(Object.assign({}, draft, { key: key, raw: raw }));
      }
    } catch (err) { warnDraftStorage(); }
    return drafts.sort(function (left, right) { return right.updatedAt - left.updatedAt; });
  }
  async function recoverDraft(draft, action) {
    var storage = window.localStorage;
    if (!belongsToLibrary(draft.key, draft.noteId) || storage.getItem(draft.key) !== draft.raw) {
      throw new Error(tr('草稿已变化，请重新打开恢复窗口。'));
    }
    var saved;
    let title = draft.title;
    if (action === 'restore') {
      if (draft.plugin || writes.saving || writes.external || hasUnsaved()) throw new Error(tr('请先另存为副本'));
      saved = await api('/notes/' + encodeURIComponent(draft.noteId) + '?checkpoint=true', {
        method: 'PATCH', body: { expectedVersion: draft.baseVersion, title: draft.title, content: draft.content }
      });
    } else if (action === 'copy') {
      title = (draft.title || tr('未命名笔记')) + tr('（副本）');
      saved = await api('/notes', { method: 'POST', body: {
        title, content: draft.content
      } });
    } else if (action !== 'discard') return;
    if (action !== 'discard' && (typeof saved?.id !== 'string' || !saved.id ||
        saved.deletedAt || saved.content !== draft.content || typeof saved.title !== 'string' ||
        (title.trim() && saved.title !== title.trim()) ||
        (action === 'restore' ? saved.id !== draft.noteId || ![draft.baseVersion, draft.baseVersion + 1].includes(saved.version)
          : saved.id === draft.noteId || saved.version !== 1))) {
      throw new Error(tr('服务器响应格式无效'));
    }
    if (storage.getItem(draft.key) === draft.raw) storage.removeItem(draft.key);
    return saved;
  }

  function showRecovery(automatic) {
    var drafts = recoveryDrafts();
    if (!drafts.length) {
      if (!automatic) toast(tr('没有待恢复的草稿'));
      return;
    }
    var dialog = document.createElement('dialog');
    dialog.className = 'draft-recovery';
    dialog.setAttribute('aria-label', tr('恢复草稿'));
    function add(tag, text) {
      var node = document.createElement(tag);
      node.textContent = tr(text);
      dialog.appendChild(node);
      return node;
    }
    add('h2', '恢复草稿');
    var picker = add('select', '');
    picker.setAttribute('aria-label', tr('恢复草稿'));
    drafts.forEach(function (draft, index) {
      picker.add(new Option((draft.title || tr('未命名笔记')) + ' · ' + new Date(draft.updatedAt).toLocaleString(), String(index)));
    });
    var hint = add('p', '');
    hint.setAttribute('role', 'status');
    var panes = add('div', '');
    function pane(label) {
      var field = document.createElement('label');
      field.textContent = tr(label);
      var area = document.createElement('textarea');
      area.readOnly = true;
      field.appendChild(area);
      panes.appendChild(field);
      return area;
    }
    var original = pane('当前版本'), local = pane('本地草稿');
    var cancel = add('button', '稍后处理'), discard = add('button', '放弃草稿');
    var copy = add('button', '另存为副本'), restore = add('button', '恢复原笔记');
    restore.className = 'primary';
    var busy = false, request = 0;
    function preview() {
      var token = ++request, draft = drafts[picker.selectedIndex];
      restore.disabled = true;
      original.value = '';
      local.value = draft.title + '\n\n' + draft.content;
      hint.textContent = tr('正在读取原笔记…');
      api('/notes/' + encodeURIComponent(draft.noteId)).then(function (note) {
        if (token !== request || busy) return;
        original.value = note.title + '\n\n' + note.content;
        restore.disabled = !!draft.plugin || !!note.deletedAt || note.version !== draft.baseVersion;
        hint.textContent = tr(restore.disabled ? '原文已变化或不可写，请另存为副本。' : '请对比内容，确认后再恢复。');
      }).catch(function () {
        if (token === request && !busy) hint.textContent = tr('无法读取原笔记，可另存为副本。');
      });
    }
    async function apply(action) {
      if (busy) return;
      var draft = drafts[picker.selectedIndex];
      if (action === 'discard' && !window.confirm(tr('确定放弃这份草稿？'))) return;
      busy = true;
      picker.disabled = cancel.disabled = discard.disabled = copy.disabled = restore.disabled = true;
      try {
        var saved = await recoverDraft(draft, action);
        dialog.close();
        if (saved) {
          toast(tr('草稿已保存'));
          handleChange({type:'note.updated',noteId:saved.id,source:'web'});
        }
        showRecovery(true);
      } catch (err) {
        busy = false;
        picker.disabled = cancel.disabled = discard.disabled = copy.disabled = false;
        hint.textContent = err.message;
      }
    }
    picker.onchange = preview;
    cancel.onclick = function () { dialog.close(); };
    discard.onclick = function () { apply('discard'); };
    copy.onclick = function () { apply('copy'); };
    restore.onclick = function () { apply('restore'); };
    dialog.oncancel = function (event) { if (busy) event.preventDefault(); };
    dialog.onclose = function () { dialog.remove(); };
    dialog.onkeydown = function (event) { event.stopPropagation(); };
    document.body.appendChild(dialog);
    dialog.showModal();
    preview();
  }

  return { persistDraft, clearSavedDraft, recoveryDrafts, recoverDraft, showRecovery };
}
