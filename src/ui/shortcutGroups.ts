import type { ParseKeys } from 'i18next';
import { PLAYBACK_SKIP_BACK_MS, PLAYBACK_SKIP_FORWARD_MS } from '../app/config';

/**
 * The shortcut table, read by the editor's panel (`ShortcutsHelp`) and by the
 * shortcuts page of the documentation, so that the two cannot disagree. It
 * holds i18n *keys* only - never translated text, which would freeze at the
 * boot locale.
 *
 * The `keys` cell (left column) is a template of whitespace-separated atoms.
 * Letters and symbols (S, ?, ←, [) are locale-independent and stay literal;
 * named keys and mouse gestures are `{{token}}` placeholders resolved against
 * the `shortcuts.key.*` dictionary at render time. A French translator writes
 * "Maj" once and every "Shift + ..." row follows, rather than 43 hand-written
 * combinations.
 *
 * Groups are sized to be read, not to be exhaustive: nine short lists beat one
 * thirty-row "Edit" dump, and they let the panel balance across columns.
 */
type ShortcutGroup = {
  readonly title: ParseKeys;
  readonly rows: readonly (readonly [keys: string, desc: ParseKeys])[];
};

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: 'shortcuts.group.playback',
    rows: [
      ['{{space}}', 'shortcuts.playback.playPause'],
      ['K', 'shortcuts.playback.pause'],
      ['L', 'shortcuts.playback.shuttle'],
      ['J', 'shortcuts.playback.reverse'],
    ],
  },
  {
    title: 'shortcuts.group.navigate',
    rows: [
      ['← / →', 'shortcuts.navigate.frame'],
      ['← / →', 'shortcuts.navigate.skip'],
      ['{{shift}} + ← / →', 'shortcuts.navigate.second'],
      ['{{ctrl}} + ← / →', 'shortcuts.navigate.cutPoint'],
      ['1 … 9', 'shortcuts.navigate.marker'],
      ['{{shift}} + M / {{ctrl}} + {{shift}} + M', 'shortcuts.navigate.markerNext'],
      ['{{clickTimecode}}', 'shortcuts.navigate.timecodeEntry'],
      ['{{home}} / {{end}}', 'shortcuts.navigate.bounds'],
    ],
  },
  {
    title: 'shortcuts.group.region',
    rows: [
      ['{{dragTopBar}}', 'shortcuts.region.select'],
      ['{{clickTopBar}}', 'shortcuts.region.clear'],
      ['I / O', 'shortcuts.region.inOut'],
      ['Q', 'shortcuts.region.loop'],
      ['M', 'shortcuts.region.addMarker'],
      ['{{dragMarker}}', 'shortcuts.region.moveMarker'],
      ['{{doubleClickMarker}}', 'shortcuts.region.renameMarker'],
      ['{{rightClickMarker}}', 'shortcuts.region.deleteMarker'],
      ['{{doubleClickClip}}', 'shortcuts.region.fromClip'],
    ],
  },
  {
    title: 'shortcuts.group.zoom',
    rows: [
      ['↑ / ↓ {{or}} {{plus}} / {{minus}}', 'shortcuts.zoom.inOut'],
      ['{{shift}} + Z', 'shortcuts.zoom.fit'],
      ['{{ctrl}} + {{wheel}}', 'shortcuts.zoom.cursor'],
      ['{{wheel}}', 'shortcuts.zoom.pan'],
      ['{{alt}} + {{wheel}}', 'shortcuts.zoom.scrollTracks'],
    ],
  },
  {
    title: 'shortcuts.group.preview',
    rows: [
      ['V / H / Z', 'shortcuts.preview.tools'],
      ['R', 'shortcuts.preview.shape'],
      ['{{shift}} + {{drag}}', 'shortcuts.preview.shapeSquare'],
      ['{{drag}}', 'shortcuts.preview.pan'],
      ['{{click}}', 'shortcuts.preview.zoomStep'],
      ['{{alt}} + {{click}}', 'shortcuts.preview.zoomOut'],
      ['{{dragMagnifier}}', 'shortcuts.preview.zoomRect'],
      ['{{ctrl}} + {{wheel}}', 'shortcuts.preview.zoomCursor'],
      ['{{middleDrag}}', 'shortcuts.preview.middlePan'],
    ],
  },
  {
    title: 'shortcuts.group.selection',
    rows: [
      ['{{ctrl}} + {{click}}', 'shortcuts.edit.multiSelect'],
      ['{{shift}} + {{click}}', 'shortcuts.edit.rangeSelect'],
      ['{{dragBackground}}', 'shortcuts.edit.marquee'],
      ['{{ctrl}} + A', 'shortcuts.edit.selectAll'],
      ['{{ctrl}} + {{shift}} + A', 'shortcuts.edit.selectForward'],
      ['{{esc}}', 'shortcuts.edit.deselect'],
    ],
  },
  {
    title: 'shortcuts.group.edit',
    rows: [
      ['S', 'shortcuts.edit.split'],
      ['P', 'shortcuts.edit.punchIn'],
      ['T', 'shortcuts.edit.textClip'],
      ['E', 'shortcuts.edit.expandTrack'],
      ['{{dragClipOverNeighbor}}', 'shortcuts.edit.crossfade'],
      ['{{dragCornerHandle}}', 'shortcuts.edit.fade'],
      ['{{ctrl}} + {{drag}}', 'shortcuts.edit.dragCopy'],
      ['{{del}} / {{backspace}}', 'shortcuts.edit.delete'],
      ['{{shift}} + {{del}}', 'shortcuts.edit.rippleDelete'],
      ['{{ctrl}} + {{backspace}}', 'shortcuts.edit.closeGap'],
      ['{{ctrl}} + {{shift}} + V', 'shortcuts.edit.pasteInsert'],
      ['{{ctrl}} + {{shift}} + C', 'shortcuts.edit.precompose'],
      ['{{enter}}', 'shortcuts.edit.openComp'],
      ['{{esc}}', 'shortcuts.edit.leaveComp'],
      ['{{alt}} + ↑ / ↓', 'shortcuts.edit.moveTrack'],
      ['{{esc}}', 'shortcuts.edit.cancelDrag'],
    ],
  },
  {
    title: 'shortcuts.group.keyframes',
    rows: [
      ['{{alt}} + 1 … 5', 'shortcuts.keyframe.ease'],
      ['F9', 'shortcuts.keyframe.easyEase'],
      ['{{shift}} + F9 {{or}} {{ctrl}} + {{shift}} + F9', 'shortcuts.keyframe.easeInOut'],
      ['G', 'shortcuts.keyframe.curveEditor'],
      ['{{rightClickKeyframe}}', 'shortcuts.keyframe.menu'],
      ['{{del}} / {{backspace}}', 'shortcuts.keyframe.delete'],
    ],
  },
  {
    title: 'shortcuts.group.trim',
    rows: [
      [', / .', 'shortcuts.edit.nudge'],
      ['{{alt}} + ← / →', 'shortcuts.edit.nudgeAlt'],
      ['{{alt}} + {{shift}} + ← / →', 'shortcuts.edit.nudgeTen'],
      ['[ / ]', 'shortcuts.edit.trim'],
      ['{{alt}} + {{drag}}', 'shortcuts.edit.slip'],
      ['{{ctrl}} + {{dragTrimEdge}}', 'shortcuts.edit.rateStretch'],
      ['{{ctrl}} + {{alt}} + {{dragTrimEdge}}', 'shortcuts.edit.rippleTrim'],
      ['{{alt}} + {{dragTrimEdge}}', 'shortcuts.edit.rollEdit'],
      ['N', 'shortcuts.edit.snap'],
      ['{{shift}} + {{drag}}', 'shortcuts.edit.invertSnap'],
    ],
  },
  {
    title: 'shortcuts.group.project',
    rows: [
      ['{{ctrl}} + C / X / V', 'shortcuts.edit.clipboard'],
      ['{{ctrl}} + D', 'shortcuts.edit.duplicate'],
      ['{{ctrl}} + Z / Y', 'shortcuts.edit.undoRedo'],
      ['{{ctrl}} + S', 'shortcuts.edit.saveProject'],
      ['{{ctrl}} + {{shift}} + S', 'shortcuts.edit.saveProjectAs'],
      ['{{ctrl}} + O', 'shortcuts.edit.openProject'],
      ['{{ctrl}} + E', 'shortcuts.edit.export'],
      ['?', 'shortcuts.edit.togglePanel'],
    ],
  },
];

/**
 * Tokens whose label is a sentence about the mouse rather than a key to press.
 * They render as plain text: a keycap around "Double-click a marker" would
 * promise a key that does not exist, and mono-spacing a sentence reads as code.
 */
const GESTURES: ReadonlySet<string> = new Set([
  'clickTopBar',
  'dragTopBar',
  'dragMarker',
  'doubleClickMarker',
  'rightClickMarker',
  'dragClipOverNeighbor',
  'dragCornerHandle',
  'dragBackground',
  'dragTrimEdge',
  'doubleClickClip',
  'dragMagnifier',
  'middleDrag',
  'rightClickKeyframe',
  'clickTimecode',
]);

/** Punctuation that joins keys instead of being one. `+` combines, `/` and `…` alternate. */
const JOINERS: ReadonlySet<string> = new Set(['+', '/', '…']);

/** The numbers in the one description that carries any (the playback skip). */
export const SKIP_SECONDS = {
  back: PLAYBACK_SKIP_BACK_MS / 1000,
  fwd: PLAYBACK_SKIP_FORWARD_MS / 1000,
};

export interface KeyAtom {
  /** A keycap, or a plain word between two of them. */
  kind: 'cap' | 'word';
  /** The literal text. Unused when `token` is set. */
  label: string;
  /** Suffix of the `shortcuts.key.*` string that names this key or gesture. */
  token: string | null;
}

/**
 * Turn one `keys` template into keycaps and the words between them.
 *
 * Splitting on whitespace is enough because every atom in the templates is
 * space-delimited - which is also why the `+` and `−` *keys* are spelled
 * `{{plus}}` / `{{minus}}`: a bare `+` always means "hold both".
 */
export function keyAtoms(template: string): KeyAtom[] {
  return template
    .split(/\s+/)
    .filter(Boolean)
    .map((atom) => {
      const token = atom.startsWith('{{') && atom.endsWith('}}') ? atom.slice(2, -2) : null;
      const word = token ? GESTURES.has(token) || token === 'or' : JOINERS.has(atom);
      return { kind: word ? 'word' : 'cap', label: atom, token };
    });
}
