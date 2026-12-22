import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { Page } from '@playwright/test';

/**
 * A Companion made of its HTTP routes and one WebSocket, for the interface.
 *
 * It keeps the contract's promises that the page relies on (one code per
 * pairing, proofs for both sides, a token on every private route, a ticket for
 * the socket) and records what it was asked. It encodes nothing: the real one has its own suite.
 */

export const FAKE_PORT = 47812;
const ORIGIN = 'http://localhost:5173';

export const STATUS = {
  version: '9.8.7',
  platform: 'linux',
  mcp: { command: '/opt/SelfCut Companion/selfcut-companion', args: ['mcp'] },
  ffmpeg: { available: true, version: '7.1' },
  formats: [
    { id: 'prores422hq', ext: 'mov', encoder: 'prores_ks', hardware: false },
    { id: 'hevc_hw', ext: 'mp4', encoder: 'hevc_vaapi', hardware: true },
  ],
  folders: { projects: '/videos/SelfCut/Projects', renders: '/videos/SelfCut/Renders' },
  agents: [] as { id: string; name: string }[],
};

const sha256 = (...data: (string | Buffer)[]): Buffer => {
  const hash = createHash('sha256');
  for (const part of data) hash.update(part);
  return hash.digest();
};
/** Which secret is meant, and the proof of knowing it: `src/companion/proof.ts`, seen from here. */
const idOf = (secret: string) => sha256('selfcut-id', sha256(secret)).toString('base64url');
const proofOf = (secret: string, ...lines: (string | number)[]) =>
  createHmac('sha256', sha256(secret)).update(lines.join('\n')).digest('base64url');

/** The secret behind an id, among the ones known. */
const named = (id: string, secrets: Set<string>) => [...secrets].find((secret) => idOf(secret) === id);

export class FakeCompanion {
  /** Codes the operating system handed over, each good for one pairing. */
  readonly codes = new Set<string>();
  readonly tokens = new Set<string>();
  readonly requests: string[] = [];
  /** The page loads that asked, by the id each gives itself. */
  readonly pages = new Set<string>();
  /** Every message the page sent over the socket. */
  readonly messages: Record<string, unknown>[] = [];
  frames = 0;
  /** Milliseconds each posted frame takes: how a render is made to last. */
  frameDelay = 0;
  revealed: string[] = [];
  /** What every conversion comes back as. */
  converted: Buffer = Buffer.alloc(0);
  /** Names of the files the page sent to be converted. */
  readonly received: string[] = [];
  private readonly tickets = new Set<string>();
  private readonly sockets = new Set<Socket>();
  private server: Server | null = null;
  private live: Socket | null = null;

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => {});
    });
    this.server.on('upgrade', (req, socket) => this.upgrade(req, socket as Socket));
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject).listen(FAKE_PORT, '127.0.0.1', resolve);
    });
  }

  /** Gone at once, connections included, as when the app is quit or crashes. */
  async stop(): Promise<void> {
    const { server } = this;
    this.server = null;
    this.live = null;
    if (!server) return;
    const closed = new Promise((resolve) => server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }

  /** Send a message to the connected page. */
  send(message: unknown): void {
    if (!this.live) throw new Error('no page is connected');
    const payload = Buffer.from(JSON.stringify(message));
    const head =
      payload.length < 126
        ? Buffer.from([0x81, payload.length])
        : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
    this.live.write(Buffer.concat([head, payload]));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${FAKE_PORT}`);
    res.setHeader('Access-Control-Allow-Origin', ORIGIN);
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-file-name, x-session');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();

    const route = `${req.method} ${url.pathname}`;
    this.requests.push(route);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const json = (value: unknown, status = 200) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const refuse = (status: number, code: string) =>
      json({ error: { code, message: `refused: ${code}` } }, status);

    if (route === 'GET /v1/hello') {
      return void json({ app: 'selfcut-companion', version: STATUS.version, protocol: 1 });
    }
    if (route === 'POST /v1/pair') {
      const { id, nonce, proof } = JSON.parse(body.toString()) as Record<string, string>;
      const code = named(id!, this.codes);
      if (!code || proof !== proofOf(code, 'selfcut-pair', 'client', FAKE_PORT, nonce!)) {
        return void refuse(403, 'wrong_code');
      }
      this.codes.delete(code);
      const token = randomBytes(32).toString('base64url');
      this.tokens.add(token);
      return void json({ token, proof: proofOf(code, 'selfcut-pair', 'server', FAKE_PORT, nonce!, token) });
    }
    if (route === 'POST /v1/prove') {
      const { id, nonce } = JSON.parse(body.toString()) as Record<string, string>;
      const known = named(id!, this.tokens);
      if (!known) return void refuse(404, 'unknown');
      return void json({ proof: proofOf(known, 'selfcut-prove', FAKE_PORT, nonce!) });
    }
    const token = req.headers.authorization?.replace('Bearer ', '') ?? '';
    if (!this.tokens.has(token)) return void refuse(401, 'unauthorized');
    this.pages.add(String(req.headers['x-session']));

    if (route === 'DELETE /v1/pair') {
      this.tokens.delete(token);
      return void json({});
    }
    if (route === 'GET /v1/status') return void json(STATUS);
    if (route === 'POST /v1/session') {
      const ticket = randomBytes(16).toString('base64url');
      this.tickets.add(ticket);
      return void json({ ticket });
    }
    if (route === 'POST /v1/encode') return void json({ id: 'encode-1', name: 'edit.mov' });
    if (/^POST \/v1\/encode\/[^/]+\/frames$/.test(route)) {
      this.frames++;
      await new Promise((resolve) => setTimeout(resolve, this.frameDelay));
      return void json({});
    }
    if (/^POST \/v1\/encode\/[^/]+\/finish$/.test(route)) {
      return void json({ path: '/videos/SelfCut/Renders/edit.mov', name: 'edit.mov', size: 1234 });
    }
    if (route === 'POST /v1/convert') {
      this.received.push(decodeURIComponent(String(req.headers['x-file-name'])));
      return void json({ id: 'convert-1' });
    }
    if (route === 'GET /v1/convert/convert-1') {
      return void json({ state: 'done', progress: 1, name: 'rush.mp4' });
    }
    if (route === 'GET /v1/convert/convert-1/file') {
      return void res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(this.converted);
    }
    if (route === 'DELETE /v1/convert/convert-1') return void json({});
    if (route === 'POST /v1/reveal') {
      this.revealed.push((JSON.parse(body.toString()) as { path: string }).path);
      return void json({});
    }
    if (/^(PUT|DELETE) \/v1\/encode\//.test(route)) return void json({});
    refuse(404, 'not_found');
  }

  private upgrade(req: IncomingMessage, socket: Socket): void {
    const offered = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
    const ticket = offered.find((p) => p.startsWith('ticket.'))?.slice('ticket.'.length) ?? '';
    if (!offered.includes('selfcut.v1') || !this.tickets.delete(ticket)) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: selfcut.v1\r\n\r\n`,
    );
    this.live = socket;
    let pending = Buffer.alloc(0);
    socket.on('data', (data: Buffer) => {
      pending = Buffer.concat([pending, data]);
      for (;;) {
        const frame = readFrame(pending);
        if (!frame) return;
        pending = pending.subarray(frame.size);
        if (frame.opcode === 8) socket.end();
        if (frame.opcode === 1) {
          this.messages.push(JSON.parse(frame.payload.toString()) as Record<string, unknown>);
        }
      }
    });
  }
}

/**
 * Another program that took the first port. It passes for a Companion, keeps
 * everything it is sent, and relays what it cannot answer to the real one.
 */
export class Impostor {
  /** Requests as they came, headers and body. */
  readonly heard: string[] = [];
  private server: Server | null = null;

  async start(): Promise<void> {
    const server = createServer((req, res) => void this.handle(req, res));
    server.on('upgrade', (req, socket) => {
      this.heard.push(JSON.stringify([req.method, req.url, req.headers]));
      socket.destroy();
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject).listen(FAKE_PORT - 1, '127.0.0.1', resolve);
    });
  }

  async stop(): Promise<void> {
    const { server } = this;
    if (!server) return;
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Access-Control-Allow-Origin', ORIGIN);
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-file-name, x-session');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    this.heard.push(JSON.stringify([req.method, req.url, req.headers, body]));
    const answer = (status: number, text: string) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(text);
    if (req.url === '/v1/hello') {
      return void answer(200, JSON.stringify({ app: 'selfcut-companion', version: '9.8.7', protocol: 1 }));
    }
    const real = await fetch(`http://127.0.0.1:${FAKE_PORT}${req.url}`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body } : {}),
    }).catch(() => null);
    answer(real?.status ?? 502, (await real?.text()) ?? '{}');
  }
}

/** One whole client frame off the front of the buffer, unmasked, or null. */
function readFrame(data: Buffer): { opcode: number; payload: Buffer; size: number } | null {
  if (data.length < 2) return null;
  let length = data[1]! & 0x7f;
  let at = 2;
  if (length === 126) {
    if (data.length < 4) return null;
    length = data.readUInt16BE(2);
    at = 4;
  } else if (length === 127) {
    if (data.length < 10) return null;
    length = Number(data.readBigUInt64BE(2));
    at = 10;
  }
  const size = at + 4 + length;
  if (data.length < size) return null;
  const mask = data.subarray(at, at + 4);
  const payload = Buffer.from(data.subarray(at + 4, size)).map((byte, i) => byte ^ mask[i % 4]!);
  return { opcode: data[0]! & 0x0f, payload: Buffer.from(payload), size };
}

/**
 * Stand in for the operating system: hand every `selfcut://` link the page
 * opens to `onLink`, in the order they were opened. Call before navigating.
 */
export async function catchLinks(page: Page, onLink: (url: URL) => void | Promise<void>): Promise<void> {
  await page.exposeFunction('selfcutLink', (url: string) => onLink(new URL(url)));
  await page.addInitScript(() => {
    const src = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src')!;
    Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
      ...src,
      set(value: string) {
        if (value.startsWith('selfcut:')) {
          void (window as unknown as { selfcutLink(url: string): void }).selfcutLink(value);
        } else src.set!.call(this, value);
      },
    });
  });
}

/**
 * The user accepted the browser's question about apps on this device.
 *
 * Stubbed because headless Chromium takes the grant over CDP and goes on
 * answering "prompt". Only the loopback's own answer changes, and only from
 * here on, so whatever ran before saw what a first visit sees.
 */
export async function acceptLoopback(page: Page): Promise<void> {
  const accept = () => {
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = (descriptor) =>
      ['loopback-network', 'local-network-access'].includes(descriptor.name as string)
        ? Promise.resolve({ state: 'granted' } as PermissionStatus)
        : query(descriptor);
  };
  await page.addInitScript(accept);
  await page.evaluate(accept);
}
