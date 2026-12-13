import { DEFAULT_PREFS, createWorkspaceState, createListRequests } from './workspace/state.js';
import { createLibraryTransfers } from './workspace/library-transfers.js';
import { createMcpDrawer } from './workspace/mcp-drawer.js';
import { createContextMenu } from './workspace/context-menu.js';
import { createForms } from './workspace/forms.js';
import { createApi } from './workspace/api.js';
import { createPluginHost } from './workspace/plugin-host.js';
import { createHistory } from './workspace/history.js';
import { createWriteCoordinator } from './workspace/write-coordinator.js';
import { createLibraryActions } from './workspace/library-actions.js';
import { createNoteTags } from './workspace/note-tags.js';
import { createSidebar } from './workspace/sidebar.js';
import { createNoteActions } from './workspace/note-actions.js';
import { formatDateLabel } from './workspace/date-label.js';
import { createNavigation } from './workspace/navigation.js';
import { createSettings } from './workspace/settings.js';
import { createWorkspaceEvents } from './workspace/events.js';
import { createNoteList } from './workspace/note-list.js';
import { createDrafts } from './workspace/drafts.js';
import { createAutosave } from './workspace/autosave.js';
import { createEditor } from './workspace/editor.js';

/* Locknote MCP — workspace app */
export function startWorkspace() {
  window.LNStartup && window.LNStartup.mark('frontend.workspace.start');
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var icon = function (name) { return '<svg aria-hidden="true"><use href="#i-' + name + '"/></svg>'; };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var md = window.LNMarkdown;
  var i18n = window.LNI18N;
  var tr = i18n.tr;

  var LOAD_AHEAD = 260;
  // 侧栏同样分批渲染：几千个标签一次性塞进 DOM 会拖慢首屏并制造超长滚动区。
  var SIDEBAR_PAGE = 60;

  var clampChars = function (s, max) {
    var chars = Array.from(String(s == null ? '' : s));
    return chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join('');
  };

  // 带占位符的翻译，避免把句子拆成难以维护的碎片短语。
  var fmt = function (text) {
    var out = tr(text);
    for (var i = 1; i < arguments.length; i++) {
      out = out.split('{' + (i - 1) + '}').join(String(arguments[i]));
    }
    return out;
  };

  const state = createWorkspaceState(SIDEBAR_PAGE);
  const listRequests = createListRequests(state);
  const writes = { saving: null, history: null, pluginSource: null };
  const { flushSave, savedThen, reportActionError, runHistoryWrite } = createWriteCoordinator({
    writes, performSave: () => performSave(), hasUnsaved, toast: message => toast(message), tr
  });

  /* ------------------------------------------------------------------ api */

  const api = createApi({ fetch, tr });

  function toast(msg, opts) {
    var el = $('toast');
    var canUndo = opts && opts.undo;
    var markup = (opts && opts.ai ? '<span class="ai-mark">' + icon('sparkles') + '</span>' : '') + '<span>' + esc(msg) + '</span>';
    if (canUndo) markup += '<button type="button" data-toast-undo>' + esc(tr('撤销')) + '</button>';
    window.LNReactUI.renderRegion(el, markup);
    if (canUndo) {
      var undo = el.querySelector('[data-toast-undo]');
      undo.onclick = function () {
        undo.disabled = true;
        Promise.all(opts.undo.map(function (id) { return api('/notes/' + id + '/restore', { method: 'POST' }); })).then(function () { el.classList.remove('show'); return refreshAll({ keepSelection: true }); }).catch(function (err) { undo.disabled = false; toast(err.message); });
      };
    }
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, opts && opts.ms ? opts.ms : 2600);
  }

  /* ------------------------------------------------------------ progress */

  function bootStep(pct, label) {
    var overlay = $('bootOverlay');
    if (!overlay || overlay.classList.contains('done')) return;
    var value = Math.max(0, Math.min(100, Math.round(pct)));
    $('bootBar').style.width = value + '%';
    $('bootPct').textContent = value + '%';
    if (label) $('bootLabel').textContent = label;
  }

  function finishBoot() {
    var overlay = $('bootOverlay');
    if (!overlay || overlay.classList.contains('done')) return;
    bootStep(100, tr('就绪'));
    overlay.classList.add('done');
    setTimeout(function () {
      overlay.classList.add('hidden');
    }, 420);
  }

  const { openDrawer, closeDrawer, loadActivity, renderDrawerContent, clientSnippet, bindDrawer } = createMcpDrawer({
    state, $, window, api, tr, i18n, esc, dateLabel, toast
  });

  let { loadSettings, refreshLanguage, renderSettingsInfo, openSettings, closeSettings,
    settingsOpen, bindSettings } = createSettings({
    state, writes, $, tr, i18n, esc, DEFAULT_PREFS, api, toast, hasUnsaved, savedThen, closeDrawer,
    renderLibrary: () => renderLibrary(), renderEditor: () => renderEditor(), renderList: () => renderList(),
    loadSystem, loadActivity, copyText
  });
  const transfers = createLibraryTransfers({ $, tr, fmt, toast, refreshAll, renderSettingsInfo });

  /* --------------------------------------------------------------- format */

  function dateLabel(ts) {
    return formatDateLabel(ts, tr);
  }

  function scopeLabel() {
    var s = state.scope;
    if (s === 'all') return tr('全部笔记');
    if (s === 'pinned') return tr('置顶笔记');
    if (s === 'uncategorized') return tr('未分类');
    if (s === 'recent') return tr('最近编辑');
    if (s === 'ai') return tr('AI 写入');
    if (s === 'trash') return tr('回收站');
    if (s.indexOf('notebook:') === 0) {
      var nb = state.notebooks.filter(function (n) { return n.id === s.slice(9); })[0];
      return nb ? nb.name : tr('笔记本');
    }
    if (s.indexOf('tag:') === 0) return '#' + s.slice(4);
    return tr('笔记');
  }

  /* ---------------------------------------------------------------- load */

  function loadSystem() {
    return api('/system').then(function (sys) {
      state.system = sys;
      var pill = $('mcpStatus');
      if (sys && sys.mcpUrl) {
        pill.classList.remove('offline');
        $('mcpStatusText').textContent = tr('MCP 就绪 · ') + sys.tools.length + tr(' 个工具');
      } else {
        pill.classList.add('offline');
        $('mcpStatusText').textContent = tr('MCP 未连接');
      }
      $('footInfo').textContent = tr('本地明文存储 · ') + (sys.dbPath || '') + ' · ' + sys.tools.length + tr(' 个 MCP 工具');
      renderDrawerContent();
    }).catch(function () {
      $('mcpStatus').classList.add('offline');
      $('mcpStatusText').textContent = tr('MCP 未连接');
    });
  }

  function loadStats() {
    return api('/stats').then(function (st) {
      state.stats = st;
      renderLibrary();
    }).catch(function () {});
  }

  function loadMeta() {
    return Promise.all([api('/notebooks'), api('/tags')]).then(function (res) {
      state.notebooks = res[0].notebooks || [];
      state.tags = res[1].tags || [];
      renderLibrary();
    });
  }

  const { loadNotes, renderList, renderListWindow, bindNoteList } = createNoteList({
    state, listRequests, $, tr, fmt, icon, esc, clampChars, dateLabel, scopeLabel, LOAD_AHEAD,
    api, selectNote, window, document, toast: message => toast(message), renderEditor: () => renderEditor()
  });

  async function refreshAll(opts) {
    opts = opts || {};
    var boot = !!opts.boot;
    if (boot) bootStep(36, tr('正在加载分类与标签…'));
    var tasks = [
      loadMeta().then(function () { if (boot) bootStep(52, tr('分类与标签已就绪')); }),
      loadNotes(opts).then(function () { if (boot) bootStep(76, tr('笔记已加载')); })
    ];
    if (!boot) tasks.push(loadStats());
    await Promise.all(tasks);
  }

  /* ------------------------------------------------------------- library */

  let { renderLibrary, bindSidebar } = createSidebar({
    state, $, tr, fmt, icon, esc, clampChars, SIDEBAR_PAGE, LOAD_AHEAD, settingsOpen, window, document
  });

  /* -------------------------------------------------------------- editor */

  var selectionToken = 0;
  function selectNote(id, opts) {
    closeTagPicker();
    if (writes.saving || hasUnsaved()) return savedThen(function () { return selectNote(id, opts); });
    var token = ++selectionToken;
    discardSessionDraft(id);
    state.selectedId = id;
    state.preview = false;
    renderList();
    return api('/notes/' + encodeURIComponent(id)).then(function (note) {
      if (token !== selectionToken || state.selectedId !== id) return;
      if (writes.saving || hasUnsaved()) {
        return savedThen(function () { if (token === selectionToken) return selectNote(id, opts); });
      }
      state.note = note;
      // 默认视图可在设置里改：auto = AI 笔记/首屏用阅读，edit/preview 强制。
      var mode = state.prefs.editorMode || 'auto';
      if (mode === 'preview') state.preview = true;
      else if (mode === 'edit') state.preview = false;
      else state.preview = (opts && opts.read) || (note.source !== 'web' && !(note.source || '').startsWith('plugin:'));
      renderEditor();
      renderLibrary();
    }).catch(function (err) {
      if (token !== selectionToken || state.selectedId !== id) return;
      state.selectedId = state.note && state.note.id;
      renderList();
      toast(err.message);
      if (opts && opts.boot) throw err;
    });
  }

  let { openForm, closeForm, bindForms } = createForms({ $, tr, esc, window });
  const { showCtxMenu, closeCtxMenu, contextOpen, bindContextMenu } = createContextMenu({
    $, icon, esc, window, document
  });

  const { host, pluginEvent, currentPluginNote, pluginRequest, pluginMenuAction, pluginContextMenu } = createPluginHost({
    state, writes, $, window, document, tr, hasUnsaved, flushSave, selectNote, closeSettings,
    openForm, closeForm, closeCtxMenu, toast: message => toast(message),
    scheduleSave: () => scheduleSave(), renderEditor: () => renderEditor(), refreshAll: options => refreshAll(options),
    applyMode: () => applyMode(), autosize: element => autosize(element), updateWordCount: () => updateWordCount()
  });

  let { renderNoteTags, closeTagPicker, bindNoteTags } = createNoteTags({
    state, $, tr, esc, window, document, api, flushSave, renderList, loadMeta, reportActionError
  });

  let { renderEditor, renderPreview, applyMode, autosize, syncEditorScrollbar,
    queueEditorScrollbarSync, updateWordCount, bindDraftDownload, showDraftDownload } = createEditor({
    state, $, tr, icon, esc, md, scopeLabel, dateLabel, renderNoteTags, pluginEvent, currentPluginNote
  });

  /* ---------------------------------------------------------------- save */

  function hasUnsaved() {
    if (!state.note || state.note.deletedAt) return false;
    return state.note.title !== $('docTitle').value || state.note.content !== $('docBody').value;
  }

  const { persistDraft, clearSavedDraft, showRecovery } = createDrafts({
    state, writes, $, tr, api, hasUnsaved, window,
    toast: message => toast(message), handleChange: change => handleChange(change)
  });

  const { scheduleSave, performSave } = createAutosave({
    state, writes, $, tr, fmt, dateLabel, api, hasUnsaved, persistDraft, clearSavedDraft,
    flushSave, reportActionError, pluginRequest, pluginEvent, updateWordCount, showDraftDownload,
    toast: (...args) => toast(...args), openForm: options => openForm(options), closeForm: () => closeForm(),
    renderEditor: () => renderEditor(), refreshAll: options => refreshAll(options), renderList: () => renderList()
  });

  /* ------------------------------------------------------------- actions */

  const { newNote, discardSessionDraft, deleteOrRestore, togglePin, setNotePinned, moveNote,
    confirmDeleteNotes, hardDeleteNote, bindBatchActions } = createNoteActions({
    state, writes, window, $, tr, api, hasUnsaved, savedThen, loadMeta, loadStats, metaChanged, reportActionError,
    nextSelection: () => ++selectionToken, selectionVersion: () => selectionToken,
    closeSettings: () => closeSettings(), renderEditor: () => renderEditor(), renderList,
    refreshAll: options => refreshAll(options), toast: (...args) => toast(...args),
    openForm, closeForm, closeCtxMenu
  });

  function insertMarkdown(kind) {
    if (!state.note || state.note.deletedAt) { toast(tr('请先选择一篇笔记')); return; }
    if (state.preview) { state.preview = false; applyMode(); }
    var ta = $('docBody');
    var start = ta.selectionStart, end = ta.selectionEnd;
    var value = ta.value;
    var selected = value.slice(start, end);
    var before = value.slice(0, start), after = value.slice(end);
    var block = { h2: '## ', bold: '**', italic: '*', ul: '- ', ol: '1. ', quote: '> ', code: '```\n', link: '[', table: '', hr: '' };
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
    void block;
    ta.value = before + text + after;
    ta.focus();
    ta.selectionStart = ta.selectionEnd = before.length + text.length;
    autosize(ta);
    queueEditorScrollbarSync();
    scheduleSave();
  }

  function findBy(list, id) {
    return list.filter(function (x) { return x.id === id; })[0];
  }

  function openNoteMenu(id, x, y) {
    var n = findBy(state.notes, id);
    if (!n) return;
    var head = n.title || tr('未命名笔记');
    if (state.scope === 'trash') {
      showCtxMenu(head, [
        { label: tr('恢复'), icon: 'history', action: function () { closeCtxMenu(); deleteOrRestore([id]); } },
        { sep: true },
        { label: tr('彻底删除'), icon: 'trash', danger: true, action: function () { hardDeleteNote(n); } }
      ], x, y);
      return;
    }
    showCtxMenu(head, [
      { label: n.pinned ? tr('取消置顶') : tr('置顶'), icon: 'pin', action: function () { setNotePinned(n); } },
      { label: tr('移动'), icon: 'arrow', action: function () { openMoveMenu(id); } },
      { sep: true },
      { label: tr('删除'), icon: 'trash', danger: true, action: function () { confirmDeleteNotes([n]); } },
      pluginMenuAction('note', n, x, y)
    ], x, y);
  }

  function openMoveMenu(id) {
    var items = [
      { label: tr('← 返回'), back: true, action: function () { openNoteMenu(id); } },
      { sep: true },
      { label: tr('未分类'), icon: 'folder', action: function () { moveNote(id, '', tr('未分类')); } }
    ];
    state.notebooks.forEach(function (nb) {
      items.push({ label: nb.name, icon: 'book', action: function () { moveNote(id, nb.id, nb.name); } });
    });
    showCtxMenu(tr('移动到笔记本'), items);
  }

  /* ------------------------------------------------- notebook / tag actions */

  function metaChanged(msg) {
    toast(msg);
    return refreshAll({ keepSelection: true });
  }

  const { openNotebookMenu, openTagMenu, bindLibraryActions } = createLibraryActions({
    state, $, tr, api, toast, metaChanged, openForm, closeForm, closeCtxMenu, findBy, showCtxMenu, pluginMenuAction
  });

  /* ------------------------------------------------------------ listeners */

  function bind() {
    bindDraftDownload();
    bindNoteTags();

    bindContextMenu({ openNotebookMenu, openTagMenu, openNoteMenu });
    bindForms();

    document.addEventListener('click', function (e) {
      var nav = e.target.closest('[data-scope]');
      if (nav) { navigate(nav.dataset.scope); return; }

      var row = e.target.closest('[data-id]');
      if (row) {
        var id = row.dataset.id;
        if (state.multi) {
          state.chosen.has(id) ? state.chosen.delete(id) : state.chosen.add(id);
          renderList();
        } else {
          selectNote(id);
        }
        return;
      }

      var copy = e.target.closest('[data-copy]');
      if (copy) {
        var text = copy.dataset.copy === 'endpoint' ? (state.system || {}).mcpUrl
          : copy.dataset.copy === 'token' ? (state.system || {}).defaultToken
            : clientSnippet().text;
        copyText(text || '');
        return;
      }

      var ins = e.target.closest('[data-insert]');
      if (ins) { insertMarkdown(ins.dataset.insert); return; }
    });

    document.addEventListener('keydown', handleShortcut);

    if (window.runtime && window.runtime.EventsOn) {
      window.runtime.EventsOn('locknote:before-close', function () {
        savedThen(function () { return Promise.resolve(discardSessionDraft()).then(function () { pluginEvent('workspace:closing', {}); window.runtime.EventsEmit('locknote:close-ready'); }); });
      });
    }
    window.addEventListener('beforeunload', function (event) {
      if (hasUnsaved() || writes.saving) { event.preventDefault(); event.returnValue = ''; }
    });
    $('search').addEventListener('focus', function () { state.searchActive = true; renderLibrary(); });
    bindNoteList();

    window.LNWindowControls.observeViewport($('rows'), function () {
      renderListWindow();
      syncEditorScrollbar();
    });

    bindSidebar();

    $('newNote').addEventListener('click', newNote);
    $('emptyNew').addEventListener('click', newNote);

    // 编辑区滚动条：跟随滚动位置和内容高度更新，并支持拖动和点击轨道跳转。
    (function bindEditorScrollbar() {
      var scroller = $('document');
      var bar = $('editorScrollbar');
      var thumb = $('editorScrollThumb');

      scroller.addEventListener('scroll', syncEditorScrollbar, { passive: true });
      if (window.ResizeObserver) {
        var observer = new ResizeObserver(syncEditorScrollbar);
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
    })();

    $('docTitle').addEventListener('input', function () {
      autosize($('docTitle'));
      queueEditorScrollbarSync();
      scheduleSave();
    });
    $('docBody').addEventListener('input', function () {
      autosize($('docBody'));
      queueEditorScrollbarSync();
      updateWordCount();
      scheduleSave();
      pluginEvent('editor:change', currentPluginNote());
    });
    $('docBody').addEventListener('select', function () { pluginEvent('editor:selection', currentPluginNote()); });
    $('docBody').addEventListener('contextmenu', function (event) {
      if (!window.LNPluginHasMenus || !window.LNPluginHasMenus('editor')) return;
      event.preventDefault();
      pluginContextMenu('editor', currentPluginNote(), event.clientX, event.clientY);
    });
    $('docBody').addEventListener('keydown', function (e) {
      if (e.key === 'Tab') {
        e.preventDefault();
        var ta = e.target, s = ta.selectionStart;
        ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(ta.selectionEnd);
        ta.selectionStart = ta.selectionEnd = s + 2;
        scheduleSave();
      }
    });

    $('editMode').addEventListener('click', function () { state.preview = false; applyMode(); updateWordCount(); });
    $('previewMode').addEventListener('click', function () { state.preview = true; applyMode(); updateWordCount(); });

    $('pinNote').addEventListener('click', togglePin);
    $('deleteNote').addEventListener('click', function () {
      if (!state.note) return;
      if (state.note.deletedAt) hardDeleteNote(state.note);
      else confirmDeleteNotes([state.note]);
    });
    $('exportNote').addEventListener('click', function () {
      if (state.note) window.open('/api/notes/' + state.note.id + '/export', '_blank');
    });

    bindBatchActions();

    bindLibraryActions();

    $('toggleLibrary').addEventListener('click', function () {
      $('workspace').classList.remove('focus');
      $('workspace').classList.toggle('collapsed');
    });
    $('focus').addEventListener('click', function () { $('workspace').classList.toggle('focus'); });

    bindNavigation();
    bindDrawer();
    $('aboutNav').addEventListener('click', showAbout);
    $('settingsNav').addEventListener('click', function () { openSettings('general'); });

    $('historyBtn').addEventListener('click', showHistory);
    $('dialogClose').addEventListener('click', closeDialog);
    $('dialogOverlay').addEventListener('click', function (e) {
      if (e.target === $('dialogOverlay')) closeDialog();
    });

    /* -------------------------------------------------------- settings UI */
    bindSettings();
    var recover = document.createElement('button');
    recover.className = 'ghost-btn';
    recover.dataset.i18n = '恢复草稿';
    recover.textContent = tr('恢复草稿');
    recover.onclick = function () { showRecovery(false); };
    $('exportMarkdown').after(recover);
    var backup = document.createElement('button');
    backup.className = 'ghost-btn';
    backup.dataset.i18n = '备份数据库';
    backup.textContent = tr('备份数据库');
    backup.onclick = async function () {
      backup.disabled = true;
      try {
        var result = await api('/backup', { method: 'POST', body: {} });
        toast(tr('备份已验证：') + result.path, { ms: 12000 });
      } catch (err) { reportActionError(err); }
      finally { backup.disabled = false; }
    };
    recover.after(backup);
    var storageHint = $('setDbPath').parentElement.previousElementSibling;
    storageHint.dataset.i18n = '数据库和恢复草稿均为明文。请使用“备份数据库”，不要直接复制运行中的数据库。';
    storageHint.textContent = tr(storageHint.dataset.i18n);
    $('exportMarkdown').addEventListener('click', transfers.exportBackup);
    $('importPick').addEventListener('click', function () { $('importFiles').click(); });
    $('importFiles').addEventListener('change', function (event) {
      importNoteFiles(Array.prototype.slice.call(event.target.files || []));
      event.target.value = '';
    });
    var dragDepth = 0;
    document.addEventListener('dragenter', function (event) {
      if (event.target.closest && event.target.closest('[data-plugin-drop]')) return;
      if (Array.prototype.indexOf.call(event.dataTransfer.types, 'Files') < 0) return;
      event.preventDefault(); dragDepth++; document.body.classList.add('file-drop-active');
    });
    document.addEventListener('dragover', function (event) { if (Array.prototype.indexOf.call(event.dataTransfer.types, 'Files') >= 0) event.preventDefault(); });
    document.addEventListener('dragleave', function () { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('file-drop-active'); } });
    document.addEventListener('drop', function (event) {
      if (event.target.closest && event.target.closest('[data-plugin-drop]')) { dragDepth = 0; document.body.classList.remove('file-drop-active'); return; }
      if (!event.dataTransfer.files.length) return;
      event.preventDefault(); dragDepth = 0; document.body.classList.remove('file-drop-active');
      importNoteFiles(Array.prototype.slice.call(event.dataTransfer.files));
    });
    $('emptyTrash').addEventListener('click', function () {
      openForm({
        title: tr('清空回收站'), mode: 'confirm', danger: true, confirmText: tr('清空'),
        hint: tr('该操作会永久删除回收站中的全部笔记，无法恢复。') + ' ' +
          tr('每篇笔记单独提交，中途取消不会回滚已删除的部分。'),
        onSubmit: function () {
          closeForm();
          // 不把慢操作挂在确认按钮的 promise 上：进度弹窗自己负责反馈。
          transfers.emptyTrashWithProgress();
          return Promise.resolve();
        }
      });
    });
    $('openConnect').addEventListener('click', function () {
      closeSettings();
      openDrawer('connect');
    });
    $('settingsReset').addEventListener('click', function () {
      openForm({
        title: tr('重置为默认'), mode: 'confirm', confirmText: tr('重置'),
        hint: tr('确定恢复默认设置吗？外观、语言和编辑器等偏好将重置，笔记和访问令牌不受影响。'),
        onSubmit: function () {
          return api('/settings', { method: 'PUT', body: DEFAULT_PREFS }).then(function (res) {
            state.prefs = Object.assign({}, DEFAULT_PREFS, res.settings || {});
            closeForm();
            i18n.applyPrefs(state.prefs);
            refreshLanguage();
            toast(tr('设置项已重置'));
          });
        }
      });
    });
  }

  function importNoteFiles(files) {
    if (writes.saving || hasUnsaved()) return savedThen(function () { return importNoteFiles(files); });
    return transfers.importNoteFiles(files);
  }

  const { navigate, handleShortcut, bindNavigation } = createNavigation({
    state, writes, $, window, closeSettings, settingsOpen, hasUnsaved, savedThen,
    discardSessionDraft, invalidateSelection: () => { selectionToken++; },
    renderLibrary, loadNotes, flushSave, reportActionError, newNote, closeTagPicker,
    contextOpen, closeCtxMenu, closeForm, closeDrawer, closeDialog,
    openNotebookMenu, openTagMenu, openNoteMenu
  });

  function copyText(text) {
    if (!text) return;
    var done = function () { toast(tr('已复制到剪贴板')); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text, done); });
    } else {
      fallbackCopy(text, done);
    }
  }
  function fallbackCopy(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast(tr('复制失败，请手动选择')); }
    document.body.removeChild(ta);
  }

  /* ------------------------------------------------------------- dialogs */

  function showAbout() {
    $('dialogTitle').textContent = tr('关于 LockNote.app');
    window.LNReactUI.renderRegion($('dialogBody'), i18n.aboutHTML(state.system || {}));
    $('dialogOverlay').classList.add('show');
  }
  function closeDialog() { $('dialogOverlay').classList.remove('show'); }

  const { showHistory } = createHistory({
    state, writes, $, window, api, tr, toast, hasUnsaved, savedThen, runHistoryWrite,
    renderEditor, scheduleSave, refreshAll
  });

  /* --------------------------------------------------------------- events */

  const { handleChange, refreshChanges, connectEvents, disconnectEvents } = createWorkspaceEvents({
    state, writes, listRequests, $, tr, window, hasUnsaved, pluginEvent, loadActivity, loadSystem,
    loadSettings, refreshLanguage, selectionVersion: () => selectionToken,
    api, toast: (...args) => toast(...args),
    refreshAll: options => refreshAll(options), renderEditor: () => renderEditor()
  });

  /* ----------------------------------------------------------------- init */

  function init() {
    // 仅 macOS 桌面为交通灯预留顶部空间；Windows/Linux 和浏览器不占位。
    window.LNWindowControls.syncDesktopLayout();
    // Read persisted preferences before anything renders, so the first paint
    // already uses the saved theme / language / font size.
    bootStep(8, tr('正在读取偏好设置…'));
    loadSettings(true).then(function () {
      i18n.apply(document);
      window.addEventListener('ln:language', refreshLanguage);
      bind();
      if (window.runtime && window.runtime.EventsEmit) {
        window.runtime.EventsEmit('locknote:frontend-ready');
      }
      bootStep(24, tr('正在连接本地服务…'));
      return loadSystem();
    }).then(function () {
      return refreshAll({ boot: true });
    }).then(function () {
      window.LNStartup && window.LNStartup.mark('frontend.workspace.data');
      renderSettingsInfo();
      var params = new URLSearchParams(location.search);
      var noteId = params.get('note');
      // 懒加载后首屏只有前几十篇，不能再靠「是否已在列表里」判断深链是否存在。
      if (noteId) return selectNote(noteId, { boot: true });
    }).then(function () {
      connectEvents();
      window.addEventListener('pagehide', disconnectEvents);
      window.addEventListener('pageshow', function (event) {
        if (!event.persisted) return;
        connectEvents();
        handleChange({type:'library.changed'});
      });
      finishBoot();
      showRecovery(true);
      requestAnimationFrame(function () { window.LNStartup && window.LNStartup.mark('frontend.first.interactive'); });
      setTimeout(function () { loadStats(); }, 0);
      pluginEvent('workspace:ready', {});
    }).catch(function (err) {
      finishBoot();
      toast(tr('加载失败：') + err.message);
      pluginEvent('workspace:ready', {});
    });
  }

  window.LNPluginHost = host;
  init();
}
