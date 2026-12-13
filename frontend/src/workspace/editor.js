export function exceedsPreviewLimit(content, limit) {
  if (content.length > limit) return true;
  if (content.length * 3 <= limit) return false;
  let bytes = 0;
  for (let index = 0; index < content.length; index++) {
    const point = content.codePointAt(index);
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
    if (bytes > limit) return true;
    if (point >= 65536) index++;
  }
  return false;
}

export function createEditor({
  state, $, tr, icon, esc, md, scopeLabel, dateLabel, renderNoteTags, pluginEvent, currentPluginNote
}) {
  function renderEditor() {
    showDraftDownload(false);
    var n = state.note;
    var has = !!n && n.id === state.selectedId;
    $('doc').classList.toggle('hidden', !has);
    $('editorEmpty').classList.toggle('hidden', has);
    $('formatbar').style.visibility = has ? 'visible' : 'hidden';
    $('pinNote').classList.toggle('on', !!(has && n.pinned));
    var deleteLabel = has && n.deletedAt ? tr('彻底删除') : tr('移到回收站');
    $('deleteNote').title = deleteLabel;
    $('deleteNote').setAttribute('aria-label', deleteLabel);
    $('deleteNote').setAttribute('data-i18n-title', has && n.deletedAt ? '彻底删除' : '移到回收站');
    $('deleteNote').setAttribute('data-i18n-aria', has && n.deletedAt ? '彻底删除' : '移到回收站');

    if (!has) {
      $('crumbTitle').textContent = '';
      $('crumb').textContent = scopeLabel();
      $('wordCount').textContent = '';
      $('docId').textContent = '';
      $('saveState').textContent = '';
      $('editorScrollbar').classList.add('hidden');
      $('document').scrollTop = 0;
      pluginEvent('note:selection', null);
      return;
    }

    $('docTitle').value = n.title || '';
    $('docBody').value = n.content || '';
    $('crumb').textContent = n.notebook || tr('未分类');
    $('crumbTitle').textContent = n.title || tr('未命名笔记');
    $('docNotebook').textContent = n.notebook || tr('未分类');
    $('docDate').textContent = dateLabel(n.updatedAt) + tr(' 编辑');
    $('docId').textContent = n.id;

    renderNoteTags();

    var isAI = n.source !== 'web' && !(n.source || '').startsWith('plugin:');
    $('docAi').classList.toggle('hidden', !isAI || state.prefs.showAiBadge === 'false');
    if (isAI) {
      window.LNReactUI.renderRegion($('docAi'), icon('sparkles') + 'AI' + (n.author ? ' · ' + esc(n.author) : ''));
    }

    var readOnly = !!n.deletedAt;
    $('docTitle').readOnly = readOnly;
    $('docBody').readOnly = readOnly;

    applyMode();
    autosize($('docTitle'));
    updateWordCount();
    $('saveState').textContent = readOnly ? tr('回收站内只读') : (state.note ? tr('已保存 · ') + dateLabel(n.updatedAt) : '');
    pluginEvent('note:selection', currentPluginNote());
  }

  function renderPreview(content) {
    if (exceedsPreviewLimit(content, 1 << 20)) {
      window.LNReactUI.renderRegion($('preview'), '<pre>' + esc(content) + '</pre>');
      return;
    }
    window.LNReactUI.renderRegion($('preview'), md.render(content));
    window.LNDiagrams.render($('preview'));
  }

  function applyMode() {
    var preview = state.preview;
    $('editMode').classList.toggle('active', !preview);
    $('previewMode').classList.toggle('active', preview);
    $('docBody').classList.toggle('hidden', preview);
    $('preview').classList.toggle('hidden', !preview);
    $('formatbar').classList.toggle('previewing', preview);
    if (preview && state.note) {
      renderPreview($('docBody').value);
    } else {
      // 从预览切回编辑时，输入框刚恢复可见，需要按真实宽度重新计算高度。
      autosize($('docBody'));
    }
    queueEditorScrollbarSync();
  }

  function autosize(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.max(el.scrollHeight, el.classList.contains('doctitle') ? 40 : 300) + 'px';
  }

  var editorScrollFrame = 0;

  function syncEditorScrollbar() {
    var scroller = $('document');
    var bar = $('editorScrollbar');
    var thumb = $('editorScrollThumb');
    if (!scroller || !bar || !thumb) return;

    var maxScroll = scroller.scrollHeight - scroller.clientHeight;
    if (maxScroll <= 1) {
      bar.classList.add('hidden');
      return;
    }

    bar.classList.remove('hidden');
    var trackHeight = bar.clientHeight;
    if (!trackHeight) return;

    var thumbHeight = Math.max(32, Math.round(trackHeight * scroller.clientHeight / scroller.scrollHeight));
    var range = Math.max(0, trackHeight - thumbHeight);
    var offset = range ? Math.round(range * scroller.scrollTop / maxScroll) : 0;
    thumb.style.height = thumbHeight + 'px';
    thumb.style.transform = 'translateY(' + offset + 'px)';
  }

  function queueEditorScrollbarSync() {
    if (editorScrollFrame) return;
    editorScrollFrame = window.requestAnimationFrame(function () {
      editorScrollFrame = 0;
      syncEditorScrollbar();
    });
  }

  function updateWordCount() {
    const text = state.note ? $('docBody').value : '';
    let chars = text.length;
    const whitespace = /\s/;
    for (let index = text.search(whitespace); index >= 0 && index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code === 32 || (code >= 9 && code <= 13) || code === 0xfeff ||
          (code >= 0xa0 && code <= 0x3000 && whitespace.test(text[index]))) chars--;
    }
    var mode = state.scope === 'trash' ? tr('回收站内只读') : state.preview ? tr('阅读模式') : tr('编辑模式');
    $('wordCount').textContent = chars + tr(' 字 · ') + mode;
  }

  var draftDownload;
  function downloadEditorDraft() {
    var title = $('docTitle').value;
    var content = (title ? '# ' + title + '\n\n' : '') + $('docBody').value;
    var url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
    var link = document.createElement('a');
    link.href = url;
    link.download = 'locknote-draft-' + Date.now() + '.md';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  }

  function bindDraftDownload() {
    draftDownload = document.createElement('button');
    draftDownload.className = 'ghost-btn';
    draftDownload.dataset.i18n = '导出当前草稿';
    draftDownload.textContent = tr('导出当前草稿');
    draftDownload.hidden = true;
    draftDownload.onclick = downloadEditorDraft;
    $('saveState').after(draftDownload);
  }

  function showDraftDownload(visible) {
    if (draftDownload) draftDownload.hidden = !visible;
  }

  return { renderEditor, renderPreview, applyMode, autosize, syncEditorScrollbar, queueEditorScrollbarSync, updateWordCount, bindDraftDownload, showDraftDownload };
}
