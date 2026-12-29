import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/**
 * Rollback, reduced to the one route of `docs/receive-clip.md`.
 *
 * It holds to its side of the contract: an exact origin, a ticket that is good
 * for one complete transfer, and an interrupted one that can be started again.
 */

const ORIGIN = 'http://localhost:5173';

export class FakeRollback {
  readonly port = 47822;
  readonly ticket = randomBytes(32).toString('base64url');
  /** Every request but preflights, as `METHOD path`. */
  readonly requests: string[] = [];
  /** Transfers the page left before the end. */
  dropped = 0;
  /** Stop halfway: the rest is sent by `resume`, or never. */
  hold = false;
  /** Cut the connection halfway, this many times. */
  cuts = 0;
  /** Answer every request with this status instead. */
  refusal: number | null = null;
  private spent = false;
  private server: Server | null = null;
  private release: () => void = () => {};

  constructor(
    private readonly clip: Buffer,
    private readonly fileName: string,
  ) {}

  /** What Rollback has the browser open. */
  get link(): string {
    return `/app/#receive=${this.port}.${this.ticket}`;
  }

  async start(): Promise<void> {
    const server = createServer((req, res) => void this.handle(req, res));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject).listen(this.port, '127.0.0.1', resolve);
    });
  }

  async stop(): Promise<void> {
    const { server } = this;
    this.server = null;
    if (!server) return;
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }

  resume(): void {
    this.release();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.origin !== ORIGIN) return void res.writeHead(403).end();
    res.setHeader('Access-Control-Allow-Origin', ORIGIN);
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Headers', 'Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET');
      return void res.writeHead(204).end();
    }
    res.setHeader('Access-Control-Expose-Headers', 'X-File-Name, Content-Length');
    this.requests.push(`${req.method} ${req.url}`);
    if (this.refusal) return void res.writeHead(this.refusal).end();
    if (req.headers.authorization !== `Bearer ${this.ticket}`) return void res.writeHead(401).end();
    if (this.spent) return void res.writeHead(410).end();

    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': this.clip.length,
      'X-File-Name': encodeURIComponent(this.fileName),
    });
    res.on('close', () => {
      if (!res.writableFinished) this.dropped++;
    });
    const half = this.clip.length >> 1;
    res.write(this.clip.subarray(0, half));
    if (this.cuts > 0) {
      this.cuts--;
      // Once the first half is out, so that the page has seen it start.
      return void setTimeout(() => res.destroy(), 200);
    }
    if (this.hold) await new Promise<void>((resolve) => (this.release = resolve));
    res.end(this.clip.subarray(half), () => (this.spent = true));
  }
}
