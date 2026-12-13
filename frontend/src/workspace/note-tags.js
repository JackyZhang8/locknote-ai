export function createNoteTags({
  state, $, tr, esc, window, document, api, flushSave, renderList, loadMeta, reportActionError
}) {
  var savingNoteTags = false;

  function closeTagPicker() {
    $('noteTagPicker').classList.add('hidden');
    $('addNoteTag').setAttribute('aria-expanded', 'false');
  }

  function renderNoteTags() {
    var note = state.note;
    if (!note) return;
    var readOnly = !!note.deletedAt;
    $('noteTagControl').classList.toggle('hidden', readOnly);
    if (readOnly) closeTagPicker();
    $('addNoteTag').disabled = savingNoteTags;
    window.LNReactUI.renderRegion($('docTags'), (note.tags || []).map(function (name) {
      return '<span class="tag"># ' + esc(name) + (readOnly ? '' :
        '<button type="button" data-remove-note-tag="' + esc(name) + '" aria-label="' + esc(tr('移除标签') + ' ' + name) + '"' +
        (savingNoteTags ? ' disabled' : '') + '>×</button>') + '</span>';
    }).join(''));
    renderTagOptions();
  }

  function renderTagOptions() {
    var query = $('noteTagSearch').value.trim();
    var selected = state.note && state.note.tags || [];
    var names = state.tags.map(function (tag) { return tag.name; });
    selected.forEach(function (name) { if (names.indexOf(name) < 0) names.push(name); });
    var filtered = names.filter(function (name) { return name.toLowerCase().indexOf(query.toLowerCase()) >= 0; });
    var exact = names.some(function (name) { return name.toLowerCase() === query.toLowerCase(); });
    var options = filtered.map(function (name) {
      var checked = selected.indexOf(name) >= 0;
      return '<button type="button" data-toggle-note-tag="' + esc(name) + '" aria-pressed="' + checked + '"' +
        (savingNoteTags ? ' disabled' : '') + '><span># ' + esc(name) + '</span><span aria-hidden="true">' + (checked ? '✓' : '+') + '</span></button>';
    });
    if (query && !exact) options.push('<button type="button" data-toggle-note-tag="' + esc(query) + '"' +
      (savingNoteTags ? ' disabled' : '') + '>' + esc(tr('创建标签：') + query) + '</button>');
    window.LNReactUI.renderRegion($('noteTagOptions'), options.join('') || '<span class="note-tag-hint">' + esc(tr('暂无标签，输入名称即可创建。')) + '</span>');
  }

  function toggleNoteTag(name) {
    var note = state.note;
    if (!note || note.deletedAt || savingNoteTags) return;
    name = name.trim();
    if (!name || name.length > 80) return;
    var tags = (note.tags || []).slice();
    var index = tags.indexOf(name);
    if (index < 0) tags.push(name);
    else tags.splice(index, 1);
    savingNoteTags = true;
    renderNoteTags();
    // Flush pending text before changing metadata; never replace the editor DOM.
    return flushSave().then(function () {
      return api('/notes/' + note.id, { method: 'PATCH', body: { tags: tags, expectedVersion: note.version } });
    }).then(function (updated) {
      if (state.note && state.note.id === note.id && state.note.version < updated.version) {
        state.note.tags = updated.tags;
        state.note.updatedAt = updated.updatedAt;
        state.note.version = updated.version;
      }
      var row = state.notes.find(function (item) { return item.id === note.id; });
      if (row && row.version <= updated.version) {
        row.tags = updated.tags;
        row.version = updated.version;
      }
      $('noteTagSearch').value = '';
      renderList();
      return loadMeta();
    }).catch(reportActionError).finally(function () {
      savingNoteTags = false;
      renderNoteTags();
    });
  }

  function bindNoteTags(signal) {
    $('addNoteTag').addEventListener('click', function () {
      var open = $('noteTagPicker').classList.contains('hidden');
      $('noteTagPicker').classList.toggle('hidden', !open);
      $('addNoteTag').setAttribute('aria-expanded', String(open));
      if (open) { $('noteTagSearch').value = ''; renderTagOptions(); $('noteTagSearch').focus(); }
    });
    $('noteTagSearch').addEventListener('input', renderTagOptions);
    $('noteTagSearch').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        var name = event.target.value.trim();
        var existing = state.tags.find(function (tag) { return tag.name.toLowerCase() === name.toLowerCase(); });
        if (name) toggleNoteTag(existing ? existing.name : name);
      }
    });
    $('noteTagOptions').addEventListener('click', function (event) {
      var button = event.target.closest('[data-toggle-note-tag]');
      if (button) toggleNoteTag(button.dataset.toggleNoteTag);
    });
    $('docTags').addEventListener('click', function (event) {
      var button = event.target.closest('[data-remove-note-tag]');
      if (button) toggleNoteTag(button.dataset.removeNoteTag);
    });
    document.addEventListener('click', function (event) {
      if (!event.target.closest('#noteTagControl')) closeTagPicker();
    }, { signal });
  }

  return { renderNoteTags, closeTagPicker, bindNoteTags };
}
