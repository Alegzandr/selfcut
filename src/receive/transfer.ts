import type { LoopbackPermission } from '../lib/loopback';
import {
  isQuotaError,
  probeScratchRoom,
  scratchNeeded,
  scratchRoom,
  scratchShortfall,
  type ReceivedFile,
} from '../lib/opfs';
import { clipFileName, type ReceiveLink } from './link';

/** Fetching the clip a link points at. Knows nothing of projects or dialogs. */

export type ReceiveFailure =
  /** The link was used, is too old, or was never a good one. */
  | 'expired'
  /** The browser refuses this page access to the apps of this device. */
  | 'blocked'
  /** Nothing answered on the port. */
  | 'unreachable'
  /** This browser never lets an https page talk to the loopback (Safari). */
  | 'browser'
  | 'noSpace'
  /** It started, then stopped short. */
  | 'interrupted'
  /** Rollback does not hand clips to this page's address. */
  | 'refused'
  /** What answered is not what the contract describes. */
  | 'unexpected';

export class ReceiveError extends Error {
  constructor(
    readonly failure: ReceiveFailure,
    /** For `noSpace`, in bytes, when they are known. */
    readonly room: { needed: number; available: number } | null = null,
  ) {
    super(`clip not received: ${failure}`);
  }
}

export interface TransferDeps {
  permission(): Promise<LoopbackPermission>;
  loopbackIsMixedContent(): boolean;
  openFile(): Promise<ReceivedFile>;
}

export interface TransferOptions {
  signal: AbortSignal;
  /** How many times the clip has to fit in storage, this file included. */
  copies: number;
  onStart(name: string, total: number): void;
  onProgress(received: number): void;
}

export interface ReceivedClip {
  file: File;
  /** For a clip that ends up in no project. */
  discard(): Promise<void>;
}

/** Fetch the clip. Rejects with a `ReceiveError`, or with anything once aborted. */
export async function fetchClip(
  link: ReceiveLink,
  deps: TransferDeps,
  { signal, copies, onStart, onProgress }: TransferOptions,
): Promise<ReceivedClip> {
  const response = await ask(link, deps, signal);
  // A refusal has a body too, and leaving it unread keeps the connection open.
  const give = async (failure: ReceiveFailure): Promise<never> => {
    await response.body?.cancel().catch(() => undefined);
    throw new ReceiveError(failure);
  };
  if (response.status === 401 || response.status === 410) return give('expired');
  if (response.status === 403) return give('refused');
  const total = Number(response.headers.get('Content-Length'));
  const isVideo = /^video\/mp4\s*(;|$)/i.test(response.headers.get('Content-Type') ?? '');
  if (response.status !== 200 || !isVideo || !response.body || !(total > 0)) {
    return give('unexpected');
  }

  const name = clipFileName(response.headers.get('X-File-Name'));
  onStart(name, total);
  const reader = response.body.getReader();
  let target: ReceivedFile | null = null;
  try {
    target = await stored(deps.openFile());
    await checkRoom(target, total * copies);
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read().catch(() => {
        throw new ReceiveError('interrupted');
      });
      if (done) break;
      await stored(target.write(value));
      received += value.byteLength;
      onProgress(received);
    }
    if (received !== total) throw new ReceiveError('interrupted');
    const bytes = await stored(target.finish());
    signal.throwIfAborted();
    const file = new File([bytes], name, { type: 'video/mp4', lastModified: Date.now() });
    return { file, discard: target.discard };
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await target?.discard();
    throw err;
  }
}

async function ask(link: ReceiveLink, deps: TransferDeps, signal: AbortSignal): Promise<Response> {
  try {
    return await fetch(`http://127.0.0.1:${link.port}/v1/clip`, {
      headers: { Authorization: `Bearer ${link.ticket}` },
      cache: 'no-store',
      credentials: 'omit',
      // The link names the only address there is.
      redirect: 'error',
      signal,
    });
  } catch {
    signal.throwIfAborted();
    // The browser says no more than "failed". What it allows says the rest.
    if ((await deps.permission()) === 'denied') throw new ReceiveError('blocked');
    throw new ReceiveError(deps.loopbackIsMixedContent() ? 'browser' : 'unreachable');
  }
}

/** Refuse before the first byte what the browser would refuse at the last. */
async function checkRoom(target: ReceivedFile, bytes: number): Promise<void> {
  const probe = target.handle ? await probeScratchRoom(target.handle, scratchNeeded(bytes)) : 'unknown';
  const shortfall = scratchShortfall(bytes, await scratchRoom(), probe);
  if (shortfall) throw new ReceiveError('noSpace', shortfall);
}

/** A full disk is worth its own words, wherever the write noticed it. */
async function stored<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isQuotaError(err)) throw new ReceiveError('noSpace');
    throw err;
  }
}
