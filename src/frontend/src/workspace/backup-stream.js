export async function readBackup(response, total, progress, incomplete, writer = null, signal = null, bufferLimit = 128 << 20) {
  const chunks = [];
  let received = 0;
  let tail = new Uint8Array(0);
  const reader = response.body?.getReader?.();
  function checkSize(bytes) {
    if ((!reader || !writer) && bytes > bufferLimit) {
      throw Object.assign(new Error('Backup exceeds buffer limit'), {code:'backup_too_large'});
    }
  }
  try {
    checkSize(total);
    if (reader) {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        signal?.throwIfAborted?.();
        checkSize(received + part.value.byteLength);
        if (writer) {
          const suffix = part.value.subarray(-22);
          const next = new Uint8Array(Math.min(22, tail.length + suffix.length));
          next.set(tail.subarray(tail.length + suffix.length - next.length));
          next.set(suffix, next.length - suffix.length);
          tail = next;
          await writer.write(part.value);
        } else {
          chunks.push(part.value);
        }
        received += part.value.byteLength;
        progress(received);
      }
    } else {
      const body = await response.blob();
      received = body.size;
      checkSize(received);
      if (writer) {
        tail = new Uint8Array(await body.slice(-22).arrayBuffer());
        await writer.write(body);
      } else chunks.push(body);
    }
    const blob = writer ? null : new Blob(chunks, { type: 'application/zip' });
    const end = new DataView(writer ? tail.buffer : await blob.slice(-22).arrayBuffer());
    if ((total && total !== received) || !validEnd(end, received)) throw new Error(incomplete);
    signal?.throwIfAborted?.();
    if (writer) await writer.close();
    return blob || { size: received };
  } catch (error) {
    await writer?.abort().catch(() => {});
    await reader?.cancel().catch(() => {});
    throw error;
  } finally {
    reader?.releaseLock();
  }
}

function validEnd(end, size) {
  return end.byteLength === 22 && end.getUint32(0, true) === 0x06054b50 &&
    end.getUint16(20, true) === 0 && end.getUint16(10, true) > 0 &&
    end.getUint16(8, true) === end.getUint16(10, true) &&
    (end.getUint32(16, true) === 0xffffffff ||
     end.getUint32(16, true) + end.getUint32(12, true) === size - 22);
}
