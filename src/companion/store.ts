import { create } from 'zustand';
import type { Connection } from './connection';
import type { AgentAccess, AgentInfo, CompanionStatus, NativeFormat } from './protocol';

/**
 * What the interface knows about the Local Companion, in a store of its own.
 *
 * Not part of `EditorState`: none of this is the project, none of it is
 * undoable, and an editor without a Companion must not notice that the feature
 * exists. This module is also the only part of it that ships with the editor.
 * Everything that talks to the Companion lives behind `client.ts`, which is
 * fetched when someone asks to connect, or when this browser already did.
 */

export type CompanionPhase =
  /** Not connected, and nothing under way. The state of nearly every visitor. */
  | 'absent'
  /** Looking for a Companion that should be running. */
  | 'connecting'
  /** A `selfcut://` link was opened: waiting for the app behind it. */
  | 'launching'
  | 'connected'
  /** Was connected, no longer is, and being retried quietly. */
  | 'lost'
  /** The browser refuses this page access to the loopback network. */
  | 'blocked'
  /** Found, but it speaks another version of the protocol. */
  | 'incompatible';

/** Why the last attempt someone asked for ended in `absent`. */
export type CompanionFailure =
  /** Nothing answered: not installed, or the browser did not open it. */
  | 'notFound'
  /** It answers, but the pairing link never reached it. */
  | 'notPaired'
  /** This browser does not let an https page talk to the loopback at all. */
  | 'browser'
  | 'error';

/** What the last connected Companion could do, kept so its formats stay on offer. */
export interface KnownCapabilities {
  ffmpeg: boolean;
  formats: NativeFormat[];
}

export interface CompanionState {
  phase: CompanionPhase;
  failure: CompanionFailure | null;
  /** This browser holds a token: connecting needs no pairing. */
  paired: boolean;
  /** Open the app and reconnect without being asked. Turned off by Disconnect, on by Connect. */
  auto: boolean;
  access: AgentAccess;
  known: KnownCapabilities | null;
  connection: Connection | null;
  status: CompanionStatus | null;
  agents: AgentInfo[];
  /** A file being converted for an import, with the way to stop it. */
  conversion: { cancel: () => void } | null;
}

/** One key for the whole feature, under the prefix the data erase goes by. */
export const COMPANION_KEY = 'selfcut.companion';

/** What survives a reload. */
export interface CompanionRecord {
  token: string | null;
  access: AgentAccess;
  auto: boolean;
  known: KnownCapabilities | null;
  /** Page loads in a row that opened the app and got no answer. */
  misses: number;
}

const EMPTY: CompanionRecord = { token: null, access: 'edit', auto: true, known: null, misses: 0 };

export function readRecord(): CompanionRecord {
  try {
    const raw = localStorage.getItem(COMPANION_KEY);
    if (!raw) return EMPTY;
    const stored = JSON.parse(raw) as Partial<CompanionRecord>;
    return {
      token: typeof stored.token === 'string' ? stored.token : null,
      access: stored.access === 'view' || stored.access === 'off' ? stored.access : 'edit',
      auto: stored.auto !== false,
      known: Array.isArray(stored.known?.formats) ? stored.known : null,
      misses: Number.isInteger(stored.misses) ? stored.misses! : 0,
    };
  } catch {
    return EMPTY;
  }
}

/** Merge into the record and mirror it in the store, so the two cannot disagree. */
export function writeRecord(patch: Partial<CompanionRecord>): void {
  const next = { ...readRecord(), ...patch };
  try {
    if (next.token === null && next.access === 'edit') localStorage.removeItem(COMPANION_KEY);
    else localStorage.setItem(COMPANION_KEY, JSON.stringify(next));
  } catch {
    /* private mode / no storage - the pairing just lasts as long as the tab */
  }
  useCompanion.setState(fromRecord(next));
}

const fromRecord = (record: CompanionRecord) => ({
  paired: record.token !== null,
  access: record.access,
  auto: record.auto,
  known: record.known,
});

export const useCompanion = create<CompanionState>()(() => ({
  phase: 'absent',
  failure: null,
  connection: null,
  status: null,
  agents: [],
  conversion: null,
  ...fromRecord(readRecord()),
}));

/**
 * The native formats worth showing: what the connected Companion lists, or what
 * it listed last time when it is merely not running, since picking one starts
 * it. Empty for everyone else, which is how an export sheet without a Companion
 * stays exactly what it was.
 */
export function offeredFormats(s: Pick<CompanionState, 'phase' | 'status' | 'paired' | 'auto' | 'known'>): NativeFormat[] {
  if (s.status) return s.status.formats;
  if (!s.paired || !s.auto || s.phase === 'blocked' || s.phase === 'incompatible') return NONE;
  return s.known?.formats ?? NONE;
}
// One array: a selector returning a fresh one each time would loop its component.
const NONE: NativeFormat[] = [];

/** Whether a file the browser cannot read is worth handing over. */
export function canConvert(s: Pick<CompanionState, 'status' | 'paired' | 'auto' | 'known'>): boolean {
  if (s.status) return s.status.ffmpeg.available;
  return s.paired && s.auto && s.known?.ffmpeg === true;
}

const client = () => import('./client').then((mod) => mod.companion);

/** Connect because someone pressed the button: may open the app, and may pair. */
export async function connectCompanion(): Promise<void> {
  await (await client()).connect();
}

/**
 * A connection for something the user just asked for, starting the app when it
 * is installed but not running. Null when there is none to be had.
 */
export async function ensureCompanion(): Promise<Connection | null> {
  const s = useCompanion.getState();
  if (s.connection) return s.connection;
  if (!s.paired || !s.auto) return null;
  return (await client()).ensure();
}

export async function cancelConnect(): Promise<void> {
  (await client()).cancel();
}

export async function disconnectCompanion(): Promise<void> {
  (await client()).disconnect();
}

export async function forgetCompanion(): Promise<void> {
  await (await client()).forget();
}

export async function setAgentAccess(access: AgentAccess): Promise<void> {
  (await client()).setAccess(access);
}

export async function refreshCompanion(): Promise<void> {
  await (await client()).refresh();
}

let started = false;

/**
 * Called once the editor is up. For a browser that never paired it reads one
 * localStorage key and stops there: no request, no permission prompt, no chunk.
 */
export function startCompanion(): void {
  if (started) return;
  started = true;
  if (readRecord().token === null) return;
  // A failure to fetch the chunk (offline, a deploy that landed meanwhile) is
  // the same as no Companion.
  void client().then(
    (c) => c.resume(),
    () => undefined,
  );
}
