import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdWakeLock } from './wakeLock';

interface FakeSentinel {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: string, fn: () => void) => void;
  drop: () => void;
}

let requests: FakeSentinel[];
let listeners: Set<() => void>;
let visibility: 'visible' | 'hidden';

function fakeSentinel(): FakeSentinel {
  let onRelease = () => {};
  const sentinel: FakeSentinel = {
    released: false,
    release: async () => {
      sentinel.released = true;
      onRelease();
    },
    addEventListener: (_type, fn) => {
      onRelease = fn;
    },
    // What the browser does when the tab is hidden.
    drop: () => {
      sentinel.released = true;
      onRelease();
    },
  };
  return sentinel;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  requests = [];
  listeners = new Set();
  visibility = 'visible';
  vi.stubGlobal('navigator', {
    wakeLock: {
      request: async () => {
        const s = fakeSentinel();
        requests.push(s);
        return s;
      },
    },
  });
  vi.stubGlobal('document', {
    get visibilityState() {
      return visibility;
    },
    addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('holdWakeLock', () => {
  it('holds one sentinel for overlapping jobs and lets go with the last', async () => {
    const a = holdWakeLock();
    const b = holdWakeLock();
    await settle();
    expect(requests).toHaveLength(1);
    a();
    a(); // idempotent
    expect(requests[0]!.released).toBe(false);
    b();
    expect(requests[0]!.released).toBe(true);
    expect(listeners.size).toBe(0);
  });

  it('asks again when the tab comes back, because the browser dropped it', async () => {
    const release = holdWakeLock();
    await settle();
    visibility = 'hidden';
    requests[0]!.drop();
    for (const fn of listeners) fn();
    await settle();
    expect(requests).toHaveLength(1);
    visibility = 'visible';
    for (const fn of listeners) fn();
    await settle();
    expect(requests).toHaveLength(2);
    release();
    expect(requests[1]!.released).toBe(true);
  });

  it('never throws when the request is refused or the API is missing', async () => {
    vi.stubGlobal('navigator', { wakeLock: { request: async () => Promise.reject(new Error('no')) } });
    const release = holdWakeLock();
    await settle();
    expect(() => release()).not.toThrow();
    vi.stubGlobal('navigator', {});
    expect(() => holdWakeLock()()).not.toThrow();
  });
});
