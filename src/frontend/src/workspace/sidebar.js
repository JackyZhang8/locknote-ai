export function createSidebar({
  state, $, tr, fmt, icon, esc, clampChars, SIDEBAR_PAGE, LOAD_AHEAD, settingsOpen, window, document
}) {
  var NAV_LABEL_CHARS = 24;

  function navRow(scope, name, symbol, count, extraClass, attrs) {
    return '<button class="navrow ' + (state.scope === scope ? 'active' : '') + ' ' + (extraClass || '') + '" data-scope="' + esc(scope) + '" ' + (attrs || '') + '>' +
      symbol + '<span title="' + esc(name) + '">' + esc(clampChars(name, NAV_LABEL_CHARS)) + '</span>' +
      '<span class="count">' + (count == null ? '' : count) + '</span></button>';
  }

  function sidebarMore(kind, shown, total) {
    if (shown >= total) return '';
    return '<button class="list-more" data-sidebar-more="' + kind + '">' +
      esc(fmt('显示更多 · 已显示 {0} / {1}', shown, total)) + '</button>';
  }

  // 侧栏分批：滚动到底部或点击「显示更多」时再追加一批，避免首屏塞进几千个节点。
  function growSidebar(kind) {
    var lib = document.querySelector('.library');
    var scroll = lib ? lib.scrollTop : 0;
    var before = kind === 'tags' ? state.tagLimit : state.folderLimit;
    if (kind === 'tags') state.tagLimit = Math.min(state.tags.length, state.tagLimit + SIDEBAR_PAGE);
    else state.folderLimit = Math.min(state.notebooks.length, state.folderLimit + SIDEBAR_PAGE);
    var after = kind === 'tags' ? state.tagLimit : state.folderLimit;
    if (after === before) return false;
    renderLibrary();
    if (lib) lib.scrollTop = scroll;
    return true;
  }

  function renderLibrary() {
    var st = state.stats || {};
    var uncat = 0;
    (st.byNotebook || []).forEach(function (b) { if (b.label === '未分类') uncat = b.count; });

    // 当前选中的分类/标签即使排在后面也要渲染出来，否则高亮会丢失。
    if (state.scope.indexOf('notebook:') === 0) {
      var nbIdx = state.notebooks.findIndex(function (n) { return n.id === state.scope.slice(9); });
      if (nbIdx >= state.folderLimit) state.folderLimit = nbIdx + 1;
    }
    if (state.scope.indexOf('tag:') === 0) {
      var tagName = state.scope.slice(4);
      var tagIdx = state.tags.findIndex(function (t) { return t.name === tagName; });
      if (tagIdx >= state.tagLimit) state.tagLimit = tagIdx + 1;
    }

    window.LNReactUI.renderRegion($('smartNav'), navRow('all', tr('全部笔记'), icon('note'), st.notes == null ? state.total : st.notes) +
      navRow('pinned', tr('置顶笔记'), icon('pin'), st.pinned || 0) +
      navRow('uncategorized', tr('未分类'), icon('folder'), uncat) +
      navRow('ai', tr('AI 写入'), icon('sparkles'), st.fromAi || 0));

    var shownFolders = state.notebooks.slice(0, state.folderLimit);
    window.LNReactUI.renderRegion($('folders'), (shownFolders.map(function (nb) {
      var glyph = nb.pinned ? icon('pin') : icon(nb.icon === 'inbox' ? 'folder' : 'book');
      return navRow('notebook:' + nb.id, nb.name, glyph, nb.count, '',
        'data-kind="notebook" data-ref="' + esc(nb.id) + tr('" title="右击可置顶、改名或删除"'));
    }).join('') || tr('<div class="empty" style="padding:10px 12px;text-align:left;font-size:11.5px">还没有笔记本</div>')) +
      sidebarMore('folders', shownFolders.length, state.notebooks.length));

    var shownTags = state.tags.slice(0, state.tagLimit);
    window.LNReactUI.renderRegion($('tags'), (shownTags.map(function (t) {
      var glyph = t.pinned
        ? '<svg class="pinmark" aria-hidden="true" style="color:' + esc(t.color || '#b2a0c7') + '"><use href="#i-pin"/></svg>'
        : '<span class="dot" style="background:' + esc(t.color || '#b2a0c7') + '"></span>';
      return '<button class="navrow ' + (state.scope === 'tag:' + t.name ? 'active' : '') + '" data-scope="tag:' + esc(t.name) + '" ' +
        'data-kind="tag" data-ref="' + esc(t.id) + tr('" title="右击可置顶、改名或删除">') +
        glyph + '<span title="' + esc(t.name) + '">' + esc(clampChars(t.name, NAV_LABEL_CHARS)) +
        '</span><span class="count">' + t.count + '</span></button>';
    }).join('') || tr('<div class="empty" style="padding:10px 12px;text-align:left;font-size:11.5px">还没有标签，点 ＋ 新建一个</div>')) +
      sidebarMore('tags', shownTags.length, state.tags.length));

    var trashBtn = document.querySelector('[data-scope="trash"]');
    if (trashBtn) trashBtn.classList.toggle('active', state.scope === 'trash');
    $('trashCount').textContent = st.trash || 0;

    $('searchNav').classList.toggle('active', state.searchActive && !settingsOpen());
    $('notesNav').classList.toggle('active', !state.searchActive && ['all', 'pinned', 'uncategorized', 'trash'].indexOf(state.scope) >= 0 && !settingsOpen());
    $('recentNav').classList.toggle('active', !state.searchActive && state.scope === 'recent' && !settingsOpen());
    $('aiNav').classList.toggle('active', !state.searchActive && state.scope === 'ai' && !settingsOpen());

    var opts = tr('<option value="">移动到…</option><option value="__none">未分类</option>') +
      state.notebooks.map(function (nb) {
        return '<option value="' + esc(nb.id) + '" title="' + esc(nb.name) + '">' +
          esc(clampChars(nb.name, NAV_LABEL_CHARS)) + '</option>';
      }).join('');
    window.LNReactUI.renderRegion($('batchMove'), opts);
  }

  function bindSidebar() {
    // 侧栏分类/标签同样按批展开。
    var library = document.querySelector('.library');
    if (library) {
      library.addEventListener('scroll', function () {
        if (library.scrollTop + library.clientHeight < library.scrollHeight - LOAD_AHEAD) return;
        if (state.folderLimit < state.notebooks.length) growSidebar('folders');
        else if (state.tagLimit < state.tags.length) growSidebar('tags');
      }, { passive: true });
      library.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-sidebar-more]');
        if (btn) growSidebar(btn.dataset.sidebarMore);
      });
    }
  }

  return { renderLibrary, bindSidebar };
}
