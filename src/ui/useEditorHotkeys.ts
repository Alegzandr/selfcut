import { useEffect } from 'react';
import {
  useStore,
  getTimelineFps,
  clipEndMs,
  sortedMarkers,
  getLanes,
  getCues,
  getDurationMs,
  getSelectedClip,
} from '../store/store';
import type { EditorState } from '../store/editorState';
import { zoomAtPlayhead, zoomToFit } from '../timeline/zoom';
import { compPath, EASE_IDS, isCompClip } from '../model';
import { focusIsKeyboardDriven } from '../lib/focusModality';
import { openProject, saveProject } from './projectActions';
import { PLAYBACK_SKIP_BACK_MS, PLAYBACK_SKIP_FORWARD_MS } from '../app/config';
import { SLIDER_VALUE_KEYS } from '../lib/sliderKeyGesture';
import { shuttleStep } from '../lib/shuttle';
import { modalDialogOpen } from './useModalDialog';

/**
 * Jump to the previous/next edit point (clip edges, markers, region corners,
 * origin, project end) - Vegas-style.
 */
function jumpToEdge(dir: -1 | 1) {
  const s = useStore.getState();
  const points = new Set<number>([0, getDurationMs(s)]);
  for (const track of getLanes(s)) {
    for (const clip of track.clips) {
      points.add(clip.timelineStartMs);
      points.add(clipEndMs(clip));
    }
  }
  for (const marker of sortedMarkers(getCues(s))) points.add(marker.timeMs);
  if (s.loopRegion) {
    points.add(s.loopRegion.startMs);
    points.add(s.loopRegion.endMs);
  }
  const sorted = [...points].sort((a, b) => a - b);
  const cur = s.currentTimeMs;
  const target =
    dir === 1
      ? sorted.find((p) => p > cur + 1)
      : [...sorted].reverse().find((p) => p < cur - 1);
  if (target !== undefined) s.seek(target);
}

/**
 * Trim the selected clips' edge to the playhead - every selected clip the
 * playhead is inside, as one undo step. A stacked selection (a shot and the
 * graphics over it) trims together, which is the point of selecting it.
 */
function trimSelectedToPlayhead(edge: 'left' | 'right') {
  const s = useStore.getState();
  const selected = new Set(s.selectedClipIds);
  const targets = getLanes(s)
    .flatMap((tr) => tr.clips)
    .filter(
      (clip) =>
        selected.has(clip.id) &&
        s.currentTimeMs > clip.timelineStartMs + 1 &&
        s.currentTimeMs < clipEndMs(clip) - 1,
    );
  if (targets.length === 0) return;
  s.beginGesture();
  for (const clip of targets) s.trimClip(clip.id, edge, s.currentTimeMs);
  s.endGesture();
}

function stepBy(ms: number) {
  const s = useStore.getState();
  s.seek(s.currentTimeMs + ms);
}

/**
 * One press of J (-1) or L (1): take the ladder's next rung and run.
 *
 * The rate is set before the transport starts, so the engine's first tick after
 * the press already anchors itself on the direction that was asked for - a play
 * that started forwards and turned round a frame later is a jump backwards on
 * screen and a click in the sound.
 */
function shuttle(dir: -1 | 1) {
  const s = useStore.getState();
  const next = shuttleStep(s.playbackRate, s.playing, dir);
  s.setPlaybackRate(next.rate);
  if (next.playing !== s.playing) s.setPlaying(next.playing);
}

/** One frame of the timeline, in ms - at the footage's rate, not the project ceiling. */
function frameMs(): number {
  return 1000 / getTimelineFps(useStore.getState());
}

/** Cue the playhead to the next (1) or previous (-1) marker, Premiere's Shift+M pair. */
function jumpToMarker(dir: -1 | 1) {
  const s = useStore.getState();
  const markers = sortedMarkers(getCues(s));
  const target =
    dir === 1
      ? markers.find((m) => m.timeMs > s.currentTimeMs + 1)
      : [...markers].reverse().find((m) => m.timeMs < s.currentTimeMs - 1);
  if (target) s.seek(target.timeMs);
}

/**
 * Toggle the expand/collapse state of every track that owns a currently
 * selected clip (all tracks when nothing is selected). If any target row is
 * already expanded, they all collapse - matches the header chevron and reads
 * as one action on the group.
 */
function toggleTrackExpansion() {
  const s = useStore.getState();
  const targets: string[] = [];
  if (s.selectedClipIds.length === 0) {
    for (const track of getLanes(s)) targets.push(track.id);
  } else {
    const selected = new Set(s.selectedClipIds);
    for (const track of getLanes(s)) {
      if (track.clips.some((c) => selected.has(c.id))) targets.push(track.id);
    }
  }
  if (!targets.length) return;
  const anyExpanded = targets.some((id) => s.expandedTrackIds.includes(id));
  const cur = new Set(s.expandedTrackIds);
  for (const id of targets) {
    if (anyExpanded) cur.delete(id);
    else cur.add(id);
  }
  // Direct set: one commit, no history entry (expansion is view state).
  useStore.setState({ expandedTrackIds: [...cur] });
}

/** Move the selected clip(s) by N frames (one undo step per press). */
function nudgeSelected(frames: number) {
  const s = useStore.getState();
  if (s.selectedClipIds.length === 0) return;
  const step = frameMs() * frames;
  const entries: { clipId: string; timelineStartMs: number }[] = [];
  for (const track of getLanes(s)) {
    for (const clip of track.clips) {
      if (s.selectedClipIds.includes(clip.id)) {
        entries.push({ clipId: clip.id, timelineStartMs: clip.timelineStartMs + step });
      }
    }
  }
  s.beginGesture();
  s.moveClips(entries);
  s.endGesture();
}

/**
 * True when `el` sits in a button the user reached with the keyboard. Focus
 * left over from a *click* does not count: the pointer user has moved on and
 * expects Space to still drive playback.
 *
 * Asked of the focus modality rather than of `:focus-visible`, which the
 * browser has already flipped to true by the time a keydown handler runs - see
 * `focusModality`.
 */
function keyboardFocusedButton(el: HTMLElement): boolean {
  if (!el.closest?.('button')) return false;
  return focusIsKeyboardDriven();
}

/**
 * One step up the trail the user actually walked in - not always the root, since
 * a composition can hold another one.
 */
function parentCompId(s: EditorState): string | null {
  const trail = compPath(s.project, s.activeCompId, '');
  return trail[trail.length - 2]?.compId ?? null;
}

/**
 * The key a shortcut is matched on.
 *
 * `e.key` wherever it is a Latin letter, so AZERTY and Dvorak keep their own
 * positions: Ctrl+Z is the key labelled Z. But on a Cyrillic, Greek, Hebrew or
 * Arabic layout, and under a Kana or Hangul input mode, that same press reports
 * a letter no binding is written in - every shortcut went dead, and Ctrl+S fell
 * through to the browser's "Save page as". There the physical key is the only
 * thing left to go by, and it is what every desktop editor falls back to.
 */
export function shortcutKey(e: Pick<KeyboardEvent, 'key' | 'code'>): string {
  const key = e.key.toLowerCase();
  const typesNonLatin = key.length === 1 ? key.charCodeAt(0) > 0x7f : key === 'process';
  if (!typesNonLatin) return key;
  const physical = /^Key([A-Z])$/.exec(e.code);
  return physical ? physical[1]!.toLowerCase() : key;
}

/** Input types with no text in them, hence no undo of their own to protect. */
const TEXTLESS_INPUTS = new Set(['checkbox', 'radio', 'color', 'file', 'button']);

/**
 * Whether a focused form field keeps this key press for itself.
 *
 * A slider only wants the keys that move it. It keeps the focus after a drag,
 * and the user is back on the timeline by then: Space has to play and S has to
 * split, as if nothing were focused. With Ctrl, Cmd or Alt an arrow is a
 * shortcut rather than a value change.
 *
 * Any other field takes every key, except undo and redo where there is no text
 * to undo.
 */
export function fieldKeepsKey(
  target: Pick<HTMLElement, 'tagName' | 'isContentEditable'> & { type?: string },
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): boolean {
  if (target.isContentEditable || target.tagName === 'TEXTAREA') return true;
  if (target.tagName !== 'INPUT' && target.tagName !== 'SELECT') return false;
  const mod = e.ctrlKey || e.metaKey;
  if (target.tagName === 'INPUT') {
    if (target.type === 'range') return SLIDER_VALUE_KEYS.has(e.key) && !mod && !e.altKey;
    if (!TEXTLESS_INPUTS.has(target.type ?? 'text')) return true;
  }
  const key = shortcutKey(e);
  return !(mod && !e.altKey && (key === 'z' || key === 'y'));
}

export function useEditorHotkeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (fieldKeepsKey(target, e)) return;
      const s = useStore.getState();
      const mod = e.ctrlKey || e.metaKey;

      // A modal dialog open: the timeline must go inert - a stray Space or
      // Delete must not edit behind it. Each dialog handles Escape itself.
      // The export sheet and the touch track sheet keep their own Escape
      // handling, outside the shared modal stack, so they are named here.
      if (s.exportOpen || s.trackSettingsTrackId || modalDialogOpen()) return;

      // The shortcuts panel is the one dialog whose dismissal is owned here
      // rather than by the dialog itself, so Escape and the '?' toggle still
      // have to reach the switch below - but nothing else does.
      if (s.shortcutsOpen && e.key !== 'Escape' && e.key !== '?') return;

      if (e.code === 'Space') {
        // A button reached by keyboard owns Space (activation): stealing it
        // would make the whole app un-drivable with the keyboard. A button
        // merely *clicked* keeps the DOM focus but not :focus-visible, and the
        // user is back on the mouse - Space belongs to play/pause there, which
        // is what they expect after hitting Split or a menu item.
        if (keyboardFocusedButton(target)) return;
        e.preventDefault();
        s.setPlaying(!s.playing);
        return;
      }

      // AZERTY (Windows): [ and ] are typed with AltGr, which reports
      // ctrlKey=true - route them to trim before the Ctrl-shortcut branch
      // swallows them.
      if (e.ctrlKey && e.altKey && (e.key === '[' || e.key === ']')) {
        trimSelectedToPlayhead(e.key === '[' ? 'left' : 'right');
        return;
      }

      // F9 is After Effects' Easy Ease, muscle memory for anyone arriving from
      // it. Shift and Ctrl+Shift are its one-sided variants, same as there.
      if (e.key === 'F9') {
        e.preventDefault();
        if (s.selectedKeyframes.length) {
          s.setSelectedKeyframesEase(mod && e.shiftKey ? 'out' : e.shiftKey ? 'in' : 'inOut');
        }
        return;
      }

      // Shift+Z: the whole cut in the window, the fit every NLE puts on this
      // key. Matched before the letter switch below, where a bare Z arms the
      // magnifier and used to swallow the shifted press as well.
      if (!mod && e.shiftKey && e.code === 'KeyZ') {
        e.preventDefault();
        zoomToFit();
        return;
      }

      // Alt + arrows: nudge the selection by a frame, Alt+Shift by ten - the
      // Premiere pair, kept on the arrows so it works on every keyboard layout
      // (the , / . pair below depends on where the layout puts them).
      if (e.altKey && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        nudgeSelected(dir * (e.shiftKey ? 10 : 1));
        return;
      }
      // Alt + up/down: lift the selection onto the neighbouring lane.
      if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        s.moveSelectionToTrack(e.key === 'ArrowUp' ? -1 : 1);
        return;
      }

      if (mod) {
        switch (shortcutKey(e)) {
          case 'z':
            e.preventDefault();
            if (e.shiftKey) s.redo();
            else s.undo();
            return;
          case 'backspace':
            // Ctrl+Backspace: close the gap(s) under the playhead. Backspace
            // alone deletes the selection, so the modifier is what says
            // "the empty space, not the clip".
            e.preventDefault();
            s.closeGapsAtPlayhead();
            return;
          case 'm':
            // Ctrl+Shift+M: previous marker (Shift+M alone is the next one).
            if (e.shiftKey) {
              e.preventDefault();
              jumpToMarker(-1);
            }
            return;
          case 'y':
            e.preventDefault();
            s.redo();
            return;
          case 'c':
            if (!s.selectedClipIds.length) return;
            e.preventDefault();
            // Ctrl+Shift+C is After Effects' own Pre-compose, which is exactly
            // the muscle memory anyone reaching for this feature arrives with.
            // It steps into the new composition, because wanting to work on
            // those clips as a unit is the reason to have wrapped them.
            if (e.shiftKey) {
              const compId = s.precompose();
              if (compId) s.openComp(compId);
              return;
            }
            s.copyClips(s.selectedClipIds);
            return;
          case 'x':
            if (s.selectedClipIds.length) {
              e.preventDefault();
              s.cutClips(s.selectedClipIds);
            }
            return;
          case 'v':
            e.preventDefault();
            if (e.shiftKey) s.pasteInsertAtPlayhead();
            else s.pasteAtPlayhead();
            return;
          case 'd':
            if (s.selectedClipIds.length) {
              e.preventDefault();
              s.duplicateClips(s.selectedClipIds);
            }
            return;
          case 'a':
            e.preventDefault();
            if (e.shiftKey) s.selectClipsAfterPlayhead();
            else s.selectAllClips();
            return;
          case 'e':
            e.preventDefault();
            s.setExportOpen(true);
            return;
          case 's':
            // Always swallowed, so the browser's "Save page as…" never fires.
            e.preventDefault();
            // Called straight from the handler: the save picker needs the
            // transient user activation this keypress carries.
            saveProject(e.shiftKey);
            return;
          case 'o':
            e.preventDefault();
            openProject();
            return;
          case 'arrowleft':
            e.preventDefault();
            jumpToEdge(-1);
            return;
          case 'arrowright':
            e.preventDefault();
            jumpToEdge(1);
            return;
        }
        return;
      }

      // Easing of the boxed keyframes, Alt + the picker's own order. Alt rather
      // than a bare digit because 1…9 are the marker cue keys below, and a
      // monteur uses those far more often than they re-ease a curve.
      const easeDigit = /^(?:Digit|Numpad)([1-5])$/.exec(e.code);
      if (e.altKey && !mod && easeDigit && s.selectedKeyframes.length) {
        e.preventDefault();
        const ease = EASE_IDS[Number(easeDigit[1]) - 1];
        if (ease) s.setSelectedKeyframesEase(ease);
        return;
      }
      // 1…9: jump to the n-th marker (Vegas-style cue keys). Matched on
      // e.code so the digit row works on AZERTY too (where unshifted e.key
      // is "&", "é", …), plus the numpad.
      const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      if (digit) {
        const marker = sortedMarkers(getCues(s))[Number(digit[1]) - 1];
        if (marker) s.seek(marker.timeMs);
        return;
      }

      switch (e.key) {
        // Playing, the arrows skip like a player's do (and asymmetrically, see
        // the constants); stopped, they step a frame, which is the edit
        // gesture. Shift stays the one-second nudge in both states, so the fine
        // grain is still reachable without stopping playback.
        case 'ArrowLeft':
          e.preventDefault();
          stepBy(
            e.shiftKey
              ? -1000
              : s.playing
                ? -PLAYBACK_SKIP_BACK_MS
                : -frameMs(),
          );
          return;
        case 'ArrowRight':
          e.preventDefault();
          stepBy(
            e.shiftKey
              ? 1000
              : s.playing
                ? PLAYBACK_SKIP_FORWARD_MS
                : frameMs(),
          );
          return;
        case 'ArrowUp':
          e.preventDefault();
          zoomAtPlayhead(1.25);
          return;
        case 'ArrowDown':
          e.preventDefault();
          zoomAtPlayhead(1 / 1.25);
          return;
        case 'Home':
          e.preventDefault();
          s.seek(0);
          return;
        case 'End':
          e.preventDefault();
          s.seek(getDurationMs(s));
          return;
        case '+':
        case '=':
          zoomAtPlayhead(1.25);
          return;
        case '-':
        case '_':
          zoomAtPlayhead(1 / 1.25);
          return;
        case '[':
          trimSelectedToPlayhead('left');
          return;
        case ']':
          trimSelectedToPlayhead('right');
          return;
        case '?':
          s.setShortcutsOpen(!s.shortcutsOpen);
          return;
        case 'Enter': {
          // The keyboard's way in, mirroring the double-click on the clip. Only
          // ever on a comp clip, so Enter keeps meaning nothing everywhere else.
          const clip = getSelectedClip(s);
          if (clip && isCompClip(clip)) {
            e.preventDefault();
            s.openComp(clip.compId);
          }
          return;
        }
        case 'Escape':
          if (s.shortcutsOpen) s.setShortcutsOpen(false);
          else if (s.inspectorOpen) s.setInspectorOpen(false);
          // Nothing left to dismiss and standing inside a precomp: Escape walks
          // back out. Last in the chain on purpose - it is the biggest thing
          // Escape can do here, and it must never fire while a panel is still
          // open over the timeline.
          else if (s.selectedClipIds.length) s.selectClip(null);
          else if (s.activeCompId !== null) s.openComp(parentCompId(s));
          return;
        case 'Delete':
        case 'Backspace':
          // A boxed set of keyframes takes the key: deleting the clips under it
          // instead would be a wildly bigger edit than the selection shows.
          if (s.selectedKeyframes.length) s.deleteSelectedKeyframes();
          else s.deleteClips(s.selectedClipIds, e.shiftKey);
          return;
        case ',':
          nudgeSelected(-1);
          return;
        case '.':
          nudgeSelected(1);
          return;
        // Shift + , / . on the layouts where that types < and >: ten frames.
        case '<':
          nudgeSelected(-10);
          return;
        case '>':
          nudgeSelected(10);
          return;
        case 'M':
          // Shift+M: next marker. The lowercase m below drops one.
          if (e.shiftKey) {
            jumpToMarker(1);
            return;
          }
          break;
      }

      // Action letters run once per physical press: a held S must not machine-gun
      // splits, a held L must not shoot the shuttle rate to 8x.
      if (e.repeat) return;

      switch (shortcutKey(e)) {
        // Razor. Three keys for one action on purpose: S is the Vegas binding
        // this editor grew up with, C is Premiere's and B is Resolve's. Someone
        // arriving from either reaches for a blade key and finds one.
        case 's':
        case 'c':
        case 'b':
          s.splitAtPlayhead();
          return;
        case 't':
          s.addTextClip();
          return;
        case 'i':
          s.setRegionEdgeAtPlayhead('in');
          return;
        case 'o':
          s.setRegionEdgeAtPlayhead('out');
          return;
        case 'q':
          s.toggleLoopEnabled();
          return;
        case 'm':
          s.addMarkerAtPlayhead();
          return;
        case 'p':
          s.punchZoomSelected();
          return;
        case 'n':
          s.toggleSnap();
          return;
        case 'g':
          // The graph editor, on the letter every NLE gives it. Opening it with
          // nothing boxed would show an empty panel, so it only toggles when
          // there is a curve to show - or when it is already open, to close it.
          if (s.curveEditorOpen) s.setCurveEditorOpen(false);
          else if (s.selectedKeyframes.length) s.setCurveEditorOpen(true);
          return;
        case 'e':
          // Adobe's reflex: E toggles the "expand track" view. Targets the
          // tracks that own the current selection, or every track when nothing
          // is selected. When any of them is already expanded, they collapse
          // together (matches the header chevron's toggle semantics).
          toggleTrackExpansion();
          return;
        // Preview tools, Photoshop-style. Global rather than scoped to a hovered
        // panel: the preview is always on screen, and every other action letter
        // here works the same way.
        case 'v':
          s.setPreviewTool('select');
          return;
        case 'h':
          s.setPreviewTool('hand');
          return;
        case 'r':
          s.setPreviewTool('shape');
          return;
        case 'z':
          s.setPreviewTool('zoom');
          return;
        // J and L are one ladder read in two directions (see `shuttleStep`):
        // J plays backwards, L forwards, and each pressed against the current
        // direction of travel slows the transport down before turning it round.
        case 'j':
          shuttle(-1);
          return;
        case 'k':
          // Always stops AND drops the shuttle back to 1x, as in Premiere and
          // Resolve. Unconditional: pausing an already-paused transport is what
          // clears a rate left at 0.25 by a run of J presses.
          s.setPlaying(false);
          return;
        case 'l':
          shuttle(1);
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
