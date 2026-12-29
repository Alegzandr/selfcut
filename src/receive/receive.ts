import { create } from 'zustand';
import { loopbackIsMixedContent, loopbackPermission } from '../lib/loopback';
import { openReceivedFile } from '../lib/opfs';
import { initPersistence } from '../lib/persistence';
import { unbindProjectFile } from '../lib/projectFile';
import { activeStorageFolder } from '../lib/storageFolder';
import { forEachProjectClip } from '../model';
import { useStore } from '../store/store';
import { createNewProject } from '../ui/projectLibraryActions';
import type { useImport } from '../ui/useImport';
import { t } from '../i18n';
import { clipProjectName, isReceiveHash, parseReceiveHash, type ReceiveLink } from './link';
import { fetchClip, ReceiveError, type ReceiveFailure } from './transfer';

/**
 * A clip handed over by Rollback, from the link to the timeline.
 *
 * The clip comes first and the project second: until the whole file is here and
 * has proved readable, the open project is not touched. Nothing below runs, and
 * nothing is asked of this computer, for a page opened without such a link.
 */

type ImportFiles = ReturnType<typeof useImport>;

export type ReceiveState =
  | { phase: 'idle' }
  /** The browser is about to ask its question: say why first. */
  | { phase: 'explain'; proceed: () => void }
  | { phase: 'connecting' }
  | { phase: 'receiving'; name: string; received: number; total: number }
  /** The project is being made. Too late to cancel, and over in a moment. */
  | { phase: 'opening'; name: string }
  | {
      phase: 'failed';
      failure: ReceiveFailure | 'unreadable';
      /** What the import had to say, for `unreadable`. */
      message: string | null;
      room: { needed: number; available: number } | null;
      /** Absent when the same link cannot do better. */
      retry: (() => void) | null;
    };

export const useReceive = create<{ state: ReceiveState }>()(() => ({ state: { phase: 'idle' } }));

const show = (state: ReceiveState) => useReceive.setState({ state });

let running: AbortController | null = null;
/** The last clip on its way into a project, which nothing may interrupt. */
let opening: Promise<void> = Promise.resolve();

/** Cancel what is under way, or close what it ended on. */
export function dismissReceive(): void {
  if (useReceive.getState().state.phase === 'opening') return;
  running?.abort();
  running = null;
  show({ phase: 'idle' });
}

/**
 * Follow a receive link, now and for as long as the page lives: a link opened
 * in a tab that is already on the editor only changes its hash. The address is
 * cleaned before anything else, so that a reload or a bookmark repeats nothing.
 *
 * `importFiles` is null where the editor cannot run.
 */
export function followReceiveLink(importFiles: ImportFiles | null): () => void {
  const follow = () => {
    const { hash } = location;
    if (!isReceiveHash(hash)) return;
    history.replaceState(history.state, '', location.pathname + location.search);
    if (!importFiles) return;
    const link = parseReceiveHash(hash);
    if (link) void receive(link, importFiles);
    else fail('expired', null);
  };
  follow();
  window.addEventListener('hashchange', follow);
  return () => window.removeEventListener('hashchange', follow);
}

function fail(
  failure: ReceiveFailure | 'unreadable',
  retry: (() => void) | null,
  { message = null, room = null }: { message?: string | null; room?: ReceiveError['room'] } = {},
): void {
  running = null;
  show({ phase: 'failed', failure, message, room, retry });
}

/** Failures the same link may get past, once something was put right. */
const RETRYABLE: ReadonlySet<ReceiveFailure> = new Set([
  'blocked',
  'unreachable',
  'noSpace',
  'interrupted',
  'unexpected',
]);

async function receive(link: ReceiveLink, importFiles: ImportFiles): Promise<void> {
  await opening;
  running?.abort();
  const abort = new AbortController();
  running = abort;
  const { signal } = abort;
  show({ phase: 'connecting' });
  try {
    const permission = await loopbackPermission();
    signal.throwIfAborted();
    if (permission === 'denied') throw new ReceiveError('blocked');
    if (permission === 'prompt') {
      await new Promise<void>((resolve) => show({ phase: 'explain', proceed: resolve }));
      signal.throwIfAborted();
      show({ phase: 'connecting' });
    }
    // The restore of the last session would replace the new project. It also
    // says where the library lives, which is what decides the room to ask for:
    // the browser's own copy counts against the same allowance as this one.
    await initPersistence();
    signal.throwIfAborted();
    let shownAt = 0;
    const clip = await fetchClip(
      link,
      { permission: loopbackPermission, loopbackIsMixedContent, openFile: openReceivedFile },
      {
        signal,
        copies: activeStorageFolder() ? 1 : 2,
        onStart: (name, total) => show({ phase: 'receiving', name, received: 0, total }),
        onProgress: (received) => {
          // A gigabyte comes in tens of thousands of chunks, and nobody reads that fast.
          if (performance.now() - shownAt < 100) return;
          shownAt = performance.now();
          const { state } = useReceive.getState();
          if (!signal.aborted && state.phase === 'receiving') show({ ...state, received });
        },
      },
    );
    show({ phase: 'opening', name: clip.file.name });
    opening = open(clip.file, clip.discard, importFiles);
    await opening;
  } catch (err) {
    if (signal.aborted) return;
    const known = err instanceof ReceiveError ? err : new ReceiveError('unexpected');
    if (known !== err) console.warn('[receive] the clip could not be stored:', err);
    const retry = RETRYABLE.has(known.failure) ? () => void receive(link, importFiles) : null;
    fail(known.failure, retry, { room: known.room });
  }
}

/** Put the clip on the timeline of a project of its own. Never rejects. */
async function open(file: File, discard: () => Promise<void>, importFiles: ImportFiles): Promise<void> {
  let hadWork = false;
  forEachProjectClip(useStore.getState().project, () => {
    hadWork = true;
  });
  let created = false;
  await importFiles([file], {
    placeOnTimeline: true,
    into: async () => {
      await createNewProject(clipProjectName(file.name));
      unbindProjectFile();
      created = true;
    },
  });
  if (!created) {
    // The import explained itself in a toast. Here it has a dialog to do it in.
    const { error, setError } = useStore.getState();
    setError(null);
    await discard();
    // The ticket is spent: the whole file did arrive.
    fail('unreadable', null, { message: error });
    return;
  }
  running = null;
  show({ phase: 'idle' });
  const s = useStore.getState();
  // Nothing the import had to say is worth hiding behind this.
  if (hadWork && !s.error && !s.notice) s.setNotice(t('receive.previousKept'));
}
