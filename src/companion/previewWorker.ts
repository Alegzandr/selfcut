/// <reference lib="webworker" />
import { FrameRenderer } from '../export/frameRenderer';
import { FRAME_STALL_MS, TEARDOWN_STALL_MS, withDeadline } from '../export/stallGuard';
import type { PreviewReply, PreviewRequest, SheetLayout } from './previewFrames';

/**
 * Draws a handful of frames of a timeline as pictures, through the renderer the
 * export uses. A worker of its own, so a live tab's preview keeps its decoders
 * and its frame rate while an agent looks around.
 */

const worker = self as unknown as {
  postMessage: (msg: PreviewReply, opts?: { transfer: Transferable[] }) => void;
  onmessage: ((e: MessageEvent<PreviewRequest>) => void) | null;
};

worker.onmessage = (e) => {
  render(e.data).then(
    () => worker.postMessage({ type: 'done' }),
    (err: unknown) =>
      worker.postMessage({ type: 'error', detail: err instanceof Error ? err.message : String(err) }),
  );
};

async function render(req: PreviewRequest): Promise<void> {
  // A thousand "frames" a second makes the frame index a timeline time in ms,
  // which is what an arbitrary list of moments needs.
  const renderer = new FrameRenderer({
    project: req.project,
    files: req.files,
    stills: req.stills,
    rasterStills: req.rasterStills,
    width: req.width,
    height: req.height,
    fps: 1000,
    exposureFps: req.project.fps,
    startMs: 0,
  });
  const encode = async (canvas: OffscreenCanvas, index: number) => {
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: req.quality });
    const bytes = await blob.arrayBuffer();
    worker.postMessage({ type: 'image', index, bytes }, { transfer: [bytes] });
  };
  try {
    await renderer.ready();
    const sheet = req.sheet ? new ContactSheet(req.sheet, req.width, req.height) : null;
    // In time order whatever was asked: the readers walk forward cheaply and
    // restart from a key frame when made to go back.
    const order = req.timesMs.map((_, i) => i).sort((a, b) => req.timesMs[a]! - req.timesMs[b]!);
    for (const index of order) {
      const at = req.timesMs[index]!;
      await withDeadline(renderer.renderFrame(at), FRAME_STALL_MS, `frame at ${Math.round(at)} ms`);
      if (sheet) sheet.draw(renderer.canvas, index);
      else await encode(renderer.canvas, index);
      await renderer.releaseFinishedReaders();
      worker.postMessage({ type: 'progress' });
    }
    if (sheet) await encode(sheet.canvas, 0);
  } finally {
    await withDeadline(renderer.dispose(), TEARDOWN_STALL_MS, 'preview teardown').catch(() => {
      /* abandoned: this worker is terminated next either way */
    });
  }
}

/** Frames side by side, each with its time under it. */
class ContactSheet {
  readonly canvas: OffscreenCanvas;
  private readonly ctx: OffscreenCanvasRenderingContext2D;

  constructor(
    private readonly layout: SheetLayout,
    private readonly cellW: number,
    private readonly cellH: number,
  ) {
    const rows = Math.ceil(layout.labels.length / layout.columns);
    this.canvas = new OffscreenCanvas(
      layout.columns * cellW + (layout.columns - 1) * layout.gap,
      rows * (cellH + layout.labelHeight),
    );
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    // Not black: a black frame has to show as one.
    this.ctx.fillStyle = '#3f3f46';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  draw(frame: OffscreenCanvas, index: number): void {
    const { columns, gap, labelHeight, labels } = this.layout;
    const x = (index % columns) * (this.cellW + gap);
    const y = Math.floor(index / columns) * (this.cellH + labelHeight);
    this.ctx.drawImage(frame, x, y);
    this.ctx.fillStyle = '#ffffff';
    this.ctx.font = `600 ${Math.round(labelHeight * 0.7)}px system-ui, sans-serif`;
    this.ctx.textBaseline = 'middle';
    this.ctx.fillText(labels[index]!, x + 4, y + this.cellH + labelHeight / 2, this.cellW - 8);
  }
}
