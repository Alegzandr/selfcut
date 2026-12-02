import type { PeaksWorkerRequest, PeaksWorkerResponse } from './peaksProtocol';

/**
 * Main-thread side of the peaks worker: batching, bookkeeping, and knowing when
 * to give up on it.
 *
 * The contract with the caller is deliberately narrow. A request either
 * resolves with what the worker answered, or REJECTS with
 * `PeaksWorkerUnavailable` when the worker could not be asked at all (no Worker
 * in this environment, the script failed to load, it crashed mid-job). The
 * caller then computes the envelope itself, so a broken worker costs
 * responsiveness, never a waveform.
 */

/** The worker could not take or finish the job: compute the peaks elsewhere. */
export class PeaksWorkerUnavailable extends Error {
  constructor(reason = 'peaks worker unavailable') {
    super(reason);
    this.name = 'PeaksWorkerUnavailable';
  }
}

/** The slice of `Worker` this module uses, so a test can stand in for it. */
export interface PeaksWorkerLike {
  postMessage(message: PeaksWorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<PeaksWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}

interface Waiter {
  promise: Promise<number[] | null>;
  resolve: (peaks: number[] | null) => void;
  reject: (err: Error) => void;
}

/** Tracks asked for in the same tick for one file: they become one job. */
interface Batch {
  file: File;
  durationMs: number;
  waiters: Map<number | null, Waiter>;
}

interface Job {
  assetId: string;
  waiters: Map<number | null, Waiter>;
}

export interface PeaksClient {
  /** Peaks of one track (`undefined` is the primary), computed in the worker. */
  request(
    assetId: string,
    file: File,
    durationMs: number,
    audioTrackIndex: number | undefined,
  ): Promise<number[] | null>;
  /** Stop every pass running for an asset; their requests resolve to null. */
  cancel(assetId: string): void;
}

/**
 * How long an idle worker is kept. It holds a demuxer module and whatever its
 * last decoders left behind, and imports come in bursts: kept a little while so
 * a batch of files reuses it, then released.
 */
const IDLE_RELEASE_MS = 30_000;

export function createPeaksClient(
  spawn: () => PeaksWorkerLike | null,
  idleMs = IDLE_RELEASE_MS,
): PeaksClient {
  let worker: PeaksWorkerLike | null = null;
  /**
   * Set for good once the worker has failed to start or has crashed. A crash is
   * not retried: whatever broke it (a blocked script, a decoder that takes the
   * thread down) would break the next one too, and each attempt would spend a
   * whole-file pass before falling back.
   */
  let disabled = false;
  let nextId = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const batches = new Map<string, Batch>();
  const jobs = new Map<number, Job>();

  const settle = (waiters: Map<number | null, Waiter>, how: (waiter: Waiter) => void): void => {
    for (const waiter of waiters.values()) how(waiter);
    waiters.clear();
  };

  const releaseWhenIdle = (): void => {
    if (jobs.size > 0 || batches.size > 0 || !worker) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (jobs.size > 0 || batches.size > 0) return;
      worker?.terminate();
      worker = null;
    }, idleMs);
  };

  const crash = (reason: string): void => {
    disabled = true;
    worker?.terminate();
    worker = null;
    const unavailable = new PeaksWorkerUnavailable(reason);
    for (const job of jobs.values()) settle(job.waiters, (w) => w.reject(unavailable));
    jobs.clear();
  };

  const onMessage = (event: MessageEvent<PeaksWorkerResponse>): void => {
    const message = event.data;
    // Canceled or already failed: the answer is for nobody.
    const job = jobs.get(message.id);
    if (!job) return;
    if (message.type === 'track') {
      const waiter = job.waiters.get(message.track);
      job.waiters.delete(message.track);
      waiter?.resolve(message.peaks);
      return;
    }
    jobs.delete(message.id);
    // 'done' with tracks still unanswered should not happen; treated like an
    // error so those tracks are computed on the main thread instead of lost.
    const reason = message.type === 'error' ? message.message : 'job ended without an answer';
    settle(job.waiters, (w) => w.reject(new PeaksWorkerUnavailable(reason)));
    releaseWhenIdle();
  };

  const ensureWorker = (): PeaksWorkerLike | null => {
    if (disabled) return null;
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (worker) return worker;
    let spawned: PeaksWorkerLike | null = null;
    try {
      spawned = spawn();
    } catch (err) {
      console.warn('[peaks] worker could not be created', err);
    }
    if (!spawned) {
      disabled = true;
      return null;
    }
    spawned.onmessage = onMessage;
    // 'error' covers a script that failed to load as well as an uncaught throw;
    // 'messageerror' a message that could not be deserialized. Either way the
    // jobs in flight will never be answered.
    spawned.onerror = (event) => {
      console.warn('[peaks] worker crashed', event.message);
      crash(event.message || 'peaks worker crashed');
    };
    spawned.onmessageerror = () => crash('peaks worker message could not be read');
    worker = spawned;
    return worker;
  };

  const flush = (assetId: string, batch: Batch): void => {
    // Already sent, or canceled before the tick ended.
    if (batches.get(assetId) !== batch) return;
    batches.delete(assetId);
    const target = ensureWorker();
    if (!target) {
      settle(batch.waiters, (w) => w.reject(new PeaksWorkerUnavailable()));
      return;
    }
    const id = ++nextId;
    jobs.set(id, { assetId, waiters: batch.waiters });
    try {
      target.postMessage({
        type: 'peaks',
        id,
        file: batch.file,
        durationMs: batch.durationMs,
        tracks: [...batch.waiters.keys()],
      });
    } catch (err) {
      // A File that will not clone. Only this job is lost, not the worker.
      jobs.delete(id);
      const reason = err instanceof Error ? err.message : String(err);
      settle(batch.waiters, (w) => w.reject(new PeaksWorkerUnavailable(reason)));
      releaseWhenIdle();
    }
  };

  return {
    request(assetId, file, durationMs, audioTrackIndex) {
      if (disabled) return Promise.reject(new PeaksWorkerUnavailable());
      const track = audioTrackIndex ?? null;
      let batch = batches.get(assetId);
      // Same id, different file (a reconnect inside one tick): not one job.
      if (batch && (batch.file !== file || batch.durationMs !== durationMs)) {
        flush(assetId, batch);
        batch = undefined;
      }
      if (!batch) {
        const created: Batch = { file, durationMs, waiters: new Map() };
        batch = created;
        batches.set(assetId, created);
        // Every track of a file is asked for in one synchronous loop (see
        // `ensureAssetVisuals`): waiting out the tick is what turns those into
        // a single job, so the container is opened and demuxed once.
        queueMicrotask(() => flush(assetId, created));
      }
      const existing = batch.waiters.get(track);
      if (existing) return existing.promise;
      let resolve!: Waiter['resolve'];
      let reject!: Waiter['reject'];
      const promise = new Promise<number[] | null>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      batch.waiters.set(track, { promise, resolve, reject });
      return promise;
    },

    cancel(assetId) {
      const batch = batches.get(assetId);
      if (batch) {
        batches.delete(assetId);
        settle(batch.waiters, (w) => w.resolve(null));
      }
      for (const [id, job] of [...jobs]) {
        if (job.assetId !== assetId) continue;
        jobs.delete(id);
        settle(job.waiters, (w) => w.resolve(null));
        try {
          worker?.postMessage({ type: 'cancel', id });
        } catch {
          // Nothing to stop if the worker is already gone.
        }
      }
      releaseWhenIdle();
    },
  };
}

const client = createPeaksClient(() =>
  // Absent in node (unit tests) and in the rare embedder without module
  // workers: the caller falls back to the main thread.
  typeof Worker === 'undefined'
    ? null
    : new Worker(new URL('./peaksWorker.ts', import.meta.url), { type: 'module' }),
);

export const requestWorkerPeaks = client.request;
export const cancelWorkerPeaks = client.cancel;
