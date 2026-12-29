import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from 'mediabunny';
import type { Clip, Project } from '../types';
import { clipShutter, findComp, isTextClip, outputDimensions, shouldBlendFrames, timelineToSourceMs } from '../model';
import { drawTracks, forEachActiveMediaClip, invalidateResampling } from '../preview/compositor';
import { syncLuts } from '../preview/colorPass';
import { loadFonts } from '../lib/fonts';
import { StillFrame, decodeRasterImage, type DrawableFrame } from '../media/stillImage';
import { FONT_STALL_MS, TEARDOWN_STALL_MS, withDeadline } from './stallGuard';
import { ClipReader } from './clipReader';
import { endSpan, span } from '../perf/probe';

/**
 * Painting one output frame of a render.
 *
 * Extracted from the export worker so that the serial render and each worker of
 * a parallel render composite through the SAME code. That is not tidiness: a
 * parallel export is only trustworthy if segment 3 rendered by worker B is
 * byte-identical to what worker A would have rendered, and the surest way to
 * guarantee that is for there to be one implementation.
 *
 * The renderer owns everything that is expensive to build - the canvas, the
 * demuxer inputs, one decode reader per clip - and nothing that decides where
 * the frames go.
 */

/**
 * One media clip this frame has to decode, and where in ITS OWN timeline.
 *
 * Flat, whatever the nesting: a clip three precomps deep decodes exactly like
 * one on the timeline, and the whole frame's decodes go out in one `Promise.all`
 * so N stacked layers cost one wait instead of N.
 */
interface FrameDecode {
  clip: Clip;
  /** Which play of the clip this is (see `clipInstanceKey`): what readers are keyed by. */
  instance: string;
  /** Timeline ms inside the composition holding the clip (its own local time). */
  atMs: number;
  /** Speed of the compositions the clip is nested in. */
  rate: number;
  sample: DrawableFrame | null;
}

export interface FrameRendererOptions {
  project: Project;
  /** assetId → source file, for every asset the project references. */
  files: Record<string, File>;
  /**
   * assetId → pre-rasterized still, for the few that need the DOM to rasterize
   * (SVG; see `needsDomRasterization`). The renderer owns these from here and
   * closes them in `dispose`.
   */
  stills: Record<string, ImageBitmap>;
  /**
   * Ids of the raster stills, which are in `files` like any other source and
   * are decoded here, on first use. Absent means there are none.
   */
  rasterStills?: readonly string[];
  width: number;
  height: number;
  /** Output frame rate; frame `i` renders timeline time `startMs + i/fps`. */
  fps: number;
  /**
   * Rate motion blur is exposed for, when `fps` is only a way of addressing
   * instants (single frames rendered on demand). Defaults to `fps`.
   */
  exposureFps?: number;
  /** First timeline ms of the render (a region's in point, else 0). */
  startMs: number;
}

export class FrameRenderer {
  readonly canvas: OffscreenCanvas;
  private readonly ctx: OffscreenCanvasRenderingContext2D;
  private readonly stills: Map<string, StillFrame>;
  private readonly rasterStills: ReadonlySet<string>;
  /**
   * Raster stills decoded so far, by asset id. Decoded on first use and closed
   * as soon as no layer shows them, exactly like the readers below and for the
   * same reason: a 12 MP photo is ~48 MB of RGBA, so a slideshow decoded up
   * front is gigabytes held for pictures that are on screen one at a time. A
   * still that comes back later is simply decoded again, which costs one frame
   * a few tens of milliseconds.
   *
   * Held as promises so two clips of one photo in the same frame share a
   * decode, and resolved to null when the file would not decode: the clip then
   * renders nothing, on every frame, without retrying on each of them.
   */
  private readonly decodedStills = new Map<string, Promise<StillFrame | null>>();
  private readonly inputs = new Map<string, Input>();
  /**
   * One reader per clip instance, created on first use and released as soon as the clip
   * is behind the render head.
   *
   * Keeping them all for the whole render is what a first pass does, and it
   * scales with the length of the cut rather than with how much of it is on
   * screen: each reader owns a configured VideoDecoder and holds one or two
   * decoded samples (~12 MB apiece at 4K), so a fifty-clip 4K timeline had
   * fifty decoders and hundreds of megabytes of frames live at the last frame
   * of the render, competing for the handful of decoders a browser will run in
   * parallel. The render walks output time strictly forward and no instance is
   * visible twice, so a reader missing from the current frame's layers can
   * only be one whose clip has ended: dropping it is exact, not a heuristic.
   *
   * Keyed by instance and not by `clip.id`: a precomp placed twice puts the
   * same inner clip on screen at two times at once, and one shared reader would
   * be asked for both - each request closing the sample the other one drew.
   */
  private readonly readers = new Map<string, ClipReader>();
  /** Reused across frames: the layer list was garbage on every one of them. */
  private readonly decodes: FrameDecode[] = [];

  constructor(private readonly opts: FrameRendererOptions) {
    // Register the project's LUTs on this thread's colour pass, exactly as the
    // preview does, so the export grades every clip identically to what was seen.
    syncLuts(opts.project.luts);
    this.stills = new Map(
      Object.entries(opts.stills).map(([assetId, bitmap]) => [assetId, new StillFrame(bitmap)]),
    );
    this.rasterStills = new Set(opts.rasterStills ?? []);
    this.canvas = new OffscreenCanvas(opts.width, opts.height);
    // No alpha channel: every frame starts as an opaque black fill, so the canvas
    // never needs one. Dropping it skips premultiplied blending on each drawImage
    // and lets the capture go straight to YUV - measurable at 4K over thousands
    // of frames.
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    // Resampling quality is decided per draw by the compositor: 'high' whenever a
    // clip is actually being scaled (fit, crop, zoom, a 4K source into a 1080p
    // export), off for a 1:1 blit, which is what a full-frame clip exported at its
    // own resolution does on every one of thousands of frames.
    invalidateResampling(this.ctx);
  }

  /**
   * A worker inherits nothing from `document.fonts`: without this the canvas
   * would silently fall back to the default face and the export would not match
   * the preview. Awaited up front, since wrapping measures against the real
   * metrics from the very first frame.
   */
  async ready(): Promise<void> {
    const fonts = loadFonts(
      this.opts.project.tracks.flatMap((track) =>
        track.clips.filter(isTextClip).map((clip) => clip.text.font),
      ),
    );
    // Deadlined, and then swallowed: this await sits before the first frame of
    // the render, so a face that never arrives holds the whole export at zero
    // with nothing on the bar to say why. A missing face is cosmetic - the
    // canvas falls back through `fontStack` - and an export that never starts
    // is not. See FONT_STALL_MS.
    await withDeadline(fonts, FONT_STALL_MS, 'font loading').catch((err: unknown) => {
      console.warn('[export] fonts did not load in time, rendering with fallbacks:', err);
    });
  }

  private getInput(assetId: string): Input | null {
    let input = this.inputs.get(assetId) ?? null;
    if (!input) {
      const file = this.opts.files[assetId];
      if (!file) return null;
      input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
      this.inputs.set(assetId, input);
    }
    return input;
  }

  private openSink = async (clip: Clip): Promise<VideoSampleSink | null> => {
    const input = this.getInput(clip.assetId);
    if (!input) return null;
    try {
      const track = await input.getPrimaryVideoTrack();
      if (track && (await track.canDecode())) return new VideoSampleSink(track);
    } catch {
      // Unreadable source (e.g. a still that failed to rasterize): the clip
      // renders nothing rather than killing the whole export.
    }
    return null;
  };

  /**
   * The decoded still for a raster image asset, or undefined when the asset is
   * not one. Decoded by the worker that draws it rather than handed over as a
   * bitmap: the `File` crosses every worker boundary by reference, where a
   * bitmap was a full copy per worker and per slice - and one WebKit refuses
   * to make at all.
   */
  private rasterStill(assetId: string): Promise<StillFrame | null> | undefined {
    if (!this.rasterStills.has(assetId)) return undefined;
    let decoded = this.decodedStills.get(assetId);
    if (!decoded) {
      const file = this.opts.files[assetId];
      decoded = file
        ? decodeRasterImage(file).then(
            (bitmap) => new StillFrame(bitmap),
            (err: unknown) => {
              // Same outcome as a still the main thread could not rasterize:
              // its clips render nothing rather than killing the export.
              console.warn(`[export] still ${assetId} could not be decoded:`, err);
              return null;
            },
          )
        : Promise.resolve(null);
      this.decodedStills.set(assetId, decoded);
    }
    return decoded;
  }

  private reader(clip: Clip, instance: string): ClipReader {
    let reader = this.readers.get(instance);
    if (!reader) {
      reader = new ClipReader(clip, this.openSink);
      this.readers.set(instance, reader);
    }
    return reader;
  }

  /**
   * Decode and composite output frame `index` onto the canvas.
   *
   * Returns once the canvas holds the finished frame. The caller decides what to
   * do with it - hand it to an encoder, read it back, ignore it.
   */
  async renderFrame(index: number): Promise<void> {
    const { project, width, height, fps, startMs } = this.opts;
    // Output time index/fps maps to timeline time startMs + index/fps: exporting
    // a region shifts what we read, never where the frame lands in the file.
    const tMs = startMs + (index * 1000) / fps;

    const compTracks = (compId: string) => findComp(project, compId)?.tracks ?? null;

    // Everything this frame needs decoded, at any nesting depth, gathered before
    // anything is drawn: the composite below is synchronous, so a frame inside a
    // precomp cannot be awaited in the middle of it.
    const decodes = this.decodes;
    decodes.length = 0;
    forEachActiveMediaClip(project.tracks, tMs, compTracks, (clip, atMs, instance, rate) => {
      decodes.push({ clip, instance, atMs, rate, sample: null });
    });

    // Decoded concurrently: the readers are independent, so N stacked layers
    // cost one decode wait instead of N.
    const decodeStarted = span();
    await Promise.all(
      decodes.map(async (entry) => {
        const { clip, instance, atMs, rate } = entry;
        const still = this.stills.get(clip.assetId);
        if (still) {
          // A still is the same frame at every output time - nothing to decode.
          entry.sample = still;
          return;
        }
        const raster = this.rasterStill(clip.assetId);
        if (raster) {
          entry.sample = await raster;
          return;
        }
        entry.sample = await this.reader(clip, instance).frameAt(
          timelineToSourceMs(clip, atMs) / 1000,
          shouldBlendFrames(clip, atMs),
          clipShutter(clip, atMs, this.opts.exposureFps ?? fps, rate),
        );
      }),
    );
    endSpan('decode', decodeStarted);

    const samples = new Map<string, DrawableFrame | null>();
    for (const entry of decodes) samples.set(entry.instance, entry.sample);

    const compositeStarted = span();
    this.ctx.globalAlpha = 1;
    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, width, height);
    // The preview's own routine, called with frames that came from files rather
    // than from decode cursors. Track order, crossfades, track FX and nested
    // compositions are then not "the same as the preview" by agreement, they are
    // the same code.
    drawTracks(this.ctx, project.tracks, tMs, width, height, {
      compTracks,
      sample: (_clip, _atMs, instance) => samples.get(instance) ?? null,
      // A preset at another size than the project's own (a 4K render of a
      // 1080p timeline) keeps a lane's sharpen radius in project pixels, the
      // same one the preview shows.
      pixelScale: width / outputDimensions(project.aspectRatio).width,
    });
    endSpan('composite', compositeStarted);
  }

  /**
   * Release the decoders of clips the render head has moved past, and the
   * raster stills no layer of this frame showed.
   *
   * Called after the frame has been captured, never before: the layers hold
   * frames these readers own, and it is the capture that copies them out.
   */
  async releaseFinishedReaders(): Promise<void> {
    if (this.decodedStills.size > 0) {
      const shown = new Set(this.decodes.map((entry) => entry.clip.assetId));
      for (const [assetId, decoded] of [...this.decodedStills]) {
        if (shown.has(assetId)) continue;
        this.decodedStills.delete(assetId);
        closeStill(decoded);
      }
    }
    const visible = new Set(this.decodes.map((entry) => entry.instance));
    for (const [instance, reader] of [...this.readers]) {
      if (visible.has(instance)) continue;
      this.readers.delete(instance);
      await closeReader(reader);
    }
  }

  async dispose(): Promise<void> {
    for (const reader of this.readers.values()) await closeReader(reader);
    this.readers.clear();
    for (const still of this.stills.values()) {
      try {
        still.close();
      } catch {
        /* already closed */
      }
    }
    this.stills.clear();
    for (const decoded of this.decodedStills.values()) closeStill(decoded);
    this.decodedStills.clear();
    for (const input of this.inputs.values()) input.dispose();
    this.inputs.clear();
  }
}

/**
 * Close a lazily decoded still once its decode has settled. Not awaited: a
 * decode still in flight belongs to a frame that was abandoned, and nothing on
 * the way out of a render should wait on it.
 */
function closeStill(decoded: Promise<StillFrame | null>): void {
  void decoded.then((still) => {
    try {
      still?.close();
    } catch {
      /* already closed */
    }
  });
}

/**
 * Close one reader, and give up on it rather than wait for ever.
 *
 * Closing a reader runs through its `VideoDecoder`, so it inherits every way a
 * decoder can stop answering - and this is called from INSIDE the frame loop,
 * once per frame, not only on the way out. Left un-deadlined it is a place a
 * render can stop with nothing counting: no error, no console line, the bar
 * simply frozen mid-loop while the app stays responsive. Every other await in
 * that loop already carries a deadline; this one was the exception.
 *
 * Swallowed either way. The reader has already been dropped from the map by the
 * time this runs, so the render is done with it whether it closes or not - and
 * a decoder abandoned here is freed when the worker ends, which for the frame
 * loop's caller is soon.
 */
async function closeReader(reader: ClipReader): Promise<void> {
  try {
    await withDeadline(reader.close(), TEARDOWN_STALL_MS, 'reader close');
  } catch {
    /* already released, or stopped answering - neither is the render's problem */
  }
}
