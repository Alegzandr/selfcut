import * as z from 'zod';
import { MAX_CLIP_SPEED, MIN_CLIP_DURATION_MS, MIN_CLIP_SPEED } from '../../../app/config';
import {
  RAMP_PRESETS,
  clipDurationMs,
  clipEndMs,
  gapAt,
  rampPresetKeys,
  timelineGapAt,
  type RampPresetId,
} from '../../../model';
import { useStore } from '../../../store/store';
import { findClip } from '../../../store/projectOps';
import { localAtSourceOffset } from '../../../store/slices/clipsSlice';
import type { Clip, MediaAsset } from '../../../types';
import { CommandError } from '../define';
import { durationMs, idOrRef, refName, round, timeMs } from '../fields';
import type { EditContext } from './context';
import { clipIds, needsOneOf, operation, targetTrack, trackTarget } from './operation';

/** Operations on when clips play: placing, moving, cutting, retiming. */

const clipId = () => idOrRef().describe('Clip id, or "$ref" of an earlier operation.');
const ref = () => refName().optional().describe('Name for what this creates, used later as "$name".');

/** Durations out of a container are rarely round, and nobody means the last 0.4 ms. */
const SOURCE_SLACK_MS = 1;

function isTimed(clip: Clip, edit: EditContext): boolean {
  if (clip.kind === 'comp') return true;
  return clip.kind === 'media' && edit.store.assets[clip.assetId]?.kind !== 'image';
}

/** The part of a source to lay down, checked against how long the source is. */
function sourceWindow(
  asset: MediaAsset,
  args: { source_in_ms?: number; source_out_ms?: number; duration_ms?: number },
): { sourceInMs: number; sourceOutMs: number } {
  if (asset.kind === 'image') {
    if (args.source_in_ms !== undefined || args.source_out_ms !== undefined) {
      throw new CommandError(
        'invalid_range',
        `"${asset.file.name}" is a still image and has no source times. Use duration_ms.`,
      );
    }
    return { sourceInMs: 0, sourceOutMs: args.duration_ms ?? asset.durationMs };
  }
  const inMs = args.source_in_ms ?? 0;
  const outMs =
    args.source_out_ms ??
    (args.duration_ms === undefined ? asset.durationMs : inMs + args.duration_ms);
  if (inMs >= asset.durationMs || outMs > asset.durationMs + SOURCE_SLACK_MS) {
    throw new CommandError(
      'invalid_range',
      `"${asset.file.name}" lasts ${round(asset.durationMs)} ms, so ${round(inMs)} to ${round(outMs)} ms is not in it.`,
    );
  }
  if (outMs - inMs < MIN_CLIP_DURATION_MS) {
    throw new CommandError(
      'invalid_range',
      `The source range ${round(inMs)} to ${round(outMs)} ms is shorter than one frame.`,
    );
  }
  return { sourceInMs: inMs, sourceOutMs: Math.min(outMs, asset.durationMs) };
}

const addClip = operation({
  name: 'add_clip',
  description:
    'Put an asset on the timeline. Without at_ms it goes after everything on its track. A video with sound also gets linked audio clips ("$ref.audio" names the first). For b-roll over an existing cut use track_id "new" and audio false.',
  fields: {
    asset_id: z.string(),
    at_ms: timeMs().optional().describe('Start on the timeline. Omit to append.'),
    track_id: trackTarget('Video (picture) or audio (sound)').optional(),
    source_in_ms: timeMs().optional().describe('First source moment to use. Default 0.'),
    source_out_ms: timeMs().optional().describe('Last source moment to use. Default: the end.'),
    duration_ms: durationMs()
      .optional()
      .describe('Length instead of source_out_ms. The only way to time a still image (default 5000).'),
    audio: z.boolean().default(true).describe("False leaves a video's sound out."),
    ref: ref(),
  },
  check: ({ source_out_ms, duration_ms }) =>
    source_out_ms !== undefined && duration_ms !== undefined
      ? 'give source_out_ms or duration_ms, not both'
      : null,
  run: (args, edit) => {
    const asset = edit.asset(args.asset_id);
    const window = sourceWindow(asset, args);
    const kind = asset.kind === 'audio' ? 'audio' : 'video';
    if (!args.audio && kind === 'audio') {
      throw new CommandError('invalid_arguments', `"${asset.file.name}" is nothing but sound.`);
    }
    if (asset.disconnected) {
      edit.note(`The file of "${asset.file.name}" is missing, so this clip plays nothing until it is relinked.`);
    }
    const options = { ...window, withAudio: args.audio };
    const trackId = targetTrack(edit, args.track_id, kind);
    if (args.at_ms !== undefined) {
      edit.store.addClipFromAssetAt(asset.id, args.at_ms, trackId, options);
    } else if (trackId === undefined) {
      edit.store.addClipFromAsset(asset.id, options);
    } else {
      edit.store.addClipFromAssetAt(asset.id, appendPoint(edit, trackId, asset, args.audio), trackId, options);
    }
    edit.name(args.ref, edit.store.selectedClipId!);
  },
});

/** Past the end of a track and of every lane the asset's sound will land on. */
function appendPoint(edit: EditContext, trackId: string, asset: MediaAsset, audio: boolean): number {
  const lanes = asset.kind === 'video' && audio ? asset.audioTracks.length : 0;
  const touched = [
    ...edit.tracks().filter((t) => t.id === trackId),
    ...edit.tracks().filter((t) => t.kind === 'audio').slice(0, lanes),
  ];
  return Math.max(0, ...touched.flatMap((t) => t.clips.map(clipEndMs)));
}

const moveClip = operation({
  name: 'move_clip',
  description:
    'Move a clip in time, to another track of the same kind, or both. Linked clips move with it. The clips around it stay where they are.',
  fields: {
    clip_id: clipId(),
    to_ms: timeMs().optional().describe('New start on the timeline.'),
    track_id: trackTarget('Destination').optional(),
  },
  check: needsOneOf('to_ms', 'track_id'),
  run: (args, edit) => {
    const { clip, track } = edit.clip(args.clip_id);
    const start = args.to_ms ?? clip.timelineStartMs;
    edit.store.moveClip(clip.id, start, targetTrack(edit, args.track_id, track.kind));
    edit.select([clip.id]);
    const now = findClip(edit.store.project, clip.id)!.clip.timelineStartMs;
    if (Math.abs(now - start) > 0.5) {
      edit.note(
        `Clip ${clip.id} starts at ${round(now)} ms, not ${round(start)}: a clip linked to it would have started before 0.`,
      );
    }
  },
});

const trimClip = operation({
  name: 'trim_clip',
  description:
    'Move the edges of a clip, as dragging them does: the content stays where it is on the timeline and only what is shown of it changes. Trimming the start therefore moves the start. Give timeline times (start_ms, end_ms) or source times (source_in_ms, source_out_ms). Does not close the hole it leaves: see close_gaps.',
  fields: {
    clip_id: clipId(),
    start_ms: timeMs().optional().describe('New start on the timeline.'),
    end_ms: timeMs().optional().describe('New end on the timeline.'),
    source_in_ms: timeMs().optional().describe('New first source moment.'),
    source_out_ms: timeMs().optional().describe('New last source moment.'),
  },
  check: (args) => {
    if (args.start_ms !== undefined && args.source_in_ms !== undefined) {
      return 'give start_ms or source_in_ms, not both';
    }
    if (args.end_ms !== undefined && args.source_out_ms !== undefined) {
      return 'give end_ms or source_out_ms, not both';
    }
    return needsOneOf('start_ms', 'end_ms', 'source_in_ms', 'source_out_ms')(args);
  },
  run: (args, edit) => {
    const { clip } = edit.clip(args.clip_id);
    const inSource = args.source_in_ms !== undefined || args.source_out_ms !== undefined;
    if (inSource && !isTimed(clip, edit)) {
      throw new CommandError(
        'invalid_arguments',
        `Clip ${clip.id} has no source times. Trim it with start_ms and end_ms.`,
      );
    }
    const at = (sourceMs: number) =>
      clip.timelineStartMs + localAtSourceOffset(clip, sourceMs - clip.sourceInMs);
    const start = args.source_in_ms === undefined ? args.start_ms : at(args.source_in_ms);
    const end = args.source_out_ms === undefined ? args.end_ms : at(args.source_out_ms);
    const from = start ?? clip.timelineStartMs;
    const to = end ?? clipEndMs(clip);
    if (to - from < MIN_CLIP_DURATION_MS - 0.5) {
      throw new CommandError(
        'invalid_range',
        `Clip ${clip.id} would run from ${round(from)} to ${round(to)} ms. It is now at ${round(clip.timelineStartMs)} to ${round(clipEndMs(clip))} ms. Use delete_clips to remove it.`,
      );
    }
    const left = () => start !== undefined && edit.store.trimClip(clip.id, 'left', start);
    const right = () => end !== undefined && edit.store.trimClip(clip.id, 'right', end);
    // The edge that makes room goes first, or the other would stop against it.
    if (to > clipEndMs(clip)) {
      right();
      left();
    } else {
      left();
      right();
    }
    edit.select([clip.id]);
    const now = findClip(edit.store.project, clip.id)!.clip;
    if (Math.abs(now.timelineStartMs - from) > 0.5 || Math.abs(clipEndMs(now) - to) > 0.5) {
      edit.note(
        `Clip ${clip.id} runs from ${round(now.timelineStartMs)} to ${round(clipEndMs(now))} ms, not ${round(from)} to ${round(to)}: its source has nothing more to show there.`,
      );
    }
  },
});

const splitClip = operation({
  name: 'split_clip',
  description:
    'Cut a clip in two at a timeline time. The clip keeps the left part and its id, and the right part is a new clip. Linked clips are cut too. Without clip_id every clip under that time is cut, on every unlocked track.',
  fields: {
    clip_id: clipId().optional(),
    at_ms: timeMs(),
    ref: refName().optional().describe('Name for the right part. Needs clip_id.'),
  },
  check: ({ clip_id, ref: name }) =>
    name !== undefined && clip_id === undefined ? 'ref needs clip_id' : null,
  run: (args, edit) => {
    const inside = (clip: Clip) =>
      args.at_ms >= clip.timelineStartMs + MIN_CLIP_DURATION_MS - 0.01 &&
      args.at_ms <= clipEndMs(clip) - MIN_CLIP_DURATION_MS + 0.01;
    edit.playheadAt(args.at_ms);
    if (args.clip_id === undefined) {
      const crossing = edit
        .tracks()
        .filter((t) => !t.locked)
        .flatMap((t) => t.clips.filter(inside).map((c) => c.id));
      if (crossing.length === 0) {
        throw new CommandError('nothing_to_split', `No unlocked clip plays at ${round(args.at_ms)} ms.`);
      }
      edit.select(crossing);
      edit.store.splitAtPlayhead();
      return;
    }
    const { clip, track } = edit.clip(args.clip_id);
    if (!inside(clip)) {
      throw new CommandError(
        'nothing_to_split',
        `${round(args.at_ms)} ms is not inside clip ${clip.id}, which runs from ${round(clip.timelineStartMs)} to ${round(clipEndMs(clip))} ms. Leave at least one frame on each side.`,
      );
    }
    const before = new Set(track.clips.map((c) => c.id));
    edit.select([clip.id]);
    edit.store.splitAtPlayhead();
    const right = findClip(edit.store.project, clip.id)!.track.clips.find((c) => !before.has(c.id));
    if (right) edit.name(args.ref, right.id);
  },
});

const deleteClips = operation({
  name: 'delete_clips',
  description:
    'Delete clips and the clips linked to them. To remove only the sound of a video, unlink_clip first.',
  fields: {
    clip_ids: clipIds(),
    ripple: z
      .enum(['none', 'track', 'all_tracks'])
      .default('none')
      .describe(
        'What closes the hole: nothing, the later clips of the same tracks, or the whole timeline (which keeps tracks in sync with each other).',
      ),
  },
  ripples: ({ ripple }) => ripple !== 'none',
  run: ({ clip_ids, ripple }, edit) => {
    const ids = edit.clips(clip_ids).map(({ clip }) => clip.id);
    useStore.setState({ rippleAcrossTracks: ripple === 'all_tracks' });
    edit.store.deleteClips(ids, ripple !== 'none');
  },
});

const duplicateClips = operation({
  name: 'duplicate_clips',
  description:
    'Copy clips with everything set on them, and the clips linked to them. The copies keep their spacing and start at at_ms, or right after the originals.',
  fields: {
    clip_ids: clipIds(),
    at_ms: timeMs().optional(),
    ref: refName().optional().describe('Name for the copy of the first clip.'),
  },
  run: ({ clip_ids, at_ms, ref: name }, edit) => {
    const found = edit.clips(clip_ids);
    const first = found[0]!;
    const before = new Set(first.track.clips.map((c) => c.id));
    edit.store.duplicateClips(
      found.map(({ clip }) => clip.id),
      at_ms,
    );
    if (!name) return;
    const copies = edit.tracks().find((t) => t.id === first.track.id)!.clips.filter((c) => !before.has(c.id));
    // The copies come in the order the originals were given.
    if (copies[0]) edit.name(name, copies[0].id);
  },
});

const closeGaps = operation({
  name: 'close_gaps',
  description:
    'Remove empty stretches. With track_id only that track moves, whatever is linked to it, and the space before its first clip stays. Without, only stretches empty on every track at once are removed, and all tracks move together, so nothing goes out of sync.',
  fields: {
    track_id: idOrRef().optional(),
    at_ms: timeMs().optional().describe('Close only the gap around this time. Default: every gap.'),
  },
  ripples: true,
  run: ({ track_id, at_ms }, edit) => {
    const track = track_id === undefined ? null : edit.track(track_id);
    useStore.setState({ rippleAcrossTracks: track === null });
    const host = () => ({ tracks: edit.tracks() });
    const lane = () => edit.tracks().find((t) => t.id === track?.id);
    const gapNear = (ms: number) => (track ? gapAt(lane()!, ms) : timelineGapAt(host(), ms));
    // Any unlocked lane will do to ask for a gap that every lane has.
    const via = track?.id ?? edit.tracks().find((t) => !t.locked)?.id;
    const starts = () =>
      (track ? [lane()!] : edit.tracks())
        .flatMap((t) => t.clips.map((c) => c.timelineStartMs))
        .sort((a, b) => a - b);
    const nextGap = () => {
      if (at_ms !== undefined) return gapNear(at_ms);
      // A gap always ends where a clip starts, so just before each start is
      // everywhere one could be.
      for (const start of starts()) {
        const gap = start > 0.5 ? gapNear(start - 0.25) : null;
        // What precedes the first clip of one lane is where it was placed, not a
        // hole in it: closing that would drag every title to the beginning.
        if (gap && track && gap.startMs === 0) continue;
        if (gap && gap.endMs - gap.startMs > 0.5) return gap;
      }
      return null;
    };
    let closed = 0;
    if (!via) return { info: { gaps_closed: closed } };
    for (let gap = nextGap(); gap; gap = at_ms === undefined ? nextGap() : null) {
      edit.store.closeGap(via, (gap.startMs + gap.endMs) / 2);
      closed++;
      // Every pass removes one gap, so a cut has at most one per clip.
      if (closed > 5000) break;
    }
    return { info: { gaps_closed: closed } };
  },
});

const setSpeed = operation({
  name: 'set_speed',
  description:
    'Change how fast a clip plays, linked sound included. Its length changes with it, the pitch of its sound too, and the clips after it do not move.',
  fields: {
    clip_id: clipId(),
    speed: z.number().min(MIN_CLIP_SPEED).max(MAX_CLIP_SPEED).optional().describe('1 = normal, 2 = twice as fast.'),
    duration_ms: durationMs().optional().describe('Set the speed that makes the clip last this long.'),
    ramp: z
      .enum(Object.keys(RAMP_PRESETS) as [RampPresetId, ...RampPresetId[]])
      .nullable()
      .optional()
      .describe('Varying speed over the clip, multiplied by speed. A ramped clip is silent. null removes it.'),
  },
  check: (args) =>
    args.speed !== undefined && args.duration_ms !== undefined
      ? 'give speed or duration_ms, not both'
      : needsOneOf('speed', 'duration_ms', 'ramp')(args),
  run: ({ clip_id, speed, duration_ms, ramp }, edit) => {
    const { clip } = edit.clip(clip_id);
    if (!isTimed(clip, edit)) {
      throw new CommandError(
        'invalid_arguments',
        `Clip ${clip.id} is a still and has no speed. Change its length with trim_clip.`,
      );
    }
    if (clip.kind === 'comp' && (ramp !== undefined || duration_ms !== undefined)) {
      throw new CommandError('invalid_arguments', 'A composition clip only takes a constant speed.');
    }
    if (ramp !== undefined) {
      edit.patch(clip.id, (c) => ({
        velocity: ramp ? rampPresetKeys(ramp, c.sourceOutMs - c.sourceInMs) : undefined,
      }));
    }
    if (speed !== undefined) edit.patch(clip.id, () => ({ speed }));
    if (duration_ms !== undefined) {
      edit.store.stretchClip(clip.id, 'right', clip.timelineStartMs + duration_ms);
    }
    edit.select([clip.id]);
    const now = findClip(edit.store.project, clip.id)!.clip;
    if (duration_ms !== undefined && Math.abs(clipDurationMs(now) - duration_ms) > 1) {
      edit.note(
        `Clip ${clip.id} lasts ${round(clipDurationMs(now))} ms: ${MIN_CLIP_SPEED} to ${MAX_CLIP_SPEED} is as far as speed goes.`,
      );
    }
    return { info: { speed: round(now.speed), duration_ms: round(clipDurationMs(now)) } };
  },
});

const linkClips = operation({
  name: 'link_clips',
  description: 'Tie clips together so that they move, split and delete as one.',
  fields: { clip_ids: z.array(idOrRef()).min(2).max(500) },
  run: ({ clip_ids }, edit) => {
    const found = edit.clips(clip_ids);
    const groups = new Set(found.flatMap(({ clip }) => (clip.linkId ? [clip.linkId] : [])));
    if (groups.size > 1) {
      throw new CommandError(
        'already_linked',
        'These clips already belong to different groups. Use unlink_clip on one of them first.',
      );
    }
    edit.store.linkClips(found.map(({ clip }) => clip.id));
  },
});

const unlinkClip = operation({
  name: 'unlink_clip',
  description:
    'Untie a clip from everything linked to it, so that picture and sound can be cut separately.',
  fields: { clip_id: clipId() },
  run: ({ clip_id }, edit) => edit.store.unlinkClip(edit.clip(clip_id).clip.id),
});

export const CLIP_OPERATIONS = [
  addClip,
  moveClip,
  trimClip,
  splitClip,
  deleteClips,
  duplicateClips,
  closeGaps,
  setSpeed,
  linkClips,
  unlinkClip,
];
