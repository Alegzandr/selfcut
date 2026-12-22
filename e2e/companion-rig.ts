import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult, Progress } from '@modelcontextprotocol/sdk/types.js';
import { chromium, test as base, expect } from '@playwright/test';

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const exe = process.platform === 'win32' ? '.exe' : '';
const BINARY =
  process.env.SELFCUT_COMPANION_BIN ?? path.join(root, `companion/target/debug/selfcut-companion${exe}`);
const EDITOR = `${process.env.COMPANION_E2E_ORIGIN ?? 'http://localhost:5173'}/app/`;

/** What a tool returned. Read freely: a wrong guess is a failed test. */
// oxlint-disable-next-line no-explicit-any
export type Json = Record<string, any>;

export interface ToolAnswer {
  data: Json;
  text: string;
  images: Buffer[];
  isError: boolean;
}

/**
 * A Companion of its own: own state, own folders, nothing installed.
 * Started the way it is in life, by the first call an MCP client makes.
 */
export class Rig {
  private readonly clients: Client[] = [];

  private constructor(
    /** The one folder agents may use, and everything the test writes. */
    readonly dir: string,
    private readonly env: Record<string, string>,
    private readonly options: string[],
  ) {}

  /**
   * On a port of its own, so as not to meet the Companion of the person running
   * this. A page only knows the usual three, and proofs are bound to the port:
   * with `usualPorts` it takes whichever of them is free.
   */
  static async create(usualPorts: boolean): Promise<Rig> {
    // Resolved, since the Companion answers with real paths.
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'selfcut-e2e-')));
    const home = path.join(dir, 'home');
    await mkdir(home);
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      SELFCUT_STATE_DIR: path.join(dir, 'state'),
      SELFCUT_FOLDER: path.join(home, 'SelfCut'),
      SELFCUT_BROWSER: process.env.SELFCUT_BROWSER ?? chromium.executablePath(),
    };
    // Chromium has no sandbox to offer to root, which CI containers often are.
    if (process.getuid?.() === 0) env.SELFCUT_BROWSER_ARGS ??= '--no-sandbox';
    const options = ['--no-install', '--no-tray', '--root', home];
    if (!usualPorts) options.push('--port', String(await freePort()));
    if (process.env.COMPANION_E2E_EMBEDDED) {
      options.push('--allow-origin', new URL(EDITOR).origin);
    } else {
      options.push('--app-url', EDITOR);
    }
    return new Rig(home, env, options);
  }

  /** Run the binary, as a person or the operating system would. */
  async command(...args: string[]): Promise<string> {
    // A link comes from outside, so the binary takes nothing next to one. It
    // finds the running Companion through its state folder.
    const options = args[0]?.startsWith('selfcut://') ? [] : this.options;
    const { stdout } = await run(BINARY, [...options, ...args], { env: this.env });
    return stdout;
  }

  /** `folder` confines this one agent, as in the settings of its MCP client. */
  async connect(name = 'e2e', folder = this.dir): Promise<Agent> {
    const client = new Client({ name, version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: BINARY,
      args: [...this.options.map((option) => (option === this.dir ? folder : option)), 'mcp'],
      env: this.env,
      stderr: 'inherit',
    });
    const errors: Error[] = [];
    client.onerror = (error) => errors.push(error);
    await client.connect(transport);
    this.clients.push(client);
    return new Agent(client, errors);
  }

  async running(): Promise<boolean> {
    try {
      const record = path.join(this.env.SELFCUT_STATE_DIR!, 'instance.json');
      const { port } = JSON.parse(await readFile(record, 'utf8')) as { port: number };
      const response = await fetch(`http://127.0.0.1:${port}/v1/hello`);
      return response.ok;
    } catch {
      return false;
    }
  }

  /** Copy a fixture where agents may read it. */
  async place(fixture: string, as = fixture): Promise<string> {
    const target = path.join(this.dir, as);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(import.meta.dirname, 'fixtures', fixture), target);
    return target;
  }

  async write(name: string, text: string | Buffer): Promise<string> {
    const target = path.join(this.dir, name);
    await writeFile(target, text);
    return target;
  }

  async dispose(): Promise<void> {
    for (const client of this.clients) await client.close().catch(() => {});
    if (await this.running()) {
      await this.command('quit').catch(() => {});
      await expect.poll(() => this.running()).toBe(false);
    }
    await rm(path.dirname(this.dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** What a model has: tools, and nothing else. */
export class Agent {
  constructor(
    readonly client: Client,
    /** What the SDK could not make sense of. Stays empty. */
    readonly protocolErrors: Error[],
  ) {}

  async call(
    name: string,
    args: Record<string, unknown> = {},
    options: { onprogress?: (progress: Progress) => void; signal?: AbortSignal } = {},
  ): Promise<ToolAnswer> {
    const result = (await this.client.callTool({ name, arguments: args }, undefined, {
      timeout: 120_000,
      ...options,
    })) as CallToolResult;
    const texts = result.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
    const images = result.content.flatMap((block) =>
      block.type === 'image' ? [Buffer.from(block.data, 'base64')] : [],
    );
    return {
      data: (result.structuredContent ?? {}) as Json,
      text: texts.join('\n'),
      images,
      isError: result.isError === true,
    };
  }

  /** A call that has to work. */
  async do(name: string, args: Record<string, unknown> = {}): Promise<Json> {
    const answer = await this.call(name, args);
    expect(answer.isError, `${name}: ${answer.text}`).toBe(false);
    return answer.data;
  }

  /** A call that has to be refused, and with what words. */
  async refused(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const answer = await this.call(name, args);
    expect(answer.isError, `${name} was accepted: ${answer.text}`).toBe(true);
    return answer.text;
  }

  /** Render to the end, however many calls that takes. */
  async render(args: Record<string, unknown>): Promise<Json> {
    let job = await this.do('render_project', args);
    while (job.state === 'running') {
      job = await this.do('get_job', { job_id: job.job_id, wait_seconds: 50 });
    }
    expect(job.state).toBe('done');
    return job;
  }
}

export interface Probe {
  format: { duration: string; format_name: string };
  streams: {
    codec_type: string;
    codec_name: string;
    width?: number;
    height?: number;
    pix_fmt?: string;
    color_space?: string;
    nb_read_frames?: string;
    r_frame_rate?: string;
  }[];
}

export async function ffprobe(file: string): Promise<Probe> {
  const { stdout } = await run('ffprobe', [
    ...['-v', 'error', '-count_frames', '-of', 'json'],
    ...['-show_format', '-show_streams', file],
  ]);
  return JSON.parse(stdout) as Probe;
}

/** A picture, or one frame of a video, as 32x32 grey pixels. */
export async function thumbnail(file: string, atSeconds = 0): Promise<Buffer> {
  const { stdout } = await run(
    'ffmpeg',
    [
      ...['-v', 'error', '-ss', String(atSeconds), '-i', file, '-frames:v', '1'],
      ...['-vf', 'scale=32:32', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'],
    ],
    { encoding: 'buffer' },
  );
  expect(stdout.length).toBe(32 * 32);
  return stdout;
}

export function brightness(pixels: Buffer): number {
  return pixels.reduce((sum, value) => sum + value, 0) / pixels.length;
}

/** Mean difference between two pictures, 0 to 255. */
export function difference(a: Buffer, b: Buffer): number {
  return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export const test = base.extend<{ usualPorts: boolean; rig: Rig; agent: Agent }>({
  usualPorts: [false, { option: true }],
  rig: async ({ usualPorts }, provide) => {
    const rig = await Rig.create(usualPorts);
    try {
      await provide(rig);
    } finally {
      await rig.dispose();
    }
  },
  agent: async ({ rig }, provide) => {
    const agent = await rig.connect();
    await provide(agent);
    expect(agent.protocolErrors, 'only the protocol on stdout').toEqual([]);
  },
});

export { expect };
