import type { FontId } from './lib/fonts';

export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:5';

export interface Project {
  id: string;
  /**
   * User-facing project name shown in the project browser. Optional: projects
   * saved before multi-project support have none, and the UI falls back to
   * "Untitled" then.
   */
  name?: string;
  /**
   * Epoch ms of the last save, stamped by the persistence layer (never by the
   * editor). Drives the project browser's "most recent first" order. Optional
   * for the same back-compat reason as `name`.
   */
  updatedAt?: number;
  aspectRatio: AspectRatio;
  fps: number;
  tracks: Track[];
  markers: Marker[];
  /**
   * Colour lookup tables imported into this project (`.cube` files), reusable
   * across every clip. Project-scoped rather than clip-scoped so one imported
   * LUT can grade a whole shoot, and so it travels inside the project: the
   * export worker receives it with `req.project` and a saved `.selfcut` carries
   * it verbatim. Optional because projects saved before LUTs existed have none.
   */
  luts?: Lut[];
  /**
   * Nested compositions ("precomps"): timelines of their own that the main
   * timeline - or another composition - plays back as a single clip, the way
   * After Effects nests a comp inside a comp.
   *
   * Flat list rather than a tree, keyed by id: nesting is expressed by the
   * `CompClip`s that reference a composition, so the same composition can be
   * used twice (or in two different parents) without being copied, and moving
   * one around never has to re-parent anything. `src/model/comp.ts` walks the
   * references and is the only place allowed to answer "what contains what".
   *
   * Optional: projects saved before precompositions existed have none.
   */
  comps?: Composition[];
}

/**
 * A nested composition: its own stack of tracks, played by the parent timeline
 * through a `CompClip`.
 *
 * A composition renders at the PROJECT's output size - it has no dimensions of
 * its own. That is what lets a precomp be dropped into any parent without a fit
 * decision, and it matches the default an editor picks when it precomposes a
 * selection ("move all attributes into the new composition").
 *
 * A composition has no stored duration either: it lasts exactly as long as its
 * content (`compDurationMs`). A comp clip trimmed to the full length follows the
 * composition as it grows; one the user has trimmed keeps its trim.
 */
export interface Composition {
  id: string;
  /** User-facing name, shown in the breadcrumb and on the library card. */
  name: string;
  tracks: Track[];
  /** Cues inside the composition - the parent's markers stay the parent's. */
  markers: Marker[];
  /**
   * Accent colour of the composition's card and of the clips that play it, so a
   * cut room can tell three precomps apart at a glance. Absent = `violet`.
   */
  color?: MarkerColor;
}

/**
 * A colour lookup table parsed from a `.cube` file. 1D `.cube` LUTs are expanded
 * to the 3D form on import, so every LUT here is a full 3D table and the renderer
 * has a single sampling path.
 */
export interface Lut {
  id: string;
  /** Display name — the source filename with its extension stripped. */
  name: string;
  /** Cube edge length N: the table holds N×N×N entries. Typically 17, 32, 33 or 64. */
  size: number;
  /**
   * Flat RGB triplets, N³×3 floats in 0..1, red varying fastest (the `.cube`
   * convention): the entry for grid point (r, g, b) starts at (r + g*N + b*N*N)*3.
   */
  data: number[];
}

/** A row in the project browser: enough to list a project without loading it. */
export interface ProjectSummary {
  id: string;
  name?: string;
  updatedAt?: number;
}

/**
 * Marker colours, the way every NLE lets a cut room sort its cues (notes for
 * the client, music hits, b-roll wanted…). `cyan` is the default and is what a
 * marker without a colour renders as.
 */
export type MarkerColor = 'cyan' | 'red' | 'amber' | 'green' | 'violet' | 'pink';

/** A named point on the timeline (cue). */
export interface Marker {
  id: string;
  timeMs: number;
  /** Empty label: the marker shows its number only. */
  label: string;
  /** Absent on markers saved before colours existed: renders as `cyan`. */
  color?: MarkerColor;
}

/**
 * Timeline selection - the Vegas "yellow corners". Drives loop playback and
 * can restrict an export to that span. Session state, not project data.
 */
export interface LoopRegion {
  startMs: number;
  endMs: number;
}

export interface Track {
  id: string;
  kind: 'video' | 'audio';
  clips: Clip[];
  /**
   * User-given name ("VO", "Music", "B-roll"). Absent: the header shows the
   * positional "V1" / "A2" every NLE falls back to.
   */
  name?: string;
  muted?: boolean;
  hidden?: boolean;
  /**
   * Solo: while any track of a kind is soloed, only the soloed tracks of that
   * kind play (audio) or show (video). A monitoring state like mute and hide,
   * and like them saved with the project, so a cut reopens the way it was
   * being listened to. Resolved by `isTrackAudible` / `isTrackVisible`, never
   * read raw by the mix or the compositor.
   */
  solo?: boolean;
  /**
   * Locked tracks still play and export; their clips just cannot be selected,
   * so nothing can move, trim or delete them. Enforced in the selection slice
   * rather than in each operation: every edit acts on the selection, so making
   * a clip unselectable makes it uneditable everywhere at once.
   */
  locked?: boolean;
  /** Track gain applied on top of each clip's volume (0..MAX_GAIN, default 1). */
  volume?: number;
  /** Video only: opacity multiplier for every clip on the track (0..1, default 1). */
  opacity?: number;
  /**
   * Video only: a colour grade over the WHOLE lane, applied once the track's
   * clips have been composited together and before the result is laid over the
   * tracks below — the Vegas "track FX" slot, and what an adjustment layer does
   * in the editors that have one.
   *
   * Same shape as a clip's grade so the WebGL pass, the LUT and the curves are
   * literally the same code, but every channel here is a CONSTANT: a track has
   * no local time to keyframe against (its clips each have their own), and a
   * lane-wide look that drifts is a clip grade wearing the wrong hat. Readers
   * sample it at local time 0 (`resolveTrackColor`).
   *
   * Graded after compositing rather than per clip: that is what makes a cut of
   * twelve shots read as one graded lane instead of twelve grades that happen
   * to match, and it is the only version that survives a crossfade — the two
   * clips dissolve first, then the grade sees the dissolved picture once.
   */
  color?: ClipColor;
  /**
   * Audio effects on the track bus: they process the SUM of the lane's clips,
   * after each clip's own gain, pan and effect chain and before the track meter.
   * One compressor across a whole dialogue lane is the point - the same effect
   * dropped on each clip would pump against itself at every cut.
   */
  audioFx?: AudioFx[];
}

/**
 * One audio track carried by a source file. A video can multiplex several
 * (VO + dub, commentary, discrete channels); each becomes its own audio clip on
 * import. The `index` is the track's position among ALL audio tracks of the file
 * (as returned by mediabunny's getAudioTracks), so it stays stable across
 * sessions and is what a clip references to pick its source track.
 */
export interface AudioTrackInfo {
  index: number;
  /** ISO 639-2/T language code ('und' if unknown), when the container provides one. */
  language?: string;
  /** Container-provided track name, when present. */
  label?: string;
  /** Channel count of the source track (≥ 1). */
  channels: number;
  /**
   * Sample rate of the source track, in Hz, when the container states one.
   * Read at probe time and kept for one reason: with the channel count and the
   * duration it says exactly how large the decoded buffer will be, which is
   * what the memory guard needs BEFORE decoding (see `media/audioMemory.ts`).
   */
  sampleRate?: number;
  /** Normalized peaks (0..1) over the whole duration, for this track's waveform. */
  peaks?: number[];
  /** Container codec string ('eac3', 'ac-3'…), kept to name the codec in the UI. */
  codec?: string;
  /**
   * WebCodecs cannot decode this track in any browser (E-AC-3, AC-3, DTS…). It
   * is listed anyway so the UI can offer to transcode it on demand. This is a
   * property of the file, not a state: it stays true even once transcoded.
   */
  undecodable?: true;
  /**
   * Runtime only: an on-demand transcode has produced a buffer for this
   * undecodable track, so it plays for the rest of the session. Never restored
   * from persistence - the decoded PCM lives in memory only, like every other
   * track's buffer, so a reloaded project must transcode again.
   */
  transcoded?: boolean;
}

/**
 * One subtitle track embedded in a source file (an episode MKV routinely carries
 * several: full, forced, SDH, one per language).
 *
 * Detected by reading the container header, never by decoding: the entry exists
 * so the UI can offer the track, and the cues are only extracted once the user
 * picks one. `index` is the position among the file's SUBTITLE tracks, which is
 * what ffmpeg's `0:s:<n>` selects.
 */
export interface SubtitleTrackInfo {
  index: number;
  /** Language code the container states ('und' filtered out), when it states one. */
  language?: string;
  /** Container-provided track name ("Forced", "SDH"…), when present. */
  label?: string;
  /** Container codec id ('S_TEXT/UTF8', 'tx3g'…), kept to name the format in the UI. */
  codec?: string;
  /**
   * The track holds pictures, not text (PGS and VobSub, i.e. most disc rips).
   * It is listed anyway - the user should learn the subtitles exist and why they
   * cannot come in - but it can never become caption clips without OCR.
   */
  bitmap?: true;
  /** The container marks this track as the one to show by default. */
  default?: true;
  /** The container marks this track as forced (signs and foreign dialogue only). */
  forced?: true;
}

/**
 * Whether a track can actually be heard right now: natively decodable, or an
 * undecodable one the user has already transcoded this session. The mix, the
 * export and the timeline all gate on this so they never disagree.
 */
export function isTrackPlayable(track: AudioTrackInfo): boolean {
  return !track.undecodable || track.transcoded === true;
}

export interface MediaAsset {
  id: string;
  file: File;
  /**
   * 'image' is a still (photo, logo, SVG…): no intrinsic duration, its clips
   * can be stretched freely on the timeline and always show the same frame.
   */
  kind: 'video' | 'audio' | 'image';
  /**
   * For a still image this is only the DEFAULT clip length (a still has no
   * intrinsic duration) - trimming an image clip is never bounded by it.
   */
  durationMs: number;
  width?: number;
  height?: number;
  /**
   * Average source frame rate (video only), measured at import. Drives the
   * adaptive export frame rate so a 30 fps project exports at 30, not an
   * up-sampled 60. Undefined when unknown (audio, or an old persisted asset).
   */
  fps?: number;
  /** Whether the asset has at least one decodable audio track (== audioTracks.length > 0). */
  hasAudio: boolean;
  /**
   * Every decodable audio track of the source, in file order. Empty for a
   * silent video. A pure-audio asset has exactly one entry.
   */
  audioTracks: AudioTrackInfo[];
  /**
   * Subtitle tracks the container carries, in file order. Optional because it is
   * absent from assets persisted before embedded subtitles were supported, and
   * empty for the overwhelming majority of sources.
   */
  subtitleTracks?: SubtitleTrackInfo[];
  /** Thumbnails (data URLs) spread across the duration, used to paint video clips. */
  thumbnails: string[];
  /**
   * Set on restore when the persisted File can no longer be read (the on-disk
   * file was moved, renamed or deleted between sessions). A disconnected asset
   * keeps its metadata and thumbnails so the timeline still renders, but its
   * frames/audio decode to nothing until the user reconnects the source file.
   */
  disconnected?: boolean;
  /**
   * When `file` was produced by remuxing an unreadable container
   * (media/remuxContainer.ts), the identity of the ORIGINAL file the user
   * picked - which is no longer `file`, since that is now the Matroska we wrote.
   * Import dedup matches a re-picked source against this too, so re-importing the
   * same file lands back on this asset instead of remuxing it again into a second
   * card. Absent for the overwhelming majority of assets, whose `file` IS what
   * the user picked.
   */
  originalSource?: { name: string; size: number; lastModified: number };
}

export interface ClipTransform {
  /** Source crop, normalized 0..1 (x, y = top-left corner). */
  crop: { x: number; y: number; w: number; h: number };
  /** Center position of the clip in the output, normalized 0..1 (0.5 = centered). */
  x: number;
  y: number;
  /** Scale multiplier applied after the "contain" fit. */
  scale: number;
  /**
   * Non-uniform stretch, applied per axis ON TOP of `scale` — the only way to
   * change a clip's on-screen aspect ratio, e.g. filling a 16:9 frame with 4:3
   * footage without cropping it. 1 = the source ratio is preserved.
   *
   * Kept apart from `scale` rather than replacing it with an (sx, sy) pair: the
   * uniform scale is the one users reach for constantly, it carries all the snap
   * magnetism (fit / cover / 1:1), and folding the two together would make every
   * uniform resize write two coupled values that then drift apart under
   * keyframing. Optional for the same reason as `rotation`: projects saved
   * before stretch existed have no such field, so readers must treat
   * `undefined` as 1.
   */
  scaleX?: number;
  scaleY?: number;
  /**
   * Clockwise rotation in degrees around the clip's center. Optional: projects
   * saved before rotation existed have no such field, so every reader must
   * treat `undefined` as 0 rather than assume the key is there.
   */
  rotation?: number;
}

/**
 * Easing of the segment LEAVING a keyframe toward the next one. `hold` steps (no
 * interpolation until the next key); the rest are smooth. `inOut` is the
 * flow-first default that makes CapCut-style motion feel good. The math lives in
 * `src/model/animation.ts`.
 */
export type EaseId = 'hold' | 'linear' | 'in' | 'out' | 'inOut';

export interface Keyframe {
  /** Clip-local timeline ms (0 = clip start), the same reference as fades/zoom. Kept sorted by `t`. */
  t: number;
  value: number;
  /** Easing of the segment from this keyframe to the next. Undefined = `inOut`. */
  ease?: EaseId;
  /**
   * Custom cubic-Bézier control points `[x1, y1, x2, y2]` (implicit endpoints
   * (0,0)/(1,1)) — the desktop graph editor's per-segment curve. Overrides
   * `ease` when present.
   */
  bezier?: [number, number, number, number];
}

/**
 * An animatable property: a constant value (the common case, costs nothing), or
 * a sorted non-empty keyframe list sampled over clip-local time.
 */
export type Channel = number | Keyframe[];

/** A clip property that can be keyframed. Extended as effects gain channels. */
export type AnimatableProp = 'x' | 'y' | 'scale' | 'scaleX' | 'scaleY' | 'rotation' | 'opacity';

/** A colour grading parameter. Every one of them is a keyframable `Channel`. */
export type ColorProp =
  | 'brightness'
  | 'contrast'
  | 'saturation'
  | 'temperature'
  | 'tint'
  | 'vignette'
  | 'blur'
  | 'sharpen'
  | 'motionBlur';

/**
 * Any property a keyframe can sit on. The two unions do not overlap, so a flat
 * union addresses both families with no discriminant to carry around - which is
 * the whole reason the accessors in `src/model/keyframeTarget.ts` can be plain
 * functions rather than a tagged-target scheme.
 */
export type KeyframeProp = AnimatableProp | ColorProp;

/**
 * Keyframed overrides for a clip's animatable properties, keyed by property. A
 * property present here (with keyframes) is authoritative over its static
 * counterpart in `transform`; absent means the static value is used. Stored
 * apart from `transform` so the compositor's static-value read sites stay
 * numbers and only the render/hit-test paths sample over time.
 */
export type ClipAnimation = Partial<Record<AnimatableProp, Keyframe[]>>;

/**
 * Identity of a single keyframe across the project — what a box-select on the
 * timeline's property lanes collects. A `Keyframe` carries no id of its own, so
 * it is named by where it sits; `t` is part of that identity, which means every
 * retime has to rewrite the selection with the new times (see `moveKeyframes`).
 */
export interface KeyframeRef {
  clipId: string;
  /**
   * Either family: a transform prop kept in `animation`, or a colour param kept
   * as a `Channel` in `color`. `src/model/keyframeTarget.ts` resolves which.
   */
  prop: KeyframeProp;
  /** Clip-local ms, matching `Keyframe.t`. */
  t: number;
}

/**
 * A named audio effect a clip can carry. All are native Web Audio nodes, so they
 * cost nothing to bundle and render identically in the preview
 * (`AudioContext`) and the export (`OfflineAudioContext`):
 * - `leveler`   — `DynamicsCompressor` + makeup, evens out an uneven voice-over.
 * - `voice`     — high-pass (rumble) + a presence peak, clarity for talking head.
 * - `bass`      — low-shelf boost, warmth.
 * - `reverb`    — `Convolver` on a synthesized tail, adds space (wet mix).
 * - `echo`      — `Delay` with feedback, a repeating slap (wet mix).
 */
export type AudioFxType = 'leveler' | 'voice' | 'bass' | 'reverb' | 'echo';

export interface AudioFx {
  type: AudioFxType;
  /** Effect intensity, 0..1. */
  amount: number;
}

/**
 * Colour grading applied to a clip before compositing, run as an isolated WebGL
 * pass (`src/preview/colorPass.ts`). Every field is an animatable `Channel`
 * (keyframable), defaults to the identity (0), and is optional so a project
 * saved before a field existed still loads. `vignette` and `sharpen` are 0..1;
 * the rest are roughly -1..1.
 */
export interface ClipColor {
  brightness?: Channel;
  contrast?: Channel;
  saturation?: Channel;
  /** White balance, warm (+) to cool (-). */
  temperature?: Channel;
  /** Green (-) to magenta (+) tint. */
  tint?: Channel;
  vignette?: Channel;
  /** Gaussian blur, 0..1 (fraction of the output height), applied when compositing. */
  blur?: Channel;
  /**
   * Sharpening, 0..1: a picture-wide grade like the fields above, applied to the
   * whole clip in the WebGL pass (an unsharp mask - the frame minus its own
   * one-pixel blur, added back on top of itself). Nothing to do with `mask`. The
   * counterpart of `blur` and not its inverse: it raises the local contrast a
   * lens already resolved, it does not recover detail a `blur` threw away.
   */
  sharpen?: Channel;
  /**
   * Motion blur, as the share of a frame interval the shutter would have stayed
   * open: 0.5 is a camera's usual 180° shutter, 1 a shutter that never closes,
   * and up to 2 for effect. Rebuilt from the movement between the frames of the
   * footage (`src/preview/motionBlur.ts`), so it exists on video clips only: a
   * still has no movement to read, and a lane has no frames of its own.
   */
  motionBlur?: Channel;
  /**
   * Per-channel tone curves, applied in the WebGL pass AFTER the numeric
   * adjustments above. Absent/identity = the frame passes through. Not
   * keyframable in v1 (like `lut`), so it is a plain value, not a `Channel`.
   */
  curves?: ClipCurves;
  /**
   * Chroma key (green screen): the WebGL pass turns pixels close to `color`
   * transparent, so lower tracks show through. `similarity` widens the keyed
   * hue range, `smoothness` softens the matte edge, `spill` suppresses the green
   * fringe left on the subject. Absent = no keying. Not keyframable in v1.
   */
  chromaKey?: {
    /** The colour to key out, as a hex string (green screens default to #00ff00). */
    color: string;
    similarity: number;
    smoothness: number;
    spill: number;
  };
  /**
   * A colour lookup table applied BEFORE the numeric adjustments above — the
   * technical LOG→Rec.709 conversion or a creative grade goes first, then the
   * sliders tune the result. `id` references an entry in `Project.luts`;
   * `intensity` (0..1) mixes the LUT against the ungraded frame (1 = full LUT).
   * A missing `id` (LUT since removed) renders as no LUT. Not keyframable.
   */
  lut?: { id: string; intensity: number };
}

/**
 * A shape mask on a clip: only the pixels inside the shape are kept (or outside,
 * when `invert`). Defined in OUTPUT-frame coordinates — a fixed window on the
 * composition, not on the source — which is what split-screen and reveal masks
 * want. Centre and size are fractions of the frame; `feather` softens the edge.
 */
export interface ClipMask {
  /** `rect`/`ellipse` use the box below; `path` uses the bezier `path` instead. */
  shape: 'rect' | 'ellipse' | 'path';
  /** Centre of the mask, as a fraction of the output frame (0.5 = centred). */
  x: number;
  y: number;
  /** Size of the mask, as a fraction of the output frame. */
  w: number;
  h: number;
  /**
   * The pen-tool shape: closed bezier path, points in draw order, coordinates as
   * fractions of the output frame. Present only when `shape === 'path'`. A point
   * with no handles is a corner; handles curve the segments around it.
   */
  path?: BezierPoint[];
  /** Edge softness as a fraction of the output height (0 = hard edge). */
  feather: number;
  /** Keep the OUTSIDE of the shape instead of the inside. */
  invert?: boolean;
  /**
   * Keyframable transform applied to the whole mask over clip-local time — the
   * output of motion tracking, or of manual keyframing. It moves the drawn shape
   * without redrawing it: `tx`/`ty` translate (fraction of the frame), `scale`
   * multiplies and `rotation` (degrees) turns it around the shape's centre.
   * Absent / identity = a still mask. Separate from the base geometry so a
   * tracker can write motion without touching the shape the user drew.
   */
  motion?: MaskMotion;
}

/**
 * A bezier anchor on a pen-tool mask path. `x`/`y` is the anchor; `in`/`out` are
 * the incoming/outgoing tangent control points (absolute, same 0..1 frame space).
 * A missing handle means that side of the anchor is a straight corner.
 */
export interface BezierPoint {
  x: number;
  y: number;
  in?: { x: number; y: number };
  out?: { x: number; y: number };
}

/** Keyframable channels of a mask's animated transform. See `ClipMask.motion`. */
export interface MaskMotion {
  /** Horizontal offset, as a fraction of the output width. Default 0. */
  tx?: Channel;
  /** Vertical offset, as a fraction of the output height. Default 0. */
  ty?: Channel;
  /** Uniform scale around the shape centre. Default 1. */
  scale?: Channel;
  /** Rotation around the shape centre, in degrees. Default 0. */
  rotation?: Channel;
}

/** A property of a mask's animated motion — the keyframable transform channels. */
export type MaskMotionProp = 'tx' | 'ty' | 'scale' | 'rotation';

/**
 * How a redaction hides what it covers.
 *
 *  - `blur`     — a gaussian, the discreet one: the shape of what is under it
 *                 survives, the detail does not.
 *  - `pixelate` — a mosaic, the unambiguous one: it reads as "deliberately
 *                 hidden" at a glance, and coarse cells cannot be undone the
 *                 way a gaussian can be sharpened back.
 */
export type RedactionMode = 'blur' | 'pixelate';

/**
 * A region of the clip's picture that is obscured in place — the face, the
 * licence plate, the name on the screen behind the subject.
 *
 * Structurally a `ClipMask`, so every mask helper (bounds, dirty rect, bezier
 * tracing, motion sampling, the motion tracker) takes one unchanged: a redaction
 * is a shape on the output frame that happens to blur what it covers instead of
 * cutting the clip out around it. `invert` flips the sense — obscure everything
 * EXCEPT the shape, which is how you blur a background and keep the subject.
 *
 * A clip holds a list of them: one picture routinely has several things to hide,
 * and each one moves on its own, so each carries its own shape and `motion`.
 */
export interface ClipRedaction extends ClipMask {
  /** Stable across edits — the inspector list and the preview overlay key on it. */
  id: string;
  mode: RedactionMode;
  /**
   * Strength, 0..1. Scaled against the region's own short side rather than the
   * frame, so a small region gets a proportionate blur radius / mosaic cell and
   * the setting means the same thing on a face as on a whole wall.
   */
  amount: number;
  /** Muted without being deleted, to compare with and without. Default on. */
  disabled?: boolean;
}

/**
 * A grade that applies only inside a shape — the clip's own adjustments, on a
 * mask.
 *
 * The premise every editor works from: an effect is either on the whole picture
 * or on a region of it, and which one it is should not change what the effect
 * can do. So this carries a full `ClipColor`, the same one `clip.color` carries,
 * keyframable channel for keyframable channel. Darkening a sky, warming a face,
 * sharpening the subject and leaving the background alone are all the same
 * feature as the global grade, pointed at less of the frame.
 *
 * Structurally a `ClipMask`, like `ClipRedaction`, so the shape tools, the
 * feather, the pen path and the motion tracker are the ones already built: a
 * region follows what it covers because it is the same tracked shape.
 *
 * A clip holds a list of them, applied in order over the graded picture, each
 * one over the result of the last — a warm region and a darkened region that
 * overlap read as both, which is what stacking them says.
 */
export interface ClipLocalAdjust extends ClipMask {
  /** Stable across edits — the inspector list and the preview overlay key on it. */
  id: string;
  /**
   * The grade inside the shape. Applied ON TOP of the clip's own `color`, over
   * the already-graded picture, so a region says what it changes rather than
   * restating the whole grade. `vignette` is left out of the applied set: it is
   * measured from the frame's centre and would draw the frame's corners inside
   * the region.
   */
  color: ClipColor;
  /** Muted without being deleted, to compare with and without. Default on. */
  disabled?: boolean;
}

/** A control point of a tone curve, normalized 0..1 (x = input, y = output). */
export interface CurvePoint {
  x: number;
  y: number;
}

/**
 * Per-channel tone curves. Each channel is a list of control points (sorted by
 * x) mapping input to output in 0..1; absent — or a plain [(0,0),(1,1)] ramp —
 * is the identity. `master` maps all three channels, `r`/`g`/`b` one each; the
 * pass applies the per-channel curves first, then the master. The maths and the
 * GPU texture live in `src/model/curves.ts`.
 */
export interface ClipCurves {
  master?: CurvePoint[];
  r?: CurvePoint[];
  g?: CurvePoint[];
  b?: CurvePoint[];
}

/**
 * How a clip enters over its overlap with the previous clip on the track (the
 * Vegas-style crossfade window). `dissolve` (the default when unset) is the
 * classic cross-dissolve; `dipBlack`/`dipWhite` dip through a colour; the slides
 * push the incoming frame in from an edge; `wipe` reveals it left to right;
 * `zoom` scales it up as it fades in. Rendered in `drawClip` over the overlap,
 * so it has no effect on a clip with no incoming overlap.
 */
export type TransitionType =
  | 'dissolve'
  | 'dipBlack'
  | 'dipWhite'
  | 'slideLeft'
  | 'slideRight'
  | 'slideUp'
  | 'slideDown'
  | 'wipe'
  | 'zoom';

/** Horizontal alignment of a text clip's lines inside its wrap box. */
export type TextAlign = 'left' | 'center' | 'right';

/** Content of a generated text clip (no backing media asset). */
export interface ClipText {
  content: string;
  /** CSS color of the glyphs. */
  color: string;
  /** Font size as a fraction of the output height (0.08 ≈ lower-third title). */
  sizeFrac: number;
  /** Face the glyphs render in. Undefined = the default (see `DEFAULT_FONT_ID`). */
  font?: FontId;
  /** Undefined = centered, the caption default. */
  align?: TextAlign;
  /**
   * Width of the wrap box as a fraction of the output width, centered on
   * `transform.x`: lines longer than this break on word boundaries, and `align`
   * positions them against its edges. Undefined = `DEFAULT_TEXT_WIDTH_FRAC`.
   */
  widthFrac?: number;
  bold?: boolean;
  /** Thick dark stroke behind the glyphs — keeps captions readable over footage. */
  outline?: boolean;
  /** Rounded dark panel behind each line (caption pill). */
  background?: boolean;
}

/** A generated full-frame colour or two-colour gradient. */
export interface ClipSolid {
  /** A single fill, or a linear gradient between the two colours. */
  kind: 'color' | 'gradient';
  color: string;
  color2?: string;
  /** Direction of a gradient, in degrees (0 = left to right). */
  angle?: number;
}

/**
 * A drawn primitive (rectangle, ellipse, N-sided polygon).
 *
 * Only the *size* lives here, as a fraction of the output frame. The centre and
 * the scale come from the clip's `transform`, exactly like a text clip - so
 * dragging a shape in the preview, scaling it with the corner handles and the
 * inspector's Transform section all work with no shape-specific code.
 */
export interface ClipShape {
  kind: 'rect' | 'ellipse' | 'polygon';
  /** Size as a fraction of the output frame, before `transform.scale`. */
  w: number;
  h: number;
  fill: string;
  stroke?: string;
  /** Stroke width as a fraction of the output height; 0 = no stroke. */
  strokeWidth: number;
  /** Corner radius as a fraction of the shorter side, 0..0.5 (rect only). */
  radius: number;
  /** Side count, 3..12 (polygon only). */
  sides: number;
}

/** Fields shared by every clip, whatever it renders. */
interface BaseClip {
  id: string;
  /** Empty string for generated clips (text/solid) that have no media asset. */
  assetId: string;
  trackId: string;
  timelineStartMs: number;
  sourceInMs: number;
  sourceOutMs: number;
  /** 1 = normal, <1 = slow motion, >1 = sped up. */
  speed: number;
  /**
   * Velocity ramp: the clip's speed as a curve instead of a constant. Undefined
   * = the clip runs at the flat `speed` above, which is the untouched path.
   *
   * Two things differ from every other keyframe list in this file, and both are
   * deliberate (see `src/model/velocity.ts`): `t` is SOURCE ms from
   * `sourceInMs` rather than clip-local timeline ms, because the ramp decides
   * the timeline duration and a key expressed in it would be circular; and
   * `value` is a multiplier OF `speed`, so the scalar control keeps its meaning
   * and rescales the ramp rather than replacing it.
   */
  velocity?: Keyframe[];
  /**
   * Freeze the clip's timeline duration under a ramp (the Vegas behaviour)
   * instead of letting it stretch. Undefined/false = elastic: the whole source
   * window plays and the clip changes length. Locked, source the ramp never
   * reaches goes unplayed, and the timeline draws it as hatching so the loss is
   * visible rather than silent.
   */
  velocityLocked?: boolean;
  /**
   * How frames are sampled when the clip plays slower than its source was shot
   * (rate < 1), where there are fewer distinct source frames than output frames
   * to fill. `smooth` (the default) blends the two frames either side of the
   * wanted instant, which is what stops slow motion from juddering; `sharp`
   * holds the nearest frame, for footage that blending ruins — titles,
   * screen captures, graphics, or a stop-motion look that is the point.
   *
   * Only consulted below unity: at 1× and above the source is played at or past
   * its native cadence and there is nothing to invent.
   */
  frameBlend?: 'smooth' | 'sharp';
  /** Linear gain, 1 = unity. 0 (silence) .. MAX_GAIN (+12 dB). */
  volume: number;
  fadeInMs: number;
  fadeOutMs: number;
  /** Stereo balance, -1 (left) .. 1 (right). Default 0. */
  pan?: number;
  /** Downmix the clip's audio to mono. */
  mono?: boolean;
  /**
   * Audio effects applied to this clip, in chain order. Native Web Audio nodes
   * inserted into the per-clip mix chain, so they render the same in preview and
   * export. Undefined/empty = dry.
   */
  audioFx?: AudioFx[];
  /**
   * Link group: every clip sharing one `linkId` moves, trims, splits and
   * deletes together. A group is generic and holds any number of clips on video
   * and audio tracks, with no master side - an import puts the video clip and
   * one clip per extracted audio stream in the same group, and clips can be
   * added to an existing group later. When a group holds at least one clip on
   * an audio track, that clip carries the sound and the video side stays silent
   * in the mix (see `delegatedLinkIds`). Undefined = not linked.
   */
  linkId?: string;
  /**
   * Which audio track of `assetId` this clip plays, as an `AudioTrackInfo.index`.
   * Undefined = the source's primary audio track (the historical single-track
   * behaviour). Set on the audio clips that import splits off a multi-track
   * video so each one carries a different source track.
   */
  audioTrackIndex?: number;
  transform?: ClipTransform;
  /** Colour grading (WebGL pass). Undefined/identity = the clip is drawn as-is. */
  color?: ClipColor;
  /**
   * Shape mask (rect/ellipse) applied when compositing: keeps only the pixels
   * inside the shape (or outside, when inverted), with an optional soft edge.
   * Undefined = the whole clip shows.
   */
  mask?: ClipMask;
  /**
   * Regions of this clip's picture obscured in place (blur or mosaic), applied
   * to the clip alone before it is composited — so what is behind it is never
   * touched, and a redaction over a semi-transparent clip stays as transparent
   * as the clip. Undefined/empty = nothing hidden.
   */
  redactions?: ClipRedaction[];
  /**
   * Grades confined to a shape — the same adjustments as `color`, on a mask, one
   * entry per region. Applied over the clip's own grade and before any
   * redaction, so hiding a face still wins over a grade that lands on it.
   * Undefined/empty = the grade is the whole picture's.
   */
  localAdjusts?: ClipLocalAdjust[];
  /**
   * How this clip enters over its overlap with the previous clip. Undefined =
   * `dissolve` (the historical cross-dissolve). Only takes effect where an
   * overlap exists.
   */
  transition?: TransitionType;
  /**
   * Keyframed overrides for animatable properties. Undefined = the clip is fully
   * static and reads its transform values directly. A property listed here (with
   * keyframes) animates and overrides the matching static value; `opacity` has no
   * static counterpart and defaults to 1 when absent.
   */
  animation?: ClipAnimation;
  /**
   * Animated zoom (Ken Burns): scale multiplier reached at the END of the
   * clip, interpolated linearly from 1 at the start. 1/undefined = static.
   */
  zoomEnd?: number;
}

/** A clip backed by an imported media asset (video or audio). */
export interface MediaClip extends BaseClip {
  kind: 'media';
}

/** A generated clip that renders text instead of media. */
export interface TextClip extends BaseClip {
  kind: 'text';
  text: ClipText;
}

/** A generated clip that renders a full-frame colour or gradient. */
export interface SolidClip extends BaseClip {
  kind: 'solid';
  solid: ClipSolid;
}

/** A generated clip that renders a drawn primitive. */
export interface ShapeClip extends BaseClip {
  kind: 'shape';
  shape: ClipShape;
}

/**
 * A clip that plays a nested composition instead of a media asset.
 *
 * It is a clip like any other: it trims, moves, ramps, grades, masks and
 * keyframes exactly as footage does, because what it hands the compositor is a
 * finished picture. `sourceInMs`/`sourceOutMs` are a window into the
 * composition's OWN timeline, and `speed` maps parent time to composition time -
 * so slowing a precomp slows everything inside it, transitions included.
 */
export interface CompClip extends BaseClip {
  kind: 'comp';
  /** The `Composition.id` this clip plays. Never its own ancestor (see `wouldNest`). */
  compId: string;
}

/**
 * Discriminated on `kind`: `text` exists only on a TextClip, `solid` only on a
 * SolidClip and `shape` only on a ShapeClip, so a narrowed clip needs no
 * non-null assertion to read them.
 *
 * The model math (durations, fades, crossfades, output geometry) lives in
 * `src/model/` — this module is types only.
 */
export type Clip = MediaClip | TextClip | SolidClip | ShapeClip | CompClip;
