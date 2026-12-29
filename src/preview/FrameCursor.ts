import { MediaAsset } from '../types';
import type { DrawableFrame } from '../media/stillImage';
import type { FrameMessage, PreviewWorkerRequest, PreviewWorkerResponse } from './frameProtocol';
import { sameShutter, type Shutter } from '../media/exposure';
import { ExposedFrame } from './exposedFrame';
import type { MotionQuality } from './motionBlur';
import { reportCaughtError } from '../app/globalErrors';
import { isHighBitDepth, transferKindFor } from '../media/frameSource';

/**
 * Main-thread proxy of one decode cursor living in the preview frame worker.
 * Keeps the old FrameCursor surface (request / sample / dispose) so the
 * playback engine is agnostic of where decoding happens, but the demuxer and
 * the WebCodecs decoder now run off the main thread: the proxy only ever
 * holds the latest transferred VideoFrame.
 */

/** Give back every frame a message carries. */
function closeFrames(msg: FrameMessage): void {
  msg.frame.close();
  msg.next?.close();
  for (const { frame } of msg.exposure?.frames ?? []) frame.close();
}

let worker: Worker | null = null;
/** Live proxies by cursor id, to route incoming frames. */
const proxies = new Map<string, FrameCursor>();

/**
 * How many decode cursors are alive right now.
 *
 * Exists for the end-to-end test that this number stays bounded while the
 * playhead crosses a long timeline: the count is the whole point of the pool
 * (see cursorPool.ts), each cursor being a configured decoder in the worker,
 * and nothing else about the preview makes it observable from outside.
 */
export function liveCursorCount(): number {
  return proxies.size;
}

/**
 * Restarts attempted, back to back, before the preview goes dormant.
 *
 * A worker dies from a bad frame, a driver reset, or an out-of-memory kill.
 * Before this, none of that was observed at all: only `onmessage` was
 * installed, so a dead worker meant the preview simply stopped producing
 * pictures - forever, silently, with the rAF loop still running and still
 * posting requests into a void.
 *
 * Bounded, because a worker that dies on every boot must not become an
 * infinite respawn loop eating the machine. But running out of restarts used
 * to mean giving up for the rest of the session, and the restarts were
 * immediate: a transient condition - the browser's media or GPU process
 * restarting, a burst of decode errors while memory is tight - burnt all three
 * in well under a second, and the preview stayed black until a page refresh
 * while the export, which builds its own decoders, worked fine. So the
 * restarts are spaced (`restartDelayMs`) and the budget running out only puts
 * the preview to sleep for a while (`dormantCooldownMs`), never for good.
 */
const MAX_WORKER_RESTARTS = 3;
let workerRestarts = 0;
let lastRestartAt = 0;
/**
 * A worker that has been delivering pictures for this long since its last
 * restart has recovered, and its earlier crashes stop counting. The cap is
 * there for a worker that dies on every boot; without this it also added up
 * three unrelated crashes hours apart (a GPU process reset, a tab discarded
 * decoder) and ended preview decoding for the rest of the session.
 */
const WORKER_HEALTHY_MS = 30_000;

/** Delay before the first re-spawn; each further one waits four times longer. */
const RESTART_BASE_DELAY_MS = 500;

/**
 * How long to wait before re-spawning the worker for the `restart`-th time in
 * a row (1-based): 0.5 s, 2 s, 8 s.
 *
 * Not zero even for the first one. What kills every decoder at once is
 * usually the browser's media process going away, and a worker re-spawned in
 * the same tick builds its decoders against a process that is still coming
 * back - which is how three restarts used to be spent in a few hundred
 * milliseconds. Half a second is invisible next to the crash itself (the last
 * picture stays on screen meanwhile); eight seconds by the third is long
 * enough for a driver reset or a GPU process restart to have finished.
 */
export function restartDelayMs(restart: number): number {
  return RESTART_BASE_DELAY_MS * 4 ** Math.max(0, restart - 1);
}

/** First dormancy cooldown; doubled per consecutive episode, up to the cap. */
const DORMANT_BASE_COOLDOWN_MS = 15_000;
const DORMANT_MAX_COOLDOWN_MS = 60_000;

/**
 * How long the preview stays dormant after spending its restart budget for the
 * `episode`-th time without having recovered in between (0-based): 15 s, 30 s,
 * then 60 s for good.
 *
 * Long enough that a worker dying on every boot costs one short-lived worker
 * per cooldown (a woken worker that dies before its first picture sends the
 * preview straight back to sleep) rather than a respawn loop, short enough that a
 * user still scrubbing after a GPU hiccup gets the picture back without
 * reaching for the reload button. Capped, because past a minute the wait reads
 * as "the preview is broken" again, which is the thing this replaces.
 */
export function dormantCooldownMs(episode: number): number {
  return Math.min(DORMANT_MAX_COOLDOWN_MS, DORMANT_BASE_COOLDOWN_MS * 2 ** Math.max(0, episode));
}

/**
 * Times a single cursor rebuilds itself on the SAME worker before the failure
 * is escalated to the worker as a whole.
 *
 * The cheap recovery first: re-opening a cursor builds a fresh demuxer and a
 * fresh decoder for that clip, which is the whole fix when what failed was that
 * clip - a corrupt GOP, a seek the decoder choked on. Only when a rebuilt
 * cursor fails again is the decoder STACK the suspect rather than the clip, and
 * only a new worker replaces that.
 *
 * Two, because the first rebuild is the diagnosis and the second is the
 * confirmation; more would just be more seconds of black picture before the
 * recovery that actually works.
 */
const MAX_CURSOR_REOPENS = 2;

/**
 * How long a cursor that has never produced a frame, and has spent its
 * rebuilds, waits before a new request may rebuild it once more.
 *
 * Such a cursor is not escalated to a worker restart (see `decodeFailed`), but
 * it used to stay on its last, failed worker-side cursor for good - and one
 * whose decode had hung there answered nothing ever again, so the clip was
 * blank for the rest of the session. Ten seconds, and only on a request (the
 * user is looking at that clip), keeps a genuinely undecodable source down to
 * one cheap rebuild per ten seconds of scrubbing over it.
 */
const CURSOR_RETRY_MS = 10_000;

/** Pending re-spawn of the worker; requests are held back (not lost) meanwhile. */
let restartTimer: ReturnType<typeof setTimeout> | null = null;
/** Set once the restart budget is spent: no worker until `dormantUntil`. */
let dormant = false;
let dormantUntil = 0;
/** Dormancy episodes since the preview last proved healthy; drives the cooldown. */
let dormantEpisodes = 0;
/**
 * The worker running now was woken from dormancy and has not delivered a
 * picture yet. If it dies before it does, the stack is still broken: straight
 * back to sleep, no fresh round of restarts.
 */
let probing = false;
/** The user has been told about the current dormancy episode. */
let dormancyReported = false;

/**
 * Whether preview decoding is dormant: its restarts are spent and it is
 * waiting out a cooldown before the next request tries a fresh worker. Never
 * permanent - it ends on its own at the first request past the cooldown.
 */
export function isDecodingDormant(): boolean {
  return dormant;
}

function ensureWorker(): Worker {
  if (!worker) {
    const spawned = new Worker(new URL('./frameWorker.ts', import.meta.url), { type: 'module' });
    worker = spawned;
    spawned.onmessage = (event: MessageEvent<PreviewWorkerResponse>) => {
      const msg = event.data;
      // A message the terminated predecessor had already queued: its frames
      // are ours to close, its failures are no longer anybody's business.
      if (worker !== spawned) {
        if (msg.type === 'frame') {
          closeFrames(msg);
        }
        return;
      }
      const proxy = proxies.get(msg.cursorId);
      if (msg.type === 'decodeFailed') {
        proxy?.decodeFailed(msg.detail);
        return;
      }
      // A frame for a cursor disposed while the message was in flight must
      // still be closed, or its GPU memory lingers until GC - both halves of a
      // blended pair, every frame of an exposure.
      if (proxy) {
        proxy.receive(msg);
      } else {
        closeFrames(msg);
      }
    };
    // An uncaught throw inside the worker. Without this handler the exception
    // is swallowed by the worker's own scope and nothing on this side ever
    // learns the decoder stopped.
    spawned.onerror = (event) => {
      event.preventDefault?.();
      if (worker !== spawned) return;
      restartWorker(event instanceof ErrorEvent ? (event.message ?? 'worker error') : 'worker error');
    };
    // A message that could not be deserialized: rarer, but it means this
    // worker's protocol and ours have diverged, which no retry will fix on its
    // own - restarting at least reloads the module.
    spawned.onmessageerror = () => {
      if (worker !== spawned) return;
      restartWorker('undeserializable message from the frame worker');
    };
  }
  return worker;
}

/**
 * Re-open every live cursor on the (lazily spawned) worker.
 *
 * The proxies survive the worker: the playback engine holds them, keyed by clip,
 * and knows nothing about workers. So the recovery is invisible from above -
 * each cursor re-creates itself and re-asks for the frame it last wanted, and
 * the next rAF tick draws.
 */
function reopenAll(): void {
  lastRestartAt = performance.now();
  for (const proxy of proxies.values()) proxy.reopen();
}

/**
 * Tear the worker down and schedule its replacement - or, with the restart
 * budget spent, put the preview to sleep until a later request wakes it.
 */
function restartWorker(reason: string): void {
  // Already torn down and waiting: whatever this is, the pending recovery
  // covers it.
  if (restartTimer !== null || dormant) return;
  const dead = worker;
  worker = null;
  try {
    dead?.terminate();
  } catch {
    /* already gone */
  }
  if (probing || workerRestarts >= MAX_WORKER_RESTARTS) {
    probing = false;
    dormant = true;
    const cooldown = dormantCooldownMs(dormantEpisodes++);
    dormantUntil = performance.now() + cooldown;
    console.warn(`[preview] frame worker dormant for ${cooldown / 1000} s:`, reason);
    // Once per episode: a stack that stays broken would otherwise re-report
    // at every wake-up, and the reporter's dedupe keys on the message text,
    // which carries the decoder's own detail and so is not stable.
    if (!dormancyReported) {
      dormancyReported = true;
      reportCaughtError(
        'preview.decoder',
        new Error(`${reason} (preview decoding paused after ${workerRestarts} restarts, retrying shortly)`),
      );
    }
    return;
  }
  workerRestarts++;
  const delay = restartDelayMs(workerRestarts);
  console.warn(
    `[preview] frame worker restarting in ${delay} ms (${workerRestarts}/${MAX_WORKER_RESTARTS}):`,
    reason,
  );
  restartTimer = setTimeout(() => {
    restartTimer = null;
    reopenAll();
  }, delay);
}

/**
 * Post to the worker - or, while a restart is pending or the preview is
 * dormant, drop the message on purpose.
 *
 * Dropping loses nothing: every proxy records what it wants before sending
 * (`request` updates `lastSentSec` first, the constructor registers the proxy,
 * `dispose` unregisters it), and the recovery replays exactly that through
 * `reopen` - so a request made during the backoff window is the one re-asked.
 * Spawning a worker here instead would both defeat the backoff and hand the
 * worker requests for cursors it has never been told to create.
 */
function send(message: PreviewWorkerRequest): void {
  if (restartTimer !== null) return;
  if (dormant) {
    // Lazy on purpose: only a request (someone scrubbing or playing) wakes the
    // decoder, so a broken stack left alone costs nothing at all.
    if (performance.now() < dormantUntil) return;
    dormant = false;
    probing = true;
    workerRestarts = 0;
    console.warn('[preview] frame worker waking from dormancy');
    // The reopen replays this message along with every other cursor's state.
    reopenAll();
    return;
  }
  ensureWorker().postMessage(message);
}

/**
 * A transferred VideoFrame, drawable like a mediabunny VideoSample.
 * `toVideoFrame` drops the container's rotation, so the rotation-aware draw
 * of mediabunny's VideoSample is reproduced here (source rect mapped back
 * onto the pre-rotation image, canvas rotated around the destination center).
 */
interface BlendScratch {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
}

class RemoteFrame implements DrawableFrame {
  /**
   * The two frames cross-faded into one surface, built on first use and kept
   * for the life of the frame. Null until then, and null for good on a frame
   * that is not blended (the overwhelming majority) - where every path below
   * reads the decoded frame directly, exactly as it did before blending existed.
   */
  private blended: OffscreenCanvas | null = null;
  private blendTried = false;

  constructor(
    private msg: FrameMessage,
    /** The owning cursor's scratch surface for a blend; see `FrameCursor.blendScratch`. */
    private blendScratch: (w: number, h: number) => BlendScratch | null,
  ) {}

  /**
   * Whether this frame can be blended at all.
   *
   * High-bit-depth and HDR frames cannot: the cross-fade happens in an 8-bit
   * sRGB canvas, and pushing PQ or HLG code values through one destroys the
   * grade far more visibly than judder ever did. Those clips hold their frames
   * instead, which is the honest trade and not a silent one - it is the same
   * result `frameBlend: 'sharp'` asks for.
   */
  private get blendable(): boolean {
    if (!this.msg.next || this.msg.mix === undefined) return false;
    const { format, colorSpace } = this.msg.frame;
    return !isHighBitDepth(format, transferKindFor(colorSpace.transfer));
  }

  /**
   * The surface to draw from: the blend of the pair when there is one, the
   * decoded frame otherwise. Built lazily because a frame can be superseded
   * before anything ever draws it - during a catch-up, most are.
   */
  private get surface(): OffscreenCanvas | VideoFrame {
    if (this.blended) return this.blended;
    if (this.blendTried || !this.blendable) return this.msg.frame;
    this.blendTried = true;
    const { frame, next, mix, squarePixelWidth, squarePixelHeight } = this.msg;
    try {
      // Pre-rotation size, so the rotation mapping in `draw` and the direct GPU
      // upload both keep working against the geometry they already expect.
      const scratch = this.blendScratch(squarePixelWidth, squarePixelHeight);
      if (!scratch) return this.msg.frame;
      const { canvas, ctx } = scratch;
      ctx.drawImage(frame, 0, 0, squarePixelWidth, squarePixelHeight);
      ctx.globalAlpha = mix!;
      ctx.drawImage(next!, 0, 0, squarePixelWidth, squarePixelHeight);
      ctx.globalAlpha = 1;
      this.blended = canvas;
      return canvas;
    } catch {
      // A canvas the browser refuses to allocate is not worth failing a frame
      // over: fall back to holding the first frame of the pair.
      return this.msg.frame;
    }
  }

  /** Another frame of the same source, laid out like this one. Not owned by it. */
  sibling(frame: VideoFrame): RemoteFrame {
    return new RemoteFrame(
      { ...this.msg, frame, next: undefined, mix: undefined, exposure: undefined },
      this.blendScratch,
    );
  }

  get displayWidth(): number {
    return this.msg.displayWidth;
  }

  get displayHeight(): number {
    return this.msg.displayHeight;
  }

  /** Container rotation, read by the GPU path to decide it cannot upload directly. */
  get rotation(): number {
    return this.msg.rotation;
  }

  /**
   * The decoder's own colour description, for the grade's luma matrix and
   * transfer. A blended frame reports none: it is an sRGB canvas by then, and
   * handing the grade the source's transfer would have it invert a curve the
   * pixels no longer carry. (Only frames that survive the `blendable` test are
   * ever blended, so nothing HDR reaches this branch.)
   */
  get colorSpace(): VideoColorSpace | null {
    return this.blended ? null : this.msg.frame.colorSpace;
  }

  /** Pixel format, so a 10-bit source can be uploaded at more than 8 bits. */
  get format(): string | null {
    return this.blended ? null : this.msg.frame.format;
  }

  /**
   * The decoded frame itself, for a direct GPU upload with no intermediate
   * canvas. Callers must honour `rotation`: this surface is the stored image,
   * before the container's rotation is applied (only `draw` applies it).
   */
  toCanvasImageSource(): OffscreenCanvas | VideoFrame {
    return this.surface;
  }

  draw(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void {
    const { rotation, squarePixelWidth, squarePixelHeight } = this.msg;
    const frame = this.surface;
    if (rotation === 0) {
      ctx.drawImage(frame, sx, sy, sw, sh, dx, dy, dw, dh);
      return;
    }
    // The caller's source rect refers to the rotated image; map it back onto
    // the stored (pre-rotation) frame.
    if (rotation === 90) {
      [sx, sy, sw, sh] = [sy, squarePixelHeight - sx - sw, sh, sw];
    } else if (rotation === 180) {
      [sx, sy] = [squarePixelWidth - sx - sw, squarePixelHeight - sy - sh];
    } else if (rotation === 270) {
      [sx, sy, sw, sh] = [squarePixelWidth - sy - sh, sx, sh, sw];
    }
    ctx.save();
    ctx.translate(dx + dw / 2, dy + dh / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    // Scale to compensate for aspect ratio changes when rotated.
    const aspectRatioChange = rotation % 180 === 0 ? 1 : dw / dh;
    ctx.scale(1 / aspectRatioChange, aspectRatioChange);
    ctx.drawImage(frame, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }

  close(): void {
    closeFrames(this.msg);
  }
}

let nextCursorId = 0;

export class FrameCursor {
  private id = `cursor-${nextCursorId++}`;
  private current: RemoteFrame | null = null;
  private disposed = false;
  /**
   * The one surface this cursor's blended frames are composed on.
   *
   * A blend used to allocate a source-sized canvas per frame and leave it to
   * the collector: at 4K that is 33 MB sixty times a second, reclaimed whenever
   * GC got round to it. One canvas is enough, because `receive` closes the
   * previous frame before it builds the next - there is never a second blended
   * frame alive to share it with.
   */
  private scratch: BlendScratch | null = null;
  private blendScratch = (w: number, h: number): BlendScratch | null => {
    if (!this.scratch) {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return null;
      this.scratch = { canvas, ctx };
    } else if (this.scratch.canvas.width !== w || this.scratch.canvas.height !== h) {
      this.scratch.canvas.width = w;
      this.scratch.canvas.height = h;
    }
    return this.scratch;
  };
  /** Last requested time, to skip re-posting the identical paused request every rAF. */
  private lastSentSec = NaN;
  /** Whether the last request asked for a blend, so a worker restart re-asks for the same thing. */
  private lastBlend = false;
  private lastShutter: Shutter | undefined;
  /** The exposure the current frame is the middle of, while the clip has motion blur. */
  private exposure: FrameMessage['exposure'];
  private exposed: Partial<Record<MotionQuality, ExposedFrame>> = {};
  /**
   * Whether this cursor has ever decoded anything.
   *
   * The whole difference between a bad file and a dead decoder. A cursor that
   * has never produced a frame is reading a source the browser cannot decode,
   * and taking the entire preview down over one such file would be absurd; a
   * cursor that WAS producing frames and then started failing is the decoder
   * stack going away underneath it, which is exactly what wants escalating.
   */
  private produced = false;
  /** Rebuilds attempted on the current worker. Reset by any frame that arrives. */
  private reopens = 0;
  /**
   * When this cursor ran out of rebuilds without ever producing a frame, or
   * null. Not a permanent verdict: see `CURSOR_RETRY_MS`.
   */
  private gaveUpAt: number | null = null;

  /** Everything needed to re-open this cursor on a restarted worker. */
  private readonly open: { assetId: string; file: File };

  constructor(
    asset: MediaAsset,
    /** Called whenever a new decoded frame becomes available (to trigger a redraw). */
    private onFrame?: () => void,
  ) {
    this.open = { assetId: asset.id, file: asset.file };
    proxies.set(this.id, this);
    send({ type: 'create', cursorId: this.id, assetId: asset.id, file: asset.file });
  }

  request(sourceSec: number, sequential: boolean, blend = false, shutter?: Shutter): void {
    if (this.disposed) return;
    // Paused on the same time with a frame already shown: nothing to ask for.
    // Safe across every recovery: a rebuilt cursor is re-asked `lastSentSec`
    // by `reopen` itself, so skipping the identical request here never leaves
    // the worker without one.
    if (
      !sequential &&
      this.current &&
      sourceSec === this.lastSentSec &&
      sameShutter(shutter, this.lastShutter)
    ) {
      return;
    }
    this.lastSentSec = sourceSec;
    this.lastBlend = blend;
    this.lastShutter = shutter;
    // A cursor that gave up (see `decodeFailed`) gets one more rebuild once it
    // has rested, on the next request - the rebuild re-asks this very time.
    if (this.gaveUpAt !== null && performance.now() - this.gaveUpAt >= CURSOR_RETRY_MS) {
      this.gaveUpAt = null;
      // One rebuild, not a whole new ladder: if it fails as well, rest again.
      this.reopens = MAX_CURSOR_REOPENS;
      this.reopen();
      return;
    }
    send({ type: 'request', cursorId: this.id, sourceSec, sequential, blend, shutter });
  }

  /**
   * Decode the first frame of a clip the playhead has not reached yet.
   *
   * Asked for sequentially, so the worker leaves its sample iterator open and
   * parked on that frame: when the playhead does arrive, the picture is already
   * there and the following frames come from an iterator that never had to seek.
   *
   * A no-op once anything has been requested on this cursor - re-asking every
   * tick would keep the worker decoding a frame nobody is showing yet, and would
   * fight the requests of the clip that is actually on screen.
   */
  prewarm(sourceSec: number, shutter?: Shutter): void {
    if (this.disposed || Number.isFinite(this.lastSentSec)) return;
    this.request(sourceSec, true, false, shutter);
  }

  /**
   * Re-open on a freshly started worker after a crash (or, through
   * `decodeFailed` and `request`, on the same worker). The last shown frame is
   * kept on screen until a new one arrives, so the recovery does not flash
   * black; the last requested time is re-asked for so one does.
   */
  reopen(): void {
    if (this.disposed) return;
    send({ type: 'create', cursorId: this.id, assetId: this.open.assetId, file: this.open.file });
    if (Number.isFinite(this.lastSentSec)) {
      send({
        type: 'request',
        cursorId: this.id,
        sourceSec: this.lastSentSec,
        sequential: false,
        blend: this.lastBlend,
        shutter: this.lastShutter,
      });
    }
  }

  /** Routed by the shared worker message handler; not part of the public surface. */
  receive(msg: FrameMessage): void {
    if (this.disposed) {
      closeFrames(msg);
      return;
    }
    this.current?.close();
    this.current = new RemoteFrame(msg, this.blendScratch);
    this.exposure = msg.exposure;
    this.exposed = {};
    // A picture arrived: whatever went wrong before is over, and the next
    // failure deserves the same full ladder of recovery this one got.
    this.produced = true;
    this.reopens = 0;
    this.gaveUpAt = null;
    // A woken worker that delivers a picture has proved the stack is back: it
    // gets a full round of spaced restarts again for whatever comes next.
    probing = false;
    if (performance.now() - lastRestartAt > WORKER_HEALTHY_MS) {
      workerRestarts = 0;
      // Healthy for long enough that the next dormancy, if any, is a new
      // problem: start its cooldown short again, and say so again.
      dormantEpisodes = 0;
      dormancyReported = false;
    }
    this.onFrame?.();
  }

  /**
   * A decode failed in the worker. Rebuild, and escalate if rebuilding does not
   * bring the picture back.
   *
   * Routed by the shared worker message handler; not part of the public surface.
   */
  decodeFailed(detail: string): void {
    if (this.disposed) return;
    if (this.reopens < MAX_CURSOR_REOPENS) {
      this.reopens++;
      this.reopen();
      return;
    }
    // A source that never decoded at all is simply not decodable here: the
    // clip stays blank, the rest of the preview carries on. Restarting the
    // worker would not read the file any better, and after three of those the
    // whole preview would go dormant over one bad import. Rested rather than
    // abandoned: a later request rebuilds it once more (see `request`).
    if (!this.produced) {
      this.gaveUpAt = performance.now();
      return;
    }
    // It WAS decoding and now cannot, twice over on a rebuilt cursor: the
    // decoders in this worker are gone (a media process killed under them takes
    // every one of them), and only a fresh worker builds new ones.
    restartWorker(`preview decode failed after ${this.reopens} cursor rebuilds: ${detail}`);
  }

  /**
   * The picture to draw. `quality` only matters to a clip with motion blur: a
   * draft that keeps up while playing, the export's own rendering once still,
   * null for the frame as shot.
   */
  sampleAt(quality: MotionQuality | null): DrawableFrame | null {
    const { current, exposure } = this;
    if (!current || !exposure || !quality) return current;
    return (this.exposed[quality] ??= new ExposedFrame(
      {
        frames: exposure.frames.map(({ frame, timestamp }) => ({
          key: `${this.id}@${timestamp}`,
          timestamp,
          frame: current.sibling(frame),
        })),
        centerSec: exposure.centerSec,
        halfSec: exposure.halfSec,
        quality,
      },
      current,
    ));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    proxies.delete(this.id);
    send({ type: 'dispose', cursorId: this.id });
    this.current?.close();
    this.current = null;
    // Give the backing store back now rather than whenever the canvas is collected.
    if (this.scratch) {
      this.scratch.canvas.width = 0;
      this.scratch.canvas.height = 0;
      this.scratch = null;
    }
  }
}
