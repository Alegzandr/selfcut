import {
  AudioFxType,
  Clip,
  ClipColor,
  ClipLocalAdjust,
  MarkerColor,
  ClipCurves,
  ClipMask,
  ClipRedaction,
  ClipShape,
  ClipTransform,
  ColorProp,
  MaskMotionProp,
  ProjectSummary,
  EaseId,
  KeyframeProp,
  KeyframeRef,
  LoopRegion,
  MediaAsset,
  Project,
  Track,
  AspectRatio,
  TransitionType,
} from '../types';
import type { TimeFormat } from '../lib/time';
import type { PreviewResolutionMode } from '../app/config';
import type { PreviewTool, PreviewView } from '../preview/view';
import type { ScopeMode } from '../preview/scopes';
import type { PreviewGuides } from '../preview/guides';
import type { Framing } from '../model/reframe';
import type { CompId } from '../model/comp';
import type { SubtitleCue } from '../lib/subtitles';
import type { FFmpegProgress } from '../media/ffmpeg';
import type { PresetLook } from '../effects/presetFile';
import type { ParsedCube } from '../effects/lut';

/**
 * What a clip edit changes: the fields to merge as they are, or a function
 * returning them for the clip they are about to land on.
 *
 * The function form is what a multi-selection needs whenever the new value
 * builds on the clip's OWN state (its text, its crop rectangle, its effect
 * list): a fixed object would copy the primary clip's whole sub-object onto
 * every other selected clip, so changing a caption's size would overwrite the
 * other captions' words.
 */
export type ClipPatch = Partial<Clip> | ((clip: Clip) => Partial<Clip>);

/** An imported `.sfx` preset, held for the session so it can be re-applied by drag. */
export interface LoadedPreset {
  /** Stable id: the drag payload and the React key. */
  id: string;
  name: string;
  look: PresetLook;
}

/** Panes of the inspector column. */
export type InspectorTab = 'clip' | 'subtitles';

/**
 * Tabs of the media library column. `media` is the imported-source bin; the
 * other two are browsable catalogues applied by drag or double-click, the way
 * a desktop NLE docks its effect bins.
 */
export type LibraryTab = 'media' | 'effects' | 'transitions';

export interface ClipboardItem {
  clip: Clip;
  kind: Track['kind'];
  /**
   * Start offset from the earliest clip of the copied set, so a multi-clip
   * paste reproduces the shape of what was copied instead of stacking
   * everything on the playhead.
   */
  offsetMs: number;
}

export interface ClipboardEntry {
  items: ClipboardItem[];
}

/**
 * What the user right-clicked, so the shared `<ContextMenu>` can build the right
 * item list. Only the target's identity is stored (never closures) - the menu
 * resolves live commands from it at render, keeping enabled/checked flags fresh.
 */
export type ContextTarget =
  | { kind: 'clip'; clipId: string }
  /**
   * The empty track background. `trackId` / `timeMs` name the spot pressed, so
   * the menu can offer what applies right there (closing the gap under the
   * pointer); absent when the press was below the last track.
   */
  | { kind: 'timeline'; trackId?: string; timeMs?: number }
  | { kind: 'marker'; markerId: string }
  | { kind: 'track'; trackId: string }
  | { kind: 'asset'; assetId: string }
  /** A composition card in the library (never a comp CLIP - that is a `clip`). */
  | { kind: 'comp'; compId: string }
  | { kind: 'keyframe'; ref: KeyframeRef };

export interface ContextMenuState {
  /** Viewport coordinates of the click (the menu anchors here, flipping at edges). */
  x: number;
  y: number;
  target: ContextTarget;
}

/**
 * A pending confirmation, shown by the shared `<ConfirmDialog>`. Callers never
 * build this by hand: `requestConfirm()` fills in the resolver and awaits the
 * answer, so a confirmation reads like the `window.confirm()` it replaces.
 */
export interface ConfirmRequest {
  title: string;
  message: string;
  /** Label of the accepting button. Defaults to a generic "Continue". */
  confirmLabel?: string;
  /** Paints the accepting button red. For anything that destroys work. */
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

export type ConfirmOptions = Omit<ConfirmRequest, 'resolve'>;

/**
 * One undo step. The media library is part of it: an import adds an asset AND
 * a clip, so an undo that rolled back only the project would leave an orphan
 * card behind in the library.
 */
export interface HistoryEntry {
  project: Project;
  assets: Record<string, MediaAsset>;
}

/**
 * Where a drag hovering the timeline would land, drawn as a ghost clip - the
 * footprint every NLE shows before you let go. Lives in the store rather than
 * in the drop hook's state so only the ghost re-renders as the pointer moves,
 * and so the app-level import overlay can step aside while the timeline owns
 * the drag.
 */
export interface DropPreview {
  /** Start of the ghost (ms), snapping already applied. */
  startMs: number;
  /**
   * Its length (ms), or null when the source has not been read yet: a file
   * dragged in from the desktop has no duration until it is probed, so the
   * ghost degrades to an insertion line rather than inventing a width.
   */
  durationMs: number | null;
  /** Track it would land on, or null when the drop would create a fresh one. */
  trackId: string | null;
  /** Label drawn inside the ghost (asset name, or a file count). */
  label: string;
}

/**
 * What of an asset a placement lays down, for a caller that already knows. A
 * drag has the whole file and trims it afterwards, but placing it whole first
 * would push the clips around it out of the way of footage nobody asked for.
 */
export interface MediaPlacement {
  sourceInMs?: number;
  sourceOutMs?: number;
  /** False leaves the sound of a video out: no audio lane, picture clip silent. */
  withAudio?: boolean;
}

/** Where a generated clip goes, when not on the first free lane for 3 s. */
export interface OverlayPlacement {
  durationMs?: number;
  trackId?: string;
}

export interface EditorState {
  project: Project;
  assets: Record<string, MediaAsset>;
  /** Primary selection (last clicked) - the one the inspector edits. */
  selectedClipId: string | null;
  /** Full selection (multi-select via Ctrl/Cmd+click on desktop). */
  selectedClipIds: string[];
  /**
   * Keyframes boxed on the timeline's per-property lanes (drag a rectangle over
   * an expanded track). Independent of the clip selection: Delete, the easing
   * picker and a diamond drag all act on this set when it is non-empty. Each
   * entry names a key by `(clipId, prop, t)`, so a retime rewrites the list.
   */
  selectedKeyframes: KeyframeRef[];
  currentTimeMs: number;
  /** Incremented on every user seek - the playback engine resyncs to it. */
  seekVersion: number;
  playing: boolean;
  /** Timeline selection (yellow corners): loop range and optional export range. */
  loopRegion: LoopRegion | null;
  /** Whether playback loops inside the region. */
  loopEnabled: boolean;
  /** Shuttle rate (J/K/L): 1 = normal. Reset to 1 whenever playback stops. */
  playbackRate: number;
  pxPerSec: number;
  /**
   * Base height of a collapsed track lane in px (vertical zoom, persisted). An
   * expanded track (see `expandedTrackIds`) grows past this to reveal its
   * per-property keyframe lanes; `trackRowHeightPx()` in the store returns the
   * effective per-track heights, which is what the timeline reads.
   */
  trackHeightPx: number;
  /**
   * Ids of tracks the user opened up to reveal their per-property keyframe
   * lanes - Adobe's "expand track" reflex. Session state (not persisted with
   * the project): pressing `E` while a clip is selected toggles it for that
   * clip's track, and the track-header chevron toggles it for the row it sits
   * on. `trackRowHeightPx()` sizes every consumer off this list.
   */
  expandedTrackIds: string[];
  /**
   * Width of the fixed track-header pane in px (desktop only, persisted). The
   * pane sits outside the scroller, so widening it never shifts timeline time
   * coordinates - it only takes room from the scroller.
   */
  trackHeaderWidthPx: number;
  /** Width of the docked media library column in px (desktop only, persisted). */
  libraryWidthPx: number;
  /** Width of the docked inspector column in px (desktop only, persisted). */
  inspectorWidthPx: number;
  /** Left padding of the timeline content in px (half the viewport on mobile, fixed on desktop). */
  timelinePadLeft: number;
  /** Clip-drag snapping (N toggles it; Shift inverts it for the current drag). */
  snapEnabled: boolean;
  /** Timeline time (ms) a drag is currently snapped to - drawn as a guide line. */
  snapGuideMs: number | null;
  /**
   * Floating readout of the in-flight drag (position/duration/offset + delta),
   * keyed to the edited clip. Lives in the store - not in the clip's component -
   * so it survives the remount when a drag crosses onto another track.
   */
  dragBadge: { clipId: string; text: string } | null;
  /**
   * Kind of the track a clip drag hovering below the last row would land on, or
   * null when it is over the rows. Drives the dashed placeholder that offers a
   * fresh track - the same one an asset drag gets - and is what tells the drag
   * to build that track on release.
   */
  newTrackHintKind: 'video' | 'audio' | null;
  /**
   * `linkId` of the A/V group the pointer is currently over, or null. Held here
   * rather than in the hovered clip because the point of it is to light up the
   * PARTNER clips, which live on other track rows.
   */
  hoveredLinkId: string | null;
  /** Footprint of the drag currently hovering the timeline, or null when none is. */
  dropPreview: DropPreview | null;
  /**
   * Timeline time (ms) the preview shows INSTEAD of the playhead, or null when
   * it follows the playhead as usual. Set while a trim/roll handle is dragged so
   * the canvas shows the frame at the edge being cut - the playhead itself never
   * moves, and it is usually not over the shortened clip anymore (black frame).
   */
  previewOverrideMs: number | null;
  /** Mobile only: the inspector opens on demand (Adjust button), not on every selection. */
  inspectorOpen: boolean;
  /**
   * Which pane the inspector column shows. `subtitles` lists every text clip in
   * the project as an editable cue list, and unlike `clip` it stands on its own -
   * the column stays up with nothing selected.
   */
  inspectorTab: InspectorTab;
  /** Mobile only: the media library lives in a drawer (desktop docks it permanently). */
  libraryOpen: boolean;
  /** Which catalogue the media library column shows. */
  libraryTab: LibraryTab;
  shortcutsOpen: boolean;
  /**
   * Curve (graph) editor panel, opened from the timeline's top-left corner. It
   * edits the easing of `selectedKeyframes`, so it is a timeline surface rather
   * than an inspector one - the diamonds it reads live on the lanes.
   */
  curveEditorOpen: boolean;
  /** Preferences dialog (language, time format, preview surround). */
  preferencesOpen: boolean;
  /** About dialog (app name, version). */
  aboutOpen: boolean;
  /** Open right-click menu (desktop), or null when none is showing. */
  contextMenu: ContextMenuState | null;
  /** Pending confirmation, or null when nothing is being asked. */
  confirmDialog: ConfirmRequest | null;
  /** Marker whose inline label editor is open (opened by dbl-click or the menu). */
  renamingMarkerId: string | null;
  /** Track whose header name is being edited inline (dbl-click or the menu). */
  renamingTrackId: string | null;
  /**
   * Guide overlay on the monitor: safe margins, thirds, or the UI chrome of
   * the platform the cut is going to (persisted). Never composited.
   */
  previewGuides: PreviewGuides;
  /**
   * Track whose levels sheet is open, or null.
   *
   * Touch only in practice: the desktop header carries the volume and opacity
   * faders inline, and the 44px touch header has room for two icon buttons.
   */
  trackSettingsTrackId: string | null;
  /**
   * Track whose FX pane the inspector is showing, or null for the usual clip
   * pane.
   *
   * A lane is not a clip, so it cannot ride the clip selection: it gets a slot
   * of its own that takes precedence over it while set. Selecting a clip clears
   * it - clicking a clip must show that clip - which makes the two states
   * mutually exclusive without either having to know about the other's rules.
   */
  fxTrackId: string | null;
  /** How the transport spells time out (persisted). */
  timeFormat: TimeFormat;
  /**
   * How far a ripple edit reaches (persisted).
   *
   * False - the default, and what this editor grew up doing - is the Vegas
   * rule: a ripple delete, a ripple trim or a closed gap moves the clips that
   * follow ON THAT TRACK, and every other lane keeps its timing. True is
   * Premiere's: the span comes out of the whole timeline, so the tracks stay in
   * sync with each other and the cut downstream keeps its shape. Neither is
   * more correct than the other - which is why it is a preference.
   */
  rippleAcrossTracks: boolean;
  /** Preview playback resolution the user picked (persisted). */
  previewResolution: PreviewResolutionMode;
  /** Which video scope the monitor overlays, or 'off' (persisted). Desktop only. */
  scopesMode: ScopeMode;
  /**
   * `#rrggbb` filling the preview panel around the output frame (persisted).
   * A monitoring choice only: it is never composited, so the export is identical
   * whatever it is set to.
   */
  previewBackground: string;
  /**
   * Master monitoring volume of the preview, linear gain in 0..1 (persisted).
   * Purely a listening level: it scales the preview's master bus and never
   * touches the project, so the export is unaffected.
   */
  previewVolume: number;
  /** Master monitoring mute of the preview (persisted). Export is unaffected. */
  previewMuted: boolean;
  /**
   * Id of the project currently open and being autosaved. Every persisted asset
   * is tagged with it, so switching projects loads the right library and a
   * deleted project's media can be swept. Always equals `project.id`.
   */
  currentProjectId: string;
  /** Project browser rows (id, name, updatedAt), loaded when the browser opens. */
  projects: ProjectSummary[];
  /** Whether the project browser modal is open. */
  projectLibraryOpen: boolean;
  clipboard: ClipboardEntry | null;
  exportOpen: boolean;
  importing: boolean;
  /**
   * An auto-balance of clip volumes is measuring loudness right now. Set for
   * the whole pass so the command greys out instead of starting a second
   * measurement over the first; see `ui/volumeBalanceActions.ts`.
   */
  volumeBalancing: boolean;
  /**
   * A human-readable line about the one import step that is not instant: remuxing
   * an unreadable container through ffmpeg (pulling the core, reading the whole
   * file). Null the rest of the time, when the plain "Importing…" badge says all
   * there is to say. Shown in place of that badge so a minute-long conversion
   * does not read as a hung import.
   */
  importStatus: string | null;
  /**
   * Running ffmpeg jobs, keyed by `audioKey(assetId, trackIndex)` for an audio
   * conversion and `subtitleKey(...)` for a subtitle extraction, holding the
   * current phase and its progress. An entry exists only while the job runs, so
   * the UI reads presence as "in progress".
   */
  transcodes: Record<string, FFmpegProgress>;
  error: string | null;
  /** Transient confirmation ("Project saved"), shown in the same slot as `error`. */
  notice: string | null;
  /**
   * Optional one-tap action carried by the current notice - the toast's own
   * button. It exists so a decision the app took FOR the user (reframing every
   * clip on a ratio change) stays reversible by tapping, on touch as well as on
   * desktop, instead of hiding behind a modifier key nobody has on a phone.
   * Cleared with the notice it belongs to.
   */
  noticeAction: NoticeAction | null;

  past: HistoryEntry[];
  future: HistoryEntry[];
  gestureSnapshot: HistoryEntry | null;
  /**
   * The composition the editor is standing in: `null` for the project's own
   * timeline, a `Composition.id` when the user has opened a precomp.
   *
   * Session state, not project data - which composition you were last looking at
   * is not part of the cut. Everything that shows or edits a timeline (the
   * lanes, the preview, the mix, the transport's duration, the ruler, the
   * markers) resolves through it, so opening a precomp really is opening a
   * project inside the project rather than a different view of the same one.
   */
  activeCompId: CompId;
  /**
   * The composition whose name is being typed in the library card. Mirrors
   * `renamingTrackId`: the rename happens in place, not behind a dialog.
   */
  renamingCompId: string | null;

  /**
   * Change the output ratio. `framing` decides what happens to the clips still
   * carrying the automatic framing: 'fill' (default) rescales them to cover the
   * new frame, 'fit' puts them back at the contain fit, bars and all. Returns
   * how many clips were reframed.
   */
  setAspectRatio: (a: AspectRatio, framing?: Framing) => number;
  addAsset: (asset: MediaAsset) => void;
  removeAsset: (assetId: string) => void;
  /**
   * Re-probe a user-chosen file for an asset whose persisted File went stale
   * (see `MediaAsset.disconnected`), keeping the asset id so its clips reconnect.
   */
  reconnectAsset: (assetId: string, file: File) => Promise<void>;
  /**
   * The step `reconnectAsset` ends on, for a caller that already probed the file
   * and settled whether it fits: swap the source of an asset, clips kept. Clips
   * that reach past the end of the new one are cut short, as one undo step.
   * Returns how many were.
   */
  replaceAssetSource: (assetId: string, replacement: MediaAsset) => number;
  addClipFromAsset: (assetId: string, options?: MediaPlacement) => void;
  /** Drop an asset at a specific timeline position (drag from the media library). */
  addClipFromAssetAt: (
    assetId: string,
    timelineMs: number,
    targetTrackId?: string,
    options?: MediaPlacement,
  ) => void;
  /** Insert a generated text clip at the playhead, on a free topmost video track. */
  addTextClip: (options?: OverlayPlacement) => void;
  /** Insert a generated full-frame colour or gradient clip at the playhead. */
  addSolidClip: (kind: 'color' | 'gradient', options?: OverlayPlacement) => void;
  addTrack: (kind: Track['kind']) => void;
  /** Live track edit (volume/opacity slider drags) - wrap with begin/endGesture. */
  updateTrack: (trackId: string, patch: Partial<Track>) => void;
  removeTrack: (trackId: string) => void;
  moveTrack: (trackId: string, dir: -1 | 1) => void;
  toggleTrackMuted: (trackId: string) => void;
  toggleTrackHidden: (trackId: string) => void;
  /** Lock a track: its clips stop being selectable, so no edit can reach them. */
  toggleTrackLocked: (trackId: string) => void;
  /** Solo a track: only the soloed tracks of its kind play / show (see `isTrackAudible`). */
  toggleTrackSolo: (trackId: string) => void;
  /** Name a track ("VO", "Music"); an empty name goes back to the positional "V1". */
  renameTrack: (trackId: string, name: string) => void;
  /**
   * Toggle a track's expanded state: an expanded track reveals a lane per
   * animatable property with the keyframes of every clip on it.
   */
  toggleTrackExpanded: (trackId: string) => void;

  /**
   * Put a catalogue effect on a whole lane (drag onto the track header, or the
   * track pane's own row). False when the lane refuses it - wrong kind, or an
   * effect its chain already runs - so the caller can say why nothing moved.
   */
  applyEffectToTrack: (trackId: string, effectId: string) => boolean;
  /**
   * Live-set one parameter of a lane's grade. No history of its own: wrap a
   * drag in begin/endGesture, like every other slider.
   */
  setTrackColorLive: (trackId: string, prop: ColorProp, value: number) => void;
  /** Put an imported LUT on a lane, or take it off (null). */
  setTrackLut: (trackId: string, lutId: string | null) => void;
  /** Live-dial the lane LUT's strength; no-op on a lane carrying none. */
  setTrackLutIntensity: (trackId: string, intensity: number) => void;
  /** Drop the lane's whole grade, LUT included. */
  resetTrackColor: (trackId: string) => void;
  /** Live-set one lane effect's intensity - same gesture rule as the sliders. */
  setTrackAudioFxAmount: (trackId: string, type: AudioFxType, amount: number) => void;
  /** Take one effect out of the lane's chain. */
  removeTrackAudioFx: (trackId: string, type: AudioFxType) => void;

  setAssetPeaks: (assetId: string, audioTrackIndex: number, peaks: number[]) => void;
  setAssetThumbnails: (assetId: string, thumbnails: string[]) => void;
  /**
   * Transcode one undecodable audio track (E-AC-3, AC-3, DTS) through
   * ffmpeg.wasm so it becomes audible for the rest of the session. Long and
   * explicitly user-triggered: progress is published in `transcodes`, and a
   * second call for a track already running is a no-op.
   */
  transcodeAudioTrack: (assetId: string, audioTrackIndex: number) => Promise<void>;
  /** Abort a running transcode (the partial result is discarded). */
  cancelTranscode: (assetId: string, audioTrackIndex: number) => void;
  /**
   * Extract one subtitle track embedded in a source file through ffmpeg.wasm and
   * lay its cues down as caption clips, exactly as importing a .srt would. Same
   * contract as a transcode: long, explicitly user-triggered, progress published
   * in `transcodes`, and a second call for a running track is a no-op.
   */
  importSubtitleTrack: (assetId: string, subtitleTrackIndex: number) => Promise<void>;
  /**
   * The same, for several tracks of one file at once - and the path the single
   * import delegates to.
   *
   * Worth its own entry point because it is not a loop: ffmpeg reads the whole
   * container whatever it is asked to extract, so six tracks taken together cost
   * one read of a multi-GB rip where six separate imports cost six. Bitmap and
   * already-running tracks are skipped, and the lot lands as one undo step.
   */
  importSubtitleTracks: (assetId: string, subtitleTrackIndexes: number[]) => Promise<void>;
  /** Abort a running subtitle extraction (nothing is laid down). */
  cancelSubtitleImport: (assetId: string, subtitleTrackIndex: number) => void;
  /**
   * Give every already-placed picture clip of an asset the audio lane for a
   * track that just became playable (right after a transcode). Clips dropped
   * before that had no lane to split onto.
   */
  attachAudioTrack: (assetId: string, audioTrackIndex: number) => void;

  selectClip: (id: string | null) => void;
  /** Ctrl/Cmd+A: every clip on every track. */
  selectAllClips: () => void;
  /**
   * Ctrl/Cmd+Shift+A: every clip that ends after the playhead, on every track -
   * the "select forward" of Premiere, for opening up or closing a stretch of
   * the cut in one drag.
   */
  selectClipsAfterPlayhead: () => void;
  /** Ctrl/Cmd+click: add/remove a clip from the multi-selection. */
  toggleSelectClip: (id: string) => void;
  /** Replace the whole selection (marquee / rubber-band select). */
  setSelectedClips: (ids: string[]) => void;
  /**
   * Shift+click: select every clip in the rectangle spanned by the anchor
   * (primary selection) and the target - rows between them, anchor→target time span.
   */
  selectClipRange: (anchorId: string, targetId: string) => void;
  /**
   * Live (uncommitted) field edit. `clipId` names the clip the control is
   * showing; with several clips selected the change reaches every one of them
   * (see `editTargets`), so pass the function form whenever the new value
   * builds on the clip's own state.
   */
  updateClip: (clipId: string, patch: ClipPatch) => void;
  /** Same targeting as `updateClip`, committed as one history entry. */
  updateClipCommitted: (clipId: string, patch: ClipPatch) => void;
  /**
   * Reframe exactly these clips, as one undo step: each gets its transform,
   * and a text clip its wrap width when one is given. Unlike
   * `updateClipCommitted` it never spreads to the selection: a fix computed
   * per clip (the pre-export review) must land on that clip alone.
   */
  applyClipFraming: (
    entries: readonly { clipId: string; transform: ClipTransform; widthFrac?: number }[],
  ) => void;
  /**
   * Set the volume of several clips at once, as ONE undo step. What the
   * auto-balance commits after measuring: one Ctrl+Z has to bring every clip
   * back, not peel them off one at a time. Ids that no longer exist (deleted
   * while the measurement ran) are skipped.
   */
  setClipVolumes: (volumes: Record<string, number>) => void;
  /**
   * Keyframe-aware live transform edit — the one path the inspector transform
   * sliders and the preview move/scale/rotate gestures both use. For each
   * property in `patch`: if the clip already animates it, a keyframe is written
   * (or the one at this time updated) at the clip-local time for `timelineMs`;
   * otherwise the static transform value is set, exactly as before. No history:
   * wrap the gesture with begin/endGesture.
   */
  updateClipTransformLive: (
    clipId: string,
    patch: Partial<Record<'x' | 'y' | 'scale' | 'scaleX' | 'scaleY' | 'rotation', number>>,
    timelineMs: number,
  ) => void;
  /**
   * Toggle a keyframe for an animatable property at `timelineMs` — its own
   * history entry, driven by the inspector's keyframe diamond. Removes the
   * keyframe sitting on the playhead, or adds one at the current value when none
   * does; a property becomes animated on its first keyframe and static again
   * when its last one is removed.
   */
  toggleClipKeyframe: (clipId: string, prop: KeyframeProp, timelineMs: number) => void;
  /**
   * Retime every keyframe sitting at clip-local `fromT` (across all animated
   * properties, so a keyframe column moves as one) to `toT`, clamped to the
   * clip. Live — the timeline diamond drag wraps it with begin/endGesture so one
   * drag is one undo step. The caller clamps `toT` between neighbours; this only
   * guards the clip bounds.
   */
  moveClipKeyframes: (clipId: string, fromT: number, toT: number) => void;
  /**
   * Set the easing of every keyframe at clip-local `atT` (across all animated
   * properties) — its own history entry, driven by the inspector easing picker.
   */
  setClipKeyframesEase: (clipId: string, atT: number, ease: EaseId) => void;
  /**
   * Replace the keyframe box-selection. Passing `[]` clears it — which every
   * plain click on the timeline does, so the set never outlives the gesture that
   * made it.
   */
  setSelectedKeyframes: (refs: KeyframeRef[]) => void;
  /**
   * Slide every selected keyframe by `deltaMs` (clip-local), rewriting the
   * selection to the times they land on. Live — the lane drag wraps it with
   * begin/endGesture so one drag is one undo step. The caller clamps `deltaMs`
   * with `selectionDragBounds`; this only guards each clip's extent.
   */
  moveSelectedKeyframes: (deltaMs: number) => void;
  /** Remove every selected keyframe — its own history entry (Delete/Backspace). */
  deleteSelectedKeyframes: () => void;
  /** Set the easing of every selected keyframe — its own history entry. */
  setSelectedKeyframesEase: (ease: EaseId) => void;
  /**
   * Give every selected keyframe the same custom cubic-Bezier curve, or drop
   * back to a named easing when passed `null`. The graph editor's write path.
   */
  setSelectedKeyframesBezier: (bezier: [number, number, number, number] | null) => void;
  moveClip: (clipId: string, timelineStartMs: number, targetTrackId?: string) => void;
  /**
   * Drop a clip onto a lane that does not exist yet - the end of a move drag
   * that was let go below the last row. The clip keeps its position, the new
   * track takes its kind. Live (no history entry of its own): the drag's
   * gesture makes the whole move one undo step.
   */
  moveClipToNewTrack: (clipId: string) => void;
  /** Batch position update (multi-selection drag), no history - wrap with begin/endGesture. */
  moveClips: (entries: { clipId: string; timelineStartMs: number }[]) => void;
  trimClip: (clipId: string, edge: 'left' | 'right', timelineMs: number) => void;
  /**
   * Rate stretch (Ctrl+drag on a trim handle): drag an edge to move the clip's
   * end to `timelineMs` WITHOUT trimming - the whole source window still plays,
   * it just plays slower or faster. Live - wrap with begin/endGesture. Linked
   * partners take the same speed so picture and sound stay together.
   */
  stretchClip: (clipId: string, edge: 'left' | 'right', timelineMs: number) => void;
  /**
   * Slip edit (Alt+drag on a clip body): slide the source window while the
   * clip's timeline position and duration stay fixed. Live - wrap with
   * begin/endGesture. Linked partners slip in lockstep.
   */
  slipClip: (clipId: string, sourceInMs: number) => void;
  /**
   * Ctrl+drag copy: clone the given clips (and their linked partners, re-paired
   * under fresh linkIds) in place, select the clones, and return the
   * original→clone id map so the drag can move the clones. No history: the
   * surrounding gesture commits clone+move as one undo step.
   */
  cloneClipsForDrag: (clipIds: string[]) => Record<string, string>;
  splitAtPlayhead: () => void;
  /**
   * Close the empty span under `timeMs` on one track: everything after it on
   * that track slides left by the gap's length. The Vegas per-track ripple,
   * like ripple delete - the other tracks keep their timing.
   */
  closeGap: (trackId: string, timeMs: number) => void;
  /** `closeGap` on every unlocked track whose gap the playhead sits in. */
  closeGapsAtPlayhead: () => void;
  /**
   * Move every selected clip to the neighbouring track of the same kind
   * (-1 = up, 1 = down), keeping its time. Nothing moves unless every clip has
   * an unlocked lane to go to, so a group never splits across the gesture.
   */
  moveSelectionToTrack: (dir: -1 | 1) => void;
  deleteClip: (clipId: string) => void;
  /** Delete a clip and close the gap: later clips on the same track shift left. */
  /** Delete several clips as one undo step; ripple closes the gaps. */
  deleteClips: (clipIds: string[], ripple: boolean) => void;
  /** Copy clips and their linked partners, right after the block or starting at `atMs`. */
  duplicateClips: (clipIds: string[], atMs?: number) => void;
  /**
   * Break an A/V link: the video and audio clips become independent (they no
   * longer move/trim/split/delete together). The audio keeps playing from the
   * audio clip; the video side is muted (volume 0) so the sound is not doubled.
   */
  unlinkClip: (clipId: string) => void;
  /**
   * Re-link clips into one A/V pair (fresh shared `linkId`) so they move, trim,
   * split and delete together again. The video side is muted in the mix by the
   * link itself, so its audio is delegated to the audio clip (never doubled).
   * The UI resolves the target ids from the selection via `linkableSelection`.
   */
  linkClips: (clipIds: string[]) => void;
  copyClips: (clipIds: string[]) => void;
  cutClips: (clipIds: string[]) => void;
  pasteAtPlayhead: () => void;
  /**
   * Paste-insert (Ctrl+Shift+V): the clipboard lands at the playhead and the
   * cut from there on slides right on every unlocked track to make room (a clip
   * straddling the playhead is razored), rather than the pasted block being
   * overlapped and pushed by the overlap policy.
   */
  pasteInsertAtPlayhead: () => void;
  /**
   * Punch-in zoom (the social-cut staple): cycle the scale of the selected
   * clip - or the topmost video clip under the playhead - 1 → 1.2 → 1.4 → 1.
   */
  punchZoomSelected: () => void;
  toggleSnap: () => void;
  /**
   * Import parsed subtitle cues as caption clips (outlined, lower-third) on a
   * dedicated video track, one undo step for the whole file. The track lands
   * directly above the lane carrying `anchorAssetId` when the cues came out of
   * a container, and above every video lane otherwise.
   *
   * `replaceClipIds` are dropped in the SAME step: regenerating captions over a
   * clip that already has some is one action to the user, and it must be one
   * action to undo - a delete and an add as two entries would let an undo strand
   * the shot with no captions at all.
   */
  addSubtitleClips: (cues: SubtitleCue[], anchorAssetId?: string, replaceClipIds?: string[]) => void;
  /**
   * Stream-clip layout: split the selected clip into a facecam band (top 30%,
   * cropped to the source's top-left corner by default) over a gameplay band
   * (bottom 70%, center crop). The duplicate lands on a track above; both
   * crops are then adjustable per clip (crop edit mode).
   */
  applyStreamLayout: (clipId: string) => void;
  /**
   * Apply a catalogue effect preset to each of `clipIds` (one undo step). An
   * audio preset lands on the clip's linked audio partner when it has one, so
   * dropping a reverb on the picture half of an A/V pair reaches the sound the
   * mix actually plays. Clips the preset does not accept are skipped.
   */
  applyEffectPreset: (effectId: string, clipIds: string[]) => void;
  /**
   * Set a clip's incoming transition, creating the overlap it renders over when
   * the clip currently butts against its predecessor. Returns false when there
   * is nothing to transition from (no previous clip on the track), so the caller
   * can explain the no-op instead of silently doing nothing. `durationMs` is how
   * long an overlap to open, and clips that already overlap keep theirs.
   */
  applyTransition: (clipId: string, type: TransitionType, durationMs?: number) => boolean;
  /**
   * Live (uncommitted) edit of one colour parameter, the counterpart of
   * `updateClipTransformLive`: it writes the keyframe under the playhead once
   * the parameter animates, and the constant otherwise.
   */
  updateClipColorLive: (
    clipId: string,
    prop: ColorProp,
    value: number,
    timelineMs: number,
  ) => void;
  /**
   * Live (uncommitted) tone-curve edit: replace a clip's curves, or clear them
   * with `undefined`. History is committed by the curve editor's gesture
   * (`beginGesture`/`endGesture`), exactly like the transform and colour sliders.
   */
  setClipCurves: (clipId: string, curves: ClipCurves | undefined) => void;
  /**
   * Live (uncommitted) chroma-key edit: set or clear a clip's key. Committed to
   * history by the control's gesture, like the colour sliders.
   */
  setClipChromaKey: (clipId: string, key: ClipColor['chromaKey'] | undefined) => void;
  /**
   * Live (uncommitted) shape-mask edit: set or clear a clip's mask. Committed by
   * the mask control's gesture, like the colour and chroma controls.
   */
  setClipMask: (clipId: string, mask: ClipMask | undefined) => void;
  /**
   * Live (uncommitted) edit of a mask-motion channel: writes the keyframe under
   * the playhead when the axis animates, else a constant. Committed by the
   * slider gesture, like the colour and transform sliders.
   */
  setClipMaskMotionLive: (
    clipId: string,
    prop: MaskMotionProp,
    value: number,
    timelineMs: number,
  ) => void;
  /** Add or remove a mask-motion keyframe for `prop` at the playhead (one undo step). */
  toggleClipMaskMotionKeyframe: (clipId: string, prop: MaskMotionProp, timelineMs: number) => void;

  /**
   * Add a redaction region to a clip (one undo step) and return its new id, so
   * the caller can immediately make it the one the preview edits.
   */
  addClipRedaction: (clipId: string, redaction: Omit<ClipRedaction, 'id'>) => string;
  /**
   * Live (uncommitted) edit of one redaction region, committed by the control's
   * gesture like the mask and colour controls. Aimed at a single clip: region
   * ids are per clip, so there is nothing to spread across a multi-selection.
   */
  setClipRedaction: (clipId: string, redactionId: string, patch: Partial<ClipRedaction>) => void;
  /** Drop a redaction region from a clip (one undo step). */
  removeClipRedaction: (clipId: string, redactionId: string) => void;
  /** Live (uncommitted) edit of a redaction's motion channel. See `setClipMaskMotionLive`. */
  setClipRedactionMotionLive: (
    clipId: string,
    redactionId: string,
    prop: MaskMotionProp,
    value: number,
    timelineMs: number,
  ) => void;
  /** Add or remove a redaction motion keyframe for `prop` at the playhead (one undo step). */
  toggleClipRedactionMotionKeyframe: (
    clipId: string,
    redactionId: string,
    prop: MaskMotionProp,
    timelineMs: number,
  ) => void;
  /**
   * Which redaction region the preview overlay edits — the one drawn with
   * handles, the rest showing as outlines. Session state, cleared whenever the
   * clip selection changes, since a region id only means anything on its clip.
   */
  selectedRedactionId: string | null;
  setSelectedRedactionId: (id: string | null) => void;
  /**
   * Add a local adjustment region to a clip (one undo step) and return its id.
   * The grade it carries starts empty: the shape is what the user came to place.
   */
  addClipLocalAdjust: (clipId: string, adjust: Omit<ClipLocalAdjust, 'id'>) => string;
  /** Live (uncommitted) edit of one region's shape; the gesture commits it. */
  setClipLocalAdjust: (
    clipId: string,
    adjustId: string,
    patch: Partial<ClipLocalAdjust>,
  ) => void;
  /** Drop a region (one undo step), clearing the selection when it was the open one. */
  removeClipLocalAdjust: (clipId: string, adjustId: string) => void;
  /**
   * Live (uncommitted) edit of one colour parameter INSIDE a region — the
   * regional twin of `updateClipColorLive`, writing the keyframe under the
   * playhead once that parameter animates and the constant otherwise.
   */
  setClipLocalAdjustColorLive: (
    clipId: string,
    adjustId: string,
    prop: ColorProp,
    value: number,
    timelineMs: number,
  ) => void;
  /** Add or remove a region's colour keyframe for `prop` at the playhead (one undo step). */
  toggleClipLocalAdjustColorKeyframe: (
    clipId: string,
    adjustId: string,
    prop: ColorProp,
    timelineMs: number,
  ) => void;
  /** Live (uncommitted) edit of a region's motion channel, like the redaction twin. */
  setClipLocalAdjustMotionLive: (
    clipId: string,
    adjustId: string,
    prop: MaskMotionProp,
    value: number,
    timelineMs: number,
  ) => void;
  /** Add or remove a region's motion keyframe for `prop` at the playhead (one undo step). */
  toggleClipLocalAdjustMotionKeyframe: (
    clipId: string,
    adjustId: string,
    prop: MaskMotionProp,
    timelineMs: number,
  ) => void;
  /**
   * Which local adjustment the preview overlay edits, exactly like
   * `selectedRedactionId`. The two are mutually exclusive: opening one closes
   * the other, because the pen tool and the monitor handles have to know which
   * single shape "the open one" means.
   */
  selectedLocalAdjustId: string | null;
  setSelectedLocalAdjustId: (id: string | null) => void;
  /**
   * Import a parsed `.cube` LUT into the project (one undo step) and return its
   * new id, so the caller can immediately apply it to the selection.
   */
  importLut: (name: string, parsed: ParsedCube) => string;
  /** Remove a LUT and strip its reference from every clip that used it. */
  removeLut: (id: string) => void;
  /** Point each of `clipIds` at a LUT, preserving each clip's current intensity. */
  setClipsLut: (clipIds: string[], lutId: string) => void;
  /** Live (uncommitted) intensity edit; history is committed by the slider gesture. */
  setClipLutIntensity: (clipId: string, intensity: number) => void;
  /** Drop the LUT from a clip, leaving its numeric grades untouched. */
  clearClipLut: (clipId: string) => void;
  /**
   * Apply an imported `.sfx` preset to each of `clipIds` (one undo step). Sections
   * replace rather than merge, keyframe times stay absolute and are trimmed
   * against each target's own duration, and the audio chain follows the same
   * linked-partner redirect a catalogue audio effect does. Returns the clip ids
   * actually patched (empty when no target could take any part of the preset)
   * and whether anything was trimmed, so the caller can report both.
   */
  applyClipPreset: (
    look: PresetLook,
    clipIds: string[],
  ) => { changed: string[]; truncated: boolean };
  /**
   * Presets imported this session, newest first. Session state on purpose: the
   * files on disk are the source of truth, this is the shelf that saves a user
   * applying one look to a dozen clips from opening a dozen file dialogs.
   */
  loadedPresets: LoadedPreset[];
  addLoadedPreset: (name: string, look: PresetLook) => void;
  removeLoadedPreset: (id: string) => void;
  /** Preview crop-edit mode for the selected video clip (session state). */
  cropEditing: boolean;
  setCropEditing: (v: boolean) => void;

  /**
   * Drop a drawn shape at the playhead. `center` is the shape's centre in
   * output-normalized coordinates; the size lives in `shape.w/h`.
   */
  addShapeClip: (
    shape: ClipShape,
    center: { x: number; y: number },
    options?: OverlayPlacement,
  ) => void;

  /** Which gesture the preview stage answers to: select clips, pan, zoom or draw. */
  previewTool: PreviewTool;
  /** Which primitive the shape tool draws (the toolbar's shape flyout). */
  previewShapeKind: ClipShape['kind'];
  setPreviewShapeKind: (kind: ClipShape['kind']) => void;
  /** Preview camera. View-only: never undoable, never exported. */
  previewView: PreviewView;

  beginGesture: () => void;
  endGesture: () => void;
  /** Escape during a drag: restore the pre-gesture project and drop the snapshot. */
  cancelGesture: () => void;
  undo: () => void;
  redo: () => void;
  /** Publish/clear the snap guide line while a drag is snapped to a point. */
  setSnapGuide: (ms: number | null) => void;
  /** Publish/clear the floating drag readout for a clip. */
  setDragBadge: (badge: { clipId: string; text: string } | null) => void;
  /** Publish/clear the offer of a fresh track under a clip drag (null = none). */
  setNewTrackHint: (kind: 'video' | 'audio' | null) => void;
  /** Publish/clear the highlight of an A/V link group (null = none hovered). */
  setHoveredLinkId: (linkId: string | null) => void;
  /** Publish/clear the ghost showing where a hovering drag would drop. */
  setDropPreview: (preview: DropPreview | null) => void;
  /** Point the preview at a time other than the playhead (null = follow the playhead). */
  setPreviewOverride: (ms: number | null) => void;

  seek: (ms: number) => void;
  setCurrentTimeFromEngine: (ms: number) => void;
  setPlaying: (playing: boolean) => void;
  setPlaybackRate: (rate: number) => void;

  /** Live during a drag on the region bar; a span shorter than MIN_REGION_MS clears it. */
  setLoopRegion: (region: LoopRegion | null) => void;
  /** I / O keys: pull one edge of the region to the playhead (creating it if needed). */
  setRegionEdgeAtPlayhead: (edge: 'in' | 'out') => void;
  toggleLoopEnabled: () => void;

  /** Drop a marker at the playhead (no-op if one already sits there). */
  /**
   * Open a composition (`null` = back to the project's own timeline).
   *
   * Clears the clip selection and parks the playhead at 0 the first time a
   * composition is entered, then remembers where the playhead was left in each
   * one: stepping in and out of a precomp to check a frame must not lose the
   * place you were working at on either side.
   */
  openComp: (compId: CompId) => void;
  /**
   * Wrap clips into a new composition and leave a single comp clip in their
   * place - After Effects' "Pre-compose", and the only way a composition is
   * created from the timeline.
   *
   * Defaults to the current selection. The clips keep their relative timing and
   * their lanes; the earliest of them becomes time 0 inside the composition, and
   * the comp clip lands exactly where they started, so the cut looks unchanged
   * the instant after. Returns the new composition's id, or null when there was
   * nothing to wrap.
   */
  precompose: (clipIds?: string[], name?: string) => string | null;
  /**
   * The inverse: dissolve a comp clip and lay its composition's clips back onto
   * the parent timeline where the clip was playing them.
   *
   * The comp clip's own attributes (its grade, mask, transform, fades, speed)
   * have nowhere to go once there is no single layer carrying them, so they are
   * dropped - the caller is expected to have asked first (`compAttributesLost`).
   */
  decompose: (clipId: string) => void;
  /** Whether decomposing this clip would throw away attributes it carries. */
  compAttributesLost: (clipId: string) => boolean;
  renameComp: (compId: string, name: string) => void;
  setCompColor: (compId: string, color: MarkerColor) => void;
  /** Copy a composition (fresh ids for every track and clip inside it). */
  duplicateComp: (compId: string) => string | null;
  /** Delete a composition and every clip that was playing it. */
  removeComp: (compId: string) => void;
  /** Append a comp clip for this composition, the way the library adds an asset. */
  addCompClip: (compId: string) => void;
  /** Drop a comp clip at a precise instant (and lane), like an asset drop. */
  addCompClipAt: (compId: string, timelineMs: number, targetTrackId?: string) => void;
  /**
   * Navigate to wherever a clip lives and select it - what the breadcrumb, the
   * "used N times" list and a jump from the library all need. Nothing happens
   * when the clip is gone.
   */
  revealClip: (clipId: string) => void;
  setRenamingComp: (compId: string | null) => void;

  addMarkerAtPlayhead: () => void;
  /** Live marker drag - wrap with begin/endGesture. */
  moveMarker: (markerId: string, timeMs: number) => void;
  renameMarker: (markerId: string, label: string) => void;
  removeMarker: (markerId: string) => void;
  setMarkerColor: (markerId: string, color: MarkerColor) => void;
  removeAllMarkers: () => void;
  /** Replace the whole editor content (restore from IndexedDB at boot). */
  hydrate: (project: Project, assets: MediaAsset[]) => void;
  /** Start over: empty project, empty library, empty history. */
  resetProject: () => void;
  setPxPerSec: (v: number) => void;
  /** Vertical zoom: clamped to the track-height bounds and persisted. */
  setTrackHeightPx: (px: number) => void;
  /** Pane resizes: each clamped to its own bounds and persisted. */
  setTrackHeaderWidthPx: (px: number) => void;
  setLibraryWidthPx: (px: number) => void;
  setInspectorWidthPx: (px: number) => void;
  setTimelinePadLeft: (px: number) => void;
  setInspectorOpen: (open: boolean) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setLibraryOpen: (open: boolean) => void;
  setLibraryTab: (tab: LibraryTab) => void;
  setShortcutsOpen: (open: boolean) => void;
  setCurveEditorOpen: (open: boolean) => void;
  setPreferencesOpen: (open: boolean) => void;
  setAboutOpen: (open: boolean) => void;
  /** Open the right-click menu for `target` at viewport coords (x, y). */
  openContextMenu: (x: number, y: number, target: ContextTarget) => void;
  closeContextMenu: () => void;
  /**
   * Ask the user to confirm, resolving true when they accept. Replaces
   * `window.confirm()`: same await-a-boolean shape, but rendered in-app and
   * without blocking the main thread.
   */
  requestConfirm: (options: ConfirmOptions) => Promise<boolean>;
  /** Answer the open confirmation. Closing without a choice means false. */
  resolveConfirm: (ok: boolean) => void;
  /** Open (id) or close (null) a marker's inline label editor. */
  setRenamingMarker: (markerId: string | null) => void;
  setRenamingTrack: (trackId: string | null) => void;
  setPreviewGuides: (mode: PreviewGuides) => void;
  setTrackSettingsTrack: (trackId: string | null) => void;
  /** Show a lane's FX in the inspector (id), or go back to the clip pane (null). */
  setFxTrack: (trackId: string | null) => void;
  setTimeFormat: (format: TimeFormat) => void;
  setRippleAcrossTracks: (on: boolean) => void;
  setPreviewTool: (tool: PreviewTool) => void;
  /** Move/scale the preview camera; the caller clamps via `clampView`. */
  setPreviewView: (view: PreviewView) => void;
  /** Back to the fitted, un-panned frame. */
  resetPreviewView: () => void;
  /** Pick the preview resolution rung; persisted. */
  setPreviewResolution: (mode: PreviewResolutionMode) => void;
  /** Pick the video scope to show (or 'off'); persisted. */
  setScopesMode: (mode: ScopeMode) => void;
  /** Pick the colour behind the preview frame, as `#rrggbb`; persisted. */
  setPreviewBackground: (hex: string) => void;
  /** Set the active project id (the one the persistence layer autosaves). */
  setCurrentProjectId: (id: string) => void;
  /** Replace the project browser's rows. */
  setProjects: (projects: ProjectSummary[]) => void;
  /** Open or close the project browser modal. */
  setProjectLibraryOpen: (open: boolean) => void;
  /** Rename the OPEN project (writes `project.name`, one undo-free save). */
  renameCurrentProject: (name: string) => void;
  /** Set the master monitoring gain (0..1); persisted. */
  setPreviewVolume: (gain: number) => void;
  togglePreviewMuted: () => void;
  setExportOpen: (open: boolean) => void;
  setImporting: (v: boolean) => void;
  setVolumeBalancing: (v: boolean) => void;
  /** Set (or clear, with null) the detailed import status line. */
  setImportStatus: (msg: string | null) => void;
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null, action?: NoticeAction | null) => void;
}

/** A toast's inline button: what it says, and what tapping it does. */
export interface NoticeAction {
  label: string;
  run: () => void;
}
