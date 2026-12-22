import type { LoopRegion, MediaAsset, Project } from '../types';
import { t } from '../i18n';
import { projectDurationMs } from '../model';
import { projectExportFps, videoBitrateForFps } from '../export/presets';
import { ExportCanceledError, renderMixWav } from '../export/exporter';
import { clearRenderPreview, publishRenderFrame } from '../export/renderPreviewBus';
import { closeStills, gatherRenderSources, type RenderSources } from '../export/renderSources';
import { disconnectedSourceNames, exportSpan } from '../export/span';
import { holdWakeLock } from '../lib/wakeLock';
import { CompanionError, companionFetch, companionJson, type Connection } from './connection';
import { NATIVE_RESOLUTIONS, rungPreset } from './frameSize';
import type { EncodeRequest, EncodeResult, NativeFormatId } from './protocol';

export { nativeFrameSize } from './frameSize';

/**
 * Export through the Companion: the picture and the sound are made here, by the
 * code every other export uses, and ffmpeg only encodes them. What it adds is
 * the formats no browser writes and the encoders no browser reaches.
 */

export interface NativeExportOptions {
  connection: Connection;
  project: Project;
  assets: Record<string, MediaAsset>;
  format: NativeFormatId;
  width: number;
  height: number;
  /** Bits/s, for the hardware formats. Default: what the presets use at this size. */
  videoBitrate?: number;
  /** Part of the timeline to export. Null for all of it. */
  region?: LoopRegion | null;
  /** Bring the mix to the platform loudness, as `ExportOptions.normalize` does. */
  normalize?: boolean;
  /** Base name of the file, without extension. */
  name: string;
  /** Set when an agent asked: the Companion already knows where the file goes. */
  outputId?: string;
}

export interface NativeExportHandle {
  promise: Promise<EncodeResult>;
  cancel: () => void;
}

export interface NativeRenderRequest extends RenderSources {
  connection: Connection;
  encodeId: string;
  project: Project;
  width: number;
  height: number;
  fps: number;
  startMs: number;
  frames: number;
  /** Send snapshots for the monitor. Not while an agent renders under the user's hands. */
  preview: boolean;
}

export type NativeRenderReply =
  | { type: 'progress'; value: number }
  | { type: 'previewFrame'; bitmap: ImageBitmap; timeMs: number }
  | { type: 'done' }
  | { type: 'error'; code?: string; detail: string };

/** H.265 needs well under H.264's bitrate for the same picture (see `hevc1080`). */
const HEVC_BITRATE_SCALE = 0.6;

/** Share of the bar the sound takes. Normalized, it is listened to first as well. */
const AUDIO_SHARE = 0.05;
const NORMALIZED_AUDIO_SHARE = 0.12;

/** The bitrate of the smallest preset the frame fits in, for a caller that left it out. */
function defaultBitrate(
  format: NativeFormatId,
  { aspectRatio }: Project,
  width: number,
  height: number,
  fps: number,
): number | undefined {
  if (format !== 'h264_hw' && format !== 'hevc_hw') return undefined;
  const rungs = NATIVE_RESOLUTIONS.map((resolution) => rungPreset(aspectRatio, resolution));
  const rung = rungs.find((p) => p.width * p.height >= width * height) ?? rungs.at(-1)!;
  const bitrate = videoBitrateForFps(rung, fps);
  return format === 'hevc_hw' ? Math.round(bitrate * HEVC_BITRATE_SCALE) : bitrate;
}

export function startNativeExport(
  options: NativeExportOptions,
  onProgress: (value: number) => void,
): NativeExportHandle {
  const { connection, project, assets, format, width, height, name, outputId } = options;
  const abort = new AbortController();
  const { signal } = abort;
  const releaseWakeLock = holdWakeLock();
  let encodeId: string | null = null;
  let worker: Worker | null = null;

  const canceledError = () => new ExportCanceledError(t('errors.export.canceled'));
  const checkpoint = () => {
    if (signal.aborted) throw canceledError();
  };

  const run = async (): Promise<EncodeResult> => {
    if (projectDurationMs(project) <= 0) throw new Error(t('errors.export.emptyProject'));
    const { startMs, durationMs } = exportSpan(project, options.region);
    if (durationMs <= 0) throw new Error(t('errors.export.emptyRegion'));
    const missing = disconnectedSourceNames(project, assets);
    if (missing.length > 0) {
      throw new Error(t('errors.export.disconnectedSources', { names: missing.join(', ') }));
    }

    const fps = projectExportFps(project, assets);
    const frames = Math.max(1, Math.ceil((durationMs / 1000) * fps));

    // The sound first, and whole: ffmpeg reads it from a file next to the frames
    // it is fed, and whether there is any is part of what it is started with.
    const audioShare = options.normalize ? NORMALIZED_AUDIO_SHARE : AUDIO_SHARE;
    const wav = await renderMixWav(
      project,
      assets,
      startMs,
      durationMs,
      () => signal.aborted,
      (v) => onProgress(v * audioShare),
      options.normalize,
    );
    checkpoint();

    const videoBitrate =
      options.videoBitrate ?? defaultBitrate(format, project, width, height, fps);
    const request: EncodeRequest = {
      format,
      width,
      height,
      fps,
      frames,
      audio: wav !== null,
      name,
      ...(videoBitrate === undefined ? {} : { videoBitrate }),
      ...(outputId === undefined ? {} : { outputId }),
    };
    // Not tied to the signal: cancelled between the Companion's answer and its
    // arrival, there would be an encode nobody knows the id of.
    const started = await companionJson<{ id: string }>(connection, '/v1/encode', {
      method: 'POST',
      json: request,
    });
    encodeId = started.id;
    checkpoint();
    const route = `/v1/encode/${encodeId}`;
    if (wav) {
      await companionFetch(connection, `${route}/audio`, {
        method: 'PUT',
        headers: { 'Content-Type': 'audio/wav' },
        body: wav,
        signal,
      });
    }
    onProgress(audioShare);

    const sources = await gatherRenderSources(project, assets, checkpoint);
    try {
      await renderFrames({
        ...sources,
        connection: { baseUrl: connection.baseUrl, token: connection.token },
        encodeId,
        project,
        width,
        height,
        fps,
        startMs,
        frames,
        preview: outputId === undefined,
      }, (v) => onProgress(audioShare + v * (0.99 - audioShare)));
    } finally {
      closeStills(sources);
    }

    const result = await companionJson<EncodeResult>(connection, `${route}/finish`, {
      method: 'POST',
      signal,
    });
    encodeId = null;
    onProgress(1);
    return result;
  };

  const renderFrames = (request: NativeRenderRequest, report: (v: number) => void) =>
    new Promise<void>((resolve, reject) => {
      worker = new Worker(new URL('./nativeExportWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<NativeRenderReply>) => {
        if (data.type === 'progress') report(data.value);
        else if (data.type === 'done') resolve();
        else if (data.type === 'previewFrame') publishRenderFrame(data.bitmap, data.timeMs);
        else if (data.code) reject(new CompanionError(data.code, data.detail));
        else reject(new Error(t('errors.export.workerCrashedDetail', { detail: data.detail })));
      };
      const crashed = (detail: string) =>
        reject(new Error(t('errors.export.workerCrashedDetail', { detail })));
      worker.onerror = (e) => crashed(e.message);
      worker.onmessageerror = () => crashed('unreadable message from the render worker');
      signal.addEventListener('abort', () => reject(canceledError()), { once: true });
      worker.postMessage(request);
    });

  const promise = run()
    .catch((err: unknown) => {
      // Whatever was interrupted reports it in its own words.
      throw signal.aborted ? canceledError() : err;
    })
    .finally(() => {
      worker?.terminate();
      clearRenderPreview();
      releaseWakeLock();
      if (!encodeId) return;
      // Told, not waited for: the Companion also gives up by itself on an encode
      // nobody feeds, which covers the case where it cannot be told.
      companionFetch(connection, `/v1/encode/${encodeId}`, { method: 'DELETE' }).catch(() => {});
    });

  return { promise, cancel: () => abort.abort() };
}
