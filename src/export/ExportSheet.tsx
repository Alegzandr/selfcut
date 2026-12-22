import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { useEnterMotion } from '../ui/motion';
import { Trans, useTranslation } from 'react-i18next';
import {
  CheckCircledIcon,
  Cross2Icon,
  CrossCircledIcon,
  DownloadIcon,
  UpdateIcon,
} from '@radix-ui/react-icons';
import { useStore } from '../store/store';
import i18n from '../i18n';
import { formatTime } from '../lib/time';
import {
  DOOR_GROUPS,
  type ExportDoor,
  exportFileName,
  fpsCapBinds,
  presetSectionsForAspect,
  stampedBaseName,
  projectSourceFps,
  resolveMp4Preset,
  ExportPreset,
  type ExportVideoCodec,
  PresetGroup,
} from './presets';

/**
 * How each codec is named in the row that describes what will be encoded.
 *
 * Not translated: these are the codecs' own names, and "H.265" is "H.265" in
 * every locale. The row used to say "H.264" for all three, so the HEVC and AV1
 * presets described themselves as the codec they exist to avoid.
 */
const CODEC_LABELS: Record<ExportVideoCodec, string> = {
  avc: 'H.264',
  hevc: 'H.265',
  av1: 'AV1',
};
import {
  startExport,
  downloadBlob,
  ExportCanceledError,
  type ExportFallback,
  ExportHandle,
} from './exporter';
import { setStoredNormalize, storedNormalize } from './exportPrefs';
import { startHandoff } from './handoff/handoff';
import { cleanName } from './handoff/folder';
import { reviewProject, type ReviewIssue } from './review';
import { ExportReview, type ReviewActions } from './ExportReview';
import { forEachProjectClip } from '../model';
import { useIsCoarsePointer } from '../lib/device';
import { ensureCompanion, offeredFormats, useCompanion } from '../companion/store';
import { CompanionError, companionJson } from '../companion/connection';
import type { NativeResolution } from '../companion/frameSize';
import type { NativeFormat, NativeFormatId } from '../companion/protocol';
import { NativeFormatRows, NativeResolutionPicker } from '../ui/companion/NativeExport';
import {
  defaultResolution,
  formatsBehind,
  NATIVE_LABELS,
  nativeSpec,
} from '../ui/companion/nativeFormats';
import { openPreferences } from '../ui/preferencesTab';
import { MASTER_TARGET_LUFS, type MasterNormalization } from '../lib/loudness';
import {
  estimateRemainingMs,
  formatDuration,
  formatRemaining,
  pushSample,
  ProgressSample,
} from './renderClock';

type Phase =
  | { kind: 'idle' }
  /**
   * `fallback` is set when the encoder stopped responding and the render
   * started over on gentler terms. It is the only thing standing between the
   * user and a progress bar that visibly went backwards for no reason.
   */
  | {
      kind: 'rendering';
      progress: number;
      fallback?: ExportFallback;
      /** The Companion is being started: nothing is rendering yet. */
      waking?: boolean;
    }
  /**
   * `blob` is null when the render went straight to the file the user picked.
   * `stems` is set for an editor's folder: how many audio lanes it carries.
   * `path` is set when the Companion wrote the file: where it is on the disk.
   */
  | {
      kind: 'done';
      filename: string;
      blob: Blob | null;
      normalization: MasterNormalization | null;
      stems?: number;
      path?: string;
    }
  | { kind: 'error'; message: string };

/**
 * Elapsed / remaining readout for the render in flight.
 *
 * It runs its own ticker rather than deriving the time from `progress`: the
 * worker only reports every few frames, and a big frame can stall the callback
 * for seconds - the elapsed time has to keep moving anyway.
 */
function useRenderClock(rendering: boolean, progress: number) {
  const [clock, setClock] = useState<{ elapsedMs: number; remainingMs: number | null }>({
    elapsedMs: 0,
    remainingMs: null,
  });
  const startedAtRef = useRef<number | null>(null);
  const samplesRef = useRef<ProgressSample[]>([]);

  const update = useCallback(() => {
    const startedAt = startedAtRef.current;
    if (startedAt === null) return;
    const now = performance.now();
    setClock({
      elapsedMs: now - startedAt,
      remainingMs: estimateRemainingMs(samplesRef.current, now),
    });
  }, []);

  useEffect(() => {
    if (!rendering) return;
    const startedAt = performance.now();
    startedAtRef.current = startedAt;
    samplesRef.current = [{ atMs: startedAt, progress: 0 }];
    // Twice a second, so a whole-second readout never lags visibly behind.
    const id = window.setInterval(update, 500);
    return () => {
      window.clearInterval(id);
      startedAtRef.current = null;
      samplesRef.current = [];
      setClock({ elapsedMs: 0, remainingMs: null });
    };
  }, [rendering, update]);

  useEffect(() => {
    if (startedAtRef.current === null) return;
    samplesRef.current = pushSample(samplesRef.current, {
      atMs: performance.now(),
      progress,
    });
    update();
  }, [progress, update]);

  return clock;
}

/** A loudness to a tenth, in the locale: "-14,0". */
const lufs = (v: number) =>
  new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v);

/** A gain in dB with its sign: "+8,4", "-2,0". */
const signedDb = (v: number) =>
  new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero',
  }).format(v);

export function ExportSheet() {
  const { t } = useTranslation();
  const sheet = useEnterMotion({ y: '110%' });
  const open = useStore((s) => s.exportOpen);
  const project = useStore((s) => s.project);
  const assets = useStore((s) => s.assets);
  const aspectRatio = project.aspectRatio;
  const region = useStore((s) => s.loopRegion);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [group, setGroup] = useState<PresetGroup>('social');
  /** A finished file to publish, or material for an editor to re-cut. */
  const [door, setDoor] = useState<ExportDoor>('publish');
  /**
   * A format the Local Companion encodes, when one is picked. Beside
   * `selectedId` rather than a preset among the others: it exists only while a
   * Companion offers it, and nothing below may depend on that.
   */
  const [nativeId, setNativeId] = useState<NativeFormatId | null>(null);
  /** Null follows the footage. */
  const [nativeSize, setNativeSize] = useState<NativeResolution | null>(null);
  /** Whether the editor's folder carries the rushes, or only refers to them. */
  const [includeRushes, setIncludeRushes] = useState(true);
  const [regionOnly, setRegionOnly] = useState(true);
  /**
   * Off by default, and deliberately not remembered between exports: the extra
   * frames are duplicates of what was filmed, so paying for them has to be a
   * choice made about THIS render rather than one made once and forgotten.
   */
  const [forceMaxFps, setForceMaxFps] = useState(false);
  /** Remembered: how the master is delivered is a habit, not a per-render call. */
  const [normalize, setNormalize] = useState(storedNormalize);
  /**
   * The base name of the file to write, without its extension. Empty until the
   * user types one: the placeholder shows the stamped default, and typing over
   * it is the one thing a monteur exporting "ep12-final-v3" ever wants to do.
   */
  const [baseName, setBaseName] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const handleRef = useRef<Pick<ExportHandle, 'cancel'> | null>(null);
  // Set when the user cancels: the promise then rejects with "canceled", which
  // must land back on the idle screen, not on the error screen.
  const canceledRef = useRef(false);
  /**
   * Which run the sheet is showing. Bumped by every start and every cancel, so
   * a run that is still winding down after a cancel - the editor's folder only
   * stops between slices - can no longer move the bar, reset the screen or
   * drop the handle of the run that replaced it.
   */
  const runRef = useRef(0);

  const coarse = useIsCoarsePointer();
  const offered = useCompanion(offeredFormats);
  const companionKnown = useCompanion((s) => s.paired);

  // Never empty: the audio presets fit every aspect ratio, and 'social' always
  // has the destination for this one.
  const sections = presetSectionsForAspect(aspectRatio).filter((s) => DOOR_GROUPS[door].includes(s.group));
  const active = sections.find((s) => s.group === group) ?? sections[0]!;
  // Masters sit behind the editor's door, hardware encodes among the finished
  // files. With no Companion both lists are empty and the sheet is unchanged.
  const natives =
    active.group === 'handoff' || active.group === 'custom' ? formatsBehind(door, offered) : [];
  const native = natives.find((f) => f.id === nativeId) ?? null;
  const resolution = nativeSize ?? defaultResolution(assets);
  // The pick is resolved inside the visible category, so switching category
  // falls back to its first preset and the CTA always names a row on screen -
  // while `selectedId` still remembers the choice made in another category.
  // Behind the editor's door the folder is the first row, and the default.
  const folderSelected =
    door === 'handoff' && !native && !active.presets.some((p) => p.id === selectedId);
  const selected = active.presets.find((p) => p.id === selectedId) ?? active.presets[0]!;
  const exportedRegion = region && regionOnly ? region : null;
  const ext = native ? native.ext : folderSelected ? 'zip' : selected.kind === 'mp3' ? 'mp3' : 'mp4';
  const defaultBase = native
    ? stampedBaseName(native.id.replaceAll('_', '-'))
    : folderSelected
      ? stampedBaseName('editor')
      : exportFileName(selected).replace(/\.[^.]+$/, '');
  // Material for an editor leaves raw: the master normalization moves the whole
  // mix, and that is the editor's call to make, not the one handing over.
  const effectiveNormalize = door === 'publish' && normalize;

  // The last look before publishing. Only behind the Publish door: material
  // for an editor is not a finished video, and its black gaps and missing
  // captions are the editor's to decide. Only while the sheet is open: it is
  // mounted for the whole session, and the project changes on every frame of
  // a drag.
  const reviewTarget =
    !open || door !== 'publish'
      ? null
      : selected.kind === 'mp3'
        ? 'audio'
        : active.group === 'social'
          ? 'social'
          : 'video';
  const issues = useMemo(
    () =>
      reviewTarget
        ? reviewProject({ project, assets, region: exportedRegion, target: reviewTarget, normalize })
        : [],
    [project, assets, exportedRegion, reviewTarget, normalize],
  );

  const reviewActions: ReviewActions = {
    fix: (issue: ReviewIssue) => {
      const st = useStore.getState();
      if (issue.id === 'uiZone' || issue.id === 'letterbox') st.applyClipFraming(issue.fixes);
      if (issue.id === 'loudness') {
        setNormalize(true);
        setStoredNormalize(true);
      }
    },
    show: (issue: ReviewIssue) => {
      const st = useStore.getState();
      close();
      if (issue.id === 'disconnected') {
        // The media library is where a missing source is reconnected.
        st.setLibraryTab('media');
        st.setLibraryOpen(true);
      }
      if (issue.id === 'blackGaps') st.seek(issue.gaps[0]!.startMs);
      if (issue.id === 'uiZone') {
        const first = issue.clipIds.find((id) => !issue.fixes.some((f) => f.clipId === id)) ?? issue.clipIds[0]!;
        st.selectClip(first);
        forEachProjectClip(st.project, (clip) => {
          if (clip.id === first) st.seek(clip.timelineStartMs);
        });
      }
      if (issue.id === 'noCaptions') {
        // Auto-captions run on the selected clip: hand the pane a clip that
        // talks, the first footage with sound on the cut.
        let speaker: string | null = null;
        forEachProjectClip(st.project, (clip) => {
          if (!speaker && st.assets[clip.assetId]?.kind === 'video' && st.assets[clip.assetId]?.hasAudio) speaker = clip.id;
        });
        if (speaker) st.selectClip(speaker);
        st.setInspectorTab('subtitles');
        st.setInspectorOpen(true);
      }
    },
  };
  // Characters no file system accepts, dropped rather than rejected: a save
  // dialog that refuses the name is worse than one that quietly fixes it.
  const cleanBase = cleanName(baseName);
  const fileName = `${cleanBase || defaultBase}.${ext}`;
  const { elapsedMs, remainingMs } = useRenderClock(
    phase.kind === 'rendering',
    phase.kind === 'rendering' ? phase.progress : 0,
  );

  const close = () => {
    runRef.current++;
    canceledRef.current = true;
    handleRef.current?.cancel();
    handleRef.current = null;
    setPhase({ kind: 'idle' });
    useStore.getState().setExportOpen(false);
  };

  // Reload, close-tab and the back swipe all end a render without a word, and
  // every other way out of the sheet is already disabled while one runs. The
  // listener exists only for the length of the render: a page with a
  // `beforeunload` handler is not eligible for the back/forward cache.
  const handingOver = useRef(false);
  const handOver = (blob: Blob, filename: string) => {
    handingOver.current = true;
    try {
      downloadBlob(blob, filename);
    } finally {
      // Not synchronously: the unload check runs when the click's navigation
      // starts, which is not guaranteed to be inside `click()` itself.
      window.setTimeout(() => (handingOver.current = false), 1000);
    }
  };
  useEffect(() => {
    if (phase.kind !== 'rendering') return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // The finished file is handed to the browser by clicking a download
      // link, and that click is announced as an unload while the sheet is
      // still on its rendering phase. Prompting there would ask the user
      // whether to leave over the very download they were waiting for.
      if (handingOver.current) return;
      e.preventDefault();
      // Still what Safari and older Chromium key the prompt on.
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [phase.kind]);

  // Escape closes the sheet - except mid-render, where closing would silently
  // throw away the export (cancel stays an explicit button press).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (phase.kind !== 'rendering') close();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, phase.kind]);

  /** Start a run: the screen follows it until another run starts or it is canceled. */
  const begin = () => {
    const id = ++runRef.current;
    canceledRef.current = false;
    setPhase({ kind: 'rendering', progress: 0 });
    return () => runRef.current === id;
  };

  const settle = <T,>(promise: Promise<T>, isCurrent: () => boolean, onDone: (result: T) => void) =>
    promise
      .then((result) => {
        if (isCurrent()) onDone(result);
      })
      .catch((err: unknown) => {
        if (!isCurrent()) return;
        // User-initiated (cancel button, or dismissing the save picker): back
        // to idle, not an error.
        if (canceledRef.current || err instanceof ExportCanceledError) {
          setPhase({ kind: 'idle' });
          return;
        }
        setPhase({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      })
      .finally(() => {
        if (isCurrent()) handleRef.current = null;
      });

  const runFolder = () => {
    const isCurrent = begin();
    const handle = startHandoff(
      project,
      assets,
      { baseName: cleanBase || defaultBase, region: exportedRegion, includeRushes },
      (progress) => {
        if (isCurrent()) setPhase((p) => (p.kind === 'rendering' ? { ...p, progress } : p));
      },
    );
    handleRef.current = handle;
    void settle(handle.promise, isCurrent, ({ blob, filename, stems }) => {
      handOver(blob, filename);
      setPhase({ kind: 'done', filename, blob, normalization: null, stems });
    });
  };

  /**
   * Render through the Companion. It is optional down to this moment: when it
   * cannot be started, or goes away half-way, the run ends on a sentence that
   * says so and the sheet comes back with everything the browser can do.
   */
  const runNative = (format: NativeFormat) => {
    const isCurrent = begin();
    const spec = nativeSpec(format.id, resolution, project, assets);
    const start = async () => {
      if (!useCompanion.getState().connection) {
        setPhase({ kind: 'rendering', progress: 0, waking: true });
      }
      const connection = await ensureCompanion();
      // Canceled while the app was starting: nothing to stop, nothing to begin.
      if (!isCurrent()) throw new ExportCanceledError(t('errors.export.canceled'));
      if (!connection) throw new Error(t('export.native.unavailable'));
      setPhase({ kind: 'rendering', progress: 0 });
      const { startNativeExport } = await import('../companion/nativeExport');
      if (!isCurrent()) throw new ExportCanceledError(t('errors.export.canceled'));
      const handle = startNativeExport(
        {
          connection,
          project,
          assets,
          format: format.id,
          width: spec.width,
          height: spec.height,
          ...(format.hardware ? { videoBitrate: spec.videoBitrate } : {}),
          region: exportedRegion,
          normalize: effectiveNormalize,
          name: cleanBase || defaultBase,
        },
        (progress) => {
          if (isCurrent()) setPhase((p) => (p.kind === 'rendering' ? { ...p, progress } : p));
        },
      );
      handleRef.current = handle;
      // Stopped with the connection rather than at the next frame that fails to
      // go: who answers on that port from here on is anyone's guess.
      let lost = false;
      const stopWatching = useCompanion.subscribe((s) => {
        if (s.connection === connection || lost) return;
        lost = true;
        handle.cancel();
      });
      return handle.promise.finally(stopWatching).catch((err: unknown) => {
        // Back to the browser's own formats: the one just picked is gone.
        if (lost || (err instanceof CompanionError && err.code === 'unreachable')) {
          setNativeId(null);
          throw new Error(t('export.native.lost'), { cause: err });
        }
        if (!(err instanceof CompanionError)) throw err;
        throw new Error(t('export.native.failed', { detail: err.message }), { cause: err });
      });
    };
    void settle(start(), isCurrent, ({ name, path }) =>
      setPhase({ kind: 'done', filename: name, blob: null, normalization: null, path }),
    );
  };

  const reveal = (path: string) => {
    const { connection } = useCompanion.getState();
    const failed = () => useStore.getState().setError(t('export.native.revealFailed'));
    if (!connection) return failed();
    void companionJson(connection, '/v1/reveal', { method: 'POST', json: { path } }).catch(failed);
  };

  const run = (preset: ExportPreset) => {
    if (native) {
      runNative(native);
      return;
    }
    if (folderSelected) {
      runFolder();
      return;
    }
    const isCurrent = begin();
    const handle = startExport(
      project,
      assets,
      preset,
      (progress) => {
        if (isCurrent()) setPhase((p) => (p.kind === 'rendering' ? { ...p, kind: 'rendering', progress } : p));
      },
      exportedRegion,
      {
        forceMaxFps,
        normalize: effectiveNormalize,
        fileName,
        onFallback: (fallback) => {
          if (isCurrent()) setPhase((p) => (p.kind === 'rendering' ? { ...p, fallback } : p));
        },
      },
    );
    handleRef.current = handle;
    void settle(handle.promise, isCurrent, ({ blob, filename, normalization }) => {
      // Nothing to download when the worker streamed into the user's file.
      if (blob) handOver(blob, filename);
      setPhase({ kind: 'done', filename, blob, normalization });
    });
  };

  return (
    <AnimatePresence>
      {open && (
        <>
          <m.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            // Lighter while rendering: the preview behind it is showing the
            // frame being encoded, and a scrim built to push a picker forward
            // is the wrong amount of black in front of the thing being watched.
            className={`fixed inset-0 z-40 ${phase.kind === 'rendering' ? 'bg-black/25' : 'bg-black/60'}`}
            // Mid-render, a stray tap outside the sheet must not silently kill
            // an export: cancel stays an explicit button press.
            onClick={() => {
              if (phase.kind !== 'rendering') close();
            }}
          />
          <m.div
            {...sheet}
            transition={{ type: 'spring', damping: 28, stiffness: 320 }}
            role="dialog"
            aria-modal="true"
            aria-label={t('export.title')}
            className="fixed inset-x-0 bottom-0 z-50 max-h-[calc(100dvh-1rem)] space-y-3 overflow-y-auto overscroll-contain rounded-t-2xl border-t border-hair bg-zinc-900 p-4 md:max-h-[calc(100dvh-4rem)] pb-[max(1rem,env(safe-area-inset-bottom))] md:inset-x-auto md:left-1/2 md:bottom-8 md:w-[26rem] md:-translate-x-1/2 md:rounded-2xl md:border"
          >
            <div className="flex items-center justify-between">
              <h2 className="title-display text-sm text-zinc-50">{t('export.title')}</h2>
              <button
                className="touch-hit rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800/70 active:bg-zinc-800 disabled:opacity-40 pointer-coarse:p-2.5"
                aria-label={t('export.close')}
                // Mid-render the X must not silently throw the export away, same
                // as Escape and the backdrop: cancel stays an explicit button.
                disabled={phase.kind === 'rendering'}
                onClick={() => {
                  if (phase.kind !== 'rendering') close();
                }}
              >
                <Cross2Icon className="h-4 w-4" />
              </button>
            </div>

            {phase.kind === 'idle' && (
              <>
                {/* Two doors before any list: a finished file to post, or the
                    cut handed to an editor. They want different things - a
                    platform-ready level versus raw sound and the rushes - so
                    each door only shows what serves its own goal. */}
                <div className="grid grid-cols-2 gap-1.5" role="group" aria-label={t('export.door')}>
                  {(['publish', 'handoff'] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={door === d}
                      onClick={() => {
                        setDoor(d);
                        setGroup(DOOR_GROUPS[d][0]!);
                      }}
                      className={`touch-hit rounded-xl border px-3 py-2 text-left ${
                        door === d
                          ? 'border-brand-600 bg-brand-700/25'
                          : 'border-hair-strong bg-zinc-950 hover:bg-zinc-900 active:bg-zinc-800'
                      }`}
                    >
                      <span className="block text-sm font-medium text-zinc-100">{t(`export.door.${d}`)}</span>
                      <span className="block text-2xs text-zinc-400">{t(`export.door.${d}.hint`)}</span>
                    </button>
                  ))}
                </div>

                {/* One category at a time: all three lists stacked would bury
                    everything but the platform presets under a scroll. */}
                {sections.length > 1 && (
                <div className="flex gap-1" role="group" aria-label={t('export.category')}>
                  {sections.map((section) => (
                    <button
                      key={section.group}
                      type="button"
                      aria-pressed={section.group === active.group}
                      onClick={() => setGroup(section.group)}
                      className={`touch-hit flex-1 rounded-lg px-2 py-1.5 text-2xs font-medium ${
                        section.group === active.group
                          ? 'brand-on'
                          : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700/60 active:bg-zinc-700'
                      }`}
                    >
                      {t(section.titleKey)}
                    </button>
                  ))}
                </div>
                )}

                {/* Still scrollable: a category fits on a desktop sheet, not on a
                    phone in landscape. */}
                <div className="max-h-[min(30rem,40vh)] space-y-2 overflow-y-auto overscroll-contain pr-1">
                  {door === 'handoff' && (
                    <button
                      className={`block w-full rounded-xl border p-3 text-left ${folderSelected ? 'border-brand-600 bg-brand-700/25' : 'border-hair-strong bg-zinc-950 hover:bg-zinc-900 active:bg-zinc-800'}`}
                      onClick={() => {
                        setSelectedId(null);
                        setNativeId(null);
                      }}
                    >
                      <div className="text-sm font-medium text-zinc-100">{t('handoff.folder.label')}</div>
                      <div className="mt-0.5 text-xs text-zinc-400">{t('handoff.folder.description')}</div>
                      <div className="mt-1 text-2xs text-zinc-500">{t('handoff.folder.hint')}</div>
                    </button>
                  )}
                  {door === 'handoff' && (
                    <NativeFormatRows
                      formats={natives}
                      selected={native?.id ?? null}
                      resolution={resolution}
                      project={project}
                      assets={assets}
                      onSelect={setNativeId}
                    />
                  )}
                  {active.presets.map((preset) => {
                    // Resolved per preset, not once for the sheet: a custom preset
                    // can pin its own frame rate (and with it, its bitrate), so
                    // only the resolved values describe what this row encodes.
                    const resolved =
                      preset.kind === 'mp4'
                        ? resolveMp4Preset(preset, project, assets, { forceMaxFps })
                        : null;
                    return (
                      <button
                        key={preset.id}
                        className={`block w-full rounded-xl border p-3 text-left ${!native && !folderSelected && selected.id === preset.id ? 'border-brand-600 bg-brand-700/25' : 'border-hair-strong bg-zinc-950 hover:bg-zinc-900 active:bg-zinc-800'}`}
                        onClick={() => {
                          setSelectedId(preset.id);
                          setNativeId(null);
                        }}
                      >
                        <div className="text-sm font-medium text-zinc-100">
                          {t(preset.labelKey)}{preset.qualityKey && ` · ${t(preset.qualityKey)}`}
                        </div>
                        <div className="mt-0.5 text-xs text-zinc-400">
                          {resolved
                            ? t(resolved.descriptionKey, {
                                fps: resolved.fps,
                                width: resolved.width,
                                height: resolved.height,
                                codec: CODEC_LABELS[resolved.codec ?? 'avc'],
                                bitrate: Math.round(resolved.videoBitrate / 1_000_000),
                                audioBitrate: Math.round(resolved.audioBitrate / 1_000),
                              })
                            : t(preset.descriptionKey, {
                                bitrate: Math.round(preset.audioBitrate / 1_000),
                              })}
                        </div>
                        {preset.hintKey && (
                          <div className="mt-1 text-2xs text-zinc-500">{t(preset.hintKey)}</div>
                        )}
                      </button>
                    );
                  })}
                  {door === 'publish' && (
                    <NativeFormatRows
                      formats={natives}
                      selected={native?.id ?? null}
                      resolution={resolution}
                      project={project}
                      assets={assets}
                      onSelect={setNativeId}
                    />
                  )}
                  {/* The one mention of the Companion for someone who has none,
                      and only where its formats would have been the answer. */}
                  {door === 'handoff' && !companionKnown && !coarse && (
                    <p className="px-1 py-1 text-2xs text-zinc-400">
                      {t('export.native.quiet')}{' '}
                      <button
                        type="button"
                        className="rounded text-zinc-300 underline decoration-zinc-600 underline-offset-2 hover:text-zinc-100"
                        onClick={() => {
                          close();
                          openPreferences('companion');
                        }}
                      >
                        {t('export.native.quiet.link')}
                      </button>
                    </p>
                  )}
                </div>

                {native && <NativeResolutionPicker value={resolution} onChange={setNativeSize} />}

                {/* Only where it changes the outcome: over 120 fps rushes a
                    120 fps preset already encodes at 120, and asking would be a
                    question with one answer. */}
                {folderSelected && (
                  <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-hair-strong bg-zinc-950 p-2.5 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={includeRushes}
                      onChange={(e) => setIncludeRushes(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 accent-blue-400"
                    />
                    <span>
                      {t('handoff.includeRushes')}
                      <span className="mt-0.5 block text-2xs text-zinc-500">{t('handoff.includeRushes.hint')}</span>
                    </span>
                  </label>
                )}

                {!native && !folderSelected && selected.kind === 'mp4' && fpsCapBinds(selected, project, assets) && (
                  <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-hair-strong bg-zinc-950 p-2.5 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={forceMaxFps}
                      onChange={(e) => setForceMaxFps(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 accent-blue-400"
                    />
                    <span>
                      {t('export.forceMaxFps', { fps: selected.fps })}
                      <span className="mt-0.5 block text-2xs text-zinc-500">
                        {t('export.forceMaxFps.hint', {
                          source: projectSourceFps(project, assets),
                        })}
                      </span>
                    </span>
                  </label>
                )}

                {/* The master's level, not the clips': the volumes set on the
                    timeline stay as they are, and one gain over the sum lands
                    the file where the platforms play it untouched. */}
                {door === 'handoff' ? (
                  <p className="rounded-xl border border-hair bg-zinc-950/60 p-2.5 text-2xs text-zinc-400">
                    {t('handoff.rawSound')}
                  </p>
                ) : (
                <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-hair-strong bg-zinc-950 p-2.5 text-xs text-zinc-300">
                  <input
                    type="checkbox"
                    checked={normalize}
                    onChange={(e) => {
                      setNormalize(e.target.checked);
                      setStoredNormalize(e.target.checked);
                    }}
                    className="mt-0.5 h-3.5 w-3.5 accent-blue-400"
                  />
                  <span>
                    {t('export.normalize', { lufs: MASTER_TARGET_LUFS })}
                    <span className="mt-0.5 block text-2xs text-zinc-500">
                      {t('export.normalize.hint')}
                    </span>
                  </span>
                </label>
                )}

                <label className="flex items-center gap-2 rounded-xl border border-hair-strong bg-zinc-950 px-2.5 py-2 text-xs text-zinc-300">
                  <span className="flex-none text-zinc-400">{t('export.fileName')}</span>
                  <input
                    type="text"
                    value={baseName}
                    placeholder={defaultBase}
                    spellCheck={false}
                    aria-label={t('export.fileName')}
                    className="min-w-0 flex-1 bg-transparent text-right tabular-nums text-zinc-100 outline-none placeholder:text-zinc-600"
                    onChange={(e) => setBaseName(e.target.value)}
                    onKeyDown={(e) => {
                      // Enter renders; Escape belongs to the sheet's own handler.
                      if (e.key === 'Enter') run(selected);
                      if (e.key !== 'Escape') e.stopPropagation();
                    }}
                  />
                  <span className="flex-none text-zinc-500">.{ext}</span>
                </label>

                {reviewTarget && <ExportReview issues={issues} actions={reviewActions} />}

                {region && (
                  <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-2.5 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={regionOnly}
                      onChange={(e) => setRegionOnly(e.target.checked)}
                      className="h-3.5 w-3.5 accent-amber-400"
                    />
                    {t('export.regionOnly')}{' '}
                    <span className="tabular-nums text-amber-200">
                      {formatTime(region.startMs)} → {formatTime(region.endMs)}
                    </span>
                  </label>
                )}

                <button
                  className="flex w-full items-center justify-center gap-2 rounded-xl brand-action py-3 text-sm font-semibold"
                  onClick={() => run(selected)}
                >
                  <DownloadIcon className="h-4 w-4" />
                  {folderSelected
                    ? t(exportedRegion ? 'handoff.cta.region' : 'handoff.cta')
                    : t(exportedRegion ? 'export.cta.region' : 'export.cta', {
                        preset: native
                          ? t(NATIVE_LABELS[native.id])
                          : `${t(selected.labelKey)}${selected.qualityKey ? ` · ${t(selected.qualityKey)}` : ''}`,
                      })}
                </button>
                <p className="text-center text-2xs text-zinc-400">{t('export.privacy')}</p>
              </>
            )}

            {phase.kind === 'rendering' && (
              <div className="space-y-3 py-2">
                <div className="flex items-center gap-2 text-sm text-zinc-300">
                  <UpdateIcon className="h-4 w-4 animate-spin text-blue-400" />
                  {phase.waking
                    ? t('export.native.starting')
                    : t('export.rendering', { pct: Math.round(phase.progress * 100) })}
                </div>
                {/* The timings caption the bar, hence the tighter spacing. */}
                <div className="space-y-1.5">
                  <div
                    className="h-2 overflow-hidden rounded-full bg-zinc-800"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(phase.progress * 100)}
                    aria-label={t('export.rendering', { pct: Math.round(phase.progress * 100) })}
                  >
                    <div
                      className="h-full rounded-full bg-blue-500 transition-[width] duration-200"
                      style={{ width: `${phase.progress * 100}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-2xs tabular-nums text-zinc-400">
                    <span>{t('export.elapsed', { time: formatDuration(elapsedMs) })}</span>
                    <span>
                      {remainingMs === null
                        ? t('export.estimating')
                        : t('export.remaining', { time: formatRemaining(remainingMs) })}
                    </span>
                  </div>
                </div>
                {phase.fallback && (
                  <p className="text-2xs text-amber-300/90">
                    {t(`export.fallback.${phase.fallback}`)}
                  </p>
                )}
                <button
                  className="w-full rounded-xl border border-hair-strong py-2 text-sm text-zinc-300 hover:bg-zinc-800/70 active:bg-zinc-800"
                  onClick={() => {
                    runRef.current++;
                    canceledRef.current = true;
                    handleRef.current?.cancel();
                    handleRef.current = null;
                    setPhase({ kind: 'idle' });
                  }}
                >
                  {t('export.cancel')}
                </button>
              </div>
            )}

            {phase.kind === 'done' && (
              <div className="space-y-3 py-2 text-center">
                <CheckCircledIcon className="mx-auto h-8 w-8 text-emerald-400" />
                <p className="text-sm text-zinc-200">
                  {/* The file name keeps its own size, hence <Trans>. */}
                  <Trans
                    i18nKey="export.saved"
                    values={{ filename: phase.filename }}
                    components={{ name: <span className="text-xs" /> }}
                  />
                </p>
                {phase.path && (
                  <p className="select-text break-all text-2xs text-zinc-400">{phase.path}</p>
                )}
                {phase.stems !== undefined && (
                  <p className="text-2xs text-zinc-400">{t('handoff.done', { count: phase.stems })}</p>
                )}
                {phase.normalization && (
                  <p className="text-2xs tabular-nums text-zinc-400">
                    {t(
                      phase.normalization.limited
                        ? 'export.normalized.limited'
                        : 'export.normalized',
                      {
                        from: lufs(phase.normalization.measuredLufs),
                        to: lufs(phase.normalization.resultLufs),
                        gain: signedDb(phase.normalization.gainDb),
                      },
                    )}
                  </p>
                )}
                <div className="flex gap-2">
                  {phase.path && (
                    <button
                      className="flex-1 rounded-xl border border-hair-strong py-2 text-sm text-zinc-300 hover:bg-zinc-800/70 active:bg-zinc-800"
                      onClick={() => reveal(phase.path!)}
                    >
                      {t('export.native.reveal')}
                    </button>
                  )}
                  {phase.blob && (
                    <button
                      className="flex-1 rounded-xl border border-hair-strong py-2 text-sm text-zinc-300 hover:bg-zinc-800/70 active:bg-zinc-800"
                      onClick={() => downloadBlob(phase.blob!, phase.filename)}
                    >
                      {t('export.downloadAgain')}
                    </button>
                  )}
                  <button
                    className="flex-1 rounded-xl brand-action py-2 text-sm font-semibold"
                    onClick={() => setPhase({ kind: 'idle' })}
                  >
                    {t('export.newExport')}
                  </button>
                </div>
              </div>
            )}

            {phase.kind === 'error' && (
              <div className="space-y-3 py-2 text-center">
                <CrossCircledIcon className="mx-auto h-8 w-8 text-red-400" />
                {/* Already translated by the exporter, worker codes included. */}
                <p className="text-sm text-red-300">{phase.message}</p>
                <button
                  className="w-full rounded-xl border border-hair-strong py-2 text-sm text-zinc-300 hover:bg-zinc-800/70 active:bg-zinc-800"
                  onClick={() => setPhase({ kind: 'idle' })}
                >
                  {t('export.back')}
                </button>
              </div>
            )}
          </m.div>
        </>
      )}
    </AnimatePresence>
  );
}
