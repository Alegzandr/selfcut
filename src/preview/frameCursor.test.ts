import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewWorkerRequest } from './frameProtocol';

/**
 * The worker-restart policy of the preview proxy.
 *
 * What this guards: a burst of decoder failures used to spend every restart in
 * well under a second, mark the preview dead for the rest of the session, and
 * leave scrubbing black until a page refresh (the symptom a user reported on
 * Firefox, while the export, with its own decoders, kept working). Restarts are now spaced, and running out of them only makes the
 * preview dormant until a later request wakes it.
 */

const reportCaughtError = vi.fn();
vi.mock('../app/globalErrors', () => ({ reportCaughtError }));

/** Stand-in for the module worker: records what it is sent, lets a test kill it. */
class FakeWorker {
  static all: FakeWorker[] = [];
  sent: PreviewWorkerRequest[] = [];
  terminated = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(message: PreviewWorkerRequest): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  /** The worker dies (a message it cannot hand over is the simplest way in node). */
  crash(): void {
    this.onmessageerror?.();
  }
  /** A picture for `cursorId`, as the worker would post it. */
  deliver(cursorId: string): void {
    const frame = { close: vi.fn() };
    this.onmessage?.({
      data: {
        type: 'frame',
        cursorId,
        frame,
        rotation: 0,
        displayWidth: 2,
        displayHeight: 2,
        squarePixelWidth: 2,
        squarePixelHeight: 2,
      },
    });
  }
  failDecode(cursorId: string): void {
    this.onmessage?.({ data: { type: 'decodeFailed', cursorId, detail: 'boom' } });
  }
}

const latest = (): FakeWorker => FakeWorker.all[FakeWorker.all.length - 1]!;
const asset = { id: 'a1', file: new File(['x'], 'clip.mkv') } as never;

// Module state (the worker, its restart budget) is per page load: a fresh copy
// of the module per test is the page reload.
async function load() {
  vi.resetModules();
  return import('./FrameCursor');
}

beforeEach(() => {
  FakeWorker.all = [];
  reportCaughtError.mockClear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  vi.stubGlobal('Worker', FakeWorker);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('restart schedule', () => {
  it('spaces consecutive restarts further and further apart', async () => {
    const { restartDelayMs } = await load();
    expect([1, 2, 3].map(restartDelayMs)).toEqual([500, 2_000, 8_000]);
  });

  it('grows the dormancy cooldown and caps it', async () => {
    const { dormantCooldownMs } = await load();
    expect([0, 1, 2, 3, 10].map(dormantCooldownMs)).toEqual([15_000, 30_000, 60_000, 60_000, 60_000]);
  });
});

describe('worker restarts', () => {
  it('waits before re-spawning, and re-asks the time requested meanwhile', async () => {
    const { FrameCursor } = await load();
    const cursor = new FrameCursor(asset);
    cursor.request(1, false);
    const first = latest();
    first.crash();
    expect(first.terminated).toBe(true);

    // The scrub goes on during the backoff: nothing spawns, nothing is lost.
    cursor.request(2, false);
    cursor.request(3, false);
    expect(FakeWorker.all).toHaveLength(1);

    vi.advanceTimersByTime(499);
    expect(FakeWorker.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWorker.all).toHaveLength(2);
    expect(latest().sent).toEqual([
      expect.objectContaining({ type: 'create', assetId: 'a1' }),
      expect.objectContaining({ type: 'request', sourceSec: 3 }),
    ]);
    cursor.dispose();
  });

  it('goes dormant instead of dead, reports once, and wakes on a later request', async () => {
    const { FrameCursor, isDecodingDormant } = await load();
    const cursor = new FrameCursor(asset);
    cursor.request(1, false);

    // Three spaced restarts, each worker dying again.
    for (const delay of [500, 2_000, 8_000]) {
      latest().crash();
      vi.advanceTimersByTime(delay);
    }
    expect(FakeWorker.all).toHaveLength(4);
    expect(reportCaughtError).not.toHaveBeenCalled();

    latest().crash();
    expect(isDecodingDormant()).toBe(true);
    expect(reportCaughtError).toHaveBeenCalledTimes(1);

    // Dormant: requests spawn nothing, and nothing happens without one.
    cursor.request(5, false);
    vi.advanceTimersByTime(60_000);
    expect(FakeWorker.all).toHaveLength(4);

    // Past the cooldown, the next request is the wake-up.
    cursor.request(6, false);
    expect(isDecodingDormant()).toBe(false);
    expect(FakeWorker.all).toHaveLength(5);
    expect(latest().sent).toEqual([
      expect.objectContaining({ type: 'create' }),
      expect.objectContaining({ type: 'request', sourceSec: 6 }),
    ]);
    cursor.dispose();
  });

  it('sends a probe that dies straight back to sleep, longer, without re-reporting', async () => {
    const { FrameCursor, isDecodingDormant } = await load();
    const cursor = new FrameCursor(asset);
    cursor.request(1, false);
    for (const delay of [500, 2_000, 8_000]) {
      latest().crash();
      vi.advanceTimersByTime(delay);
    }
    latest().crash();
    vi.advanceTimersByTime(15_000);
    cursor.request(2, false);
    expect(FakeWorker.all).toHaveLength(5);

    // The woken worker dies before any picture: no new round of restarts.
    latest().crash();
    expect(isDecodingDormant()).toBe(true);
    vi.advanceTimersByTime(15_000);
    cursor.request(3, false);
    expect(FakeWorker.all).toHaveLength(5);
    vi.advanceTimersByTime(15_000);
    cursor.request(4, false);
    expect(FakeWorker.all).toHaveLength(6);
    expect(reportCaughtError).toHaveBeenCalledTimes(1);
    cursor.dispose();
  });

  it('gives a probe that delivers a picture its restarts back', async () => {
    const { FrameCursor, isDecodingDormant } = await load();
    const cursor = new FrameCursor(asset);
    cursor.request(1, false);
    for (const delay of [500, 2_000, 8_000]) {
      latest().crash();
      vi.advanceTimersByTime(delay);
    }
    latest().crash();
    vi.advanceTimersByTime(15_000);
    cursor.request(2, false);
    latest().deliver('cursor-0');

    latest().crash();
    expect(isDecodingDormant()).toBe(false);
    vi.advanceTimersByTime(500);
    expect(FakeWorker.all).toHaveLength(6);
    cursor.dispose();
  });

  it('ignores the failures of a worker it has already replaced', async () => {
    const { FrameCursor } = await load();
    const cursor = new FrameCursor(asset);
    cursor.request(1, false);
    const first = latest();
    first.crash();
    vi.advanceTimersByTime(500);
    // A late error from the terminated worker must not spend a restart.
    first.crash();
    expect(latest().terminated).toBe(false);
    cursor.dispose();
  });
});

describe('cursor that never produced a frame', () => {
  it('rests after its rebuilds, then a later request rebuilds it once more', async () => {
    const { FrameCursor } = await load();
    const cursor = new FrameCursor(asset);
    cursor.request(1, false);
    const w = latest();
    // Fails, then both rebuilds fail too: not escalated to a worker restart.
    w.failDecode('cursor-0');
    w.failDecode('cursor-0');
    w.failDecode('cursor-0');
    expect(FakeWorker.all).toHaveLength(1);
    const creates = () => w.sent.filter((m) => m.type === 'create').length;
    expect(creates()).toBe(3);

    cursor.request(2, false);
    expect(creates()).toBe(3);
    vi.advanceTimersByTime(10_000);
    cursor.request(3, false);
    expect(creates()).toBe(4);
    expect(w.sent[w.sent.length - 1]).toEqual(expect.objectContaining({ type: 'request', sourceSec: 3 }));

    // One rebuild per rest, not a whole new ladder.
    w.failDecode('cursor-0');
    cursor.request(4, false);
    expect(creates()).toBe(4);
    cursor.dispose();
  });
});
