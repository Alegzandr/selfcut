import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PeaksWorkerUnavailable, createPeaksClient, type PeaksWorkerLike } from './peaksClient';
import type { PeaksWorkerRequest, PeaksWorkerResponse } from './peaksProtocol';

/** A worker that records what it is sent and answers only when told to. */
class FakeWorker implements PeaksWorkerLike {
  onmessage: PeaksWorkerLike['onmessage'] = null;
  onerror: PeaksWorkerLike['onerror'] = null;
  onmessageerror: PeaksWorkerLike['onmessageerror'] = null;
  readonly sent: PeaksWorkerRequest[] = [];
  terminated = false;
  postMessage(message: PeaksWorkerRequest): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  answer(message: PeaksWorkerResponse): void {
    this.onmessage?.({ data: message } as MessageEvent<PeaksWorkerResponse>);
  }
  jobs(): PeaksWorkerRequest[] {
    return this.sent.filter((m) => m.type === 'peaks');
  }
}

const file = new File([], 'take.mkv');
const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('peaks client', () => {
  it('sends every track asked for in one tick as a single job, answered track by track', async () => {
    const worker = new FakeWorker();
    const client = createPeaksClient(() => worker);
    const first = client.request('a', file, 5000, 0);
    const second = client.request('a', file, 5000, 1);
    const primary = client.request('a', file, 5000, undefined);
    // Asked twice in the tick: one pass, one promise.
    expect(client.request('a', file, 5000, 1)).toBe(second);
    await tick();

    expect(worker.jobs()).toEqual([
      { type: 'peaks', id: 1, file, durationMs: 5000, tracks: [0, 1, null] },
    ]);
    worker.answer({ type: 'track', id: 1, track: 1, peaks: [0.5] });
    await expect(second).resolves.toEqual([0.5]);
    worker.answer({ type: 'track', id: 1, track: 0, peaks: null });
    worker.answer({ type: 'track', id: 1, track: null, peaks: [1] });
    worker.answer({ type: 'done', id: 1 });
    await expect(first).resolves.toBeNull();
    await expect(primary).resolves.toEqual([1]);
  });

  it('keeps different files in different jobs', async () => {
    const worker = new FakeWorker();
    const client = createPeaksClient(() => worker);
    void client.request('a', file, 5000, 0);
    void client.request('b', new File([], 'other.mkv'), 9000, 0);
    await tick();
    expect(worker.jobs().map((job) => job.id)).toEqual([1, 2]);
  });

  it('rejects, so the caller computes the peaks itself, when there is no worker to ask', async () => {
    const spawn = vi.fn(() => null);
    const client = createPeaksClient(spawn);
    await expect(client.request('a', file, 5000, 0)).rejects.toBeInstanceOf(PeaksWorkerUnavailable);
    await expect(client.request('a', file, 5000, 1)).rejects.toBeInstanceOf(PeaksWorkerUnavailable);
    // Not asked again once it has said no.
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('treats a constructor that throws like a missing worker', async () => {
    const client = createPeaksClient(() => {
      throw new Error('blocked by policy');
    });
    await expect(client.request('a', file, 5000, 0)).rejects.toBeInstanceOf(PeaksWorkerUnavailable);
  });

  it.each(['onerror', 'onmessageerror'] as const)(
    'fails every job in flight over to the caller when the worker dies (%s)',
    async (handler) => {
      const worker = new FakeWorker();
      const spawn = vi.fn(() => worker);
      const client = createPeaksClient(spawn);
      const a = client.request('a', file, 5000, 0);
      const b = client.request('b', file, 5000, 0);
      await tick();
      worker.answer({ type: 'track', id: 1, track: 0, peaks: [0.2] });

      worker[handler]?.({ message: 'out of memory' } as ErrorEvent & MessageEvent);

      // What was already answered stands; what was not is handed back.
      await expect(a).resolves.toEqual([0.2]);
      await expect(b).rejects.toBeInstanceOf(PeaksWorkerUnavailable);
      expect(worker.terminated).toBe(true);
      // And it is not brought back to crash on the next file.
      await expect(client.request('c', file, 5000, 0)).rejects.toBeInstanceOf(
        PeaksWorkerUnavailable,
      );
      expect(spawn).toHaveBeenCalledTimes(1);
    },
  );

  it('hands a job the worker reported as failed back to the caller, and keeps the worker', async () => {
    const worker = new FakeWorker();
    const client = createPeaksClient(() => worker);
    const failed = client.request('a', file, 5000, 0);
    await tick();
    worker.answer({ type: 'error', id: 1, message: 'unsupported container' });
    await expect(failed).rejects.toThrow('unsupported container');

    const next = client.request('b', file, 5000, 0);
    await tick();
    worker.answer({ type: 'track', id: 2, track: 0, peaks: [1] });
    await expect(next).resolves.toEqual([1]);
  });

  it('never leaves a track unanswered when a job ends early', async () => {
    const worker = new FakeWorker();
    const client = createPeaksClient(() => worker);
    const lost = client.request('a', file, 5000, 0);
    await tick();
    worker.answer({ type: 'done', id: 1 });
    await expect(lost).rejects.toBeInstanceOf(PeaksWorkerUnavailable);
  });

  it('cancels what is running for a disposed asset and ignores its late answer', async () => {
    const worker = new FakeWorker();
    const client = createPeaksClient(() => worker);
    const running = client.request('a', file, 5000, 0);
    const other = client.request('b', file, 5000, 0);
    await tick();
    const queued = client.request('a', file, 5000, 1);

    client.cancel('a');

    await expect(running).resolves.toBeNull();
    await expect(queued).resolves.toBeNull();
    expect(worker.sent.at(-1)).toEqual({ type: 'cancel', id: 1 });
    await tick();
    // The batch that was still waiting for its tick is never sent.
    expect(worker.jobs()).toHaveLength(2);
    worker.answer({ type: 'track', id: 1, track: 0, peaks: [1] });
    worker.answer({ type: 'track', id: 2, track: 0, peaks: [0.3] });
    await expect(other).resolves.toEqual([0.3]);
  });

  it('releases an idle worker and starts a fresh one for the next file', async () => {
    const workers: FakeWorker[] = [];
    const client = createPeaksClient(() => {
      workers.push(new FakeWorker());
      return workers.at(-1)!;
    }, 1000);
    const done = client.request('a', file, 5000, 0);
    await tick();
    workers[0]!.answer({ type: 'track', id: 1, track: 0, peaks: [1] });
    workers[0]!.answer({ type: 'done', id: 1 });
    await done;
    vi.advanceTimersByTime(999);
    expect(workers[0]!.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(workers[0]!.terminated).toBe(true);

    void client.request('b', file, 5000, 0);
    await tick();
    expect(workers).toHaveLength(2);
    expect(workers[1]!.jobs()).toHaveLength(1);
  });
});
