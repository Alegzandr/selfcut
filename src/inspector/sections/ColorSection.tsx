import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ResetIcon } from '@radix-ui/react-icons';
import { useStore } from '../../store/store';
import { Channel, Clip, ColorProp, EaseId } from '../../types';
import { COLOR_PROPS, TRACK_COLOR_PROPS, EASE_IDS, keyframesOf, sampleChannel } from '../../model';
import { PERCENT_ENTRY, SliderRow, type KeyframeControl } from '../SliderRow';
import { COLOR_RANGES, formatColorValue } from '../colorRanges';
import { importLutFromDisk } from '../../ui/lutActions';
import { editTargets } from '../../store/editTargets';

/** Two keyframe times within this many ms count as sitting on the same playhead. */
const ON_KEY_EPSILON_MS = 1;

/** Value of a colour channel at a clip-local time. Absent means identity (0). */
function valueAt(ch: Channel | undefined, localMs: number): number {
  return ch === undefined ? 0 : sampleChannel(ch, localMs);
}

/**
 * The LUT control: pick an imported table (or import a new `.cube`) and dial its
 * strength. Sits above the numeric sliders because the LUT is applied first — a
 * LOG→Rec.709 conversion is the base the sliders then fine-tune. Intensity is
 * live-set while dragging and committed as one undo step by the slider gesture.
 */
function LutRow({ clip }: { clip: Clip }) {
  const { t } = useTranslation();
  const lutId = useId();
  const luts = useStore((s) => s.project.luts) ?? [];
  const { setClipsLut, setClipLutIntensity, clearClipLut } = useStore.getState();
  const active = clip.color?.lut;
  // `setClipsLut` names its targets outright (the effect library hands it a
  // filtered list), so the picker resolves the selection itself - the two other
  // LUT actions take a single clip and spread over the selection in the store.
  const targets = () => {
    const st = useStore.getState();
    return editTargets(st.project, st.selectedClipIds, clip.id);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <label htmlFor={lutId} className="w-16 flex-none text-xs text-zinc-500">
          {t('inspector.lut')}
        </label>
        <select
          id={lutId}
          value={active?.id ?? ''}
          onChange={(e) =>
            e.target.value ? setClipsLut(targets(), e.target.value) : clearClipLut(clip.id)
          }
          className="min-w-0 flex-1 rounded-md border border-hair-strong bg-zinc-800 px-2 py-1 text-xs text-zinc-200 outline-none focus:border-brand-500"
        >
          <option value="">{t('inspector.lut.none')}</option>
          {luts.map((lut) => (
            <option key={lut.id} value={lut.id}>
              {lut.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="touch-hit flex-none rounded-md border border-hair-strong px-2 py-1 text-2xs text-zinc-300 hover:bg-zinc-800/70 active:bg-zinc-800"
          onClick={() => importLutFromDisk((id) => setClipsLut(targets(), id))}
          title={t('inspector.lut.import')}
        >
          {t('inspector.lut.import')}
        </button>
      </div>
      {active && (
        <SliderRow
          label={t('inspector.lut.intensity')}
          value={active.intensity}
          min={0}
          max={1}
          step={0.01}
          format={(v) => `${Math.round(v * 100)}%`}
          entry={PERCENT_ENTRY}
          defaultValue={1}
          onChange={(v) => setClipLutIntensity(clip.id, v)}
        />
      )}
    </div>
  );
}

/**
 * Colour grading ("Adjust"): brightness, contrast, saturation, white balance,
 * vignette and sharpening, run through the WebGL colour pass, plus the two blurs
 * that are drawn on their own. Shown for video and
 * image clips.
 *
 * Parameters only. The one-tap looks (B&W, Warm, Vintage…) that used to head
 * this section are the library's Effects tab now: the catalogue is where you
 * pick a grade, the inspector is where you tune the one you picked.
 *
 * Every parameter is keyframable, exactly like the transform props - the same
 * diamond, the same easing picker. A grade that can only be constant is a grade
 * that cannot follow a shot as its light changes.
 */
export function ColorSection({ clip }: { clip: Clip }) {
  const { t } = useTranslation();
  const { updateClipColorLive, toggleClipKeyframe, setClipKeyframesEase, setSelectedKeyframesEase, updateClipCommitted } =
    useStore.getState();
  const selectedKeyframes = useStore((s) => s.selectedKeyframes);
  // Subscribed so the sliders track the value at the playhead as it moves: an
  // animated parameter reads its sampled value, not a stale constant.
  const currentTimeMs = useStore((s) => s.currentTimeMs);
  const local = currentTimeMs - clip.timelineStartMs;
  const color = clip.color;
  const isFootage = useStore((s) => clip.kind === 'media' && s.assets[clip.assetId]?.kind === 'video');
  // A still or a composition has no neighbouring frames to read movement from.
  const props = isFootage ? COLOR_PROPS : TRACK_COLOR_PROPS;

  const kf = (prop: ColorProp, propLabel: string): KeyframeControl => {
    const keys = keyframesOf(clip, prop);
    return {
      animated: !!keys,
      onKey: (keys ?? []).some((k) => Math.abs(k.t - local) < ON_KEY_EPSILON_MS),
      onToggle: () => toggleClipKeyframe(clip.id, prop, currentTimeMs),
      label: `${t('inspector.keyframe')} · ${propLabel}`,
    };
  };

  // Easing of the colour keyframe under the playhead, if any: all params at a
  // given time share one picker, so read the first that has a key there.
  let easeAtPlayhead: EaseId | null = null;
  for (const prop of COLOR_PROPS) {
    const k = keyframesOf(clip, prop)?.find((kk) => Math.abs(kk.t - local) < ON_KEY_EPSILON_MS);
    if (k) {
      easeAtPlayhead = k.ease ?? 'inOut';
      break;
    }
  }
  const boxed = selectedKeyframes.length;

  return (
    <div className="space-y-3 border-t border-hair pt-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
          {t('inspector.adjust')}
        </h3>
        <button
          className="touch-hit flex items-center gap-1 rounded-md px-2 py-1 text-2xs text-zinc-400 hover:bg-zinc-800/70 active:bg-zinc-800"
          onClick={() => updateClipCommitted(clip.id, { color: undefined })}
        >
          <ResetIcon className="h-3 w-3" />
          {t('inspector.reset')}
        </button>
      </div>
      <LutRow clip={clip} />
      {props.map((key) => {
        const { min, max } = COLOR_RANGES[key];
        const label = t(`inspector.adjust.${key}`);
        return (
          <SliderRow
            key={key}
            label={label}
            value={valueAt(color?.[key], local)}
            min={min}
            max={max}
            step={0.01}
            format={(v) => formatColorValue(min, v)}
            entry={PERCENT_ENTRY}
            // Identity for every graded parameter: no lift, no vignette, no blur,
            // no sharpening, no motion blur.
            defaultValue={0}
            onChange={(v) => updateClipColorLive(clip.id, key, v, currentTimeMs)}
            keyframe={kf(key, label)}
          />
        );
      })}
      {/* Only shown when there is a key to re-ease: a picker that acts on nothing
          is worse than no picker. */}
      {easeAtPlayhead !== null && (
        <div className="flex items-center gap-2 pt-0.5">
          <span className="w-16 flex-none text-xs text-zinc-500">{t('inspector.easing')}</span>
          <div className="flex flex-1 flex-wrap gap-1">
            {EASE_IDS.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => (boxed ? setSelectedKeyframesEase(e) : setClipKeyframesEase(clip.id, local, e))}
                className={`touch-hit rounded px-1.5 py-1 text-2xs ${
                  easeAtPlayhead === e
                    ? 'brand-on'
                    : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700/60 active:bg-zinc-700'
                }`}
              >
                {t(`inspector.easing.${e}`)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
