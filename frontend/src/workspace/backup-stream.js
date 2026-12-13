export async function readBackup(response, total, progress, incomplete) {
  const chunks = [];
  let received = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        chunks.push(part.value);
        received += part.value.byteLength;
        progress(received);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  } else {
    chunks.push(await response.blob());
  }
  const blob = new Blob(chunks, { type: 'application/zip' });
  const end = new DataView(await blob.slice(-22).arrayBuffer());
  if ((total && total !== blob.size) || end.byteLength !== 22 ||
      end.getUint32(0, true) !== 0x06054b50 || end.getUint16(20, true) !== 0 ||
      !end.getUint16(10, true) || end.getUint16(8, true) !== end.getUint16(10, true) ||
      (end.getUint32(16, true) !== 0xffffffff &&
       end.getUint32(16, true) + end.getUint32(12, true) !== blob.size - 22)) {
    throw new Error(incomplete);
  }
  return blob;
}
