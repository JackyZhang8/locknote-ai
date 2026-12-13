export function createContextMenu({
  $, icon, esc, window, document
}) {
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

  function contextOpen() {
    return ctxItems.length > 0;
  }

  function bindContextMenu({ openNotebookMenu, openTagMenu, openNoteMenu, signal }) {
    // 右键菜单：点别处、滚动、改窗口大小都收起
    document.addEventListener('click', function (e) {
      if (!ctxItems.length) return;
      if (e.target.closest('#ctxMenu')) return;
      closeCtxMenu();
    }, { signal });
    $('ctxItems').addEventListener('click', function (e) {
      var b = e.target.closest('[data-cmi]');
      if (!b) return;
      e.stopPropagation();
      var it = ctxItems[Number(b.dataset.cmi)];
      if (it && it.action) it.action();
    }, { signal });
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
    }, { signal });
    window.addEventListener('resize', closeCtxMenu, { signal });
    window.addEventListener('scroll', function () { if (ctxItems.length) closeCtxMenu(); }, { capture: true, signal });
  }

  return { showCtxMenu, closeCtxMenu, contextOpen, bindContextMenu };
}
