import {
  SCOPE_LEVELS,
  computeHistogram,
  computeVectorscope,
  computeWaveform,
  type Histogram,
  type ScopeChannel,
  type ScopeMode,
} from './scopes';

/**
 * Drawing for the video scopes: a snapshot of the preview goes in, the
 * waveform, RGB parade, histogram or vectorscope comes out on a canvas.
 *
 * No DOM beyond a canvas, so the same code runs in the scopes worker on the
 * panel's transferred canvas (the normal case) and on the main thread where
 * that is not possible. One painter per canvas, and it keeps what it works
 * with: the pixel buffers and analysis grids are allocated once per size
 * rather than once per paint.
 */

type ScopeCanvas = HTMLCanvasElement | OffscreenCanvas;
type ScopeContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Trace brightness per pixel count. Tuned so a mid-density waveform reads well. */
const WAVE_GAIN = 26;
const VECTOR_SIZE = 256;
const VECTOR_GAIN = 55;

/** Graticule colour (the reference grid drawn over every scope). */
const GRID = 'rgba(160, 170, 190, 0.18)';

/**
 * The scope background, rgb(10, 11, 14) opaque, as one 32-bit word in the byte
 * order an ImageData is laid out in on every platform this runs on (little
 * endian: A B G R). Near-black so the trace glows the way a real scope does.
 */
const BACKGROUND_ABGR = 0xff0e0b0a;

/** One waveform panel spec: which channel, and the RGB tint its trace paints in. */
interface WavePanel {
  ch: ScopeChannel;
  rgb: readonly [number, number, number];
}

const LUMA_PANELS: readonly WavePanel[] = [{ ch: 'luma', rgb: [220, 226, 236] }];
const PARADE_PANELS: readonly WavePanel[] = [
  { ch: 'r', rgb: [255, 80, 80] },
  { ch: 'g', rgb: [70, 230, 110] },
  { ch: 'b', rgb: [90, 150, 255] },
];
const HISTOGRAM_FILLS = [
  'rgba(255, 80, 80, 0.75)',
  'rgba(70, 230, 110, 0.75)',
  'rgba(90, 150, 255, 0.75)',
] as const;

/** Position hue → RGB for the vectorscope trace, so primaries land on their targets. */
function hueRgb(angle: number, sat: number): [number, number, number] {
  const h = ((angle / (Math.PI * 2)) % 1 + 1) % 1;
  const k = (n: number) => {
    const t = (n + h * 6) % 6;
    return 1 - Math.max(0, Math.min(Math.min(t, 4 - t), 1));
  };
  const s = Math.min(1, sat);
  return [
    Math.round((1 - s * k(5)) * 255),
    Math.round((1 - s * k(3)) * 255),
    Math.round((1 - s * k(1)) * 255),
  ];
}

/** A scratch 2D surface that works in a worker and, failing that, in a document. */
function createReader(width: number, height: number): ScopeCanvas | null {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export class ScopePainter {
  private readonly ctx: ScopeContext | null;
  /** Where a snapshot is drawn to get at its pixels. Created on the first frame. */
  private reader: ScopeCanvas | null = null;
  private readerCtx: ScopeContext | null = null;
  /** RGBA pixels of the last snapshot, row-major, and their dimensions. */
  private pixels: Uint8ClampedArray | null = null;
  private frameWidth = 0;
  private frameHeight = 0;
  /** The image a trace is built in, and a 32-bit view of it for the background fill. */
  private image: ImageData | null = null;
  private imageWords: Uint32Array | null = null;
  private waveGrid: Uint32Array | null = null;
  private vectorGrid: Uint32Array | null = null;
  private histogram: Histogram | null = null;

  constructor(private readonly canvas: ScopeCanvas) {
    this.ctx = canvas.getContext('2d') as ScopeContext | null;
  }

  /** False where this canvas cannot be drawn on (no 2D context for it here). */
  get usable(): boolean {
    return this.ctx !== null;
  }

  /**
   * Take a snapshot of the preview as the frame to analyse. The bitmap is
   * consumed: it is closed here whether or not its pixels could be read.
   */
  setFrame(bitmap: ImageBitmap): void {
    try {
      const { width, height } = bitmap;
      if (width === 0 || height === 0) return;
      if (!this.reader) {
        this.reader = createReader(width, height);
        // Read back on every frame: tells the browser to keep this surface in
        // memory instead of on the GPU, where each read would be a round trip.
        this.readerCtx =
          (this.reader?.getContext('2d', { willReadFrequently: true }) as ScopeContext | null) ??
          null;
      }
      const reader = this.reader;
      const ctx = this.readerCtx;
      if (!reader || !ctx) return;
      if (reader.width !== width || reader.height !== height) {
        reader.width = width;
        reader.height = height;
      }
      ctx.drawImage(bitmap, 0, 0);
      this.pixels = ctx.getImageData(0, 0, width, height).data;
      this.frameWidth = width;
      this.frameHeight = height;
    } finally {
      bitmap.close();
    }
  }

  /** Draw the last snapshot as `mode`. Does nothing until a snapshot has arrived. */
  paint(mode: ScopeMode): void {
    if (!this.ctx || !this.pixels) return;
    switch (mode) {
      case 'waveform':
        this.paintWaveform(this.ctx, this.pixels, LUMA_PANELS);
        break;
      case 'parade':
        this.paintWaveform(this.ctx, this.pixels, PARADE_PANELS);
        break;
      case 'histogram':
        this.paintHistogram(this.ctx, this.pixels);
        break;
      case 'vectorscope':
        this.paintVectorscope(this.ctx, this.pixels);
        break;
      case 'off':
        break;
    }
  }

  private resize(width: number, height: number): void {
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
  }

  /** The reused trace image at this size, reset to the scope background. */
  private blankImage(ctx: ScopeContext, width: number, height: number): Uint8ClampedArray {
    if (!this.image || this.image.width !== width || this.image.height !== height) {
      this.image = ctx.createImageData(width, height);
      this.imageWords = new Uint32Array(this.image.data.buffer);
    }
    this.imageWords!.fill(BACKGROUND_ABGR);
    return this.image.data;
  }

  /**
   * Paint one or more column histograms side by side: a single luma trace for
   * the waveform, or R/G/B laid out left-to-right for the parade. Level 255
   * maps to the top of each panel, 0 to the bottom, and the trace brightens
   * where more pixels of a column share a level.
   */
  private paintWaveform(
    ctx: ScopeContext,
    pixels: Uint8ClampedArray,
    panels: readonly WavePanel[],
  ): void {
    const cols = this.frameWidth;
    const levels = SCOPE_LEVELS;
    const iw = cols * panels.length;
    const ih = levels;
    this.resize(iw, ih);
    const buf = this.blankImage(ctx, iw, ih);

    for (let p = 0; p < panels.length; p++) {
      const panel = panels[p]!;
      const grid = computeWaveform(pixels, cols, this.frameHeight, panel.ch, this.waveGrid ?? undefined);
      this.waveGrid = grid;
      const [pr, pg, pb] = panel.rgb;
      for (let x = 0; x < cols; x++) {
        const base = x * levels;
        const px = p * cols + x;
        for (let l = 0; l < levels; l++) {
          const count = grid[base + l]!;
          if (!count) continue;
          const intensity = Math.min(255, count * WAVE_GAIN);
          const di = ((levels - 1 - l) * iw + px) * 4;
          buf[di] = Math.min(255, buf[di]! + (intensity * pr) / 255);
          buf[di + 1] = Math.min(255, buf[di + 1]! + (intensity * pg) / 255);
          buf[di + 2] = Math.min(255, buf[di + 2]! + (intensity * pb) / 255);
        }
      }
    }
    ctx.putImageData(this.image!, 0, 0);

    // Graticule: IRE-style horizontals at 0/25/50/75/100 %, plus a divider between
    // parade panels. Drawn in backing pixels, which equal the internal resolution.
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let q = 0; q <= 4; q++) {
      const y = Math.round((q / 4) * (ih - 1)) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(iw, y);
    }
    for (let p = 1; p < panels.length; p++) {
      const x = p * cols + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, ih);
    }
    ctx.stroke();
  }

  /** RGB tonal distribution as three overlaid filled curves (additive overlap). */
  private paintHistogram(ctx: ScopeContext, pixels: Uint8ClampedArray): void {
    const iw = 256;
    const ih = 128;
    this.resize(iw, ih);

    this.histogram = computeHistogram(pixels, this.histogram ?? undefined);
    const { r, g, b, peak } = this.histogram;
    ctx.fillStyle = '#0a0b0e';
    ctx.fillRect(0, 0, iw, ih);

    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let q = 1; q < 4; q++) {
      const x = Math.round((q / 4) * iw) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, ih);
    }
    ctx.stroke();

    ctx.globalCompositeOperation = 'lighter';
    for (let c = 0; c < 3; c++) {
      const bins = c === 0 ? r : c === 1 ? g : b;
      ctx.fillStyle = HISTOGRAM_FILLS[c]!;
      ctx.beginPath();
      ctx.moveTo(0, ih);
      for (let i = 0; i < 256; i++) {
        const y = ih - (bins[i]! / peak) * (ih - 1);
        ctx.lineTo((i / 255) * iw, y);
      }
      ctx.lineTo(iw, ih);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Chroma density plotted on the Cb/Cr plane, coloured by hue, with a graticule. */
  private paintVectorscope(ctx: ScopeContext, pixels: Uint8ClampedArray): void {
    const size = VECTOR_SIZE;
    this.resize(size, size);

    const grid = computeVectorscope(pixels, size, this.vectorGrid ?? undefined);
    this.vectorGrid = grid;
    const buf = this.blankImage(ctx, size, size);
    const half = size / 2;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const count = grid[y * size + x]!;
        if (!count) continue;
        const dx = x - half;
        const dy = half - y;
        const radius = Math.min(1, Math.hypot(dx, dy) / half);
        const [hr, hg, hb] = hueRgb(Math.atan2(dy, dx), 0.4 + radius * 0.6);
        const intensity = Math.min(255, count * VECTOR_GAIN) / 255;
        const di = (y * size + x) * 4;
        buf[di] = Math.min(255, buf[di]! + hr * intensity);
        buf[di + 1] = Math.min(255, buf[di + 1]! + hg * intensity);
        buf[di + 2] = Math.min(255, buf[di + 2]! + hb * intensity);
      }
    }
    ctx.putImageData(this.image!, 0, 0);

    // Graticule: outer circle + crosshair, the neutral reference of a vectorscope.
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(half, half, half - 2, 0, Math.PI * 2);
    ctx.moveTo(0, half);
    ctx.lineTo(size, half);
    ctx.moveTo(half, 0);
    ctx.lineTo(half, size);
    ctx.stroke();
  }
}
