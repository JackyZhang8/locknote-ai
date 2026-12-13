export function createWriteCoordinator({
  writes, performSave, hasUnsaved, toast, tr
}) {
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

  function runHistoryWrite(operation) {
    writes.history = operation().finally(() => { writes.history = null; });
    return writes.history;
  }

  return { flushSave, savedThen, reportActionError, runHistoryWrite };
}
