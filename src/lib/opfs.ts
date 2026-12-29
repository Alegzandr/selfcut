/**
 * Scratch space in the origin private file system, used as the export's sink
 * when the browser cannot hand us a real file to write into.
 *
 * Without it, an export that could not open the save picker fell back to
 * building the whole MP4 in a single growing ArrayBuffer. That works for a
 * one-minute 1080p clip and cannot work for the exports people actually reach
 * for a preset like "120 fps · 4K" with: at ~134 Mbps a six-minute render is
 * ~6 GB in one contiguous allocation, and the render died with the browser's
 * raw "Array buffer allocation failed" partway through. Writing to OPFS instead
 * keeps memory flat whatever the length, and the finished file is still handed
 * back as a downloadable Blob.
 *
 * OPFS is private to the origin and invisible in the user's file system, so
 * nothing here can touch their documents.
 */

/**
 * Where scratch files live under the origin's private root. Exported because
 * the export worker re-opens the file by name rather than being handed the
 * handle: WebKit will not put a `FileSystemFileHandle` through `postMessage`
 * (it refuses the whole message with "The object can not be cloned."), and a
 * directory name and a filename are two strings every engine copies.
 */
export const SCRATCH_DIR = 'exports';

async function scratchDir(dir: string = SCRATCH_DIR): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (!root) return null;
    return await root.getDirectoryHandle(dir, { create: true });
  } catch {
    // No OPFS (older Safari), or storage denied in this context.
    return null;
  }
}

/**
 * How much more the origin may store, or null when the browser will not say.
 *
 * `estimate()` is deliberately vague (browsers round it, and pad it against
 * fingerprinting), so this is good for refusing a render that is clearly too
 * large and for nothing finer than that.
 */
export async function scratchRoom(): Promise<number | null> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (!estimate || typeof estimate.quota !== 'number') return null;
    return Math.max(0, estimate.quota - (estimate.usage ?? 0));
  } catch {
    return null;
  }
}

/**
 * Slack asked for on top of the estimated output: a tenth, because the
 * estimate comes from target bitrates an encoder only approximately holds,
 * plus a fixed part for the container's own overhead on a short render.
 */
const SCRATCH_MARGIN_RATIO = 0.1;
const SCRATCH_MARGIN_BYTES = 8 * 1024 * 1024;

/**
 * The two figures to show when a render of `estimatedBytes` cannot fit in
 * `room` bytes of scratch storage, or null when it fits. Pure, so the rule can
 * be tested without a file system.
 *
 * An unknown `room` never refuses: the estimate API is missing or denied on
 * browsers whose scratch storage works fine, and the write itself still
 * reports a full disk as what it is (`storageFull`).
 */
export function scratchShortfall(
  estimatedBytes: number,
  room: number | null,
  probe: ScratchProbe = 'unknown',
): { needed: number; available: number } | null {
  const needed = scratchNeeded(estimatedBytes);
  // The reservation is the browser actually setting the bytes aside, so it
  // outranks the estimate both ways. `estimate()` has been seen reporting a
  // kilobyte of room on an origin that had just been cleared and had gigabytes
  // free, which refused every export outright.
  if (probe === 'fits') return null;
  if (probe === 'full') return { needed, available: Math.min(room ?? 0, needed) };
  if (room === null) return null;
  return needed > room ? { needed, available: room } : null;
}

/** Bytes to set aside for a render estimated at `estimatedBytes`, margin included. */
export function scratchNeeded(estimatedBytes: number): number {
  return Math.ceil(estimatedBytes * (1 + SCRATCH_MARGIN_RATIO)) + SCRATCH_MARGIN_BYTES;
}

/**
 * What reserving the render's room in its scratch file said: it fit, the
 * browser refused it for lack of quota, or the check could not be made.
 */
export type ScratchProbe = 'fits' | 'full' | 'unknown';

/**
 * Ask the browser for `bytes` of room in the scratch file, then give it back.
 *
 * Unlike `estimate()`, which browsers round and pad and which can be plainly
 * wrong, growing a file is checked against the real quota. The write goes
 * through a writable stream that is aborted, never closed, so nothing is
 * committed and the file stays empty for the render. 'unknown' where the main
 * thread has no `createWritable` (older Safari), or on any error that is not
 * about quota.
 */
export async function probeScratchRoom(
  handle: FileSystemFileHandle,
  bytes: number,
): Promise<ScratchProbe> {
  const open = (handle as { createWritable?: () => Promise<FileSystemWritableFileStream> })
    .createWritable;
  if (typeof open !== 'function') return 'unknown';
  let writable: FileSystemWritableFileStream;
  try {
    writable = await open.call(handle);
  } catch (err) {
    return isQuotaError(err) ? 'full' : 'unknown';
  }
  try {
    await writable.truncate(bytes);
    return 'fits';
  } catch (err) {
    return isQuotaError(err) ? 'full' : 'unknown';
  } finally {
    await writable.abort().catch(() => undefined);
  }
}

export function isQuotaError(err: unknown): boolean {
  return !!err && (err as { name?: unknown }).name === 'QuotaExceededError';
}

/**
 * How long a scratch file is left alone after it was last written.
 *
 * The finished file is what the download reads from, and nothing tells the page
 * when a download is over - a multi-gigabyte transfer is still in flight long
 * after `click()` returns, possibly in another tab. A file untouched for this
 * long is not being rendered (a render writes continuously) and is past any
 * download a person would still be waiting on.
 */
export const SCRATCH_GRACE_MS = 10 * 60_000;

/** Web Lock held, shared, for as long as a render writes into a scratch file. */
const SCRATCH_LOCK_PREFIX = 'selfcut-export-scratch:';

export interface ScratchEntry {
  name: string;
  /** `File.lastModified`; 0 when it could not be read. */
  lastModified: number;
}

export interface ScratchSweepOptions {
  /** Names never removed: the export that is about to use, or just produced, them. */
  keep?: readonly string[];
  /**
   * Also spare the most recently written of the others. Set when a NEW export
   * starts: the previous one's file may still be downloading, and it is only
   * reclaimed once the new export has finished (see `startExport`).
   */
  keepNewest?: boolean;
}

/**
 * Which scratch files a sweep may remove. Pure, so the rules can be tested
 * without a file system: a file is spared if it is kept by name, locked by a
 * render in progress (in any tab), written within `SCRATCH_GRACE_MS`, or - with
 * `keepNewest` - the most recent of the others.
 */
export function scratchToSweep(
  entries: readonly ScratchEntry[],
  now: number,
  locked: ReadonlySet<string>,
  options: ScratchSweepOptions = {},
): string[] {
  const keep = new Set(options.keep ?? []);
  const candidates = entries.filter((e) => !keep.has(e.name) && !locked.has(e.name));
  let newest: ScratchEntry | null = null;
  if (options.keepNewest) {
    for (const e of candidates) if (!newest || e.lastModified > newest.lastModified) newest = e;
  }
  return candidates
    .filter((e) => e !== newest && now - e.lastModified >= SCRATCH_GRACE_MS)
    .map((e) => e.name);
}

/** Names of the scratch files a render holds the lock on, in any tab. */
async function lockedScratch(): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    const state = await navigator.locks?.query();
    for (const lock of state?.held ?? []) {
      if (lock.name?.startsWith(SCRATCH_LOCK_PREFIX)) {
        out.add(lock.name.slice(SCRATCH_LOCK_PREFIX.length));
      }
    }
  } catch {
    /* no Web Locks: the age rule alone protects files in use */
  }
  return out;
}

/**
 * Mark a scratch file as in use until the returned release is called. Without
 * Web Locks the release does nothing, and the age rule protects the file.
 */
async function lockScratch(name: string): Promise<() => void> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return () => {};
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    // Shared: two renders of one file name (two tabs) must not wait on each
    // other - the lock only has to be visible to `query()`.
    await new Promise<void>((granted, refused) => {
      locks
        .request(SCRATCH_LOCK_PREFIX + name, { mode: 'shared' }, () => {
          granted();
          return held;
        })
        .catch(refused);
    });
  } catch {
    return () => {};
  }
  return release;
}

/**
 * Delete leftover scratch files that nothing is using any more.
 *
 * A finished export's file is deliberately NOT deleted the moment the download
 * starts: the download reads from that very file, and a multi-gigabyte transfer
 * is still in flight long after `click()` returns. So the sweep is what
 * reclaims it - once the next export has finished, and at startup - and only
 * when it is neither locked by a render nor recently written (see
 * `scratchToSweep`): another tab may be rendering into, or downloading from, a
 * file this one knows nothing about.
 */
export async function sweepExportScratch(options: ScratchSweepOptions = {}): Promise<void> {
  const dir = await scratchDir();
  if (!dir) return;
  try {
    const entries: ScratchEntry[] = [];
    // `keys()` is async-iterable on the directory handle; a browser without it
    // simply keeps its scratch file until the origin's storage is cleared.
    for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
      const lastModified = await dir
        .getFileHandle(name)
        .then((handle) => handle.getFile())
        .then((file) => file.lastModified)
        .catch(() => 0);
      entries.push({ name, lastModified });
    }
    const locked = await lockedScratch();
    for (const name of scratchToSweep(entries, Date.now(), locked, options)) {
      await dir.removeEntry(name).catch(() => undefined);
    }
  } catch {
    /* best effort - a leftover costs disk, never correctness */
  }
}

/**
 * A writable scratch file for one export, or null when OPFS is unavailable.
 * The handle is structured-cloneable, so the export worker streams into it
 * directly and the main thread never sees the bytes.
 *
 * The file is locked as in use until `release` is called, which the export does
 * once it has settled; until then no sweep, in this tab or another, removes it.
 */
export async function openExportScratch(
  filename: string,
): Promise<{ handle: FileSystemFileHandle; name: string; release: () => void } | null> {
  const dir = await scratchDir();
  if (!dir) return null;
  // Locked before the file exists, so a sweep starting in another tab can never
  // see it unlocked.
  const release = await lockScratch(filename);
  try {
    // Sweep first: old exports' files can be gigabytes, and keeping them all
    // alongside the new one would multiply what the origin holds. The most
    // recent one is spared - it may still be downloading - and reclaimed once
    // this export has finished.
    await sweepExportScratch({ keep: [filename], keepNewest: true });
    const handle = await dir.getFileHandle(filename, { create: true });
    return { handle, name: filename, release };
  } catch {
    release();
    return null;
  }
}

/**
 * The scratch file of this name, re-opened wherever the caller is - the export
 * worker included, which is the point: it receives the name and finds the file
 * itself. Null when OPFS is not there or the file is not.
 */
export async function reopenExportScratch(name: string): Promise<FileSystemFileHandle | null> {
  const dir = await scratchDir();
  if (!dir) return null;
  try {
    return await dir.getFileHandle(name);
  } catch {
    return null;
  }
}

/** The finished scratch file, as a File ready to be downloaded. */
export async function readExportScratch(handle: FileSystemFileHandle): Promise<File> {
  return handle.getFile();
}

/**
 * Remove the scratch directory itself, not just its contents.
 *
 * Only the full data erase needs this: everywhere else the directory is worth
 * keeping, because the next export recreates it anyway. Best effort, like the
 * sweep - a directory that refuses to go holds no user data once it is empty.
 */
export async function removeExportScratch(): Promise<void> {
  try {
    const root = await navigator.storage?.getDirectory?.();
    await root?.removeEntry(SCRATCH_DIR, { recursive: true });
  } catch {
    /* no OPFS, or nothing there to remove */
  }
}

/**
 * Delete one scratch file by name: the leftover of a render that failed or was
 * cancelled.
 *
 * Nobody will ever download a file whose render did not finish, yet the sweep
 * spares the newest entry (it is usually a finished export still downloading) -
 * so the partial stayed on disk through the whole of the next render, two
 * multi-gigabyte files side by side on the devices with the least room.
 *
 * Retried, because the worker that held the file's sync access handle has only
 * just been terminated and the browser releases that lock on its own schedule.
 */
export async function discardExportScratch(name: string): Promise<void> {
  const dir = await scratchDir();
  if (!dir) return;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await dir.removeEntry(name);
      return;
    } catch (err) {
      if (err instanceof Error && err.name === 'NotFoundError') return;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}

/**
 * Where a clip handed over by another app is written while it arrives. Apart
 * from `exports`: its files follow another rule, see `sweepReceivedFiles`.
 */
const RECEIVED_DIR = 'received';

/** A file being received: written as it arrives, then read like any other. */
export interface ReceivedFile {
  /** Where the room can be checked with `probeScratchRoom`. Null in memory. */
  handle: FileSystemFileHandle | null;
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Everything has arrived. The bytes stay on disk for as long as the page. */
  finish(): Promise<Blob>;
  /** Give the room back, finished or not. */
  discard(): Promise<void>;
}

/**
 * Somewhere to put a file of up to a few gigabytes as it arrives.
 *
 * Private storage, or Blobs where there is none the page can write to: the
 * browser may move those to disk by itself, and it is all that is left.
 *
 * The lock is held until the page goes away, not until the last write: the open
 * project decodes from this very file, even once the library has its own copy.
 */
export async function openReceivedFile(): Promise<ReceivedFile> {
  const dir = await scratchDir(RECEIVED_DIR);
  if (dir) {
    // Not the name the other app gave: it has no business in a path.
    const name = crypto.randomUUID();
    const release = await lockScratch(`${RECEIVED_DIR}/${name}`);
    try {
      const handle = await dir.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      return {
        handle,
        write: (chunk) => writable.write(chunk),
        finish: async () => {
          await writable.close();
          return handle.getFile();
        },
        discard: async () => {
          await writable.abort().catch(() => undefined);
          await dir.removeEntry(name).catch(() => undefined);
          release();
        },
      };
    } catch (err) {
      await dir.removeEntry(name).catch(() => undefined);
      release();
      if (isQuotaError(err)) throw err;
    }
  }
  let parts: Blob[] = [];
  return {
    handle: null,
    write: async (chunk) => void parts.push(new Blob([chunk])),
    finish: async () => new Blob(parts),
    discard: async () => void (parts = []),
  };
}

/**
 * Delete the received files no page is using any more, at startup.
 *
 * No age rule here, unlike exports: nothing outside the page reads them, so the
 * lock says it all. Without Web Locks nothing does, and they are left alone.
 * They also stay where `libraryHasCopies` says no: see `databaseCopiesFiles`.
 */
export async function sweepReceivedFiles(libraryHasCopies: () => Promise<boolean>): Promise<void> {
  if (!navigator.locks) return;
  const dir = await scratchDir(RECEIVED_DIR);
  if (!dir) return;
  try {
    const names: string[] = [];
    for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
    // Asked after the listing: a file is locked before it exists, so one that
    // was listed and is in use is in here.
    const locked = await lockedScratch();
    const unused = names.filter((name) => !locked.has(`${RECEIVED_DIR}/${name}`));
    if (unused.length === 0 || !(await libraryHasCopies())) return;
    for (const name of unused) await dir.removeEntry(name).catch(() => undefined);
  } catch {
    /* best effort - a leftover costs disk, never correctness */
  }
}
