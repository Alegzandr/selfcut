import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset } from '../types';
import type { ProbeResult } from '../media/probe';
import type { SessionHandle, SessionOptions } from './session';

/**
 * A page talking to a Companion made of a fake socket and a fake `fetch`, over
 * the real store. Only the decoders are stood in for: node has none.
 */

const probe = vi.hoisted(() => ({
  probeFile: vi.fn<(file: File) => Promise<ProbeResult>>(),
  ensureAssetVisuals: vi.fn(),
}));
vi.mock('../media/probe', () => probe);

let useStore: typeof import('../store/store').useStore;
let openSession: typeof import('./session').openSession;
let serializeProject: typeof import('../lib/projectFile').serializeProject;

type Message = Record<string, any>; // eslint-disable-line typescript/no-explicit-any

class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket;
  static refuse = false;
  readyState = 0;
  sent: Message[] = [];
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.last = this;
    queueMicrotask(() => {
      if (FakeSocket.refuse) return this.drop();
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(text: string): void {
    this.sent.push(JSON.parse(text) as Message);
  }
  close(): void {
    this.drop();
  }
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) });
  }
}

/** Files the Companion serves, by media id. */
const served = new Map<string, string>();
let fetched: string[];

beforeAll(async () => {
  const g = globalThis as { document?: unknown };
  g.document ??= { documentElement: {} };
  ({ useStore } = await import('../store/store'));
  ({ openSession } = await import('./session'));
  ({ serializeProject } = await import('../lib/projectFile'));
});

beforeEach(() => {
  useStore.getState().resetProject();
  useStore.setState({ past: [], future: [] });
  FakeSocket.refuse = false;
  served.clear();
  fetched = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const { pathname } = new URL(input);
    fetched.push(`${init.method ?? 'GET'} ${pathname}`);
    init.signal?.throwIfAborted();
    if (pathname === '/v1/session') return new Response(JSON.stringify({ ticket: 'T' }));
    const media = /^\/v1\/media\/([^/]+)$/.exec(pathname)?.[1];
    if (media && served.has(media)) return new Response(served.get(media));
    const body = { error: { code: 'not_found', message: 'no such thing' } };
    return new Response(JSON.stringify(body), { status: 404 });
  });
  probe.probeFile.mockReset();
  probe.probeFile.mockImplementation(async (file) => ({ asset: asset(`probed-${file.name}`, file) }));
});
afterEach(() => {
  handle?.close();
  handle = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function asset(id: string, file = new File(['x'], `${id}.mp4`), patch: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id,
    file,
    kind: 'video',
    durationMs: 10_000,
    width: 1920,
    height: 1080,
    hasAudio: false,
    audioTracks: [],
    thumbnails: [],
    ...patch,
  };
}

let handle: SessionHandle | null = null;
const callbacks = { onAgents: vi.fn(), onAgentEdit: vi.fn(), onClose: vi.fn() };
async function connect(options: Partial<SessionOptions> = {}): Promise<FakeSocket> {
  for (const fn of Object.values(callbacks)) fn.mockReset();
  handle = await openSession({
    connection: { baseUrl: 'http://127.0.0.1:47811', token: 'P', session: 'page-1' },
    role: 'tab',
    access: 'edit',
    appVersion: '1.0.0',
    ...callbacks,
    ...options,
  });
  return FakeSocket.last;
}

const agent = { id: 'a', name: 'Test' };
let nextId = 1;
async function reply(socket: FakeSocket, id: number): Promise<Message> {
  return vi.waitFor(() => {
    const found = socket.sent.find((m) => m.type === 'response' && m.id === id);
    if (!found) throw new Error('no answer');
    return found;
  });
}
function ask(socket: FakeSocket, method: string, params: unknown): number {
  const id = nextId++;
  socket.receive({ type: 'request', id, method, params });
  return id;
}
const request = (socket: FakeSocket, method: string, params: unknown) => reply(socket, ask(socket, method, params));
const command = (socket: FakeSocket, name: string, args: unknown = {}) =>
  request(socket, 'command', { name, args, agent });
const marker = (at_ms: number) => ({ operations: [{ op: 'add_marker', at_ms }] });
const media = (name: string) => {
  served.set(name, name);
  return { mediaId: name, name, size: name.length, lastModified: 1000 };
};

describe('opening', () => {
  it('trades the token for a ticket and says hello first', async () => {
    const socket = await connect();
    expect(socket.url).toBe('ws://127.0.0.1:47811/v1/ws');
    expect(socket.protocols).toEqual(['selfcut.v1', 'ticket.T']);
    expect(socket.sent).toEqual([
      {
        type: 'hello',
        role: 'tab',
        protocol: 1,
        appVersion: '1.0.0',
        access: 'edit',
        project: expect.objectContaining({ id: useStore.getState().project.id, clips: 0, revision: 1 }),
      },
    ]);
  });

  it('rejects when the Companion turns it down', async () => {
    FakeSocket.refuse = true;
    await expect(connect()).rejects.toMatchObject({ code: 'unreachable' });
  });
});

describe('commands', () => {
  it('edits, reports the edit once, and keeps quiet about undo', async () => {
    const socket = await connect();
    const answer = await command(socket, 'edit_timeline', { ...marker(100), summary: 'Mark the start' });
    expect(answer).toMatchObject({ ok: true, result: { mutated: true, data: { applied: true } } });
    expect(callbacks.onAgentEdit).toHaveBeenCalledExactlyOnceWith({
      agent,
      tool: 'edit_timeline',
      summary: 'Mark the start',
      operations: 1,
    });
    expect(useStore.getState().past).toHaveLength(1);
    // The brief the Companion holds is already the one the answer is about.
    const event = socket.sent.findIndex((m) => m.type === 'event');
    expect(socket.sent[event]).toMatchObject({ name: 'project', project: { revision: 2 } });
    expect(event).toBeLessThan(socket.sent.indexOf(answer));

    await command(socket, 'history', { action: 'undo' });
    expect(useStore.getState().project.markers ?? []).toHaveLength(0);
    expect(callbacks.onAgentEdit).toHaveBeenCalledTimes(1);
  });

  it('answers a refusal with its code, and survives a callback that throws', async () => {
    const socket = await connect();
    callbacks.onAgentEdit.mockImplementation(() => {
      throw new Error('toast is broken');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await command(socket, 'edit_timeline', marker(5))).toMatchObject({ ok: true });
    expect(await command(socket, 'edit_timeline', marker(5))).toMatchObject({
      ok: false,
      error: { code: 'marker_exists', details: { operation: 0, op: 'add_marker' } },
    });
  });

  it.each([
    ['not json', '{', null],
    ['not an object', 'null', null],
    ['no id', { type: 'request', method: 'command' }, null],
    ['an unknown type', { type: 'dance' }, null],
    ['an unknown method', { type: 'request', id: 900, method: 'format.disk', params: {} }, 'unknown_method'],
    ['a method of Object', { type: 'request', id: 901, method: 'constructor', params: {} }, 'unknown_method'],
    ['no params', { type: 'request', id: 902, method: 'command' }, 'invalid_arguments'],
    ['an unknown tool', { type: 'request', id: 903, method: 'command', params: { name: 'x', args: {}, agent } }, 'unknown_tool'],
    ['two formats', { type: 'request', id: 904, method: 'render', params: { presetId: 'a', native: 'h264_hw', outputId: 'o', agent } }, 'invalid_arguments'],
    ['a preset of another shape', { type: 'request', id: 905, method: 'render', params: { presetId: 'tiktok-1080', outputId: 'o', agent } }, 'unknown_preset'],
  ])('is not thrown off by %s', async (_name, message, code) => {
    const socket = await connect();
    socket.receive(message);
    if (code) {
      const answer = await reply(socket, (message as { id: number }).id);
      expect(answer).toMatchObject({ ok: false, error: { code } });
    }
    expect(await command(socket, 'get_project')).toMatchObject({ ok: true });
  });

  it('cancels a request on demand', async () => {
    const socket = await connect();
    useStore.getState().beginGesture();
    const id = ask(socket, 'command', { name: 'edit_timeline', args: marker(1), agent });
    socket.receive({ type: 'cancel', id });
    expect(await reply(socket, id)).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    useStore.getState().endGesture();
    expect(useStore.getState().project.markers ?? []).toHaveLength(0);
  });
});

describe('access', () => {
  it('shows nothing and answers nothing when off', async () => {
    const socket = await connect({ access: 'off' });
    expect(socket.sent[0]).toMatchObject({ access: 'off', project: null });
    for (const [method, params] of [
      ['command', { name: 'get_project', args: {}, agent }],
      ['project.serialize', {}],
      ['media.import', { items: [media('a.mp4')], place: 'none', agent }],
      ['nonsense', {}],
    ] as const) {
      const answer = await request(socket, method, params);
      expect(answer.ok).toBe(false);
      if (method !== 'nonsense') expect(answer.error.code).toBe('access_off');
    }
    useStore.getState().addMarkerAtPlayhead();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(socket.sent.filter((m) => m.type === 'event')).toEqual([]);
  });

  it('lets agents look and not touch when view', async () => {
    const socket = await connect({ access: 'view' });
    expect(await command(socket, 'get_project')).toMatchObject({ ok: true });
    expect(await request(socket, 'project.serialize', {})).toMatchObject({ ok: true });
    const { project } = useStore.getState();
    for (const [method, params] of [
      ['command', { name: 'edit_timeline', args: marker(1), agent }],
      ['command', { name: 'history', args: { action: 'undo' }, agent }],
      ['media.import', { items: [media('a.mp4')], place: 'none', agent }],
      ['media.relink', { assetId: 'x', item: media('a.mp4'), agent }],
    ] as const) {
      expect(await request(socket, method, params)).toMatchObject({ ok: false, error: { code: 'access_view_only' } });
    }
    expect(useStore.getState().project).toBe(project);
    expect(fetched).toEqual(['POST /v1/session']);
  });

  it('stops what is under way when the user takes the permission back', async () => {
    const socket = await connect();
    useStore.getState().beginGesture();
    const id = ask(socket, 'command', { name: 'edit_timeline', args: marker(1), agent });
    handle!.setAccess('view');
    expect(await reply(socket, id)).toMatchObject({ error: { code: 'access_view_only' } });
    expect(socket.sent).toContainEqual({ type: 'event', name: 'access', access: 'view' });
    handle!.setAccess('off');
    expect(socket.sent.at(-1)).toEqual({ type: 'event', name: 'project', project: null });
    useStore.getState().endGesture();
  });
});

describe('the project event', () => {
  it('comes once for a burst, with the last state', async () => {
    const socket = await connect();
    vi.useFakeTimers();
    for (let i = 0; i < 5; i++) useStore.getState().renameCurrentProject(`v${i}`);
    expect(socket.sent).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(socket.sent.slice(1)).toEqual([
      { type: 'event', name: 'project', project: expect.objectContaining({ name: 'v4', revision: 6 }) },
    ]);
  });
});

describe('losing the connection', () => {
  it('tells the app, stops the work, and leaves the project alone', async () => {
    const socket = await connect();
    const { project } = useStore.getState();
    useStore.getState().beginGesture();
    ask(socket, 'command', { name: 'edit_timeline', args: marker(1), agent });
    socket.drop(4401);
    expect(callbacks.onClose).toHaveBeenCalledExactlyOnceWith(4401);
    expect(handle!.closed).toBe(true);
    useStore.getState().endGesture();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(useStore.getState().project).toBe(project);
    expect(() => handle!.setAccess('off')).not.toThrow();
    useStore.getState().renameCurrentProject('still editing');
  });

  it('says nothing when the app itself hung up', async () => {
    await connect();
    handle!.close();
    handle!.close();
    expect(callbacks.onClose).not.toHaveBeenCalled();
  });
});

describe('media', () => {
  it('imports a batch as one undo step and names what failed', async () => {
    const socket = await connect();
    const missing = { ...media('gone.mp4'), mediaId: 'nowhere' };
    const answer = await request(socket, 'media.import', {
      items: [media('a.mp4'), missing, media('b.mp4')],
      place: 'append',
      agent,
    });
    expect(answer.result).toMatchObject({
      mutated: true,
      data: {
        imported: [
          { asset_id: 'probed-a.mp4', name: 'a.mp4', clip: { start_ms: 0 } },
          { asset_id: 'probed-b.mp4', clip: { start_ms: 10_000 } },
        ],
        failed: [{ name: 'gone.mp4', error: 'no such thing' }],
      },
    });
    const { assets, past } = useStore.getState();
    expect(assets['probed-a.mp4']!.file).toMatchObject({ name: 'a.mp4', size: 5, lastModified: 1000 });
    expect(past).toHaveLength(1);
    expect(callbacks.onAgentEdit).toHaveBeenCalledOnce();
    useStore.getState().undo();
    expect(Object.keys(useStore.getState().assets)).toEqual([]);
  });

  it('knows a file it already has, without fetching it again', async () => {
    const socket = await connect();
    await request(socket, 'media.import', { items: [media('a.mp4')], place: 'none', agent });
    fetched = [];
    const answer = await request(socket, 'media.import', { items: [media('a.mp4')], place: 'none', agent });
    expect(answer.result.data.imported).toMatchObject([{ asset_id: 'probed-a.mp4', already_in_project: true }]);
    expect(answer.result.mutated).toBe(false);
    expect(fetched).toEqual([]);
  });

  it('makes one asset of a file listed twice, and places it as often as asked', async () => {
    const socket = await connect();
    const items = [media('a.mp4'), media('a.mp4')];
    const answer = await request(socket, 'media.import', { items, place: 'append', agent });
    expect(answer.result.data.imported).toMatchObject([
      { asset_id: 'probed-a.mp4', clip: { start_ms: 0 } },
      { asset_id: 'probed-a.mp4', already_in_project: true, clip: { start_ms: 10_000 } },
    ]);
    expect(probe.probeFile).toHaveBeenCalledOnce();
    expect(Object.keys(useStore.getState().assets)).toEqual(['probed-a.mp4']);
  });

  it('reads a file once when two entries bring the same lost source back', async () => {
    const socket = await connect();
    const lost = new File(['a.mp4'], 'a.mp4', { lastModified: 1000 });
    useStore.getState().addAsset(asset('v', lost, { disconnected: true }));
    const items = [media('a.mp4'), media('a.mp4')];
    const answer = await request(socket, 'media.import', { items, place: 'none', agent });
    expect(answer.result.data.imported).toMatchObject([{ asset_id: 'v' }, { asset_id: 'v' }]);
    expect(probe.probeFile).toHaveBeenCalledOnce();
    expect(useStore.getState().assets.v!.disconnected).toBeUndefined();
  });

  it('turns subtitles into captions and .cube files into LUTs', async () => {
    const socket = await connect();
    served.set('s', '1\n00:00:01,000 --> 00:00:02,000\nHello\n');
    served.set('l', 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
    const answer = await request(socket, 'media.import', {
      items: [
        { mediaId: 's', name: 'subs.srt', size: served.get('s')!.length, lastModified: 1 },
        { mediaId: 'l', name: 'look.cube', size: served.get('l')!.length, lastModified: 1 },
      ],
      place: 'none',
      agent,
    });
    expect(answer.result.data.imported).toMatchObject([
      { kind: 'captions', cues: 1, track_id: expect.any(String) },
      { kind: 'lut', lut_id: expect.any(String) },
    ]);
    expect(useStore.getState().project.luts).toMatchObject([{ name: 'look', size: 2 }]);
  });

  it('drops an import when the user opens another project meanwhile', async () => {
    const socket = await connect();
    let finish = () => {};
    probe.probeFile.mockImplementation(
      (file) => new Promise((resolve) => (finish = () => resolve({ asset: asset('late', file) }))),
    );
    const id = ask(socket, 'media.import', { items: [media('a.mp4')], place: 'append', agent });
    await vi.waitFor(() => expect(probe.probeFile).toHaveBeenCalled());
    useStore.getState().resetProject();
    finish();
    expect(await reply(socket, id)).toMatchObject({ ok: false, error: { code: 'project_changed' } });
    expect(useStore.getState().assets).toEqual({});
  });

  it('relinks without asking, and refuses another kind of file', async () => {
    const socket = await connect();
    useStore.getState().addAsset(asset('v', undefined, { disconnected: true }));
    useStore.getState().addClipFromAsset('v');
    probe.probeFile.mockImplementationOnce(async (file) => ({ asset: asset('s', file, { kind: 'audio' }) }));
    const refused = await request(socket, 'media.relink', { assetId: 'v', item: media('song.mp3'), agent });
    expect(refused.error.code).toBe('kind_mismatch');

    probe.probeFile.mockImplementationOnce(async (file) => ({ asset: asset('n', file, { durationMs: 4000 }) }));
    const answer = await request(socket, 'media.relink', { assetId: 'v', item: media('short.mp4'), agent });
    expect(answer.result.data).toMatchObject({ asset: { id: 'v', name: 'short.mp4' }, warnings: [expect.any(String)] });
    expect(useStore.getState().assets.v!.disconnected).toBeUndefined();
    expect(useStore.getState().project.tracks.flatMap((t) => t.clips)[0]!.sourceOutMs).toBe(4000);
  });
});

describe('project files', () => {
  it('are for the engine alone', async () => {
    const socket = await connect();
    const answer = await request(socket, 'project.load', { document: null, name: 'x', media: [] });
    expect(answer.error.code).toBe('not_supported');
  });

  it('starts a new project', async () => {
    const socket = await connect({ role: 'engine' });
    await request(socket, 'project.load', { document: null, name: 'Trailer', aspectRatio: '9:16', media: [] });
    expect(useStore.getState().project).toMatchObject({ name: 'Trailer', aspectRatio: '9:16' });
    expect(useStore.getState().past).toEqual([]);
  });

  it('opens a document with its sources, and saves it naming the same files', async () => {
    const { addAsset, addClipFromAsset } = useStore.getState();
    addAsset(asset('here', new File(['here'], 'here', { lastModified: 1000 })));
    addAsset(asset('lost', new File(['12345'], 'lost.mp4', { lastModified: 7 })));
    addAsset(
      asset('made', new File(['remuxed'], 'made.mkv'), {
        originalSource: { name: 'made.avi', size: 99, lastModified: 5 },
      }),
    );
    addClipFromAsset('here');
    const { project, assets } = useStore.getState();
    const document = serializeProject(project, assets);
    useStore.getState().resetProject();

    const socket = await connect({ role: 'engine' });
    const loaded = await request(socket, 'project.load', {
      document,
      name: 'file name',
      media: [{ assetId: 'here', item: media('here') }],
    });
    expect(loaded.result.data.missing.map((m: { asset_id: string }) => m.asset_id)).toEqual(['lost', 'made']);
    expect(useStore.getState().project.tracks).toEqual(project.tracks);
    expect(useStore.getState().assets.here).toMatchObject({ id: 'here', file: { name: 'here', size: 4 } });

    useStore.getState().replaceAssetSource(
      'made',
      asset('made', new File(['converted again'], 'x.mp4'), {
        originalSource: { name: 'made.mkv', size: 7, lastModified: assets.made!.file.lastModified },
      }),
    );
    const saved = await request(socket, 'project.serialize', {});
    const sources = (text: string) =>
      (JSON.parse(text) as { assets: { source: unknown }[] }).assets.map((a) => a.source);
    expect(sources(saved.result.data.document)).toEqual(sources(document));
  });

  it('keeps the project that was open when the next one cannot be', async () => {
    const socket = await connect({ role: 'engine' });
    const { project } = useStore.getState();
    const answer = await request(socket, 'project.load', { document: '{}', name: 'x', media: [] });
    expect(answer.ok).toBe(false);
    expect(useStore.getState().project).toBe(project);
  });
});
