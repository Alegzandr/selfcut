import type { Channel, Clip, Marker, MediaAsset, Project, Track } from '../../types';
import {
  COLOR_PROPS,
  animatedProps,
  clipDurationMs,
  clipEndMs,
  compDurationMs,
  hasVelocity,
  markersOf,
  outputDimensions,
  sortedMarkers,
  timelineFps,
  tracksOf,
} from '../../model';
import { gainToDb } from '../../lib/gain';
import { round, round3 } from './fields';

/**
 * The project as an agent reads it.
 *
 * Written for a context window: every default is left out, so what is printed is
 * what somebody set, and nothing binary (thumbnails, peaks, LUT data) is ever in
 * there. `get_clips` has the rest.
 */

export function describeAsset(asset: MediaAsset): Record<string, unknown> {
  return {
    id: asset.id,
    name: asset.originalSource?.name ?? asset.file.name,
    kind: asset.kind,
    ...(asset.kind === 'image' ? {} : { duration_ms: round(asset.durationMs) }),
    ...(asset.width && asset.height ? { width: asset.width, height: asset.height } : {}),
    ...(asset.fps ? { fps: round3(asset.fps) } : {}),
    has_audio: asset.hasAudio,
    ...(asset.audioTracks.length > 1 ? { audio_tracks: asset.audioTracks.length } : {}),
    ...(asset.disconnected ? { missing: true } : {}),
  };
}

export function volumeInDb(gain: number): number {
  // Silence has no finite dB value, and JSON would turn -Infinity into null.
  return gain <= 0 ? -48 : Math.round(gainToDb(gain) * 10) / 10;
}

/** Where a clip sits: what every edit reports back. */
export function describePlacement(clip: Clip, track: Track): Record<string, unknown> {
  return {
    id: clip.id,
    track_id: track.id,
    kind: clip.kind,
    ...(clip.assetId ? { asset_id: clip.assetId } : {}),
    start_ms: round(clip.timelineStartMs),
    end_ms: round(clipEndMs(clip)),
    ...(clip.kind === 'media' || clip.kind === 'comp'
      ? { source_in_ms: round(clip.sourceInMs), source_out_ms: round(clip.sourceOutMs) }
      : {}),
  };
}

function shorten(text: string): string {
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

/** A clip in one line: its placement plus what makes it different from a fresh one. */
export function describeClip(clip: Clip, track: Track): Record<string, unknown> {
  const tf = clip.transform;
  const transform: Record<string, unknown> = {};
  if (tf) {
    if (tf.x !== 0.5 || tf.y !== 0.5) Object.assign(transform, { x: round3(tf.x), y: round3(tf.y) });
    if (tf.scale !== 1) transform.scale = round3(tf.scale);
    if ((tf.scaleX ?? 1) !== 1) transform.scale_x = round3(tf.scaleX!);
    if ((tf.scaleY ?? 1) !== 1) transform.scale_y = round3(tf.scaleY!);
    if (tf.rotation) transform.rotation = round3(tf.rotation);
    const { crop } = tf;
    if (crop.x !== 0 || crop.y !== 0 || crop.w !== 1 || crop.h !== 1) transform.crop = crop;
  }
  const animated = animatedProps(clip).filter(({ keys }) => keys.length > 1);
  const effects = [
    ...COLOR_PROPS.filter((prop) => clip.color?.[prop]),
    ...(clip.color?.curves ? ['curves'] : []),
    ...(clip.color?.chromaKey ? ['chroma_key'] : []),
    ...(clip.color?.lut ? ['lut'] : []),
  ];
  return {
    ...describePlacement(clip, track),
    ...(clip.kind === 'text' ? { text: shorten(clip.text.content) } : {}),
    ...(clip.kind === 'solid' ? { color: clip.solid.color } : {}),
    ...(clip.kind === 'shape' ? { shape: clip.shape.kind } : {}),
    ...(clip.kind === 'comp' ? { composition_id: clip.compId } : {}),
    ...(clip.linkId ? { link: clip.linkId } : {}),
    ...(clip.speed !== 1 ? { speed: round3(clip.speed) } : {}),
    ...(hasVelocity(clip) ? { speed_ramp: true } : {}),
    ...(clip.volume !== 1 ? { volume_db: volumeInDb(clip.volume) } : {}),
    ...(clip.fadeInMs ? { fade_in_ms: round(clip.fadeInMs) } : {}),
    ...(clip.fadeOutMs ? { fade_out_ms: round(clip.fadeOutMs) } : {}),
    ...(clip.transition ? { transition: clip.transition } : {}),
    ...(clip.audioFx?.length ? { audio_effects: clip.audioFx.map((fx) => fx.type) } : {}),
    ...(Object.keys(transform).length ? { transform } : {}),
    ...(effects.length ? { color: effects } : {}),
    ...(clip.mask ? { mask: clip.mask.shape } : {}),
    ...(clip.redactions?.length ? { redactions: clip.redactions.length } : {}),
    ...(animated.length ? { keyframed: animated.map(({ prop }) => prop) } : {}),
  };
}

export function describeTrack(track: Track, index: number): Record<string, unknown> {
  return {
    id: track.id,
    index,
    kind: track.kind,
    ...(track.name ? { name: track.name } : {}),
    ...(track.locked ? { locked: true } : {}),
    ...(track.hidden ? { hidden: true } : {}),
    ...(track.muted ? { muted: true } : {}),
    ...(track.solo ? { solo: true } : {}),
    ...((track.volume ?? 1) !== 1 ? { volume_db: volumeInDb(track.volume!) } : {}),
    ...((track.opacity ?? 1) !== 1 ? { opacity: round3(track.opacity!) } : {}),
    ...(track.audioFx?.length ? { audio_effects: track.audioFx.map((fx) => fx.type) } : {}),
    ...(track.color ? { graded: true } : {}),
  };
}

function describeMarker(marker: Marker): Record<string, unknown> {
  return {
    id: marker.id,
    at_ms: round(marker.timeMs),
    ...(marker.label ? { label: marker.label } : {}),
    ...(marker.color ? { color: marker.color } : {}),
  };
}

/** One timeline: the project's own, or a composition's. */
export function describeTimeline(
  project: Project,
  assets: Record<string, MediaAsset>,
  compId: string | null,
): Record<string, unknown> {
  const tracks = tracksOf(project, compId);
  return {
    duration_ms: round(compDurationMs(project, compId)),
    fps: timelineFps(project, assets, tracks),
    tracks: tracks.map((track, index) => ({
      ...describeTrack(track, index),
      clips: [...track.clips]
        .sort((a, b) => a.timelineStartMs - b.timelineStartMs)
        .map((clip) => {
          // The track is the parent object here, so naming it again is noise.
          const { track_id: _track, ...rest } = describeClip(clip, track);
          return rest;
        }),
    })),
    markers: sortedMarkers(markersOf(project, compId)).map(describeMarker),
  };
}

export function describeProject(
  project: Project,
  assets: Record<string, MediaAsset>,
  compId: string | null,
): Record<string, unknown> {
  const { width, height } = outputDimensions(project.aspectRatio);
  return {
    id: project.id,
    name: project.name ?? '',
    aspect_ratio: project.aspectRatio,
    output: { width, height },
    ...(compId === null ? {} : { composition_id: compId }),
    ...describeTimeline(project, assets, compId),
    assets: Object.values(assets).map(describeAsset),
    ...(project.comps?.length
      ? {
          compositions: project.comps.map((comp) => ({
            id: comp.id,
            name: comp.name,
            duration_ms: round(compDurationMs(project, comp.id)),
            tracks: comp.tracks.length,
          })),
        }
      : {}),
    ...(project.luts?.length
      ? { luts: project.luts.map(({ id, name }) => ({ id, name })) }
      : {}),
  };
}

/** Everything about a clip, in the vocabulary the edit operations use. */
export function describeClipInFull(clip: Clip, track: Track, project: Project): Record<string, unknown> {
  const keyframes = Object.fromEntries(
    animatedProps(clip).map(({ prop, keys }) => [
      prop,
      keys.map((k) => ({
        at_ms: round(k.t),
        value: round3(k.value),
        ...(k.ease ? { ease: k.ease } : {}),
        ...(k.bezier ? { bezier: k.bezier } : {}),
      })),
    ]),
  );
  const color = clip.color;
  const constants = Object.fromEntries(
    COLOR_PROPS.map((prop) => [prop, color?.[prop] as Channel | undefined] as const).filter(
      ([, value]) => typeof value === 'number',
    ),
  );
  return {
    ...describePlacement(clip, track),
    duration_ms: round(clipDurationMs(clip)),
    ...(clip.linkId ? { link: clip.linkId } : {}),
    ...(clip.kind === 'text'
      ? {
          text: {
            content: clip.text.content,
            color: clip.text.color,
            size: clip.text.sizeFrac,
            font: clip.text.font ?? 'archivo',
            align: clip.text.align ?? 'center',
            width: clip.text.widthFrac ?? 0.9,
            bold: !!clip.text.bold,
            outline: !!clip.text.outline,
            background: !!clip.text.background,
          },
        }
      : {}),
    ...(clip.kind === 'solid' ? { solid: clip.solid } : {}),
    ...(clip.kind === 'shape' ? { shape: clip.shape } : {}),
    ...(clip.kind === 'comp'
      ? {
          composition: {
            id: clip.compId,
            name: project.comps?.find((c) => c.id === clip.compId)?.name,
          },
        }
      : {}),
    speed: round3(clip.speed),
    ...(clip.velocity?.length
      ? {
          speed_ramp: clip.velocity.map((k) => ({
            source_offset_ms: round(k.t),
            multiplier: round3(k.value),
          })),
        }
      : {}),
    volume_db: volumeInDb(clip.volume),
    pan: clip.pan ?? 0,
    mono: !!clip.mono,
    fade_in_ms: round(clip.fadeInMs),
    fade_out_ms: round(clip.fadeOutMs),
    ...(clip.audioTrackIndex === undefined ? {} : { audio_track_index: clip.audioTrackIndex }),
    ...(clip.audioFx?.length ? { audio_effects: clip.audioFx } : {}),
    ...(track.kind === 'video'
      ? {
          transform: {
            x: clip.transform?.x ?? 0.5,
            y: clip.transform?.y ?? 0.5,
            scale: clip.transform?.scale ?? 1,
            scale_x: clip.transform?.scaleX ?? 1,
            scale_y: clip.transform?.scaleY ?? 1,
            rotation: clip.transform?.rotation ?? 0,
            crop: clip.transform?.crop ?? { x: 0, y: 0, w: 1, h: 1 },
          },
        }
      : {}),
    ...(Object.keys(constants).length ? { color: constants } : {}),
    ...(color?.chromaKey ? { chroma_key: color.chromaKey } : {}),
    ...(color?.lut ? { lut: color.lut } : {}),
    ...(color?.curves ? { curves: color.curves } : {}),
    ...(clip.mask ? { mask: describeMask(clip.mask) } : {}),
    ...(clip.redactions?.length
      ? {
          redactions: clip.redactions.map(({ id, mode, amount, disabled, ...mask }) => ({
            id,
            mode,
            amount,
            ...(disabled ? { disabled: true } : {}),
            ...describeMask(mask),
          })),
        }
      : {}),
    ...(clip.localAdjusts?.length ? { local_adjustments: clip.localAdjusts.length } : {}),
    ...(clip.transition ? { transition: clip.transition } : {}),
    ...(clip.zoomEnd && clip.zoomEnd !== 1 ? { ken_burns_zoom: clip.zoomEnd } : {}),
    ...(Object.keys(keyframes).length ? { keyframes } : {}),
  };
}

/** A mask's geometry. A tracked motion can hold a key per frame, so it is only named. */
function describeMask({ motion, ...mask }: NonNullable<Clip['mask']>): Record<string, unknown> {
  return { ...mask, ...(motion ? { animated: true } : {}) };
}
