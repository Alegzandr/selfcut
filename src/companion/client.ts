import { APP_VERSION } from '../app/config';
import { loopbackIsMixedContent, loopbackPermission, type LoopbackPermission } from '../lib/loopback';
import { companionJson, connectionTo, credentials, retire, type Connection } from './connection';
import {
  COMPANION_PORTS,
  COMPANION_PROTOCOL,
  type AgentAccess,
  type AgentInfo,
  type CompanionHello,
  type CompanionStatus,
} from './protocol';
import { pairingProof, provesPairing, provesToken, randomToken, secretOf, type Secret } from './proof';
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
 * dropped connection, the tab coming back): it runs only where the browser has
 * no question left about this device, and fails without a word. It opens the app
 * once per page load at most, so that quitting it from its icon is respected.
 *
 * Whoever answers on a port is a stranger until it has proved otherwise (see
 * `proof.ts`), and all three are asked side by side: another program on the
 * first one must neither learn anything nor hide the Companion on the next. The
 * token is only ever sent to a `Proven` address.
 */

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
  /** Whether the person is looking at this page. */
  visible(): boolean;
  /** True where http loopback counts as mixed content on this page (Safari). */
  loopbackIsMixedContent(): boolean;
}

/** A closed port refuses at once; a wedged one must not hold the others up. */
const HELLO_TIMEOUT_MS = 2_000;
/** Longer than the 20 s a Companion holds a pairing whose link is on its way. */
const PAIR_HOLD_MS = 25_000;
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

/**
 * After as many page loads that opened the app for nothing, they stop trying: it
 * was uninstalled, or the answer to the browser's question is no. Any connection
 * starts the count again.
 */
const MAX_MISSES = 3;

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
  port: number;
  baseUrl: string;
  hello: CompanionHello;
}

/** One that showed it knows this browser's token, and may be sent it. */
type Proven = Found & { readonly proven: true };

/**
 * What asking for a paired Companion came to. `unknown` is one that says it does
 * not know this browser. That is no proof of anything either, so it may lead to
 * pairing again, and never to dropping the pairing there is.
 */
type Look = Proven | 'unknown' | null;

/** How one port answered to a pairing. */
type PairEnd = { token: string } | 'incompatible' | 'error' | 'notPaired' | 'notFound';

/** The first of several attempts to give more than a word, or null. */
function firstOf<T>(attempts: Promise<T>[]): Promise<Exclude<T, string | null> | null> {
  return Promise.any(
    attempts.map(async (attempt) => {
      const result = await attempt;
      if (result === null || typeof result === 'string') throw new Error('nothing');
      return result as Exclude<T, string | null>;
    }),
  ).catch(() => null);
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
  /** This page load may still open the app by itself. */
  let mayOpen = false;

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
    return { port, baseUrl, hello: body };
  }

  /** Post to a port nobody vouches for yet. Null when it does not answer. */
  function ask(found: Found, path: string, body: object, timeoutMs: number): Promise<Response | null> {
    return fetch(`${found.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => null);
  }

  async function prove(found: Found, secret: Secret): Promise<Look> {
    const nonce = randomToken();
    const response = await ask(found, '/v1/prove', { id: secret.id, nonce }, HELLO_TIMEOUT_MS);
    const answer = (await response?.json().catch(() => null)) as
      | { proof?: unknown; error?: { code?: unknown } }
      | null
      | undefined;
    if (response?.ok && (await provesToken(secret, found.port, nonce, answer?.proof))) {
      return { ...found, proven: true };
    }
    return response?.status === 404 && answer?.error?.code === 'unknown' ? 'unknown' : null;
  }

  /**
   * Let the browser ask its question about this device. False when nothing was
   * there to bring it up.
   *
   * One port at a time and without a timeout: aborting a request takes its
   * prompt down with it, and three requests could mean three prompts. Over at
   * the first answer, or once the permission is settled: from then on the ports
   * can be asked all at once, and one that never answers holds up nothing.
   */
  async function settlePrompt(until: number): Promise<boolean> {
    const over = new AbortController();
    const decided = (async () => {
      while (!over.signal.aborted && Date.now() < until) {
        await wait(POLL_MS);
        if ((await deps.permission()) !== 'prompt') return true;
      }
      return false;
    })();
    try {
      for (const port of COMPANION_PORTS) {
        const answered = hello(port, Math.max(1, until - Date.now())).then(
          () => true,
          () => false,
        );
        if (await Promise.race([answered, decided])) return true;
      }
      return false;
    } finally {
      over.abort();
    }
  }

  /** The Companion this browser is paired with, on whichever port it is. */
  async function find(secret: Secret, mayPrompt: boolean, until: number): Promise<Look> {
    if (mayPrompt && !(await settlePrompt(until))) return null;
    const looks = COMPANION_PORTS.map((port) =>
      hello(port, HELLO_TIMEOUT_MS).then(
        (found) => prove(found, secret),
        () => null,
      ),
    );
    return (await firstOf(looks)) ?? ((await Promise.all(looks)).includes('unknown') ? 'unknown' : null);
  }

  /** The same, for as long as it takes an app to start. */
  async function waitFor(id: number, secret: Secret): Promise<Look> {
    const until = Date.now() + LAUNCH_DEADLINE_MS;
    for (;;) {
      const permission = await deps.permission();
      alive(id);
      if (permission === 'denied') return null;
      const look = await find(secret, permission === 'prompt', until);
      alive(id);
      if (look || Date.now() >= until) return look;
      await wait(POLL_MS);
      alive(id);
    }
  }

  /**
   * Pair with whoever received the code through the operating system.
   *
   * On the three ports side by side: which one is the Companion only shows once
   * it proves that it holds the code, and it may well start long after an
   * impostor has answered.
   */
  async function pair(id: number): Promise<{ token: string } | CompanionFailure> {
    // Safari never lets this through, so do not start an app the page will not
    // reach. Tried for real first: the day it does, this keeps working.
    if (deps.loopbackIsMixedContent()) {
      const reachable = await firstOf(COMPANION_PORTS.map((port) => hello(port, HELLO_TIMEOUT_MS)));
      alive(id);
      if (!reachable) return 'browser';
    }
    const code = randomToken();
    const secret = await secretOf(code);
    alive(id);
    set({ phase: 'launching', failure: null });
    const asked = Date.now();
    const startsUntil = asked + LAUNCH_DEADLINE_MS;
    deps.openLink(`selfcut://pair?code=${code}`);
    while ((await deps.permission()) === 'prompt' && !(await settlePrompt(startsUntil))) {
      alive(id);
      if (Date.now() >= startsUntil) return 'notFound';
      await wait(POLL_MS);
    }
    alive(id);

    let done = false;
    const over = () => done || id !== generation;
    const ends = COMPANION_PORTS.map((port) => pairOn(port, secret, asked, over));
    const paired = await firstOf(ends);
    done = true;
    alive(id);
    if (paired) return paired;
    // Nobody proved a thing, so these are only words: they pick the sentence to
    // show, and nothing else.
    const words = await Promise.all(ends);
    if (words.includes('incompatible')) throw new Incompatible();
    if (words.includes('error')) return 'error';
    return words.includes('notPaired') ? 'notPaired' : 'notFound';
  }

  /** One port's share of that. Asks nothing more once it is `over`. */
  async function pairOn(port: number, secret: Secret, asked: number, over: () => boolean): Promise<PairEnd> {
    let found: Found | null = null;
    while (!found) {
      found = await hello(port, HELLO_TIMEOUT_MS).catch(() => null);
      if (over()) return 'notFound';
      if (found) break;
      if (Date.now() >= asked + LAUNCH_DEADLINE_MS) return 'notFound';
      await wait(POLL_MS);
      if (over()) return 'notFound';
    }
    if (found.hello.protocol !== COMPANION_PROTOCOL) return 'incompatible';

    const deadline = asked + PAIR_DEADLINE_MS;
    const answered = Date.now();
    let refused = false;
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
        if (over() || (at > 0 && Date.now() >= deadline)) break;
        const nonce = randomToken();
        const proof = await pairingProof(secret, port, nonce);
        const response = await ask(found, '/v1/pair', { id: secret.id, nonce, proof }, PAIR_HOLD_MS);
        if (response?.ok) {
          const given = (await response.json().catch(() => null)) as {
            token?: unknown;
            proof?: unknown;
          } | null;
          const token = given?.token;
          // A token without a proof is an impostor's: as good as nobody there.
          if (typeof token !== 'string') return 'notFound';
          return (await provesPairing(secret, port, nonce, token, given?.proof)) ? { token } : 'notFound';
        }
        // Locked for a minute, whatever is posted: asking again only gets in
        // the way of the next click.
        if (response?.status === 429) return 'error';
        refused ||= response !== null;
      }
    } finally {
      stopFocus();
    }
    return refused ? 'notPaired' : 'notFound';
  }

  /** Turn a reachable, paired Companion into a live session. */
  async function open(id: number, found: Proven, token: string): Promise<Connection> {
    const connection = connectionTo(found.baseUrl, token);
    const response = await fetch(`${found.baseUrl}/v1/status`, {
      headers: credentials(connection),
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
    mayOpen = false;
    listen();
    writeRecord({
      auto: true,
      misses: 0,
      known: { ffmpeg: status.ffmpeg.available, formats: status.formats },
    });
    set({ phase: 'connected', failure: null, connection, status, agents: status.agents });
    return connection;
  }

  function lose(token: string, code?: number): void {
    // The session is over whatever happens next, and its late callbacks with it.
    generation++;
    session = null;
    // Another program may take the port over from here.
    const { connection } = get();
    if (connection) retire(connection);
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
      // A tab opened in the background is first looked at now.
      if (mayOpen || Date.now() - lastQuietProbe >= FOCUS_PROBE_MS) void start(false);
    });
  }

  /** Open the app along with the editor. Null when it is not to be, or did not come. */
  async function openAlong(id: number, secret: Secret): Promise<Look> {
    const { auto, misses } = readRecord();
    if (!mayOpen || !auto || misses >= MAX_MISSES) return null;
    if (!deps.visible() || deps.loopbackIsMixedContent()) return null;
    mayOpen = false;
    set({ phase: 'launching', failure: null });
    deps.openLink('selfcut://launch');
    const look = await waitFor(id, secret);
    if (!look) writeRecord({ misses: readRecord().misses + 1 });
    return look;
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
      if (token) {
        if (asked) set({ phase: 'connecting', failure: null });
        const secret = await secretOf(token);
        let look = await find(secret, permission === 'prompt', Date.now() + LAUNCH_DEADLINE_MS);
        alive(id);
        if (!look && asked) {
          if (deps.loopbackIsMixedContent()) return fail('browser');
          set({ phase: 'launching' });
          deps.openLink('selfcut://launch');
          look = await waitFor(id, secret);
          if (!look) return await unreachable(id);
        }
        if (!look) look = await openAlong(id, secret);
        if (look && look !== 'unknown') {
          if (look.hello.protocol !== COMPANION_PROTOCOL) throw new Incompatible();
          try {
            return await open(id, look, token);
          } catch (err) {
            if (!(err instanceof Revoked)) throw err;
            dropToken(token);
            if (get().phase === 'lost') set({ phase: 'absent', failure: null });
          }
        }
      }
      if (!asked) return null;
      if (!mayPair) return fail('notPaired');

      const paired = await pair(id);
      if (paired === 'notFound') return await unreachable(id);
      if (typeof paired === 'string') return fail(paired);
      writeRecord({ token: paired.token });
      const found = await find(await secretOf(paired.token), false, 0);
      alive(id);
      if (!found || found === 'unknown') throw new Error('the Companion left as it was paired');
      return await open(id, found, paired.token);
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
      if (!result && !asked && get().phase === 'launching') set({ phase: 'absent' });
      if (!result && !asked && get().phase === 'lost') scheduleRetry();
      return result;
    });
    running = { asked, promise };
    return promise;
  }

  function stop(): void {
    generation++;
    mayOpen = false;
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

    /** On load: pick up a pairing made before, and open the app if it is closed. */
    async resume(): Promise<void> {
      listen();
      mayOpen = true;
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
  visible: () => document.visibilityState === 'visible',
  onStorage: (cb) =>
    window.addEventListener('storage', (e) => {
      // A null key is the whole storage being cleared.
      if (e.key === COMPANION_KEY || e.key === null) cb();
    }),
  loopbackIsMixedContent,
});
