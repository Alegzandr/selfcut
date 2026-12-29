import { BezierPoint, Clip, ClipLocalAdjust, ClipMask, ClipRedaction, ClipShape, ClipText, CompClip, ShapeClip, SolidClip, TextClip, Track, TransitionType } from '../types';
import {
  DEFAULT_TEXT_WIDTH_FRAC,
  DEFAULT_TRANSFORM,
  clipEndMs,
  clipEnvelopeGainAt,
  clipRotationAt,
  clipZoomAt,
  activeLocalAdjusts,
  isTextClip,
  resolveBlur,
  resolveColor,
  resolveLocalAdjustColor,
  resolveMaskMotion,
  type ResolvedMaskMotion,
  resolveOpacity,
  resolveTrackBlur,
  resolveTrackColor,
  resolveTransform,
  trackCrossfades,
  trackHasPictureFx,
  compTimeAt,
  isCompClip,
  isTrackVisible,
  MAX_COMP_DEPTH,
} from '../model';
import { gradeFrame } from './colorPass';
import { drawBlurred } from './blur';
import { fontStack } from '../lib/fonts';
import type { DrawableFrame } from '../media/stillImage';
import { count, endSpan, span } from '../perf/probe';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface DestRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * Rotate the canvas around a point, for the duration of `paint`.
 *
 * Applied around the clip's own centre so a rotation never drifts the clip -
 * the transform's x/y keep meaning "where the centre is", which is what the
 * drag gesture and the inspector both edit. A zero angle takes no save/restore
 * at all: the overwhelmingly common case must not pay for the feature.
 */
function withRotation(ctx: Ctx2D, deg: number, cx: number, cy: number, paint: () => void): void {
  if (!deg) {
    paint();
    return;
  }
  ctx.save();
  applyRotation(ctx, deg, cx, cy);
  paint();
  ctx.restore();
}

/**
 * Rotate the canvas around a point, leaving the restore to the caller - for the
 * draw paths that already sit inside their own save/restore pair.
 */
function applyRotation(ctx: Ctx2D, deg: number, cx: number, cy: number): void {
  if (!deg) return;
  ctx.translate(cx, cy);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.translate(-cx, -cy);
}

/** Rotation of a clip in degrees, tolerating transforms saved before it existed. */
export function clipRotation(clip: Clip): number {
  return clip.transform?.rotation ?? 0;
}

/**
 * Map a point in output coordinates into a clip's UN-rotated frame, so a plain
 * axis-aligned rect test still answers "is the pointer on this clip".
 */
export function unrotatePoint(
  px: number,
  py: number,
  deg: number,
  cx: number,
  cy: number,
): { x: number; y: number } {
  if (!deg) return { x: px, y: py };
  const a = (-deg * Math.PI) / 180;
  const dx = px - cx;
  const dy = py - cy;
  return { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a) };
}

/**
 * Destination rectangle of a clip in the output, from the source dimensions
 * and the clip transform (crop → "contain" fit → user scale → per-axis
 * stretch, centered on x/y).
 * Shared by drawing, preview hit-testing and the selection overlay.
 * `timelineMs` applies the animated zoom (Ken Burns); omit for the static rect.
 */
export function clipDestRect(
  clip: Clip,
  srcW: number,
  srcH: number,
  outW: number,
  outH: number,
  timelineMs?: number,
): DestRect {
  const rt = resolveTransform(clip, timelineMs ?? clip.timelineStartMs);
  const zoom = timelineMs !== undefined ? clipZoomAt(clip, timelineMs) : 1;
  const cropW = Math.max(1, rt.crop.w * srcW);
  const cropH = Math.max(1, rt.crop.h * srcH);
  const fit = Math.min(outW / cropW, outH / cropH) * rt.scale * zoom;
  // The per-axis stretch multiplies the fitted size, so it is the last thing
  // applied and the only thing that can make the drawn rect differ in ratio
  // from the source. At 1/1 (the default, and every project saved before this
  // existed) the expression is exactly the uniform fit it used to be.
  const dw = cropW * fit * rt.scaleX;
  const dh = cropH * fit * rt.scaleY;
  return { dx: rt.x * outW - dw / 2, dy: rt.y * outH - dh / 2, dw, dh };
}

/**
 * Draw a clip's video sample onto the output canvas, applying crop, position,
 * scale and fade opacity. Shared by preview and export.
 *
 * `alphaMul` is the track opacity; `xfadeInMs` is the overlap with the
 * previous clip on the track. Only the ramp-IN is applied visually: the
 * incoming clip composites over the outgoing one with rising alpha, which
 * gives a true cross-dissolve without the mid-fade dip to black that two
 * symmetrical alpha ramps would produce.
 */
export function drawClipSample(
  ctx: Ctx2D,
  sample: DrawableFrame,
  clip: Clip,
  outW: number,
  outH: number,
  timelineMs: number,
  alphaMul = 1,
  xfadeInMs = 0,
): void {
  const alpha = clipEnvelopeGainAt(clip, timelineMs, xfadeInMs, 0) * alphaMul * resolveOpacity(clip, timelineMs);
  if (alpha <= 0) return;

  const t = clip.transform ?? DEFAULT_TRANSFORM;
  const sw = sample.displayWidth;
  const sh = sample.displayHeight;
  const sx = t.crop.x * sw;
  const sy = t.crop.y * sh;
  const cropW = Math.max(1, t.crop.w * sw);
  const cropH = Math.max(1, t.crop.h * sh);
  const { dx, dy, dw, dh } = clipDestRect(clip, sw, sh, outW, outH, timelineMs);

  // Colour grade runs as an isolated WebGL pass that returns a canvas drawn in
  // the frame's place; a null grade (no adjustment or no WebGL) draws the frame
  // directly, so the ungraded path is untouched.
  const color = resolveColor(clip, timelineMs);
  let graded: CanvasImageSource | null = null;
  if (color) {
    const started = span();
    graded = gradeFrame(sample, sw, sh, color, renderedFrameScale.get(sample) ?? 1);
    endSpan('grade', started);
    if (graded) count('gradedClips');
  }
  // Blur is the browser's own gaussian via the 2D filter. Its cost is measured
  // (`blur` channel) rather than assumed: it is the one effect whose price is
  // set by the browser's filter implementation and not by anything here.
  const blurPx = resolveBlur(clip, timelineMs) * outH * 0.06;

  // Resampling quality is only worth paying for when the draw actually
  // resamples. A 1:1 blit - the common case for a full-frame clip in an export
  // at the source resolution - asks the rasterizer for a filtered path it then
  // has no work to do in, so it is turned off outright there.
  const resampling = Math.abs(dw - cropW) > 0.5 || Math.abs(dh - cropH) > 0.5;
  // A blurred draw always resamples: without the native filter it arrives as an
  // upscale of a much smaller buffer, and nearest-neighbour would hand back the
  // blocks the blur is supposed to hide.
  setResampling(ctx, resampling || blurPx > 0);

  const drawStarted = span();
  ctx.globalAlpha = alpha;
  withRotation(ctx, clipRotationAt(clip, timelineMs), dx + dw / 2, dy + dh / 2, () => {
    drawBlurred(ctx, blurPx, { x: dx, y: dy, w: dw, h: dh }, (target) => {
      if (graded) target.drawImage(graded, sx, sy, cropW, cropH, dx, dy, dw, dh);
      else sample.draw(target, sx, sy, cropW, cropH, dx, dy, dw, dh);
    });
  });
  ctx.globalAlpha = 1;
  endSpan(blurPx > 0 ? 'blur' : 'blit', drawStarted);
  count('clipDraws');
}

/**
 * Last resampling mode written to each context, so the common case (every clip
 * in a frame wants the same one) touches the two properties once instead of
 * once per clip. Weak, so a disposed offscreen context is not retained.
 */
const resamplingState = new WeakMap<object, boolean>();

function setResampling(ctx: Ctx2D, on: boolean): void {
  if (resamplingState.get(ctx) === on) return;
  resamplingState.set(ctx, on);
  ctx.imageSmoothingEnabled = on;
  if (on) ctx.imageSmoothingQuality = 'high';
}

/**
 * Forget what `setResampling` believes about a context. Resizing a canvas resets
 * every context property, so the caller that resizes must say so or the cache
 * would keep a stale belief and skip the re-arm.
 */
export function invalidateResampling(ctx: Ctx2D): void {
  resamplingState.delete(ctx);
}

/** Font shorthand for a text clip at a given output height and clip scale. */
function textFont(text: ClipText, outH: number, scale: number): { font: string; px: number } {
  const px = Math.max(1, text.sizeFrac * outH * scale);
  return { font: `${text.bold ? '700' : '400'} ${px}px ${fontStack(text.font)}`, px };
}

/** Width of the wrap box in output pixels. */
function textBoxWidth(text: ClipText, outW: number): number {
  return Math.max(1, (text.widthFrac ?? DEFAULT_TEXT_WIDTH_FRAC) * outW);
}

/**
 * Break one paragraph greedily at `maxW`. A single word too long for the box
 * (a URL, a long compound) is split per character rather than left to overflow
 * the frame — a caption that runs off screen is worse than an ugly break.
 * `ctx.font` must already be set.
 */
function wrapParagraph(ctx: Ctx2D, paragraph: string, maxW: number): string[] {
  if (ctx.measureText(paragraph).width <= maxW) return [paragraph];
  const lines: string[] = [];
  let line = '';
  for (const word of paragraph.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxW) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    if (ctx.measureText(word).width <= maxW) {
      line = word;
      continue;
    }
    // Hard-break the oversized word, keeping the tail as the running line.
    let chunk = '';
    for (const char of word) {
      if (chunk && ctx.measureText(chunk + char).width > maxW) {
        lines.push(chunk);
        chunk = char;
      } else {
        chunk += char;
      }
    }
    line = chunk;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * The lines a text clip actually paints: explicit `\n` breaks first, then word
 * wrap inside the box. Shared by drawing and by `textClipRect`, so the
 * selection overlay always frames exactly what is on screen.
 */
export function layoutTextLines(ctx: Ctx2D, text: ClipText, outW: number): string[] {
  const maxW = textBoxWidth(text, outW);
  return text.content.split('\n').flatMap((p) => (p ? wrapParagraph(ctx, p, maxW) : ['']));
}

/**
 * Where lines are anchored horizontally, in output pixels. `align` positions
 * them against the edges of the wrap box (centered on `transform.x`), not
 * against each other — so left-aligning a caption pins it to a stable margin
 * instead of shifting with the longest line.
 */
function textAnchorX(text: ClipText, tx: number, outW: number): number {
  const cx = tx * outW;
  const half = textBoxWidth(text, outW) / 2;
  if (text.align === 'left') return cx - half;
  if (text.align === 'right') return cx + half;
  return cx;
}

/** Left edge of a painted line of width `w`, given the anchor and alignment. */
function lineLeft(align: ClipText['align'], anchorX: number, w: number): number {
  if (align === 'left') return anchorX;
  if (align === 'right') return anchorX - w;
  return anchorX - w / 2;
}

/**
 * Draw a generated text clip. Same fade/crossfade semantics as media clips,
 * position and scale come from the clip transform (crop is ignored).
 */
export function drawTextClip(
  ctx: Ctx2D,
  clip: TextClip,
  outW: number,
  outH: number,
  timelineMs: number,
  alphaMul = 1,
  xfadeInMs = 0,
): void {
  const text = clip.text;
  if (!text.content) return;
  const alpha = clipEnvelopeGainAt(clip, timelineMs, xfadeInMs, 0) * alphaMul * resolveOpacity(clip, timelineMs);
  if (alpha <= 0) return;

  const rt = resolveTransform(clip, timelineMs);
  const { font, px } = textFont(text, outH, rt.scale);

  ctx.save();
  ctx.globalAlpha = alpha;
  // Rotates the caption block as a whole, inside the save/restore already here.
  // Around the transform centre, not the text baseline, so a rotated caption
  // stays where it was placed.
  applyRotation(ctx, rt.rotation, rt.x * outW, rt.y * outH);
  // Set before laying out: wrapping measures against this exact font.
  ctx.font = font;
  const lines = layoutTextLines(ctx, text, outW);
  const lineHeight = px * 1.2;
  ctx.textAlign = text.align ?? 'center';
  ctx.textBaseline = 'middle';
  const anchorX = textAnchorX(text, rt.x, outW);
  const cy = rt.y * outH;
  const lineY = (i: number) => cy + (i - (lines.length - 1) / 2) * lineHeight;

  // Caption pill: rounded dark panel behind each line.
  if (text.background) {
    const padX = px * 0.35;
    const padY = px * 0.14;
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]) continue;
      const w = ctx.measureText(lines[i]!).width;
      const y = lineY(i);
      ctx.beginPath();
      ctx.roundRect(
        lineLeft(text.align, anchorX, w) - padX,
        y - px / 2 - padY,
        w + padX * 2,
        px + padY * 2,
        px * 0.25,
      );
      ctx.fill();
    }
  } else {
    // Soft shadow so light text stays readable over light footage.
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = px * 0.12;
    ctx.shadowOffsetY = px * 0.03;
  }

  // Thick dark stroke under the fill (the classic caption outline).
  if (text.outline) {
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1.5, px * 0.16);
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';
    for (let i = 0; i < lines.length; i++) {
      ctx.strokeText(lines[i]!, anchorX, lineY(i));
    }
  }

  ctx.fillStyle = text.color;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i]!, anchorX, lineY(i));
  }
  ctx.restore();
}

/** Draw a generated full-frame colour or linear gradient. */
export function drawSolidClip(
  ctx: Ctx2D,
  clip: SolidClip,
  outW: number,
  outH: number,
  timelineMs: number,
  alphaMul = 1,
  xfadeInMs = 0,
): void {
  const solid = clip.solid;
  const alpha = clipEnvelopeGainAt(clip, timelineMs, xfadeInMs, 0) * alphaMul * resolveOpacity(clip, timelineMs);
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  if (solid.kind === 'gradient') {
    const radians = ((solid.angle ?? 0) * Math.PI) / 180;
    const x = Math.cos(radians) * outW / 2;
    const y = Math.sin(radians) * outH / 2;
    const gradient = ctx.createLinearGradient(outW / 2 - x, outH / 2 - y, outW / 2 + x, outH / 2 + y);
    gradient.addColorStop(0, solid.color);
    gradient.addColorStop(1, solid.color2 ?? solid.color);
    ctx.fillStyle = gradient;
  } else {
    ctx.fillStyle = solid.color;
  }
  ctx.fillRect(0, 0, outW, outH);
  ctx.restore();
}

/**
 * Bounding box of a shape in output coordinates. The size is the shape's own
 * fraction of the frame, the centre and the scale come from the transform - so
 * hit-testing, the selection outline and the corner handles need no extra case.
 */
export function shapeClipRect(clip: ShapeClip, outW: number, outH: number, timelineMs?: number): DestRect {
  const rt = resolveTransform(clip, timelineMs ?? clip.timelineStartMs);
  const dw = clip.shape.w * outW * rt.scale;
  const dh = clip.shape.h * outH * rt.scale;
  return { dx: rt.x * outW - dw / 2, dy: rt.y * outH - dh / 2, dw, dh };
}

/** Trace the outline into the current path, centred on (cx, cy). */
function traceShape(ctx: Ctx2D, shape: ClipShape, rect: DestRect): void {
  const { dx, dy, dw, dh } = rect;
  if (shape.kind === 'ellipse') {
    ctx.ellipse(dx + dw / 2, dy + dh / 2, dw / 2, dh / 2, 0, 0, Math.PI * 2);
    return;
  }
  if (shape.kind === 'polygon') {
    // Inscribed in the box, first vertex pointing up - the orientation everyone
    // expects from a triangle or a pentagon.
    const sides = Math.max(3, Math.round(shape.sides));
    const cx = dx + dw / 2;
    const cy = dy + dh / 2;
    for (let i = 0; i < sides; i++) {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / sides;
      const px = cx + (Math.cos(a) * dw) / 2;
      const py = cy + (Math.sin(a) * dh) / 2;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    return;
  }
  const r = Math.min(shape.radius, 0.5) * Math.min(dw, dh);
  if (r > 0) ctx.roundRect(dx, dy, dw, dh, r);
  else ctx.rect(dx, dy, dw, dh);
}

export function drawShapeClip(
  ctx: Ctx2D,
  clip: ShapeClip,
  outW: number,
  outH: number,
  timelineMs: number,
  alphaMul = 1,
  xfadeInMs = 0,
): void {
  const alpha = clipEnvelopeGainAt(clip, timelineMs, xfadeInMs, 0) * alphaMul * resolveOpacity(clip, timelineMs);
  if (alpha <= 0) return;
  const rect = shapeClipRect(clip, outW, outH, timelineMs);
  if (rect.dw <= 0 || rect.dh <= 0) return;

  const shape = clip.shape;
  ctx.save();
  ctx.globalAlpha = alpha;
  applyRotation(ctx, clipRotationAt(clip, timelineMs), rect.dx + rect.dw / 2, rect.dy + rect.dh / 2);
  ctx.beginPath();
  traceShape(ctx, shape, rect);
  ctx.fillStyle = shape.fill;
  ctx.fill();
  if (shape.stroke && shape.strokeWidth > 0) {
    // Relative to the output height, so a shape keeps its look across the
    // resolution rungs the preview renders at.
    ctx.lineWidth = shape.strokeWidth * outH;
    ctx.strokeStyle = shape.stroke;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  ctx.restore();
}

let measureCtx: Ctx2D | null = null;

/**
 * Bounding box of a text clip in output coordinates (hit-testing and the
 * preview selection overlay). Uses a shared 1×1 measuring context.
 */
export function textClipRect(clip: TextClip, outW: number, outH: number, timelineMs?: number): DestRect {
  const text = clip.text;
  const rt = resolveTransform(clip, timelineMs ?? clip.timelineStartMs);
  if (!text.content) return { dx: rt.x * outW, dy: rt.y * outH, dw: 0, dh: 0 };
  if (!measureCtx) {
    measureCtx =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(1, 1).getContext('2d')
        : (document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D);
  }
  const { font, px } = textFont(text, outH, rt.scale);
  measureCtx!.font = font;
  const lines = layoutTextLines(measureCtx!, text, outW);
  let dw = 0;
  for (const line of lines) dw = Math.max(dw, measureCtx!.measureText(line).width);
  let dh = lines.length * px * 1.2;
  if (text.background) {
    dw += px * 0.7;
    dh += px * 0.28;
  }
  // Same anchor as the drawing pass, so the overlay frames the painted block
  // whatever the alignment.
  return { dx: lineLeft(text.align, textAnchorX(text, rt.x, outW), dw), dy: rt.y * outH - dh / 2, dw, dh };
}

/**
 * A track's clips sorted by start time, with the lookup tables that turn "which
 * clips are visible at t" into a binary search plus a two-step walk instead of a
 * scan of every clip.
 *
 * Memoized on the clips array itself (see `trackIndex`), the way
 * `trackCrossfades` already is: an untouched track keeps its index across every
 * frame of playback, and an edit produces a new array so the index rebuilds
 * exactly once.
 */
interface TrackIndex {
  /** Clips by ascending `timelineStartMs`. */
  order: Clip[];
  /** Exclusive end of `order[i]` on the timeline. */
  ends: Float64Array;
  /** max(ends[0..i]) - lets the backward walk stop as soon as nothing can reach t. */
  maxEnd: Float64Array;
}

const trackIndexCache = new WeakMap<Clip[], TrackIndex>();

function buildTrackIndex(clips: Clip[]): TrackIndex {
  const order = clips.slice().sort((a, b) => a.timelineStartMs - b.timelineStartMs);
  const ends = new Float64Array(order.length);
  const maxEnd = new Float64Array(order.length);
  let running = -Infinity;
  for (let i = 0; i < order.length; i++) {
    const clip = order[i]!;
    ends[i] = clipEndMs(clip);
    running = Math.max(running, ends[i]!);
    maxEnd[i] = running;
  }
  return { order, ends, maxEnd };
}

function trackIndex(clips: Clip[]): TrackIndex {
  let index = trackIndexCache.get(clips);
  if (!index) {
    index = buildTrackIndex(clips);
    trackIndexCache.set(clips, index);
  }
  return index;
}

/** Index of the last clip whose start is <= t, or -1. */
function lastStartedAt(index: TrackIndex, tMs: number): number {
  let lo = 0;
  let hi = index.order.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (index.order[mid]!.timelineStartMs <= tMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Clips of a track visible at time t, in draw order (earliest start first -
 * the later clip composites over the earlier one during a crossfade).
 * A legal layout has at most two (pairwise overlaps only).
 *
 * Allocates its result, so it is for the paths that need an array (hit-testing,
 * tests). The render loop uses `forEachVisibleVideoClip`, which does not.
 */
export function clipsAt(clips: Clip[], tMs: number): Clip[] {
  const index = trackIndex(clips);
  const last = lastStartedAt(index, tMs);
  const visible: Clip[] = [];
  if (last < 0) return visible;
  let first = last;
  while (first > 0 && index.maxEnd[first - 1]! > tMs) first--;
  for (let i = first; i <= last; i++) {
    if (index.ends[i]! > tMs) visible.push(index.order[i]!);
  }
  return visible;
}

/** A clip visible at a given time, paired with its crossfade ramp-in duration. */
export interface VisibleClip {
  clip: Clip;
  xfadeInMs: number;
}

/**
 * Visit the visible clips of a video track at time t, each with its crossfade
 * ramp-in, in draw order. Nothing for non-video, hidden or empty tracks. Preview
 * and export both iterate this, so they composite tracks identically.
 *
 * Allocation-free: this runs once per track per frame, 60 times a second, and
 * the array it used to build was garbage on every one of them.
 */
export function forEachVisibleVideoClip(
  track: Track,
  tMs: number,
  fn: (clip: Clip, xfadeInMs: number) => void,
): void {
  if (track.kind !== 'video' || track.hidden || track.clips.length === 0) return;
  const index = trackIndex(track.clips);
  const last = lastStartedAt(index, tMs);
  if (last < 0) return;
  // Walk back to the earliest clip that could still be on screen, then forward
  // from there, so `fn` sees them in start order like the sort used to give.
  let first = last;
  while (first > 0 && index.maxEnd[first - 1]! > tMs) first--;
  const xfades = trackCrossfades(track.clips);
  for (let i = first; i <= last; i++) {
    if (index.ends[i]! > tMs) fn(index.order[i]!, xfades.get(index.order[i]!.id)?.inMs ?? 0);
  }
}

/**
 * Visit the video clips of a track that start inside `(tMs, tMs + windowMs]`,
 * in start order.
 *
 * The playback engine uses this to open a clip's decoder before the playhead
 * reaches it. A cold cursor has to demux the file, configure a decoder and seek
 * to a keyframe before it can hand over a first frame, and a clip with nothing
 * decoded yet draws nothing - which on a straight cut is a black flash at every
 * boundary.
 */
export function forEachUpcomingVideoClip(
  track: Track,
  tMs: number,
  windowMs: number,
  fn: (clip: Clip) => void,
): void {
  if (track.kind !== 'video' || track.hidden || track.clips.length === 0) return;
  const index = trackIndex(track.clips);
  const until = tMs + windowMs;
  // Everything after `lastStartedAt` starts later than t, and `order` is sorted
  // by start, so the first clip past the window ends the walk.
  for (let i = lastStartedAt(index, tMs) + 1; i < index.order.length; i++) {
    const clip = index.order[i]!;
    if (clip.timelineStartMs > until) break;
    fn(clip);
  }
}

/** Array form of `forEachVisibleVideoClip`, for tests and non-hot callers. */
export function visibleVideoClips(track: Track, tMs: number): VisibleClip[] {
  const out: VisibleClip[] = [];
  forEachVisibleVideoClip(track, tMs, (clip, xfadeInMs) => {
    out.push({ clip, xfadeInMs });
  });
  return out;
}

/**
 * Draw one video track's clips, then apply the track's own FX to the result.
 *
 * `paint` gets the context the lane's clips go onto: the output canvas itself
 * when the track carries no FX - the path every project without a track grade
 * keeps taking, at no cost - and a scratch of the output size when it does.
 * The scratch is graded as one picture and composited in a single draw, which
 * is what makes a track grade mean "this lane, after its cut" rather than "each
 * of its clips, separately": a crossfade dissolves first and is graded once,
 * and stacked clips inside the lane are graded together.
 *
 * Shared by the preview and the export, like every other compositing decision,
 * so the two cannot disagree about what a track's FX do.
 */
export function drawTrackLayer(
  ctx: Ctx2D,
  track: Track,
  outW: number,
  outH: number,
  paint: (target: Ctx2D) => void,
  /**
   * How many nested compositions deep this lane sits. It picks the scratch slot,
   * and it has to: a lane inside a precomp is painted WHILE its parent's lane
   * scratch is still holding the parent's half-drawn picture, so sharing one
   * slot would have the inner composite clear the outer one out from under it.
   */
  depth = 0,
  /** Output pixels per project pixel; see `CompositeSource.pixelScale`. */
  pixelScale = 1,
): void {
  if (!trackHasPictureFx(track)) {
    paint(ctx);
    return;
  }
  const scratch = getScratch(`track:${depth}`, outW, outH);
  // No OffscreenCanvas: the lane draws ungraded rather than not at all, the
  // same degradation the WebGL grade already falls back to.
  if (!scratch) {
    paint(ctx);
    return;
  }
  const started = span();
  scratch.ctx.clearRect(0, 0, outW, outH);
  paint(scratch.ctx);
  const color = resolveTrackColor(track);
  // `gradeFrame` hands back a canvas it reuses, so it is drawn from immediately
  // and never held. A failed grade falls through to the ungraded scratch.
  const graded = color
    ? gradeFrame(canvasAsFrame(scratch.canvas), outW, outH, color, pixelScale)
    : null;
  const source = graded ?? scratch.canvas;
  const blurPx = resolveTrackBlur(track) * outH * 0.06;
  drawBlurred(ctx, blurPx, { x: 0, y: 0, w: outW, h: outH }, (target) => {
    target.drawImage(source, 0, 0, outW, outH, 0, 0, outW, outH);
  });
  count('trackLayers');
  endSpan('trackFx', started);
}

/**
 * Where a frame comes from, so one compositing routine can serve the preview and
 * the export without knowing which of them is asking.
 *
 * The preview answers `sample` out of its live decode cursors, the export out of
 * its sequential readers - and both hand back a nested composition's lanes the
 * same way, which is what lets a precomp render identically on screen and in the
 * file.
 */
export interface CompositeSource {
  /**
   * The decoded picture for a media clip at this time, or null when it is not
   * ready. `instance` tells apart two plays of the same clip through two comp
   * clips of one composition (see `clipInstanceKey`). `rate` is how fast the
   * compositions around it play, 1 on the timeline itself.
   */
  sample: (clip: Clip, timelineMs: number, instance: string, rate: number) => DrawableFrame | null;
  /** The lanes of a nested composition, or null when it has been deleted. */
  compTracks: (compId: string) => Track[] | null;
  /**
   * Output pixels per project pixel: below 1 for a preview drawn at a reduced
   * rung, 1 for an export at the project's own size. Absent = 1.
   */
  pixelScale?: number;
}

/**
 * Composite a whole stack of lanes onto a context: the one routine that turns a
 * timeline into a frame, for the preview and the export alike.
 *
 * Track order is z-order the way the timeline shows it - the first track is the
 * TOP lane, so lanes paint bottom-up and the top one lands last. Within a lane,
 * an overlapping pair draws earliest-first, so the incoming clip composites over
 * the outgoing one with rising alpha (the crossfade).
 *
 * A comp clip recurses: its composition is rendered whole onto a scratch of the
 * output size, at the instant the clip's trim and speed map this one to, and the
 * result is then drawn as that clip's picture. So everything a clip can do - a
 * grade, a mask, a fade, a transform, keyframes - applies to the finished
 * composite rather than to any one layer inside it, which is the whole point of
 * precomposing.
 */
export function drawTracks(
  ctx: Ctx2D,
  tracks: Track[],
  tMs: number,
  outW: number,
  outH: number,
  source: CompositeSource,
  depth = 0,
  path = '',
  rate = 1,
): void {
  for (let t = tracks.length - 1; t >= 0; t--) {
    const track = tracks[t]!;
    const alphaMul = track.opacity ?? 1;
    // Solo and hide are scoped to THIS stack of lanes: a lane soloed inside a
    // precomp must not blank the parent's lanes, and vice versa.
    if (alphaMul <= 0 || !isTrackVisible(track, tracks)) continue;
    drawTrackLayer(
      ctx,
      track,
      outW,
      outH,
      (target) => {
        forEachVisibleVideoClip(track, tMs, (clip, xfadeInMs) => {
          const sample = isCompClip(clip)
            ? renderCompFrame(clip, tMs, outW, outH, source, depth, path, rate)
            : source.sample(clip, tMs, clipInstanceKey(path, clip), rate);
          drawClip(target, clip, outW, outH, tMs, alphaMul, xfadeInMs, sample);
        });
      },
      depth,
      source.pixelScale,
    );
  }
}

/**
 * Render the composition a comp clip plays, at the instant this one maps to, and
 * hand it back as a drawable frame.
 *
 * The scratch is per depth and reused across frames: the picture is drawn from
 * immediately by the caller and never held, exactly like the one `gradeFrame`
 * returns. Two comp clips crossfading on one lane take turns in the same slot,
 * because each is composited before the next is rendered.
 *
 * Returns null past `MAX_COMP_DEPTH`, on a composition that no longer exists, or
 * where the platform has no OffscreenCanvas - all of which draw nothing rather
 * than something wrong.
 */
function renderCompFrame(
  clip: CompClip,
  tMs: number,
  outW: number,
  outH: number,
  source: CompositeSource,
  depth: number,
  path: string,
  rate: number,
): DrawableFrame | null {
  if (depth >= MAX_COMP_DEPTH) return null;
  const tracks = source.compTracks(clip.compId);
  if (!tracks || tracks.length === 0) return null;
  const scratch = getScratch(`comp:${depth}`, outW, outH);
  if (!scratch) return null;
  const started = span();
  scratch.ctx.clearRect(0, 0, outW, outH);
  drawTracks(
    scratch.ctx,
    tracks,
    compTimeAt(clip, tMs),
    outW,
    outH,
    source,
    depth + 1,
    clipInstanceKey(path, clip),
    rate * clip.speed,
  );
  count('compLayers');
  endSpan('comp', started);
  const frame = canvasAsFrame(scratch.canvas);
  renderedFrameScale.set(frame, source.pixelScale ?? 1);
  return frame;
}

/**
 * Pixels per project pixel of a picture the compositor rendered at output size
 * (a precomp), read when the comp clip's own grade runs over it. Decoded footage
 * is not in here: it is graded at its own resolution, scale 1.
 */
const renderedFrameScale = new WeakMap<DrawableFrame, number>();

/**
 * Which play of a clip this is: its id, prefixed with the comp clips it is
 * reached through.
 *
 * A composition can be placed more than once - two comp clips of one precomp,
 * overlapping - and then the SAME inner clip is on screen twice at two
 * different times. Keyed by `clip.id` alone the two plays share one decoder and
 * one sample; keyed by instance, each gets its own. At the top level the key is
 * the bare id.
 */
export function clipInstanceKey(path: string, clip: Clip): string {
  return path ? `${path}/${clip.id}` : clip.id;
}

/**
 * Visit every MEDIA clip that has to be decoded to draw `tMs`, at any nesting
 * depth, each with the time in its own composition and its instance key (see
 * `clipInstanceKey`).
 *
 * The decode pool is flat - one cursor per clip id, wherever the clip lives - so
 * everything that manages it (keeping a drawn clip alive, warming the next cut,
 * parking a decoder before a jump) has to see through precomps. Lanes that are
 * hidden, soloed out or fully transparent are skipped, exactly as the composite
 * skips them: a decoder for a picture nobody will see is a decoder taken from
 * one that will.
 */
export function forEachActiveMediaClip(
  tracks: Track[],
  tMs: number,
  compTracks: (compId: string) => Track[] | null,
  fn: (clip: Clip, atMs: number, instance: string, rate: number) => void,
  depth = 0,
  path = '',
  rate = 1,
): void {
  if (depth >= MAX_COMP_DEPTH) return;
  for (const track of tracks) {
    if ((track.opacity ?? 1) <= 0 || !isTrackVisible(track, tracks)) continue;
    forEachVisibleVideoClip(track, tMs, (clip) => {
      if (isCompClip(clip)) {
        const inner = compTracks(clip.compId);
        if (inner) {
          forEachActiveMediaClip(
            inner,
            compTimeAt(clip, tMs),
            compTracks,
            fn,
            depth + 1,
            clipInstanceKey(path, clip),
            rate * clip.speed,
          );
        }
        return;
      }
      if (clip.kind === 'media') fn(clip, tMs, clipInstanceKey(path, clip), rate);
    });
  }
}

/**
 * The same walk over the clips a cut is ABOUT to reach, `windowMs` ahead - what
 * the prewarm needs so a decoder is open before the playhead arrives.
 *
 * Inside a precomp the window is scaled by the comp clip's speed, since a second
 * of parent time is `speed` seconds in there: a precomp running at 4x reaches
 * its next cut four times sooner.
 */
export function forEachUpcomingMediaClip(
  tracks: Track[],
  tMs: number,
  windowMs: number,
  compTracks: (compId: string) => Track[] | null,
  fn: (clip: Clip, atMs: number) => void,
  depth = 0,
): void {
  if (depth >= MAX_COMP_DEPTH) return;
  for (const track of tracks) {
    if ((track.opacity ?? 1) <= 0 || !isTrackVisible(track, tracks)) continue;
    forEachUpcomingVideoClip(track, tMs, windowMs, (clip) => {
      if (clip.kind === 'media') fn(clip, clip.timelineStartMs);
    });
    // A composition already on screen has its own upcoming cuts inside it, and
    // they are the ones the playhead will actually hit next.
    forEachVisibleVideoClip(track, tMs, (clip) => {
      if (!isCompClip(clip)) return;
      const inner = compTracks(clip.compId);
      if (!inner) return;
      forEachUpcomingMediaClip(
        inner,
        compTimeAt(clip, tMs),
        windowMs * clip.speed,
        compTracks,
        fn,
        depth + 1,
      );
    });
  }
}

/** Pixel geometry of a mask on an `outW × outH` frame: top-left box and centre. */
export function maskBoundsPx(
  mask: ClipMask,
  outW: number,
  outH: number,
): { left: number; top: number; w: number; h: number; cx: number; cy: number } {
  const w = mask.w * outW;
  const h = mask.h * outH;
  const cx = mask.x * outW;
  const cy = mask.y * outH;
  return { left: cx - w / 2, top: cy - h / 2, w, h, cx, cy };
}

interface Scratch {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
}

/**
 * Reusable scratch canvases, one set per thread (preview main-thread, export
 * worker), kept at the output size and never reallocated per frame.
 *
 *  - `clip`   holds a single clip drawn in isolation, so a mask can multiply
 *             into its alpha, and a redaction or a local grade can replace part
 *             of it without touching what is composited underneath.
 *  - `region` holds one reprocessed region on its way back onto `clip`.
 *  - `track`  holds one whole lane, composited but not yet laid over the lanes
 *             below, so a track grade can see the cut as one picture.
 *
 * `clip` and `region` are two rather than one: building the replacement reads
 * the clip's own pixels while it writes, and a canvas cannot be its own
 * filtered source. One `region` serves redactions and local grades alike, since
 * each replacement is finished and copied back before the next one starts.
 * `track` is a third because a clip inside the lane is drawn onto it while
 * `clip` and `region` are busy shaping that clip.
 */
const scratches = new Map<string, Scratch>();

function getScratch(slot: string, w: number, h: number): Scratch | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  let scratch = scratches.get(slot) ?? null;
  if (!scratch) {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    scratch = { canvas, ctx };
    scratches.set(slot, scratch);
  }
  if (scratch.canvas.width !== w || scratch.canvas.height !== h) {
    scratch.canvas.width = w;
    scratch.canvas.height = h;
  }
  return scratch;
}

/**
 * The tiny buffer a mosaic is averaged down into — one pixel per cell. Sized in
 * blocks of 64 and grow-only: the cell count changes with every region size and
 * strength, and resizing a canvas reallocates its backing store, which is not
 * something a per-frame path should do.
 */
let mosaicScratch: Scratch | null = null;

function getMosaicScratch(cols: number, rows: number): Scratch | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const fit = (n: number) => Math.min(4096, Math.ceil(n / 64) * 64);
  if (!mosaicScratch) {
    const canvas = new OffscreenCanvas(fit(cols), fit(rows));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    mosaicScratch = { canvas, ctx };
    return mosaicScratch;
  }
  const { canvas } = mosaicScratch;
  if (canvas.width < cols) canvas.width = fit(cols);
  if (canvas.height < rows) canvas.height = fit(rows);
  return mosaicScratch;
}

/**
 * Axis-aligned region of the frame a mask can leave visible, in pixels.
 *
 * A mask multiplies the clip's alpha, so every pixel outside the mask shape is
 * transparent and compositing it is pure waste - and the scratch canvas it is
 * built in is full-frame, so clearing and copying all of it was the single
 * largest cost a masked clip carried. Returning a tight box lets the draw, the
 * clear and the composite all shrink to it.
 *
 * An INVERTED mask keeps everything outside the shape, so its region is the
 * whole frame and there is nothing to win: the function says so rather than
 * pretending otherwise.
 */
export function maskDirtyRect(
  mask: ClipMask,
  outW: number,
  outH: number,
  motion: { tx: number; ty: number; scale: number; rotation: number },
): { x: number; y: number; w: number; h: number } {
  const full = { x: 0, y: 0, w: outW, h: outH };
  if (mask.invert) return full;

  const { left, top, w, h, cx: boxCx, cy: boxCy } = maskBoundsPx(mask, outW, outH);
  let minx: number;
  let miny: number;
  let maxx: number;
  let maxy: number;
  const path = mask.shape === 'path' ? mask.path : undefined;
  if (path) {
    if (path.length < 2) return full;
    minx = Infinity;
    miny = Infinity;
    maxx = -Infinity;
    maxy = -Infinity;
    // Handles are included: a bezier segment never leaves the hull of its
    // anchors and control points, so this box always contains the curve.
    for (const p of path) {
      for (const q of [p, p.in, p.out]) {
        if (!q) continue;
        const x = q.x * outW;
        const y = q.y * outH;
        if (x < minx) minx = x;
        if (x > maxx) maxx = x;
        if (y < miny) miny = y;
        if (y > maxy) maxy = y;
      }
    }
  } else {
    if (w <= 0 || h <= 0) return { x: 0, y: 0, w: 0, h: 0 };
    minx = left;
    miny = top;
    maxx = left + w;
    maxy = top + h;
  }

  // The same transform `applyMask` stamps the shape with: rotate/scale about the
  // shape's own centre, then translate. Applied to the four corners, then re-boxed.
  const { cx, cy } = path ? maskPathCenterPx(path, outW, outH) : { cx: boxCx, cy: boxCy };
  const rad = (motion.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  let rx0 = Infinity;
  let ry0 = Infinity;
  let rx1 = -Infinity;
  let ry1 = -Infinity;
  for (const [px, py] of [
    [minx, miny],
    [maxx, miny],
    [minx, maxy],
    [maxx, maxy],
  ] as const) {
    const sx = (px - cx) * motion.scale;
    const sy = (py - cy) * motion.scale;
    const x = cx + sx * cos - sy * sin + motion.tx * outW;
    const y = cy + sx * sin + sy * cos + motion.ty * outH;
    if (x < rx0) rx0 = x;
    if (x > rx1) rx1 = x;
    if (y < ry0) ry0 = y;
    if (y > ry1) ry1 = y;
  }

  // Feather is a gaussian blur on the matte; three sigma covers >99.7% of it,
  // and the browser's own blur kernel is cut off around there too.
  const pad = mask.feather > 0 ? Math.max(0.5, mask.feather * outH * 0.5) * 3 + 2 : 1;
  const x = Math.max(0, Math.floor(rx0 - pad));
  const y = Math.max(0, Math.floor(ry0 - pad));
  return {
    x,
    y,
    w: Math.min(outW, Math.ceil(rx1 + pad)) - x,
    h: Math.min(outH, Math.ceil(ry1 + pad)) - y,
  };
}

/** Bounding-box centre (px) of a pen path — the pivot its motion turns around. */
export function maskPathCenterPx(path: BezierPoint[], outW: number, outH: number): { cx: number; cy: number } {
  let minx = Infinity;
  let miny = Infinity;
  let maxx = -Infinity;
  let maxy = -Infinity;
  for (const p of path) {
    const x = p.x * outW;
    const y = p.y * outH;
    if (x < minx) minx = x;
    if (x > maxx) maxx = x;
    if (y < miny) miny = y;
    if (y > maxy) maxy = y;
  }
  return { cx: (minx + maxx) / 2, cy: (miny + maxy) / 2 };
}

/** Trace a closed bezier path (pen mask) onto the current sub-path, in px. */
function traceMaskPath(ctx: Ctx2D, path: BezierPoint[], outW: number, outH: number): void {
  const n = path.length;
  ctx.moveTo(path[0]!.x * outW, path[0]!.y * outH);
  for (let i = 0; i < n; i++) {
    const cur = path[i]!;
    const next = path[(i + 1) % n]!;
    // A missing handle collapses the control point onto its anchor — a straight
    // segment — so corners and curves mix on one path.
    const c1 = cur.out ?? { x: cur.x, y: cur.y };
    const c2 = next.in ?? { x: next.x, y: next.y };
    ctx.bezierCurveTo(c1.x * outW, c1.y * outH, c2.x * outW, c2.y * outH, next.x * outW, next.y * outH);
  }
  ctx.closePath();
}

/**
 * Multiply a mask into the scratch's alpha: keep inside the shape, or outside.
 * The animated `motion` (tracking or keyframes) translates, scales and rotates
 * the shape around its own centre before it is stamped, so a tracked mask
 * follows the subject.
 */
function applyMask(
  ctx: OffscreenCanvasRenderingContext2D,
  mask: ClipMask,
  outW: number,
  outH: number,
  motion: { tx: number; ty: number; scale: number; rotation: number },
): void {
  const path = mask.shape === 'path' ? mask.path : undefined;
  const { left, top, w, h, cx: boxCx, cy: boxCy } = maskBoundsPx(mask, outW, outH);
  if (path) {
    if (path.length < 2) return;
  } else if (w <= 0 || h <= 0) {
    return;
  }
  // A pen path turns around its own bounding-box centre; a box shape around its box.
  const { cx, cy } = path ? maskPathCenterPx(path, outW, outH) : { cx: boxCx, cy: boxCy };
  ctx.save();
  // destination-in keeps the destination only where the shape is opaque; the
  // inverse keeps it only where the shape is NOT. A blurred fill gives the
  // feathered edge (its partial alpha becomes the soft matte) - which is why
  // the feather goes through `drawBlurred`: where the canvas cannot blur, the
  // matte arrives as a shape with a hard edge and the feather is simply lost.
  ctx.globalCompositeOperation = mask.invert ? 'destination-out' : 'destination-in';
  const feather = mask.feather > 0 ? Math.max(0.5, mask.feather * outH * 0.5) : 0;
  drawBlurred(ctx, feather, { x: 0, y: 0, w: outW, h: outH }, (target) => {
    target.save();
    // Motion: translate by the frame-fraction offset, then scale/rotate about the
    // shape's centre so the drawn geometry below can stay in its authored place.
    target.translate(motion.tx * outW, motion.ty * outH);
    target.translate(cx, cy);
    target.rotate((motion.rotation * Math.PI) / 180);
    target.scale(motion.scale, motion.scale);
    target.translate(-cx, -cy);
    target.fillStyle = '#fff';
    target.beginPath();
    if (path) traceMaskPath(target, path, outW, outH);
    else if (mask.shape === 'ellipse') target.ellipse(boxCx, boxCy, w / 2, h / 2, 0, 0, Math.PI * 2);
    else target.rect(left, top, w, h);
    target.fill();
    target.restore();
  });
  ctx.restore();
}

/**
 * Gaussian radius, in pixels, a `blur` redaction of this strength uses over a
 * region whose short side is `shortPx`.
 *
 * Scaled against the REGION, not the frame: the setting has to mean the same
 * thing on a face and on a whole wall, and a radius set by the frame would drag
 * half the picture into a small region while barely touching a large one. Even
 * at strength 0 it blurs — a redaction that hides nothing is not a setting
 * anyone wants, it is a bug report.
 */
export function redactionBlurRadiusPx(strength: number, shortPx: number): number {
  const s = Math.max(0, Math.min(1, strength));
  return Math.max(1, shortPx * (0.03 + 0.22 * s));
}

/**
 * Mosaic cell size, in pixels, for a `pixelate` redaction of this strength: from
 * roughly 25 cells across the region's short side down to 4. Never below 3px —
 * a one-pixel "mosaic" is just the picture back.
 */
export function redactionCellPx(strength: number, shortPx: number): number {
  const s = Math.max(0, Math.min(1, strength));
  return Math.max(3, Math.round(shortPx * (0.04 + 0.21 * s)));
}

/**
 * Where a mosaic's cells fall: the sampled rect and how many cells it holds.
 *
 * Anchored to the FRAME (`x0`/`y0` are snapped to a multiple of the cell) rather
 * than to the region: a tracked region moves sub-pixel from frame to frame, and
 * a grid that followed it would make every cell crawl for the whole shot.
 *
 * `gw`/`gh` clamp the grid to the frame, since its last row and column can
 * overhang. The same rect is used on the way down and on the way back, so every
 * cell lands where it was sampled; only the edge cell ends up a little narrower
 * than the others.
 */
export function mosaicGrid(
  box: { x: number; y: number; w: number; h: number },
  cell: number,
  srcW: number,
  srcH: number,
): { x0: number; y0: number; cols: number; rows: number; gw: number; gh: number } {
  const x0 = Math.floor(box.x / cell) * cell;
  const y0 = Math.floor(box.y / cell) * cell;
  return {
    x0,
    y0,
    cols: Math.ceil((box.x + box.w - x0) / cell),
    rows: Math.ceil((box.y + box.h - y0) / cell),
    gw: Math.min(Math.ceil((box.x + box.w - x0) / cell) * cell, srcW - x0),
    gh: Math.min(Math.ceil((box.y + box.h - y0) / cell) * cell, srcH - y0),
  };
}

/**
 * Average `box` down to one pixel per cell and blow it back up with no
 * interpolation - the mosaic.
 */
function drawMosaic(
  dst: OffscreenCanvasRenderingContext2D,
  src: OffscreenCanvas,
  box: { x: number; y: number; w: number; h: number },
  cell: number,
): void {
  const { x0, y0, cols, rows, gw, gh } = mosaicGrid(box, cell, src.width, src.height);
  const mosaic = getMosaicScratch(cols, rows);
  if (!mosaic || cols < 1 || rows < 1 || gw <= 0 || gh <= 0) return;

  mosaic.ctx.clearRect(0, 0, cols, rows);
  // Smoothing ON for the way down: each destination pixel is then an average of
  // the cell it stands for, instead of one arbitrary sample from inside it.
  mosaic.ctx.imageSmoothingEnabled = true;
  mosaic.ctx.imageSmoothingQuality = 'low';
  mosaic.ctx.drawImage(src, x0, y0, gw, gh, 0, 0, cols, rows);

  dst.imageSmoothingEnabled = false;
  dst.drawImage(mosaic.canvas, 0, 0, cols, rows, x0, y0, gw, gh);
}

/**
 * Replace a shaped region of a clip's picture with a reprocessed copy of itself,
 * on a context holding THAT CLIP'S pixels and nothing else.
 *
 * `build` paints the replacement into the region scratch, reading the clip's own
 * pixels off `ctx.canvas`; everything around it is the same four steps whatever
 * the replacement is. Feather the copy to the shape, punch that same feathered
 * shape out of the clip, then drop the copy into the hole it left.
 *
 * Punching first is what makes the result exact at any opacity - simply laying
 * the copy over the original would composite the clip twice inside the region,
 * and a clip fading in would show its regions as denser patches. Because the two
 * use one feather kernel, the alpha they sum to across the soft edge is the
 * alpha the clip already had.
 *
 * `invert` treats everything EXCEPT the shape (blur the room and keep the face,
 * darken around the subject), which is the same two steps with the sense of both
 * flipped.
 */
function replaceShapedRegion(
  ctx: OffscreenCanvasRenderingContext2D,
  shape: ClipMask,
  outW: number,
  outH: number,
  motion: ResolvedMaskMotion,
  box: { x: number; y: number; w: number; h: number },
  scratch: Scratch,
  build: (target: OffscreenCanvasRenderingContext2D) => void,
): void {
  scratch.ctx.save();
  scratch.ctx.beginPath();
  scratch.ctx.rect(box.x, box.y, box.w, box.h);
  scratch.ctx.clip();
  scratch.ctx.clearRect(box.x, box.y, box.w, box.h);
  build(scratch.ctx);
  applyMask(scratch.ctx, shape, outW, outH, motion);
  scratch.ctx.restore();

  applyMask(ctx, { ...shape, invert: !shape.invert }, outW, outH, motion);
  ctx.drawImage(scratch.canvas, box.x, box.y, box.w, box.h, box.x, box.y, box.w, box.h);
}

/**
 * Obscure a clip's redaction regions, on a context holding THAT CLIP'S pixels
 * and nothing else.
 */
function applyRedactions(
  ctx: OffscreenCanvasRenderingContext2D,
  redactions: ClipRedaction[],
  outW: number,
  outH: number,
  localMs: number,
): void {
  const scratch = getScratch('region', outW, outH);
  if (!scratch) return;
  for (const redaction of redactions) {
    const motion = resolveMaskMotion(redaction, localMs);
    const box = maskDirtyRect(redaction, outW, outH, motion);
    if (box.w <= 0 || box.h <= 0) continue;
    const started = span();
    const short = Math.min(box.w, box.h);

    replaceShapedRegion(ctx, redaction, outW, outH, motion, box, scratch, (target) => {
      if (redaction.mode === 'pixelate') {
        drawMosaic(target, ctx.canvas, box, redactionCellPx(redaction.amount, short));
        return;
      }
      const radius = redactionBlurRadiusPx(redaction.amount, short);
      // Padded by three sigma, and no more: the blur has to see the neighbours
      // of every pixel it writes or the region darkens towards its own edge,
      // but filtering the whole frame to fill a small box is the kind of cost
      // that only shows up at 4K.
      const pad = Math.ceil(radius * 3);
      const sx = Math.max(0, box.x - pad);
      const sy = Math.max(0, box.y - pad);
      const sw = Math.min(outW, box.x + box.w + pad) - sx;
      const sh = Math.min(outH, box.y + box.h + pad) - sy;
      drawBlurred(target, radius, { x: sx, y: sy, w: sw, h: sh }, (inner) =>
        inner.drawImage(ctx.canvas, sx, sy, sw, sh, sx, sy, sw, sh),
      );
    });
    count('redactPx', box.w * box.h);
    endSpan('redact', started);
  }
}

/**
 * The clip's own picture, wrapped as something the colour pass can grade.
 *
 * `gradeFrame` was written against decoded footage, and everything it wants from
 * a frame - a size, a direct texture source, no rotation to honour - a canvas
 * already is. So a local adjustment re-grades the pixels the clip has ALREADY
 * been drawn to, rather than running a second pass over the source: the region
 * then sits on top of the clip's own grade, which is what "adjust this part
 * further" means, and it works identically for footage, text, solids and shapes
 * because by that point they are all just pixels.
 */
const canvasFrames = new WeakMap<OffscreenCanvas, DrawableFrame>();

function canvasAsFrame(canvas: OffscreenCanvas): DrawableFrame {
  const cached = canvasFrames.get(canvas);
  // The scratch canvases are per thread and live for the session, so the wrapper
  // is built once each rather than per region per frame. Its two size fields
  // read the canvas live, so a resized scratch does not strand a stale wrapper.
  if (cached) return cached;
  const frame = {
    get displayWidth() {
      return canvas.width;
    },
    get displayHeight() {
      return canvas.height;
    },
    draw: (
      target: Ctx2D,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
    ) => target.drawImage(canvas, sx, sy, sw, sh, dx, dy, dw, dh),
    // Read by `frameTexSource`: hands the canvas straight to the GPU, no copy.
    toCanvasImageSource: () => canvas,
  } as DrawableFrame;
  canvasFrames.set(canvas, frame);
  return frame;
}

/**
 * Grade a clip's local-adjustment regions, on a context holding THAT CLIP'S
 * pixels and nothing else.
 *
 * The whole frame is graded per region, not just the region's box, so every
 * parameter keeps the meaning it has on the global grade: the sharpener sees the
 * neighbours of the pixels at the box's edge instead of inventing them, and a
 * frame-relative parameter still reads the frame. Only the box is copied back,
 * so what the extra pass costs is GPU fill on a frame already resident, not a
 * second full-frame composite.
 */
function applyLocalAdjusts(
  ctx: OffscreenCanvasRenderingContext2D,
  adjusts: ClipLocalAdjust[],
  outW: number,
  outH: number,
  localMs: number,
): void {
  const scratch = getScratch('region', outW, outH);
  if (!scratch) return;
  for (const adjust of adjusts) {
    const color = resolveLocalAdjustColor(adjust, localMs);
    // A region at the identity - freshly added, or keyframed back to nothing -
    // is not worth a pass, and must not cost one just for existing.
    if (!color) continue;
    const motion = resolveMaskMotion(adjust, localMs);
    const box = maskDirtyRect(adjust, outW, outH, motion);
    if (box.w <= 0 || box.h <= 0) continue;
    const started = span();
    const graded = gradeFrame(canvasAsFrame(ctx.canvas), outW, outH, color);
    // No WebGL: the region simply does not grade. Skipping the replacement
    // outright leaves the picture as it was, which is the same degradation the
    // global grade already falls back to rather than painting something wrong.
    if (graded) {
      replaceShapedRegion(ctx, adjust, outW, outH, motion, box, scratch, (target) =>
        target.drawImage(graded, box.x, box.y, box.w, box.h, box.x, box.y, box.w, box.h),
      );
      count('localAdjustPx', box.w * box.h);
    }
    endSpan('localAdjust', started);
  }
}

/** The redactions that actually paint, or null when the clip has none enabled. */
function activeRedactions(clip: Clip): ClipRedaction[] | null {
  const list = clip.redactions?.filter((r) => !r.disabled);
  return list && list.length > 0 ? list : null;
}

/**
 * Draw a single clip onto the frame, dispatching by kind - the one place clip-
 * kind rendering is decided, shared by preview and export. Media clips need a
 * decoded `sample` (null skips them); text and solid clips are self-contained.
 *
 * A clip carrying a `mask`, a `redaction` or a local adjustment is rendered to a
 * scratch frame first, the shaped regions graded and replaced and the mask
 * multiplied into its alpha, then the result composited in one draw — so all
 * three work the same for footage, text, solids and shapes, feathered edges
 * blend over the lower tracks, and none of them can reach the tracks underneath.
 */
function dispatchClipDraw(
  ctx: Ctx2D,
  clip: Clip,
  outW: number,
  outH: number,
  timelineMs: number,
  alphaMul: number,
  xfadeInMs: number,
  sample: DrawableFrame | null,
): void {
  const mask = clip.mask;
  const redactions = activeRedactions(clip);
  const adjusts = activeLocalAdjusts(clip.localAdjusts);
  const shaped = mask || redactions || adjusts;
  const scratch = shaped ? getScratch('clip', outW, outH) : null;
  if (scratch && shaped) {
    const started = span();
    const localMs = timelineMs - clip.timelineStartMs;
    const motion = mask ? resolveMaskMotion(mask, localMs) : null;
    // Everything outside the mask ends up at alpha 0, so the clear, the draw,
    // the matte composite and the copy-back all restrict to this box. A small
    // mask on a 4K frame used to pay for the full 4K on every one of those four.
    // A clip that is only redacted or locally graded still shows everywhere, so
    // it has no such box to win: it pays one full-frame round-trip, which is the
    // price of keeping those effects off whatever is composited underneath.
    const dirty = mask && motion ? maskDirtyRect(mask, outW, outH, motion) : { x: 0, y: 0, w: outW, h: outH };
    if (dirty.w <= 0 || dirty.h <= 0) {
      endSpan('mask', started);
      return;
    }
    count('maskPx', dirty.w * dirty.h);
    scratch.ctx.save();
    scratch.ctx.beginPath();
    scratch.ctx.rect(dirty.x, dirty.y, dirty.w, dirty.h);
    scratch.ctx.clip();
    scratch.ctx.clearRect(dirty.x, dirty.y, dirty.w, dirty.h);
    dispatchClipDrawRaw(scratch.ctx, clip, outW, outH, timelineMs, alphaMul, xfadeInMs, sample);
    // Grades first, then what hides: a redaction is the last word on what can be
    // read off the frame, and a local grade laid over a blurred face would be
    // grading the blur. Both run before the mask - a region the mask cuts away
    // has nothing left to adjust or hide, and neither may reach the matte's own
    // soft edge and drag it into the frame.
    if (adjusts) applyLocalAdjusts(scratch.ctx, adjusts, outW, outH, localMs);
    if (redactions) applyRedactions(scratch.ctx, redactions, outW, outH, localMs);
    if (mask && motion) applyMask(scratch.ctx, mask, outW, outH, motion);
    scratch.ctx.restore();
    // Composited under the current ctx transform, so an in-flight transition
    // (slide/zoom) still carries the masked clip with it.
    ctx.drawImage(scratch.canvas, dirty.x, dirty.y, dirty.w, dirty.h, dirty.x, dirty.y, dirty.w, dirty.h);
    endSpan('mask', started);
    return;
  }
  dispatchClipDrawRaw(ctx, clip, outW, outH, timelineMs, alphaMul, xfadeInMs, sample);
}

function dispatchClipDrawRaw(
  ctx: Ctx2D,
  clip: Clip,
  outW: number,
  outH: number,
  timelineMs: number,
  alphaMul: number,
  xfadeInMs: number,
  sample: DrawableFrame | null,
): void {
  if (isTextClip(clip)) {
    drawTextClip(ctx, clip, outW, outH, timelineMs, alphaMul, xfadeInMs);
  } else if (clip.kind === 'solid') {
    drawSolidClip(ctx, clip, outW, outH, timelineMs, alphaMul, xfadeInMs);
  } else if (clip.kind === 'shape') {
    drawShapeClip(ctx, clip, outW, outH, timelineMs, alphaMul, xfadeInMs);
  } else if (sample) {
    drawClipSample(ctx, sample, clip, outW, outH, timelineMs, alphaMul, xfadeInMs);
  }
}

/**
 * How a non-dissolve transition renders the incoming clip at overlap progress
 * `p` (0 at the cut, 1 fully in): an alpha multiplier plus an optional edge
 * slide, reveal clip, zoom, or a full-frame colour dip drawn over the outgoing
 * clip. Pure geometry so it can be unit-tested.
 */
export interface TransitionTreatment {
  alpha: number;
  translate?: { x: number; y: number };
  scale?: number;
  clip?: { x: number; y: number; w: number; h: number };
  overlay?: { color: string; alpha: number };
}

export function transitionTreatment(
  type: TransitionType,
  p: number,
  outW: number,
  outH: number,
): TransitionTreatment {
  // The dip fades the outgoing clip into a colour (alpha peaks at the midpoint)
  // then the incoming clip fades up out of it.
  const dip = 1 - Math.abs(2 * p - 1);
  switch (type) {
    case 'dipBlack':
      return { alpha: Math.max(0, 2 * p - 1), overlay: { color: '#000', alpha: dip } };
    case 'dipWhite':
      return { alpha: Math.max(0, 2 * p - 1), overlay: { color: '#fff', alpha: dip } };
    case 'slideLeft':
      return { alpha: 1, translate: { x: (1 - p) * outW, y: 0 } };
    case 'slideRight':
      return { alpha: 1, translate: { x: -(1 - p) * outW, y: 0 } };
    case 'slideUp':
      return { alpha: 1, translate: { x: 0, y: (1 - p) * outH } };
    case 'slideDown':
      return { alpha: 1, translate: { x: 0, y: -(1 - p) * outH } };
    case 'wipe':
      return { alpha: 1, clip: { x: 0, y: 0, w: p * outW, h: outH } };
    case 'zoom':
      return { alpha: p, scale: 0.6 + 0.4 * p };
    default:
      return { alpha: p };
  }
}

/**
 * Draw a single clip, applying its entry transition over the overlap. Dissolve
 * (and any clip past its overlap) takes the plain alpha-ramp path unchanged;
 * other types wrap the draw with a slide/wipe/zoom/dip while the transition,
 * not the crossfade ramp, drives the incoming clip's visibility. The outgoing
 * clip is already on the canvas, so a dip's colour overlay covers it and a
 * slide/wipe lets it show through. Shared by preview and export.
 */
export function drawClip(
  ctx: Ctx2D,
  clip: Clip,
  outW: number,
  outH: number,
  timelineMs: number,
  alphaMul: number,
  xfadeInMs: number,
  sample: DrawableFrame | null,
): void {
  const type = clip.transition ?? 'dissolve';
  const p = xfadeInMs > 0 ? Math.max(0, Math.min(1, (timelineMs - clip.timelineStartMs) / xfadeInMs)) : 1;
  if (type === 'dissolve' || xfadeInMs <= 0 || p >= 1) {
    dispatchClipDraw(ctx, clip, outW, outH, timelineMs, alphaMul, xfadeInMs, sample);
    return;
  }

  const treat = transitionTreatment(type, p, outW, outH);
  ctx.save();
  if (treat.overlay && treat.overlay.alpha > 0) {
    ctx.globalAlpha = treat.overlay.alpha * alphaMul;
    ctx.fillStyle = treat.overlay.color;
    ctx.fillRect(0, 0, outW, outH);
    ctx.globalAlpha = 1;
  }
  if (treat.translate) ctx.translate(treat.translate.x, treat.translate.y);
  if (treat.scale && treat.scale !== 1) {
    ctx.translate(outW / 2, outH / 2);
    ctx.scale(treat.scale, treat.scale);
    ctx.translate(-outW / 2, -outH / 2);
  }
  if (treat.clip) {
    ctx.beginPath();
    ctx.rect(treat.clip.x, treat.clip.y, treat.clip.w, treat.clip.h);
    ctx.clip();
  }
  // The transition owns the incoming clip's visibility, so pass its alpha and
  // disable the crossfade ramp (xfadeInMs = 0); the clip's own fades still apply.
  dispatchClipDraw(ctx, clip, outW, outH, timelineMs, alphaMul * treat.alpha, 0, sample);
  ctx.restore();
}
