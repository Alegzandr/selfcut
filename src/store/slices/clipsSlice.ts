import type { StoreSet, StoreGet, SliceHelpers } from '../sliceHelpers';
import type { ClipPatch, EditorState, MediaPlacement } from '../editorState';
import {
  Clip,
  ClipAnimation,
  Channel,
  ClipColor,
  ClipCurves,
  ClipLocalAdjust,
  ClipTransform,
  MaskMotion,
  MaskMotionProp,
  MediaAsset,
  MediaClip,
  Project,
  Track,
  isTrackPlayable,
} from '../../types';
import {
  DEFAULT_TEXT_SIZE_FRAC,
  DEFAULT_TRANSFORM,
  animatedProps,
  clipDurationMs,
  clipEndMs,
  cloneClip,
  shiftClipAnimation,
  curvesAreIdentity,
  delegatedLinkIds,
  keyframesOf,
  outputDimensions,
  removeKeyframe,
  sampleChannel,
  scaleClipAnimation,
  setKeyframe,
  staticValueOf,
  writeChannel,
  hasVelocity,
  rampDurationMs,
  rateAt,
  shiftVelocity,
  sourceOffsetAtTimeline,
  timelineAtSourceOffset,
  gapAt,
  timelineGapAt,
  type TrackGap,
} from '../../model';
import type { TrackHost } from '../projectOps';
import { uid } from '../../lib/id';
import { razorClip } from '../razor';
import {
  NEW_TRACK_TARGET,
  ensureTrack,
  findClip,
  insertTrack,
  linkedPartnerIds,
  patchClips,
  sourceLinkedIds,
  withLinkedIds,
} from '../projectOps';
import { clamp } from '../../lib/time';
import { announce } from '../../lib/a11yBus';
import { MAX_CLIP_SPEED, MIN_CLIP_DURATION_MS, MIN_CLIP_SPEED } from '../../app/config';

import { t as translate } from '../../i18n';
import { CAPTION_WIDTH, CAPTION_Y } from '../../model/captions';

/**
 * Overlapping (and touching) spans folded into one, latest first.
 *
 * Two clips deleted over the same seconds on two lanes are ONE span of timeline
 * to remove, not two: shifting by the sum would pull everything after the edit
 * a whole clip too far left. Latest first because the callers apply them in
 * that order - a span removed on the right leaves everything to its left where
 * it was measured.
 */
function mergeSpans(spans: TrackGap[]): TrackGap[] {
  const sorted = [...spans].sort((a, b) => a.startMs - b.startMs);
  const merged: TrackGap[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span.startMs <= last.endMs) last.endMs = Math.max(last.endMs, span.endMs);
    else merged.push({ ...span });
  }
  return merged.reverse();
}

/**
 * The `laneIndex`-th audio track of a timeline, creating enough audio tracks to
 * reach it. A multi-track video explodes onto parallel audio lanes (one per
 * source track), so its extracted clips never overlap or fight for a lane.
 * Mutates `host` (called on the withHistory draft).
 */
function ensureAudioLane(host: TrackHost, laneIndex: number): Track {
  let audioTracks = host.tracks.filter((t) => t.kind === 'audio');
  while (audioTracks.length <= laneIndex) {
    insertTrack(host, { id: uid('track'), kind: 'audio', clips: [] });
    audioTracks = host.tracks.filter((t) => t.kind === 'audio');
  }
  return audioTracks[laneIndex]!;
}

/** An extracted-audio clip for one source track, aligned with its video partner. */
function buildAudioClip(
  assetId: string,
  trackId: string,
  start: number,
  source: { inMs: number; outMs: number },
  linkId: string,
  audioTrackIndex: number,
): Clip {
  return {
    kind: 'media',
    id: uid('clip'),
    assetId,
    trackId,
    timelineStartMs: start,
    sourceInMs: source.inMs,
    sourceOutMs: source.outMs,
    speed: 1,
    volume: 1,
    fadeInMs: 0,
    fadeOutMs: 0,
    linkId,
    audioTrackIndex,
  };
}

/** The part of an asset a placement asks for: the whole of it by default. */
function sourceWindow(asset: MediaAsset, options?: MediaPlacement): { inMs: number; outMs: number } {
  return { inMs: options?.sourceInMs ?? 0, outMs: options?.sourceOutMs ?? asset.durationMs };
}

/**
 * Lay a generated clip (title, solid, shape) on its lane and return the lane.
 *
 * Topmost video track with the interval free: these are overlays, and one must
 * not crossfade with the footage it sits on. Otherwise a new track is stacked at
 * the top so the overlay is visible without reordering. A lane asked for by name
 * is taken as it is, and `NEW_TRACK_TARGET` always opens one.
 */
function overlayTrack(host: TrackHost, start: number, durMs: number, trackId?: string): Track {
  const named = trackId ? host.tracks.find((t) => t.id === trackId && t.kind === 'video') : undefined;
  if (named) return named;
  const free =
    trackId === NEW_TRACK_TARGET
      ? undefined
      : host.tracks.find(
          (t) =>
            t.kind === 'video' &&
            !t.locked &&
            t.clips.every((c) => clipEndMs(c) <= start || c.timelineStartMs >= start + durMs),
        );
  if (free) return free;
  const track: Track = { id: uid('track'), kind: 'video', clips: [] };
  insertTrack(host, track, { atTop: true });
  return track;
}

/** How long a generated clip lasts when nobody says. */
const GENERATED_CLIP_MS = 3000;

/**
 * The lowest start among clips, so a group shift can be clamped as one
 * (`delta >= -lowest`) instead of each member stopping at 0 on its own, which
 * would tear a linked partner that starts earlier out of sync.
 */
function lowestStart(p: Project, clipIds: string[]): number {
  let lowest = Infinity;
  for (const id of clipIds) {
    const c = findClip(p, id)?.clip;
    if (c) lowest = Math.min(lowest, c.timelineStartMs);
  }
  return lowest;
}

/** Copy-on-write edits shifting each clip's start by `delta` (clamped ≥ 0). */
function shiftEdits(clipIds: string[], delta: number): Map<string, (c: Clip) => Clip> {
  const edits = new Map<string, (c: Clip) => Clip>();
  for (const id of clipIds) {
    edits.set(id, (c) => {
      const next = Math.max(0, c.timelineStartMs + delta);
      return next === c.timelineStartMs ? c : { ...c, timelineStartMs: next };
    });
  }
  return edits;
}

/**
 * Source ms (from `sourceInMs`) that `localMs` of the clip's timeline span
 * covers, and its inverse. Flat `speed` for most clips; an unlocked velocity
 * ramp sets the clip's length itself, so its edges map through the ramp - and
 * past either end of the window, at the rate the ramp holds there.
 */
function sourceOffsetAt(clip: Clip, localMs: number): number {
  if (!hasVelocity(clip) || clip.velocityLocked) return localMs * clip.speed;
  if (localMs < 0) return localMs * rateAt(clip, 0);
  const durMs = rampDurationMs(clip);
  const span = clip.sourceOutMs - clip.sourceInMs;
  if (localMs > durMs) return span + (localMs - durMs) * rateAt(clip, span);
  return sourceOffsetAtTimeline(clip, localMs);
}

/** Clip-local time (ms) at which a source offset plays: the inverse of `sourceOffsetAt`. */
export function localAtSourceOffset(clip: Clip, offsetMs: number): number {
  if (!hasVelocity(clip) || clip.velocityLocked) return offsetMs / clip.speed;
  if (offsetMs < 0) return offsetMs / rateAt(clip, 0);
  const span = clip.sourceOutMs - clip.sourceInMs;
  if (offsetMs > span) return rampDurationMs(clip) + (offsetMs - span) / rateAt(clip, span);
  return timelineAtSourceOffset(clip, offsetMs);
}

/** Resolve a patch against the clip it is about to land on. */
function resolvePatch(patch: ClipPatch, clip: Clip): Partial<Clip> {
  return typeof patch === 'function' ? patch(clip) : patch;
}

export function createClipsSlice(
  set: StoreSet,
  get: StoreGet,
  { withHistory, pruneSelection, targetsOf, lanes, setLanes, withLanes, host }: SliceHelpers,
): Pick<
  EditorState,
  | 'addClipFromAsset'
  | 'addClipFromAssetAt'
  | 'addTextClip'
  | 'addSolidClip'
  | 'addShapeClip'
  | 'updateClip'
  | 'updateClipCommitted'
  | 'applyClipFraming'
  | 'setClipVolumes'
  | 'updateClipTransformLive'
  | 'updateClipColorLive'
  | 'setClipCurves'
  | 'setClipChromaKey'
  | 'setClipMask'
  | 'setClipMaskMotionLive'
  | 'toggleClipMaskMotionKeyframe'
  | 'addClipRedaction'
  | 'setClipRedaction'
  | 'removeClipRedaction'
  | 'setClipRedactionMotionLive'
  | 'toggleClipRedactionMotionKeyframe'
  | 'addClipLocalAdjust'
  | 'setClipLocalAdjust'
  | 'removeClipLocalAdjust'
  | 'setClipLocalAdjustColorLive'
  | 'toggleClipLocalAdjustColorKeyframe'
  | 'setClipLocalAdjustMotionLive'
  | 'toggleClipLocalAdjustMotionKeyframe'
  | 'toggleClipKeyframe'
  | 'moveClipKeyframes'
  | 'setClipKeyframesEase'
  | 'moveClip'
  | 'moveClipToNewTrack'
  | 'moveClips'
  | 'trimClip'
  | 'stretchClip'
  | 'slipClip'
  | 'cloneClipsForDrag'
  | 'splitAtPlayhead'
  | 'closeGap'
  | 'closeGapsAtPlayhead'
  | 'moveSelectionToTrack'
  | 'deleteClip'
  | 'deleteClips'
  | 'duplicateClips'
  | 'unlinkClip'
  | 'linkClips'
  | 'punchZoomSelected'
  | 'addSubtitleClips'
  | 'applyStreamLayout'
  | 'setCropEditing'
  | 'attachAudioTrack'
> {
  /**
   * The same copy-on-write edit, aimed at every clip this edit reaches: the
   * control names the primary clip, but a multi-selection takes the change as
   * a whole. The edit runs per clip, so it must read the clip it is given
   * rather than close over the primary's values.
   */
  const spread = (clipId: string, edit: (c: Clip) => Clip) =>
    new Map(targetsOf(clipId).map((id) => [id, edit] as const));

  /**
   * Whether the playhead falls inside `clip`. A keyframe is written at a
   * clip-local time, so a selected clip the playhead has already passed has no
   * instant to write at: it keeps its animation instead of taking a key beyond
   * its own edges.
   */
  const spansPlayhead = (clip: Clip, timelineMs: number) => {
    const local = timelineMs - clip.timelineStartMs;
    return local >= 0 && local <= clipDurationMs(clip);
  };

  /**
   * One local-adjustment region, patched in place on a copy of its clip.
   *
   * Every regional edit is the same three steps - find the region by id, work
   * out the fields that change, rebuild the list around it - and each of them
   * has a reason to bail out halfway (no such region, a playhead outside the
   * clip). Returning null from `edit` is that bail-out, and it leaves the clip
   * reference-equal so the store's subscribers see nothing happened.
   */
  const patchAdjust = (
    c: Clip,
    adjustId: string,
    edit: (target: ClipLocalAdjust) => Partial<ClipLocalAdjust> | null,
  ): Clip => {
    const list = c.localAdjusts;
    const target = list?.find((a) => a.id === adjustId);
    if (!list || !target) return c;
    const patch = edit(target);
    if (!patch) return c;
    return {
      ...c,
      localAdjusts: list.map((a) => (a.id === adjustId ? { ...a, ...patch } : a)),
    } as Clip;
  };

  /**
   * Close a set of gaps, one per track, as one undo step: every clip on the
   * track that starts at or after the gap's end slides left by its length.
   * Ripple deletion's own rule, so the two cannot disagree about what
   * "closing" a track means.
   */
  const closeGaps = (gaps: { trackId: string; gap: TrackGap }[]): void => {
    if (gaps.length === 0) return;
    withHistory((p) => {
      for (const { trackId, gap } of gaps) {
        const track = lanes(p).find((tr) => tr.id === trackId);
        if (!track) continue;
        const span = gap.endMs - gap.startMs;
        for (const clip of track.clips) {
          if (clip.timelineStartMs >= gap.endMs) clip.timelineStartMs -= span;
        }
      }
    });
    announce('a11y.announce.gapClosed', { count: gaps.length });
  };

  /**
   * Take a span out of the whole timeline: every clip on every unlocked track
   * that starts at or after `startMs` slides left by the span's length.
   *
   * The all-tracks half of the ripple preference (see `rippleAcrossTracks`).
   * Every one of them moves by the SAME amount, which is the whole point: two
   * lanes that were in step with each other before the edit still are after it.
   * That is also why nothing is clamped to the edit point - a clip that was
   * running while the deleted span played keeps its distance to what follows
   * it, and if that lands it on top of something earlier on its own lane, the
   * overlap policy every committed edit goes through settles it.
   *
   * Applied right-to-left by the callers that remove several spans at once, so
   * each span is still measured in the timeline the one before it left behind.
   * Locked tracks are pinned by definition and never move.
   */
  const removeSpan = (p: Project, startMs: number, endMs: number): void => {
    const span = endMs - startMs;
    if (span <= 0) return;
    for (const track of lanes(p)) {
      if (track.locked) continue;
      for (const clip of track.clips) {
        if (clip.timelineStartMs >= startMs) {
          clip.timelineStartMs = Math.max(0, clip.timelineStartMs - span);
        }
      }
    }
  };

  /** `closeGaps` for the all-tracks ripple: one span, every unlocked track. */
  const closeTimelineGap = (gap: TrackGap): void => {
    withHistory((p) => removeSpan(p, gap.startMs, gap.endMs));
    announce('a11y.announce.gapClosed', { count: 1 });
  };

  return {
    addClipFromAsset: (assetId, options) => {
      const asset = get().assets[assetId];
      if (!asset) return;
      // A video that carries audio lands as an A/V-linked group: the picture on a
      // video track, and EVERY source audio track split onto its own audio lane
      // so each can be edited independently while staying tied to the video.
      // A video multiplexing several audio tracks (VO + dub, commentary, discrete
      // channels) explodes into one linked audio clip per track.
      // Undecodable tracks get no lane: they would lay down a silent clip with
      // no waveform. Transcoding one adds its lane afterwards.
      const audioTracks = asset.audioTracks.filter(isTrackPlayable);
      const silent = options?.withAudio === false;
      const splitAudio = asset.kind === 'video' && audioTracks.length > 0 && !silent;
      const source = sourceWindow(asset, options);
      let newClipId = '';
      withHistory((p) => {
        const trackEnd = (t: Track) => t.clips.reduce((max, c) => Math.max(max, clipEndMs(c)), 0);
        // Stills are picture content: they land on video tracks like footage.
        const track = ensureTrack(host(p), asset.kind === 'audio' ? 'audio' : 'video');
        const audioLanes = splitAudio ? audioTracks.map((_, i) => ensureAudioLane(host(p), i)) : [];
        // The group shares one start, placed past the end of the video track AND
        // every audio lane it touches, so no side overlaps and gets nudged
        // independently (which would desync the group).
        const start = Math.max(trackEnd(track), ...audioLanes.map(trackEnd));
        const linkId = splitAudio ? uid('link') : undefined;
        const clip: Clip = {
          kind: 'media',
          id: uid('clip'),
          assetId,
          trackId: track.id,
          timelineStartMs: start,
          sourceInMs: source.inMs,
          sourceOutMs: source.outMs,
          speed: 1,
          volume: silent ? 0 : 1,
          fadeInMs: 0,
          fadeOutMs: 0,
          ...(linkId ? { linkId } : {}),
        };
        newClipId = clip.id;
        track.clips.push(clip);
        if (splitAudio && linkId) {
          audioTracks.forEach((info, i) => {
            audioLanes[i]!.clips.push(
              buildAudioClip(assetId, audioLanes[i]!.id, start, source, linkId, info.index),
            );
          });
        }
      });
      set({ selectedClipId: newClipId, selectedClipIds: [newClipId] });
    },

    addClipFromAssetAt: (assetId, timelineMs, targetTrackId, options) => {
      const asset = get().assets[assetId];
      if (!asset) return;
      const audioTracks = asset.audioTracks.filter(isTrackPlayable);
      const silent = options?.withAudio === false;
      const splitAudio = asset.kind === 'video' && audioTracks.length > 0 && !silent;
      const source = sourceWindow(asset, options);
      const newClipId = uid('clip');
      const start = Math.max(0, timelineMs);
      // The dropped clip keeps its position (priority) when overlaps settle.
      withHistory((p) => {
        const track = ensureTrack(host(p), asset.kind === 'audio' ? 'audio' : 'video', targetTrackId);
        const linkId = splitAudio ? uid('link') : undefined;
        track.clips.push({
          kind: 'media',
          id: newClipId,
          assetId,
          trackId: track.id,
          timelineStartMs: start,
          sourceInMs: source.inMs,
          sourceOutMs: source.outMs,
          speed: 1,
          volume: silent ? 0 : 1,
          fadeInMs: 0,
          fadeOutMs: 0,
          ...(linkId ? { linkId } : {}),
        });
        if (splitAudio && linkId) {
          // Every extracted audio track drops at the same instant, each on its
          // own lane so a multi-track source lands as parallel audio clips.
          audioTracks.forEach((info, i) => {
            const lane = ensureAudioLane(host(p), i);
            lane.clips.push(
              buildAudioClip(assetId, lane.id, start, source, linkId, info.index),
            );
          });
        }
      }, newClipId);
      set({ selectedClipId: newClipId, selectedClipIds: [newClipId] });
    },

    attachAudioTrack: (assetId, audioTrackIndex) => {
      const asset = get().assets[assetId];
      if (!asset) return;
      // The lane a track owns is its rank among the playable ones, matching how
      // addClipFromAsset lays a multi-track source out.
      const lane = asset.audioTracks.filter(isTrackPlayable).findIndex(
        (tr) => tr.index === audioTrackIndex,
      );
      if (lane < 0) return;
      withHistory((p) => {
        const isThisAsset = (c: Clip): c is MediaClip =>
          c.kind === 'media' && c.assetId === assetId;
        // Snapshot the picture clips first: pushing into a lane while iterating
        // would revisit the clips being added.
        const placed = lanes(p)
          .filter((tr) => tr.kind === 'video')
          .flatMap((tr) => tr.clips)
          .filter(isThisAsset);
        if (placed.length === 0) return;
        // Re-running a transcode must not lay a second copy of the same sound.
        const existing = new Set(
          lanes(p)
            .filter((tr) => tr.kind === 'audio')
            .flatMap((tr) => tr.clips)
            .filter(isThisAsset)
            .map((c) => `${c.linkId ?? ''}#${c.audioTrackIndex ?? ''}`),
        );
        const laneTrack = ensureAudioLane(host(p), lane);
        for (const clip of placed) {
          // An unlinked picture clip gets a group id now so its new sound stays
          // tied to it through moves and trims.
          const linkId = clip.linkId ?? uid('link');
          clip.linkId = linkId;
          if (existing.has(`${linkId}#${audioTrackIndex}`)) continue;
          laneTrack.clips.push({
            ...buildAudioClip(
              assetId,
              laneTrack.id,
              clip.timelineStartMs,
              // The picture clip's trim, and its speed below, or the sound would
              // run against a cut made before the track existed.
              { inMs: clip.sourceInMs, outMs: clip.sourceOutMs },
              linkId,
              audioTrackIndex,
            ),
            speed: clip.speed,
          });
        }
      });
    },

    addTextClip: (options) => {
      const { currentTimeMs } = get();
      const newClipId = uid('clip');
      const durMs = options?.durationMs ?? GENERATED_CLIP_MS;
      withHistory((p) => {
        const start = Math.max(0, currentTimeMs);
        const track = overlayTrack(host(p), start, durMs, options?.trackId);
        track.clips.push({
          kind: 'text',
          id: newClipId,
          assetId: '',
          trackId: track.id,
          timelineStartMs: start,
          sourceInMs: 0,
          sourceOutMs: durMs,
          speed: 1,
          volume: 1,
          fadeInMs: 0,
          fadeOutMs: 0,
          text: { content: translate('clip.defaultText'), color: '#ffffff', sizeFrac: DEFAULT_TEXT_SIZE_FRAC, bold: true },
        });
      }, newClipId);
      set({ selectedClipId: newClipId, selectedClipIds: [newClipId] });
    },

    addSolidClip: (kind, options) => {
      const { currentTimeMs } = get();
      const newClipId = uid('clip');
      const durMs = options?.durationMs ?? GENERATED_CLIP_MS;
      withHistory((p) => {
        const start = Math.max(0, currentTimeMs);
        const track = overlayTrack(host(p), start, durMs, options?.trackId);
        track.clips.push({
          kind: 'solid',
          id: newClipId,
          assetId: '',
          trackId: track.id,
          timelineStartMs: start,
          sourceInMs: 0,
          sourceOutMs: durMs,
          speed: 1,
          volume: 1,
          fadeInMs: 0,
          fadeOutMs: 0,
          solid:
            kind === 'color'
              ? { kind, color: '#6366f1' }
              : { kind, color: '#7c3aed', color2: '#ec4899', angle: 45 },
        });
      }, newClipId);
      set({ selectedClipId: newClipId, selectedClipIds: [newClipId] });
    },

    addShapeClip: (shape, center, options) => {
      const { currentTimeMs } = get();
      const newClipId = uid('clip');
      const durMs = options?.durationMs ?? GENERATED_CLIP_MS;
      withHistory((p) => {
        const start = Math.max(0, currentTimeMs);
        const track = overlayTrack(host(p), start, durMs, options?.trackId);
        track.clips.push({
          kind: 'shape',
          id: newClipId,
          assetId: '',
          trackId: track.id,
          timelineStartMs: start,
          sourceInMs: 0,
          sourceOutMs: durMs,
          speed: 1,
          volume: 1,
          fadeInMs: 0,
          fadeOutMs: 0,
          shape,
          // The drawn centre. Scale stays 1 so the corner handles and the
          // inspector read 100% on a freshly drawn shape.
          transform: { ...DEFAULT_TRANSFORM, x: center.x, y: center.y },
        });
      }, newClipId);
      set({ selectedClipId: newClipId, selectedClipIds: [newClipId] });
    },

    updateClip: (clipId, patch) => {
      const p = get().project;
      const edits = spread(clipId, (c: Clip): Clip => ({ ...c, ...resolvePatch(patch, c) }) as Clip);
      // A live ramp drag retimes the clip on every pointer move, so its linked
      // partners have to follow now rather than at commit - otherwise the sound
      // sits at the old length for the whole drag and snaps at the end.
      for (const id of [...edits.keys()]) {
        const found = findClip(p, id);
        if (!found) continue;
        const fields = resolvePatch(patch, found.clip);
        if (!('velocity' in fields) && !('velocityLocked' in fields)) continue;
        for (const pid of linkedPartnerIds(p, id)) {
          if (edits.has(pid)) continue;
          edits.set(pid, (c: Clip): Clip => ({
            ...c,
            ...('velocity' in fields ? { velocity: fields.velocity } : null),
            ...('velocityLocked' in fields ? { velocityLocked: fields.velocityLocked } : null),
          }) as Clip);
        }
      }
      // The spread preserves the clip's discriminant `kind`; the cast tells TS
      // the patched object is still a valid Clip (a Partial<Clip> spread widens).
      set({ project: patchClips(p, edits) });
    },

    updateClipCommitted: (clipId, patch) => {
      const ids = targetsOf(clipId);
      withHistory((p) => {
        for (const id of ids) {
          const found = findClip(p, id);
          if (!found) continue;
          const fields = resolvePatch(patch, found.clip);
          Object.assign(found.clip, fields);
          // Anything that changes a clip's timeline duration has to reach its
          // linked partners, or picture and sound drift apart immediately: the
          // flat speed, and the velocity ramp with the lock that decides
          // whether that ramp stretches the clip at all.
          for (const pid of linkedPartnerIds(p, id)) {
            const partner = findClip(p, pid);
            if (!partner) continue;
            if (fields.speed !== undefined) partner.clip.speed = fields.speed;
            if ('velocity' in fields) partner.clip.velocity = fields.velocity;
            if ('velocityLocked' in fields) partner.clip.velocityLocked = fields.velocityLocked;
          }
        }
      });
    },

    applyClipFraming: (entries) => {
      if (entries.length === 0) return;
      withHistory((p) => {
        for (const { clipId, transform, widthFrac } of entries) {
          const found = findClip(p, clipId);
          if (!found) continue;
          found.clip.transform = structuredClone(transform);
          if (widthFrac !== undefined && found.clip.kind === 'text') found.clip.text.widthFrac = widthFrac;
        }
      });
    },

    setClipVolumes: (volumes) => {
      const entries = Object.entries(volumes);
      if (entries.length === 0) return;
      withHistory((p) => {
        for (const [id, volume] of entries) {
          const found = findClip(p, id);
          if (found) found.clip.volume = volume;
        }
      });
    },

    updateClipTransformLive: (clipId, patch, timelineMs) =>
      set({
        project: patchClips(
          get().project,
          spread(clipId, (c: Clip): Clip => {
            const local = timelineMs - c.timelineStartMs;
            const canKey = spansPlayhead(c, timelineMs);
            let animation: ClipAnimation | undefined = c.animation;
            let transform = c.transform ?? DEFAULT_TRANSFORM;
            let transformChanged = false;
            for (const [key, value] of Object.entries(patch)) {
              if (value === undefined) continue;
              const prop = key as 'x' | 'y' | 'scale' | 'scaleX' | 'scaleY' | 'rotation';
              const existing = animation?.[prop];
              if (existing && existing.length) {
                // Already animated: write/update the keyframe at the playhead.
                if (canKey) {
                  animation = { ...animation, [prop]: setKeyframe(existing, local, value) };
                }
              } else {
                transform = { ...transform, [prop]: value };
                transformChanged = true;
              }
            }
            return { ...c, transform: transformChanged ? transform : c.transform, animation } as Clip;
          }),
        ),
      }),

    updateClipColorLive: (clipId, prop, value, timelineMs) =>
      set({
        project: patchClips(
          get().project,
          spread(clipId, (c: Clip): Clip => {
            const next = { ...c } as Clip;
            const existing = keyframesOf(next, prop);
            // Same rule as the transform sliders: once a parameter animates,
            // dragging it writes the key under the playhead rather than a
            // constant that would silently wipe the animation.
            if (existing && !spansPlayhead(c, timelineMs)) return c;
            writeChannel(
              next,
              prop,
              existing ? setKeyframe(existing, timelineMs - c.timelineStartMs, value) : value,
            );
            return next;
          }),
        ),
      }),

    setClipCurves: (clipId, curves) =>
      set({
        project: patchClips(
          get().project,
          spread(clipId, (c: Clip): Clip => {
            const color: ClipColor = { ...(c.color ?? {}) };
            if (!curves || curvesAreIdentity(curves)) delete color.curves;
            else color.curves = curves as ClipCurves;
            const nextColor = Object.keys(color).length ? color : undefined;
            return { ...c, color: nextColor } as Clip;
          }),
        ),
      }),

    setClipChromaKey: (clipId, key) =>
      set({
        project: patchClips(
          get().project,
          spread(clipId, (c: Clip): Clip => {
            const color: ClipColor = { ...(c.color ?? {}) };
            if (!key) delete color.chromaKey;
            else color.chromaKey = key;
            const nextColor = Object.keys(color).length ? color : undefined;
            return { ...c, color: nextColor } as Clip;
          }),
        ),
      }),

    setClipMask: (clipId, mask) =>
      set({
        project: patchClips(
          get().project,
          spread(clipId, (c: Clip): Clip => ({ ...c, mask: mask ?? undefined }) as Clip),
        ),
      }),

    setClipMaskMotionLive: (clipId, prop, value, timelineMs) =>
      set({
        project: patchClips(
          get().project,
          spread(clipId, (c: Clip): Clip => {
            const mask = c.mask;
            if (!mask) return c;
            const local = timelineMs - c.timelineStartMs;
            const motion: MaskMotion = { ...(mask.motion ?? {}) };
            const ch = motion[prop];
            // Same rule as the colour/transform sliders: once the axis is
            // animated, a drag writes the key under the playhead instead of a
            // constant that would wipe the animation.
            if (Array.isArray(ch) && ch.length) {
              if (!spansPlayhead(c, timelineMs)) return c;
              motion[prop] = setKeyframe(ch, local, value);
            } else {
              motion[prop] = value;
            }
            return { ...c, mask: { ...mask, motion } } as Clip;
          }),
        ),
      }),

    toggleClipMaskMotionKeyframe: (clipId, prop, timelineMs) => {
      const ids = targetsOf(clipId);
      withHistory((p) => {
        // The diamond reads the addressed clip, so its outcome - animate or
        // de-animate - is the one the whole selection follows. Toggling each
        // clip against its own state would leave a mixed selection flipping
        // back and forth forever.
        const lead = findClip(p, clipId)?.clip;
        const leadCh = lead?.mask?.motion?.[prop];
        if (!lead) return;
        const removing =
          Array.isArray(leadCh) &&
          leadCh.some((k) => Math.abs(k.t - (timelineMs - lead.timelineStartMs)) < 1);
        const identity: Record<MaskMotionProp, number> = { tx: 0, ty: 0, scale: 1, rotation: 0 };
        for (const id of ids) {
          const clip = findClip(p, id)?.clip;
          const mask = clip?.mask;
          if (!clip || !mask || !spansPlayhead(clip, timelineMs)) continue;
          const local = timelineMs - clip.timelineStartMs;
          const motion: MaskMotion = { ...(mask.motion ?? {}) };
          const ch = motion[prop];
          if (Array.isArray(ch) && ch.length) {
            // A key on the playhead is removed; otherwise one is added holding
            // the current sampled value, so toggling never makes the mask jump.
            motion[prop] = removing
              ? removeKeyframe(ch, local)
              : setKeyframe(ch, local, sampleChannel(ch, local));
          } else {
            if (removing) continue;
            const cur = typeof ch === 'number' ? ch : identity[prop];
            motion[prop] = setKeyframe([], local, cur);
          }
          clip.mask = { ...mask, motion };
        }
      });
    },

    addClipRedaction: (clipId, redaction) => {
      const id = uid();
      withHistory((p) => {
        const clip = findClip(p, clipId)?.clip;
        if (!clip) return;
        // Appended, so the list reads in the order the regions were added and a
        // new one never renumbers the ones already on screen.
        clip.redactions = [...(clip.redactions ?? []), { ...redaction, id }];
      });
      return id;
    },

    /**
     * Aimed at one redaction on one clip, never spread across the selection:
     * region ids are per clip, so "the same region" does not exist on a second
     * clip to apply the edit to.
     */
    setClipRedaction: (clipId, redactionId, patch) =>
      set({
        project: patchClips(
          get().project,
          new Map([
            [
              clipId,
              (c: Clip): Clip => {
                const list = c.redactions;
                if (!list?.some((r) => r.id === redactionId)) return c;
                return {
                  ...c,
                  redactions: list.map((r) => (r.id === redactionId ? { ...r, ...patch } : r)),
                } as Clip;
              },
            ],
          ]),
        ),
      }),

    removeClipRedaction: (clipId, redactionId) => {
      withHistory((p) => {
        const clip = findClip(p, clipId)?.clip;
        if (!clip?.redactions) return;
        const left = clip.redactions.filter((r) => r.id !== redactionId);
        // Dropped entirely rather than left as `[]`: an empty list would send
        // every frame of the clip through the redaction scratch for nothing.
        clip.redactions = left.length ? left : undefined;
      });
      if (get().selectedRedactionId === redactionId) set({ selectedRedactionId: null });
    },

    setClipRedactionMotionLive: (clipId, redactionId, prop, value, timelineMs) =>
      set({
        project: patchClips(
          get().project,
          new Map([
            [
              clipId,
              (c: Clip): Clip => {
                const list = c.redactions;
                const target = list?.find((r) => r.id === redactionId);
                if (!list || !target) return c;
                const local = timelineMs - c.timelineStartMs;
                const motion: MaskMotion = { ...(target.motion ?? {}) };
                const ch = motion[prop];
                // Same rule as the mask motion sliders: once the axis animates,
                // a drag writes the key under the playhead rather than a
                // constant that would wipe the tracked motion.
                if (Array.isArray(ch) && ch.length) {
                  if (!spansPlayhead(c, timelineMs)) return c;
                  motion[prop] = setKeyframe(ch, local, value);
                } else {
                  motion[prop] = value;
                }
                return {
                  ...c,
                  redactions: list.map((r) => (r.id === redactionId ? { ...r, motion } : r)),
                } as Clip;
              },
            ],
          ]),
        ),
      }),

    toggleClipRedactionMotionKeyframe: (clipId, redactionId, prop, timelineMs) => {
      withHistory((p) => {
        const clip = findClip(p, clipId)?.clip;
        const list = clip?.redactions;
        const target = list?.find((r) => r.id === redactionId);
        if (!clip || !list || !target || !spansPlayhead(clip, timelineMs)) return;
        const local = timelineMs - clip.timelineStartMs;
        const identity: Record<MaskMotionProp, number> = { tx: 0, ty: 0, scale: 1, rotation: 0 };
        const motion: MaskMotion = { ...(target.motion ?? {}) };
        const ch = motion[prop];
        if (Array.isArray(ch) && ch.length) {
          // A key on the playhead is removed; otherwise one is added holding the
          // current sampled value, so toggling never makes the region jump.
          motion[prop] = ch.some((k) => Math.abs(k.t - local) < 1)
            ? removeKeyframe(ch, local)
            : setKeyframe(ch, local, sampleChannel(ch, local));
        } else {
          motion[prop] = setKeyframe([], local, typeof ch === 'number' ? ch : identity[prop]);
        }
        clip.redactions = list.map((r) => (r.id === redactionId ? { ...r, motion } : r));
      });
    },

    addClipLocalAdjust: (clipId, adjust) => {
      const id = uid();
      withHistory((p) => {
        const clip = findClip(p, clipId)?.clip;
        if (!clip) return;
        // Appended, and applied in list order: a region added later grades the
        // result of the ones before it, which is what the list is showing.
        clip.localAdjusts = [...(clip.localAdjusts ?? []), { ...adjust, id }];
      });
      return id;
    },

    /**
     * Aimed at one region on one clip, never spread across the selection —
     * region ids are per clip, so "the same region" does not exist elsewhere to
     * apply the edit to. Same rule as `setClipRedaction`.
     */
    setClipLocalAdjust: (clipId, adjustId, patch) =>
      set({
        project: patchClips(
          get().project,
          new Map([[clipId, (c: Clip): Clip => patchAdjust(c, adjustId, () => patch)]]),
        ),
      }),

    removeClipLocalAdjust: (clipId, adjustId) => {
      withHistory((p) => {
        const clip = findClip(p, clipId)?.clip;
        if (!clip?.localAdjusts) return;
        const left = clip.localAdjusts.filter((a) => a.id !== adjustId);
        // Dropped entirely rather than left as `[]`, so a clip that no longer
        // has regions stops going through the scratch path for nothing.
        clip.localAdjusts = left.length ? left : undefined;
      });
      if (get().selectedLocalAdjustId === adjustId) set({ selectedLocalAdjustId: null });
    },

    setClipLocalAdjustColorLive: (clipId, adjustId, prop, value, timelineMs) =>
      set({
        project: patchClips(
          get().project,
          new Map([
            [
              clipId,
              (c: Clip): Clip =>
                patchAdjust(c, adjustId, (target) => {
                  const ch = target.color[prop];
                  // Same rule as the clip's own colour sliders: once the
                  // parameter animates, a drag writes the key under the playhead
                  // rather than a constant that would wipe the animation.
                  if (Array.isArray(ch) && ch.length) {
                    if (!spansPlayhead(c, timelineMs)) return null;
                    return {
                      color: {
                        ...target.color,
                        [prop]: setKeyframe(ch, timelineMs - c.timelineStartMs, value),
                      },
                    };
                  }
                  return { color: { ...target.color, [prop]: value } };
                }),
            ],
          ]),
        ),
      }),

    toggleClipLocalAdjustColorKeyframe: (clipId, adjustId, prop, timelineMs) => {
      withHistory((p) => {
        const clip = findClip(p, clipId)?.clip;
        const list = clip?.localAdjusts;
        const target = list?.find((a) => a.id === adjustId);
        if (!clip || !list || !target || !spansPlayhead(clip, timelineMs)) return;
        const local = timelineMs - clip.timelineStartMs;
        const ch = target.color[prop];
        let next: Channel;
        if (Array.isArray(ch) && ch.length) {
          // A key on the playhead is removed; otherwise one is added holding the
          // value the parameter currently shows, so toggling never makes the
          // region jump.
          next = ch.some((k) => Math.abs(k.t - local) < 1)
            ? removeKeyframe(ch, local)
            : setKeyframe(ch, local, sampleChannel(ch, local));
        } else {
          // Every colour parameter is identity at 0, which is also its absent value.
          next = setKeyframe([], local, typeof ch === 'number' ? ch : 0);
        }
        clip.localAdjusts = list.map((a) =>
          a.id === adjustId ? { ...a, color: { ...a.color, [prop]: next } } : a,
        );
      });
    },

    setClipLocalAdjustMotionLive: (clipId, adjustId, prop, value, timelineMs) =>
      set({
        project: patchClips(
          get().project,
          new Map([
            [
              clipId,
              (c: Clip): Clip =>
                patchAdjust(c, adjustId, (target) => {
                  const motion: MaskMotion = { ...(target.motion ?? {}) };
                  const ch = motion[prop];
                  if (Array.isArray(ch) && ch.length) {
                    if (!spansPlayhead(c, timelineMs)) return null;
                    motion[prop] = setKeyframe(ch, timelineMs - c.timelineStartMs, value);
                  } else {
                    motion[prop] = value;
                  }
                  return { motion };
                }),
            ],
          ]),
        ),
      }),

    toggleClipLocalAdjustMotionKeyframe: (clipId, adjustId, prop, timelineMs) => {
      withHistory((p) => {
        const clip = findClip(p, clipId)?.clip;
        const list = clip?.localAdjusts;
        const target = list?.find((a) => a.id === adjustId);
        if (!clip || !list || !target || !spansPlayhead(clip, timelineMs)) return;
        const local = timelineMs - clip.timelineStartMs;
        const identity: Record<MaskMotionProp, number> = { tx: 0, ty: 0, scale: 1, rotation: 0 };
        const motion: MaskMotion = { ...(target.motion ?? {}) };
        const ch = motion[prop];
        if (Array.isArray(ch) && ch.length) {
          motion[prop] = ch.some((k) => Math.abs(k.t - local) < 1)
            ? removeKeyframe(ch, local)
            : setKeyframe(ch, local, sampleChannel(ch, local));
        } else {
          motion[prop] = setKeyframe([], local, typeof ch === 'number' ? ch : identity[prop]);
        }
        clip.localAdjusts = list.map((a) => (a.id === adjustId ? { ...a, motion } : a));
      });
    },

    toggleClipKeyframe: (clipId, prop, timelineMs) => {
      const ids = targetsOf(clipId);
      withHistory((p) => {
        // Same rule as the mask diamond: the addressed clip decides, and the
        // rest of the selection follows that outcome.
        const lead = findClip(p, clipId)?.clip;
        if (!lead) return;
        const leadKeys = keyframesOf(lead, prop);
        const removing = !!leadKeys?.some(
          (k) => Math.abs(k.t - (timelineMs - lead.timelineStartMs)) < 1,
        );
        for (const id of ids) {
          const clip = findClip(p, id)?.clip;
          if (!clip || !spansPlayhead(clip, timelineMs)) continue;
          const local = timelineMs - clip.timelineStartMs;
          const existing = keyframesOf(clip, prop);
          if (existing) {
            // A key on the playhead is removed; otherwise one is added at the
            // value the property currently shows, so toggling never makes the
            // clip jump. Collapsing back to a constant on the last removal -
            // and where that constant has to be stored - is `writeChannel`'s
            // business.
            writeChannel(
              clip,
              prop,
              removing
                ? removeKeyframe(existing, local)
                : setKeyframe(existing, local, sampleChannel(existing, local)),
            );
          } else if (!removing) {
            // Not animated yet: enable it, seeding one keyframe at the current value.
            writeChannel(clip, prop, [{ t: local, value: staticValueOf(clip, prop) }]);
          }
        }
      });
    },

    moveClipKeyframes: (clipId, fromT, toT) =>
      set({
        project: patchClips(
          get().project,
          new Map([
            [
              clipId,
              (c: Clip): Clip => {
                const animated = animatedProps(c);
                if (!animated.length) return c;
                const dest = Math.max(0, Math.min(clipDurationMs(c), toT));
                // Cloned before mutating: `writeChannel` writes into the clip it
                // is given, and this path is outside the immer draft.
                const next = { ...c } as Clip;
                let changed = false;
                for (const { prop, keys } of animated) {
                  if (!keys.some((k) => Math.abs(k.t - fromT) < 1)) continue;
                  writeChannel(
                    next,
                    prop,
                    keys
                      .map((k) => (Math.abs(k.t - fromT) < 1 ? { ...k, t: dest } : k))
                      .sort((a, b) => a.t - b.t),
                  );
                  changed = true;
                }
                return changed ? next : c;
              },
            ],
          ]),
        ),
      }),

    setClipKeyframesEase: (clipId, atT, ease) => {
      const ids = targetsOf(clipId);
      withHistory((p) => {
        const lead = findClip(p, clipId)?.clip;
        if (!lead) return;
        // `atT` is local to the addressed clip: re-read it as a timeline instant
        // so the other selected clips re-ease the column under the SAME
        // playhead rather than at their own offset into the same number.
        const timelineMs = lead.timelineStartMs + atT;
        for (const id of ids) {
          const clip = findClip(p, id)?.clip;
          if (!clip) continue;
          const local = timelineMs - clip.timelineStartMs;
          // Both families: a column under the playhead can hold a scale key and a
          // contrast key, and the picker re-eases the column, not one of them.
          for (const { keys } of animatedProps(clip)) {
            const k = keys.find((kk) => Math.abs(kk.t - local) < 1);
            if (!k) continue;
            k.ease = ease;
            // A custom curve wins over `ease` at sample time, so a named preset
            // has to clear it - see `setSelectedKeyframesEase`.
            delete k.bezier;
          }
        }
      });
    },

    moveClip: (clipId, timelineStartMs, targetTrackId) => {
      const p = get().project;
      const found = findClip(p, clipId);
      if (!found) return;
      const partners = linkedPartnerIds(p, clipId);
      // The group stops at t=0 as a whole: the earliest member, partner or
      // not, is the one that reaches it first.
      const delta = Math.max(
        timelineStartMs - found.clip.timelineStartMs,
        -lowestStart(p, [clipId, ...partners]),
      );
      const start = found.clip.timelineStartMs + delta;
      // Linked partners follow the same time delta, staying on their own track.
      const shiftBy = shiftEdits(partners, delta);
      const target =
        targetTrackId && targetTrackId !== found.track.id
          ? lanes(p).find((t) => t.id === targetTrackId)
          : undefined;
      if (target && target.kind === found.track.kind) {
        const moved: Clip = { ...found.clip, timelineStartMs: start, trackId: target.id };
        const tracks = lanes(p).map((t) => {
          if (t.id === found.track.id) return { ...t, clips: t.clips.filter((c) => c.id !== clipId) };
          if (t.id === target.id) return { ...t, clips: [...t.clips, moved] };
          return t;
        });
        const next: Project = withLanes(p, tracks);
        set({ project: shiftBy.size ? patchClips(next, shiftBy) : next });
        return;
      }
      if (delta === 0) return;
      const edits = new Map(shiftBy);
      edits.set(clipId, (c: Clip) => ({ ...c, timelineStartMs: start }));
      set({ project: patchClips(p, edits) });
    },

    moveClipToNewTrack: (clipId) => {
      const p = get().project;
      const found = findClip(p, clipId);
      if (!found) return;
      // Same insertion rule as an asset dropped below the last row: a video
      // lane joins the video group (array order is z-order), an audio one goes
      // to the end. The clip keeps the position the drag left it at - only its
      // lane changes.
      const track: Track = { id: uid('track'), kind: found.track.kind, clips: [] };
      const tracks = lanes(p).map((t) =>
        t.id === found.track.id ? { ...t, clips: t.clips.filter((c) => c.id !== clipId) } : t,
      );
      insertTrack({ tracks }, track);
      track.clips = [{ ...found.clip, trackId: track.id }];
      set({ project: withLanes(p, tracks) });
    },

    moveClips: (entries) => {
      const p = get().project;
      const inSet = new Set(entries.map((e) => e.clipId));
      const edits = new Map<string, (c: Clip) => Clip>();
      // How far the whole batch has to be held back so no member - nor a
      // partner dragged along - crosses t=0. Applied to every entry alike, so
      // the batch keeps its own spacing and partners stay in sync.
      let lift = 0;
      for (const { clipId, timelineStartMs } of entries) {
        const found = findClip(p, clipId);
        if (!found) continue;
        const delta = timelineStartMs - found.clip.timelineStartMs;
        const partners = linkedPartnerIds(p, clipId).filter((id) => !inSet.has(id));
        lift = Math.max(lift, -(lowestStart(p, [clipId, ...partners]) + delta));
      }
      for (const { clipId, timelineStartMs } of entries) {
        const start = Math.max(0, timelineStartMs + lift);
        edits.set(clipId, (c) => (c.timelineStartMs === start ? c : { ...c, timelineStartMs: start }));
        const found = findClip(p, clipId);
        if (!found) continue;
        // Drag a linked clip's partner along, unless it is already moving on its own.
        const delta = start - found.clip.timelineStartMs;
        for (const [id, edit] of shiftEdits(linkedPartnerIds(p, clipId), delta)) {
          if (!inSet.has(id) && !edits.has(id)) edits.set(id, edit);
        }
      }
      set({ project: patchClips(p, edits) });
    },

    trimClip: (clipId, edge, timelineMs) => {
      const assets = get().assets;
      const edit = (clip: Clip): Clip => {
        const asset = assets[clip.assetId];
        // A clip with no fixed-length media - a generated clip (text, solid,
        // shape) or a still - has no source to run out of, on either side.
        const unbounded = !asset || asset.kind === 'image';
        if (edge === 'left') {
          const proposed = Math.max(0, timelineMs);
          const sourceIn = clip.sourceInMs + sourceOffsetAt(clip, proposed - clip.timelineStartMs);
          if (unbounded && sourceIn < 0) {
            // Nothing to reveal, so the left edge LENGTHENS the clip instead of
            // stopping at source 0: keep the right edge and the source window's
            // head where they are, and grow the window to cover the new span.
            const endMs = clipEndMs(clip);
            const start = Math.min(proposed, endMs - MIN_CLIP_DURATION_MS);
            if (start === clip.timelineStartMs) return clip;
            // Clip-local t = 0 moves with the left edge, so the animation moves
            // the other way to stay on the frames it was authored on.
            return shiftClipAnimation(
              {
                ...clip,
                timelineStartMs: start,
                sourceInMs: 0,
                sourceOutMs: (endMs - start) * clip.speed,
              },
              clip.timelineStartMs - start,
            );
          }
          const maxIn =
            clip.sourceInMs + sourceOffsetAt(clip, clipDurationMs(clip) - MIN_CLIP_DURATION_MS);
          const clamped = clamp(sourceIn, 0, maxIn);
          if (clamped === clip.sourceInMs) return clip;
          const shift = localAtSourceOffset(clip, clamped - clip.sourceInMs);
          // Ramp keys are source offsets from `sourceInMs`, so they move the
          // other way to the window's head - and keys pushed negative are kept,
          // not dropped: they still shape the curve inside the window, which is
          // what makes a trim slip the ramp instead of flattening its opening.
          const velocity = clip.velocity?.length
            ? shiftVelocity(clip.velocity, clamped - clip.sourceInMs)
            : clip.velocity;
          return shiftClipAnimation(
            {
              ...clip,
              timelineStartMs: clip.timelineStartMs + shift,
              sourceInMs: clamped,
              velocity,
            },
            -shift,
          );
        }
        let sourceOut = clip.sourceInMs + sourceOffsetAt(clip, timelineMs - clip.timelineStartMs);
        // A still has no intrinsic duration: its clips stretch without bound.
        const maxOut = unbounded ? Infinity : asset.durationMs;
        sourceOut = clamp(sourceOut, clip.sourceInMs + sourceOffsetAt(clip, MIN_CLIP_DURATION_MS), maxOut);
        if (sourceOut === clip.sourceOutMs) return clip;
        return { ...clip, sourceOutMs: sourceOut };
      };
      const p = get().project;
      // Linked partners share the source geometry, so the same edit trims the
      // extracted audio in lockstep with the video (and vice versa).
      const edits = new Map<string, (c: Clip) => Clip>([[clipId, edit]]);
      for (const id of sourceLinkedIds(p, clipId)) edits.set(id, edit);
      set({ project: patchClips(p, edits) });
    },

    stretchClip: (clipId, edge, timelineMs) => {
      const p = get().project;
      const found = findClip(p, clipId);
      if (!found) return;
      const base = found.clip;
      const asset = get().assets[base.assetId];
      // Only timed media has a rate to stretch. A still or a generated clip has
      // no media clock behind it - its length is already free under a plain
      // trim, and "playing it slower" would mean nothing.
      if (base.kind !== 'media' || !asset || asset.kind === 'image') return;
      // The source window is untouched: the whole of it still plays, the drag
      // only decides how long that takes. Hence speed = source span / span
      // asked for on the timeline.
      const span = base.sourceOutMs - base.sourceInMs;
      const wantedMs =
        edge === 'right'
          ? timelineMs - base.timelineStartMs
          : clipEndMs(base) - Math.max(0, timelineMs);
      // Ramp values are multipliers of the base speed, so a ramped clip's
      // duration is still inversely proportional to it: scale the speed by how
      // far the current length is from the wanted one, and the curve's shape
      // survives the stretch untouched.
      const speed = clamp(
        hasVelocity(base)
          ? (base.speed * clipDurationMs(base)) / Math.max(wantedMs, MIN_CLIP_DURATION_MS)
          : span / Math.max(wantedMs, MIN_CLIP_DURATION_MS),
        MIN_CLIP_SPEED,
        MAX_CLIP_SPEED,
      );
      if (speed === base.speed) return;
      const edit = (clip: Clip): Clip => {
        // Clip-local time is post-speed, so a rate change rescales everything
        // measured in it: the keyframes, and the fade ramps, which keep
        // covering the same stretch of media.
        const factor = clip.speed / speed;
        const dur = (clip.sourceOutMs - clip.sourceInMs) / speed;
        // A left-edge stretch pins the clip's END - the media under the pointer
        // stays where it is and the head moves, like a left trim.
        const timelineStartMs =
          edge === 'right' ? clip.timelineStartMs : Math.max(0, clipEndMs(clip) - dur);
        return scaleClipAnimation(
          {
            ...clip,
            speed,
            timelineStartMs,
            fadeInMs: Math.min(clip.fadeInMs * factor, dur),
            fadeOutMs: Math.min(clip.fadeOutMs * factor, dur),
          },
          factor,
        );
      };
      // Linked partners share the source geometry: the extracted audio has to
      // take the same rate, or the sound drifts off the picture.
      const edits = new Map<string, (c: Clip) => Clip>([[clipId, edit]]);
      for (const id of sourceLinkedIds(p, clipId)) edits.set(id, edit);
      set({ project: patchClips(p, edits) });
    },

    slipClip: (clipId, sourceInMs) => {
      const assets = get().assets;
      // Slide the source window under a fixed timeline footprint: position and
      // duration never change, only which part of the media plays.
      const edit = (clip: Clip): Clip => {
        const asset = assets[clip.assetId];
        // A still always shows the same frame: there is nothing to slip.
        if (!asset || asset.kind === 'image') return clip;
        const span = clip.sourceOutMs - clip.sourceInMs;
        const nextIn = clamp(sourceInMs, 0, asset.durationMs - span);
        if (nextIn === clip.sourceInMs) return clip;
        return { ...clip, sourceInMs: nextIn, sourceOutMs: nextIn + span };
      };
      const p = get().project;
      // Linked partners share the source geometry: slip both sides in lockstep.
      const edits = new Map<string, (c: Clip) => Clip>([[clipId, edit]]);
      for (const id of sourceLinkedIds(p, clipId)) edits.set(id, edit);
      set({ project: patchClips(p, edits) });
    },

    cloneClipsForDrag: (clipIds) => {
      // Ctrl+drag (Vegas-style copy drag): clone the clips in place - the drag
      // then moves the clones while the originals stay put. Linked partners are
      // cloned along, re-paired under a fresh linkId per group. No history here:
      // the caller's begin/endGesture makes clone+move one undo step.
      const p = get().project;
      const all = withLinkedIds(p, clipIds);
      const idMap: Record<string, string> = {};
      const linkMap = new Map<string, string>();
      const tracks = lanes(p).map((track) => {
        const copies: Clip[] = [];
        for (const clip of track.clips) {
          if (!all.includes(clip.id)) continue;
          const copy: Clip = { ...cloneClip(clip), id: uid('clip') };
          if (clip.linkId) {
            let nextLink = linkMap.get(clip.linkId);
            if (!nextLink) {
              nextLink = uid('link');
              linkMap.set(clip.linkId, nextLink);
            }
            copy.linkId = nextLink;
          }
          idMap[clip.id] = copy.id;
          copies.push(copy);
        }
        return copies.length ? { ...track, clips: [...track.clips, ...copies] } : track;
      });
      const primaries = clipIds.map((id) => idMap[id]).filter((id): id is string => !!id);
      set({
        project: withLanes(p, tracks),
        selectedClipIds: primaries,
        selectedClipId: primaries[primaries.length - 1] ?? null,
        cropEditing: false,
        selectedRedactionId: null,
      });
      return idMap;
    },

    splitAtPlayhead: () => {
      const { currentTimeMs, selectedClipIds, project } = get();
      const selected = new Set(selectedClipIds);
      // Keep the playhead a frame away from both edges - the razor can cut on
      // any frame but the first and the last, which would produce an empty half.
      // The tolerance absorbs float drift: a frame boundary is 16.666…ms, so an
      // exactly-one-frame-in playhead must not miss the comparison by an ulp.
      const eps = MIN_CLIP_DURATION_MS / 1000;
      const crosses = (clip: Clip) =>
        currentTimeMs >= clip.timelineStartMs + MIN_CLIP_DURATION_MS - eps &&
        currentTimeMs <= clipEndMs(clip) - MIN_CLIP_DURATION_MS + eps;
      // Target: the selected clips the playhead is inside (all of them - a
      // stacked selection razors as one), otherwise every clip under it.
      const collect = (onlySelected: boolean): string[] => {
        const out: string[] = [];
        for (const track of lanes(project)) {
          for (const clip of track.clips) {
            if (crosses(clip) && (!onlySelected || selected.has(clip.id))) out.push(clip.id);
          }
        }
        return out;
      };
      let targets = selected.size ? collect(true) : [];
      if (targets.length === 0) targets = collect(false);
      // A linked clip splits together with its partner, so long as the playhead
      // crosses it too - otherwise the halves would desync.
      const targetSet = new Set(targets);
      for (const id of targets) {
        for (const pid of linkedPartnerIds(project, id)) {
          const partner = findClip(project, pid)?.clip;
          if (partner && crosses(partner)) targetSet.add(pid);
        }
      }
      if (targetSet.size === 0) return;
      withHistory((p) => {
        // Each linked group's right halves get one fresh linkId, so a split pair
        // stays paired with its own side instead of all four sharing one link.
        const relink = new Map<string, string>();
        for (const track of lanes(p)) {
          const additions: Clip[] = [];
          for (const clip of track.clips) {
            if (targetSet.has(clip.id)) additions.push(razorClip(clip, currentTimeMs, relink));
          }
          track.clips.push(...additions);
        }
      });
      announce('a11y.announce.split', { count: targetSet.size });
    },

    closeGap: (trackId, timeMs) => {
      const { project, rippleAcrossTracks } = get();
      const track = lanes(project).find((tr) => tr.id === trackId);
      if (!track || track.locked) return;
      // With the ripple on every track, the span that can be closed is the one
      // the WHOLE timeline is empty over: closing this lane's gap alone would
      // slide the others past content that is still playing there.
      const gap = rippleAcrossTracks ? timelineGapAt(host(project), timeMs) : gapAt(track, timeMs);
      if (!gap) return;
      if (rippleAcrossTracks) closeTimelineGap(gap);
      else closeGaps([{ trackId, gap }]);
    },

    closeGapsAtPlayhead: () => {
      const { project, currentTimeMs, rippleAcrossTracks } = get();
      if (rippleAcrossTracks) {
        const gap = timelineGapAt(host(project), currentTimeMs);
        if (gap) closeTimelineGap(gap);
        return;
      }
      const gaps: { trackId: string; gap: TrackGap }[] = [];
      for (const track of lanes(project)) {
        if (track.locked) continue;
        const gap = gapAt(track, currentTimeMs);
        if (gap) gaps.push({ trackId: track.id, gap });
      }
      closeGaps(gaps);
    },

    moveSelectionToTrack: (dir) => {
      const { project, selectedClipIds } = get();
      if (selectedClipIds.length === 0) return;
      const moving = new Set(selectedClipIds);
      // Destination per clip: the next unlocked lane of its own kind in that
      // direction. Resolved before touching anything, so a clip with nowhere
      // to go vetoes the whole move - a group must never split.
      const plan = new Map<string, string>();
      for (let i = 0; i < lanes(project).length; i++) {
        const track = lanes(project)[i]!;
        if (!track.clips.some((c) => moving.has(c.id))) continue;
        let target: Track | undefined;
        for (let j = i + dir; j >= 0 && j < lanes(project).length; j += dir) {
          const candidate = lanes(project)[j]!;
          if (candidate.kind === track.kind && !candidate.locked) {
            target = candidate;
            break;
          }
        }
        if (!target) return;
        for (const clip of track.clips) if (moving.has(clip.id)) plan.set(clip.id, target.id);
      }
      withHistory((p) => {
        const lifted: Clip[] = [];
        for (const track of lanes(p)) {
          const keep: Clip[] = [];
          for (const clip of track.clips) {
            const to = plan.get(clip.id);
            if (to) lifted.push({ ...clip, trackId: to });
            else keep.push(clip);
          }
          track.clips = keep;
        }
        for (const clip of lifted) lanes(p).find((tr) => tr.id === clip.trackId)!.clips.push(clip);
      });
    },

    deleteClip: (clipId) => get().deleteClips([clipId], false),

    deleteClips: (clipIds, ripple) => {
      if (clipIds.length === 0) return;
      // Deleting one side of an A/V link removes its partner too.
      const targets = withLinkedIds(get().project, clipIds);
      // Premiere's ripple, when the preference asks for it: the deleted spans
      // come out of the whole timeline instead of out of their own lanes, so
      // the tracks that were in sync still are afterwards.
      const acrossTracks = ripple && get().rippleAcrossTracks;
      withHistory((p) => {
        const removed: TrackGap[] = [];
        for (const track of lanes(p)) {
          // Right-to-left so each ripple shift leaves the earlier targets in place.
          const doomed = track.clips
            .filter((c) => targets.includes(c.id))
            .sort((a, b) => b.timelineStartMs - a.timelineStartMs);
          for (const clip of doomed) {
            const start = clip.timelineStartMs;
            const gap = clipDurationMs(clip);
            track.clips = track.clips.filter((c) => c.id !== clip.id);
            if (acrossTracks) {
              removed.push({ startMs: start, endMs: start + gap });
            } else if (ripple) {
              for (const c of track.clips) {
                if (c.timelineStartMs >= start) {
                  c.timelineStartMs = Math.max(0, c.timelineStartMs - gap);
                }
              }
            }
          }
        }
        // Merged, because two clips deleted on two lanes over the same seconds
        // take that time out of the timeline ONCE - shifting by the sum would
        // pull the rest of the cut a whole clip too far left. Right-to-left, so
        // every span is still expressed in the timeline it was measured in.
        for (const span of mergeSpans(removed)) removeSpan(p, span.startMs, span.endMs);
      });
      pruneSelection();
      announce('a11y.announce.deleted', { count: targets.length });
    },

    duplicateClips: (clipIds, atMs) => {
      const project = get().project;
      // Whole linked groups, deduped: duplicating half an A/V pair would leave
      // an orphan audio clip behind.
      const ids = new Set<string>();
      for (const id of clipIds) {
        if (!findClip(project, id)) continue;
        ids.add(id);
        for (const partner of linkedPartnerIds(project, id)) ids.add(partner);
      }
      if (ids.size === 0) return;

      // The copy lands right after the block it came from, keeping the block's
      // internal shape (one clip: right after itself, as before).
      const clips = [...ids].map((id) => findClip(project, id)!.clip);
      const shiftMs =
        (atMs ?? Math.max(...clips.map(clipEndMs))) -
        Math.min(...clips.map((c) => c.timelineStartMs));

      // Fresh link ids, so the duplicate is a pair of its own.
      const linkIds = new Map<string, string>();
      const newIds: string[] = [];
      withHistory((p) => {
        for (const id of ids) {
          const found = findClip(p, id);
          if (!found) continue;
          const copy: Clip = {
            ...cloneClip(found.clip),
            id: uid('clip'),
            timelineStartMs: found.clip.timelineStartMs + shiftMs,
          };
          if (found.clip.linkId) {
            const next = linkIds.get(found.clip.linkId) ?? uid('link');
            linkIds.set(found.clip.linkId, next);
            copy.linkId = next;
          } else {
            delete copy.linkId;
          }
          newIds.push(copy.id);
          found.track.clips.push(copy);
        }
      });
      if (newIds.length) {
        set({ selectedClipId: newIds[newIds.length - 1]!, selectedClipIds: newIds });
      }
    },

    unlinkClip: (clipId) => {
      const partners = linkedPartnerIds(get().project, clipId);
      if (partners.length === 0) return;
      const ids = new Set([clipId, ...partners]);
      // Whether the group delegated its sound at all: a group of video clips
      // alone never did, so unlinking it must not silence anything.
      const wasDelegating = delegatedLinkIds(get().project).has(
        findClip(get().project, clipId)!.clip.linkId!,
      );
      withHistory((p) => {
        for (const track of lanes(p)) {
          for (const clip of track.clips) {
            if (!ids.has(clip.id)) continue;
            // The extracted audio stays on the audio clips, so silence the video
            // side (volume 0) - otherwise dropping the link would double the
            // sound. The user can raise it again or delete either clip freely.
            if (wasDelegating && track.kind === 'video') clip.volume = 0;
            delete clip.linkId;
          }
        }
      });
    },

    linkClips: (clipIds) => {
      const ids = new Set(clipIds);
      if (ids.size < 2) return;
      // Join the given clips into one link group, so they move/trim/split/delete
      // together again. A group is generic: any number of clips on video and
      // audio tracks, no master side. When some of them already share a group,
      // reuse that id so the others are ADDED to it rather than re-grouped under
      // a new id (which would orphan the members left out of the selection).
      // The mix already mutes the video side of a group that holds audio, so no
      // volume change is needed here - if the video was silenced by a prior
      // unlink it simply stays delegated.
      const existing = new Set<string>();
      for (const track of lanes(get().project)) {
        for (const clip of track.clips) {
          if (ids.has(clip.id) && clip.linkId != null) existing.add(clip.linkId);
        }
      }
      // Straddling two groups would silently merge them - refuse.
      if (existing.size > 1) return;
      const linkId = existing.size === 1 ? [...existing][0]! : uid('link');
      withHistory((p) => {
        for (const track of lanes(p)) {
          for (const clip of track.clips) {
            if (ids.has(clip.id)) clip.linkId = linkId;
          }
        }
      });
    },

    punchZoomSelected: () => {
      const { selectedClipId, currentTimeMs, project } = get();
      // Fall back to the topmost video clip under the playhead, so the
      // J/K/L → S → P flow works without ever touching the mouse.
      let targetId = selectedClipId;
      if (!targetId) {
        for (const track of lanes(project)) {
          if (track.kind !== 'video') continue;
          const hit = track.clips.find(
            (c) => currentTimeMs >= c.timelineStartMs && currentTimeMs < clipEndMs(c),
          );
          if (hit) {
            targetId = hit.id;
            break;
          }
        }
      }
      if (!targetId) return;
      // Punching in is a property change like any other: with several clips
      // selected they all step to the same rung of the ladder, which the
      // primary clip's current scale picks.
      const ids = targetsOf(targetId);
      withHistory((p) => {
        const lead = findClip(p, targetId!)?.clip;
        if (!lead) return;
        const leadScale = (lead.transform ?? DEFAULT_TRANSFORM).scale;
        const next = leadScale < 1.1 ? 1.2 : leadScale < 1.3 ? 1.4 : 1;
        for (const id of ids) {
          const found = findClip(p, id);
          if (!found) continue;
          const tf = found.clip.transform ?? structuredClone(DEFAULT_TRANSFORM);
          found.clip.transform = { ...tf, scale: next };
        }
      }, targetId);
      // The fallback path selects what it acted on; an existing selection stays
      // whole rather than collapsing onto its primary.
      if (get().selectedClipIds.length === 0) {
        set({ selectedClipId: targetId, selectedClipIds: [targetId] });
      }
    },

    addSubtitleClips: (cues, anchorAssetId, replaceClipIds) => {
      if (cues.length === 0) return;
      withHistory((p) => {
        const captionY = CAPTION_Y[p.aspectRatio];
        // Out with the previous pass first, so a regenerated track replaces the
        // old cues instead of stacking a second lane of them on top.
        if (replaceClipIds?.length) {
          const doomed = new Set(replaceClipIds);
          const emptied = new Set<string>();
          for (const track of lanes(p)) {
            const kept = track.clips.filter((c) => !doomed.has(c.id));
            if (kept.length === track.clips.length) continue;
            track.clips = kept;
            if (kept.length === 0) emptied.add(track.id);
          }
          // A caption lane emptied by that filter has nothing left to say: drop
          // it rather than leave a bare track header behind. Only lanes this
          // replacement emptied - an empty lane the user just added by hand is
          // theirs, not ours to collect.
          setLanes(p, lanes(p).filter((track) => !emptied.has(track.id)));
        }
        // Captions always live on their own dedicated video track, composited
        // above any footage. Z-order = array order the way the timeline shows
        // it: index 0 is the top lane and paints last, so the caption track is
        // inserted BEFORE its footage, not pushed to the end.
        const track: Track = { id: uid('track'), kind: 'video', clips: [] };
        // Embedded tracks know the asset they came from: sit right on top of
        // the lane carrying it, so captions and footage read as a pair. A
        // loose .srt has no anchor and goes above every video lane.
        const anchorIdx = anchorAssetId
          ? lanes(p).findIndex(
              (t) => t.kind === 'video' && t.clips.some((c) => c.assetId === anchorAssetId),
            )
          : -1;
        // Captions extracted from a container start out A/V-linked to the
        // footage they were burned alongside, so dragging the shot carries its
        // subtitles instead of desyncing them. Joining the picture clip's
        // existing group (rather than making a new one) keeps any extracted
        // audio in the same set. Unlink breaks it when the user wants the
        // captions to stand alone.
        let linkId: string | undefined;
        if (anchorIdx >= 0) {
          const anchor = lanes(p)[anchorIdx]!.clips
            .filter((c) => c.assetId === anchorAssetId)
            .sort((a, b) => a.timelineStartMs - b.timelineStartMs)[0];
          if (anchor) {
            linkId = anchor.linkId ?? uid('link');
            anchor.linkId = linkId;
          }
        }
        const firstVideoIdx = lanes(p).findIndex((t) => t.kind === 'video');
        const at = anchorIdx >= 0 ? anchorIdx : firstVideoIdx >= 0 ? firstVideoIdx : 0;
        lanes(p).splice(at, 0, track);
        for (const cue of cues) {
          track.clips.push({
            kind: 'text',
            id: uid('clip'),
            assetId: '',
            trackId: track.id,
            ...(linkId ? { linkId } : {}),
            timelineStartMs: cue.startMs,
            sourceInMs: 0,
            sourceOutMs: Math.max(MIN_CLIP_DURATION_MS, cue.endMs - cue.startMs),
            speed: 1,
            volume: 1,
            fadeInMs: 0,
            fadeOutMs: 0,
            // Caption defaults: outlined, slightly smaller than a title, in the
            // band the file asked for (lower third unless it says otherwise).
            transform: { ...structuredClone(DEFAULT_TRANSFORM), y: captionY[cue.vAlign ?? 'bottom'] },
            text: {
              content: cue.text,
              color: '#ffffff',
              sizeFrac: 0.05,
              bold: true,
              outline: true,
              ...(CAPTION_WIDTH[p.aspectRatio] ? { widthFrac: CAPTION_WIDTH[p.aspectRatio] } : {}),
              // Left undefined when the file states nothing: centered captions.
              ...(cue.align ? { align: cue.align } : {}),
            },
          });
        }
      }, null);
    },

    applyStreamLayout: (clipId) => {
      const state = get();
      const found = findClip(state.project, clipId);
      const asset = found ? state.assets[found.clip.assetId] : undefined;
      if (!found || found.track.kind !== 'video' || !asset?.width || !asset?.height) return;
      const { width: outW, height: outH } = outputDimensions(state.project.aspectRatio);
      const srcW = asset.width;
      const srcH = asset.height;

      /** Transform that makes `crop` COVER a zone centered at (cx,cy), sized w×h (output px). */
      const coverZone = (
        crop: ClipTransform['crop'],
        cx: number,
        cy: number,
        w: number,
        h: number,
      ): ClipTransform => {
        const cropW = Math.max(1, crop.w * srcW);
        const cropH = Math.max(1, crop.h * srcH);
        const fit = Math.min(outW / cropW, outH / cropH);
        const scale = Math.max(w / (cropW * fit), h / (cropH * fit));
        return { crop, x: cx / outW, y: cy / outH, scale };
      };

      // Facecam: top-left corner of the source by default (adjust in crop mode).
      const camCrop = { x: 0, y: 0, w: 0.3, h: 0.35 };
      // Gameplay: centered band matching the bottom zone's aspect ratio.
      const zoneH = outH * 0.7;
      const gameW = Math.min(1, (outW / zoneH) * (srcH / srcW));
      const gameCrop = { x: (1 - gameW) / 2, y: 0, w: gameW, h: 1 };

      const camClipId = uid('clip');
      withHistory((p) => {
        const inner = findClip(p, clipId);
        if (!inner) return;
        // Gameplay stays on its track, filling the bottom zone.
        inner.clip.transform = coverZone(gameCrop, outW / 2, outH * 0.3 + zoneH / 2, outW, zoneH);
        // Facecam duplicate on a NEW track above (captions/titles keep their own).
        const camTrack: Track = { id: uid('track'), kind: 'video', clips: [] };
        const idx = lanes(p).findIndex((t) => t.id === inner.track.id);
        lanes(p).splice(idx, 0, camTrack);
        camTrack.clips.push({
          ...cloneClip(inner.clip),
          id: camClipId,
          trackId: camTrack.id,
          // The facecam layer is a picture layer: it must not add audio on top.
          volume: 0,
          transform: coverZone(camCrop, outW / 2, (outH * 0.3) / 2, outW, outH * 0.3),
        });
      }, clipId);
      set({ selectedClipId: camClipId, selectedClipIds: [camClipId], cropEditing: true });
    },

    setCropEditing: (v) => set({ cropEditing: v }),
  };
}
