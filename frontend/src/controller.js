import { DEFAULT_PREFS, createWorkspaceState, createListRequests } from './workspace/state.js';
import { createLibraryTransfers } from './workspace/library-transfers.js';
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

  /* ------------------------------------------------------------------ api */

  function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', headers: {} };
    if (opts.signal) init.signal = opts.signal;
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch('/api' + path, init).catch(function (err) {
      if (err.name !== 'AbortError') err.networkFailure = true;
      throw err;
    }).then(function (res) {
      if (res.status === 204) return null;
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw Object.assign(new Error(data.code && data.error ? tr(data.error) : data.error || (tr('请求失败 ') + res.status)), { status: res.status, code: data.code });
        return data;
      });
    });
  }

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

  let { loadNotes, renderList, renderListWindow, bindNoteList } = createNoteList({
    state, listRequests, $, tr, fmt, icon, esc, clampChars, dateLabel, scopeLabel, LOAD_AHEAD,
    api, selectNote, window, document, toast: message => toast(message), renderEditor: () => renderEditor()
  });

  function refreshAll(opts) {
    opts = opts || {};
    var boot = !!opts.boot;
    if (boot) bootStep(36, tr('正在加载分类与标签…'));
    var tasks = [
      loadMeta().then(function () { if (boot) bootStep(52, tr('分类与标签已就绪')); }),
      loadNotes(opts).then(function () { if (boot) bootStep(76, tr('笔记已加载')); })
    ];
    if (!boot) tasks.push(loadStats());
    return Promise.all(tasks);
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

  let { renderNoteTags, closeTagPicker, bindNoteTags } = createNoteTags({
    state, $, tr, esc, window, document, api, flushSave, renderList, loadMeta, toast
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

  let { scheduleSave, performSave } = createAutosave({
    state, writes, $, tr, fmt, dateLabel, api, hasUnsaved, persistDraft, clearSavedDraft,
    flushSave, reportActionError, pluginRequest, pluginEvent, updateWordCount, showDraftDownload,
    toast: (...args) => toast(...args), openForm: options => openForm(options), closeForm: () => closeForm(),
    renderEditor: () => renderEditor(), refreshAll: options => refreshAll(options), renderList: () => renderList()
  });

  function flushSave() {
    if (writes.history) return writes.history.then(flushSave, flushSave);
    if (writes.saving) return writes.saving.then(function () { return flushSave(); });
    writes.saving = performSave().then(function () { writes.saving = null; }, function (err) { writes.saving = null; throw err; });
    return writes.saving;
  }
  function reportActionError(err) {
    if (err && err.saveReported) return;
    toast(err && err.message ? err.message : tr('操作失败'));
  }
  async function savedThen(action) {
    try {
      do { await flushSave(); } while (hasUnsaved());
      return await action();
    } catch (err) {
      reportActionError(err);
    }
  }

  /* ------------------------------------------------------------- actions */

  const { newNote, discardSessionDraft, deleteOrRestore, togglePin, setNotePinned, moveNote,
    confirmDeleteNotes, hardDeleteNote, bindBatchActions } = createNoteActions({
    state, writes, window, $, tr, api, hasUnsaved, savedThen, loadMeta, loadStats, metaChanged,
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

  /* --------------------------------------------------------------- drawer */

  function openDrawer(tab) {
    if (tab) setTab(tab);
    $('drawer').classList.add('show');
    $('drawerOverlay').classList.add('show');
    if (tab === 'activity') loadActivity();
  }
  function closeDrawer() {
    $('drawer').classList.remove('show');
    $('drawerOverlay').classList.remove('show');
  }

  function setTab(tab) {
    state.tab = tab;
    Array.prototype.forEach.call($('drawerTabs').children, function (b) {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    ['connect', 'tools', 'activity'].forEach(function (t) {
      $('panel-' + t).classList.toggle('hidden', t !== tab);
    });
    if (tab === 'activity') loadActivity();
  }

  function renderDrawerContent() {
    var sys = state.system;
    if (!sys) return;
    window.LNReactUI.renderRegion($('endpointBox'), esc(sys.mcpUrl) + tr('<button class="copy" data-copy="endpoint">复制</button>'));
    var token = sys.defaultToken || tr('(未生成)');
    window.LNReactUI.renderRegion($('tokenBox'), esc(token) + tr('<button class="copy" data-copy="token">复制</button>'));
    renderClientBox();
    renderTools();
  }

  function clientSnippet() {
    var sys = state.system || {};
    var url = sys.mcpUrl || 'http://127.0.0.1:7420/mcp';
    var token = sys.defaultToken || '<your-token>';
    switch (state.client) {
      case 'claude':
        return {
          text: 'claude mcp add --transport http locknote ' + url + ' \\\n  --header "Authorization: Bearer ' + token + '"',
          hint: tr('在终端执行一次即可。之后在 Claude Code 里说「把这份方案存到 Locknote」就会调用它。')
        };
      case 'desktop':
        return {
          text: JSON.stringify({
            mcpServers: {
              locknote: {
                command: 'locknote-mcp',
                args: ['stdio'],
                env: { LOCKNOTE_MCP_HOME: sys.dbPath ? sys.dbPath.replace(/\/[^/]+$/, '') : '~/.locknote-mcp' }
              }
            }
          }, null, 2),
          hint: tr('Claude Desktop 通过本地进程调用（stdio），需要 locknote-mcp 在 PATH 中。配置后重启客户端。')
        };
      case 'codex':
        return {
          text: '[mcp_servers.locknote]\nurl = ' + JSON.stringify(url) +
            '\n\n[mcp_servers.locknote.http_headers]\nAuthorization = ' + JSON.stringify('Bearer ' + token),
          hint: tr('将此配置加入 ~/.codex/config.toml，然后重新连接 Codex。')
        };
      default:
        return {
          text: JSON.stringify({
            mcpServers: {
              locknote: { type: 'streamable-http', url: url, headers: { Authorization: 'Bearer ' + token } }
            }
          }, null, 2),
          hint: tr('适用于任何支持 Streamable HTTP 的 MCP 客户端：填入 URL 与 Bearer 令牌即可。')
        };
    }
  }

  function renderClientBox() {
    var s = clientSnippet();
    window.LNReactUI.renderRegion($('clientBox'), esc(s.text) + tr('<button class="copy" data-copy="client">复制</button>'));
    $('clientHint').textContent = s.hint;
  }

  function renderTools() {
    var sys = state.system;
    if (!sys) return;
    var en = i18n.lang === 'en-US';
    var text = function (obj, field) {
      return en ? (obj[field + 'En'] || obj[field] || '') : (obj[field] || '');
    };
    $('toolCount').textContent = sys.tools.length + tr(' 个工具');
    window.LNReactUI.renderRegion($('toolList'), sys.tools.map(function (t) {
      return '<div class="tool-item"><div class="name">' + esc(t.name) +
        '<span class="tool-title">' + esc(text(t, 'title')) + '</span>' +
        (t.readOnly ? tr('<span class="ro">只读</span>') : '') + '</div>' +
        '<div class="desc">' + esc(text(t, 'description')) + '</div></div>';
    }).join(''));
    window.LNReactUI.renderRegion($('resourceList'), (sys.resources || []).map(function (r) {
      return '<div class="tool-item"><div class="name">' + esc(r.uriTemplate) + '</div>' +
        '<div class="desc">' + esc(text(r, 'description')) + '</div></div>';
    }).join(''));
    window.LNReactUI.renderRegion($('promptList'), (sys.prompts || []).map(function (p) {
      return '<div class="tool-item"><div class="name">' + esc(p.name) +
        '<span class="tool-title">' + esc(text(p, 'title')) + '</span></div>' +
        '<div class="desc">' + esc(text(p, 'description')) + '</div></div>';
    }).join(''));
  }

  function loadActivity() {
    api('/activity?limit=40').then(function (res) {
      var items = res.activity || [];
      window.LNReactUI.renderRegion($('activityList'), items.length ? items.map(function (a) {
        var isWeb = a.actor === 'web';
        return '<div class="activity-item"><span class="who ' + (isWeb ? 'web' : '') + '">' + esc(isWeb ? tr('网页') : a.actor) + '</span>' +
          '<span class="txt">' + activityText(a) + '</span>' +
          '<time>' + esc(dateLabel(a.createdAt)) + '</time></div>';
      }).join('') : tr('<div class="empty" style="padding:16px 0">还没有活动记录</div>'));
    }).catch(function () {});
  }

  function activityText(a) {
    var label = {
      'note.created': tr('创建了笔记'), 'note.updated': tr('更新'), 'note.appended': tr('追加'), 'note.moved': tr('移动'),
      'note.trashed': tr('移入回收站'), 'note.restored': tr('恢复'), 'note.deleted': tr('删除'), 'notebook.created': tr('创建了笔记本')
    }[a.kind] || a.kind;
    var title = a.noteTitle ? tr('《') + '<b>' + esc(a.noteTitle) + '</b>' + tr('》') : '';
    var tool = a.tool ? '<span style="color:#9aa593"> · ' + esc(a.tool) + '</span>' : '';
    return label + title + tool;
  }

  /* --------------------------------------------------- small form dialog */

  var formState = null;

  function closeForm() {
    var previousForm = formState;
    $('formOverlay').classList.remove('show');
    formState = null;
    if (previousForm && previousForm.onCancel) previousForm.onCancel();
  }

  // mode: 'input' (default) | 'select' | 'confirm'
  function openForm(opts) {
    formState = opts;
    var mode = opts.mode || 'input';
    $('formTitle').textContent = opts.title || '';
    $('formHint').textContent = opts.hint || '';
    $('formHint').classList.toggle('hidden', !opts.hint);
    $('formInputWrap').classList.toggle('hidden', mode !== 'input');
    $('formSelectWrap').classList.toggle('hidden', mode !== 'select');
    $('formError').classList.add('hidden');
    $('formError').textContent = '';
    $('formLabel').textContent = opts.label || '';
    $('formInput').value = opts.value || '';
    $('formInput').placeholder = opts.placeholder || '';
    if (mode === 'select') {
      $('formSelectLabel').textContent = opts.label || '';
      window.LNReactUI.renderRegion($('formSelect'), (opts.options || []).map(function (o) {
        return '<option value="' + esc(o.value) + '">' + esc(o.label) + '</option>';
      }).join(''));
      $('formSelect').value = opts.value || '';
    }
    $('formConfirm').textContent = opts.confirmText || tr('确定');
    $('formConfirm').classList.toggle('danger', !!opts.danger);
    $('formOverlay').classList.add('show');
    setTimeout(function () {
      if (mode === 'input') { $('formInput').focus(); $('formInput').select(); }
      else if (mode === 'select') $('formSelect').focus();
      else $('formConfirm').focus();
    }, 30);
  }

  function showFormError(msg) {
    $('formError').textContent = msg;
    $('formError').classList.remove('hidden');
  }

  function submitForm() {
    if (!formState) return;
    var mode = formState.mode || 'input';
    var value = mode === 'input' ? $('formInput').value.trim()
      : mode === 'select' ? $('formSelect').value : true;
    if (mode === 'input' && !value) { showFormError(tr('名称不能为空')); return; }
    var btn = $('formConfirm');
    btn.disabled = true;
    Promise.resolve().then(function () { return formState.onSubmit(value); }).then(function () {
      btn.disabled = false;
    }).catch(function (err) {
      btn.disabled = false;
      showFormError(err && err.message ? err.message : tr('操作失败'));
    });
  }

  /* -------------------------------------------------------- context menu */

  var ctxItems = [];
  var ctxPoint = { x: 0, y: 0 };

  function closeCtxMenu() {
    $('ctxMenu').classList.add('hidden');
    ctxItems = [];
  }

  function showCtxMenu(head, items, x, y) {
    items = items.filter(Boolean);
    if (typeof x === 'number') ctxPoint = { x: x, y: y };
    ctxItems = items;
    $('ctxHead').textContent = head || '';
    window.LNReactUI.renderRegion($('ctxItems'), items.map(function (it, i) {
      if (it.sep) return '<div class="sep"></div>';
      return '<button type="button" role="menuitem" data-cmi="' + i + '" class="' +
        (it.danger ? 'danger ' : '') + (it.back ? 'back ' : '') + '">' +
        (it.icon ? icon(it.icon) : '') + '<span>' + esc(it.label) + '</span></button>';
    }).join(''));
    var m = $('ctxMenu');
    m.classList.remove('hidden');
    var r = m.getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(ctxPoint.x, window.innerWidth - r.width - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(ctxPoint.y, window.innerHeight - r.height - 8)) + 'px';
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

    // 右键菜单：点别处、滚动、改窗口大小都收起
    document.addEventListener('click', function (e) {
      if (!ctxItems.length) return;
      if (e.target.closest('#ctxMenu')) return;
      closeCtxMenu();
    });
    $('ctxItems').addEventListener('click', function (e) {
      var b = e.target.closest('[data-cmi]');
      if (!b) return;
      e.stopPropagation();
      var it = ctxItems[Number(b.dataset.cmi)];
      if (it && it.action) it.action();
    });
    document.addEventListener('contextmenu', function (e) {
      // 编辑器、正文、顶栏和空白区默认不弹右键菜单；
      // 只有下面三类列表对象保留项目自己的操作菜单。
      e.preventDefault();
      var nb = e.target.closest('[data-kind="notebook"]');
      if (nb) { openNotebookMenu(nb.dataset.ref, e.clientX, e.clientY); return; }
      var tg = e.target.closest('[data-kind="tag"]');
      if (tg) { openTagMenu(tg.dataset.ref, e.clientX, e.clientY); return; }
      var row = e.target.closest('.note[data-id]');
      if (row) { openNoteMenu(row.dataset.id, e.clientX, e.clientY); return; }
      closeCtxMenu();
    });
    window.addEventListener('resize', closeCtxMenu);
    window.addEventListener('scroll', function () { if (ctxItems.length) closeCtxMenu(); }, true);

    // 小对话框
    $('formCancel').addEventListener('click', closeForm);
    $('formConfirm').addEventListener('click', submitForm);
    $('formOverlay').addEventListener('click', function (e) {
      if (e.target === $('formOverlay')) closeForm();
    });
    $('formInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitForm(); }
    });
    $('formSelect').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitForm(); }
    });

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
    $('connectBtn').addEventListener('click', function () { openDrawer('connect'); });
    $('aboutNav').addEventListener('click', showAbout);
    $('settingsNav').addEventListener('click', function () { openSettings('general'); });

    $('drawerClose').addEventListener('click', closeDrawer);
    $('drawerOverlay').addEventListener('click', closeDrawer);

    $('drawerTabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-tab]');
      if (b) setTab(b.dataset.tab);
    });
    $('clientTabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-client]');
      if (!b) return;
      state.client = b.dataset.client;
      Array.prototype.forEach.call($('clientTabs').children, function (x) {
        x.classList.toggle('active', x === b);
      });
      renderClientBox();
    });
    $('rotateToken').addEventListener('click', function () {
      var button = $('rotateToken');
      button.disabled = true;
      api('/token/rotate', { method: 'POST' }).then(function (res) {
        state.system.defaultToken = res.plaintext;
        renderDrawerContent();
        toast(tr('令牌已更换，请更新客户端配置'));
      }).catch(function (err) { toast(err.message); }).then(function () {
        button.disabled = false;
      });
    });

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
    renderLibrary, loadNotes: () => loadNotes(), flushSave, reportActionError, newNote, closeTagPicker,
    contextOpen: () => ctxItems.length > 0, closeCtxMenu, closeForm, closeDrawer, closeDialog,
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

  function showHistory() {
    if (!state.note) { toast(tr('请先选择一篇笔记')); return; }
    savedThen(function () {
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
        if (!state.note || state.note.id !== noteId || hasUnsaved() || writes.saving || writes.history || state.note.version !== expectedVersion) {
          throw new Error(tr('笔记已变化，请关闭对比并重新打开后操作'));
        }
      }
      function writeHistory(path, options, previous) {
        writes.history = api(path, options).then(function (note) { return replaceCurrent(note, previous); }).then(function (note) {
          writes.history = null;
          return note;
        }, function (error) {
          writes.history = null;
          throw error;
        });
        return writes.history;
      }
      window.LNHistory.open({
        note: Object.assign({}, state.note),
        request: api,
        restore: function (revisionId, expectedVersion) {
          checkEditor(expectedVersion);
          var previous = currentPluginNote();
          return writeHistory('/notes/' + noteId + '/revisions/' + revisionId + '/restore', { method: 'POST', body: { expectedVersion: expectedVersion } }, previous);
        },
        undo: function (before, expectedVersion) {
          checkEditor(expectedVersion);
          var previous = currentPluginNote();
          return writeHistory('/notes/' + noteId + '?checkpoint=true', { method: 'PATCH', body: { title: before.title, content: before.content, expectedVersion: expectedVersion } }, previous);
        }
      });
    });
  }

  /* --------------------------------------------------------------- events */

  const { handleChange, refreshChanges, connectEvents, disconnectEvents } = createWorkspaceEvents({
    state, writes, listRequests, $, tr, window, hasUnsaved, pluginEvent, loadActivity, loadSystem,
    loadSettings, refreshLanguage, selectionVersion: () => selectionToken,
    api: path => api(path), toast: (...args) => toast(...args),
    refreshAll: options => refreshAll(options), renderEditor: () => renderEditor()
  });

  /* ---------------------------------------------------------- plugin host */

  var recentPluginChanges = new Map();
  function pluginEvent(name, payload) {
    if (name === 'note:change' && payload) {
      var noteId = payload.noteId || (payload.note && payload.note.id);
      var version = payload.version || (payload.note && payload.note.version);
      if (noteId && Number.isInteger(version)) {
        var key = JSON.stringify([noteId, version, payload.type || 'note.updated', payload.source || '']);
        if (recentPluginChanges.has(key)) return;
        recentPluginChanges.set(key, true);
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

  window.LNPluginHost = {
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
        var previous = state.note && state.note.id === id ? currentPluginNote() : null;
        var note = await pluginRequest(pluginId, '/notes/' + encodeURIComponent(id), 'PATCH', patch);
        if (state.note && state.note.id === id) {
          var unchanged = !previous || ($('docTitle').value === previous.title && $('docBody').value === previous.content);
          if (unchanged && state.note.version <= note.version) {
            state.note = note;
            try { renderEditor(); } catch (error) { toast(tr('笔记已保存，界面刷新失败，请重新选择笔记')); }
          }
          else { scheduleSave(); toast(tr('插件已更新笔记，保留你正在编辑的内容')); }
        }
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

  init();
}
