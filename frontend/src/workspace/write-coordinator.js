export function createWriteCoordinator({
  writes, performSave, hasUnsaved, toast, tr
}) {
  async function flushSave() {
    if (writes.history) return writes.history.then(flushSave, flushSave);
    if (writes.saving) return writes.saving.then(flushSave);
    try {
      writes.saving = performSave();
      await writes.saving;
    } finally {
      writes.saving = null;
    }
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

  async function runHistoryWrite(operation) {
    try {
      writes.history = operation();
      return await writes.history;
    } finally {
      writes.history = null;
    }
  }

  return { flushSave, savedThen, reportActionError, runHistoryWrite };
}
