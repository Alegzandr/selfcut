import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReceivedFile } from '../lib/opfs';
import type { ReceiveLink } from './link';
import { fetchClip, ReceiveError, type TransferDeps } from './transfer';

const link: ReceiveLink = { port: 47822, ticket: 'x'.repeat(43) };
const BYTES = new Uint8Array([1, 2, 3, 4, 5, 6]);

let calls: { url: string; init: RequestInit }[];
let answer: () => Response | Promise<Response>;
let discarded: number;
let deps: TransferDeps;
let write: ReceivedFile['write'];

function clip({ total = BYTES.length, headers = {}, body = [BYTES.slice(0, 4), BYTES.slice(4)], error }: {
  total?: number | null;
  headers?: Record<string, string>;
  body?: Uint8Array[];
  error?: Error;
} = {}): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of body) controller.enqueue(chunk);
      if (!error) controller.close();
    },
    // After what was queued has been read, as when a connection drops.
    pull: (controller) => {
      if (error) controller.error(error);
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'video/mp4',
      'X-File-Name': 'Triple%20kill.mp4',
      ...(total === null ? {} : { 'Content-Length': String(total) }),
      ...headers,
    },
  });
}

beforeEach(() => {
  calls = [];
  discarded = 0;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  write = async (chunk) => void parts.push(chunk);
  answer = () => clip();
  deps = {
    permission: async () => 'granted',
    loopbackIsMixedContent: () => false,
    openFile: async () => ({
      handle: null,
      write: (chunk) => write(chunk),
      finish: async () => new Blob(parts),
      discard: async () => void discarded++,
    }),
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer();
  });
  vi.stubGlobal('navigator', { storage: { estimate: async () => ({ quota: 1e9, usage: 0 }) } });
});

afterEach(() => vi.unstubAllGlobals());

const receive = (options: Partial<Parameters<typeof fetchClip>[2]> = {}) =>
  fetchClip(link, deps, {
    signal: new AbortController().signal,
    copies: 2,
    onStart: () => {},
    onProgress: () => {},
    ...options,
  });

/** The failure a transfer ends in. */
const failure = async (options?: Parameters<typeof receive>[0]) => {
  const err = await receive(options).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ReceiveError);
  return err as ReceiveError;
};

const refused = () => {
  throw new TypeError('Failed to fetch');
};

describe('fetchClip', () => {
  it('asks the one address there is, with the ticket in a header', async () => {
    await receive();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://127.0.0.1:47822/v1/clip');
    expect(calls[0]!.init).toMatchObject({
      headers: { Authorization: `Bearer ${link.ticket}` },
      redirect: 'error',
      credentials: 'omit',
    });
  });

  it('gives the file back, and says how far it is', async () => {
    const onStart = vi.fn();
    const onProgress = vi.fn();
    const { file } = await receive({ onStart, onProgress });
    expect(file.name).toBe('Triple kill.mp4');
    expect(file.type).toBe('video/mp4');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(BYTES);
    expect(onStart).toHaveBeenCalledWith('Triple kill.mp4', 6);
    expect(onProgress.mock.calls).toEqual([[4], [6]]);
    expect(discarded).toBe(0);
  });

  it('tells the refusals of Rollback apart', async () => {
    for (const [status, expected] of [
      [401, 'expired'],
      [410, 'expired'],
      [403, 'refused'],
      [500, 'unexpected'],
      [206, 'unexpected'],
    ] as const) {
      answer = () => new Response('no', { status });
      expect((await failure()).failure, String(status)).toBe(expected);
    }
  });

  it('takes nothing but a video of a known size', async () => {
    answer = () => clip({ headers: { 'Content-Type': 'text/html' } });
    expect((await failure()).failure).toBe('unexpected');
    answer = () => clip({ total: null });
    expect((await failure()).failure).toBe('unexpected');
  });

  it('tells the browser refusing from nobody answering', async () => {
    answer = refused;
    expect((await failure()).failure).toBe('unreachable');
    deps.permission = async () => 'denied';
    expect((await failure()).failure).toBe('blocked');
    deps.permission = async () => 'unsupported';
    deps.loopbackIsMixedContent = () => true;
    expect((await failure()).failure).toBe('browser');
  });

  it('keeps nothing of a transfer that stopped short', async () => {
    answer = () => clip({ error: new TypeError('network error') });
    expect((await failure()).failure).toBe('interrupted');
    answer = () => clip({ total: 7 });
    expect((await failure()).failure).toBe('interrupted');
    expect(discarded).toBe(2);
  });

  it('refuses a clip that does not fit before writing any of it', async () => {
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({ quota: 5e6, usage: 0 }) } });
    const written = vi.fn();
    write = written;
    const err = await failure();
    expect(err.failure).toBe('noSpace');
    expect(err.room).toMatchObject({ available: 5e6 });
    expect(written).not.toHaveBeenCalled();
    expect(discarded).toBe(1);
  });

  it('says so when the disk fills up on the way', async () => {
    write = async () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    expect((await failure()).failure).toBe('noSpace');
    expect(discarded).toBe(1);
  });

  it('is not a failure when it was canceled', async () => {
    const abort = new AbortController();
    answer = () => {
      abort.abort();
      throw abort.signal.reason;
    };
    await expect(receive({ signal: abort.signal })).rejects.toBe(abort.signal.reason);
  });

  it('never puts the ticket in an error', async () => {
    answer = refused;
    const err = await failure();
    expect(`${err.message} ${err.stack}`).not.toContain(link.ticket);
  });
});
