/**
 * The exposure a motion blurred frame stands for, in source time.
 *
 * Pure arithmetic, shared by the preview worker, the export reader and the
 * renderer, so the three agree on which frames a blur needs and what it covers.
 */

/** How a clip wants one output frame exposed. */
export interface Shutter {
  /** Share of the frame interval the shutter stays open: 0.5 is a 180° shutter. */
  amount: number;
  /** Playback rate at this instant, as a positive number. */
  rate: number;
  /** Interval between two output frames, in timeline seconds. */
  outputStepSec: number;
  /** Render the exact instant asked for rather than the nearest source frame. */
  interpolate: boolean;
}

/**
 * Longest interval taken for a frame's own duration. A screen recording holds a
 * frame for seconds when nothing moves: that is a pause, not a slow shutter.
 */
export const MAX_FRAME_INTERVAL_SEC = 0.1;

/**
 * Half the exposure, in source seconds.
 *
 * The interval it is a share of is the one the VIEWER sees between two pictures:
 * the output's when the source has frames to spare (a 120 fps capture exported
 * at 60, a sped up clip), the source's own when it does not (30 fps footage in a
 * 60 fps export shows each picture twice, and still moves 30 times a second).
 */
export function exposureHalfSec(shutter: Shutter, sourceStepSec: number): number {
  const source = Math.min(MAX_FRAME_INTERVAL_SEC, sourceStepSec) * Math.min(1, shutter.rate);
  return 0.5 * shutter.amount * Math.max(shutter.outputStepSec * shutter.rate, source);
}

/** The part of `exposureHalfSec` known before any frame is decoded. */
export function exposureReachSec(shutter: Shutter): number {
  return 0.5 * shutter.amount * shutter.outputStepSec * shutter.rate;
}

/** Whether two exposures of the same instant would come out the same. */
export function sameShutter(a: Shutter | undefined, b: Shutter | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.amount === b.amount &&
    a.rate === b.rate &&
    a.outputStepSec === b.outputStepSec &&
    a.interpolate === b.interpolate
  );
}

/** One slice of an exposure, placed between two consecutive frames. */
export interface ExposureSlice {
  /** Index of the first frame of the pair. */
  pair: number;
  /** Where the slice falls in the pair; outside 0..1 past the first or last frame. */
  t: number;
  /** Its length, in the same unit. */
  length: number;
  /** Which frame of the pair sits nearest the middle of the exposure. */
  anchor: 0 | 1;
}

/** Cut an exposure into `count` equal slices. `stamps` holds at least two times. */
export function planExposure(
  stamps: readonly number[],
  centerSec: number,
  halfSec: number,
  count: number,
): ExposureSlice[] {
  const slices: ExposureSlice[] = [];
  const step = (2 * halfSec) / count;
  let pair = 0;
  for (let i = 0; i < count; i++) {
    const at = centerSec - halfSec + (i + 0.5) * step;
    while (pair < stamps.length - 2 && at >= stamps[pair + 1]!) pair++;
    const a = stamps[pair]!;
    const span = Math.max(1e-6, stamps[pair + 1]! - a);
    slices.push({
      pair,
      t: (at - a) / span,
      length: step / span,
      anchor: Math.abs(a - centerSec) <= Math.abs(stamps[pair + 1]! - centerSec) ? 0 : 1,
    });
  }
  return slices;
}
