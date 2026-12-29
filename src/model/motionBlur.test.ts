import { describe, expect, it } from 'vitest';
import type { Clip, MediaAsset, Track } from '../types';
import { EFFECTS_BY_ID } from '../effects/catalog';
import { trackAcceptsEffect } from '../effects/apply';
import { clipShutter, resolveMotionBlur } from './clip';
import { TRACK_COLOR_PROPS } from './keyframeTarget';

const clip = (over: Partial<Clip> = {}): Clip =>
  ({
    id: 'c',
    kind: 'media',
    assetId: 'a',
    timelineStartMs: 1000,
    sourceInMs: 0,
    sourceOutMs: 4000,
    speed: 1,
    volume: 1,
    fadeInMs: 0,
    fadeOutMs: 0,
    ...over,
  }) as Clip;

describe('clipShutter', () => {
  it('is absent without the effect, so nothing else decodes more than it did', () => {
    expect(clipShutter(clip(), 1000, 30)).toBeUndefined();
    expect(clipShutter(clip({ color: { motionBlur: 0, blur: 1 } }), 1000, 30)).toBeUndefined();
  });

  it('follows the speed of the clip and of the compositions around it', () => {
    const c = clip({ color: { motionBlur: 0.5 }, speed: 2 });
    expect(clipShutter(c, 1000, 25, 3)).toEqual({
      amount: 0.5,
      rate: 6,
      outputStepSec: 0.04,
      interpolate: false,
    });
  });

  it('rebuilds the frames in between on a slowed down clip, unless told not to', () => {
    const slow = clip({ color: { motionBlur: 0.5 }, speed: 0.5 });
    expect(clipShutter(slow, 1000, 30)!.interpolate).toBe(true);
    expect(clipShutter({ ...slow, frameBlend: 'sharp' } as Clip, 1000, 30)!.interpolate).toBe(false);
  });

  it('samples its keyframes at clip-local time', () => {
    const c = clip({ color: { motionBlur: [{ t: 0, value: 0 }, { t: 1000, value: 1, ease: 'linear' }] } });
    expect(resolveMotionBlur(c, 1000)).toBe(0);
    expect(resolveMotionBlur(c, 2000)).toBe(1);
  });
});

describe('the motion blur effect', () => {
  const effect = EFFECTS_BY_ID.motionBlur!;

  it('applies to footage only', () => {
    expect(effect.accepts(clip(), { kind: 'video' } as MediaAsset)).toBe(true);
    expect(effect.accepts(clip(), { kind: 'image' } as MediaAsset)).toBe(false);
    expect(effect.accepts(clip({ kind: 'comp' } as Partial<Clip>), undefined)).toBe(false);
  });

  it('is refused by a whole lane, and not offered there', () => {
    expect(trackAcceptsEffect({ kind: 'video' } as Track, 'motionBlur')).toBe(false);
    expect(TRACK_COLOR_PROPS).not.toContain('motionBlur');
  });

  it('survives a look', () => {
    const blurred = clip({ color: { motionBlur: 0.7 } });
    expect(EFFECTS_BY_ID.vintage!.patch(blurred).color).toMatchObject({ motionBlur: 0.7, vignette: 0.4 });
  });
});
