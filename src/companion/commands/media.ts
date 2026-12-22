import * as z from 'zod';
import { useStore } from '../../store/store';
import { createEmptyProject } from '../../store/projectOps';
import { projectDurationMs, tracksOf } from '../../model';
import { MASTER_TARGET_LUFS } from '../../lib/loudness';
import { SEGMENT_MS } from '../../media/audioSegments';
import { getAudioRange } from '../../media/mediaCache';
import { isTrackPlayable, type MediaAsset, type Project } from '../../types';
import { lastFrameMs, renderPreviewFrames, spread } from '../previewFrames';
import { LevelMeter } from './levels';
import { CommandError, defineTool, throwIfAborted, type CommandContext } from './define';
import { describeAsset } from './describe';
import { timelineArgument, unknownId } from './edit/context';
import { range, round, timeMs } from './fields';

/** The tools that decode or render something to answer. */

const READ_ONLY = { readOnlyHint: true, destructiveHint: false };

const MAX_SEPARATE = 12;
const MAX_ON_SHEET = 36;
const maxSide = () =>
  z.number().int().min(64).max(2048).describe('Longest side of each returned picture in pixels.');

export const previewFrames = defineTool({
  name: 'preview_frames',
  title: 'Look at the timeline',
  description: `Render frames of the timeline exactly as the export would, and return them as pictures. Use it to check an edit: framing, text, transitions, order of the tracks.

Give times_ms, or a count spread evenly over range (default: the whole timeline). Up to ${MAX_SEPARATE} separate pictures, or up to ${MAX_ON_SHEET} on one labelled contact sheet.`,
  input: z
    .strictObject({
      times_ms: z.array(timeMs()).min(1).max(MAX_ON_SHEET).optional(),
      count: z.number().int().min(1).max(MAX_ON_SHEET).optional().describe('Default 6.'),
      range: range().optional(),
      contact_sheet: z
        .boolean()
        .optional()
        .describe(`One picture with all the frames. Default: true above 4 frames.`),
      max_side: maxSide().default(1024),
      composition_id: z.string().optional().describe('Look at a composition on its own.'),
    })
    .refine((a) => !(a.times_ms && (a.count !== undefined || a.range)), 'give times_ms, or count and range'),
  annotations: READ_ONLY,
  run: async (args, ctx) => {
    const { project, assets } = useStore.getState();
    const compId = timelineArgument(args.composition_id);
    const end = lastFrameMs(project, compId);
    if (tracksOf(project, compId).every((t) => t.clips.length === 0)) {
      throw new CommandError('empty_timeline', 'There is nothing on this timeline to look at yet.');
    }
    const late = args.times_ms?.filter((ms) => ms > end + 20) ?? [];
    if (late.length > 0) {
      throw new CommandError(
        'invalid_range',
        `The timeline ends at ${round(end + 20)} ms, so ${late.map(round).join(', ')} shows nothing.`,
      );
    }
    const from = Math.min(args.range?.start_ms ?? 0, end);
    const to = Math.min(args.range?.end_ms ?? end, end);
    const times = (args.times_ms ?? spread(from, to, args.count ?? 6)).map((ms) => Math.min(ms, end));
    const sheet = args.contact_sheet ?? times.length > 4;
    checkCount(times.length, sheet);
    const images = await renderPreviewFrames(
      compId === null ? project : { ...project, tracks: tracksOf(project, compId) },
      assets,
      times,
      { signal: ctx.signal, maxSide: args.max_side, sheet, onProgress: ctx.progress },
    );
    return { data: { times_ms: times.map(round), contact_sheet: sheet }, images };
  },
});

function checkCount(count: number, sheet: boolean): void {
  if (!sheet && count > MAX_SEPARATE) {
    throw new CommandError(
      'invalid_arguments',
      `${count} separate pictures are too many (${MAX_SEPARATE} at most). Ask for a contact_sheet.`,
    );
  }
}

export const measureLoudness = defineTool({
  name: 'measure_loudness',
  title: 'Measure loudness',
  description: `Loudness of the mix as it plays, with every volume, fade and effect, over the main timeline or a range of it. Platforms play at ${MASTER_TARGET_LUFS} LUFS. An export can bring the mix there by itself, so correct clips only against each other.`,
  input: z.strictObject({ range: range().optional() }),
  annotations: READ_ONLY,
  run: async ({ range: span }, ctx) => {
    const { project, assets } = useStore.getState();
    const end = projectDurationMs(project);
    const startMs = Math.min(span?.start_ms ?? 0, end);
    const durationMs = Math.min(span?.end_ms ?? end, end) - startMs;
    if (durationMs <= 0) {
      throw new CommandError(
        'invalid_range',
        end > 0
          ? `The timeline ends at ${round(end)} ms, before this range starts.`
          : 'There is nothing on the timeline to measure yet.',
      );
    }
    const { measureMixLoudness } = await import('../../export/exporter');
    const result = await measureMixLoudness(project, assets, startMs, durationMs, () => ctx.signal.aborted);
    throwIfAborted(ctx.signal);
    const measured = { start_ms: round(startMs), end_ms: round(startMs + durationMs) };
    if (!result || !Number.isFinite(result.lufs)) return { data: { ...measured, silent: true } };
    return {
      data: {
        ...measured,
        silent: false,
        integrated_lufs: tenth(result.lufs),
        peak_dbfs: tenth(20 * Math.log10(Math.max(result.peak, 1e-6))),
        gain_to_platform_level_db: tenth(MASTER_TARGET_LUFS - result.lufs),
      },
    };
  },
});

const tenth = (value: number) => Math.round(value * 10) / 10;

export const inspectMedia = defineTool({
  name: 'inspect_media',
  title: 'Inspect a source file',
  description: `What is in an asset before it is cut: metadata and audio tracks always, and on request its silences, its level over time and pictures sampled across it. Times are source times, ready for source_in_ms and source_out_ms.

To cut the pauses out of a recording: ask for silences, then add_clip one source range per stretch between them.`,
  input: z.strictObject({
    asset_id: z.string(),
    range: range().optional().describe('Part of the source to look at. Default: all of it.'),
    audio_track_index: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Which audio track to listen to, by the index listed here. Default: the first.'),
    silences: z
      .strictObject({
        threshold_db: z.number().min(-90).max(-5).default(-40).describe('Quieter than this is silence.'),
        min_ms: z.number().min(50).max(60_000).default(500).describe('Shorter pauses are ignored.'),
      })
      .optional()
      .describe('Find the silent stretches. {} uses the defaults.'),
    levels: z
      .strictObject({ points: z.number().int().min(2).max(500).default(60) })
      .optional()
      .describe('Average and peak level over time, in dBFS. {} gives 60 points.'),
    frames: z
      .strictObject({
        count: z.number().int().min(1).max(MAX_ON_SHEET).default(12),
        max_side: maxSide().default(1280),
      })
      .optional()
      .describe('One contact sheet of the picture, labelled with source times. {} gives 12 frames.'),
  }),
  annotations: READ_ONLY,
  run: async (args, ctx) => {
    const { assets } = useStore.getState();
    const asset = assets[args.asset_id];
    if (!asset) {
      throw unknownId('asset', args.asset_id, Object.values(assets).map((a) => `${a.id} (${a.file.name})`));
    }
    const wanted = args.silences || args.levels || args.frames;
    if (asset.disconnected && wanted) {
      throw new CommandError(
        'media_missing',
        `The file of "${asset.file.name}" is missing. Relink it before looking inside.`,
      );
    }
    const end = asset.kind === 'image' ? 0 : asset.durationMs;
    const from = Math.min(args.range?.start_ms ?? 0, end);
    const to = Math.min(args.range?.end_ms ?? end, end);
    const data: Record<string, unknown> = {
      ...describeAsset(asset),
      size_bytes: asset.file.size,
      audio_tracks: asset.audioTracks.map((track) => ({
        index: track.index,
        channels: track.channels,
        ...(track.sampleRate ? { sample_rate: track.sampleRate } : {}),
        ...(track.codec ? { codec: track.codec } : {}),
        ...(track.language ? { language: track.language } : {}),
        ...(track.label ? { label: track.label } : {}),
        ...(isTrackPlayable(track) ? {} : { playable: false }),
      })),
      ...(asset.subtitleTracks?.length
        ? {
            subtitle_tracks: asset.subtitleTracks.map(({ index, language, label }) => ({
              index,
              ...(language ? { language } : {}),
              ...(label ? { label } : {}),
            })),
          }
        : {}),
    };
    if (args.silences || args.levels) {
      Object.assign(data, await listen(asset, args, from, to, ctx));
    }
    if (!args.frames) return { data };
    if (asset.kind === 'audio') {
      throw new CommandError('invalid_arguments', `"${asset.file.name}" has no picture to sample.`);
    }
    const times = asset.kind === 'image' ? [0] : spread(from, to, args.frames.count);
    const images = await renderPreviewFrames(sourceAsProject(asset), assets, times, {
      signal: ctx.signal,
      maxSide: args.frames.max_side,
      sheet: true,
      frame: { width: asset.width ?? 1920, height: asset.height ?? 1080 },
      onProgress: ctx.progress,
    });
    return { data: { ...data, frames_at_ms: times.map(round) }, images };
  },
});

/** Read a stretch of an asset's sound once, for both questions about it. */
async function listen(
  asset: MediaAsset,
  args: {
    audio_track_index?: number;
    silences?: { threshold_db: number; min_ms: number };
    levels?: { points: number };
  },
  from: number,
  to: number,
  ctx: CommandContext,
): Promise<Record<string, unknown>> {
  const playable = asset.audioTracks.filter(isTrackPlayable);
  const index = args.audio_track_index;
  if (playable.length === 0 || (index !== undefined && !playable.some((t) => t.index === index))) {
    throw new CommandError(
      'no_audio',
      playable.length === 0
        ? `"${asset.file.name}" has no sound this browser can decode.`
        : `"${asset.file.name}" has no audio track ${index}. It has: ${playable.map((t) => t.index).join(', ')}.`,
    );
  }
  const track = index ?? playable[0]!.index;
  const meter = new LevelMeter(from, to);
  // Segment by segment, so that an hour of sound is never held at once and a
  // cancel is felt within one of them.
  for (let at = from; at < to; at += SEGMENT_MS) {
    throwIfAborted(ctx.signal);
    for (const { buffer, startMs } of await getAudioRange(asset, track, at, Math.min(to, at + SEGMENT_MS))) {
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
      meter.add(channels, buffer.sampleRate, startMs);
    }
    ctx.progress(Math.min(1, (at + SEGMENT_MS - from) / (to - from)), 'Listening');
  }
  const { silences, levels } = args;
  return {
    audio_track_index: track,
    ...(silences
      ? {
          silences: meter
            .silences(silences.threshold_db, silences.min_ms)
            .map((s) => ({ start_ms: round(s.startMs), end_ms: round(s.endMs) })),
        }
      : {}),
    ...(levels ? { levels: meter.levels(levels.points) } : {}),
  };
}

/** An asset alone on a timeline, so that the renderer can be pointed at it. */
function sourceAsProject(asset: MediaAsset): Project {
  const project = createEmptyProject();
  return {
    ...project,
    tracks: [
      {
        id: 'source',
        kind: 'video',
        clips: [
          {
            kind: 'media',
            id: 'source',
            assetId: asset.id,
            trackId: 'source',
            timelineStartMs: 0,
            sourceInMs: 0,
            sourceOutMs: Math.max(asset.durationMs, 1000),
            speed: 1,
            volume: 1,
            fadeInMs: 0,
            fadeOutMs: 0,
          },
        ],
      },
    ],
  };
}
