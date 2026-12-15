export function createWriteCoordinator({
  writes, performSave, hasUnsaved, toast, tr
}) {
  async function flushSave() {
    if (writes.external) return writes.external.then(flushSave, flushSave);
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

  async function runExternalWrite(operation) {
    if (writes.saving || writes.external) throw new Error(tr('笔记正在写入，请稍后重试'));
    try {
      writes.external = Promise.resolve().then(operation);
      return await writes.external;
    } finally {
      writes.external = null;
    }
  }

  return { flushSave, savedThen, reportActionError, runExternalWrite };
}
