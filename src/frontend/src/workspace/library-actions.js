export function createLibraryActions({
  state, $, tr, api, toast, metaChanged, openForm, closeForm, closeCtxMenu, findBy, showCtxMenu, pluginMenuAction
}) {
  function openNotebookMenu(id, x, y) {
    var nb = findBy(state.notebooks, id);
    if (!nb) return;
    showCtxMenu(nb.name + ' · ' + nb.count + tr(' 篇'), [
      { label: nb.pinned ? tr('取消置顶') : tr('置顶'), icon: 'pin', action: function () { toggleNotebookPin(nb); } },
      { label: tr('修改名称'), icon: 'pencil', action: function () { renameNotebook(nb); } },
      { sep: true },
      { label: tr('删除'), icon: 'trash', danger: true, action: function () { deleteNotebook(nb); } },
      pluginMenuAction('notebook', nb, x, y)
    ], x, y);
  }

  function openTagMenu(id, x, y) {
    var t = findBy(state.tags, id);
    if (!t) return;
    showCtxMenu('# ' + t.name + ' · ' + t.count + tr(' 篇'), [
      { label: t.pinned ? tr('取消置顶') : tr('置顶'), icon: 'pin', action: function () { toggleTagPin(t); } },
      { label: tr('修改名称'), icon: 'pencil', action: function () { renameTag(t); } },
      { sep: true },
      { label: tr('删除'), icon: 'trash', danger: true, action: function () { deleteTag(t); } }
    ], x, y);
  }

  function createNotebook() {
    openForm({
      title: tr('新建笔记本'), label: tr('笔记本名称'), placeholder: tr('例如：产品设计'), confirmText: tr('创建'),
      onSubmit: function (name) {
        if (state.notebooks.some(function (x) { return x.name.toLowerCase() === name.toLowerCase(); })) {
          return Promise.reject(new Error(tr('已存在同名笔记本')));
        }
        return api('/notebooks', { method: 'POST', body: { name: name } }).then(function (nb) {
          closeForm();
          state.scope = 'notebook:' + nb.id;
          state.query = ''; $('search').value = '';
          return metaChanged(tr('已创建「') + nb.name + tr('」'));
        });
      }
    });
  }

  function createTag() {
    openForm({
      title: tr('新增标签'), label: tr('标签名称'), placeholder: tr('例如：架构'), confirmText: tr('创建'),
      hint: tr('标签可以用来给笔记归类；AI 写入时带上同名标签，也会自动归到这一类。'),
      onSubmit: function (name) {
        if (state.tags.some(function (x) { return x.name.toLowerCase() === name.toLowerCase(); })) {
          return Promise.reject(new Error(tr('已存在同名标签')));
        }
        return api('/tags', { method: 'POST', body: { name: name } }).then(function (tag) {
          closeForm();
          state.scope = 'tag:' + tag.name;
          state.query = ''; $('search').value = '';
          return metaChanged(tr('已新增标签「') + tag.name + tr('」'));
        });
      }
    });
  }

  function toggleNotebookPin(nb) {
    closeCtxMenu();
    return api('/notebooks/' + encodeURIComponent(nb.id), { method: 'PATCH', body: { pinned: !nb.pinned } })
      .then(function () { return metaChanged(nb.pinned ? tr('已取消置顶') : tr('已置顶「') + nb.name + tr('」')); })
      .catch(function (err) { toast(err.message); });
  }

  function renameNotebook(nb) {
    closeCtxMenu();
    openForm({
      title: tr('修改笔记本名称'), label: tr('新名称'), value: nb.name, confirmText: tr('保存'),
      onSubmit: function (name) {
        return api('/notebooks/' + encodeURIComponent(nb.id), { method: 'PATCH', body: { name: name } })
          .then(function (updated) { closeForm(); return metaChanged(tr('已重命名为「') + updated.name + tr('」')); });
      }
    });
  }

  function deleteNotebook(nb) {
    closeCtxMenu();
    openForm({
      title: tr('删除笔记本'), mode: 'confirm', danger: true, confirmText: tr('删除'),
      hint: tr('将删除「') + nb.name + tr('」。其中的 ') + nb.count + tr(' 篇笔记不会丢失，会变为「未分类」。'),
      onSubmit: function () {
        return api('/notebooks/' + encodeURIComponent(nb.id), { method: 'DELETE' }).then(function () {
          closeForm();
          if (state.scope === 'notebook:' + nb.id) state.scope = 'all';
          return metaChanged(tr('已删除笔记本「') + nb.name + tr('」'));
        });
      }
    });
  }

  function toggleTagPin(t) {
    closeCtxMenu();
    return api('/tags/' + encodeURIComponent(t.id), { method: 'PATCH', body: { pinned: !t.pinned } })
      .then(function () { return metaChanged(t.pinned ? tr('已取消置顶') : tr('已置顶 #') + t.name); })
      .catch(function (err) { toast(err.message); });
  }

  function renameTag(t) {
    closeCtxMenu();
    openForm({
      title: tr('修改标签名称'), label: tr('新名称'), value: t.name, confirmText: tr('保存'),
      hint: tr('改名后，使用这个标签的笔记会继续保留关联。'),
      onSubmit: function (name) {
        return api('/tags/' + encodeURIComponent(t.id), { method: 'PATCH', body: { name: name } })
          .then(function (updated) {
            closeForm();
            if (state.scope === 'tag:' + t.name) state.scope = 'tag:' + updated.name;
            return metaChanged(tr('已重命名为 #') + updated.name);
          });
      }
    });
  }

  function deleteTag(t) {
    closeCtxMenu();
    openForm({
      title: tr('删除标签'), mode: 'confirm', danger: true, confirmText: tr('删除'),
      hint: tr('「') + t.name + tr('」会从 ') + t.count + tr(' 篇笔记上移除，笔记本身不会删除。'),
      onSubmit: function () {
        return api('/tags/' + encodeURIComponent(t.id), { method: 'DELETE' }).then(function () {
          closeForm();
          if (state.scope === 'tag:' + t.name) state.scope = 'all';
          return metaChanged(tr('已删除标签「') + t.name + tr('」'));
        });
      }
    });
  }

  function bindLibraryActions() {
    $('newFolder').addEventListener('click', createNotebook);
    $('newTag').addEventListener('click', createTag);
  }

  return { openNotebookMenu, openTagMenu, bindLibraryActions };
}
