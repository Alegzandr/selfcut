import * as z from 'zod';
import {
  COLOR_PROPS,
  DEFAULT_TEXT_SIZE_FRAC,
  DEFAULT_TEXT_WIDTH_FRAC,
  DEFAULT_TRANSFORM,
  clipDurationMs,
  coverScale,
  defaultRedaction,
  isColorProp,
  keyframesOf,
  outputDimensions,
  writeChannel,
} from '../../../model';
import { EFFECTS, EFFECTS_BY_ID, TRANSITIONS } from '../../../effects/catalog';
import { resolveEffectTargets, trackAcceptsEffect } from '../../../effects/apply';
import { findClip } from '../../../store/projectOps';
import { dbToGain } from '../../../lib/gain';
import type {
  Clip,
  ClipColor,
  ClipCurves,
  ClipMask,
  ClipShape,
  ClipSolid,
  ClipText,
  Keyframe,
  KeyframeProp,
  TransitionType,
} from '../../../types';
import { CommandError } from '../define';
import {
  audioFxList,
  durationMs,
  fontId,
  fraction,
  hexColor,
  idOrRef,
  position,
  refName,
  round,
  scale,
  signed,
  timeMs,
  volumeDb,
} from '../fields';
import { clipIds, needsOneOf, operation, targetTrack, trackTarget } from './operation';

/** Operations on what clips look and sound like, and the generated clips. */

const clipId = () => idOrRef().describe('Clip id, or "$ref" of an earlier operation.');

const DEFAULT_KEY: NonNullable<ClipColor['chromaKey']> = {
  color: '#00ff00',
  similarity: 0.4,
  smoothness: 0.1,
  spill: 0.5,
};

/** Fields whose value was given, so that a patch never writes `undefined` over something. */
function given<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// --- generated clips ---

const placement = {
  at_ms: timeMs().describe('Start on the timeline.'),
  duration_ms: durationMs().default(3000),
  track_id: trackTarget('Video')
    .optional()
    .describe('Default: the topmost track that is free then, or a new one on top.'),
};

const textStyle = {
  color: hexColor().optional(),
  size: z
    .number()
    .min(0.01)
    .max(1)
    .optional()
    .describe(`Font size as a fraction of the frame height. Default ${DEFAULT_TEXT_SIZE_FRAC}.`),
  font: fontId().optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  width: z
    .number()
    .min(0.05)
    .max(1)
    .optional()
    .describe(`Wrap width as a fraction of the frame. Default ${DEFAULT_TEXT_WIDTH_FRAC}.`),
  bold: z.boolean().optional(),
  outline: z.boolean().optional().describe('Dark outline, for text over footage.'),
  background: z.boolean().optional().describe('Dark box behind the text.'),
};

const center = {
  x: position().optional().describe('Centre, 0 = left edge, 1 = right edge. Default 0.5.'),
  y: position().optional().describe('Centre, 0 = top edge, 1 = bottom edge. Default 0.5.'),
};

type TextStyle = z.output<z.ZodObject<typeof textStyle>>;

function textPatch(style: Partial<TextStyle>, content?: string): Partial<ClipText> {
  return given({
    content,
    color: style.color,
    sizeFrac: style.size,
    font: style.font,
    align: style.align,
    widthFrac: style.width,
    bold: style.bold,
    outline: style.outline,
    background: style.background,
  });
}

function placeAt(clip: Clip, x: number | undefined, y: number | undefined): Partial<Clip> {
  if (x === undefined && y === undefined) return {};
  const tf = clip.transform ?? DEFAULT_TRANSFORM;
  return { transform: { ...structuredClone(tf), x: x ?? tf.x, y: y ?? tf.y } };
}

const addText = operation({
  name: 'add_text',
  description: 'Add a title or any text over the picture. New lines are kept.',
  fields: {
    text: z.string().min(1).max(5000),
    ...placement,
    ...textStyle,
    ...center,
    ref: refName().optional(),
  },
  run: (args, edit) => {
    const trackId = targetTrack(edit, args.track_id, 'video');
    edit.playheadAt(args.at_ms);
    edit.store.addTextClip({ durationMs: args.duration_ms, trackId });
    const id = edit.store.selectedClipId!;
    edit.patch(id, (clip) => ({
      ...(clip.kind === 'text' ? { text: { ...clip.text, ...textPatch(args, args.text) } } : {}),
      ...placeAt(clip, args.x, args.y),
    }));
    edit.name(args.ref, id);
  },
});

const addSolid = operation({
  name: 'add_solid',
  description:
    'Add a full-frame colour or gradient, as a background or a flash. On the topmost free track by default, so it covers what is below: to use it as a background, put it on a track at the bottom.',
  fields: {
    ...placement,
    color: hexColor().default('#000000'),
    color2: hexColor().optional().describe('Second colour: makes it a gradient.'),
    angle: z.number().min(-360).max(360).optional().describe('Gradient direction in degrees, 0 = left to right.'),
    ref: refName().optional(),
  },
  check: ({ angle, color2 }) => (angle !== undefined && !color2 ? 'angle needs color2' : null),
  run: (args, edit) => {
    const trackId = targetTrack(edit, args.track_id, 'video');
    edit.playheadAt(args.at_ms);
    const kind = args.color2 ? 'gradient' : 'color';
    edit.store.addSolidClip(kind, { durationMs: args.duration_ms, trackId });
    const id = edit.store.selectedClipId!;
    const solid: ClipSolid = {
      kind,
      color: args.color,
      ...(args.color2 ? { color2: args.color2, angle: args.angle ?? 45 } : {}),
    };
    edit.patch(id, () => ({ solid }) as Partial<Clip>);
    edit.name(args.ref, id);
  },
});

const addShape = operation({
  name: 'add_shape',
  description: 'Draw a rectangle, an ellipse or a regular polygon over the picture.',
  fields: {
    shape: z.enum(['rect', 'ellipse', 'polygon']),
    ...placement,
    ...center,
    w: z.number().gt(0).max(4).describe('Width as a fraction of the frame width.'),
    h: z.number().gt(0).max(4).describe('Height as a fraction of the frame height.'),
    fill: hexColor().default('#ffffff'),
    stroke: hexColor().optional(),
    stroke_width: z
      .number()
      .min(0)
      .max(0.2)
      .optional()
      .describe('Fraction of the frame height. Default 0.005 when there is a stroke.'),
    radius: z.number().min(0).max(0.5).default(0).describe('Corner radius of a rect, fraction of its shorter side.'),
    sides: z.number().int().min(3).max(12).default(6).describe('Polygon only.'),
    ref: refName().optional(),
  },
  run: (args, edit) => {
    const trackId = targetTrack(edit, args.track_id, 'video');
    edit.playheadAt(args.at_ms);
    const shape: ClipShape = {
      kind: args.shape,
      w: args.w,
      h: args.h,
      fill: args.fill,
      ...(args.stroke ? { stroke: args.stroke } : {}),
      strokeWidth: args.stroke_width ?? (args.stroke ? 0.005 : 0),
      radius: args.radius,
      sides: args.sides,
    };
    edit.store.addShapeClip(
      shape,
      { x: args.x ?? 0.5, y: args.y ?? 0.5 },
      { durationMs: args.duration_ms, trackId },
    );
    edit.name(args.ref, edit.store.selectedClipId!);
  },
});

const addCaptions = operation({
  name: 'add_captions',
  description:
    'Add subtitles as a new track of text clips, styled and placed for the aspect ratio. Times are timeline times. Give every cue in one operation.',
  fields: {
    cues: z
      .array(
        z
          .strictObject({
            start_ms: timeMs(),
            end_ms: timeMs(),
            text: z.string().min(1).max(1000),
            align: z.enum(['left', 'center', 'right']).optional(),
            position: z.enum(['top', 'middle', 'bottom']).optional().describe('Default bottom.'),
          })
          .refine((cue) => cue.end_ms > cue.start_ms, 'end_ms must be after start_ms'),
      )
      .min(1)
      .max(5000),
    link_to_asset_id: z
      .string()
      .optional()
      .describe('Asset the captions belong to: they are linked to its first clip and move with it.'),
    ...textStyle,
    ref: refName().optional().describe('Name for the caption track.'),
  },
  run: (args, edit) => {
    if (args.link_to_asset_id !== undefined) {
      const { id } = edit.asset(args.link_to_asset_id);
      if (!edit.tracks().some((t) => t.kind === 'video' && t.clips.some((c) => c.assetId === id))) {
        throw new CommandError(
          'not_found',
          `Asset ${id} has no clip on this timeline to link captions to. Leave link_to_asset_id out.`,
        );
      }
    }
    const before = new Set(edit.tracks().map((t) => t.id));
    edit.store.addSubtitleClips(
      args.cues.map((cue) => ({
        startMs: cue.start_ms,
        endMs: cue.end_ms,
        text: cue.text,
        ...(cue.align ? { align: cue.align } : {}),
        ...(cue.position ? { vAlign: cue.position } : {}),
      })),
      args.link_to_asset_id,
    );
    const track = edit.tracks().find((t) => !before.has(t.id))!;
    const style = textPatch(args);
    if (Object.keys(style).length > 0) {
      // One write for the lot: the selection is what a property edit spreads
      // over, and a write per cue would copy the project once per cue.
      edit.select(track.clips.map((c) => c.id));
      edit.store.updateClipCommitted(track.clips[0]!.id, (clip) =>
        clip.kind === 'text' ? { text: { ...clip.text, ...style } } : {},
      );
    }
    edit.name(args.ref, track.id);
    return { info: { track_id: track.id, cues: args.cues.length } };
  },
});

const setText = operation({
  name: 'set_text',
  description: 'Change the words or the style of text clips, captions included. Fields left out stay.',
  fields: { clip_ids: clipIds(), text: z.string().min(1).max(5000).optional(), ...textStyle },
  check: needsOneOf('text', ...Object.keys(textStyle)),
  run: ({ clip_ids, text, ...style }, edit) => {
    for (const { clip } of edit.clips(clip_ids)) {
      if (clip.kind !== 'text') {
        throw new CommandError('invalid_arguments', `Clip ${clip.id} is a ${clip.kind} clip and has no text.`);
      }
      edit.patch(clip.id, () => ({ text: { ...clip.text, ...textPatch(style, text) } }) as Partial<Clip>);
    }
  },
});

// --- sound ---

const setAudio = operation({
  name: 'set_audio',
  description:
    "Set how clips sound. On a video clip this applies to its linked audio clips. Fields left out stay. measure_loudness tells whether a mix lands at a platform's level.",
  fields: {
    clip_ids: clipIds(),
    volume_db: volumeDb().optional(),
    pan: signed().optional().describe('-1 left, 1 right.'),
    mono: z.boolean().optional().describe('Both channels on both sides, for a one-sided recording.'),
    fade_in_ms: timeMs().optional(),
    fade_out_ms: timeMs().optional(),
    effects: audioFxList()
      .optional()
      .describe('The whole effect chain, replacing the current one. [] removes it.'),
  },
  check: needsOneOf('volume_db', 'pan', 'mono', 'fade_in_ms', 'fade_out_ms', 'effects'),
  run: (args, edit) => {
    const seen = new Set<string>();
    for (const id of args.clip_ids) {
      for (const clip of edit.sound(id)) {
        if (seen.has(clip.id)) continue;
        seen.add(clip.id);
        const carriesSound =
          clip.kind === 'comp' ||
          (clip.kind === 'media' && !!edit.store.assets[clip.assetId]?.hasAudio);
        if (!carriesSound) {
          throw new CommandError('invalid_arguments', `Clip ${clip.id} has no sound.`);
        }
        checkFades(clip, args);
        edit.patch(clip.id, () =>
          given({
            volume: args.volume_db === undefined ? undefined : dbToGain(args.volume_db),
            pan: args.pan,
            mono: args.mono,
            fadeInMs: args.fade_in_ms,
            fadeOutMs: args.fade_out_ms,
            audioFx: args.effects,
          }),
        );
      }
    }
  },
});

function checkFades(clip: Clip, args: { fade_in_ms?: number; fade_out_ms?: number }): void {
  const length = clipDurationMs(clip);
  const total = (args.fade_in_ms ?? clip.fadeInMs) + (args.fade_out_ms ?? clip.fadeOutMs);
  if (total > length + 0.5) {
    throw new CommandError(
      'invalid_range',
      `Fades of ${round(total)} ms in total do not fit in clip ${clip.id}, which lasts ${round(length)} ms.`,
    );
  }
}

// --- picture ---

const setTransform = operation({
  name: 'set_transform',
  description:
    'Place clips in the frame: position, size, rotation, crop, opacity, picture fades. Fields left out stay. A field set here stops being keyframed. framing is applied first, then the other fields.',
  fields: {
    clip_ids: clipIds(),
    framing: z
      .enum(['fit', 'fill'])
      .optional()
      .describe('"fit" shows the whole picture with bars, "fill" covers the frame and crops. Both centre and straighten it.'),
    ...center,
    scale: scale().optional().describe('1 = the whole picture fits inside the frame.'),
    scale_x: scale().optional().describe('Extra horizontal stretch. 1 = none.'),
    scale_y: scale().optional().describe('Extra vertical stretch. 1 = none.'),
    rotation: z.number().min(-3600).max(3600).optional().describe('Degrees, clockwise.'),
    crop: z
      .strictObject({
        x: fraction().max(0.98),
        y: fraction().max(0.98),
        w: z.number().min(0.02).max(1),
        h: z.number().min(0.02).max(1),
      })
      .refine((c) => c.x + c.w <= 1.0001 && c.y + c.h <= 1.0001, 'x + w and y + h must not pass 1')
      .optional()
      .describe('Part of the source to keep, as fractions from its top left corner.'),
    opacity: fraction().optional(),
    fade_in_ms: timeMs().optional().describe('Fade from transparent, or from black on the bottom track.'),
    fade_out_ms: timeMs().optional(),
  },
  check: needsOneOf(
    'framing', 'x', 'y', 'scale', 'scale_x', 'scale_y', 'rotation', 'crop', 'opacity', 'fade_in_ms', 'fade_out_ms',
  ),
  run: (args, edit) => {
    const ids = edit.clips(args.clip_ids).map(({ clip }) => clip.id);
    const freed = new Set<string>();
    for (const id of ids) {
      const { clip } = edit.picture(id);
      checkFades(clip, args);
      edit.patch(id, () => {
        const next = structuredClone(clip);
        const set = (prop: KeyframeProp, value: number | undefined) => {
          if (value === undefined) return;
          if ((keyframesOf(next, prop)?.length ?? 0) > 1) freed.add(prop);
          writeChannel(next, prop, value);
        };
        if (args.crop) next.transform = { ...(next.transform ?? DEFAULT_TRANSFORM), crop: args.crop };
        if (args.framing) {
          const asset = edit.store.assets[clip.assetId];
          const out = outputDimensions(edit.store.project.aspectRatio);
          const crop = next.transform?.crop ?? DEFAULT_TRANSFORM.crop;
          const cover =
            args.framing === 'fill' && asset?.width && asset.height
              ? coverScale({ width: asset.width, height: asset.height }, crop, out.width, out.height)
              : 1;
          for (const [prop, value] of Object.entries({ x: 0.5, y: 0.5, scale: cover, scaleX: 1, scaleY: 1, rotation: 0 })) {
            set(prop as KeyframeProp, value);
          }
        }
        set('x', args.x);
        set('y', args.y);
        set('scale', args.scale);
        set('scaleX', args.scale_x);
        set('scaleY', args.scale_y);
        set('rotation', args.rotation);
        set('opacity', args.opacity);
        return {
          transform: next.transform,
          animation: next.animation,
          ...given({ fadeInMs: args.fade_in_ms, fadeOutMs: args.fade_out_ms }),
        };
      });
    }
    if (freed.size > 0) edit.note(`Keyframes were removed from: ${[...freed].join(', ')}.`);
  },
});

const curvePoints = () =>
  z
    .array(z.strictObject({ x: fraction(), y: fraction() }))
    .min(2)
    .max(16)
    .refine((points) => points.every((p, i) => i === 0 || p.x > points[i - 1]!.x), 'x must increase');

const setColor = operation({
  name: 'set_color',
  description:
    'Grade clips. 0 is neutral for every slider. Fields left out stay, null removes what is set. A slider set here stops being keyframed. apply_effect has ready-made looks.',
  fields: {
    clip_ids: clipIds(),
    reset: z.boolean().optional().describe('Start from an ungraded clip.'),
    brightness: signed().optional(),
    contrast: signed().optional(),
    saturation: signed().optional().describe('-1 is black and white.'),
    temperature: signed().optional().describe('-1 cold, 1 warm.'),
    tint: signed().optional().describe('-1 green, 1 magenta.'),
    vignette: fraction().optional(),
    blur: fraction().optional(),
    sharpen: fraction().optional(),
    motionBlur: z
      .number()
      .min(0)
      .max(2)
      .optional()
      .describe('Blur what moves, video clips only. 0.5 looks like a camera, 1 is strong.'),
    chroma_key: z
      .strictObject({
        color: hexColor().default(DEFAULT_KEY.color),
        similarity: fraction().default(DEFAULT_KEY.similarity).describe('How wide a range of the colour goes.'),
        smoothness: fraction().default(DEFAULT_KEY.smoothness),
        spill: fraction().default(DEFAULT_KEY.spill).describe('How much of its reflection on the subject to remove.'),
      })
      .nullable()
      .optional()
      .describe('Make a colour transparent (green screen), showing the tracks below. {} keys pure green.'),
    lut_id: z.string().nullable().optional().describe('A LUT of the project, listed by get_project.'),
    lut_intensity: fraction().optional(),
    curves: z
      .strictObject({
        master: curvePoints().optional(),
        r: curvePoints().optional(),
        g: curvePoints().optional(),
        b: curvePoints().optional(),
      })
      .nullable()
      .optional()
      .describe('Tone curves replacing the current ones, points from {x:0,y:0} to {x:1,y:1}.'),
  },
  check: needsOneOf('reset', ...COLOR_PROPS, 'chroma_key', 'lut_id', 'lut_intensity', 'curves'),
  run: (args, edit) => {
    if (args.lut_id) edit.checkLut(args.lut_id);
    for (const { clip } of edit.clips(args.clip_ids)) {
      edit.picture(clip.id);
      if (clip.kind !== 'media' && clip.kind !== 'comp') {
        throw new CommandError('invalid_arguments', `Clip ${clip.id} is generated and is not graded. Set its colour instead.`);
      }
      if (args.motionBlur && edit.store.assets[clip.kind === 'media' ? clip.assetId : '']?.kind !== 'video') {
        throw new CommandError('not_applicable', `Clip ${clip.id} is not footage: there is no movement to blur.`);
      }
      edit.patch(clip.id, () => {
        const next = structuredClone(clip);
        if (args.reset) next.color = undefined;
        for (const prop of COLOR_PROPS) {
          if (args[prop] !== undefined) writeChannel(next, prop, args[prop]);
        }
        return { color: next.color };
      });
      if (args.chroma_key !== undefined) edit.store.setClipChromaKey(clip.id, args.chroma_key ?? undefined);
      if (args.curves !== undefined) {
        edit.store.setClipCurves(clip.id, (args.curves ?? undefined) as ClipCurves | undefined);
      }
      if (args.lut_id === null) edit.store.clearClipLut(clip.id);
      else if (args.lut_id) edit.store.setClipsLut([clip.id], args.lut_id);
      if (args.lut_intensity !== undefined) {
        if (!findClip(edit.store.project, clip.id)?.clip.color?.lut) {
          throw new CommandError('invalid_arguments', `Clip ${clip.id} has no LUT. Give lut_id too.`);
        }
        edit.store.setClipLutIntensity(clip.id, args.lut_intensity);
      }
    }
  },
});

/** What each animatable property accepts, in the unit it is stored in. */
export const KEYFRAME_RANGES: Record<KeyframeProp, { min: number; max: number }> = {
  x: { min: -5, max: 6 },
  y: { min: -5, max: 6 },
  scale: { min: 0, max: 20 },
  scaleX: { min: 0, max: 20 },
  scaleY: { min: 0, max: 20 },
  rotation: { min: -3600, max: 3600 },
  opacity: { min: 0, max: 1 },
  brightness: { min: -1, max: 1 },
  contrast: { min: -1, max: 1 },
  saturation: { min: -1, max: 1 },
  temperature: { min: -1, max: 1 },
  tint: { min: -1, max: 1 },
  vignette: { min: 0, max: 1 },
  blur: { min: 0, max: 1 },
  sharpen: { min: 0, max: 1 },
  motionBlur: { min: 0, max: 2 },
};
const KEYFRAME_PROPS = Object.keys(KEYFRAME_RANGES) as [KeyframeProp, ...KeyframeProp[]];

const setKeyframes = operation({
  name: 'set_keyframes',
  description:
    'Animate one property of a clip, replacing the keyframes it had. Example, a slow push in: property "scale", keyframes [{"at_ms":0,"value":1},{"at_ms":4000,"value":1.15}]. Units are those of set_transform and set_color.',
  fields: {
    clip_id: clipId(),
    property: z.enum(KEYFRAME_PROPS),
    keyframes: z
      .array(
        z.strictObject({
          at_ms: timeMs().describe('From the start of the clip, not of the timeline.'),
          value: z.number(),
          ease: z
            .enum(['linear', 'in', 'out', 'inOut', 'hold'])
            .optional()
            .describe('How the value travels to the next keyframe. Default inOut, hold jumps.'),
          bezier: z
            .tuple([fraction(), z.number().min(-2).max(3), fraction(), z.number().min(-2).max(3)])
            .optional()
            .describe('Custom curve [x1,y1,x2,y2], as in CSS cubic-bezier.'),
        }),
      )
      .max(2000)
      .describe('[] stops the animation and keeps the last value.'),
  },
  run: ({ clip_id, property, keyframes }, edit) => {
    const { clip } = edit.picture(clip_id);
    if (isColorProp(property) && clip.kind !== 'media' && clip.kind !== 'comp') {
      throw new CommandError('invalid_arguments', `Clip ${clip.id} is generated and is not graded.`);
    }
    const { min, max } = KEYFRAME_RANGES[property];
    const length = clipDurationMs(clip);
    const times = new Set<number>();
    for (const key of keyframes) {
      if (key.value < min || key.value > max) {
        throw new CommandError('invalid_range', `${property} goes from ${min} to ${max}, not ${key.value}.`);
      }
      if (key.at_ms > length + 0.5) {
        throw new CommandError(
          'invalid_range',
          `Keyframe at ${round(key.at_ms)} ms is past the end of clip ${clip.id}, which lasts ${round(length)} ms. Times count from the start of the clip.`,
        );
      }
      const slot = Math.round(key.at_ms);
      if (times.has(slot)) {
        throw new CommandError('invalid_range', `Two keyframes are at ${round(key.at_ms)} ms.`);
      }
      times.add(slot);
    }
    const existing = keyframesOf(clip, property);
    if (keyframes.length === 0 && !existing) return;
    const channel: Keyframe[] = keyframes
      .map(({ at_ms, value, ease, bezier }) => ({
        t: Math.min(at_ms, length),
        value,
        ...(ease ? { ease } : {}),
        ...(bezier ? { bezier } : {}),
      }))
      .sort((a, b) => a.t - b.t);
    edit.patch(clip.id, () => {
      const next = structuredClone(clip);
      writeChannel(next, property, channel.length ? channel : existing!.at(-1)!.value);
      return { transform: next.transform, animation: next.animation, color: next.color };
    });
  },
});

const region = {
  shape: z.enum(['rect', 'ellipse', 'path']),
  x: position().default(0.5).describe('Centre, fraction of the frame.'),
  y: position().default(0.5),
  w: z.number().gt(0).max(4).default(0.5).describe('Width, fraction of the frame.'),
  h: z.number().gt(0).max(4).default(0.5),
  path: z
    .array(
      z.strictObject({
        x: position(),
        y: position(),
        in: z.strictObject({ x: position(), y: position() }).optional(),
        out: z.strictObject({ x: position(), y: position() }).optional(),
      }),
    )
    .min(3)
    .max(500)
    .optional()
    .describe('Closed outline for shape "path", in fractions of the frame. in and out are bezier handles.'),
  feather: fraction().optional().describe('Softness of the edge, fraction of the frame height.'),
  invert: z.boolean().optional().describe('The outside of the shape instead.'),
};
const checkRegion = ({ shape, path }: { shape: string; path?: unknown }) =>
  (shape === 'path') === (path !== undefined) ? null : 'path goes with shape "path", and only with it';

const setMask = operation({
  name: 'set_mask',
  description:
    'Show only the part of a clip inside a shape, for a split screen or a cut-out. The shape is fixed to the frame, not to the footage.',
  fields: {
    clip_id: clipId(),
    mask: z
      .strictObject(region)
      .superRefine((mask, ctx) => {
        const problem = checkRegion(mask);
        if (problem) ctx.addIssue({ code: 'custom', message: problem });
      })
      .nullable()
      .describe('null removes the mask.'),
  },
  run: ({ clip_id, mask }, edit) => {
    const { clip } = edit.picture(clip_id);
    edit.select([clip.id]);
    edit.store.setClipMask(
      clip.id,
      mask ? ({ ...given(mask), feather: mask.feather ?? 0 } as ClipMask) : undefined,
    );
  },
});

const addRedaction = operation({
  name: 'add_redaction',
  description:
    'Hide a face, a plate or a name: blur or pixelate a region of a clip for its whole length. The region does not follow what moves, so split the clip or size it generously, and check with preview_frames.',
  fields: {
    clip_id: clipId(),
    mode: z.enum(['blur', 'pixelate']).default('blur'),
    amount: fraction().default(defaultRedaction().amount).describe('Strength. Under 0.5 can stay readable.'),
    ...region,
    shape: region.shape.default('ellipse'),
    w: region.w.default(0.25),
    h: region.h.default(0.25),
  },
  check: checkRegion,
  run: ({ clip_id, mode, amount, shape, x, y, w, h, path, feather, invert }, edit) => {
    const { clip } = edit.picture(clip_id);
    const id = edit.store.addClipRedaction(clip.id, {
      ...defaultRedaction(),
      ...given({ mode, amount, shape, x, y, w, h, path, feather, invert }),
    });
    return { info: { redaction_id: id } };
  },
});

const removeRedaction = operation({
  name: 'remove_redaction',
  description: 'Remove a redaction of a clip, or all of them.',
  fields: {
    clip_id: clipId(),
    redaction_id: z.string().optional().describe('Listed by get_clips. Omit to remove all.'),
  },
  run: ({ clip_id, redaction_id }, edit) => {
    const { clip } = edit.picture(clip_id);
    const ids = (clip.redactions ?? []).map((r) => r.id);
    if (redaction_id !== undefined && !ids.includes(redaction_id)) {
      throw new CommandError(
        'not_found',
        `Clip ${clip.id} has no redaction "${redaction_id}". ${ids.length ? `It has: ${ids.join(', ')}.` : 'It has none.'}`,
      );
    }
    for (const id of redaction_id === undefined ? ids : [redaction_id]) {
      edit.store.removeClipRedaction(clip.id, id);
    }
  },
});

const setTransition = operation({
  name: 'set_transition',
  description:
    'Set how a clip comes in from the one before it on its track. Where the two only touch, the clip slides back over its predecessor to make room, linked sound included, which leaves a hole after it. Where they already overlap, only the style changes. To remove a transition, move the clip back out of the overlap.',
  fields: {
    clip_id: clipId().describe('The second clip of the pair.'),
    type: z.enum(TRANSITIONS as [TransitionType, ...TransitionType[]]),
    duration_ms: z.number().min(40).max(10_000).optional().describe('Default 500.'),
  },
  overlaps: true,
  run: ({ clip_id, type, duration_ms }, edit) => {
    const { clip, track } = edit.picture(clip_id);
    edit.select([clip.id]);
    if (!edit.store.applyTransition(clip.id, type, duration_ms)) {
      const first = track.clips.every((c) => c.id === clip.id || c.timelineStartMs > clip.timelineStartMs);
      throw new CommandError(
        'no_transition',
        first
          ? `Clip ${clip.id} is the first of its track, so there is nothing to come in from. Use fade_in_ms of set_transform.`
          : `Clip ${clip.id} does not touch the clip before it, or one of the two is too short. Close the gap first with move_clip or close_gaps.`,
      );
    }
    const now = findClip(edit.store.project, clip.id)!;
    const before = now.track.clips
      .filter((c) => c.id !== clip.id && c.timelineStartMs <= now.clip.timelineStartMs)
      .sort((a, b) => b.timelineStartMs - a.timelineStartMs)[0]!;
    const overlap = before.timelineStartMs + clipDurationMs(before) - now.clip.timelineStartMs;
    if (duration_ms !== undefined && Math.abs(overlap - duration_ms) > 1) {
      edit.note(
        `The transition lasts ${round(overlap)} ms, not ${round(duration_ms)}: ${
          now.clip.timelineStartMs === clip.timelineStartMs
            ? 'the clips already overlapped, and that length was kept'
            : 'the clips leave no more room'
        }.`,
      );
    }
    return { info: { overlap_ms: round(overlap) } };
  },
});

const applyEffect = operation({
  name: 'apply_effect',
  description:
    'Apply a ready-made effect to clips, or to a whole track at once. Pictures: bw, warm, cool, vintage, vivid (looks, replacing the grade), blur, vignette, sharpen, motionBlur (video clips only), punchIn, kenBurns. Sound: leveler, voice, bass, reverb, echo.',
  fields: {
    effect: z.enum(EFFECTS.map((fx) => fx.id) as [string, ...string[]]),
    clip_ids: clipIds().optional(),
    track_id: idOrRef().optional(),
  },
  check: ({ clip_ids, track_id }) =>
    (clip_ids === undefined) === (track_id === undefined) ? 'give clip_ids or track_id, one of them' : null,
  run: ({ effect, clip_ids, track_id }, edit) => {
    const preset = EFFECTS_BY_ID[effect]!;
    if (track_id !== undefined) {
      const track = edit.track(track_id);
      if (!trackAcceptsEffect(track, effect)) {
        throw new CommandError(
          'not_applicable',
          preset.trackPatch
            ? `"${effect}" is ${preset.group === 'audio' ? 'a sound' : 'a picture'} effect and does nothing on ${track.kind} track ${track.id}.`
            : `"${effect}" applies to clips, not to a whole track.`,
        );
      }
      edit.store.applyEffectToTrack(track.id, effect);
      return;
    }
    const ids = edit.clips(clip_ids!).map(({ clip }) => clip.id);
    const { project, assets } = edit.store;
    const refused = ids.filter((id) => resolveEffectTargets(project, assets, effect, [id]).length === 0);
    if (refused.length > 0) {
      throw new CommandError(
        'not_applicable',
        `"${effect}" does not apply to ${refused.join(', ')}. ${
          preset.group === 'audio'
            ? 'It needs a clip with sound'
            : 'It needs footage or an image, not a generated clip'
        } on the main timeline.`,
      );
    }
    edit.store.applyEffectPreset(effect, ids);
  },
});

export const LOOK_OPERATIONS = [
  addText,
  addSolid,
  addShape,
  addCaptions,
  setText,
  setAudio,
  setTransform,
  setColor,
  setKeyframes,
  setMask,
  addRedaction,
  removeRedaction,
  setTransition,
  applyEffect,
];
