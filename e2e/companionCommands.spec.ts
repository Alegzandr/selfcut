import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WebSocketRoute } from '@playwright/test';
import { test, expect, type Page } from './test';
import { appModuleUrl } from './appModule';

/**
 * The page's side of the Local Companion, in a real browser: what an agent asks
 * for is decoded, composited and encoded for real, and only the native app is
 * stood in for, by a server small enough to read here.
 *
 * What it can check that the unit tests cannot is the pixels: that a preview is
 * the timeline and not black, and that a native export posts every frame, whole
 * and in order.
 */

const FIXTURE_MP4 = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'clip.mp4');
const TOKEN = 'page-token';

interface Encode {
  request: { width: number; height: number; fps: number; frames: number; audio: boolean };
  audio: Buffer | null;
  /** Mean brightness, alpha and a hash-like sample of each frame, by index. */
  frames: Map<number, { mean: number; alpha: number; corner: string }>;
  finished: boolean;
}

class FakeCompanion {
  readonly encodes = new Map<string, Encode>();
  readonly outputs = new Map<string, Buffer>();
  readonly media = new Map<string, Buffer>();
  readonly deleted: string[] = [];
  readonly convertedNames: string[] = [];
  /** Hold the answer to every frame post, to catch an export in the act. */
  stall = false;
  private polls = 0;

  private constructor(private readonly server: Server) {}

  static async start(): Promise<FakeCompanion> {
    const server = createServer((req, res) => {
      companion.serve(req, res).catch((err: unknown) => {
        res.writeHead(500).end(String(err));
      });
    });
    const companion = new FakeCompanion(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return companion;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.server.closeAllConnections();
    this.server.close();
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url!, this.baseUrl);
    const headers: Record<string, string> = {
      'Access-Control-Allow-Origin': req.headers.origin ?? '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-File-Name, X-Session',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '600',
    };
    const json = (body: unknown, status = 200) =>
      res.writeHead(status, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (req.method === 'OPTIONS') return void res.writeHead(204, headers).end();
    const body = await read(req);
    const route = `${req.method} ${url.pathname}`;

    if (route === 'POST /v1/engine') {
      expect(JSON.parse(body.toString())).toEqual({ ticket: 'launch-ticket' });
      return void json({ token: TOKEN });
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return void json({ error: { code: 'unauthorized', message: 'no' } }, 401);
    }
    if (route === 'POST /v1/session') return void json({ ticket: 'socket-ticket' });

    const [, , kind, id = '', step = ''] = url.pathname.split('/');
    if (kind === 'media' && this.media.has(id)) {
      return void res.writeHead(200, headers).end(this.media.get(id));
    }
    if (kind === 'outputs' && req.method === 'PUT') {
      this.outputs.set(id, body);
      return void json({});
    }
    if (kind === 'encode') {
      if (!id) {
        const next = `encode-${this.encodes.size + 1}`;
        const request = JSON.parse(body.toString()) as Encode['request'];
        this.encodes.set(next, { request, audio: null, frames: new Map(), finished: false });
        return void json({ id: next, name: 'out.mov' });
      }
      const encode = this.encodes.get(id)!;
      if (req.method === 'DELETE') this.deleted.push(id);
      if (step === 'audio') encode.audio = body;
      if (step === 'frames') {
        if (this.stall) return;
        const { width, height } = encode.request;
        const size = width * height * 4;
        const first = Number(url.searchParams.get('index'));
        if (body.length === 0 || body.length % size !== 0) return void json({ error: { code: 'size', message: 'partial frame' } }, 400);
        for (let i = 0; i * size < body.length; i++) {
          encode.frames.set(first + i, inspect(body.subarray(i * size, (i + 1) * size)));
        }
      }
      if (step === 'finish') {
        encode.finished = true;
        return void json({ path: '/renders/out.mov', name: 'out.mov', size: 1234 });
      }
      return void json({});
    }
    if (kind === 'convert') {
      if (!id) {
        this.convertedNames.push(decodeURIComponent(String(req.headers['x-file-name'])));
        return void json({ id: 'convert-1' });
      }
      if (step === 'file') return void res.writeHead(200, headers).end(readFileSync(FIXTURE_MP4));
      if (req.method === 'DELETE') this.deleted.push(id);
      return void json(++this.polls < 3 ? { state: 'running', progress: this.polls / 3 } : { state: 'done', progress: 1, name: 'converted.mp4' });
    }
    json({ error: { code: 'not_found', message: route } }, 404);
  }
}

async function read(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Enough of a frame to know it is a picture, opaque, and not the one before it. */
function inspect(frame: Buffer): { mean: number; alpha: number; corner: string } {
  let sum = 0;
  let alpha = 255;
  let count = 0;
  let corner = '';
  for (let i = 0; i < frame.length; i += 4 * 997) {
    sum += frame[i]! + frame[i + 1]! + frame[i + 2]!;
    alpha = Math.min(alpha, frame[i + 3]!);
    count += 3;
    if (count % 60 === 0) corner += frame[i]!.toString(16);
  }
  return { mean: sum / count, alpha, corner };
}

const agent = { id: 'e2e', name: 'Test' };

/** Run an engine tool inside the page, on the page's own store. */
async function run(page: Page, name: string, args: unknown): Promise<any> { // eslint-disable-line typescript/no-explicit-any
  const module = await appModuleUrl(page, '/src/companion/commands/index.ts');
  return page.evaluate(
    async (call) => {
      const { runCommand } = (await import(call.module)) as {
        runCommand: (tool: string, input: unknown, ctx: unknown) => Promise<unknown>;
      };
      const signal = new AbortController().signal;
      return runCommand(call.name, call.args, { agent: call.agent, signal, progress: () => {} });
    },
    { module, name, args, agent },
  );
}

/** Decode the pictures a tool returned and measure them. */
async function look(page: Page, images: { data: string; mimeType: string }[]) {
  return page.evaluate(async (list) => {
    const out: { width: number; height: number; mean: number; signature: string }[] = [];
    for (const { data, mimeType } of list) {
      const blob = await (await fetch(`data:${mimeType};base64,${data}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(32, 18);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0, 32, 18);
      const px = ctx.getImageData(0, 0, 32, 18).data;
      let sum = 0;
      for (let i = 0; i < px.length; i += 4) sum += px[i]! + px[i + 1]! + px[i + 2]!;
      const signature = Array.from({ length: 32 }, (_, i) => px[i * 72]! >> 4).join();
      out.push({ width: bitmap.width, height: bitmap.height, mean: sum / (px.length * 0.75), signature });
    }
    return out;
  }, images);
}

async function openWithFixture(page: Page): Promise<string> {
  await page.goto('/app/');
  await page.setInputFiles('input[type="file"]', FIXTURE_MP4);
  await expect(page.locator('[data-clip-id]')).toHaveCount(1);
  const { data } = await run(page, 'get_project', {});
  return data.assets[0].id as string;
}

test('an agent edits the open project, and looks at what it did', async ({ page }) => {
  const asset = await openWithFixture(page);
  const { data: edit } = await run(page, 'edit_timeline', {
    operations: [
      { op: 'split_clip', at_ms: 1000 },
      { op: 'add_clip', asset_id: asset, source_in_ms: 500, source_out_ms: 1500, ref: 'extra' },
      { op: 'add_text', text: 'Hello', at_ms: 0, duration_ms: 1000, size: 0.2 },
    ],
  });
  expect(edit.applied).toBe(true);
  // In the editor the user is looking at, and gone with one Ctrl+Z.
  await expect(page.locator('[data-clip-id]')).toHaveCount(4);

  const frames = await run(page, 'preview_frames', { times_ms: [100, 1500, 2800], max_side: 640 });
  expect(frames.data.times_ms).toEqual([100, 1500, 2800]);
  const pictures = await look(page, frames.images);
  expect(pictures).toHaveLength(3);
  for (const picture of pictures) {
    expect(picture).toMatchObject({ width: 640, height: 360 });
    expect(picture.mean).toBeGreaterThan(12);
  }
  expect(new Set(pictures.map((p) => p.signature)).size).toBe(3);

  const sheet = await run(page, 'preview_frames', { count: 9, max_side: 800 });
  const [contact] = await look(page, sheet.images);
  expect(sheet.images).toHaveLength(1);
  expect(Math.max(contact!.width, contact!.height)).toBeLessThanOrEqual(800);

  await page.keyboard.press('Control+z');
  await expect(page.locator('[data-clip-id]')).toHaveCount(1);
});

test('a source and a mix are listened to', async ({ page }) => {
  await page.goto('/app/');
  await page.setInputFiles('input[type="file"]', path.join(path.dirname(FIXTURE_MP4), 'tone.wav'));
  await expect(page.locator('[data-clip-id]')).toHaveCount(1);
  const { data: project } = await run(page, 'get_project', {});
  const { data } = await run(page, 'inspect_media', {
    asset_id: project.assets[0].id,
    silences: {},
    levels: { points: 10 },
  });
  expect(data.levels).toHaveLength(10);
  expect(Math.max(...data.levels.map((l: { peak_dbfs: number }) => l.peak_dbfs))).toBeGreaterThan(-60);

  const before = (await run(page, 'measure_loudness', {})).data;
  expect(before.silent).toBe(false);
  await run(page, 'edit_timeline', {
    operations: [{ op: 'set_audio', clip_ids: [project.tracks.at(-1).clips[0].id], volume_db: -6 }],
  });
  const after = (await run(page, 'measure_loudness', {})).data;
  expect(after.integrated_lufs - before.integrated_lufs).toBeCloseTo(-6, 0);
});

test('a source is sampled as a contact sheet', async ({ page }) => {
  const asset = await openWithFixture(page);
  const result = await run(page, 'inspect_media', { asset_id: asset, frames: { count: 4 } });
  expect(result.data.frames_at_ms).toHaveLength(4);
  const [sheet] = await look(page, result.images);
  expect(sheet!.mean).toBeGreaterThan(12);
});

test.describe('with a Companion', () => {
  let companion: FakeCompanion;
  test.beforeEach(async () => {
    companion = await FakeCompanion.start();
  });
  test.afterEach(() => companion.stop());

  interface NativeCall {
    width: number;
    height: number;
    region?: { startMs: number; endMs: number };
  }
  async function exportNatively(page: Page, call: NativeCall) {
    const urls = {
      native: await appModuleUrl(page, '/src/companion/nativeExport.ts'),
      store: await appModuleUrl(page, '/src/store/store.ts'),
    };
    return page.evaluate(
      async ({ modules, options, connection }) => {
        const { startNativeExport } = await import(modules.native);
        const { useStore } = await import(modules.store);
        const { project, assets } = useStore.getState();
        const progress: number[] = [];
        const handle = startNativeExport(
          { connection, project, assets, format: 'prores422hq', name: 'out', normalize: true, ...options },
          (v: number) => progress.push(v),
        );
        (globalThis as { cancelExport?: () => void }).cancelExport = handle.cancel;
        return handle.promise.then(
          (result: unknown) => ({ result, progress }),
          (err: Error) => ({ error: err.name, progress }),
        );
      },
      { modules: urls, options: call, connection: { baseUrl: companion.baseUrl, token: TOKEN, session: 'page-1' } },
    );
  }

  test('a native export posts every frame, whole, in order, with its sound', async ({ page }) => {
    await openWithFixture(page);
    const { result, progress } = await exportNatively(page, {
      width: 1280,
      height: 720,
      region: { startMs: 500, endMs: 1500 },
    });
    expect(result).toEqual({ path: '/renders/out.mov', name: 'out.mov', size: 1234 });
    expect(progress.at(-1)).toBe(1);
    expect([...progress].sort((a, b) => a - b)).toEqual(progress);

    const encode = companion.encodes.get('encode-1')!;
    const { frames, fps, audio } = encode.request;
    expect(frames).toBe(fps);
    expect([...encode.frames.keys()].sort((a, b) => a - b)).toEqual([...Array(frames).keys()]);
    for (const frame of encode.frames.values()) {
      expect(frame.mean).toBeGreaterThan(12);
      expect(frame.alpha).toBe(255);
    }
    expect(new Set([...encode.frames.values()].map((f) => f.corner)).size).toBeGreaterThan(frames / 3);
    expect(encode.finished).toBe(true);
    if (audio) expect(encode.audio!.toString('latin1', 0, 4)).toBe('RIFF');
    expect(companion.deleted).toEqual([]);
  });

  test('cancelling a native export tells the Companion to drop it', async ({ page }) => {
    await openWithFixture(page);
    companion.stall = true;
    const ended = exportNatively(page, { width: 1280, height: 720 });
    await expect.poll(() => companion.encodes.size).toBe(1);
    await page.waitForTimeout(300);
    await page.evaluate(() => (globalThis as { cancelExport?: () => void }).cancelExport!());
    expect((await ended).error).toBe('ExportCanceledError');
    await expect.poll(() => companion.deleted).toEqual(['encode-1']);
  });

  test('a file is converted and comes back under its own date', async ({ page }) => {
    await page.goto('/app/');
    const module = await appModuleUrl(page, '/src/companion/convert.ts');
    const converted = await page.evaluate(
      async ({ url, connection }) => {
        const { convertWithCompanion } = await import(url);
        const seen: number[] = [];
        const file: File = await convertWithCompanion(
          connection,
          new File(['raw'], 'été 1.mov', { lastModified: 42 }),
          { onProgress: (v: number) => seen.push(v) },
        );
        return { name: file.name, size: file.size, lastModified: file.lastModified, seen };
      },
      { url: module, connection: { baseUrl: companion.baseUrl, token: TOKEN, session: 'page-1' } },
    );
    expect(converted).toMatchObject({ name: 'converted.mp4', lastModified: 42, size: readFileSync(FIXTURE_MP4).length });
    expect(converted.seen.at(-1)).toBe(1);
    expect(companion.convertedNames).toEqual(['été 1.mov']);
    await expect.poll(() => companion.deleted).toEqual(['convert-1']);
  });

  test('the engine page runs a whole job without an interface', async ({ page }) => {
    let socket: WebSocketRoute | null = null;
    const messages: any[] = []; // eslint-disable-line typescript/no-explicit-any
    await page.routeWebSocket(/\/v1\/ws$/, (ws) => {
      socket = ws;
      ws.onMessage((text) => messages.push(JSON.parse(String(text))));
    });
    const source = readFileSync(FIXTURE_MP4);
    companion.media.set('m1', source);
    let id = 0;
    const request = async (method: string, params: object) => {
      const mine = ++id;
      socket!.send(JSON.stringify({ type: 'request', id: mine, method, params }));
      await expect
        .poll(() => messages.some((m) => m.type === 'response' && m.id === mine), { timeout: 60_000 })
        .toBe(true);
      const answer = messages.find((m) => m.type === 'response' && m.id === mine);
      expect(answer.error).toBeUndefined();
      return answer.result;
    };

    await page.goto(`/app/#engine=launch-ticket&companion=${companion.baseUrl}`);
    await expect.poll(() => messages[0]).toMatchObject({ type: 'hello', role: 'engine', access: 'edit' });
    expect(await page.locator('#root').innerHTML()).toBe('');
    expect(new URL(page.url()).hash).toBe('');

    await request('project.load', { document: null, name: 'Job', aspectRatio: '16:9', media: [] });
    const item = { mediaId: 'm1', name: 'clip.mp4', size: source.length, lastModified: 1000 };
    const imported = await request('media.import', { items: [item], place: 'append', agent });
    const [{ asset_id: asset, clip }] = imported.data.imported;
    expect(clip.start_ms).toBe(0);
    const edited = await request('command', {
      name: 'edit_timeline',
      args: { operations: [{ op: 'trim_clip', clip_id: clip.id, end_ms: 1000 }] },
      agent,
    });
    expect(edited).toMatchObject({ mutated: true, data: { duration_ms: 1000 } });

    // Closed and opened again on what it saved, the way the Companion does after
    // the page was lost.
    const { data } = await request('project.serialize', {});
    const reopened = await request('project.load', {
      document: data.document,
      name: 'Job',
      media: [{ assetId: asset, item }],
    });
    expect(reopened.data.missing).toEqual([]);

    await request('render', { native: 'dnxhr_hq', resolution: '720', outputId: 'o1', agent });
    expect(companion.encodes.get('encode-1')!.request).toMatchObject({ width: 1280, height: 720, outputId: 'o1' });
    await request('render', { presetId: 'youtube-720', outputId: 'o2', agent });
    const file = companion.outputs.get('o2')!;
    expect(file.length).toBeGreaterThan(10_000);
    expect(file.toString('latin1', 4, 8)).toBe('ftyp');
    expect(messages.some((m) => m.type === 'progress')).toBe(true);
  });
});
