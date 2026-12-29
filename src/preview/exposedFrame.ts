import type { DrawableFrame } from '../media/stillImage';
import { frameColorSpace } from '../media/frameSource';
import { renderMotionBlur, type MotionBlurRequest } from './motionBlur';

/** The optional surface of a decoded sample; see `frameSource`. */
type Source = DrawableFrame & {
  rotation?: number;
  format?: string | null;
  colorSpace?: unknown;
  toCanvasImageSource?: () => OffscreenCanvas | VideoFrame;
};

/**
 * A motion blurred picture, drawable like the decoded frame it stands for.
 *
 * Rendered when it is first asked for, on the thread's one engine, whose canvas
 * the next exposure takes over: the picture is fetched again on every access,
 * which costs nothing while it is still the one the engine holds. Where the
 * engine has nothing to add, or cannot run, the frame shows as shot.
 */
export class ExposedFrame implements DrawableFrame {
  constructor(
    private readonly request: MotionBlurRequest,
    private readonly shot: Source,
  ) {}

  private get picture(): OffscreenCanvas | null {
    return renderMotionBlur(this.request);
  }

  get displayWidth(): number {
    return this.shot.displayWidth;
  }

  get displayHeight(): number {
    return this.shot.displayHeight;
  }

  /** The engine works on the picture the right way up. */
  get rotation(): number {
    return this.picture ? 0 : (this.shot.rotation ?? 0);
  }

  get format(): string | null {
    return this.picture ? null : (this.shot.format ?? null);
  }

  /** Kept for 8-bit footage; HDR has been converted on its way through a canvas. */
  get colorSpace(): unknown {
    return this.picture && frameColorSpace(this.shot).highBitDepth ? null : this.shot.colorSpace;
  }

  toCanvasImageSource(): OffscreenCanvas | VideoFrame | undefined {
    return this.picture ?? this.shot.toCanvasImageSource?.();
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
    const { picture } = this;
    if (!picture) {
      this.shot.draw(ctx, sx, sy, sw, sh, dx, dy, dw, dh);
      return;
    }
    // A playback draft is rendered smaller than the source it stands for.
    const kx = picture.width / this.displayWidth;
    const ky = picture.height / this.displayHeight;
    ctx.drawImage(picture, sx * kx, sy * ky, sw * kx, sh * ky, dx, dy, dw, dh);
  }
}
