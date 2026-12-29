import type { VideoSampleSink, VideoSample } from 'mediabunny';
import { Clip } from '../types';
import { FRAME_MATCH_EPSILON_SEC, advancesToNextFrame } from '../media/frameMatch';
import { isHighBitDepth, transferKindFor } from '../media/frameSource';
import type { DrawableFrame } from '../media/stillImage';
import type { Shutter } from '../media/exposure';
import { ExposureReader } from '../media/exposureReader';
import { ExposedFrame } from '../preview/exposedFrame';

/**
 * Two consecutive source frames cross-faded into one, so slow motion in the
 * render is the same continuous picture the preview showed instead of a
 * sequence of held frames.
 *
 * The pair is blended through each sample's own `draw`, which applies the
 * container rotation on the way in - so the canvas is already in display
 * orientation and reports no rotation of its own. That also makes it a direct
 * GPU upload for the grade (see `frameTexSource`), where a rotated sample would
 * have forced a copy.
 *
 * Built lazily: a frame can be superseded before anything draws it.
 */
interface BlendScratch {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
}

class BlendedSample implements DrawableFrame {
  private canvas: OffscreenCanvas | null = null;
  private failed = false;

  constructor(
    private readonly a: VideoSample,
    private readonly b: VideoSample,
    private readonly mix: number,
    /** The reader's one scratch surface; see `ClipReader.blendScratch`. */
    private readonly scratch: (w: number, h: number) => BlendScratch | null,
  ) {}

  get displayWidth(): number {
    return this.a.displayWidth;
  }

  get displayHeight(): number {
    return this.a.displayHeight;
  }

  /** Blended in display orientation, so there is no rotation left to apply. */
  get rotation(): number {
    return 0;
  }

  /** An 8-bit sRGB canvas by now: the source's description no longer applies. */
  get colorSpace(): null {
    return null;
  }

  get format(): null {
    return null;
  }

  private surface(): OffscreenCanvas | null {
    if (this.canvas || this.failed) return this.canvas;
    const w = this.a.displayWidth;
    const h = this.a.displayHeight;
    try {
      const scratch = this.scratch(w, h);
      if (!scratch) {
        this.failed = true;
        return null;
      }
      const { canvas, ctx } = scratch;
      this.a.draw(ctx, 0, 0, w, h, 0, 0, w, h);
      ctx.globalAlpha = this.mix;
      this.b.draw(ctx, 0, 0, w, h, 0, 0, w, h);
      ctx.globalAlpha = 1;
      this.canvas = canvas;
      return canvas;
    } catch {
      // Refused allocation: fall back to the first frame of the pair rather
      // than failing the render over a smoothing pass.
      this.failed = true;
      return null;
    }
  }

  toCanvasImageSource(): OffscreenCanvas | undefined {
    return this.surface() ?? undefined;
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
    const canvas = this.surface();
    if (canvas) ctx.drawImage(canvas, sx, sy, sw, sh, dx, dy, dw, dh);
    else this.a.draw(ctx, sx, sy, sw, sh, dx, dy, dw, dh);
  }
}

/** Whether a pair can be blended without wrecking a high-bit-depth grade. */
function blendable(sample: VideoSample): boolean {
  const s = sample as unknown as { format?: string | null; colorSpace?: { transfer?: string | null } | null };
  return !isHighBitDepth(s.format, transferKindFor(s.colorSpace?.transfer));
}

let nextReaderId = 0;

/**
 * Sequential frame reader for one clip.
 *
 * An export walks a clip's source time strictly forward, so frames come from a
 * `samples()` async iterator: every packet is decoded exactly once and the
 * decoder stays configured for the whole clip. `getSample()` cannot do that -
 * it spins up a fresh `VideoDecoder` and re-decodes from the preceding key
 * frame on every call, so a 2 s GOP means decoding up to 60 frames to obtain
 * one. That is the same trap `FrameCursor` documents on the preview side, and
 * it dominated render time here.
 */
export class ClipReader {
  private sink: VideoSampleSink | null = null;
  private opened = false;
  private iterator: AsyncGenerator<VideoSample, void, unknown> | null = null;
  private exhausted = false;
  private current: VideoSample | null = null;
  private lookahead: VideoSample | null = null;
  private lastSec = 0;
  /**
   * The surface every blended frame of this clip is composed on.
   *
   * One per reader instead of one per output frame: a 4K slow-motion stretch
   * was otherwise 33 MB of canvas per frame handed to the collector, in a
   * worker whose memory pressure is what decides how fast it decodes. Sharing
   * is safe for the same reason `current` and `lookahead` are: a frame is drawn
   * before the reader is asked for the next one.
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

  /** Reader of the stretches carrying motion blur, which need several frames at once. */
  private exposures: ExposureReader | null = null;
  /** Names this reader's frames in the motion blur caches. */
  private readonly id = `reader-${nextReaderId++}`;

  constructor(
    private readonly clip: Clip,
    private readonly openSink: (clip: Clip) => Promise<VideoSampleSink | null>,
  ) {}

  /**
   * The picture to display at `sourceSec`, or null if nothing decodes.
   *
   * With `blend`, the two frames bracketing the instant are cross-faded (see
   * `BlendedSample`); the caller sets it from `shouldBlendFrames`, so the
   * render and the preview agree on when smoothing applies. With a `shutter`,
   * the picture is the exposure around the instant instead (see `ExposedFrame`).
   */
  async frameAt(sourceSec: number, blend = false, shutter?: Shutter): Promise<DrawableFrame | null> {
    if (!this.opened) {
      this.opened = true;
      this.sink = await this.openSink(this.clip);
    }
    if (!this.sink) return null;
    const target = Math.max(0, sourceSec);
    if (shutter) return this.exposedAt(this.sink, target, shutter);
    if (this.exposures) {
      await this.exposures.close();
      this.exposures = null;
    }

    // Source time normally advances with output time, but a reversed or ramped
    // speed can jump: restart the iterator rather than decode the gap.
    if (this.iterator && (target < this.lastSec || target > this.lastSec + 1)) {
      await this.stopIterator();
    }
    if (!this.iterator) {
      this.iterator = this.sink.samples(target);
      this.exhausted = false;
    }

    // Advance while the next frame is the nearer one to the target; the last
    // frame reached is the one to paint at that instant. See `frameMatch` for
    // why nearest and not "the last frame starting at or before the target".
    while (!this.exhausted) {
      if (!this.lookahead) {
        const { value, done } = await this.iterator.next();
        if (done || !value) {
          this.exhausted = true;
          break;
        }
        // Take exclusive ownership: mediabunny's iterator can close a yielded
        // sample again from its own cleanup when iteration starts past the last
        // frame. Cloning is a refcount bump and makes that stray close() a no-op.
        this.lookahead = value.clone();
        value.close();
      }
      if (this.current) {
        // Blended, the pair has to BRACKET the instant, so the rule becomes a
        // floor: `current` must never sit after the target. Unblended it stays
        // the nearest-frame rule, which is what absorbs container tick rounding
        // when a single frame has to be chosen. Same split as the preview
        // worker, for the same reason.
        const advance = blend
          ? this.lookahead.timestamp <= target + FRAME_MATCH_EPSILON_SEC
          : advancesToNextFrame(this.current.timestamp, this.lookahead.timestamp, target);
        if (!advance) break;
      }
      this.current?.close();
      this.current = this.lookahead;
      this.lookahead = null;
    }

    this.lastSec = target;
    if (blend && this.current && this.lookahead && blendable(this.current)) {
      const from = this.current.timestamp;
      const span = this.lookahead.timestamp - from;
      // A non-positive span means the timestamps do not separate the two
      // frames: there is no weight to compute, so show the first alone.
      if (span > 0) {
        const mix = Math.min(1, Math.max(0, (target - from) / span));
        return new BlendedSample(this.current, this.lookahead, mix, this.blendScratch);
      }
    }
    // Past the last frame of the source, the clip holds on its final frame.
    return this.current;
  }

  private async exposedAt(
    sink: VideoSampleSink,
    target: number,
    shutter: Shutter,
  ): Promise<DrawableFrame | null> {
    // One decoder at a time: the amount can be keyframed up from zero mid-clip.
    if (this.iterator) await this.stopIterator();
    this.exposures ??= new ExposureReader(sink);
    const exposure = await this.exposures.read(target, shutter);
    if (!exposure) return null;
    const { samples, main, centerSec, halfSec } = exposure;
    const frames = samples.map((frame) => ({
      key: `${this.id}@${frame.timestamp}`,
      timestamp: frame.timestamp,
      frame,
    }));
    return new ExposedFrame({ frames, centerSec, halfSec, quality: 'final' }, samples[main]!);
  }

  /** Release the iterator and every frame it still holds. */
  async close(): Promise<void> {
    await this.exposures?.close();
    this.exposures = null;
    await this.stopIterator();
    if (this.scratch) {
      this.scratch.canvas.width = 0;
      this.scratch.canvas.height = 0;
      this.scratch = null;
    }
  }

  private async stopIterator(): Promise<void> {
    this.lookahead?.close();
    this.lookahead = null;
    // Dropped too: after a seek the pre-seek frame is no longer what plays at
    // the new time, so the first sample the restarted iterator yields wins.
    this.current?.close();
    this.current = null;
    const it = this.iterator;
    this.iterator = null;
    this.exhausted = false;
    if (it) {
      try {
        await it.return(undefined);
      } catch {
        // Iterator cleanup failures are non-fatal.
      }
    }
  }
}
