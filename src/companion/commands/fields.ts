import * as z from 'zod';
import { MAX_DB, MIN_DB } from '../../lib/gain';
import { FONTS, type FontId } from '../../lib/fonts';
import { AUDIO_FX_TYPES } from '../../effects/catalog';
import { MARKER_COLORS } from '../../model';
import type { AudioFxType, MarkerColor } from '../../types';

/**
 * The argument types the tools share, with the ranges the editor's own controls
 * have. Zod's `number()` already refuses NaN and infinities.
 */

/** A day. Nothing legitimate is past it, and a slip from ms to µs is caught. */
const MAX_TIME_MS = 86_400_000;

export const timeMs = () => z.number().min(0).max(MAX_TIME_MS);
export const durationMs = () => z.number().gt(0).max(MAX_TIME_MS);
/** 0..1. */
export const fraction = () => z.number().min(0).max(1);
/** -1..1. */
export const signed = () => z.number().min(-1).max(1);
/** A position in the frame. Off-screen is allowed: that is where a slide-in starts. */
export const position = () => z.number().min(-5).max(6);
export const scale = () => z.number().min(0.01).max(20);

export const hexColor = () =>
  z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour like "#ff8800"');

/** An id, or the name an earlier operation gave to what it created. */
export const idOrRef = () => z.string().min(1).max(200);

export const refName = () =>
  z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, 'must start with a letter and hold only letters, digits, "-" and "_"');

export const volumeDb = () =>
  z.number().min(MIN_DB).max(MAX_DB).describe(`Volume in dB, 0 = unchanged. ${MIN_DB} is silence, ${MAX_DB} the maximum.`);

export const fontId = () => z.enum(FONTS.map((f) => f.id) as [FontId, ...FontId[]]);
export const markerColor = () => z.enum([...MARKER_COLORS] as [MarkerColor, ...MarkerColor[]]);
export const audioFxList = () =>
  z
    .array(
      z.strictObject({
        type: z.enum(AUDIO_FX_TYPES as [AudioFxType, ...AudioFxType[]]),
        amount: fraction(),
      }),
    )
    .max(AUDIO_FX_TYPES.length);

export const aspectRatio = () => z.enum(['16:9', '9:16', '1:1', '4:5']);

/** Half-open range on the timeline or in a source. */
export const range = () =>
  z
    .strictObject({ start_ms: timeMs(), end_ms: timeMs() })
    .refine((r) => r.end_ms > r.start_ms, 'end_ms must be after start_ms');

/** Two decimals: sample accurate enough, and a third of the tokens. */
export function round(ms: number): number {
  return Math.round(ms * 100) / 100;
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
