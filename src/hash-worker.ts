// 哈希 worker：三级渐进——1=前 4KiB，2=前 1MiB，3=全流。SHA-512 截 16 字节（原版同参）
import { parentPort } from 'node:worker_threads';
import { openSync, readSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';

export interface HashJob { path: string; level: 1 | 2 | 3 }
export interface HashResult { ok: boolean; hash?: string; error?: string }

const CHUNK = 4 * 1024 * 1024;

parentPort!.on('message', (job: HashJob) => {
  let fd = -1;
  try {
    fd = openSync(job.path, 'r');
    const h = createHash('sha512');
    if (job.level === 3) {
      const buf = Buffer.allocUnsafe(CHUNK);
      let n = 0;
      for (;;) {
        n = readSync(fd, buf, 0, CHUNK, null);
        if (n <= 0) break;
        h.update(buf.subarray(0, n));
      }
    } else {
      const len = job.level === 1 ? 4096 : 1024 * 1024;
      const buf = Buffer.allocUnsafe(len);
      const n = readSync(fd, buf, 0, len, 0);
      if (n > 0) h.update(buf.subarray(0, n));
    }
    closeSync(fd);
    fd = -1;
    parentPort!.postMessage({ ok: true, hash: h.digest('hex').slice(0, 32) } satisfies HashResult);
  } catch (e) {
    if (fd >= 0) try { closeSync(fd); } catch { /* ignore */ }
    parentPort!.postMessage({ ok: false, error: String(e) } satisfies HashResult);
  }
});
