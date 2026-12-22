import type { MediaAsset, Project } from '../types';
import { compDurationMs, outputDimensions } from '../model';
import { gatherRenderSources, type RenderSources } from '../export/renderSources';
import { CommandError, throwIfAborted } from './commands/define';
import type { CommandImage } from './protocol';

/** Pictures of a timeline, as an agent sees it. See `previewWorker`. */

export interface SheetLayout {
  columns: number;
  labels: string[];
  labelHeight: number;
  gap: number;
}

export interface PreviewRequest extends RenderSources {
  project: Project;
  width: number;
  height: number;
  timesMs: number[];
  quality: number;
  /** One picture with every frame on it, instead of one per frame. */
  sheet: SheetLayout | null;
}

export type PreviewReply =
  | { type: 'image'; index: number; bytes: ArrayBuffer }
  | { type: 'progress' }
  | { type: 'done' }
  | { type: 'error'; detail: string };

export interface PreviewOptions {
  signal: AbortSignal;
  /** Longest side of a picture, the whole sheet included. */
  maxSide: number;
  sheet: boolean;
  /** Shape of the frame. Default: the project's output. */
  frame?: { width: number; height: number };
  onProgress?: (fraction: number) => void;
}

const QUALITY = 0.82;
const SHEET_GAP = 4;

/**
 * Render `project` at `timesMs`. Resolves with one labelled JPEG per time, in
 * the order asked, or with a single contact sheet.
 */
export async function renderPreviewFrames(
  project: Project,
  assets: Record<string, MediaAsset>,
  timesMs: readonly number[],
  { signal, maxSide, sheet, frame, onProgress }: PreviewOptions,
): Promise<CommandImage[]> {
  const shape = frame ?? outputDimensions(project.aspectRatio);
  const labels = timesMs.map(timeLabel);
  const layout = sheet ? sheetLayout(labels, shape, maxSide) : null;
  const cell = layout?.cell ?? fitInside(shape, maxSide, maxSide);
  // A missing file is left out, so that what is missing renders as nothing
  // instead of failing the frames that have nothing to do with it.
  const readable = Object.fromEntries(Object.entries(assets).filter(([, a]) => !a.disconnected));
  const sources = await gatherRenderSources(project, readable, () => throwIfAborted(signal));

  const worker = new Worker(new URL('./previewWorker.ts', import.meta.url), { type: 'module' });
  const pictures: ArrayBuffer[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      let rendered = 0;
      signal.addEventListener(
        'abort',
        () => reject(new CommandError('cancelled', 'The request was cancelled.')),
        { once: true },
      );
      worker.onmessage = ({ data }: MessageEvent<PreviewReply>) => {
        if (data.type === 'image') pictures[data.index] = data.bytes;
        else if (data.type === 'progress') onProgress?.(++rendered / timesMs.length);
        else if (data.type === 'done') resolve();
        else reject(new CommandError('render_failed', `The frames could not be rendered: ${data.detail}`));
      };
      worker.onerror = (e) =>
        reject(new CommandError('render_failed', `The frames could not be rendered: ${e.message}`));
      worker.onmessageerror = () =>
        reject(new CommandError('render_failed', 'The frames could not be rendered.'));
      const request: PreviewRequest = {
        ...sources,
        project,
        ...cell,
        timesMs: [...timesMs],
        quality: QUALITY,
        sheet: layout && { columns: layout.columns, labels, labelHeight: layout.labelHeight, gap: SHEET_GAP },
      };
      worker.postMessage(request, Object.values(sources.stills));
    });
  } finally {
    worker.terminate();
  }
  return pictures.map((bytes, i) => ({
    mimeType: 'image/jpeg',
    data: toBase64(new Uint8Array(bytes)),
    label: sheet ? `${labels[0]} to ${labels.at(-1)}` : labels[i]!,
  }));
}

function fitInside(
  { width, height }: { width: number; height: number },
  maxW: number,
  maxH: number,
): { width: number; height: number } {
  const scale = Math.min(maxW / width, maxH / height, 1);
  return {
    width: Math.max(2, Math.round(width * scale)),
    height: Math.max(2, Math.round(height * scale)),
  };
}

/** The arrangement that shows the frames largest inside a square of `maxSide`. */
export function sheetLayout(
  labels: readonly string[],
  shape: { width: number; height: number },
  maxSide: number,
): { columns: number; labelHeight: number; cell: { width: number; height: number } } {
  const labelHeight = 22;
  let best: { columns: number; cell: { width: number; height: number } } | null = null;
  for (let columns = 1; columns <= labels.length; columns++) {
    const rows = Math.ceil(labels.length / columns);
    const cell = fitInside(
      shape,
      (maxSide - (columns - 1) * SHEET_GAP) / columns,
      maxSide / rows - labelHeight,
    );
    if (!best || cell.width > best.cell.width) best = { columns, cell };
  }
  return { ...best!, labelHeight };
}

/** `count` moments spread over a range, each in the middle of its share of it. */
export function spread(startMs: number, endMs: number, count: number): number[] {
  const step = (endMs - startMs) / count;
  return Array.from({ length: count }, (_, i) => startMs + step * (i + 0.5));
}

/** The last instant of a timeline that still shows its last frame. */
export function lastFrameMs(project: Project, compId: string | null = null): number {
  return Math.max(0, compDurationMs(project, compId) - 20);
}

/** `1:02.50`: what a label has to be to be read off a thumbnail and typed back. */
export function timeLabel(ms: number): string {
  const total = Math.round(ms / 10) / 100;
  const minutes = Math.floor(total / 60);
  return `${minutes}:${(total - minutes * 60).toFixed(2).padStart(5, '0')}`;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // In slices: spreading a whole picture into one call overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
