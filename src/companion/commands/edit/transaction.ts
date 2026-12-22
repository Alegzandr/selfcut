import { useStore } from '../../../store/store';
import type { EditorState } from '../../../store/editorState';
import { HISTORY_LIMIT } from '../../../store/constants';
import { reviveAssets } from '../../../store/assetLifecycle';
import { findComp, tracksOf } from '../../../model';
import { CommandError, throwIfAborted } from '../define';
import { deepEqual } from './diff';

/**
 * Editing the store on someone's behalf.
 *
 * The store's actions were written for the person at the keyboard: they read
 * the selection, the playhead and the open composition, and they move them. An
 * agent's edit has to go through those same actions, or it would be a second
 * editing engine, and yet leave the person exactly where they were. So the whole
 * edit runs in one synchronous turn, with the view saved before and put back
 * after: nothing is ever painted in between.
 */

/** What the user is looking at, as opposed to what they made. */
const VIEW_KEYS = [
  'selectedClipId',
  'selectedClipIds',
  'selectedKeyframes',
  'currentTimeMs',
  'seekVersion',
  'playing',
  'playbackRate',
  'loopRegion',
  'activeCompId',
  'inspectorOpen',
  'inspectorTab',
  'cropEditing',
  'selectedRedactionId',
  'selectedLocalAdjustId',
  'fxTrackId',
  'rippleAcrossTracks',
] as const satisfies readonly (keyof EditorState)[];

type View = Pick<EditorState, (typeof VIEW_KEYS)[number]>;

function viewOf(state: EditorState): View {
  return Object.fromEntries(VIEW_KEYS.map((key) => [key, state[key]])) as View;
}

/**
 * The saved view, minus what the edit took away: a deleted clip cannot stay
 * selected, one on a track that got locked must not, and a composition that is
 * gone cannot stay open.
 */
function survivingView(view: View, state: EditorState): View {
  const activeCompId =
    view.activeCompId !== null && findComp(state.project, view.activeCompId)
      ? view.activeCompId
      : null;
  const tracks = tracksOf(state.project, activeCompId);
  const live = new Set(
    tracks.filter((t) => !t.locked).flatMap((t) => t.clips.map((c) => c.id)),
  );
  const selectedClipIds = view.selectedClipIds.filter((id) => live.has(id));
  const unchanged = selectedClipIds.length === view.selectedClipIds.length;
  return {
    ...view,
    activeCompId,
    selectedClipIds: unchanged ? view.selectedClipIds : selectedClipIds,
    selectedClipId:
      view.selectedClipId && live.has(view.selectedClipId)
        ? view.selectedClipId
        : (selectedClipIds.at(-1) ?? null),
    selectedKeyframes: view.selectedKeyframes.filter((k) => live.has(k.clipId)),
    fxTrackId: tracks.some((t) => t.id === view.fxTrackId) ? view.fxTrackId : null,
    ...(unchanged ? {} : { selectedRedactionId: null, selectedLocalAdjustId: null, cropEditing: false }),
  };
}

/** Run `fn`, then give the user their view back, whatever it did to it. */
export function keepingView<T>(fn: () => T): T {
  const view = viewOf(useStore.getState());
  try {
    return fn();
  } finally {
    useStore.setState((state) => survivingView(view, state));
  }
}

/** How long an agent waits for a drag to end before giving up on this call. */
const GESTURE_PATIENCE_MS = 20_000;

/**
 * Resolve once nobody is in the middle of a drag.
 *
 * A gesture folds every edit made while it lasts into its own undo step, so an
 * agent editing during one would have its work undone by the user's Ctrl+Z, and
 * a cancelled drag would silently throw it away.
 */
export function whenIdle(signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (!useStore.getState().gestureSnapshot) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const settle = (fn: () => void) => {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () =>
      settle(() => reject(new CommandError('cancelled', 'The request was cancelled.')));
    const timer = setTimeout(
      () =>
        settle(() =>
          reject(
            new CommandError(
              'editor_busy',
              'The user is in the middle of an edit in the editor. Nothing was changed. Try again in a moment.',
            ),
          ),
        ),
      GESTURE_PATIENCE_MS,
    );
    const unsubscribe = useStore.subscribe((state) => {
      if (!state.gestureSnapshot) settle(resolve);
    });
    signal.addEventListener('abort', onAbort);
  });
}

function rollBack(to: EditorState): void {
  useStore.setState({
    project: to.project,
    assets: reviveAssets(to.assets, useStore.getState().assets),
    past: to.past,
    future: to.future,
    gestureSnapshot: null,
    ...viewOf(to),
  });
}

/**
 * Run a batch of store actions as one edit: all of it or none of it, one undo
 * step, and the user's view untouched. Synchronous by design, and only to be
 * called when `whenIdle` just resolved.
 *
 * `run` may leave any number of history entries behind. They are replaced by a
 * single one here, so the actions keep settling overlaps between two steps the
 * way they do for a person, rather than all at once at the end.
 */
export function transact<T>(run: () => T, { dryRun = false } = {}): { value: T; changed: boolean } {
  const before = useStore.getState();
  let value: T;
  try {
    value = run();
  } catch (err) {
    rollBack(before);
    throw err;
  }
  const after = useStore.getState();
  const changed = after.assets !== before.assets || !deepEqual(before.project, after.project);
  if (dryRun || !changed) {
    rollBack(before);
    return { value, changed };
  }
  useStore.setState({
    past: [...before.past, { project: before.project, assets: before.assets }].slice(-HISTORY_LIMIT),
    future: [],
    gestureSnapshot: null,
    ...survivingView(viewOf(before), after),
  });
  return { value, changed };
}
