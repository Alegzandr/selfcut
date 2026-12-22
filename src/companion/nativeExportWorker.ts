/// <reference lib="webworker" />
import { FrameRenderer } from '../export/frameRenderer';
import { RenderPreviewTap } from '../export/renderPreview';
import {
  ENCODE_STALL_MS,
  FRAME_STALL_MS,
  TEARDOWN_STALL_MS,
  withDeadline,
} from '../export/stallGuard';
import { CompanionError, companionFetch } from './connection';
import type { NativeRenderReply, NativeRenderRequest } from './nativeExport';

/**
 * The half of a native export that draws: every frame through the renderer the
 * browser's own export uses, read back as RGBA and posted to the Companion,
 * where ffmpeg encodes it. Only the encoder differs from an mp4 made here.
 */

const worker = self as unknown as {
  postMessage: (msg: NativeRenderReply, opts?: { transfer: Transferable[] }) => void;
  onmessage: ((e: MessageEvent<NativeRenderRequest>) => void) | null;
};

/**
 * How much picture one request carries. A request per frame would spend as long
 * on HTTP as on pixels at 720p, while a 4K frame is a full load by itself.
 */
const BATCH_BYTES = 32 * 1024 * 1024;

/**
 * Requests on their way at once: one ffmpeg is reading, one ready behind it, so
 * that neither side waits for the other to finish a batch. The answer to each is
 * the backpressure, and this bound is what keeps it from turning into memory.
 */
const IN_FLIGHT = 2;

worker.onmessage = (e) => {
  render(e.data).then(
    () => worker.postMessage({ type: 'done' }),
    (err: unknown) =>
      worker.postMessage(
        err instanceof CompanionError
          ? { type: 'error', code: err.code, detail: err.message }
          : { type: 'error', detail: err instanceof Error ? err.message : String(err) },
      ),
  );
};

async function render(req: NativeRenderRequest): Promise<void> {
  const { width, height, fps, startMs, frames, preview } = req;
  const renderer = new FrameRenderer(req);
  const tap = new RenderPreviewTap(renderer.canvas, startMs, fps, (bitmap, timeMs) =>
    worker.postMessage({ type: 'previewFrame', bitmap, timeMs }, { transfer: [bitmap] }),
  );
  const frameBytes = width * height * 4;
  const perBatch = Math.max(1, Math.floor(BATCH_BYTES / frameBytes));
  const read = frameReader(renderer.canvas);
  const abort = new AbortController();
  const inFlight: Promise<void>[] = [];
  let delivered = 0;

  const post = (batch: Uint8Array<ArrayBuffer>, index: number): Promise<void> => {
    const sent = withDeadline(
      companionFetch(req.connection, `/v1/encode/${req.encodeId}/frames?index=${index}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: batch,
        signal: abort.signal,
      }),
      ENCODE_STALL_MS,
      'native encoder',
    ).then(() => {
      delivered += batch.byteLength / frameBytes;
      worker.postMessage({ type: 'progress', value: delivered / frames });
    });
    // Awaited in turn below. Failing before its turn must not count as nobody
    // having looked.
    sent.catch(() => {});
    return sent;
  };

  try {
    await renderer.ready();
    for (let first = 0; first < frames; first += perBatch) {
      const count = Math.min(perBatch, frames - first);
      const batch = new Uint8Array(count * frameBytes);
      for (let i = 0; i < count; i++) {
        const index = first + i;
        await withDeadline(renderer.renderFrame(index), FRAME_STALL_MS, `frame ${index} decode`);
        await read(batch.subarray(i * frameBytes, (i + 1) * frameBytes));
        if (preview) tap.capture(index);
        await renderer.releaseFinishedReaders();
      }
      while (inFlight.length >= IN_FLIGHT) await inFlight.shift();
      inFlight.push(post(batch, first));
    }
    await Promise.all(inFlight);
  } catch (err) {
    abort.abort();
    throw err;
  } finally {
    await withDeadline(renderer.dispose(), TEARDOWN_STALL_MS, 'render teardown').catch(() => {
      /* abandoned: this worker is terminated next either way */
    });
  }
}

/**
 * Read a canvas as tightly packed RGBA.
 *
 * Through a `VideoFrame` where it can convert: the canvas then stays on the GPU,
 * and the copy is one readback. Engines without the conversion refuse the
 * format, some by throwing and some by describing another layout, so the answer
 * is checked rather than the browser's name. `getImageData` works everywhere.
 */
function frameReader(canvas: OffscreenCanvas): (into: Uint8Array) => Promise<void> {
  const { width, height } = canvas;
  const context = canvas.getContext('2d')!;
  let direct = typeof VideoFrame === 'function';
  return async (into) => {
    if (direct) {
      const frame = new VideoFrame(canvas, { timestamp: 0 });
      try {
        const options = { format: 'RGBA', colorSpace: 'srgb' } as VideoFrameCopyToOptions;
        if (frame.allocationSize(options) === into.byteLength) {
          const [plane, ...others] = await frame.copyTo(into, options);
          if (plane?.offset === 0 && plane.stride === width * 4 && others.length === 0) return;
        }
      } catch {
        // Falls through to the canvas, for this frame and the rest.
      } finally {
        frame.close();
      }
      direct = false;
    }
    into.set(context.getImageData(0, 0, width, height).data);
  };
}
