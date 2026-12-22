import type { AspectRatio } from '../types';
import { presetsForAspect, type Mp4Preset } from '../export/presets';
import type { RenderParams } from './protocol';

export type NativeResolution = NonNullable<RenderParams['resolution']>;
export const NATIVE_RESOLUTIONS: readonly NativeResolution[] = ['720', '1080', '1440', '4k'];

/**
 * The platform preset that stands on a resolution rung. Read off the presets
 * rather than listed again, so that "1080" is the same frame whichever encoder
 * draws it.
 */
export function rungPreset(aspect: AspectRatio, resolution: NativeResolution): Mp4Preset {
  const preset = presetsForAspect(aspect).find(
    (p): p is Mp4Preset =>
      p.kind === 'mp4' && p.group === 'social' && p.qualityKey === `export.quality.${resolution}`,
  );
  if (!preset) throw new Error(`no ${resolution} rung for ${aspect}`);
  return preset;
}

export function nativeFrameSize(
  aspect: AspectRatio,
  resolution: NativeResolution,
): { width: number; height: number } {
  const { width, height } = rungPreset(aspect, resolution);
  return { width, height };
}
