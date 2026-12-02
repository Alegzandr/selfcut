import { crc32 } from './crc32';

/**
 * CRC-32 of a Blob, off the main thread.
 *
 * A hand-off archive stores the rushes as they are, so the only pass over
 * their bytes is this checksum - up to 4 GiB of it. On the page that is
 * seconds of script between every frame the progress bar could have drawn. A
 * Blob crosses to a worker by reference, so nothing is copied to get it here.
 */

/** Page → worker: checksum this. `id` comes back on every reply about it. */
export interface CrcRequest {
  id: number;
  blob: Blob;
}

export type CrcReply =
  /** `bytes` more of the blob have been read since the last report. */
  | { id: number; type: 'progress'; bytes: number }
  | { id: number; type: 'done'; crc: number }
  | { id: number; type: 'failed'; detail: string };

/**
 * Bytes read between two progress reports. A stream hands over chunks of tens
 * of kilobytes, and a message per chunk would be thousands a second; this is
 * still several reports a second off any disk, which is also how often the
 * page gets to notice a cancel.
 */
const REPORT_EVERY_BYTES = 8 * 1024 * 1024;

const worker = self as unknown as {
  postMessage(message: CrcReply): void;
  onmessage: ((e: MessageEvent<CrcRequest>) => void) | null;
};

async function crcOf(id: number, blob: Blob): Promise<number> {
  let crc = 0;
  let unreported = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    crc = crc32(value, crc);
    unreported += value.length;
    if (unreported >= REPORT_EVERY_BYTES) {
      worker.postMessage({ id, type: 'progress', bytes: unreported });
      unreported = 0;
    }
  }
  if (unreported > 0) worker.postMessage({ id, type: 'progress', bytes: unreported });
  return crc;
}

worker.onmessage = (e) => {
  const { id, blob } = e.data;
  crcOf(id, blob).then(
    (crc) => worker.postMessage({ id, type: 'done', crc }),
    (err: unknown) =>
      worker.postMessage({
        id,
        type: 'failed',
        detail: err instanceof Error ? err.message : String(err),
      }),
  );
};
