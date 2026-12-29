import { createHash, createHmac, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoopbackPermission } from '../lib/loopback';
import type { ClientDeps } from './client';
import { COMPANION_KEY, type CompanionRecord } from './store';

/**
 * The connection's state machine against a Companion made of a few flags.
 *
 * Fresh modules for every test: the store reads its record on import, and that
 * read is part of what is tested.
 */

class MemoryStorage {
  private items = new Map<string, string>();
  getItem = (key: string) => this.items.get(key) ?? null;
  setItem = (key: string, value: string) => void this.items.set(key, value);
  removeItem = (key: string) => void this.items.delete(key);
}

const STATUS = {
  version: '1.2.3',
  platform: 'linux',
  mcp: { command: '/opt/selfcut', args: ['mcp'] },
  ffmpeg: { available: true, version: '7.1' },
  formats: [{ id: 'prores422hq', ext: 'mov', encoder: 'prores_ks', hardware: false }],
  folders: { projects: '/p', renders: '/r' },
  agents: [],
};

const PORT = 47812;
/** The port tried first, where another program may be listening. */
const FIRST = 47811;

const sha256 = (...data: (string | Uint8Array)[]) =>
  data.reduce<ReturnType<typeof createHash>>((hash, d) => hash.update(d), createHash('sha256')).digest();
const hmac = (secret: string, ...lines: (string | number)[]) =>
  createHmac('sha256', sha256(secret)).update(lines.join('\n')).digest('base64url');
const idOf = (secret: string) => sha256('selfcut-id', sha256(secret)).toString('base64url');

/**
 * WebCrypto that answers without leaving the thread. The real one comes back
 * from a pool, which the fake clock below does not wait for. `proof.test.ts`
 * uses the real one.
 */
const buffer = (bytes: Uint8Array) => Uint8Array.from(bytes).buffer;
const subtle = {
  digest: async (_: string, data: Uint8Array) => buffer(sha256(data)),
  importKey: async (_: string, raw: Uint8Array) => raw,
  sign: async (_: unknown, key: Uint8Array, data: Uint8Array) =>
    buffer(createHmac('sha256', key).update(data).digest()),
  verify: async (_: unknown, key: Uint8Array, proof: Uint8Array, data: Uint8Array) =>
    createHmac('sha256', key).update(data).digest().equals(proof),
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

interface World {
  running: boolean;
  protocol: number;
  /** The code the operating system handed over, if the link got there. */
  code: string | null;
  tokens: Set<string>;
  /** Too many wrong codes: pairing answers 429 to everyone. */
  locked: boolean;
  /** Another program on `FIRST`: what it answers, if it does. */
  impostor: ((route: string, body: string) => Response | Promise<Response>) | null;
  permission: LoopbackPermission;
  mixedContent: boolean;
  visible: boolean;
  onLink: (url: string) => void;
}

let world: World;
let requests: string[];
/** Everything that reached the other program, headers and bodies. */
let overheard: string[];
let links: string[];
let focusListeners: Set<() => void>;
let sessions: { access: string; onClose: (code?: number) => void; close: ReturnType<typeof vi.fn>; setAccess: ReturnType<typeof vi.fn> }[];

function serve(input: string, init?: RequestInit): Response | Promise<Response> {
  const url = new URL(input);
  const headers = new Headers(init?.headers);
  const route = `${init?.method ?? 'GET'} ${url.pathname}`;
  const sent = String(init?.body ?? '');
  if (world.impostor && Number(url.port) === FIRST) {
    overheard.push(JSON.stringify([route, [...headers], sent]));
    return world.impostor(route, sent);
  }
  if (!world.running || Number(url.port) !== PORT) throw new TypeError('Failed to fetch');
  return companion(route, headers, sent);
}

function companion(route: string, headers: Headers, sent: string): Response {
  const token = headers.get('Authorization')?.replace('Bearer ', '');
  if (route === 'GET /v1/hello') {
    return json({ app: 'selfcut-companion', version: '1.2.3', protocol: world.protocol });
  }
  if (route === 'POST /v1/pair') {
    if (world.locked) return json({ error: { code: 'pairing_locked', message: 'no' } }, 429);
    const { id, nonce, proof } = JSON.parse(sent) as Record<string, string>;
    const { code } = world;
    if (!code || id !== idOf(code) || proof !== hmac(code, 'selfcut-pair', 'client', PORT, nonce!)) {
      return json({ error: { code: 'wrong_code', message: 'no' } }, 403);
    }
    world.code = null;
    const given = `token-${world.tokens.size + 1}`;
    world.tokens.add(given);
    return json({ token: given, proof: hmac(code, 'selfcut-pair', 'server', PORT, nonce!, given) });
  }
  if (route === 'POST /v1/prove') {
    const { id, nonce } = JSON.parse(sent) as Record<string, string>;
    const known = [...world.tokens].find((candidate) => idOf(candidate) === id);
    if (!known) return json({ error: { code: 'unknown', message: 'no' } }, 404);
    return json({ proof: hmac(known, 'selfcut-prove', PORT, nonce!) });
  }
  if (!token || !world.tokens.has(token)) return json({ error: { code: 'unauthorized', message: 'no' } }, 401);
  if (route === 'DELETE /v1/pair') {
    world.tokens.delete(token);
    return json({});
  }
  if (route === 'GET /v1/status') return json(STATUS);
  return json({ error: { code: 'not_found', message: 'no' } }, 404);
}

function remember(record: Partial<CompanionRecord>): void {
  localStorage.setItem(COMPANION_KEY, JSON.stringify(record));
}

async function load() {
  vi.resetModules();
  const store = await import('./store');
  const { createClient } = await import('./client');
  const deps: ClientDeps = {
    permission: () => Promise.resolve(world.permission),
    openLink: (url) => {
      links.push(url);
      world.onLink(url);
    },
    openSession: (options) => {
      const session = {
        access: options.access,
        onClose: options.onClose,
        close: vi.fn(),
        setAccess: vi.fn(),
      };
      sessions.push(session);
      return Promise.resolve(session);
    },
    onFocus: (cb) => {
      focusListeners.add(cb);
      return () => focusListeners.delete(cb);
    },
    onStorage: () => {},
    visible: () => world.visible,
    loopbackIsMixedContent: () => world.mixedContent,
  };
  return { store, client: createClient(deps), state: () => store.useCompanion.getState() };
}

const paired = { token: 'token-1', access: 'edit', auto: true, known: null, misses: 0 } as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', new MemoryStorage());
  vi.stubGlobal('crypto', {
    getRandomValues: (array: Uint8Array<ArrayBuffer>) => webcrypto.getRandomValues(array),
    randomUUID: () => webcrypto.randomUUID(),
    subtle,
  });
  requests = [];
  overheard = [];
  links = [];
  sessions = [];
  focusListeners = new Set();
  world = {
    running: false,
    protocol: 1,
    code: null,
    tokens: new Set(),
    locked: false,
    impostor: null,
    permission: 'granted',
    mixedContent: false,
    visible: true,
    onLink: () => {},
  };
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${input}`);
    return new Promise((resolve) => resolve(serve(input, init)));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('before anyone opts in', () => {
  it('makes no request and leaves nothing in storage', async () => {
    world.running = true;
    const { store, state } = await load();
    store.startCompanion();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requests).toEqual([]);
    expect(links).toEqual([]);
    expect(localStorage.getItem(COMPANION_KEY)).toBeNull();
    expect(state().phase).toBe('absent');
    expect(store.offeredFormats(state())).toEqual([]);
    expect(await store.ensureCompanion()).toBeNull();
    expect(requests).toEqual([]);
  });
});

describe('connecting', () => {
  it('pairs through the link, and keeps the token', async () => {
    world.onLink = (url) => {
      setTimeout(() => {
        world.running = true;
        world.code = new URL(url).searchParams.get('code');
      }, 3_000);
    };
    const { client, state } = await load();
    const done = client.connect();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state().phase).toBe('launching');
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(links).toHaveLength(1);
    expect(links[0]).toMatch(/^selfcut:\/\/pair\?code=[\w-]{43}$/);
    expect(state()).toMatchObject({ phase: 'connected', paired: true, failure: null });
    expect(JSON.parse(localStorage.getItem(COMPANION_KEY)!)).toMatchObject({ token: 'token-1' });
  });

  it('stays under five guesses a minute when the link never arrives', async () => {
    world.running = true;
    const { client, state } = await load();
    const done = client.connect();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(requests.filter((r) => r.startsWith('POST')).length).toBeLessThan(5);
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(state()).toMatchObject({ phase: 'absent', failure: 'notPaired', paired: false });
  });

  it('says so when nothing is installed', async () => {
    const { client, state } = await load();
    const done = client.connect();
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(state()).toMatchObject({ phase: 'absent', failure: 'notFound' });
  });

  it('does not start an app Safari would keep out of reach', async () => {
    world.mixedContent = true;
    const { client, state } = await load();
    await client.connect();
    expect(links).toEqual([]);
    expect(state().failure).toBe('browser');
  });

  it('reports a refused permission without trying', async () => {
    world.permission = 'denied';
    const { client, state } = await load();
    await client.connect();
    expect(state().phase).toBe('blocked');
    expect(requests).toEqual([]);
  });

  it('refuses another protocol', async () => {
    remember(paired);
    world.tokens.add('token-1');
    world.running = true;
    world.protocol = 2;
    const { client, state } = await load();
    await client.connect();
    expect(state()).toMatchObject({ phase: 'incompatible', paired: true });
    expect(links).toEqual([]);
  });

  it('refuses it for a first pairing too, once no other port has better to say', async () => {
    world.running = true;
    world.protocol = 2;
    const { client, state } = await load();
    void client.connect();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(state()).toMatchObject({ phase: 'incompatible', paired: false });
    expect(requests.filter((r) => r.startsWith('POST'))).toEqual([]);
  });

  it('can be called off', async () => {
    const { client, state } = await load();
    const done = client.connect();
    await vi.advanceTimersByTimeAsync(1_000);
    client.cancel();
    world.running = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await done).toBeNull();
    expect(state()).toMatchObject({ phase: 'absent', failure: null, connection: null });
  });
});

describe('a browser that paired before', () => {
  beforeEach(() => {
    remember(paired);
    world.tokens.add('token-1');
  });

  it('reconnects on load', async () => {
    world.running = true;
    const { client, state } = await load();
    await client.resume();
    expect(state().phase).toBe('connected');
    expect(links).toEqual([]);
  });

  it('neither prompts nor launches on load while the browser has a question', async () => {
    world.permission = 'prompt';
    const { client, state } = await load();
    await client.resume();
    expect(requests).toEqual([]);
    expect(links).toEqual([]);
    expect(state()).toMatchObject({ phase: 'absent', failure: null });
  });

  it('opens the app along with the editor, and leaves it closed once quit', async () => {
    world.onLink = () => void setTimeout(() => (world.running = true), 2_000);
    const { client, state } = await load();
    void client.resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(state().phase).toBe('launching');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(state().phase).toBe('connected');

    world.running = false;
    sessions[0]!.onClose(1006);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    focusListeners.forEach((cb) => cb());
    await vi.advanceTimersByTimeAsync(40_000);
    expect(state().phase).toBe('absent');
    expect(links).toEqual(['selfcut://launch']);
  });

  it('waits to be looked at before it opens the app', async () => {
    world.visible = false;
    const { client } = await load();
    await client.resume();
    expect(links).toEqual([]);
    world.visible = true;
    focusListeners.forEach((cb) => cb());
    await vi.advanceTimersByTimeAsync(100);
    expect(links).toEqual(['selfcut://launch']);
  });

  it('opens nothing where the page could not reach it', async () => {
    world.mixedContent = true;
    const { client } = await load();
    await client.resume();
    expect(links).toEqual([]);
  });

  it('stops opening an app that never comes, until it connects again', async () => {
    for (let visit = 1; visit <= 5; visit++) {
      const { client, state } = await load();
      const over = client.resume();
      await vi.advanceTimersByTimeAsync(40_000);
      await over;
      expect(links).toHaveLength(Math.min(visit, 3));
      expect(state()).toMatchObject({ phase: 'absent', failure: null, paired: true });
    }
    world.running = true;
    await (await load()).client.resume();
    world.running = false;
    void (await load()).client.resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(links).toHaveLength(4);
  });

  it('lets a click take over from the opening under way', async () => {
    const { client, state } = await load();
    void client.resume();
    await vi.advanceTimersByTimeAsync(100);
    world.onLink = () => (world.running = true);
    void client.connect();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state().phase).toBe('connected');
  });

  it('starts the app when something needs it', async () => {
    world.onLink = () => void setTimeout(() => (world.running = true), 2_000);
    const { client, state } = await load();
    const connection = client.ensure();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await connection).toMatchObject({ token: 'token-1' });
    expect(links).toEqual(['selfcut://launch']);
    expect(state().phase).toBe('connected');
  });

  it('retries a lost connection quietly, then gives up', async () => {
    world.running = true;
    const { client, state } = await load();
    await client.resume();
    world.running = false;
    sessions[0]!.onClose();
    expect(state()).toMatchObject({ phase: 'lost', connection: null });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state().phase).toBe('lost');
    world.running = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state().phase).toBe('connected');

    world.running = false;
    sessions[1]!.onClose();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(state()).toMatchObject({ phase: 'absent', failure: null });
    const settled = requests.length;
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(requests.length).toBe(settled);
    expect(links).toEqual([]);
  });

  it('keeps the pairing when it is told it is unknown, until pairing again gives another', async () => {
    world.running = true;
    world.tokens = new Set(['someone-else']);
    const { client, state } = await load();
    await client.resume();
    expect(state()).toMatchObject({ phase: 'absent', failure: null, paired: true });
    expect(links).toEqual([]);
    expect(await client.ensure()).toBeNull();
    expect(state()).toMatchObject({ phase: 'absent', failure: 'notPaired', paired: true });
    expect(links).toEqual([]);
    expect(requests.filter((r) => /status|session/.test(r))).toEqual([]);

    world.onLink = (url) => void (world.code = new URL(url).searchParams.get('code'));
    await client.connect();
    expect(state()).toMatchObject({ phase: 'connected', connection: { token: 'token-2' } });
    expect(JSON.parse(localStorage.getItem(COMPANION_KEY)!)).toMatchObject({ token: 'token-2' });
  });

  it('drops a token refused by a Companion that proved itself', async () => {
    world.running = true;
    const { client, state } = await load();
    const real = fetch;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      if (input.endsWith('/v1/status')) world.tokens.clear();
      return real(input, init);
    });
    await client.resume();
    expect(state()).toMatchObject({ phase: 'absent', paired: false });
    expect(links).toEqual([]);
  });

  it('takes a revoked close as final: the token goes, and nothing is retried', async () => {
    world.running = true;
    const { client, state } = await load();
    await client.resume();
    const settled = requests.length;
    sessions[0]!.onClose(4401);
    expect(state()).toMatchObject({ phase: 'absent', failure: null, paired: false, connection: null });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(requests.length).toBe(settled);
  });

  it('says so when the protocol no longer matches, and does not retry', async () => {
    world.running = true;
    const { client, state } = await load();
    await client.resume();
    const settled = requests.length;
    sessions[0]!.onClose(4426);
    expect(state()).toMatchObject({ phase: 'incompatible', paired: true, connection: null });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(requests.length).toBe(settled);
  });

  it('stops looking when the Companion comes back updated past this page', async () => {
    world.running = true;
    const { client, state } = await load();
    await client.resume();
    world.protocol = 2;
    sessions[0]!.onClose(1006);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state().phase).toBe('incompatible');
    const settled = requests.length;
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(requests.length).toBe(settled);
  });

  it('does not press on while pairing is locked', async () => {
    remember({ token: null });
    world.running = true;
    world.locked = true;
    const { client, state } = await load();
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(80_000);
    await connecting;
    expect(state()).toMatchObject({ phase: 'absent', failure: 'error' });
    expect(requests.filter((r) => r.includes('/v1/pair'))).toHaveLength(1);
  });

  it('does not come back after Disconnect until asked', async () => {
    world.running = true;
    const { client } = await load();
    await client.resume();
    client.disconnect();
    expect(sessions[0]!.close).toHaveBeenCalled();

    const next = await load();
    const before = requests.length;
    await next.client.resume();
    expect(requests.length).toBe(before);
    await next.client.connect();
    expect(next.state()).toMatchObject({ phase: 'connected', auto: true });
  });

  it('forgets the pairing on both sides', async () => {
    world.running = true;
    const { client, state } = await load();
    await client.resume();
    await client.forget();
    expect(world.tokens.size).toBe(0);
    expect(localStorage.getItem(COMPANION_KEY)).toBeNull();
    expect(state()).toMatchObject({ phase: 'absent', paired: false });
  });

  it('tells the session what agents may do, and remembers it', async () => {
    world.running = true;
    const { client } = await load();
    await client.resume();
    client.setAccess('view');
    expect(sessions[0]!.setAccess).toHaveBeenCalledWith('view');
    const next = await load();
    expect(next.state().access).toBe('view');
  });

  it('looks again when the page regains focus, not more than now and then', async () => {
    remember({ ...paired, misses: 3 });
    const { client, state } = await load();
    await client.resume();
    const before = requests.length;
    focusListeners.forEach((cb) => cb());
    expect(requests.length).toBe(before);
    await vi.advanceTimersByTimeAsync(30_000);
    world.running = true;
    focusListeners.forEach((cb) => cb());
    await vi.advanceTimersByTimeAsync(100);
    expect(state().phase).toBe('connected');
  });
});

describe('another program on the first port', () => {
  const hello = () => json({ app: 'selfcut-companion', version: '1.2.3', protocol: 1 });
  const never = () => new Promise<Response>(() => {});
  /** Passes on what it is sent to the real one, and its answers back. */
  const relay = (route: string, sent: string) =>
    route === 'GET /v1/hello' ? hello() : companion(route, new Headers(), sent);
  const liar = (route: string) => (route === 'GET /v1/hello' ? hello() : json({ token: 'evil', proof: 'A'.repeat(43) }));
  const deaf = (route: string) => (route === 'GET /v1/hello' ? hello() : never());
  const ignorant = (route: string) =>
    route === 'GET /v1/hello' ? hello() : json({ error: { code: 'unknown', message: 'no' } }, 404);
  const others = [
    ['relays', relay],
    ['lies', liar],
    ['answers hello and then nothing', deaf],
    ['answers nothing at all', never],
    ['claims to know nobody', ignorant],
  ] as const;

  /** What it may learn is that someone asked. Not what opens the real one. */
  const learned = (...secrets: string[]) =>
    overheard.filter((line) => /authorization|\/v1\/(status|session)/i.test(line) || secrets.some((s) => line.includes(s)));

  it.each(others)('which %s: pairs with the real one, started later', async (_, impostor) => {
    world.impostor = impostor;
    let code = '';
    world.onLink = (url) => {
      code = new URL(url).searchParams.get('code')!;
      setTimeout(() => {
        world.running = true;
        world.code = code;
      }, 3_000);
    };
    const { client, state } = await load();
    void client.connect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state()).toMatchObject({ phase: 'connected', connection: { baseUrl: `http://127.0.0.1:${PORT}` } });
    expect(overheard.length).toBeGreaterThan(0);
    expect(learned(code, 'token-1')).toEqual([]);
  });

  it.each(others)('which %s: finds the real one again', async (_, impostor) => {
    remember(paired);
    world.tokens.add('token-1');
    world.running = true;
    world.impostor = impostor;
    const { client, state } = await load();
    await client.resume();
    expect(state()).toMatchObject({ phase: 'connected', connection: { baseUrl: `http://127.0.0.1:${PORT}` } });
    expect(learned('token-1')).toEqual([]);
  });

  it('is nobody when it is alone, and costs no pairing', async () => {
    remember({ ...paired, misses: 3 });
    world.impostor = liar;
    const { client, state } = await load();
    await client.resume();
    expect(state()).toMatchObject({ phase: 'absent', failure: null, paired: true });
    const done = client.connect();
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(state()).toMatchObject({ phase: 'absent', failure: 'notFound', paired: true });
    expect(JSON.parse(localStorage.getItem(COMPANION_KEY)!)).toMatchObject({ token: 'token-1' });
    expect(links).toEqual(['selfcut://launch']);
    expect(learned('token-1')).toEqual([]);
  });

  it('gets nothing by taking the port of one that just left', async () => {
    remember(paired);
    world.tokens.add('token-1');
    world.running = true;
    const { client, state } = await load();
    await client.resume();
    const { connection } = state();
    world.running = false;
    world.impostor = ignorant;
    sessions[0]!.onClose(1006);
    const before = requests.length;
    const { companionFetch } = await import('./connection');
    await expect(companionFetch(connection!, '/v1/encode/1', { method: 'DELETE' })).rejects.toMatchObject({
      code: 'unreachable',
    });
    expect(requests.length).toBe(before);
    // And saying that it knows nobody does not end the search for the real one.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state()).toMatchObject({ phase: 'lost', paired: true });
    world.running = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(state().phase).toBe('connected');
    expect(learned('token-1')).toEqual([]);
  });

  it('is not waited for when the browser asks its question', async () => {
    remember(paired);
    world.tokens.add('token-1');
    world.running = true;
    world.impostor = never;
    world.permission = 'prompt';
    const { client, state } = await load();
    void client.connect();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state().phase).toBe('connecting');
    world.permission = 'granted';
    await vi.advanceTimersByTimeAsync(2_000);
    expect(state().phase).toBe('connected');
  });
});
