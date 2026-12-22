import { describe, expect, it } from 'vitest';
import { NATIVE_RESOLUTIONS } from '../../companion/frameSize';
import type { NativeFormat } from '../../companion/protocol';
import { createEmptyProject } from '../../store/projectOps';
import type { AspectRatio } from '../../types';
import { defaultResolution, formatsBehind, nativeSpec } from './nativeFormats';

const format = (id: NativeFormat['id'], hardware = false): NativeFormat => ({ id, ext: 'mov', encoder: 'x', hardware });

describe('native export formats', () => {
  it('sorts masters from finished files, in a fixed order', () => {
    const all = [format('h264_hw', true), format('prores4444'), format('hevc_hw', true), format('prores422hq')];
    expect(formatsBehind('handoff', all).map((f) => f.id)).toEqual(['prores422hq', 'prores4444']);
    expect(formatsBehind('publish', all).map((f) => f.id)).toEqual(['hevc_hw', 'h264_hw']);
    expect(formatsBehind('handoff', [])).toEqual([]);
  });

  it.each<AspectRatio>(['16:9', '9:16', '1:1', '4:5'])('has every resolution in %s', (aspectRatio) => {
    const project = { ...createEmptyProject(), aspectRatio };
    const [w, h] = aspectRatio.split(':').map(Number) as [number, number];
    for (const resolution of NATIVE_RESOLUTIONS) {
      const spec = nativeSpec('hevc_hw', resolution, project, {});
      expect(spec.width / spec.height).toBeCloseTo(w / h, 1);
      expect(spec.videoBitrate).toBeLessThan(nativeSpec('h264_hw', resolution, project, {}).videoBitrate);
    }
  });

  it('defaults to 1080p without footage', () => {
    expect(defaultResolution({})).toBe('1080');
  });
});
