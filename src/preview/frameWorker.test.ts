import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewWorkerRequest } from './frameProtocol';

/**
 * The stall watchdog of the preview frame worker.
 *
 * A hardware decoder that neither outputs nor errors used to leave its cursor
 * `busy` for good: every later request only overwrote `pending`, and the clip
 * never showed another frame, without anything on the main thread knowing.
 */

const mocks = vi.hoisted(() => ({
  /** What `getSample` does; replaced per test. */
  getSample: (() => new Promise(() => {})) as (sec: number) => Promise<unknown>,
  inputDisposed: 0,
}));

vi.mock('mediabunny', () => {
  class Input {
    async getPrimaryVideoTrack() {
      return { canDecode: async () => true };
    }
    dispose() {
      mocks.inputDisposed++;
    }
  }
  class VideoSampleSink {
    getSample(sec: number) {
      return mocks.getSample(sec);
    }
    samples() {
      throw new Error('not used here');
    }
  }
  // Only the shapes the worker touches; the others are never constructed here.
  return { ALL_FORMATS: [], BlobSource: function BlobSource() {}, Input, VideoSampleSink, VideoSample: function VideoSample() {} };
});

const posted: unknown[] = [];
const scope: { onmessage: ((event: { data: PreviewWorkerRequest }) => void) | null; postMessage: (m: unknown) => void } =
  { onmessage: null, postMessage: (m) => posted.push(m) };

const send = (data: PreviewWorkerRequest) => scope.onmessage!({ data });
const file = new File(['x'], 'clip.mkv');
/** Let the sink promise and the fetch's first awaits run. */
const flush = () => vi.advanceTimersByTimeAsync(0);

function sample(timestamp: number) {
  const frame = { close: vi.fn() };
  return {
    timestamp,
    rotation: 0,
    displayWidth: 2,
    displayHeight: 2,
    squarePixelWidth: 2,
    squarePixelHeight: 2,
    close: vi.fn(),
    toVideoFrame: () => frame,
  };
}

beforeEach(async () => {
  posted.length = 0;
  mocks.inputDisposed = 0;
  mocks.getSample = () => new Promise(() => {});
  vi.useFakeTimers();
  vi.stubGlobal('self', scope);
  vi.resetModules();
  await import('./frameWorker');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('stall watchdog', () => {
  it('reports a decode that never settles, once', async () => {
    send({ type: 'create', cursorId: 'c', assetId: 'a', file });
    send({ type: 'request', cursorId: 'c', sourceSec: 1, sequential: false });
    await flush();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(posted).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(posted).toEqual([expect.objectContaining({ type: 'decodeFailed', cursorId: 'c' })]);
    expect((posted[0] as { detail: string }).detail).toMatch(/stalled/);

    // Later requests to the hung cursor are not queued behind it, and the
    // watchdog does not fire again.
    send({ type: 'request', cursorId: 'c', sourceSec: 2, sequential: false });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(posted).toHaveLength(1);
  });

  it('does not fire on a slow decode that completes in time', async () => {
    mocks.getSample = (sec) => new Promise((resolve) => setTimeout(() => resolve(sample(sec)), 9_000));
    send({ type: 'create', cursorId: 'c', assetId: 'a', file });
    send({ type: 'request', cursorId: 'c', sourceSec: 1, sequential: false });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(posted).toEqual([expect.objectContaining({ type: 'frame', cursorId: 'c' })]);
  });

  it('never lets a stalled cursor post a stale frame under its replacement id', async () => {
    let settle!: (value: unknown) => void;
    mocks.getSample = () => new Promise((resolve) => (settle = resolve));
    send({ type: 'create', cursorId: 'c', assetId: 'a', file });
    send({ type: 'request', cursorId: 'c', sourceSec: 1, sequential: false });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(posted).toHaveLength(1);

    // The main thread's ladder: re-create under the same id. The old cursor is
    // still hung, so its Input reference is held, not released under it.
    send({ type: 'create', cursorId: 'c', assetId: 'a', file });
    expect(mocks.inputDisposed).toBe(0);

    // The hung decode finally answers: nothing is posted, the late sample is
    // closed, and the Input is released exactly once (the replacement still
    // holds its own reference, so the shared Input stays open).
    const late = sample(1);
    settle(late);
    await flush();
    expect(posted).toHaveLength(1);
    expect(late.close).toHaveBeenCalled();
    expect(mocks.inputDisposed).toBe(0);

    send({ type: 'dispose', cursorId: 'c' });
    await flush();
    expect(mocks.inputDisposed).toBe(1);
  });
});
