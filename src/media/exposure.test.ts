import { describe, expect, it } from 'vitest';
import type { VideoSample } from 'mediabunny';
import { exposureHalfSec, planExposure, type Shutter } from './exposure';
import { ExposureReader } from './exposureReader';

const shutter = (over: Partial<Shutter> = {}): Shutter => ({
  amount: 0.5,
  rate: 1,
  outputStepSec: 1 / 30,
  interpolate: false,
  ...over,
});

describe('exposureHalfSec', () => {
  it('opens for half a frame at 180 degrees', () => {
    expect(2 * exposureHalfSec(shutter(), 1 / 30)).toBeCloseTo(1 / 60, 9);
  });

  it('follows the output when the source has frames to spare', () => {
    // 120 fps capture, 60 fps export: the blur of a 60 fps camera.
    expect(2 * exposureHalfSec(shutter({ outputStepSec: 1 / 60 }), 1 / 120)).toBeCloseTo(1 / 120, 9);
    // 4x speed: a picture stands for four source frames.
    expect(2 * exposureHalfSec(shutter({ rate: 4 }), 1 / 30)).toBeCloseTo(4 / 60, 9);
  });

  it('follows the source when the output only repeats it', () => {
    expect(2 * exposureHalfSec(shutter({ outputStepSec: 1 / 60 }), 1 / 30)).toBeCloseTo(1 / 60, 9);
  });

  it('does not take a held frame for a slow shutter', () => {
    expect(exposureHalfSec(shutter(), 3)).toBeLessThanOrEqual(0.025);
  });
});

describe('planExposure', () => {
  it('spreads evenly around the centre and anchors on it', () => {
    const plan = planExposure([0, 1, 2], 1, 0.25, 4);
    expect(plan.map((s) => s.pair)).toEqual([0, 0, 1, 1]);
    expect(plan.map((s) => s.anchor)).toEqual([1, 1, 0, 0]);
    expect(plan.map((s) => s.pair + s.t)).toEqual([0.8125, 0.9375, 1.0625, 1.1875]);
  });

  it('carries the movement on past the first frame', () => {
    const plan = planExposure([0, 1], 0, 0.25, 2);
    expect(plan.map((s) => s.t)).toEqual([-0.125, 0.125]);
  });
});

/** A source of numbered frames that counts what is left open. */
function source(count: number, fps: number) {
  const state = { open: 0, seeks: 0, decoded: 0 };
  const sample = (timestamp: number): VideoSample => {
    state.open++;
    return {
      timestamp,
      clone: () => sample(timestamp),
      close: () => void state.open--,
    } as unknown as VideoSample;
  };
  return {
    state,
    async *samples(start: number) {
      state.seeks++;
      // Past the end, mediabunny opens on the last frame.
      const first = Math.min(count - 1, Math.floor(start * fps + 1e-6));
      for (let i = Math.max(0, first); i < count; i++) {
        state.decoded++;
        yield sample(i / fps);
      }
    },
  };
}

const frames = (e: { samples: VideoSample[] } | null, fps: number) =>
  e!.samples.map((s) => Math.round(s.timestamp * fps));

describe('ExposureReader', () => {
  it('hands over a frame with its two neighbours', async () => {
    const reader = new ExposureReader(source(100, 30));
    const e = await reader.read(10 / 30, shutter());
    expect(frames(e, 30)).toEqual([9, 10, 11]);
    expect(e!.main).toBe(1);
    expect(e!.centerSec).toBeCloseTo(10 / 30, 9);
  });

  it('walks forward on one iterator, and leaves nothing open', async () => {
    const src = source(60, 30);
    const reader = new ExposureReader(src);
    for (let i = 0; i < 60; i++) await reader.read(i / 30, shutter());
    expect(src.state.seeks).toBe(1);
    expect(src.state.decoded).toBe(60);
    await reader.close();
    expect(src.state.open).toBe(0);
  });

  it('gives the same exposure wherever the walk began', async () => {
    for (const s of [shutter(), shutter({ rate: 12, amount: 1 }), shutter({ rate: 0.4, interpolate: true })]) {
      const walked = new ExposureReader(source(400, 30));
      let last = null;
      for (let i = 0; i <= 20; i++) last = await walked.read((i / 30) * s.rate, s);
      const jumped = await new ExposureReader(source(400, 30)).read((20 / 30) * s.rate, s);
      expect(frames(jumped, 30)).toEqual(frames(last, 30));
      expect(jumped!.centerSec).toBe(last!.centerSec);
      expect(jumped!.halfSec).toBe(last!.halfSec);
    }
  });

  it('covers a sped up exposure with a handful of frames', async () => {
    const reader = new ExposureReader(source(2000, 30));
    const s = shutter({ rate: 16, amount: 1 });
    const e = await reader.read(10, s);
    expect(e!.samples.length).toBeLessThanOrEqual(6);
    expect(e!.samples[0]!.timestamp).toBeLessThanOrEqual(e!.centerSec - e!.halfSec);
    expect(e!.samples.at(-1)!.timestamp).toBeGreaterThanOrEqual(e!.centerSec + e!.halfSec);
  });

  it('works at both ends of the source, and backwards', async () => {
    const reader = new ExposureReader(source(10, 30));
    expect(frames(await reader.read(0, shutter()), 30)).toEqual([0, 1]);
    expect(frames(await reader.read(9 / 30, shutter()), 30)).toEqual([8, 9]);
    expect(frames(await reader.read(5, shutter()), 30)).toEqual([8, 9]);
    expect(frames(await reader.read(4 / 30, shutter()), 30)).toEqual([3, 4, 5]);
  });

  it('answers null when nothing decodes', async () => {
    expect(await new ExposureReader(source(0, 30)).read(1, shutter())).toBeNull();
  });
});
