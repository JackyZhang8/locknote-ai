export function createEditorControls({
  state, $, window, tr, toast, applyMode, autosize, queueEditorScrollbarSync, syncEditorScrollbar,
  updateWordCount, scheduleSave, pluginEvent, currentPluginNote, pluginContextMenu
}) {
  function insertMarkdown(kind) {
    if (!state.note || state.note.deletedAt) { toast(tr('请先选择一篇笔记')); return; }
    if (state.preview) { state.preview = false; applyMode(); }
    var ta = $('docBody');
    var start = ta.selectionStart, end = ta.selectionEnd;
    var value = ta.value;
    var selected = value.slice(start, end);
    var before = value.slice(0, start), after = value.slice(end);
    var text = '';

    switch (kind) {
      case 'h2': text = '## ' + (selected || tr('新的小标题')) + '\n'; break;
      case 'bold': text = '**' + (selected || tr('重点内容')) + '**'; break;
      case 'italic': text = '*' + (selected || tr('强调')) + '*'; break;
      case 'ul': text = '- ' + (selected || tr('要点')) + '\n'; break;
      case 'ol': text = '1. ' + (selected || tr('步骤')) + '\n'; break;
      case 'quote': text = '> ' + (selected || tr('值得记住的一句话')) + '\n'; break;
      case 'code': text = '```\n' + (selected || '// code') + '\n```\n'; break;
      case 'link': text = '[' + (selected || tr('链接文字')) + '](https://)'; break;
      case 'table': text = tr('| 列一 | 列二 |\n| --- | --- |\n| 内容 | 内容 |\n'); break;
      case 'hr': text = '\n---\n'; break;
      default: return;
    }
    ta.value = before + text + after;
    ta.focus();
    ta.selectionStart = ta.selectionEnd = before.length + text.length;
    bodyChanged();
  }

  function bodyChanged() {
    autosize($('docBody'));
    queueEditorScrollbarSync();
    updateWordCount();
    scheduleSave();
    pluginEvent('editor:change', currentPluginNote());
  }

  function handleEditorKey(event) {
    if (event.key !== 'Tab' || event.isComposing || !state.note || state.note.deletedAt || event.target.readOnly) return;
    event.preventDefault();
    const body = event.target;
    const start = body.selectionStart;
    body.value = body.value.slice(0, start) + '  ' + body.value.slice(body.selectionEnd);
    body.selectionStart = body.selectionEnd = start + 2;
    bodyChanged();
  }

  function bindEditorControls() {
    var scroller = $('document');
    var bar = $('editorScrollbar');
    var thumb = $('editorScrollThumb');

    scroller.addEventListener('scroll', syncEditorScrollbar, { passive: true });
    if (window.ResizeObserver) {
      var observer = new window.ResizeObserver(syncEditorScrollbar);
      observer.observe(scroller);
      observer.observe($('doc'));
    }

    bar.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      var maxScroll = scroller.scrollHeight - scroller.clientHeight;
      if (maxScroll <= 0) return;
      e.preventDefault();

      var rect = bar.getBoundingClientRect();
      var thumbHeight = thumb.offsetHeight;
      var range = Math.max(1, rect.height - thumbHeight);
      if (e.target !== thumb) {
        var y = e.clientY - rect.top - thumbHeight / 2;
        scroller.scrollTop = Math.max(0, Math.min(1, y / range)) * maxScroll;
      }

      var startY = e.clientY;
      var startScroll = scroller.scrollTop;
      try { bar.setPointerCapture(e.pointerId); } catch (_) {}

      function onMove(moveEvent) {
        scroller.scrollTop = startScroll + (moveEvent.clientY - startY) / range * maxScroll;
      }
      function onEnd(endEvent) {
        bar.removeEventListener('pointermove', onMove);
        bar.removeEventListener('pointerup', onEnd);
        bar.removeEventListener('pointercancel', onEnd);
        try { bar.releasePointerCapture(endEvent.pointerId); } catch (_) {}
      }
      bar.addEventListener('pointermove', onMove);
      bar.addEventListener('pointerup', onEnd);
      bar.addEventListener('pointercancel', onEnd);
    });

    queueEditorScrollbarSync();

    $('docTitle').addEventListener('input', function () {
      autosize($('docTitle'));
      queueEditorScrollbarSync();
      scheduleSave();
    });
    $('docBody').addEventListener('input', bodyChanged);
    $('docBody').addEventListener('select', function () { pluginEvent('editor:selection', currentPluginNote()); });
    $('docBody').addEventListener('contextmenu', function (event) {
      if (!window.LNPluginHasMenus || !window.LNPluginHasMenus('editor')) return;
      event.preventDefault();
      pluginContextMenu('editor', currentPluginNote(), event.clientX, event.clientY);
    });
    $('docBody').addEventListener('keydown', handleEditorKey);

    $('editMode').addEventListener('click', function () { state.preview = false; applyMode(); updateWordCount(); });
    $('previewMode').addEventListener('click', function () { state.preview = true; applyMode(); updateWordCount(); });
    return () => observer?.disconnect();
  }

  return { insertMarkdown, handleEditorKey, bindEditorControls };
}
