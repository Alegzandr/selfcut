import * as z from 'zod';
import { findClip } from '../../store/projectOps';
import { useStore } from '../../store/store';
import { MAX_CLIP_SPEED, MIN_CLIP_SPEED } from '../../app/config';
import { AUDIO_FX_TYPES, EFFECTS, TRANSITIONS } from '../../effects/catalog';
import { FONTS } from '../../lib/fonts';
import { MAX_DB, MIN_DB } from '../../lib/gain';
import { MASTER_TARGET_LUFS } from '../../lib/loudness';
import { MARKER_COLORS, RAMP_PRESETS } from '../../model';
import { presetsForAspect, resolveMp4Preset } from '../../export/presets';
import i18n from '../../i18n';
import { NATIVE_RESOLUTIONS, nativeFrameSize } from '../frameSize';
import { CommandError, defineTool } from './define';
import { describeClipInFull, describeProject } from './describe';
import { KEYFRAME_RANGES } from './edit/lookOperations';
import { timelineArgument } from './edit/context';
import { keepingView, whenIdle } from './edit/transaction';
import { round3 } from './fields';

/** The tools that look at the project without rendering anything. */

const READ_ONLY = { readOnlyHint: true, destructiveHint: false };

export const getProject = defineTool({
  name: 'get_project',
  title: 'Read the project',
  description: `The whole project in brief: tracks from top (drawn over the others) to bottom with their clips in time order, markers, assets, compositions, duration and output size. Start here.

Only what differs from the default is listed. Clips sharing a "link" move together, usually a video and its sound. An asset marked "missing" cannot be read. Use get_clips for every property of a clip.`,
  input: z.strictObject({
    composition_id: z
      .string()
      .optional()
      .describe('Show the timeline of this composition instead of the main one.'),
  }),
  annotations: READ_ONLY,
  run: ({ composition_id }) => {
    const { project, assets } = useStore.getState();
    return { data: describeProject(project, assets, timelineArgument(composition_id)) };
  },
});

export const getClips = defineTool({
  name: 'get_clips',
  title: 'Read clips in detail',
  description:
    'Every property of the given clips: text and style, transform, grade, masks, redactions, keyframes, sound. Values use the units edit_timeline takes.',
  input: z.strictObject({ clip_ids: z.array(z.string()).min(1).max(100) }),
  annotations: READ_ONLY,
  run: ({ clip_ids }) => {
    const { project } = useStore.getState();
    const clips: unknown[] = [];
    const missing: string[] = [];
    for (const id of clip_ids) {
      const found = findClip(project, id);
      if (found) clips.push(describeClipInFull(found.clip, found.track, project));
      else missing.push(id);
    }
    if (clips.length === 0) {
      throw new CommandError(
        'not_found',
        `None of these clips exist: ${missing.join(', ')}. Clip ids are listed by get_project.`,
      );
    }
    return { data: { clips, ...(missing.length ? { not_found: missing } : {}) } };
  },
});

export const history = defineTool({
  name: 'history',
  title: 'Undo or redo',
  description:
    "Step back or forward through the project's history. One edit_timeline call is one step. In a project the user has open, their own edits are steps too: undo only what you just did.",
  input: z.strictObject({
    action: z.enum(['undo', 'redo']),
    steps: z.number().int().min(1).max(50).default(1),
  }),
  annotations: { readOnlyHint: false, destructiveHint: true },
  run: async ({ action, steps }, ctx) => {
    await whenIdle(ctx.signal);
    const depth = () => useStore.getState()[action === 'undo' ? 'past' : 'future'].length;
    const available = depth();
    const done = Math.min(steps, available);
    keepingView(() => {
      for (let i = 0; i < done; i++) useStore.getState()[action]();
    });
    const { past, future } = useStore.getState();
    return {
      data: { steps_done: done, can_undo: past.length, can_redo: future.length },
      mutated: done > 0,
    };
  },
});

/** Agents read English whatever language the editor is in. */
const inEnglish = i18n.getFixedT('en');

export const listOptions = defineTool({
  name: 'list_options',
  title: 'List what can be used',
  description:
    "Names and ranges to use in other tools: export presets and native sizes for the project's aspect ratio, effects, transitions, fonts, sound effects, keyframe properties and limits.",
  input: z.strictObject({}),
  annotations: READ_ONLY,
  run: () => {
    const { project, assets } = useStore.getState();
    return {
      data: {
        aspect_ratio: project.aspectRatio,
        export_presets: presetsForAspect(project.aspectRatio).map((preset) => {
          const quality = preset.qualityKey ? ` ${inEnglish(preset.qualityKey)}` : '';
          const label = `${inEnglish(preset.labelKey)}${quality}`;
          if (preset.kind === 'mp3') {
            return { id: preset.id, label, format: 'mp3', audio_kbps: preset.audioBitrate / 1000 };
          }
          const { width, height, fps, videoBitrate, codec } = resolveMp4Preset(preset, project, assets);
          return {
            id: preset.id,
            label,
            format: 'mp4',
            codec: codec ?? 'avc',
            width,
            height,
            fps: round3(fps),
            video_mbps: round3(videoBitrate / 1e6),
          };
        }),
        native_resolutions: NATIVE_RESOLUTIONS.map((resolution) => {
          const { width, height } = nativeFrameSize(project.aspectRatio, resolution);
          return { resolution, width, height };
        }),
        effects: EFFECTS.map((fx) => ({
          id: fx.id,
          label: inEnglish(fx.labelKey),
          acts_on: fx.group === 'audio' ? 'sound' : 'picture',
          works_on_tracks: !!fx.trackPatch,
        })),
        transitions: TRANSITIONS,
        audio_effects: AUDIO_FX_TYPES,
        speed_ramps: Object.keys(RAMP_PRESETS),
        fonts: FONTS.map(({ id, family }) => ({ id, family })),
        marker_colors: MARKER_COLORS,
        keyframe_properties: KEYFRAME_RANGES,
        limits: {
          speed: { min: MIN_CLIP_SPEED, max: MAX_CLIP_SPEED },
          volume_db: { min: MIN_DB, max: MAX_DB },
          platform_loudness_lufs: MASTER_TARGET_LUFS,
        },
      },
    };
  },
});
