import type { ParseKeys } from 'i18next';
import type { NativeFormat, NativeFormatId } from '../../companion/protocol';
import { rungPreset, type NativeResolution } from '../../companion/frameSize';
import { resolveMp4Preset, type ExportDoor } from '../../export/presets';
import type { MediaAsset, Project } from '../../types';

/** How the export sheet presents what the Companion can encode. */

/** Codec names alone, for a list: they read the same in every language. */
export const NATIVE_NAMES: Record<NativeFormatId, string> = {
  prores422hq: 'ProRes 422 HQ',
  prores4444: 'ProRes 4444',
  dnxhr_hq: 'DNxHR HQ',
  h264_hw: 'H.264',
  hevc_hw: 'H.265',
};

export const NATIVE_LABELS: Record<NativeFormatId, ParseKeys> = {
  prores422hq: 'export.native.prores422hq.label',
  prores4444: 'export.native.prores4444.label',
  dnxhr_hq: 'export.native.dnxhr_hq.label',
  h264_hw: 'export.native.h264_hw.label',
  hevc_hw: 'export.native.hevc_hw.label',
};

export const NATIVE_HINTS: Record<NativeFormatId, ParseKeys> = {
  prores422hq: 'export.native.prores422hq.hint',
  prores4444: 'export.native.prores4444.hint',
  dnxhr_hq: 'export.native.dnxhr_hq.hint',
  h264_hw: 'export.native.h264_hw.hint',
  hevc_hw: 'export.native.hevc_hw.hint',
};

/** Mezzanine codecs are material for an editor, the others are finished files. */
const DOOR: Record<NativeFormatId, ExportDoor> = {
  prores422hq: 'handoff',
  dnxhr_hq: 'handoff',
  prores4444: 'handoff',
  hevc_hw: 'publish',
  h264_hw: 'publish',
};
const ORDER = Object.keys(DOOR) as NativeFormatId[];

export function formatsBehind(door: ExportDoor, formats: readonly NativeFormat[]): NativeFormat[] {
  return ORDER.flatMap((id) => formats.filter((f) => f.id === id && DOOR[id] === door));
}

/**
 * Start from what was filmed: a master of 4K rushes is a 4K master. Never below
 * 1080p, where a title or a crop still has something to gain.
 */
export function defaultResolution(assets: Record<string, MediaAsset>): NativeResolution {
  let short = 0;
  for (const asset of Object.values(assets)) {
    if (asset.kind === 'video') short = Math.max(short, Math.min(asset.width ?? 0, asset.height ?? 0));
  }
  return short >= 2160 ? '4k' : short >= 1440 ? '1440' : '1080';
}

export interface NativeSpec {
  width: number;
  height: number;
  fps: number;
  videoBitrate: number;
}

/** H.265 needs well under H.264's bitrate for the same picture (see `hevc1080`). */
const HEVC_BITRATE_SCALE = 0.6;

/**
 * Frame size, cadence and bitrate, read off the platform preset of the same
 * resolution: a rung means the same thing whichever encoder draws it.
 */
export function nativeSpec(
  format: NativeFormatId,
  resolution: NativeResolution,
  project: Project,
  assets: Record<string, MediaAsset>,
): NativeSpec {
  const preset = rungPreset(project.aspectRatio, resolution);
  const { width, height, fps, videoBitrate } = resolveMp4Preset(preset, project, assets);
  return {
    width,
    height,
    fps,
    videoBitrate: Math.round(videoBitrate * (format === 'hevc_hw' ? HEVC_BITRATE_SCALE : 1)),
  };
}
