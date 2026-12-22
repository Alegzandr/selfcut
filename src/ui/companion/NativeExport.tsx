import { useTranslation } from 'react-i18next';
import type { NativeFormat, NativeFormatId } from '../../companion/protocol';
import type { MediaAsset, Project } from '../../types';
import { NATIVE_RESOLUTIONS, type NativeResolution } from '../../companion/frameSize';
import { NATIVE_HINTS, NATIVE_LABELS, nativeSpec } from './nativeFormats';

/** One export row per native format, drawn like the presets it sits among. */
export function NativeFormatRows({
  formats,
  selected,
  resolution,
  project,
  assets,
  onSelect,
}: {
  formats: readonly NativeFormat[];
  selected: NativeFormatId | null;
  resolution: NativeResolution;
  project: Project;
  assets: Record<string, MediaAsset>;
  onSelect: (id: NativeFormatId) => void;
}) {
  const { t } = useTranslation();
  return formats.map((format) => {
    const spec = nativeSpec(format.id, resolution, project, assets);
    return (
      <button
        key={format.id}
        type="button"
        className={`block w-full rounded-xl border p-3 text-left ${selected === format.id ? 'border-brand-600 bg-brand-700/25' : 'border-hair-strong bg-zinc-950 hover:bg-zinc-900 active:bg-zinc-800'}`}
        onClick={() => onSelect(format.id)}
      >
        <div className="text-sm font-medium text-zinc-100">{t(NATIVE_LABELS[format.id])}</div>
        <div className="mt-0.5 text-xs text-zinc-400">
          {t(format.hardware ? 'export.native.description.bitrate' : 'export.native.description', {
            width: spec.width,
            height: spec.height,
            fps: spec.fps,
            container: format.ext.toUpperCase(),
            bitrate: Math.round(spec.videoBitrate / 1_000_000),
          })}
        </div>
        <div className="mt-1 text-2xs text-zinc-500">{t(NATIVE_HINTS[format.id])}</div>
      </button>
    );
  });
}

/** The size of the file: the native formats are not tied to a platform's. */
export function NativeResolutionPicker({
  value,
  onChange,
}: {
  value: NativeResolution;
  onChange: (value: NativeResolution) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="group"
      aria-label={t('export.native.resolution')}
      className="flex items-center gap-1 rounded-xl border border-hair-strong bg-zinc-950 p-1.5 pl-2.5"
    >
      <span aria-hidden className="mr-auto text-xs text-zinc-400">
        {t('export.native.resolution')}
      </span>
      {NATIVE_RESOLUTIONS.map((resolution) => (
        <button
          key={resolution}
          type="button"
          aria-pressed={value === resolution}
          onClick={() => onChange(resolution)}
          className={`touch-hit rounded-lg px-2 py-1 text-2xs font-medium tabular-nums ${
            value === resolution ? 'brand-on' : 'text-zinc-300 hover:bg-zinc-800'
          }`}
        >
          {resolution === '4k' ? '4K' : `${resolution}p`}
        </button>
      ))}
    </div>
  );
}
