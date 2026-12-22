import { useStore } from '../store/store';
import { forEachProjectClip, projectDurationMs } from '../model';
import type { AgentEdit } from './client';
import { CompanionError, companionJson, type Connection } from './connection';
import { CommandError } from './commands/define';
import {
  COMPANION_PROTOCOL,
  type AgentAccess,
  type AgentInfo,
  type CommandResult,
  type CompanionErrorBody,
  type CompanionToPage,
  type PageToCompanion,
  type ProjectBrief,
  type RequestMethod,
} from './protocol';
import { METHODS } from './requests';

/**
 * A page's side of the conversation with the Companion.
 *
 * The rule that shapes all of it: nothing that happens here may be felt by the
 * person editing. A request that fails is an answer that says so, a connection
 * that drops is a callback, and the project is only ever changed by the same
 * store actions their own clicks run.
 */

export interface SessionOptions {
  connection: Connection;
  role: 'tab' | 'engine';
  access: AgentAccess;
  appVersion: string;
  onAgents: (agents: AgentInfo[]) => void;
  /** An agent changed the project and left one undo step. The store holds it already. */
  onAgentEdit: (edit: AgentEdit) => void;
  /**
   * The connection was lost. Not called for a `close()` of one's own. `code` is
   * the WebSocket's: 4401 token revoked, 4426 other protocol version, 4403 wrong
   * role, 4400 no hello, and 1006 when the Companion is simply gone.
   */
  onClose: (code: number) => void;
}

export interface SessionHandle {
  close(): void;
  setAccess(access: AgentAccess): void;
  readonly closed: boolean;
}

/** Often enough to follow a cut, and once per burst of a drag. */
const PROJECT_EVENT_MS = 400;
/** Progress is for a person or a model to read, not one message per frame. */
const PROGRESS_MS = 200;

/** Resolves once the Companion accepted the connection, and rejects if it does not. */
export async function openSession(options: SessionOptions): Promise<SessionHandle> {
  const { connection } = options;
  const { ticket } = await companionJson<{ ticket: string }>(connection, '/v1/session', {
    method: 'POST',
  });
  // The ticket goes where a WebSocket can carry one that is not a URL, since
  // those end up in logs. It works once, so it is worth nothing afterwards.
  const socket = new WebSocket(`${connection.baseUrl.replace(/^http/, 'ws')}/v1/ws`, [
    'selfcut.v1',
    `ticket.${ticket}`,
  ]);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onclose = () =>
      reject(new CompanionError('unreachable', 'The Companion refused the connection.'));
  });
  return new Session(socket, options);
}

interface Running {
  abort: AbortController;
  writes: boolean;
}

class Session implements SessionHandle {
  closed = false;
  private access: AgentAccess;
  private readonly running = new Map<number, Running>();
  private readonly unsubscribe: () => void;
  private revision = 1;
  private pendingEvent: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly socket: WebSocket,
    private readonly options: SessionOptions,
  ) {
    this.access = options.access;
    socket.onmessage = ({ data }: MessageEvent) => this.receive(data);
    socket.onclose = ({ code }: CloseEvent) => {
      if (this.closed) return;
      this.stop();
      options.onClose(code);
    };
    this.unsubscribe = useStore.subscribe((state, before) => {
      if (state.currentProjectId !== before.currentProjectId) this.projectSwitched();
      if (state.project !== before.project) this.projectChanged();
    });
    this.send({
      type: 'hello',
      role: options.role,
      protocol: COMPANION_PROTOCOL,
      appVersion: options.appVersion,
      access: this.access,
      project: this.brief(),
    });
  }

  close(): void {
    if (this.closed) return;
    this.stop();
    this.socket.close(1000);
  }

  setAccess(access: AgentAccess): void {
    if (this.closed || access === this.access) return;
    this.access = access;
    this.send({ type: 'event', name: 'access', access });
    this.sendProject();
    // What is under way stops with the permission it was started under.
    for (const { abort, writes } of this.running.values()) {
      const refusal = this.refusal(writes);
      if (refusal) abort.abort(refusal);
    }
  }

  private stop(): void {
    this.closed = true;
    this.unsubscribe();
    if (this.pendingEvent) clearTimeout(this.pendingEvent);
    for (const { abort } of this.running.values()) abort.abort();
    this.running.clear();
  }

  private send(message: PageToCompanion): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  // --- the project, as seen from outside ---

  private brief(): ProjectBrief | null {
    if (this.access === 'off') return null;
    const { project } = useStore.getState();
    let clips = 0;
    forEachProjectClip(project, () => clips++);
    return {
      id: project.id,
      name: project.name ?? '',
      durationMs: projectDurationMs(project),
      clips,
      revision: this.revision,
    };
  }

  private projectChanged(): void {
    this.revision++;
    if (this.access === 'off') return;
    // Armed by the first change and not pushed back by the next ones, so that a
    // long drag is still followed.
    this.pendingEvent ??= setTimeout(() => this.sendProject(), PROJECT_EVENT_MS);
  }

  private sendProject(): void {
    if (this.pendingEvent) clearTimeout(this.pendingEvent);
    this.pendingEvent = null;
    this.send({ type: 'event', name: 'project', project: this.brief() });
  }

  /**
   * The user opened another project while an agent was working on this one. An
   * import that took a minute would otherwise land in the wrong one.
   */
  private projectSwitched(): void {
    for (const { abort, writes } of this.running.values()) {
      if (!writes) continue;
      abort.abort(
        new CommandError(
          'project_changed',
          'The user opened another project before this was done. Nothing was changed. Look at what is open now with get_project.',
        ),
      );
    }
  }

  // --- requests ---

  private refusal(writes: boolean): CommandError | null {
    if (this.access === 'off') {
      return new CommandError(
        'access_off',
        'The user does not let agents see the project open in their browser. They can allow it from the Companion menu in SelfCut.',
      );
    }
    if (this.access === 'view' && writes) {
      return new CommandError(
        'access_view_only',
        'The user lets agents look at this project, not change it. They can allow it from the Companion menu in SelfCut.',
      );
    }
    return null;
  }

  private receive(data: unknown): void {
    let message: CompanionToPage;
    try {
      message = JSON.parse(String(data)) as CompanionToPage;
    } catch {
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    if (message.type === 'agents') {
      if (Array.isArray(message.agents)) this.tell(() => this.options.onAgents(message.agents));
    } else if (message.type === 'cancel') {
      this.running.get(message.id)?.abort.abort();
    } else if (message.type === 'request' && Number.isInteger(message.id)) {
      void this.answer(message.id, message.method, message.params);
    }
  }

  /** The app's own callbacks may fail without taking the session with them. */
  private tell(callback: () => void): void {
    try {
      callback();
    } catch (err) {
      console.error('[companion] callback failed:', err);
    }
  }

  /**
   * Run one request to its answer. Requests are not queued behind one another:
   * the project is only ever changed in one synchronous step, by code that first
   * waited for the user's hands to be off it, so two of them cannot interleave.
   * A queue would only make every edit wait for the slowest import.
   */
  private async answer(id: number, name: string, params: unknown): Promise<void> {
    const abort = new AbortController();
    const { signal } = abort;
    try {
      if (!Object.hasOwn(METHODS, name)) {
        throw new CommandError(
          'unknown_method',
          `This version of SelfCut does not know "${name}". The editor and the Companion may be of different versions.`,
        );
      }
      // Asked first: a tab that is off to agents does not even say what it knows.
      const off = this.refusal(false);
      if (off) throw off;
      const method = METHODS[name as RequestMethod];
      const writes = method.writes(params);
      const refusal = this.refusal(writes);
      if (refusal) throw refusal;
      this.running.set(id, { abort, writes: writes && !method.replaces });

      const result = await method.run(params, {
        connection: this.options.connection,
        role: this.options.role,
        signal,
        progress: this.progress(id),
        onAgentEdit: (edit) => this.tell(() => this.options.onAgentEdit(edit)),
      });
      if (this.closed) return;
      // So that whoever acts on the answer already knows the project it is about.
      if (this.pendingEvent) this.sendProject();
      this.send({ type: 'response', id, ok: true, result: result satisfies CommandResult });
    } catch (err) {
      this.send({ type: 'response', id, ok: false, error: describeError(err, signal) });
    } finally {
      this.running.delete(id);
    }
  }

  private progress(id: number): (value: number, message?: string) => void {
    let last = 0;
    return (value, message) => {
      const now = Date.now();
      if (!Number.isFinite(value) || (now - last < PROGRESS_MS && value < 1)) return;
      last = now;
      this.send({
        type: 'progress',
        id,
        value: Math.min(1, Math.max(0, value)),
        ...(message ? { message } : {}),
      });
    };
  }
}

function describeError(err: unknown, signal: AbortSignal): CompanionErrorBody {
  // Whatever an interrupted step says, the interruption is what happened, and
  // some of them come with a reason worth more than "cancelled".
  if (signal.aborted) {
    if (signal.reason instanceof CommandError) return bodyOf(signal.reason);
    return { code: 'cancelled', message: 'The request was cancelled.' };
  }
  if (err instanceof CommandError || err instanceof CompanionError) return bodyOf(err);
  console.warn('[companion] request failed:', err);
  return { code: 'failed', message: err instanceof Error ? err.message : String(err) };
}

function bodyOf({ code, message, details }: CommandError | CompanionError): CompanionErrorBody {
  return { code, message, ...(details === undefined ? {} : { details }) };
}
