/**
 * A minimal ZIP writer: stored entries (no compression), built as Blob parts.
 *
 * Stored on purpose. Everything that goes into a hand-off folder is already
 * compressed (video, the rushes) or barely compressible (PCM audio), so
 * deflate would cost seconds of CPU for a few percent, and a stored entry can
 * keep a `File` as a Blob part instead of copying it into memory. Only the CRC
 * has to read the bytes, and it reads them as a stream, in a worker.
 *
 * No ZIP64: an archive past 4 GiB is refused up front with `ZipTooLargeError`
 * rather than written with sizes that wrap around.
 */

import { crc32 } from './crc32';
import type { CrcReply, CrcRequest } from './crcWorker';

export interface ZipEntry {
  /** Path inside the archive, forward slashes. */
  name: string;
  data: Blob;
}

/** The most a ZIP without ZIP64 can hold: its sizes and offsets are 32-bit. */
export const MAX_ZIP_BYTES = 0xffff_ffff;

export class ZipTooLargeError extends Error {
  constructor() {
    super('zip-too-large');
    this.name = 'ZipTooLargeError';
  }
}

export { crc32 };

/** The main-thread checksum: the small entries, and every entry with no worker. */
async function crcOnPage(
  blob: Blob,
  isCanceled: () => boolean,
  onBytes: (n: number) => void,
): Promise<number> {
  let crc = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    if (isCanceled()) {
      await reader.cancel();
      throw canceled();
    }
    const { done, value } = await reader.read();
    if (done) return crc;
    crc = crc32(value, crc);
    onBytes(value.length);
  }
}

function canceled(): DOMException {
  return new DOMException('canceled', 'AbortError');
}

/**
 * Below this an entry is checksummed where it stands: the XML and the README
 * are a few kilobytes, and a round trip to a worker costs more than they do.
 */
const WORKER_MIN_BYTES = 1024 * 1024;

/**
 * Checksums for one archive, in a worker where there is one.
 *
 * The worker is started by the first entry large enough to want it and kept
 * for the rest of the archive. Anything that goes wrong with it - no `Worker`
 * at all (the unit tests), a script that fails to load, an unreadable message -
 * sends that entry and every later one back through the page's own loop: a
 * slower archive, never a failed one.
 */
class BlobChecksummer {
  private worker: Worker | null = null;
  private usable = typeof Worker !== 'undefined';
  private nextId = 0;

  async crc(blob: Blob, isCanceled: () => boolean, onBytes: (n: number) => void): Promise<number> {
    if (blob.size < WORKER_MIN_BYTES || !this.usable) return crcOnPage(blob, isCanceled, onBytes);
    let reported = 0;
    try {
      return await this.crcInWorker(blob, isCanceled, (n) => {
        reported += n;
        onBytes(n);
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      console.warn('[handoff] checksum worker unavailable, checksumming on the page:', err);
      this.usable = false;
      this.close();
      // The entry starts over, so what the worker had counted is taken back.
      onBytes(-reported);
      return crcOnPage(blob, isCanceled, onBytes);
    }
  }

  private crcInWorker(
    blob: Blob,
    isCanceled: () => boolean,
    onBytes: (n: number) => void,
  ): Promise<number> {
    const worker = (this.worker ??= new Worker(new URL('./crcWorker.ts', import.meta.url), {
      type: 'module',
    }));
    const id = this.nextId++;
    return new Promise<number>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<CrcReply>) => {
        const msg = e.data;
        if (msg.id !== id) return;
        if (msg.type === 'done') resolve(msg.crc);
        else if (msg.type === 'failed') reject(new Error(msg.detail));
        else if (isCanceled()) {
          // The worker is mid-read and has no way to be asked to stop, so it
          // is ended with the archive it was working for.
          this.close();
          reject(canceled());
        } else onBytes(msg.bytes);
      };
      worker.onerror = (e) => {
        e.preventDefault?.();
        reject(new Error(e.message || 'checksum worker failed'));
      };
      worker.onmessageerror = () => reject(new Error('checksum worker reply could not be read'));
      const request: CrcRequest = { id, blob };
      worker.postMessage(request);
    });
  }

  close(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}

/** DOS date and time fields for `date`, as ZIP stores them. */
function dosDateTime(date: Date): { time: number; date: number } {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/**
 * Build the archive. Entry names are UTF-8 (flag bit 11), so a rush called
 * "plan séquence.mov" keeps its accents in every unzipper since 2007.
 */
export async function buildZip(
  entries: readonly ZipEntry[],
  isCanceled: () => boolean = () => false,
  onProgress?: (value: number) => void,
  now = new Date(),
): Promise<Blob> {
  const total = entries.reduce((n, e) => n + e.data.size + 128 + e.name.length * 3, 22);
  if (total > MAX_ZIP_BYTES) throw new ZipTooLargeError();

  const encoder = new TextEncoder();
  const { time, date } = dosDateTime(now);
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  const bytes = entries.reduce((n, e) => n + e.data.size, 0) || 1;
  let read = 0;

  const checksummer = new BlobChecksummer();
  try {
    for (const entry of entries) {
      // Asked here as well as inside the checksum: a worker only reports every
      // few megabytes, so a small entry would otherwise never look.
      if (isCanceled()) throw canceled();
      const name = encoder.encode(entry.name);
      const crc = await checksummer.crc(entry.data, isCanceled, (n) => {
        read += n;
        onProgress?.(read / bytes);
      });
      const size = entry.data.size;

      const local = new Uint8Array(30 + name.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true); // version needed
      lv.setUint16(6, 0x0800, true); // UTF-8 names
      lv.setUint16(8, 0, true); // stored
      lv.setUint16(10, time, true);
      lv.setUint16(12, date, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, name.length, true);
      lv.setUint16(28, 0, true);
      local.set(name, 30);
      parts.push(local, entry.data);

      const record = new Uint8Array(46 + name.length);
      const cv = new DataView(record.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true); // version made by
      cv.setUint16(6, 20, true); // version needed
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, time, true);
      cv.setUint16(14, date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);
      record.set(name, 46);
      central.push(record);

      offset += local.length + size;
    }
  } finally {
    checksummer.close();
  }

  const centralSize = central.reduce((n, r) => n + r.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}
