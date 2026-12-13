export function createMcpDrawer({
  state, $, window, api, tr, i18n, esc, dateLabel, toast
}) {
  function openDrawer(tab) {
    $('drawer').classList.add('show');
    $('drawerOverlay').classList.add('show');
    if (tab) return setTab(tab);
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
    if (tab === 'activity') return loadActivity();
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

  let activityVersion = 0;
  function loadActivity() {
    const version = ++activityVersion;
    return api('/activity?limit=40').then(function (res) {
      if (version !== activityVersion) return;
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
    }[a.kind] || esc(a.kind);
    var title = a.noteTitle ? tr('《') + '<b>' + esc(a.noteTitle) + '</b>' + tr('》') : '';
    var tool = a.tool ? '<span style="color:#9aa593"> · ' + esc(a.tool) + '</span>' : '';
    return label + title + tool;
  }

  function bindDrawer() {
    $('connectBtn').addEventListener('click', function () { openDrawer('connect'); });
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
  }

  return { openDrawer, closeDrawer, loadActivity, renderDrawerContent, clientSnippet, bindDrawer };
}
