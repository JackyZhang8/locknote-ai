import { readBackup } from './backup-stream.js';

export function createLibraryTransfers({ $, tr, fmt, toast, refreshAll, renderSettingsInfo }) {
  let disposed = false;
  let stopExport, stopTrash, importController, refreshTimer;

  function dispose() {
    disposed = true;
    clearTimeout(refreshTimer);
    stopExport?.();
    stopTrash?.();
    importController?.abort();
  }

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  // 整库导出：流式读取响应体，边下载边推进进度条，而不是立刻弹一个空白标签页。
  function exportBackup() {
    if (disposed || stopExport) return;
    var overlay = $('exportOverlay');
    var bar = $('exportBar');
    var stage = $('exportStage');
    var pctEl = $('exportPct');
    var bytesEl = $('exportBytes');
    var cancelBtn = $('exportCancel');
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var track = overlay.querySelector('.progress-track');
    var cancelled = false;
    var closed = false;
    let completed = false;
    stopExport = onCancel;
    var started = Date.now();
    // 第一个字节到达前给出「仍在干活」的持续反馈，而不是一条静止的进度条。
    var ticker = setInterval(function () {
      if (!closed) bytesEl.textContent = fmt('已用时 {0}s', ((Date.now() - started) / 1000).toFixed(1));
    }, 200);

    function close() {
      if (closed) return;
      closed = true;
      clearInterval(ticker);
      stopExport = null;
      track.classList.remove('pending');
      overlay.classList.remove('show');
      cancelBtn.removeEventListener('click', onCancel);
    }
    function onCancel() {
      if (closed) return;
      if (completed) return close();
      cancelled = true;
      if (controller) controller.abort();
      close();
      if (!disposed) toast(tr('已取消导出'));
    }
    function progress(value, bytes, text) {
      if (closed) return;
      var v = Math.max(0, Math.min(100, Math.round(value)));
      bar.style.width = v + '%';
      pctEl.textContent = v + '%';
      if (bytes != null) bytesEl.textContent = formatBytes(bytes);
      if (text) stage.textContent = text;
    }

    overlay.classList.add('show');
    bar.classList.remove('done');
    track.classList.add('pending');
    cancelBtn.addEventListener('click', onCancel);
    progress(6, 0, tr('正在读取笔记并打包…'));

    var init = controller ? { signal: controller.signal } : {};
    const picker = globalThis.showSaveFilePicker;
    let target;
    return Promise.resolve().then(async () => {
      if (typeof picker === 'function') {
        try {
          target = await picker.call(globalThis, { suggestedName: 'locknote-ai-' + started + '.zip' });
        } catch (error) {
          if (error.name === 'AbortError') return onCancel();
          if (error.name !== 'SecurityError' && error.name !== 'NotSupportedError') throw error;
        }
      }
      if (cancelled) return;
      const res = await fetch('/api/export?format=markdown', init);
      if (cancelled) return;
      if (!res.ok) throw new Error(fmt('导出失败 {0}', res.status));
      var disposition = res.headers.get('Content-Disposition') || '';
      var match = /filename="?([^";]+)"?/.exec(disposition);
      var filename = target?.name || (match ? match[1] : 'locknote-ai-backup.zip');
      var total = res.headers.get('Content-Encoding') ? 0 : Number(res.headers.get('Content-Length')) || 0;
      var noteCount = Number(res.headers.get('X-Export-Notes')) || 0;
      clearInterval(ticker);
      track.classList.remove('pending');
      if (noteCount) stage.textContent = fmt('正在打包 {0} 篇笔记…', noteCount);

      function finishBlob(blob) {
        if (cancelled) return;
        progress(100, blob.size, tr('打包完成，正在保存…'));
        bar.classList.add('done');
        if (!target) {
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          try { a.click(); } finally {
            document.body.removeChild(a);
            setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
          }
        }
        completed = true;
        toast(fmt('已导出 {0}', filename));
        setTimeout(close, 900);
      }

      return readBackup(res, total, function (received) {
        var value = total ? 8 + 87 * received / total
          : 8 + 84 * (1 - Math.exp(-received / (3 * 1024 * 1024)));
        progress(Math.min(95, value), received, tr('正在生成备份文件…'));
      }, tr('备份文件不完整，请重新导出'), await target?.createWritable(), controller?.signal).then(finishBlob);
    }).catch(function (err) {
      if (cancelled) return;
      controller?.abort();
      close();
      toast(err.code === 'backup_too_large' ? tr('备份超过 128 MiB，请改用数据库备份或支持流式保存的浏览器。') : err.message || tr('导出失败'));
    });
  }

  // 清空回收站：服务端逐篇独立事务 + NDJSON 进度流。取消只停止后续删除，
  // 已提交的删除保留，剩余笔记仍在回收站（这正是独立事务想要的效果）。
  function emptyTrashWithProgress() {
    if (disposed || stopTrash) return;
    stopTrash = onCancel;
    var overlay = $('trashOverlay');
    var bar = $('trashBar');
    var stage = $('trashStage');
    var pctEl = $('trashPct');
    var metaEl = $('trashMeta');
    var cancelBtn = $('trashCancel');
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var cancelled = false, closed = false, finished = false, failure = '';
    var deleted = 0, total = 0, remaining = 0;

    function close() {
      if (closed) return;
      closed = true;
      stopTrash = null;
      overlay.classList.remove('show');
      cancelBtn.removeEventListener('click', onCancel);
    }
    function progress(d, t, text) {
      deleted = d; total = t;
      var pct = finished ? 100 : (t > 0 ? Math.min(99, Math.round(d / t * 100)) : 0);
      bar.style.width = pct + '%';
      pctEl.textContent = pct + '%';
      metaEl.textContent = fmt('已清理 {0} / {1} 篇', d, t);
      if (text) stage.textContent = text;
    }
    function syncAfterTrash() {
      if (disposed) return;
      return refreshAll().then(function () { if (!disposed) renderSettingsInfo(); }).catch(function () {});
    }
    function onCancel() {
      if (closed) return;
      if (finished && !disposed) return close();
      cancelled = true;
      if (controller) controller.abort();
      close();
      if (disposed) return;
      toast(fmt('已取消 · 已清理 {0} 篇，剩余 {1} 篇仍在回收站',
        deleted, remaining));
      // 服务端可能还在收尾当前这一篇，稍等再刷新列表。
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(syncAfterTrash, 300);
    }
    function consume(line) {
      if (cancelled || !line || !line.trim()) return;
      const invalid = tr('清空回收站失败');
      if (finished || failure) throw new Error(failure || invalid);
      let p;
      try { p = JSON.parse(line); } catch { throw new Error(invalid); }
      if (p?.error || p?.cancelled === true) {
        failure = typeof p.error === 'string' ? tr(p.error) : tr('已停止');
        return;
      }
      if (![p?.total, p?.deleted, p?.remaining].every(count => Number.isSafeInteger(count) && count >= 0) ||
          p.deleted + p.remaining > p.total || p.deleted < deleted) throw new Error(invalid);
      total = p.total;
      deleted = p.deleted;
      remaining = p.remaining;
      finished = p.done === true && remaining === 0;
      var text = finished ? tr('回收站已清空') : fmt('正在逐篇永久删除…（剩余 {0} 篇）', remaining);
      progress(deleted, total, text);
    }
    async function readStream(res) {
      if (!res.body || !res.body.getReader) {
        return res.text().then(function (text) { text.split('\n').forEach(consume); });
      }
      var reader = res.body.getReader();
      var decoder = new TextDecoder('utf-8');
      var buf = '';
      try {
        while (!cancelled) {
          const part = await reader.read();
          if (part.done) {
            consume(buf + decoder.decode());
            return;
          }
          buf += decoder.decode(part.value, { stream: true });
          var parts = buf.split('\n');
          buf = parts.pop();
          parts.forEach(consume);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }

    overlay.classList.add('show');
    bar.classList.remove('done');
    cancelBtn.addEventListener('click', onCancel);
    progress(0, 0, tr('正在读取回收站…'));

    var init = { method: 'POST' };
    if (controller) init.signal = controller.signal;
    return fetch('/api/trash/empty-stream', init).then(function (res) {
      if (!res.ok) throw new Error(fmt('清空失败 {0}', res.status));
      return readStream(res);
    }).then(function () {
      if (cancelled) return;
      if (failure || !finished) {
        close();
        toast(failure || tr('清空回收站失败'));
        return syncAfterTrash();
      }
      progress(deleted, total || deleted, tr('回收站已清空'));
      bar.classList.add('done');
      toast(fmt('回收站已清空 · 共清理 {0} 篇', deleted));
      setTimeout(close, 700);
      return syncAfterTrash();
    }).catch(function (err) {
      if (cancelled) return;
      controller?.abort();
      close();
      toast(err.message || tr('清空回收站失败'));
      return syncAfterTrash();
    });
  }

  var importingFiles = false;
  async function importNoteFiles(files) {
    if (disposed || !files.length || importingFiles) return;
    if (files.some(function (file) { return !/\.(md|markdown|txt|zip)$/i.test(file.name); })) { toast(tr('只支持 Markdown 或 ZIP')); return; }
    importingFiles = true;
    importController = new AbortController();
    $('importPick').disabled = true;
    const status = $('importStatus');
    let failure = tr('导入失败');
    try {
      const form = new FormData();
      files.forEach(file => form.append('files', file, file.name));
      status.textContent = tr('正在导入…') + ' ' + files.length + ' · ' + formatBytes(files.reduce((sum, file) => sum + file.size, 0));
      failure = tr('导入结果未知，请刷新核对后再重试');
      const response = await fetch('/api/import?atomic=1&duplicates=' + encodeURIComponent($('importDuplicates').value), { method: 'POST', body: form, signal: importController.signal });
      if (disposed) return;
      status.textContent = tr('正在核对导入结果…');
      if (!response.ok) {
        if (response.status === 413) failure = tr('导入文件过大');
        if (response.status === 507) failure = tr('磁盘空间不足，请释放空间后重试。');
        const detail = await response.json();
        if (disposed) return;
        if (typeof detail?.error === 'string' && detail.error) failure = tr(detail.error);
        status.textContent = failure;
        toast(failure);
        return;
      }
      const res = await response.json();
      if (disposed) return;
      if (![res?.created, res?.updated ?? 0, res?.skipped].every(count => Number.isSafeInteger(count) && count >= 0) ||
          (res.errors != null && !Array.isArray(res.errors))) throw new Error(failure);
      const msg = tr('已导入 ') + res.created + tr(' 篇笔记') + ' · ' + tr('更新') + ' ' + (res.updated || 0) + ' · ' + tr('跳过') + ' ' + res.skipped + ' · ' + tr('失败') + ' ' + (res.errors || []).length;
      status.textContent = msg;
      failure = msg + ' · ' + tr('列表刷新失败，请手动刷新');
      await refreshAll({ keepSelection: true });
      if (disposed) return;
      renderSettingsInfo();
      toast(msg);
    } catch {
      if (disposed) return;
      status.textContent = failure;
      toast(failure);
    } finally {
      if (!disposed) $('importPick').disabled = false;
      importController = null;
      importingFiles = false;
    }
  }

  return { exportBackup, emptyTrashWithProgress, importNoteFiles, dispose };
}
