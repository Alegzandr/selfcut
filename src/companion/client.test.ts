import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientDeps, LoopbackPermission } from './client';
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
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

interface World {
  running: boolean;
  protocol: number;
  /** The code the operating system handed over, if the link got there. */
  code: string | null;
  tokens: Set<string>;
  /** Too many wrong codes: pairing answers 429 to everyone. */
  locked: boolean;
  permission: LoopbackPermission;
  mixedContent: boolean;
  onLink: (url: string) => void;
}

let world: World;
let requests: string[];
let links: string[];
let focusListeners: Set<() => void>;
let sessions: { access: string; onClose: (code?: number) => void; close: ReturnType<typeof vi.fn>; setAccess: ReturnType<typeof vi.fn> }[];

function serve(input: string, init?: RequestInit): Response {
  const url = new URL(input);
  if (!world.running || Number(url.port) !== PORT) throw new TypeError('Failed to fetch');
  const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '');
  const route = `${init?.method ?? 'GET'} ${url.pathname}`;
  if (route === 'GET /v1/hello') {
    return json({ app: 'selfcut-companion', version: '1.2.3', protocol: world.protocol });
  }
  if (route === 'POST /v1/pair') {
    if (world.locked) return json({ error: { code: 'pairing_locked', message: 'no' } }, 429);
    const { code } = JSON.parse(String(init?.body)) as { code: string };
    if (code !== world.code) return json({ error: { code: 'invalid_code', message: 'no' } }, 403);
    world.code = null;
    world.tokens.add('token-1');
    return json({ token: 'token-1' });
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
    loopbackIsMixedContent: () => world.mixedContent,
  };
  return { store, client: createClient(deps), state: () => store.useCompanion.getState() };
}

const paired = { token: 'token-1', access: 'edit', auto: true, known: null } as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', new MemoryStorage());
  requests = [];
  links = [];
  sessions = [];
  focusListeners = new Set();
  world = {
    running: false,
    protocol: 1,
    code: null,
    tokens: new Set(),
    locked: false,
    permission: 'granted',
    mixedContent: false,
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
    world.running = true;
    world.protocol = 2;
    const { client, state } = await load();
    await client.connect();
    expect(state().phase).toBe('incompatible');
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

  it('neither prompts nor launches on load', async () => {
    world.permission = 'prompt';
    const { client, state } = await load();
    await client.resume();
    expect(requests).toEqual([]);
    world.permission = 'granted';
    await client.resume();
    expect(links).toEqual([]);
    expect(state()).toMatchObject({ phase: 'absent', failure: null });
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

  it('drops a revoked token instead of retrying it', async () => {
    world.running = true;
    world.tokens.clear();
    const { client, state } = await load();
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

  it.each([
    ['revoked', (w: World): void => w.tokens.clear(), 'absent'],
    ['updated past this page', (w: World): void => void (w.protocol = 2), 'incompatible'],
  ] as const)('stops looking when the Companion comes back %s', async (_, change, phase) => {
    world.running = true;
    const { client, state } = await load();
    await client.resume();
    change(world);
    sessions[0]!.onClose(1006);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state().phase).toBe(phase);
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
