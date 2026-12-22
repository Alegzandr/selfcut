import { APP_VERSION } from '../app/config';
import { companionJson, type Connection } from './connection';
import {
  COMPANION_PORTS,
  COMPANION_PROTOCOL,
  type AgentAccess,
  type AgentInfo,
  type CompanionHello,
  type CompanionStatus,
} from './protocol';
import {
  COMPANION_KEY,
  readRecord,
  useCompanion,
  writeRecord,
  type CompanionFailure,
} from './store';

/**
 * Finding, pairing with and keeping a Companion.
 *
 * Two kinds of attempt share the code below and must not be confused. One is
 * ASKED for (a button, a native export): it may open the app, may lead to a
 * permission prompt, and says how it ended. The other is QUIET (a page load, a
 * dropped connection, the tab coming back): it runs only where no prompt can
 * appear, opens nothing, and fails without a word.
 */

export type LoopbackPermission = 'granted' | 'prompt' | 'denied' | 'unsupported';

export interface AgentEdit {
  agent: AgentInfo;
  tool: string;
  summary: string;
  operations: number;
}

interface Session {
  close(): void;
  setAccess(access: AgentAccess): void;
}

interface SessionOptions {
  connection: Connection;
  role: 'tab';
  access: AgentAccess;
  appVersion: string;
  onAgents: (agents: AgentInfo[]) => void;
  onAgentEdit: (edit: AgentEdit) => void;
  /** With the WebSocket close code, which says whether coming back is any use. */
  onClose: (code?: number) => void;
}

/** What the client asks of the browser, so a test can be one. */
export interface ClientDeps {
  permission(): Promise<LoopbackPermission>;
  openLink(url: string): void;
  openSession(options: Omit<SessionOptions, 'onAgentEdit'>): Promise<Session>;
  /** Calls back when the page regains focus. Returns the unsubscribe. */
  onFocus(cb: () => void): () => void;
  /** Calls back when another tab wrote the pairing record. */
  onStorage(cb: () => void): void;
  /** True where http loopback counts as mixed content on this page (Safari). */
  loopbackIsMixedContent(): boolean;
}

/** A closed port refuses at once; a wedged one must not hold the others up. */
const HELLO_TIMEOUT_MS = 2_000;
const POLL_MS = 700;
/** Time for the browser's "open this app?" question, then for the app to start. */
const LAUNCH_DEADLINE_MS = 30_000;
/** Longer: a first run also meets the browser's local-network question. */
const PAIR_DEADLINE_MS = 75_000;
/**
 * When the pairing code is tried, from the moment the Companion first answers.
 *
 * One that was already running answers before the user has let the browser hand
 * it the link. It holds the request for a while in case the code is on its way,
 * then counts it as a wrong one, and five of those in a minute lock pairing. So
 * the tries are few and spread out, and regaining focus (the browser's question
 * was answered) is what makes the next one come early.
 */
const PAIR_TRIES_MS = [0, 5_000, 15_000, 35_000, 65_000];
/** Then no more: after some ten minutes without an answer it is not coming back. */
const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000, ...Array<number>(9).fill(60_000)];
/** Least time between two looks for an app started behind the editor's back. */
const FOCUS_PROBE_MS = 20_000;

/** An attempt that was replaced or canceled: unwinds without touching the state. */
class Superseded extends Error {}

/** The Companion no longer knows this browser's token. */
class Revoked extends Error {}

/** The Companion and this page speak different versions of the protocol. */
class Incompatible extends Error {}

/** The close codes that are an answer. Any other is a connection that dropped. */
const CLOSE_REVOKED = 4401;
const CLOSE_PROTOCOL = 4426;

interface Found {
  baseUrl: string;
  hello: CompanionHello;
}

export function createClient(deps: ClientDeps) {
  const set = useCompanion.setState;
  const get = useCompanion.getState;

  /** Bumped by whatever makes the work in flight pointless. */
  let generation = 0;
  let running: { asked: boolean; promise: Promise<Connection | null> } | null = null;
  let session: Session | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  let lastQuietProbe = 0;

  const alive = (id: number) => {
    if (id !== generation) throw new Superseded();
  };

  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  async function hello(port: number, timeoutMs: number): Promise<Found> {
    const baseUrl = `http://127.0.0.1:${port}`;
    const response = await fetch(`${baseUrl}/v1/hello`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await response.json()) as CompanionHello;
    if (!response.ok || body.app !== 'selfcut-companion') throw new Error('not a Companion');
    return { baseUrl, hello: body };
  }

  /**
   * The Companion on one of its three ports, or null.
   *
   * All at once where the browser will not ask anything. Where it might, one at
   * a time and without a timeout: aborting a request takes its permission
   * prompt down with it, and three requests could mean three prompts.
   */
  async function find(mayPrompt: boolean, deadlineMs: number): Promise<Found | null> {
    if (!mayPrompt) {
      return Promise.any(COMPANION_PORTS.map((port) => hello(port, HELLO_TIMEOUT_MS))).catch(() => null);
    }
    for (const port of COMPANION_PORTS) {
      const found = await hello(port, deadlineMs).catch(() => null);
      if (found) return found;
    }
    return null;
  }

  async function waitFor(id: number, deadlineMs: number): Promise<Found | null> {
    const until = Date.now() + deadlineMs;
    for (;;) {
      const permission = await deps.permission();
      alive(id);
      if (permission === 'denied') return null;
      const found = await find(permission === 'prompt', Math.max(1, until - Date.now()));
      alive(id);
      if (found || Date.now() >= until) return found;
      await wait(POLL_MS);
      alive(id);
    }
  }

  async function pair(id: number): Promise<{ found: Found; token: string } | CompanionFailure> {
    // Safari never lets this through, so do not start an app the page will not
    // reach. Tried for real first: the day it does, this keeps working.
    if (deps.loopbackIsMixedContent()) {
      const reachable = await find(false, HELLO_TIMEOUT_MS);
      alive(id);
      if (!reachable) return 'browser';
    }
    const code = base64url(crypto.getRandomValues(new Uint8Array(32)));
    set({ phase: 'launching', failure: null });
    const deadline = Date.now() + PAIR_DEADLINE_MS;
    deps.openLink(`selfcut://pair?code=${code}`);

    const found = await waitFor(id, LAUNCH_DEADLINE_MS);
    if (!found) return 'notFound';
    if (found.hello.protocol !== COMPANION_PROTOCOL) throw new Incompatible();

    const answered = Date.now();
    let focused = false;
    let wake = () => {};
    const stopFocus = deps.onFocus(() => {
      focused = true;
      wake();
    });
    try {
      for (const at of PAIR_TRIES_MS) {
        const delay = Math.min(answered + at, deadline) - Date.now();
        if (delay > 0 && !focused) {
          await new Promise<void>((resolve) => {
            wake = resolve;
            setTimeout(resolve, delay);
          });
        }
        focused = false;
        alive(id);
        if (at > 0 && Date.now() >= deadline) break;
        const response = await fetch(`${found.baseUrl}/v1/pair`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
          cache: 'no-store',
        }).catch(() => null);
        alive(id);
        if (response?.ok) {
          const { token } = (await response.json()) as { token: string };
          alive(id);
          return { found, token };
        }
        // Locked for a minute, whatever is posted: asking again only gets in
        // the way of the next click.
        if (response?.status === 429) return 'error';
      }
    } finally {
      stopFocus();
    }
    return 'notPaired';
  }

  /** Turn a reachable, paired Companion into a live session. */
  async function open(id: number, found: Found, token: string): Promise<Connection> {
    const connection: Connection = { baseUrl: found.baseUrl, token };
    const response = await fetch(`${found.baseUrl}/v1/status`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    alive(id);
    if (response.status === 401) throw new Revoked();
    if (!response.ok) throw new Error(`status answered ${response.status}`);
    const status = (await response.json()) as CompanionStatus;
    alive(id);
    let closed: { code?: number } | null = null;
    const next = await deps.openSession({
      connection,
      role: 'tab',
      access: get().access,
      appVersion: APP_VERSION,
      onAgents: (agents) => {
        if (id === generation) set({ agents });
      },
      onClose: (code) => {
        closed = { code };
        if (id === generation && session) lose(token, code);
      },
    });
    if (id !== generation) {
      next.close();
      throw new Superseded();
    }
    // Assigned from the callback, which the compiler cannot see.
    const ended = closed as { code?: number } | null;
    if (ended?.code === CLOSE_REVOKED) throw new Revoked();
    if (ended?.code === CLOSE_PROTOCOL) throw new Incompatible();
    if (ended) throw new Error('the session ended before it began');
    session = next;
    retries = 0;
    listen();
    writeRecord({
      auto: true,
      known: { ffmpeg: status.ffmpeg.available, formats: status.formats },
    });
    set({ phase: 'connected', failure: null, connection, status, agents: status.agents });
    return connection;
  }

  function lose(token: string, code?: number): void {
    // The session is over whatever happens next, and its late callbacks with it.
    generation++;
    session = null;
    const gone = { connection: null, status: null, agents: [] };
    if (code === CLOSE_REVOKED) {
      dropToken(token);
      set({ ...gone, phase: 'absent', failure: null });
    } else if (code === CLOSE_PROTOCOL) {
      set({ ...gone, phase: 'incompatible', failure: null });
    } else {
      set({ ...gone, phase: 'lost' });
      scheduleRetry();
    }
  }

  /**
   * Revoked from the tray, or by a reinstall: the token is worth nothing now.
   * Another tab may have paired again since, so only the one that was refused
   * is dropped.
   */
  function dropToken(token: string): void {
    if (readRecord().token === token) writeRecord({ token: null });
  }

  function scheduleRetry(): void {
    clearTimeout(retryTimer);
    const delay = RETRY_MS[retries++];
    if (delay === undefined) {
      set({ phase: 'absent' });
      return;
    }
    retryTimer = setTimeout(() => void start(false), delay);
  }

  let listening = false;

  /** From the first pairing or resume on, and once. Never for anyone else. */
  function listen(): void {
    if (listening) return;
    listening = true;
    deps.onStorage(syncRecord);
    // An agent can start the Companion long after this page loaded, and the
    // project it is asked to work on is the one open here.
    deps.onFocus(() => {
      const s = get();
      if (!s.paired || !s.auto || s.phase !== 'absent' || running) return;
      if (Date.now() - lastQuietProbe >= FOCUS_PROBE_MS) void start(false);
    });
  }

  /** One attempt, asked for or quiet. Never throws. */
  async function attempt(id: number, asked: boolean, mayPair: boolean): Promise<Connection | null> {
    try {
      const permission = await deps.permission();
      alive(id);
      if (permission === 'denied') {
        if (asked) set({ phase: 'blocked', failure: null });
        return null;
      }
      // Quiet attempts stay where no question can pop up out of nowhere.
      if (!asked && permission === 'prompt') return null;

      const { token } = readRecord();
      let found: Found | null = null;
      if (token) {
        if (asked) set({ phase: 'connecting', failure: null });
        found = await find(permission === 'prompt', LAUNCH_DEADLINE_MS);
        alive(id);
        if (!found && !asked) return null;
        if (!found) {
          if (deps.loopbackIsMixedContent()) return fail('browser');
          set({ phase: 'launching' });
          deps.openLink('selfcut://launch');
          found = await waitFor(id, LAUNCH_DEADLINE_MS);
        }
        if (!found) return await unreachable(id);
        if (found.hello.protocol !== COMPANION_PROTOCOL) throw new Incompatible();
        try {
          return await open(id, found, token);
        } catch (err) {
          if (!(err instanceof Revoked)) throw err;
          dropToken(token);
          if (get().phase === 'lost') set({ phase: 'absent', failure: null });
        }
      }
      if (!asked || !mayPair) return asked ? fail('notPaired') : null;

      const paired = await pair(id);
      if (paired === 'notFound') return await unreachable(id);
      if (typeof paired === 'string') return fail(paired);
      writeRecord({ token: paired.token });
      return await open(id, paired.found, paired.token);
    } catch (err) {
      if (err instanceof Superseded) return null;
      if (err instanceof Incompatible) return id === generation ? incompatible(asked) : null;
      return asked && id === generation ? fail('error') : null;
    }
  }

  /** Nothing answered: because nothing is there, or because the browser said no. */
  async function unreachable(id: number): Promise<null> {
    const permission = await deps.permission();
    alive(id);
    if (permission !== 'denied') return fail('notFound');
    set({ phase: 'blocked', failure: null });
    return null;
  }

  function fail(failure: CompanionFailure): null {
    set({ phase: 'absent', failure });
    return null;
  }

  function incompatible(asked: boolean): null {
    // Said unasked only to someone who was connected: the Companion updated
    // itself, and this page is the older half until it is reloaded.
    if (asked || get().phase === 'lost') set({ phase: 'incompatible', failure: null });
    return null;
  }

  function start(asked: boolean, mayPair = false): Promise<Connection | null> {
    const { connection } = get();
    if (connection) return Promise.resolve(connection);
    // A click takes over from whatever is being tried quietly behind it.
    if (running && (running.asked || !asked)) return running.promise;
    clearTimeout(retryTimer);
    const id = ++generation;
    if (asked) retries = 0;
    else lastQuietProbe = Date.now();
    const promise = attempt(id, asked, mayPair).then((result) => {
      if (id !== generation) return result;
      running = null;
      if (!result && !asked && get().phase === 'lost') scheduleRetry();
      return result;
    });
    running = { asked, promise };
    return promise;
  }

  function stop(): void {
    generation++;
    running = null;
    clearTimeout(retryTimer);
    const ending = session;
    session = null;
    ending?.close();
    set({ phase: 'absent', failure: null, connection: null, status: null, agents: [] });
  }

  /** Another tab changed the shared record: a pairing dropped, agents turned off. */
  function syncRecord(): void {
    const before = get().access;
    const { token, access, auto, known } = readRecord();
    set({ paired: token !== null, access, auto, known });
    if (access !== before) session?.setAccess(access);
  }

  return {
    connect: () => start(true, true),
    ensure: () => start(true),
    cancel: stop,

    /** On load: pick up a pairing made before. */
    async resume(): Promise<void> {
      listen();
      if (readRecord().auto) await start(false);
    },

    disconnect(): void {
      stop();
      writeRecord({ auto: false });
    },

    async forget(): Promise<void> {
      const { connection } = get();
      const { token } = readRecord();
      stop();
      writeRecord({ token: null, auto: true, known: null });
      if (!connection || !token) return;
      // Best effort: an unreachable Companion keeps a token no one holds.
      await companionJson(connection, '/v1/pair', { method: 'DELETE' }).catch(() => undefined);
    },

    setAccess(access: AgentAccess): void {
      writeRecord({ access });
      session?.setAccess(access);
    },

    async refresh(): Promise<void> {
      const { connection } = get();
      if (!connection) return;
      const status = await companionJson<CompanionStatus>(connection, '/v1/status').catch(() => null);
      if (!status || get().connection !== connection) return;
      set({ status, agents: status.agents });
    },
  };
}

export type CompanionClient = ReturnType<typeof createClient>;

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Whether a request to the loopback would go through, ask, or be refused.
 *
 * Chrome renamed the permission when it split "apps on this device" from "the
 * local network", and other browsers have neither name: `query` rejects an
 * unknown one. No name at all means no such question exists here.
 */
async function loopbackPermission(): Promise<LoopbackPermission> {
  for (const name of ['loopback-network', 'local-network-access']) {
    try {
      return (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch {
      /* not a permission this browser knows */
    }
  }
  return 'unsupported';
}

/**
 * Hand a `selfcut://` link to the operating system.
 *
 * Through a hidden frame: a navigation of the page itself would run the
 * "leave this page?" check of a render in progress, and in some browsers ends
 * on an error page when nothing handles the scheme.
 */
function openLink(url: string): void {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.title = '';
  frame.src = url;
  document.body.append(frame);
  // Left in place long enough for the browser's own question to be answered.
  setTimeout(() => frame.remove(), LAUNCH_DEADLINE_MS);
}

/** Safari alone still treats http://127.0.0.1 as insecure from an https page. */
function loopbackIsMixedContent(): boolean {
  return (
    location.protocol === 'https:' &&
    /Safari\//.test(navigator.userAgent) &&
    !/Chrom(e|ium)|CriOS|FxiOS|EdgiOS|Android/.test(navigator.userAgent)
  );
}

function onFocus(cb: () => void): () => void {
  window.addEventListener('focus', cb);
  return () => window.removeEventListener('focus', cb);
}

export const companion: CompanionClient = createClient({
  permission: loopbackPermission,
  openLink,
  openSession: async (options) => {
    // Loaded before the first edit rather than on it: an edit is described from
    // the project as it stands when it is reported, and by the time a module has
    // arrived, another agent edit or one of the user's may have followed.
    const [{ openSession }, { showAgentEdit }] = await Promise.all([
      import('./session'),
      import('../ui/companion/agentEdits'),
    ]);
    return openSession({ ...options, onAgentEdit: showAgentEdit });
  },
  onFocus,
  onStorage: (cb) =>
    window.addEventListener('storage', (e) => {
      // A null key is the whole storage being cleared.
      if (e.key === COMPANION_KEY || e.key === null) cb();
    }),
  loopbackIsMixedContent,
});
