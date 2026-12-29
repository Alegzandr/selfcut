import {
  ALL_FORMATS,
  BlobSource,
  Input,
  VideoSample,
  VideoSampleSink,
} from 'mediabunny';
import { FRAME_MATCH_EPSILON_SEC, advancesToNextFrame } from '../media/frameMatch';
import { sameShutter, type Shutter } from '../media/exposure';
import { ExposureReader } from '../media/exposureReader';
import type { PreviewWorkerRequest, PreviewWorkerResponse } from './frameProtocol';

/**
 * Preview decode worker: owns every mediabunny Input/VideoSampleSink the
 * preview uses, so demuxing and decode scheduling never block the UI thread.
 * Each timeline clip gets one cursor (mirroring the old main-thread
 * FrameCursor); decoded frames travel back as transferred VideoFrames.
 */

function post(message: PreviewWorkerResponse, transfer: Transferable[] = []): void {
  (self as unknown as Worker).postMessage(message, transfer);
}

/** Identity of a File across structured clones (clones are never `===`). */
function fileKey(file: File): string {
  return `${file.name}#${file.size}#${file.lastModified}`;
}

interface AssetEntry {
  key: string;
  input: Input;
  refs: number;
}

/** One Input per asset, shared by all its cursors, refcounted for disposal. */
const assets = new Map<string, AssetEntry>();

function acquireInput(assetId: string, file: File): Input {
  const key = fileKey(file);
  let entry = assets.get(assetId);
  // A reconnected source keeps its asset id but points at a fresh file: the
  // stale demuxer must go, otherwise cursors keep decoding the old footage.
  if (entry && entry.key !== key) {
    if (entry.refs === 0) entry.input.dispose();
    entry = undefined;
  }
  if (!entry) {
    entry = { key, input: new Input({ formats: ALL_FORMATS, source: new BlobSource(file) }), refs: 0 };
    assets.set(assetId, entry);
  }
  entry.refs++;
  return entry.input;
}

function releaseInput(assetId: string, input: Input): void {
  const entry = assets.get(assetId);
  // The entry may already belong to a newer file: only the matching input's
  // refcount is ours to drop.
  if (!entry || entry.input !== input) {
    input.dispose();
    return;
  }
  entry.refs--;
  if (entry.refs <= 0) {
    entry.input.dispose();
    assets.delete(assetId);
  }
}

async function createSink(input: Input): Promise<VideoSampleSink | null> {
  const track = await input.getPrimaryVideoTrack();
  if (!track || !(await track.canDecode())) return null;
  return new VideoSampleSink(track);
}

/**
 * How long one fetch may go without progress before it is declared stalled.
 *
 * A hardware decoder can stop answering without failing: no output, no error,
 * the promise simply never settles (a hardware decoder whose pool of output
 * surfaces is starved can do this). Before this the cursor stayed `busy` for good,
 * every later request only overwrote `pending`, and that clip never showed
 * another frame - silently, so nothing on the main thread ever tried to
 * recover it.
 *
 * Generous, because a false alarm costs a rebuilt cursor and a repeated seek:
 * the slowest honest fetch is a seek that has to decode a whole GOP from its
 * keyframe, and a 4K GOP of several seconds (screen recorders default to long
 * keyframe intervals) through a software decoder takes a couple of seconds on
 * a modest machine. Ten seconds is several times that, and still short enough
 * that a hung decoder is replaced while the user is looking at the clip. The
 * clock restarts on every frame a sequential fetch pulls (see `kick`), so a
 * long catch-up that keeps making progress is never mistaken for a hang.
 */
const FETCH_STALL_MS = 10_000;

/** What `toVideoFrame` drops and the main thread needs to lay the frame out. */
function geometry(sample: VideoSample) {
  const { rotation, displayWidth, displayHeight, squarePixelWidth, squarePixelHeight } = sample;
  return { rotation, displayWidth, displayHeight, squarePixelWidth, squarePixelHeight };
}

/**
 * Worker-side clone of the old main-thread FrameCursor: coalesced requests
 * (a decode in flight keeps only the latest asked time), sequential iterator
 * for playback vs random access for scrub. The only behavioral difference is
 * the output: instead of exposing the sample, each new frame is posted to the
 * main thread as a transferred VideoFrame.
 */
class WorkerCursor {
  private sinkPromise: Promise<VideoSampleSink | null>;
  private current: VideoSample | null = null;
  private busy = false;
  private pending: {
    sourceSec: number;
    sequential: boolean;
    blend: boolean;
    shutter?: Shutter;
  } | null = null;
  /** Reader of the frames an exposure needs, while the clip carries motion blur. */
  private exposures: ExposureReader | null = null;
  private lastShutter: Shutter | undefined;
  private disposed = false;
  /**
   * The fetch in flight was declared stalled by the watchdog. Final: the main
   * thread has been told, and replaces this cursor (a `create` for the same id
   * disposes it). Until then, and whenever the hung promise settles - if it
   * ever does - this cursor must neither post a frame, which would be a stale
   * picture under the id of its replacement, nor report a second failure.
   */
  private stalled = false;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  /** Inputs are refcounted: this cursor gives its reference back exactly once. */
  private released = false;

  private iterator: AsyncGenerator<VideoSample, void, unknown> | null = null;
  private iteratorDone = false;
  /**
   * The iterator was just (re)opened, so the frame it yields first must be
   * accepted rather than compared against the frame left over from wherever the
   * playhead was before.
   */
  private restarted = false;
  private lookahead: VideoSample | null = null;
  private lastSec = 0;

  constructor(
    private cursorId: string,
    private assetId: string,
    private input: Input,
  ) {
    this.sinkPromise = createSink(input);
  }

  request(sourceSec: number, sequential: boolean, blend = false, shutter?: Shutter): void {
    // While blending, the same pair of frames answers several consecutive
    // instants with a different weight each time, so an identical `sourceSec`
    // is the only request that can be skipped.
    // A stalled cursor answers nothing more: its replacement is on its way.
    if (this.stalled || this.disposed) return;
    if (
      !sequential &&
      !this.busy &&
      (this.current || this.exposures) &&
      sourceSec === this.lastSec &&
      sameShutter(shutter, this.lastShutter)
    ) {
      return;
    }
    if (this.busy) {
      this.pending = { sourceSec, sequential, blend, shutter };
      return;
    }
    this.busy = true;
    void this.fetch(Math.max(0, sourceSec), sequential, blend, shutter);
  }

  /**
   * Post the frame this cursor has landed on, plus - when asked to blend and a
   * successor is already in hand - the frame after it and where `targetSec`
   * falls between the two. The pair is what the main thread cross-fades; a lone
   * frame is the unblended behaviour, unchanged.
   */
  private emit(targetSec?: number): void {
    // A disposed or stalled cursor's id now belongs to its replacement on the
    // main thread: a late picture from here would be shown as if it were the
    // answer to the replacement's request.
    if (!this.current || this.disposed || this.stalled) return;
    const frame = this.current.toVideoFrame();
    const transfer: Transferable[] = [frame];
    let next: VideoFrame | undefined;
    let mix: number | undefined;
    if (targetSec !== undefined && this.lookahead) {
      const from = this.current.timestamp;
      const to = this.lookahead.timestamp;
      const span = to - from;
      // A non-positive span means the container timestamps do not separate the
      // two frames; there is no meaningful weight, so show the first alone.
      if (span > 0) {
        mix = Math.min(1, Math.max(0, (targetSec - from) / span));
        next = this.lookahead.toVideoFrame();
        transfer.push(next);
      }
    }
    post(
      {
        type: 'frame',
        cursorId: this.cursorId,
        frame,
        next,
        mix,
        ...geometry(this.current),
      },
      transfer,
    );
  }

  /** (Re)arm the stall watchdog: the fetch in flight has just made progress. */
  private kick(): void {
    if (this.stalled || this.disposed) return;
    if (this.watchdog !== null) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.stall(), FETCH_STALL_MS);
  }

  /**
   * The fetch in flight has made no progress for `FETCH_STALL_MS`: hand the
   * problem to the main thread, whose ladder (rebuild the cursor, then restart
   * the worker) is the only thing that can build a decoder that works.
   */
  private stall(): void {
    this.watchdog = null;
    if (this.disposed || this.stalled) return;
    this.stalled = true;
    this.pending = null;
    // Give back the frames this cursor holds now rather than when (if) the
    // hung decode settles: a starved surface pool is the usual cause of the
    // hang, and these are surfaces out of that pool. Nulled, so the code still
    // suspended in `fetch` finds nothing to close twice.
    this.current?.close();
    this.current = null;
    this.lookahead?.close();
    this.lookahead = null;
    post({
      type: 'decodeFailed',
      cursorId: this.cursorId,
      detail: `decode stalled (no progress for ${FETCH_STALL_MS / 1000} s)`,
    });
  }

  private async fetch(
    sourceSec: number,
    sequential: boolean,
    blend: boolean,
    shutter: Shutter | undefined,
  ): Promise<void> {
    this.kick();
    try {
      const sink = await this.sinkPromise;
      if (sink && !this.disposed) {
        // One iterator at a time, hence one decoder: the two readers hand over.
        if (!shutter && this.exposures) await this.stopExposures();
        this.lastShutter = shutter;
        if (shutter) await this.fetchExposure(sink, sourceSec, shutter);
        else if (sequential) await this.fetchSequential(sink, sourceSec, blend);
        else await this.fetchSeek(sink, sourceSec, blend);
      }
    } catch (err) {
      // Reported, not swallowed. A decode that THROWS is not a decode that
      // finds nothing - a seek past the end yields no sample and never lands
      // here - so this is the decoder itself failing, and the usual cause takes
      // every decoder in this worker with it. Left silent, the cursor keeps its
      // last frame (or none at all) for the rest of the session while the main
      // thread waits for a picture that cannot come. See DecodeFailedMessage.
      if (!this.disposed && !this.stalled) {
        post({
          type: 'decodeFailed',
          cursorId: this.cursorId,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      if (this.watchdog !== null) clearTimeout(this.watchdog);
      this.watchdog = null;
      this.busy = false;
      if (this.disposed) {
        this.releaseAll();
      } else if (this.pending) {
        const next = this.pending;
        this.pending = null;
        this.request(next.sourceSec, next.sequential, next.blend, next.shutter);
      }
    }
  }

  private async fetchExposure(sink: VideoSampleSink, sourceSec: number, shutter: Shutter): Promise<void> {
    if (this.iterator) await this.stopIterator();
    this.current?.close();
    this.current = null;
    this.exposures ??= new ExposureReader(sink, () => this.kick());
    const exposure = await this.exposures.read(sourceSec, shutter);
    this.lastSec = sourceSec;
    if (!exposure || this.disposed || this.stalled) return;
    const { samples, main, centerSec, halfSec } = exposure;
    const shot = samples[main]!;
    const frame = shot.toVideoFrame();
    const frames = samples.map((s) => ({ frame: s.toVideoFrame(), timestamp: s.timestamp }));
    post(
      { type: 'frame', cursorId: this.cursorId, frame, exposure: { frames, centerSec, halfSec }, ...geometry(shot) },
      [frame, ...frames.map((f) => f.frame)],
    );
  }

  private async stopExposures(): Promise<void> {
    const reader = this.exposures;
    this.exposures = null;
    await reader?.close();
  }

  private async fetchSeek(sink: VideoSampleSink, sourceSec: number, blend: boolean): Promise<void> {
    await this.stopIterator();
    const sample = await sink.getSample(sourceSec);
    if (sample) {
      this.current?.close();
      this.current = sample;
      // A seek lands on one frame and holds no successor, so a scrub shows the
      // frame itself. Blending a scrub would be wrong anyway: the picture under
      // the pointer has to be a frame that exists in the source.
      this.emit(blend && this.lookahead ? sourceSec : undefined);
    }
    this.lastSec = sourceSec;
  }

  private async fetchSequential(sink: VideoSampleSink, sourceSec: number, blend: boolean): Promise<void> {
    // A backward jump or a large forward jump is a seek: restart the iterator.
    if (this.iterator && (sourceSec < this.lastSec || sourceSec > this.lastSec + 1)) {
      await this.stopIterator();
    }
    if (!this.iterator) {
      this.iterator = sink.samples(sourceSec);
      this.iteratorDone = false;
      // The frame this iterator opens on is the answer to THIS request, whatever
      // is currently on screen. Comparing it against `current` - which a backward
      // jump leaves seconds ahead of the target - rejects it, and every request
      // after it, until the playhead crawls back past the midpoint of the jump:
      // a loop over a 3 s region froze the picture for the first 1.5 s of every
      // pass. `current` is only a meaningful predecessor while the iterator that
      // produced it is still running.
      this.restarted = true;
    }
    // Advance while the next frame is the nearer one to sourceSec; the last one
    // reached is shown. Same rule as the export reader, from the same module:
    // the preview is where the cadence of a render gets judged, so both paths
    // have to land on the same frame.
    let advanced = false;
    // Stops early on a cursor that was given up on while this walk was
    // suspended: nobody will see where it lands.
    while (!this.iteratorDone && !this.stalled && !this.disposed) {
      if (!this.lookahead) {
        const { value, done } = await this.iterator.next();
        if (done || !value) {
          this.iteratorDone = true;
          break;
        }
        // Take exclusive ownership: mediabunny's iterator can close a yielded
        // sample again from closeSamples() when iteration starts past the last
        // frame (lastSample is queued without being nulled). Cloning is cheap
        // (VideoFrame refcount) and makes that stray close() a no-op.
        this.lookahead = value.clone();
        value.close();
        // A frame came out: the decoder is alive, however long the walk.
        this.kick();
      }
      if (!this.restarted && this.current && !this.shouldAdvance(sourceSec, blend)) break;
      this.restarted = false;
      this.current?.close();
      this.current = this.lookahead;
      this.lookahead = null;
      advanced = true;
    }
    // One emit for the frame this request landed on, not one per frame crossed:
    // a catch-up after a seek walks a whole GOP, and posting every intermediate
    // picture makes the main thread draw frames nobody will ever see - which is
    // exactly the work that keeps the catch-up from ending.
    // Blending emits on every request, not only when the pair changed: the same
    // two frames answer several consecutive instants at a different weight each
    // time, and skipping the unchanged ones is exactly what would put the
    // judder back.
    if (advanced || (blend && this.lookahead)) this.emit(blend ? sourceSec : undefined);
    this.lastSec = sourceSec;
  }

  /**
   * Whether the reader should step onto `lookahead` for `sourceSec`.
   *
   * Unblended this is the nearest-frame rule the export reader uses too (see
   * `frameMatch`), because picking ONE frame out of a source whose container
   * ticks are rounded has to tolerate half a frame of error.
   *
   * Blended, the rule is a floor instead: the pair has to BRACKET the instant,
   * so `current` must never sit after it. The tick-rounding the nearest rule
   * exists to absorb costs nothing here - it shifts the weight of a cross-fade
   * by a fraction, which is invisible, where under the nearest rule it decided
   * between two whole frames.
   */
  private shouldAdvance(sourceSec: number, blend: boolean): boolean {
    const current = this.current!;
    const next = this.lookahead!;
    if (blend) return next.timestamp <= sourceSec + FRAME_MATCH_EPSILON_SEC;
    return advancesToNextFrame(current.timestamp, next.timestamp, sourceSec);
  }

  private async stopIterator(): Promise<void> {
    this.lookahead?.close();
    this.lookahead = null;
    const it = this.iterator;
    this.iterator = null;
    this.iteratorDone = false;
    this.restarted = false;
    if (it) {
      try {
        await it.return(undefined);
      } catch {
        // Iterator cleanup failures are non-fatal.
      }
    }
  }

  private releaseAll(): void {
    if (this.released) return;
    this.released = true;
    void this.stopIterator();
    void this.stopExposures();
    this.current?.close();
    this.current = null;
    releaseInput(this.assetId, this.input);
  }

  dispose(): void {
    this.disposed = true;
    this.pending = null;
    if (this.watchdog !== null) clearTimeout(this.watchdog);
    this.watchdog = null;
    // If a fetch is in flight, it releases everything on completion - the
    // iterator and the sink are still in use by it, and tearing them down
    // underneath it is how a decode turns into a throw in the middle of
    // mediabunny. For a fetch that is truly hung (stalled, and never settles)
    // that completion never comes: this cursor's reference to the shared Input
    // is leaked, and the Input outlives the clip. Accepted - one demuxer per
    // hung decoder, which the worker restart that usually follows reclaims
    // wholesale, against releasing an Input a suspended decode may still read.
    if (!this.busy) this.releaseAll();
  }
}

const cursors = new Map<string, WorkerCursor>();

self.onmessage = (event: MessageEvent<PreviewWorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'create') {
    // Also how a stalled cursor is replaced: disposing it is safe while its
    // fetch is still hung (see `WorkerCursor.dispose`), and the new cursor
    // shares the Input but builds its own sink, hence its own decoder.
    cursors.get(msg.cursorId)?.dispose();
    cursors.set(msg.cursorId, new WorkerCursor(msg.cursorId, msg.assetId, acquireInput(msg.assetId, msg.file)));
  } else if (msg.type === 'request') {
    cursors.get(msg.cursorId)?.request(msg.sourceSec, msg.sequential, msg.blend, msg.shutter);
  } else if (msg.type === 'dispose') {
    cursors.get(msg.cursorId)?.dispose();
    cursors.delete(msg.cursorId);
  }
};
