import { describe, it, expect, vi, afterEach } from 'vitest';
import { canTryMultiThreadedCore, fetchToBlobURL, isGeckoUserAgent } from './ffmpeg';

/**
 * Regression guard on the core download.
 *
 * @ffmpeg/util's toBlobURL, which this replaced, threw whenever Content-Length
 * disagreed with the bytes it read - so any host that compresses the 32 MB core
 * (GitHub Pages does) made ffmpeg fail to load, every time, with the download
 * progress reporting as the only clue. The header is a hint for the bar and
 * nothing more; the download must survive it being wrong in either direction.
 */

function respondWith(chunks: Uint8Array[], headers: Record<string, string>): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers });
}

const chunk = (n: number, fill: number) => new Uint8Array(n).fill(fill);

function stubFetch(resp: Response): void {
  vi.stubGlobal('fetch', vi.fn(async () => resp));
  const urls = new Map<string, Blob>();
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: (b: Blob) => {
      const u = `blob:test/${urls.size}`;
      urls.set(u, b);
      return u;
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('fetchToBlobURL', () => {
  it('keeps every byte when Content-Length undercounts them (compressed response)', async () => {
    // What a gzipping host sends: the header measures the wire, the reader
    // yields the decoded stream, and the two are not meant to match.
    stubFetch(respondWith([chunk(4000, 1), chunk(4000, 2)], { 'Content-Length': '900' }));
    const seen: Array<[number, number]> = [];

    const url = await fetchToBlobURL('/ffmpeg/core.js', 'text/javascript', (received, total) =>
      seen.push([received, total]),
    );

    expect(url).toMatch(/^blob:/);
    // The bar is told the truth about the header being useless, and the caller
    // still gets the whole file.
    expect(seen.at(-1)).toEqual([8000, 900]);
  });

  it('reports measurable progress when the header is honest', async () => {
    stubFetch(respondWith([chunk(500, 1), chunk(500, 2)], { 'Content-Length': '1000' }));
    const seen: Array<[number, number]> = [];

    await fetchToBlobURL('/ffmpeg/core.js', 'text/javascript', (received, total) =>
      seen.push([received, total]),
    );

    expect(seen).toEqual([
      [500, 1000],
      [1000, 1000],
    ]);
  });

  it('reports an unknown total rather than zero when there is no header', async () => {
    stubFetch(respondWith([chunk(300, 1)], {}));
    const seen: Array<[number, number]> = [];

    await fetchToBlobURL('/ffmpeg/core.wasm', 'application/wasm', (received, total) =>
      seen.push([received, total]),
    );

    expect(seen).toEqual([[300, 0]]);
  });

  it('fails loudly on an HTTP error instead of blob-wrapping the error page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));

    await expect(
      fetchToBlobURL('/ffmpeg/core.js', 'text/javascript', () => {}),
    ).rejects.toThrow('HTTP 404');
  });
});

/**
 * Which core a session starts with.
 *
 * The multi-threaded core deadlocks while loading in Gecko (its worker blocks
 * on a thread pool Gecko will not start under a blocked parent), which turned
 * every audio conversion on Firefox into a minute of waiting and a failure.
 */
describe('canTryMultiThreadedCore', () => {
  const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0';
  const CHROME =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  const SAFARI =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

  it('tries threads on an isolated Chromium or WebKit page', () => {
    expect(canTryMultiThreadedCore(true, CHROME, false)).toBe(true);
    expect(canTryMultiThreadedCore(true, SAFARI, false)).toBe(true);
  });

  it('never tries threads on Gecko, isolated or not', () => {
    expect(isGeckoUserAgent(FIREFOX)).toBe(true);
    expect(canTryMultiThreadedCore(true, FIREFOX, false)).toBe(false);
  });

  it('does not mistake "like Gecko" for Gecko', () => {
    expect(isGeckoUserAgent(CHROME)).toBe(false);
    expect(isGeckoUserAgent(SAFARI)).toBe(false);
  });

  it('needs isolation, and stops trying once the core refused to load', () => {
    expect(canTryMultiThreadedCore(false, CHROME, false)).toBe(false);
    expect(canTryMultiThreadedCore(true, CHROME, true)).toBe(false);
  });
});
