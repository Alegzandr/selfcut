import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Clip, MediaAsset, Track } from '../../types';
import type { CommandContext } from './define';
import type { CommandResult } from '../protocol';

/**
 * The tools over the real store. Imported dynamically for the same reason as in
 * linking.test.ts: its i18n dependency touches `document` at load time.
 */

let useStore: typeof import('../../store/store').useStore;
let runCommand: typeof import('./index').runCommand;
let model: typeof import('../../model');

beforeAll(async () => {
  const g = globalThis as { document?: unknown };
  g.document ??= { documentElement: {} };
  ({ useStore } = await import('../../store/store'));
  ({ runCommand } = await import('./index'));
  model = await import('../../model');
});

const s = () => useStore.getState();
const clips = () => s().project.tracks.flatMap((t) => t.clips);
const clip = (id: string): Clip => clips().find((c) => c.id === id)!;
const trackOf = (id: string): Track => s().project.tracks.find((t) => t.clips.some((c) => c.id === id))!;

const ctx = (signal = new AbortController().signal): CommandContext => ({
  signal,
  progress: () => {},
  agent: { id: 'a', name: 'Test' },
});
const call = (name: string, args: unknown = {}, signal?: AbortSignal): Promise<CommandResult> =>
  runCommand(name, args, ctx(signal));

interface EditData {
  applied: boolean;
  created: Record<string, string>;
  operations: Record<string, unknown>[];
  clips: { id: string; start_ms: number; end_ms: number; track_id: string }[];
  warnings: string[];
  duration_ms: number;
}
const edit = async (operations: unknown[], extra: object = {}): Promise<EditData> =>
  (await call('edit_timeline', { operations, ...extra })).data as EditData;
const refusal = async (operations: unknown[], extra: object = {}): Promise<Error & { code: string }> =>
  edit(operations, extra).then(
    () => {
      throw new Error('was accepted');
    },
    (err) => err,
  );

function asset(id: string, patch: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id,
    file: new File([], `${id}.mp4`),
    kind: 'video',
    durationMs: 10_000,
    width: 1920,
    height: 1080,
    hasAudio: false,
    audioTracks: [],
    thumbnails: [],
    ...patch,
  };
}

beforeEach(() => {
  s().resetProject();
  s().addAsset(asset('mute'));
  s().addAsset(asset('talk', { hasAudio: true, audioTracks: [{ index: 0, channels: 2 }] }));
  s().addAsset(asset('photo', { kind: 'image', file: new File([], 'photo.jpg'), durationMs: 5000 }));
  s().addAsset(
    asset('song', {
      kind: 'audio',
      width: undefined,
      height: undefined,
      hasAudio: true,
      audioTracks: [{ index: 0, channels: 2 }],
    }),
  );
  useStore.setState({ past: [], future: [] });
});

describe('edit_timeline', () => {
  it('applies a batch as one undo step, names carried between operations', async () => {
    const before = s().project;
    const result = await edit([
      { op: 'add_clip', asset_id: 'talk', source_in_ms: 1000, source_out_ms: 4000, ref: 'a' },
      { op: 'add_clip', asset_id: 'mute', duration_ms: 2000, ref: 'b' },
      { op: 'set_audio', clip_ids: ['$a'], volume_db: -6 },
      { op: 'add_text', text: 'Hello', at_ms: 500, duration_ms: 1000, ref: 'title' },
      { op: 'rename_project', name: 'Cut' },
    ]);
    expect(result.applied).toBe(true);
    const { a, b, title } = result.created;
    expect(clip(a!)).toMatchObject({ timelineStartMs: 0, sourceInMs: 1000, sourceOutMs: 4000 });
    expect(clip(b!).timelineStartMs).toBe(3000);
    expect(clip(title!).timelineStartMs).toBe(500);
    expect(clip(result.created['a.audio']!).volume).toBeCloseTo(0.501, 2);
    expect(result.duration_ms).toBe(5000);
    expect(result.warnings).toEqual([]);

    expect(s().past).toHaveLength(1);
    s().undo();
    expect(s().project).toBe(before);
  });

  it('applies all of it or none of it, and names the operation', async () => {
    await edit([{ op: 'add_clip', asset_id: 'mute', ref: 'a' }]);
    const { project, past, assets } = s();
    const err = await refusal([
      { op: 'add_text', text: 'x', at_ms: 0 },
      { op: 'remove_asset', asset_id: 'photo' },
      { op: 'split_clip', at_ms: 99_000 },
    ]);
    expect(err).toMatchObject({ code: 'nothing_to_split', details: { operation: 2, op: 'split_clip' } });
    expect(err.message).toContain('operations[2] (split_clip)');
    expect(err.message).toContain('Nothing was applied');
    expect(s().project).toBe(project);
    expect(s().past).toBe(past);
    expect(s().assets).toEqual(assets);
  });

  it('leaves the user where they were', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'mute', ref: 'a' },
      { op: 'add_clip', asset_id: 'mute', ref: 'b' },
    ]);
    s().selectClip(created.a!);
    s().seek(1234);
    const { seekVersion, rippleAcrossTracks } = s();
    await edit([
      { op: 'add_text', text: 'x', at_ms: 9000 },
      { op: 'delete_clips', clip_ids: [created.b], ripple: 'all_tracks' },
    ]);
    expect(s()).toMatchObject({ selectedClipId: created.a, currentTimeMs: 1234, seekVersion, rippleAcrossTracks });

    await edit([{ op: 'delete_clips', clip_ids: [created.a] }]);
    expect(s().selectedClipId).toBeNull();
    expect(s().selectedClipIds).toEqual([]);
  });

  it('works a dry run out without touching anything', async () => {
    const state = s();
    const result = await call('edit_timeline', {
      operations: [{ op: 'add_clip', asset_id: 'mute' }],
      dry_run: true,
    });
    expect(result.data).toMatchObject({ applied: false, would_change: true, duration_ms: 10_000 });
    expect(result.mutated).toBe(false);
    expect(s().project).toBe(state.project);
    expect(s().past).toBe(state.past);
  });

  it('leaves no undo step behind when nothing changed', async () => {
    const { created } = await edit([{ op: 'add_clip', asset_id: 'mute', ref: 'a' }]);
    const { past } = s();
    const result = await edit([{ op: 'move_clip', clip_id: created.a, to_ms: 0 }]);
    expect(result).toMatchObject({ applied: false });
    expect(result.warnings[0]).toContain('changed nothing');
    expect(s().past).toBe(past);
  });

  it('waits for the user to finish a drag, and can be cancelled while it does', async () => {
    s().beginGesture();
    const abort = new AbortController();
    const cancelled = call('edit_timeline', { operations: [{ op: 'rename_project', name: 'no' }] }, abort.signal);
    const patient = edit([{ op: 'rename_project', name: 'yes' }]);
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({ code: 'cancelled' });
    expect(s().project.name).not.toBe('yes');
    s().endGesture();
    await patient;
    expect(s().project.name).toBe('yes');
  });
});

describe('what edit_timeline refuses', () => {
  it.each([
    ['an unknown operation', [{ op: 'explode' }], /operations\[0\]\.op/],
    ['an unknown property', [{ op: 'add_marker', at_ms: 0, colour: 'red' }], /unknown property "colour"/],
    ['NaN', [{ op: 'add_marker', at_ms: Number.NaN }], /operations\[0\]\.at_ms/],
    ['a negative time', [{ op: 'add_marker', at_ms: -1 }], /operations\[0\]\.at_ms/],
    ['contradictory fields', [{ op: 'add_clip', asset_id: 'mute', source_out_ms: 5, duration_ms: 5 }], /not both/],
    ['an operation without effect', [{ op: 'move_clip', clip_id: 'x' }], /at least one of/],
    ['an unknown asset, listing the real ones', [{ op: 'add_clip', asset_id: 'nope' }], /talk \(talk\.mp4\)/],
    ['a clip in an empty project', [{ op: 'unlink_clip', clip_id: 'nope' }], /has none yet/],
    ['an unnamed ref', [{ op: 'unlink_clip', clip_id: '$x' }], /No earlier operation/],
    ['a range past the source', [{ op: 'add_clip', asset_id: 'mute', source_in_ms: 5000, source_out_ms: 12_000 }], /lasts 10000 ms/],
    ['an inverted range', [{ op: 'add_clip', asset_id: 'mute', source_in_ms: 5000, source_out_ms: 1000 }], /shorter than one frame/],
    ['source times on a still', [{ op: 'add_clip', asset_id: 'photo', source_in_ms: 10 }], /still image/],
    ['a name given twice', [{ op: 'add_marker', at_ms: 0, ref: 'm' }, { op: 'add_marker', at_ms: 100, ref: 'm' }], /already taken/],
    ['inverted cues', [{ op: 'add_captions', cues: [{ start_ms: 5, end_ms: 1, text: 'x' }] }], /end_ms must be after/],
  ])('%s', async (_name, operations, message) => {
    const { project } = s();
    expect((await refusal(operations)).message).toMatch(message);
    expect(s().project).toBe(project);
  });

  it('reports every malformed field at once', async () => {
    const err = await refusal([{ op: 'add_marker', at_ms: -1 }, { op: 'add_text', at_ms: 0 }]);
    expect(err.code).toBe('invalid_arguments');
    expect(err.message).toContain('operations[0].at_ms');
    expect(err.message).toContain('operations[1].text');
  });
});

describe('placing and cutting', () => {
  it('leaves the sound out, or takes a track of its own, on request', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'talk', ref: 'a' },
      { op: 'add_clip', asset_id: 'talk', at_ms: 1000, duration_ms: 2000, track_id: 'new', audio: false, ref: 'broll' },
    ]);
    expect(trackOf(created.broll!)).toBe(s().project.tracks[0]);
    expect(trackOf(created.a!).id).not.toBe(trackOf(created.broll!).id);
    expect(created).not.toHaveProperty('broll.audio');
    expect(clips().filter((c) => c.linkId)).toHaveLength(2);
  });

  it('moves linked clips together and says when it had to stop', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'talk', at_ms: 1000, ref: 'a' },
      { op: 'move_clip', clip_id: '$a', to_ms: 3000 },
    ]);
    expect(clip(created.a!).timelineStartMs).toBe(3000);
    expect(clip(created['a.audio']!).timelineStartMs).toBe(3000);
  });

  it('trims by timeline and by source time', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'mute', at_ms: 1000, ref: 'a' },
      { op: 'trim_clip', clip_id: '$a', start_ms: 2000, end_ms: 6000 },
    ]);
    expect(clip(created.a!)).toMatchObject({ timelineStartMs: 2000, sourceInMs: 1000, sourceOutMs: 5000 });
    await edit([{ op: 'trim_clip', clip_id: created.a, source_in_ms: 3000, source_out_ms: 4000 }]);
    expect(clip(created.a!)).toMatchObject({ timelineStartMs: 4000, sourceInMs: 3000, sourceOutMs: 4000 });

    const { warnings } = await edit([{ op: 'trim_clip', clip_id: created.a, end_ms: 60_000 }]);
    expect(warnings[0]).toContain('nothing more to show');
    expect((await refusal([{ op: 'trim_clip', clip_id: created.a, start_ms: 59_000 }])).code).toBe('invalid_range');
  });

  it('splits one clip with its sound, or everything under a time', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'talk', ref: 'a' },
      { op: 'split_clip', clip_id: '$a', at_ms: 4000, ref: 'right' },
    ]);
    expect(clip(created.right!).timelineStartMs).toBe(4000);
    expect(clips()).toHaveLength(4);
    await edit([{ op: 'split_clip', at_ms: 7000 }]);
    expect(clips()).toHaveLength(6);
  });

  it.each([
    ['none', [0, 6000], 0],
    ['track', [0, 2000], 0],
    ['all_tracks', [0, 2000], 0],
  ] as const)('deletes with ripple %s', async (ripple, starts, warned) => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'mute', duration_ms: 2000 },
      { op: 'add_clip', asset_id: 'mute', duration_ms: 4000, ref: 'mid' },
      { op: 'add_clip', asset_id: 'mute', duration_ms: 1000 },
    ]);
    const result = await edit([{ op: 'delete_clips', clip_ids: [created.mid], ripple }]);
    expect(clips().map((c) => c.timelineStartMs)).toEqual(starts);
    expect(result.warnings).toHaveLength(warned);
    expect(result.operations[0]!.removed).toEqual([created.mid]);
  });

  it('duplicates, closes gaps and retimes', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'mute', duration_ms: 1000, ref: 'a' },
      { op: 'duplicate_clips', clip_ids: ['$a'], at_ms: 5000, ref: 'copy' },
      { op: 'close_gaps' },
      { op: 'set_speed', clip_id: '$copy', speed: 2 },
    ]);
    expect(clip(created.copy!)).toMatchObject({ timelineStartMs: 1000, speed: 2 });
    const { operations } = await edit([{ op: 'set_speed', clip_id: created.a, duration_ms: 2000 }]);
    expect(operations[0]).toMatchObject({ speed: 0.5, duration_ms: 2000 });
    await edit([{ op: 'set_speed', clip_id: created.a, ramp: 'slowDown' }]);
    expect(clip(created.a!).kind === 'media' && model.hasVelocity(clip(created.a!))).toBe(true);
  });

  it('keeps a title where it is when the gaps of its track are closed', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'mute' },
      { op: 'add_track', kind: 'video', ref: 'titles' },
      { op: 'add_text', text: 'one', at_ms: 2000, duration_ms: 1000, track_id: '$titles', ref: 'one' },
      { op: 'add_text', text: 'two', at_ms: 6000, duration_ms: 1000, track_id: '$titles', ref: 'two' },
      { op: 'close_gaps', track_id: '$titles' },
    ]);
    expect(clip(created.one!).timelineStartMs).toBe(2000);
    expect(clip(created.two!).timelineStartMs).toBe(3000);
  });

  it('links and unlinks', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'talk', ref: 'a' },
      { op: 'unlink_clip', clip_id: '$a' },
      { op: 'delete_clips', clip_ids: ['$a.audio'] },
      { op: 'add_clip', asset_id: 'song', at_ms: 0, ref: 'music' },
      { op: 'link_clips', clip_ids: ['$a', '$music'] },
    ]);
    expect(clips()).toHaveLength(2);
    expect(clip(created.a!).linkId).toBeTruthy();
    expect(clip(created.a!).linkId).toBe(clip(created.music!).linkId);
  });

  it('says what else happened: a crossfade, a clip pushed aside', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'mute', duration_ms: 3000, ref: 'a' },
      { op: 'add_clip', asset_id: 'mute', duration_ms: 3000, ref: 'b' },
      { op: 'add_clip', asset_id: 'mute', duration_ms: 3000, ref: 'c' },
    ]);
    const crossfade = await edit([{ op: 'move_clip', clip_id: created.b, to_ms: 2500 }]);
    expect(crossfade.warnings.join()).toMatch(/now overlap by 500 ms/);
    const pushed = await edit([{ op: 'move_clip', clip_id: created.c, to_ms: 2600 }]);
    expect(pushed.warnings.join()).toMatch(/was pushed|starts at|overlap/);
  });
});

describe('look and sound', () => {
  beforeEach(async () => {
    await edit([{ op: 'add_clip', asset_id: 'talk', duration_ms: 4000 }]);
  });
  const video = () => clips().find((c) => c.kind === 'media' && s().project.tracks.find((t) => t.id === c.trackId)!.kind === 'video')!;

  it('sets the sound on the clip that carries it', async () => {
    await edit([
      { op: 'set_audio', clip_ids: [video().id], volume_db: -12, pan: 0.5, fade_in_ms: 200, effects: [{ type: 'voice', amount: 0.4 }] },
    ]);
    const sound = clips().find((c) => c.id !== video().id)!;
    expect(sound).toMatchObject({ pan: 0.5, fadeInMs: 200, audioFx: [{ type: 'voice', amount: 0.4 }] });
    expect(sound.volume).toBeCloseTo(0.251, 2);
    expect((await refusal([{ op: 'set_audio', clip_ids: [video().id], fade_in_ms: 3000, fade_out_ms: 3000 }])).code).toBe('invalid_range');
    const mute = await edit([{ op: 'add_clip', asset_id: 'mute', ref: 'm' }]);
    expect((await refusal([{ op: 'set_audio', clip_ids: [mute.created.m], pan: 0 }])).message).toContain('has no sound');
  });

  it('frames a clip, and fills another shape of frame', async () => {
    const { id } = video();
    await edit([{ op: 'set_transform', clip_ids: [id], x: 0.25, scale: 0.5, opacity: 0.4, crop: { x: 0, y: 0, w: 0.5, h: 1 } }]);
    expect(video().transform).toMatchObject({ x: 0.25, y: 0.5, scale: 0.5, crop: { x: 0, y: 0, w: 0.5, h: 1 } });
    const { data } = await call('get_clips', { clip_ids: [id] });
    expect(JSON.stringify(data)).toContain('0.4');
    await edit([
      { op: 'set_transform', clip_ids: [id], crop: { x: 0, y: 0, w: 1, h: 1 } },
      { op: 'set_aspect_ratio', aspect_ratio: '9:16', framing: 'fit' },
      { op: 'set_transform', clip_ids: [id], framing: 'fill' },
    ]);
    expect(video().transform).toMatchObject({ x: 0.5, y: 0.5 });
    expect(video().transform!.scale).toBeCloseTo((16 / 9) ** 2, 2);
    expect((await refusal([{ op: 'set_transform', clip_ids: [id], crop: { x: 0.8, y: 0, w: 0.5, h: 1 } }])).message).toContain('must not pass 1');
  });

  it('grades, keys and resets', async () => {
    const { id } = video();
    await edit([
      { op: 'set_color', clip_ids: [id], brightness: 0.2, chroma_key: {}, curves: { master: [{ x: 0, y: 0.1 }, { x: 1, y: 1 }] } },
    ]);
    expect(video().color).toMatchObject({ brightness: 0.2, chromaKey: { color: '#00ff00', similarity: 0.4 } });
    expect(video().color!.curves?.master).toHaveLength(2);
    await edit([{ op: 'set_color', clip_ids: [id], chroma_key: null, curves: null }]);
    expect(video().color?.chromaKey).toBeUndefined();
    await edit([{ op: 'set_color', clip_ids: [id], reset: true, saturation: -1 }]);
    expect(video().color).toEqual({ saturation: -1 });
    expect((await refusal([{ op: 'set_color', clip_ids: [id], lut_id: 'x' }])).code).toBe('not_found');
    expect((await refusal([{ op: 'set_color', clip_ids: [id], lut_intensity: 1 }])).message).toContain('has no LUT');
  });

  it('animates, checks the keys, and stops on the last value', async () => {
    const { id } = video();
    const keys = [{ at_ms: 4000, value: 1.2 }, { at_ms: 0, value: 1, ease: 'linear' }];
    await edit([{ op: 'set_keyframes', clip_id: id, property: 'scale', keyframes: keys }]);
    expect(model.keyframesOf(video(), 'scale')?.map((k) => k.t)).toEqual([0, 4000]);
    const late = await refusal([{ op: 'set_keyframes', clip_id: id, property: 'scale', keyframes: [{ at_ms: 4100, value: 1 }] }]);
    expect(late.message).toContain('from the start of the clip');
    expect((await refusal([{ op: 'set_keyframes', clip_id: id, property: 'opacity', keyframes: [{ at_ms: 0, value: 2 }] }])).message).toContain('0 to 1');
    const { warnings } = await edit([{ op: 'set_transform', clip_ids: [id], scale: 1 }]);
    expect(warnings.join()).toContain('Keyframes were removed from: scale');
    await edit([
      { op: 'set_keyframes', clip_id: id, property: 'brightness', keyframes: [{ at_ms: 0, value: 0 }, { at_ms: 1000, value: 0.5 }] },
      { op: 'set_keyframes', clip_id: id, property: 'brightness', keyframes: [] },
    ]);
    expect(video().color?.brightness).toBe(0.5);
  });

  it('masks and hides', async () => {
    const { id } = video();
    const { operations } = await edit([
      { op: 'set_mask', clip_id: id, mask: { shape: 'ellipse', w: 0.4 } },
      { op: 'add_redaction', clip_id: id, x: 0.3, mode: 'pixelate' },
    ]);
    expect(video().mask).toMatchObject({ shape: 'ellipse', w: 0.4, feather: 0 });
    expect(video().redactions).toMatchObject([{ shape: 'ellipse', x: 0.3, mode: 'pixelate' }]);
    expect((await refusal([{ op: 'remove_redaction', clip_id: id, redaction_id: 'x' }])).code).toBe('not_found');
    await edit([
      { op: 'remove_redaction', clip_id: id, redaction_id: operations[1]!.redaction_id },
      { op: 'set_mask', clip_id: id, mask: null },
    ]);
    expect(video().mask).toBeUndefined();
    expect(video().redactions ?? []).toHaveLength(0);
  });

  it('writes titles, shapes, solids and captions', async () => {
    const { created, operations } = await edit([
      { op: 'add_text', text: 'Title', at_ms: 0, size: 0.1, y: 0.8, bold: true, ref: 't' },
      { op: 'set_text', clip_ids: ['$t'], text: 'Other', color: '#ff0000' },
      { op: 'add_shape', shape: 'rect', at_ms: 0, w: 0.5, h: 0.1, fill: '#112233', ref: 'bar' },
      { op: 'add_solid', at_ms: 5000, color: '#000000', color2: '#ffffff', ref: 'bg' },
      { op: 'add_captions', cues: [{ start_ms: 0, end_ms: 900, text: 'a' }, { start_ms: 1000, end_ms: 1900, text: 'b' }], size: 0.06, ref: 'subs' },
    ]);
    expect(clip(created.t!)).toMatchObject({ text: { content: 'Other', color: '#ff0000', bold: true, sizeFrac: 0.1 }, transform: { y: 0.8 } });
    expect(clip(created.bar!)).toMatchObject({ shape: { kind: 'rect', w: 0.5, fill: '#112233' } });
    expect(clip(created.bg!)).toMatchObject({ solid: { kind: 'gradient', color2: '#ffffff' } });
    const subs = s().project.tracks.find((t) => t.id === created.subs)!;
    expect(subs.clips.map((c) => c.kind === 'text' && c.text.sizeFrac)).toEqual([0.06, 0.06]);
    expect(operations.at(-1)).toMatchObject({ cues: 2, track_id: created.subs });
    expect((await refusal([{ op: 'set_text', clip_ids: [created.bar], text: 'x' }])).message).toContain('has no text');
  });

  it('opens a transition the way dropping one does', async () => {
    const { created } = await edit([{ op: 'add_clip', asset_id: 'mute', duration_ms: 3000, ref: 'b' }]);
    const { operations, warnings } = await edit([
      { op: 'set_transition', clip_id: created.b, type: 'wipe', duration_ms: 800 },
    ]);
    expect(operations[0]).toMatchObject({ overlap_ms: 800 });
    expect(warnings).toEqual([]);
    expect(clip(created.b!)).toMatchObject({ transition: 'wipe', timelineStartMs: 3200 });
    expect((await refusal([{ op: 'set_transition', clip_id: video().id, type: 'dissolve' }])).message).toContain('first of its track');
  });

  it('applies ready-made effects and explains the ones that do not fit', async () => {
    const { id } = video();
    await edit([{ op: 'apply_effect', effect: 'bw', clip_ids: [id] }]);
    expect(video().color?.saturation).toBe(-1);
    const { created } = await edit([{ op: 'add_clip', asset_id: 'mute', ref: 'm' }]);
    expect((await refusal([{ op: 'apply_effect', effect: 'voice', clip_ids: [created.m] }])).code).toBe('not_applicable');
  });
});

describe('tracks, markers and the project', () => {
  it('orders, names and removes tracks', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'mute' },
      { op: 'add_track', kind: 'video', name: 'Titles', ref: 'top' },
      { op: 'move_track', track_id: '$top', index: 1 },
      { op: 'update_track', track_id: '$top', opacity: 0.5, hidden: true },
    ]);
    const at = s().project.tracks.findIndex((t) => t.id === created.top);
    expect(at).toBe(1);
    expect(s().project.tracks[at]).toMatchObject({ name: 'Titles', opacity: 0.5, hidden: true });
    await edit([{ op: 'remove_track', track_id: created.top }]);
    expect(s().project.tracks.some((t) => t.id === created.top)).toBe(false);
  });

  it('never touches a locked track, by name or by consequence', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'mute', duration_ms: 2000, ref: 'a' },
      { op: 'add_clip', asset_id: 'mute', duration_ms: 2000, ref: 'b' },
    ]);
    const track = trackOf(created.a!).id;
    await edit([{ op: 'update_track', track_id: track, locked: true }]);
    const { project } = s();
    for (const op of [
      { op: 'move_clip', clip_id: created.a, to_ms: 500 },
      { op: 'delete_clips', clip_ids: [created.a], ripple: 'all_tracks' },
      { op: 'set_color', clip_ids: [created.a], brightness: 1 },
      { op: 'add_clip', asset_id: 'mute', track_id: track },
      { op: 'remove_track', track_id: track },
    ]) {
      const err = await refusal([op]);
      expect(err.code, op.op).toBe('track_locked');
      expect(err.message).toContain('"locked":false');
      expect(s().project).toBe(project);
    }
    await edit([
      { op: 'update_track', track_id: track, locked: false },
      { op: 'move_clip', clip_id: created.a, to_ms: 9000 },
      { op: 'update_track', track_id: track, locked: true },
    ]);
    expect(clip(created.a!).timelineStartMs).toBe(9000);
  });

  it('places, changes and removes markers', async () => {
    await edit([
      { op: 'add_clip', asset_id: 'mute' },
      { op: 'add_marker', at_ms: 1000, label: 'Intro', color: 'red', ref: 'm' },
      { op: 'update_marker', marker_id: '$m', at_ms: 2000, label: 'Start' },
      { op: 'add_marker', at_ms: 5000 },
    ]);
    expect(s().project.markers).toMatchObject([{ timeMs: 2000, label: 'Start', color: 'red' }, { timeMs: 5000 }]);
    expect((await refusal([{ op: 'add_marker', at_ms: 5000 }])).code).toBe('marker_exists');
    await edit([{ op: 'remove_markers', all: true }]);
    expect(s().project.markers ?? []).toHaveLength(0);
  });

  it('changes shape, and takes an asset out with its clips', async () => {
    const { operations } = await edit([
      { op: 'add_clip', asset_id: 'talk' },
      { op: 'set_aspect_ratio', aspect_ratio: '9:16' },
      { op: 'remove_asset', asset_id: 'talk' },
    ]);
    expect(s().project.aspectRatio).toBe('9:16');
    expect(operations[1]).toMatchObject({ clips_reframed: 1 });
    expect(operations[2]).toMatchObject({ clips_removed: 2 });
    expect(s().assets.talk).toBeUndefined();
    s().undo();
    expect(s().assets.talk).toBeDefined();
  });
});

describe('compositions', () => {
  it('reads and edits inside one, and leaves it closed', async () => {
    const { created } = await edit([
      { op: 'add_clip', asset_id: 'mute', ref: 'a' },
      { op: 'add_text', text: 'x', at_ms: 0, ref: 't' },
    ]);
    s().precompose([created.a!, created.t!]);
    const comp = s().project.comps![0]!;
    s().openComp(null as never);
    const { activeCompId } = s();
    await edit([{ op: 'add_text', text: 'inside', at_ms: 1000, ref: 'in' }], { composition_id: comp.id });
    const now = s().project.comps![0]!;
    expect(now.tracks.flatMap((t) => t.clips)).toHaveLength(3);
    expect(s().activeCompId).toBe(activeCompId);
    await edit([{ op: 'trim_clip', clip_id: created.a, end_ms: 4000 }]);
    const { data } = await call('get_project', { composition_id: comp.id });
    expect(data).toMatchObject({ composition_id: comp.id });
    expect((await refusal([{ op: 'add_text', text: 'x', at_ms: 0 }], { composition_id: 'no' })).code).toBe('not_found');
  });
});

describe('reading', () => {
  it('summarises the project without its bulk', async () => {
    s().addAsset(asset('big', { thumbnails: ['data:image/jpeg;base64,AAAA'], disconnected: true }));
    await edit([{ op: 'add_clip', asset_id: 'talk' }, { op: 'add_marker', at_ms: 0 }]);
    const { data, mutated } = await call('get_project');
    expect(mutated).toBeFalsy();
    expect(data).toMatchObject({ aspect_ratio: '16:9', duration_ms: 10_000, output: { width: 1920, height: 1080 } });
    const text = JSON.stringify(data);
    expect(text).toContain('"missing":true');
    expect(text).not.toContain('base64');
    expect(text).not.toContain('null');
  });

  it('says which clips it did not find', async () => {
    const { created } = await edit([{ op: 'add_clip', asset_id: 'mute', ref: 'a' }]);
    const { data } = await call('get_clips', { clip_ids: [created.a, 'gone'] });
    expect(data).toMatchObject({ clips: [{ id: created.a, speed: 1 }], not_found: ['gone'] });
    await expect(call('get_clips', { clip_ids: ['gone'] })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('steps through history', async () => {
    await edit([{ op: 'rename_project', name: 'one' }]);
    await edit([{ op: 'rename_project', name: 'two' }]);
    const undone = await call('history', { action: 'undo', steps: 5 });
    expect(undone).toMatchObject({ mutated: true, data: { steps_done: 2, can_undo: 0, can_redo: 2 } });
    await call('history', { action: 'redo' });
    expect(s().project.name).toBe('one');
    expect((await call('history', { action: 'undo', steps: 1 })).mutated).toBe(true);
    expect((await call('history', { action: 'undo' })).mutated).toBe(false);
  });

  it('lists what the other tools accept', async () => {
    const { data } = await call('list_options');
    const options = data as { export_presets: { id: string }[]; native_resolutions: unknown[]; effects: { id: string }[] };
    expect(options.export_presets.map((p) => p.id)).toContain('youtube-1080');
    expect(options.native_resolutions).toContainEqual({ resolution: '4k', width: 3840, height: 2160 });
    expect(options.effects.length).toBeGreaterThan(5);
  });

  it('refuses to look where there is nothing', async () => {
    await expect(call('preview_frames')).rejects.toMatchObject({ code: 'empty_timeline' });
    await expect(call('measure_loudness')).rejects.toMatchObject({ code: 'invalid_range' });
    await edit([{ op: 'add_clip', asset_id: 'mute' }]);
    await expect(call('preview_frames', { times_ms: [20_000] })).rejects.toMatchObject({ code: 'invalid_range' });
    await expect(call('inspect_media', { asset_id: 'mute', levels: {} })).rejects.toMatchObject({ code: 'no_audio' });
    await expect(call('explode')).rejects.toMatchObject({ code: 'unknown_tool' });
  });

  it('gives the metadata of an asset for nothing', async () => {
    const { data } = await call('inspect_media', { asset_id: 'talk' });
    expect(data).toMatchObject({ kind: 'video', has_audio: true, audio_tracks: [{ index: 0, channels: 2 }] });
  });
});
