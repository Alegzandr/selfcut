import { CompanionError, companionFetch, companionJson, type Connection } from './connection';
import type { ConvertStatus } from './protocol';

/**
 * Turn a source the browser cannot read into one it can, with the Companion's
 * ffmpeg. The original stays where it is and nothing about it changes: what
 * comes back is a stand-in to edit with.
 */

export interface ConvertOptions {
  /** 0..1 */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

const POLL_MS = 400;

/** Convert a file the page holds. */
export async function convertWithCompanion(
  connection: Connection,
  file: File,
  options: ConvertOptions = {},
): Promise<File> {
  const response = await companionFetch(connection, '/v1/convert', {
    method: 'POST',
    // The File itself: the browser streams it off the disk, whatever its size.
    body: file,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    },
    signal: options.signal,
  });
  const { id } = (await response.json()) as { id: string };
  return collectConversion(connection, id, file, options);
}

/** Convert a file on the Companion's side, without it ever travelling here first. */
export async function convertMediaItem(
  connection: Connection,
  mediaId: string,
  source: { name: string; lastModified: number },
  options: ConvertOptions = {},
): Promise<File> {
  const { id } = await companionJson<{ id: string }>(
    connection,
    `/v1/media/${encodeURIComponent(mediaId)}/convert`,
    { method: 'POST', signal: options.signal },
  );
  return collectConversion(connection, id, source, options);
}

async function collectConversion(
  connection: Connection,
  id: string,
  source: { name: string; lastModified: number },
  { onProgress, signal }: ConvertOptions,
): Promise<File> {
  const route = `/v1/convert/${encodeURIComponent(id)}`;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const status = await companionJson<ConvertStatus>(connection, route, { signal });
      if (status.state === 'failed') {
        throw new CompanionError(
          'convert_failed',
          status.error || `"${source.name}" could not be converted.`,
        );
      }
      onProgress?.(status.state === 'done' ? 1 : status.progress);
      if (status.state === 'done') {
        const response = await companionFetch(connection, `${route}/file`, { signal });
        // As a blob, which the browser may keep on disk: this can be gigabytes.
        const blob = await response.blob();
        return new File([blob], status.name ?? source.name, {
          type: blob.type,
          lastModified: source.lastModified,
        });
      }
      await pause(POLL_MS, signal);
    }
  } finally {
    // Success included: the Companion keeps the file until it is told to let go.
    companionFetch(connection, route, { method: 'DELETE' }).catch(() => {});
  }
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', aborted);
      resolve();
    }
    function aborted() {
      clearTimeout(timer);
      reject(signal!.reason as Error);
    }
    signal?.addEventListener('abort', aborted, { once: true });
  });
}
