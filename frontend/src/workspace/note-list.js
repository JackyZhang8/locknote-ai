export function createNoteList({
  state, listRequests, $, tr, fmt, icon, esc, clampChars, dateLabel, scopeLabel, LOAD_AHEAD,
  api, toast, selectNote, renderEditor, window, document
}) {
  // 列表分批加载：首屏只取几十篇，滚动到底部附近再取下一批。
  var PAGE_SIZE = 40;
  var NOTE_TITLE_CHARS = 60;

  function listQuery(offset) {
    var p = new URLSearchParams();
    var s = state.scope;
    if (s.indexOf('notebook:') === 0) { p.set('scope', 'notebook'); p.set('notebook', s.slice(9)); }
    else if (s.indexOf('tag:') === 0) { p.set('scope', 'tag'); p.set('tag', s.slice(4)); }
    else p.set('scope', s);
    p.set('sort', state.sort);
    p.set('limit', String(PAGE_SIZE));
    if (offset) p.set('offset', String(offset));
    if (state.query) p.set('q', state.query);
    return p.toString();
  }

  function listKey() {
    return [state.scope, state.query, state.sort].join('\u0001');
  }

  function loadNotes(opts) {
    opts = opts || {};
    const request = listRequests.begin(false);
    var key = listKey();
    // 换分类/搜索/排序时回到顶部；普通的后台刷新保留阅读位置。
    var resetScroll = key !== state.listKey;
    if (resetScroll) keyboardIndex = -1;
    state.listKey = key;
    var previousScroll = resetScroll ? 0 : $('rows').scrollTop;
    return api('/notes?' + listQuery(0), { signal: request.signal }).then(function (res) {
      if (!request.finish()) return res;
      state.notes = res.notes || [];
      state.total = res.total || 0;
      state.hasMore = state.notes.length < state.total;
      renderList(previousScroll);
      if (!opts.keepSelection) {
        var stillThere = state.notes.some(function (n) { return n.id === state.selectedId; });
        if (!stillThere) {
          if (state.notes.length) return selectNote(state.notes[0].id, { read: !state.note, boot: opts.boot }).then(function () { ensureFilled(); });
          else { state.selectedId = null; state.note = null; renderEditor(); }
        }
      }
      ensureFilled();
      return res;
    }).catch(function (err) {
      if (!request.finish()) return;
      if (!opts.retryChanges) toast(err.message);
      if (opts.boot || opts.retryChanges) throw err;
    });
  }

  // 滚动接近底部时追加下一批；同一时刻只允许一个请求，且按 id 去重。
  function loadMoreNotes() {
    if (disposed || searchPending || state.loading || state.loadingMore || !state.hasMore) return Promise.resolve(0);
    const request = listRequests.begin(true);
    var offset = state.notes.length;
    var scroll = $('rows').scrollTop;
    renderList();
    $('rows').scrollTop = scroll;
    return api('/notes?' + listQuery(offset), { signal: request.signal }).then(function (res) {
      if (!request.finish()) return 0;
      var seen = Object.create(null);
      state.notes.forEach(function (n) { seen[n.id] = 1; });
      var added = 0;
      (res.notes || []).forEach(function (n) {
        if (!seen[n.id]) { seen[n.id] = 1; state.notes.push(n); added++; }
      });
      state.total = res.total || state.total;
      state.hasMore = added > 0 && state.notes.length < state.total;
      var keep = $('rows').scrollTop;
      renderList(keep);
      return added;
    }).catch(function (err) {
      if (!request.finish()) return 0;
      renderList();
      toast(err.message);
      return 0;
    });
  }

  // 首屏内容不足以撑满列表时自动补几批，避免滚动条不出现导致无法继续加载。
  let fillTimer = null;
  let disposed = false;
  let searchPending = false;
  function ensureFilled() {
    if (disposed) return;
    var rows = $('rows');
    if (!rows || !state.hasMore || state.loading || state.loadingMore) return;
    if (rows.scrollHeight > rows.clientHeight + LOAD_AHEAD) return;
    loadMoreNotes().then(function (added) {
      if (added && !disposed) {
        clearTimeout(fillTimer);
        fillTimer = setTimeout(ensureFilled, 0);
      }
    });
  }

  function noteRow(n) {
    var checked = state.chosen.has(n.id) ? 'checked' : '';
    var tags = (n.tags || []).slice(0, 2).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('');
    var ai = (n.source !== 'web' && !(n.source || '').startsWith('plugin:') && state.prefs.showAiBadge !== 'false')
      ? '<span class="badge-ai">' + icon('sparkles') + 'AI</span>' : '';
    return '<div class="note ' + (state.selectedId === n.id ? 'active' : '') + '" role="button" tabindex="0" data-id="' + esc(n.id) + tr('" title="右击可置顶、移动或删除">') +
      '<div class="notetitle">' +
      (state.multi ? '<input type="checkbox" tabindex="-1" ' + checked + tr(' aria-label="选择">') : '') +
      (n.pinned ? icon('pin') : '') +
      '<span class="t" title="' + esc(n.title || tr('未命名笔记')) + '">' +
      esc(clampChars(n.title || tr('未命名笔记'), NOTE_TITLE_CHARS)) + '</span>' + ai +
      '</div>' +
      '<div class="excerpt">' + esc(n.excerpt || tr('还没有内容，写下第一个想法吧')) + '</div>' +
      '<div class="meta"><span>' + esc(n.notebook || tr('未分类')) + '</span>' + tags +
      '<time>' + esc(dateLabel(n.updatedAt)) + '</time></div>' +
      '</div>';
  }

  var virtualModel = window.LNListPerformance.createModel([]);
  var listFrame = null;
  var listWindowKey = null;
  var keyboardIndex = -1;

  function renderList(scrollTarget) {
    listWindowKey = null;
    $('listTitle').textContent = scopeLabel();
    var subtitle = state.total + tr(' 篇笔记');
    if (state.scope === 'recent') subtitle += tr(' · 最近 30 天');
    if (state.query) subtitle += tr(' · 匹配「') + state.query + tr('」');
    if (state.loading) subtitle = tr('加载中…');
    $('listSubtitle').textContent = subtitle;

    $('batch').classList.toggle('hidden', !state.multi);
    $('batchToggle').textContent = state.multi ? tr('完成') : tr('多选');
    $('selectionCount').textContent = tr('已选 ') + state.chosen.size + tr(' 篇');
    $('batchDelete').textContent = state.scope === 'trash' ? tr('恢复') : tr('删除');

    if (!state.notes.length) {
      virtualModel = window.LNListPerformance.createModel([]);
      keyboardIndex = -1;
      var msg;
      if (state.query) msg = tr('没有匹配的笔记<br>试试其他关键词，或切换到全部笔记。');
      else if (state.scope === 'trash') msg = tr('回收站是空的');
      else if (state.scope === 'ai') msg = tr('还没有 AI 写入的笔记<br>在 AI 客户端里让它保存一篇文档试试。');
      else if (state.scope === 'recent') msg = tr('最近 30 天还没有编辑记录');
      else msg = tr('这里还没有笔记<br>点击右上方「新建笔记」开始，或让 AI 写入。');
      window.LNReactUI.renderRegion($('rows'), '<div class="empty">' + msg + '</div>');
      return;
    }

    virtualModel = window.LNListPerformance.createModel(state.notes);
    renderListWindow(typeof scrollTarget === 'number' ? scrollTarget : $('rows').scrollTop);
  }

  function renderListWindow(scrollTarget) {
    if (!state.notes.length) return;
    var rows = $('rows');
    var top = typeof scrollTarget === 'number' ? scrollTarget : rows.scrollTop;
    var view = virtualModel.window(Math.max(0, top - 7), rows.clientHeight);
    var key = view.before + ':' + view.after + ':' + keyboardIndex + ':' + new Date().toDateString();
    if (key === listWindowKey) return;
    listWindowKey = key;
    var html = '<div class="virtual-spacer" aria-hidden="true" style="height:' + view.before + 'px"></div>';
    html += view.items.map(function (item) {
      if (item.kind === 'note') return noteRow(item.note);
      var label = item.name === 'pinned' ? tr('置顶') : item.name === 'others' ? tr('其他笔记') : tr('笔记');
      return '<div class="group">' + esc(label) + ' · ' + item.count + '</div>';
    }).join('');
    html += '<div class="virtual-spacer" aria-hidden="true" style="height:' + view.after + 'px"></div>' + listMoreMarkup();
    var focused = document.activeElement;
    var focusedId = focused && focused.matches('.note[data-id]') ? focused.dataset.id : null;
    window.LNReactUI.renderRegion(rows, html);
    rows.scrollTop = top;
    Array.prototype.forEach.call(rows.querySelectorAll('.note[data-id]'), function (row) {
      var keyNote = virtualModel.notes[keyboardIndex];
      row.classList.toggle('keyboard-active', !!keyNote && keyNote.id === row.dataset.id);
      if (focusedId === row.dataset.id) row.focus({ preventScroll: true });
    });
  }

  function queueListWindow() {
    if (listFrame !== null) return;
    listFrame = requestAnimationFrame(function () {
      listFrame = null;
      renderListWindow();
    });
  }

  function listMoreMarkup() {
    if (state.hasMore) {
      if (state.loadingMore) {
        return '<div class="list-more busy" id="listMore"><span class="spin"></span>' +
          tr('正在加载更多笔记…') + '</div>';
      }
      return '<div class="list-more" id="listMore">' +
        esc(fmt('已加载 {0} / {1} 篇 · 向下滚动或点击继续加载', state.notes.length, state.total)) +
        '</div>';
    }
    if (state.notes.length >= PAGE_SIZE) {
      return '<div class="list-more done" id="listMore">' +
        esc(fmt('已全部加载 · {0} 篇', state.total)) + '</div>';
    }
    return '';
  }

  function bindNoteList(signal) {
    $('search').addEventListener('keydown', function (event) {
      if (event.isComposing) return;
      if ((searchPending || state.loading) && event.key !== 'Escape') return;
      var notes = virtualModel.notes;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        keyboardIndex = Math.max(0, Math.min(notes.length - 1, keyboardIndex + (event.key === 'ArrowDown' ? 1 : -1)));
        if (notes[keyboardIndex]) {
          var top = virtualModel.noteTop(keyboardIndex) + 7;
          var rows = $('rows');
          if (top < rows.scrollTop) rows.scrollTop = top;
          else if (top + 146 > rows.scrollTop + rows.clientHeight) rows.scrollTop = top + 146 - rows.clientHeight;
          renderListWindow();
          if (keyboardIndex >= notes.length - 2) loadMoreNotes();
        }
      } else if (event.key === 'Enter' && notes.length) {
        event.preventDefault(); selectNote(notes[Math.max(0, Math.min(notes.length - 1, keyboardIndex))].id);
      } else if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); clearTimeout(searchTimer);
        searchPending = false;
        keyboardIndex = -1; $('search').value = ''; state.query = ''; loadNotes({ keepSelection: true }); $('search').blur();
      }
    }, { signal });
    var searchTimer;
    function scheduleSearch(event) {
      clearTimeout(searchTimer);
      clearTimeout(fillTimer);
      listRequests.cancel();
      searchPending = true;
      keyboardIndex = -1;
      if (event.isComposing) return;
      const value = event.target.value, scope = state.scope;
      searchTimer = setTimeout(function () {
        searchPending = false;
        if (disposed || scope !== state.scope || $('search').value !== value) return;
        state.query = value.trim();
        loadNotes({ keepSelection: true });
      }, 220);
    }
    $('search').addEventListener('input', scheduleSearch, { signal });
    $('search').addEventListener('compositionend', scheduleSearch, { signal });

    $('sort').addEventListener('change', function (e) {
      state.sort = e.target.value;
      loadNotes({ keepSelection: true });
    }, { signal });

    // 列表懒加载：滚动接近底部（或点击底部提示）时追加下一批。
    $('rows').addEventListener('scroll', function () {
      queueListWindow();
      var el = $('rows');
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - LOAD_AHEAD) loadMoreNotes();
    }, { passive: true, signal });
    $('rows').addEventListener('click', function (e) {
      if (e.target.closest('#listMore')) loadMoreNotes();
    }, { signal });
    return () => {
      disposed = true;
      listRequests.cancel();
      clearTimeout(searchTimer);
      clearTimeout(fillTimer);
      if (listFrame !== null) window.cancelAnimationFrame(listFrame);
    };
  }

  return { loadNotes, renderList, renderListWindow, bindNoteList };
}
