import { useStore, EditorState } from '../store/store';
import { Clip, MediaAsset, MediaClip, Project, Track } from '../types';
import {
  clipEndMs,
  clipShutter,
  compDurationMs,
  compTimeAt,
  hasVelocity,
  shouldBlendFrames,
  delegatedLinkIds,
  findComp,
  forEachTrackSet,
  isCompClip,
  isTextClip,
  isTrackAudible,
  tracksOf,
  outputDimensions,
  timelineFps,
  timelineToSourceMs,
} from '../model';
import { loadFonts, onFontLoaded } from '../lib/fonts';
import { FRAME_MS, PREVIEW_RESOLUTION_SCALE } from '../app/config';
import { getStillFrame, peekAudioRange, prefetchAudioRange } from '../media/mediaCache';
import type { DrawableFrame } from '../media/stillImage';
import { FrameCursor } from './FrameCursor';
import type { MotionQuality } from './motionBlur';
import { frameBytes, maxLiveCursors, selectCursorEvictions } from './cursorPool';
import {
  drawTracks,
  forEachActiveMediaClip,
  forEachUpcomingMediaClip,
  invalidateResampling,
} from './compositor';
import { count, endFrame, endSpan, perfEnabled, record, span } from '../perf/probe';
import { syncLuts } from './colorPass';
import { SCOPE_SAMPLE_WIDTH } from './scopes';
import { hasScopeListeners, publishScopeFrame, scopeEpoch } from './scopeBus';
import { renderPreviewFrame, subscribeRenderPreview } from '../export/renderPreviewBus';
import { MIX_RELEASE_S, MixScheduler, audioMixDelta, outputLatencyS } from './audioMix';
import { TrackLevels, hasLevelListeners, publishLevels } from './meterBus';

/**
 * Register the faces a project's text clips ask for. Idempotent, so calling it
 * on every project change costs a map lookup once the face is warm.
 */
function ensureProjectFonts(project: Project): void {
  void loadFonts(
    project.tracks.flatMap((track) => track.clips.filter(isTextClip).map((clip) => clip.text.font)),
  );
}

/**
 * After the playhead stops, delay before the paused still is re-rendered at full
 * resolution (draft while scrubbing so weak machines stay responsive, sharp once
 * it settles). Matches Premiere's "Paused Resolution = Full".
 */
const PREVIEW_PAUSE_SETTLE_MS = 140;

/**
 * Motion blur is the one effect a machine may be unable to play. Past this
 * average gap between two pictures, for as many of them, playback goes on with
 * the frames as shot, and the blur is back as soon as it stops.
 */
const BLUR_LATE_GAP_MS = 80;
const BLUR_LATE_FRAMES = 8;

/**
 * Step of the paused render scale between the playback rung and full size.
 *
 * The paused still is composited at the size the monitor shows it, and that
 * size moves a pixel at a time while a panel is dragged or the camera zooms.
 * Following it exactly would reallocate the canvas and every scratch surface
 * behind it on each of those pixels; rounded UP to an eighth it is reallocated
 * at most a handful of times across the whole range, and is never smaller
 * than what is on screen.
 */
const PAUSED_SCALE_STEP = 1 / 8;

/**
 * Shortest gap between two scope updates while playing (20 Hz).
 *
 * Each update is a snapshot of the frame and an analysis of it in the scopes
 * worker. Twenty a second is well past what an eye can resolve on a waveform
 * and costs a fifth of what sixty would.
 */
const SCOPE_MIN_INTERVAL_MS = 1000 / 20;

/**
 * How far ahead of the playhead, in timeline ms, a clip's decoder is opened.
 *
 * A cursor created at the instant its clip becomes visible has nothing decoded
 * to draw: opening the file, configuring the decoder and seeking to the keyframe
 * before the clip's in point takes a couple of hundred milliseconds on a large
 * source, and until the first frame lands the clip paints nothing - so a
 * straight cut flashed the black backdrop at every boundary. A second of lead
 * covers that on a slow source without keeping more than one extra decoder open.
 */
const PREWARM_LEAD_MS = 1000;

/**
 * First and longest gap between two attempts at a frame a paused preview is
 * still waiting for.
 *
 * A paused preview draws once and then idles: the only thing that repaints it
 * for a video clip is a frame arriving. So a first decode that never lands -
 * a request lost with a worker that restarted under it, a decode that failed
 * before the cursor ever produced anything, a sink that resolved after the one
 * draw that asked - leaves the monitor black with nothing left to ask again,
 * until the user happens to move the playhead. Which is exactly what "reload,
 * black picture, press back-to-start, picture" was.
 *
 * The retry backs off to a request every two seconds and then keeps going: a
 * clip whose source genuinely has no frame at that time (trimmed past the end
 * of its media) costs one seek every two seconds while it is on screen, which
 * is nothing, and giving up entirely is what left the picture black for the
 * rest of the session.
 */
const FRAME_RETRY_MS = 250;
const FRAME_RETRY_MAX_MS = 2000;

/**
 * How many upcoming clips may hold a warm decoder at once.
 *
 * Two: the next cut on a single track, or the pair a stacked layout cuts to at
 * the same instant. Beyond that the lead window is only holding decoders for
 * boundaries the playhead will not reach for a while, and a warm cursor is
 * protected from eviction (opening a decoder and dropping it before its clip is
 * reached would be absurd) - so this bound and the pool's own are what keep the
 * live decoder count in hand. Whichever is tighter wins.
 */
const PREWARM_MAX_CLIPS = 2;

/**
 * How long before a loop's out point the decoder for its in point is opened.
 *
 * A wrap is a backward seek, and a seek costs the decode of every frame from
 * the preceding keyframe: measured at 300-400 ms on 1440p120 footage with the
 * two-second keyframe interval a screen recorder writes. Paid at the wrap, that
 * is the picture standing still while the audio has already started the new
 * pass. Paid before it, on a second decoder parked on the in point, it is
 * nothing anybody sees - so the lead only has to be longer than the seek it
 * hides, with room for a machine having a bad moment.
 */
const LOOP_PREROLL_LEAD_MS = 900;

/**
 * Where a backwards pass re-enters an armed loop: one frame inside the out
 * point, not on it.
 *
 * The out point is the instant the region stops covering, so a clip that ends
 * there is no longer on screen at it - wrapping onto it exactly would show the
 * backdrop for a tick before the first frame of the pass. Shared by the wrap
 * and by the decoder parked for it, so the parked frame IS the frame the wrap
 * asks for.
 */
function reverseLoopEntry(startMs: number, endMs: number): number {
  return Math.max(startMs, endMs - FRAME_MS);
}

/**
 * How still the playhead must be before a PAUSED preview parks a decoder for
 * the playback that has not been asked for yet.
 *
 * Pressing play pays the same seek: a paused cursor answers from random access
 * and the frames after it come from an iterator that does not exist yet. Parking
 * one while the preview idles turns that into an instant start.
 *
 * Longer than the full-resolution settle, deliberately. Every re-park is a
 * decoder opening and a keyframe-to-here decode, and a dragged playhead stops
 * for a moment at every value it crosses: waiting until the user has really
 * stopped is what keeps a scrub from opening a decoder per step.
 */
const PREROLL_SETTLE_MS = 400;

/**
 * How still the project must be before a mid-playback edit rebuilds the audio
 * schedule.
 *
 * A gesture is not one edit: dragging a clip along the timeline, trimming an
 * edge or sliding a fade writes the store on every pointermove, and every one
 * of those moves the audio. Restarting per move stopped a row of buffer
 * sources mid-sample sixty times a second - that is the buzz - and re-anchored
 * the transport thirty milliseconds into the future each time, which froze the
 * clock and left the picture wandering off the playhead.
 *
 * So the rebuild waits for the edits to stop. Until they do, the mix keeps
 * playing the schedule from before the gesture, which is what an NLE does with
 * a clip dragged under a running playhead: sound carries on, picture follows
 * the edit, and the two meet again at the drop.
 */
const MIX_SETTLE_MS = 120;

/**
 * How far ahead of the playhead audio is SCHEDULED, in timeline ms.
 *
 * Audio is decoded in segments (see `audioSegments.ts`), so playback is a row
 * of buffer sources handed to the context as the playhead approaches them
 * rather than one source per clip. The horizon has to be long enough that a
 * tick the browser skipped cannot leave a gap, and short enough that scheduling
 * an hour-long clip does not mean holding an hour of decoded audio.
 */
const AUDIO_SCHEDULE_HORIZON_MS = 20_000;

/**
 * Shortest gap between two scheduling passes.
 *
 * The pass walks every clip of the project, and re-running it is also how a
 * segment that finished decoding late gets picked up - so it wants to be
 * frequent, but not sixty times a second on a timeline with hundreds of clips.
 */
const AUDIO_SCHEDULE_INTERVAL_MS = 50;

/**
 * How far ahead of the playhead audio is DECODED, and how far behind is kept
 * warm.
 *
 * Further than the scheduling horizon, deliberately: a segment has to be
 * decoded before the window that plays it is scheduled, and a decode is a seek
 * plus 30 s of packets. The lead is scaled by the shuttle rate, so playing at
 * 4x asks for the audio four times sooner. The backward reach covers the small
 * step back a scrub makes constantly, which would otherwise re-decode.
 */
const AUDIO_PREFETCH_AHEAD_MS = 45_000;
const AUDIO_PREFETCH_BEHIND_MS = 5_000;

/** Shortest gap between two prefetch passes: it walks every clip too. */
const AUDIO_PREFETCH_INTERVAL_MS = 250;
/** Paused this long, the audio context is suspended; see `suspendIdleAudio`. */
const AUDIO_IDLE_SUSPEND_MS = 10_000;
/** How often the transport is advanced while the tab is hidden; see `onVisibility`. */
const HIDDEN_TICK_MS = 250;

interface TrackBus {
  /** Summing bus of the track's clips (post clip & track volume). */
  gain: GainNode;
  /** Tap for the header level meter. */
  analyser: AnalyserNode;
  data: Float32Array<ArrayBuffer>;
}


/**
 * Real-time preview: a rAF loop draws visible video frames on the canvas,
 * audio plays through a Web Audio graph. Entirely separate from the export pipeline.
 */
/**
 * The lanes of a nested composition, for the compositor's recursion. A
 * composition that has just been deleted answers null, and the comp clips still
 * pointing at it draw nothing for the one frame before the edit lands.
 */
function compLanes(state: EditorState, compId: string): Track[] | null {
  return findComp(state.project, compId)?.tracks ?? null;
}

export class PlaybackEngine {
  private ctx: CanvasRenderingContext2D;
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  /** Master gain last written to the node - NaN forces the first write through. */
  private lastMasterGain = NaN;
  private trackBuses = new Map<string, TrackBus>();
  private metersLive = false;
  /**
   * Live decode cursors by clip id, in least-recently-drawn order: a cursor is
   * re-inserted on every use, so the Map's own iteration order IS the LRU
   * ranking `trimCursors` ranks by. See cursorPool.ts for why it is bounded.
   */
  private cursors = new Map<string, FrameCursor>();
  /**
   * Decoders parked on a position playback is about to jump to - the in point
   * of an armed loop, or where a paused playhead sits - keyed by clip. Promoted
   * into `cursors` when the jump happens (see `promotePrerollsAt`), which is
   * what makes the jump show a picture immediately instead of after a seek.
   */
  private prerolls = new Map<string, { cursor: FrameCursor; timelineMs: number }>();
  /** Instant `prerolls` is parked on, so re-arming it every tick costs nothing. */
  private parkedAtMs = NaN;
  /**
   * Rasterized stills per image asset. `frame: null` marks a decode in flight
   * (or failed) so it is kicked once, not every frame; the File reference
   * detects a reconnected source (same id, new file) and re-rasterizes.
   */
  private stills = new Map<string, { file: File; frame: DrawableFrame | null }>();
  /**
   * The live audio schedule, or null while stopped. Owns every node it created,
   * so replacing it is one `stop()` and a fresh anchor.
   */
  private mix: MixScheduler | null = null;
  /**
   * `performance.now()` of the most recent edit that took the audio schedule
   * out of step with the project, or 0 when the two match. See MIX_SETTLE_MS.
   */
  private mixDirtyAt = 0;
  /** `performance.now()` of the last schedule extension and the last prefetch pass. */
  private lastExtendAt = 0;
  private lastPrefetchAt = 0;
  /** Set whenever the canvas must repaint (new frame, edit, seek). Idle frames skip drawing. */
  private videoDirty = true;
  private lastDrawnMs = -1;
  private raf = 0;
  private disposed = false;
  private unsubscribeFonts?: () => void;
  private unsubscribeRenderPreview?: () => void;

  /**
   * Project frame the last playing repaint drew, counted from the transport
   * anchor in the direction of travel. -1 right after a (re)start, so the first
   * pass always paints. See `playbackFrameTime`.
   */
  private playFrame = -1;

  /**
   * Layout width of the monitor canvas in CSS px, before the camera's zoom
   * (a CSS transform, which a ResizeObserver does not see). Kept by the
   * observer so the tick never has to ask the layout for it.
   */
  private cssWidth = 0;
  private resizeObserver: ResizeObserver | null = null;

  /** How clips with motion blur are rendered right now; null shows them as shot. */
  private blurQuality: MotionQuality | null = 'final';
  /** Whether the last paint held any motion blur, when, and how late such paints run. */
  private blurDrawn = false;
  private lastBlurAt = 0;
  private blurGapMs = 0;
  private blurFrames = 0;

  /** Render scale the last painted frame used - a rung change alone forces a repaint. */
  private lastRenderScale = 0;

  /**
   * The scope subscription the engine last repainted for (see `scopeEpoch`),
   * and the state of the snapshot in flight: `scopePending` while one is being
   * produced, `scopeStale` when the picture changed under it.
   */
  private lastScopeEpoch = 0;
  private scopePending = false;
  private scopeStale = false;
  /**
   * Fallback for a browser whose `createImageBitmap` cannot resize a canvas:
   * the scratch the frame is downscaled into first. Never allocated otherwise.
   */
  private scopeCanvas: OffscreenCanvas | null = null;
  private scopeCtx: OffscreenCanvasRenderingContext2D | null = null;
  private scopeNeedsScratch = false;
  /** performance.now() of the last frame-time change (drives the paused-still refine). */
  private lastFrameChangeAt = 0;

  private wasPlaying = false;
  private lastSeekVersion: number;
  private lastProject: Project;
  private anchorCtxTime = 0;
  private anchorMediaMs = 0;
  /**
   * Shuttle rate captured at the last (re)start - timeline advances at
   * ctx-time × rate. Negative while the transport runs backwards (J), which is
   * the one state where nothing is scheduled on the audio graph: see
   * `restartAt`.
   */
  private rate = 1;

  /**
   * Largest decoded frame seen so far, in bytes: what the cursor pool's memory
   * budget is measured against. A high-water mark rather than a per-frame
   * reading, so a moment when only a small clip is on screen does not briefly
   * raise the cap and admit cursors the next 4K clip cannot afford.
   */
  private largestFrameBytes = frameBytes(1920, 1080);

  /** `performance.now()` of the previous tick, for the `tickGap` measurement. */
  private lastTickAt = 0;

  /** `performance.now()` of the last scope publish, for the rate cap. */
  private lastScopeAt = 0;

  /** A video clip drew with no decoded frame this pass (see FRAME_RETRY_MS). */
  private awaitingFrame = false;
  /** `performance.now()` of the last retry, and how many have been made since the last frame. */
  private lastFrameRetryAt = 0;
  private frameRetries = 0;

  /** Reused buffer of prewarm candidates, so the per-frame array is not garbage. */
  private prewarmScratch: { clip: MediaClip; asset: MediaAsset }[] = [];
  /** When the transport last went idle, for `suspendIdleAudio`. 0 while playing. */
  private pausedSince = 0;
  /** Stand-in for rAF while the tab is hidden; see `onVisibility`. */
  private hiddenTimer: number | null = null;
  /** The composition the last tick rendered, to notice a navigation. */
  private lastCompId: string | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    // Opaque: every draw starts by filling the frame, so the browser never has
    // to blend this canvas with what is behind it.
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    // High-quality resampling: scaled frames (crop/zoom/fit) look far cleaner
    // than the default 'low' bilinear pass.
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    const state = useStore.getState();
    this.lastSeekVersion = state.seekVersion;
    this.lastProject = state.project;
    // The engine can be created AFTER a session is restored, in which case the
    // project reference never changes and the tick below would not kick this.
    ensureProjectFonts(state.project);
    // A paused preview draws once and then idles, so a face arriving after that
    // frame would stay invisible until the next edit.
    this.unsubscribeFonts = onFontLoaded(() => {
      this.videoDirty = true;
    });
    // A render owns the monitor while it runs (see `draw`). Nothing about the
    // project or the playhead changes as it advances, so a fresh snapshot is
    // the only thing that can ask for the repaint that shows it - and the same
    // signal is what repaints the real frame once the render lets go.
    this.unsubscribeRenderPreview = subscribeRenderPreview(() => {
      this.videoDirty = true;
    });
    // One layout read here, so the very first paused frame is already sized
    // for the panel; the observer keeps it current from then on.
    this.cssWidth = canvas.clientWidth;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        const width = entries[entries.length - 1]?.contentRect.width;
        // No dirty flag needed: a width that moves the paused scale changes
        // `renderScale`, and the tick repaints on that alone.
        if (width !== undefined) this.cssWidth = width;
      });
      this.resizeObserver.observe(canvas);
    }
    this.raf = requestAnimationFrame(this.tick);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.onVisibility();
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribeFonts?.();
    this.unsubscribeRenderPreview?.();
    cancelAnimationFrame(this.raf);
    this.resizeObserver?.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.hiddenTimer !== null) window.clearInterval(this.hiddenTimer);
    this.audioCtx?.removeEventListener('statechange', this.onAudioState);
    // No fade: the context is closed a few lines down, before a ramp could run.
    this.stopAudio(true);
    for (const cursor of this.cursors.values()) cursor.dispose();
    this.cursors.clear();
    this.dropPrerolls();
    this.trackBuses.clear();
    if (this.metersLive) publishLevels({});
    void this.audioCtx?.close();
  }

  /** Per-track summing bus + analyser tap, created lazily, pruned with the project. */
  private busFor(trackId: string): TrackBus {
    let bus = this.trackBuses.get(trackId);
    if (!bus) {
      const gain = this.audioCtx!.createGain();
      gain.connect(this.masterGain!);
      const analyser = this.audioCtx!.createAnalyser();
      analyser.fftSize = 1024;
      gain.connect(analyser);
      bus = { gain, analyser, data: new Float32Array(analyser.fftSize) };
      this.trackBuses.set(trackId, bus);
    }
    return bus;
  }

  private ensureAudio(): void {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext({ latencyHint: 'interactive' });
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.connect(this.audioCtx.destination);
      this.audioCtx.addEventListener('statechange', this.onAudioState);
    }
    // Anything but running: Safari parks a context in 'interrupted' (a call, a
    // trip to the background) and that is not 'suspended', so testing for the
    // one state left the transport playing against a clock that never moved.
    if (this.audioCtx.state !== 'running') void this.audioCtx.resume().catch(() => undefined);
  }

  /**
   * The context stopped rendering under a running transport.
   *
   * `currentTime` is the playback clock, so a context that leaves 'running'
   * freezes the playhead with `playing` still true and nothing to notice. Ask
   * for it back; if the browser refuses (no user gesture left to spend), stop
   * the transport so the button on screen tells the truth.
   */
  private onAudioState = (): void => {
    const ctx = this.audioCtx;
    if (!ctx || this.disposed || !this.wasPlaying) return;
    if (ctx.state === 'running' || ctx.state === 'closed') return;
    void ctx.resume().catch(() => {
      if (!this.disposed && this.wasPlaying) useStore.getState().setPlaying(false);
    });
  };

  /**
   * Let the audio device go once the transport has been idle for a while.
   *
   * A running context keeps the output device open and its render thread
   * waking up several hundred times a second, playing silence: battery on a
   * laptop, a Bluetooth link held open, the "this tab is playing audio" device
   * claim on a phone. `ensureAudio` resumes it on the next play, which is the
   * same path the very first play of a session already takes.
   */
  private suspendIdleAudio(now: number): void {
    const ctx = this.audioCtx;
    if (!ctx) return;
    if (this.wasPlaying) {
      this.pausedSince = 0;
      return;
    }
    if (this.pausedSince === 0) this.pausedSince = now;
    else if (now - this.pausedSince > AUDIO_IDLE_SUSPEND_MS && ctx.state === 'running') {
      void ctx.suspend().catch(() => undefined);
    }
  }

  /**
   * Push the master monitoring level onto the master bus. Listening level only:
   * it sits after the meter taps, so the track meters keep showing the mix as it
   * will be exported, and the export path never sees it at all.
   */
  private applyMasterVolume(state: EditorState): void {
    if (!this.audioCtx || !this.masterGain) return;
    const target = state.previewMuted ? 0 : state.previewVolume;
    if (target === this.lastMasterGain) return;
    this.lastMasterGain = target;
    // Short ramp instead of a step: an instant gain jump clicks.
    this.masterGain.gain.setTargetAtTime(target, this.audioCtx.currentTime, 0.01);
  }

  /** (Re)start audio playback from a given timeline position. */
  private restartAt(state: EditorState, fromMs: number): void {
    // Cleared even when there is no context yet: the schedule this rebuild was
    // asked for cannot exist either, so nothing is left owing.
    this.mixDirtyAt = 0;
    if (!this.audioCtx || !this.masterGain) return;
    this.mix?.stop();

    const startCtx = this.audioCtx.currentTime + 0.03;
    this.anchorCtxTime = startCtx;
    this.anchorMediaMs = fromMs;
    this.rate = state.playbackRate;
    // The frame grid is counted from the anchor, so a new anchor is a new grid.
    this.playFrame = -1;
    this.mix = null;
    // Backwards: the picture runs, the sound does not. A buffer source plays
    // one way only, so reversed audio means reversed COPIES of every decoded
    // segment, scheduled back to front with their envelopes mirrored - a piece
    // of engine of its own, and one whose output at anything but -1x is noise.
    // The transport still moves, which is what J is for; silence is the honest
    // answer until that engine exists. The context clock goes on running, so it
    // stays the timebase either way.
    if (this.rate > 0) {
      this.mix = new MixScheduler(
        this.audioCtx,
        (trackId) => this.busFor(trackId).gain,
        peekAudioRange,
        fromMs,
        startCtx,
        this.rate,
        // Faded out when it is replaced or stopped, and over well before the
        // 30 ms lead the next schedule is anchored with.
        MIX_RELEASE_S,
      );
    }
    // Zeroed so the first extension of the new schedule is never rate-limited.
    this.lastExtendAt = 0;
    // Ask for the audio around the new position before scheduling: a seek into
    // a cold region has nothing decoded, and the first window would otherwise
    // schedule silence and wait for the next tick to notice.
    this.prefetchAudio(state, fromMs, true);
    this.extendAudio(state, fromMs);
  }

  /**
   * Push the schedule forward, and pick up segments that have arrived since.
   *
   * Called every tick while playing. `extend` is idempotent per (clip,
   * segment), so re-scheduling the same window costs a walk of the project and
   * a few set lookups - and re-walking it is exactly what makes a segment that
   * finished decoding late audible without restarting anything.
   */
  private extendAudio(state: EditorState, tMs: number): void {
    if (!this.mix) return;
    const now = performance.now();
    if (now - this.lastExtendAt < AUDIO_SCHEDULE_INTERVAL_MS) return;
    this.lastExtendAt = now;
    // The window always starts at the playhead rather than at the last edge:
    // a segment that landed late belongs to a window already passed, and only
    // a window that still contains it can catch it.
    this.mix.extend(state.project, tMs, tMs + AUDIO_SCHEDULE_HORIZON_MS, state.activeCompId);
  }

  /**
   * Decode the audio the playhead is about to reach.
   *
   * Nothing else does: the mix only ever reads what is already decoded, so this
   * is the entire reason there is sound past the first segment. The lead has to
   * cover a decode (a seek plus 30 s of packets) at playback speed, and the
   * cache's own budget is what stops it from running away on a long timeline.
   *
   * Rate-limited rather than run per frame - it walks every clip - and run
   * while paused too, so pressing play does not start with a decode.
   */
  private prefetchAudio(state: EditorState, tMs: number, force = false): void {
    const now = performance.now();
    if (!force && now - this.lastPrefetchAt < AUDIO_PREFETCH_INTERVAL_MS) return;
    this.lastPrefetchAt = now;

    // The lead is spent on the side the playhead is heading for: running
    // backwards, what is "ahead" is behind. Nothing is scheduled in reverse,
    // but the decoded audio is what makes the K that stops there instant.
    const speed = this.wasPlaying ? Math.abs(this.rate) : 1;
    const lead = AUDIO_PREFETCH_AHEAD_MS * speed;
    const backwards = this.wasPlaying && this.rate < 0;
    const from = Math.max(0, tMs - (backwards ? lead : AUDIO_PREFETCH_BEHIND_MS));
    const until = tMs + (backwards ? AUDIO_PREFETCH_BEHIND_MS : lead);
    this.prefetchTracks(state, tracksOf(state.project, state.activeCompId), from, until, 0);
  }

  /**
   * One stack of lanes prefetched, recursing through the comp clips on it.
   *
   * The window is mapped into each composition's own time as it goes down, so a
   * precomp running at half speed prefetches half as much source per second of
   * parent time - which is exactly how much of it will be played.
   */
  private prefetchTracks(
    state: EditorState,
    tracks: Track[],
    from: number,
    until: number,
    depth: number,
  ): void {
    if (depth > 8) return;
    const delegated = delegatedLinkIds(tracks);
    for (const track of tracks) {
      if (!isTrackAudible(track, tracks)) continue;
      for (const clip of track.clips) {
        if (clip.volume <= 0) continue;
        // A ramped clip is silent (see audioMix), so decoding its audio would
        // fill the cache with sound nothing will ever schedule.
        if (hasVelocity(clip)) continue;
        const clipEnd = clipEndMs(clip);
        if (clipEnd <= from || clip.timelineStartMs >= until) continue;
        if (isCompClip(clip)) {
          const comp = findComp(state.project, clip.compId);
          if (!comp) continue;
          this.prefetchTracks(
            state,
            comp.tracks,
            compTimeAt(clip, Math.max(from, clip.timelineStartMs)),
            compTimeAt(clip, Math.min(until, clipEnd)),
            depth + 1,
          );
          continue;
        }
        // A linked video clip delegates its sound to its audio partners and is
        // never scheduled (see audioMix): decoding its primary track here would
        // hold the same audio twice.
        if (track.kind === 'video' && clip.linkId && delegated.has(clip.linkId)) continue;
        const asset = state.assets[clip.assetId];
        if (!asset?.hasAudio) continue;
        const windowFrom = Math.max(from, clip.timelineStartMs);
        const windowTo = Math.min(until, clipEnd);
        // Through `timelineToSourceMs` rather than a multiplication, so a clip
        // carrying a velocity ramp prefetches the source range it will actually
        // read: at a slow point the window covers far less source than the flat
        // rate would suggest, and at a fast one, far more.
        prefetchAudioRange(
          asset,
          clip.audioTrackIndex,
          timelineToSourceMs(clip, windowFrom),
          Math.min(clip.sourceOutMs, timelineToSourceMs(clip, windowTo)),
        );
      }
    }
  }

  private stopAudio(immediate = false): void {
    this.mix?.stop(immediate);
    this.mix = null;
  }

  /**
   * The scale a settled, paused frame is composited at: full output size, or
   * as much of it as the monitor can actually show.
   *
   * "Paused resolution = full" used to mean the export's size whatever the
   * panel's: a 1920x1080 composite, with every scratch canvas behind it at
   * that size too, for a picture drawn a few hundred CSS pixels wide. What is
   * on screen is the canvas's layout width times the device pixel ratio times
   * the camera zoom, and a backing store larger than that is resolution the
   * browser throws away when it scales the canvas down. Never below the
   * playback rung, so pausing can only ever sharpen the picture; and zooming
   * in, a larger panel or a denser screen raise it again, up to full size,
   * through the repaint a changed `renderScale` already forces.
   */
  private pausedScale(state: EditorState, rung: number): number {
    if (rung >= 1) return 1;
    const outputWidth = outputDimensions(state.project.aspectRatio).width;
    const shown = this.cssWidth * (window.devicePixelRatio || 1) * state.previewView.zoom;
    // The epsilon keeps a width that lands exactly on a step from being pushed
    // to the next one by the division's rounding.
    const steps = Math.ceil(shown / outputWidth / PAUSED_SCALE_STEP - 1e-6);
    const needed = steps * PAUSED_SCALE_STEP;
    // A canvas that is not laid out (width 0) or a nonsense reading falls back
    // to the rung: there is nothing on screen to be sharp for.
    return Math.min(1, Math.max(rung, Number.isFinite(needed) ? needed : rung));
  }

  private playbackTimeMs(state: EditorState): number {
    if (this.wasPlaying && this.audioCtx) {
      // `currentTime` is what the context has rendered, not what has reached the
      // speakers: on Bluetooth the two are a few hundred ms apart, and a picture
      // timed off the first runs ahead of the sound by exactly that much. The
      // clamp still holds the playhead on the anchor until the sound arrives.
      const heardAt = this.audioCtx.currentTime - outputLatencyS(this.audioCtx);
      return this.anchorMediaMs + Math.max(0, heardAt - this.anchorCtxTime) * 1000 * this.rate;
    }
    return state.currentTimeMs;
  }

  /**
   * One turn of the loop, and the promise that there will be another.
   *
   * Only `draw` used to be guarded, with the re-arm as the last statement of
   * the body: a throw anywhere else - scheduling audio for a clip with a
   * non-finite value in it, say - skipped it, and the preview stayed frozen
   * until a reload. The re-arm now happens whatever the body did.
   *
   * Cancelled before it is requested because the loop has a second caller while
   * the tab is hidden (see `onVisibility`), and two of them must not leave two
   * rAF chains running once it is visible again.
   */
  /**
   * The instant a PLAYING preview composites for transport time `tMs`: the
   * project frame the transport has reached, not the tick's own timestamp.
   *
   * The loop runs at the display's refresh rate and the project at
   * `PROJECT_FPS`. On a 120 or 144 Hz panel every tick used to be a new time,
   * so every tick paid a full composite, a grade upload and a worker request
   * per visible clip for an in-between frame the export will never contain.
   * Snapped to the frame grid, the ticks between two project frames find the
   * time unchanged and skip the repaint.
   *
   * The grid is counted from the transport anchor, in the direction of travel,
   * so it works the same backwards, and the first frame of a playback is the
   * very frame the paused preview was showing.
   *
   * A plain floor would stutter where the two rates match: on a 60 Hz display
   * a tick lands about one frame after the previous one, and the audio clock
   * it reads advances in steps of its own, so the floor repeats one frame and
   * skips the next whenever the phase sits near a boundary. Hence the half
   * frame of hysteresis: a tick that has not reached a new frame still steps
   * to the next one once it is at least halfway there. The picture can lead
   * the transport by half a frame at most (8 ms), and the long-run rate can
   * never exceed the project's. `limitMs` is the edge the transport stops or
   * wraps at, which that half frame of lead must not cross: the frame past a
   * loop's out point may belong to another clip.
   */
  private playbackFrameTime(tMs: number, limitMs: number): number {
    const dir = this.rate < 0 ? -1 : 1;
    const elapsed = Math.max(0, ((tMs - this.anchorMediaMs) * dir) / FRAME_MS);
    let frame = Math.floor(elapsed);
    if (frame <= this.playFrame) {
      const next = this.playFrame + 1;
      const nextMs = this.anchorMediaMs + dir * next * FRAME_MS;
      const inside = dir > 0 ? nextMs < limitMs : nextMs > limitMs;
      frame = elapsed + 0.5 >= next && inside ? next : this.playFrame;
    }
    this.playFrame = frame;
    return this.anchorMediaMs + dir * frame * FRAME_MS;
  }

  private tick = (): void => {
    if (this.disposed) return;
    try {
      this.step();
    } catch (err) {
      console.warn('[preview] tick failed:', err);
    } finally {
      if (!this.disposed) {
        cancelAnimationFrame(this.raf);
        this.raf = requestAnimationFrame(this.tick);
      }
    }
  };

  /**
   * Keep the transport moving while the tab is hidden.
   *
   * rAF stops in a background tab, and the transport lives in the tick: the
   * next window of audio is scheduled there, the loop wraps there, the end of
   * the timeline stops playback there. Hidden, the sound ran out its scheduled
   * twenty seconds and fell silent while the clock kept going, straight past a
   * loop's out point. A timer is throttled to about one call a second in the
   * background, which is plenty against a horizon that long.
   */
  private onVisibility = (): void => {
    if (this.hiddenTimer !== null) {
      window.clearInterval(this.hiddenTimer);
      this.hiddenTimer = null;
    }
    if (this.disposed || document.visibilityState !== 'hidden') return;
    this.hiddenTimer = window.setInterval(() => {
      if (this.wasPlaying || useStore.getState().playing) this.tick();
    }, HIDDEN_TICK_MS);
  };

  private step(): void {
    const frameStarted = span();
    const state = useStore.getState();

    if (state.seekVersion !== this.lastSeekVersion) {
      this.lastSeekVersion = state.seekVersion;
      // Parked where the playhead no longer is, and a promotion would show that
      // stale frame for a moment. Re-parked once the new position settles.
      this.dropPrerolls();
      if (this.wasPlaying) this.restartAt(state, state.currentTimeMs);
    }

    if (state.playing && !this.wasPlaying) {
      this.ensureAudio();
      this.wasPlaying = true;
      // The decoder parked while the preview idled is already sitting on this
      // frame, with the ones after it queued behind: taking it over here is what
      // makes the first frame of a playback appear at once.
      this.promotePrerollsAt(state.currentTimeMs);
      this.restartAt(state, state.currentTimeMs);
    } else if (!state.playing && this.wasPlaying) {
      this.wasPlaying = false;
      this.stopAudio();
    }

    // After ensureAudio, so the very first scheduled sources (which start at
    // currentTime + 30 ms) already play at the user's monitoring level.
    this.applyMasterVolume(state);

    // Shuttle rate changed mid-playback (J/L): re-anchor with the old rate, reschedule with the new.
    if (this.wasPlaying && state.playbackRate !== this.rate) {
      this.restartAt(state, this.playbackTimeMs(state));
    }

    // Stepping into (or out of) a composition swaps the whole timeline under
    // the engine: what is decoded, what is scheduled and what is on screen all
    // belong to the one being left.
    if (state.activeCompId !== this.lastCompId) {
      this.lastCompId = state.activeCompId;
      this.videoDirty = true;
      this.stopAudio();
      this.dropPrerolls();
      this.parkedAtMs = NaN;
    }

    if (state.project !== this.lastProject) {
      const previous = this.lastProject;
      this.lastProject = state.project;
      this.videoDirty = true;
      this.pruneCursors(state.project);
      ensureProjectFonts(state.project);
      // Only an edit that changes the schedule is worth tearing the graph
      // down for: a transform drag fires updateClip on every pointermove, and
      // rescheduling there stutters the audio for nothing. A fader move is
      // followed on the graph that is playing - a ramp, not a rebuild - which
      // is what keeps a volume drag under a running playhead from clicking.
      if (this.wasPlaying) {
        const delta = audioMixDelta(previous, state.project);
        if (delta === 'structure') {
          // Coalesced rather than acted on here, and pushed back by every
          // further edit so a gesture rebuilds once, at its end, not on a
          // timer running underneath it. See MIX_SETTLE_MS.
          this.mixDirtyAt = performance.now();
        } else if (delta === 'volumes') {
          this.mix?.applyVolumes(state.project, state.activeCompId);
        }
      }
    }

    // The edits have stopped: put the schedule back in step with the project.
    if (this.mixDirtyAt !== 0 && performance.now() - this.mixDirtyAt >= MIX_SETTLE_MS) {
      if (this.wasPlaying) this.restartAt(state, this.playbackTimeMs(state));
      else this.mixDirtyAt = 0;
    }

    let t = state.currentTimeMs;
    // Where the transport stops or wraps in its direction of travel, for the
    // frame snapping below.
    let travelLimitMs = 0;
    if (this.wasPlaying) {
      t = this.playbackTimeMs(state);
      const duration = compDurationMs(state.project, state.activeCompId);
      const loop = state.loopEnabled ? state.loopRegion : null;
      const loopEnd = loop ? Math.min(loop.endMs, duration) : 0;
      // A wrap is the same edit in both directions: leave by one edge of the
      // region, come back in at the other. Null while the region is not armed,
      // or not left yet.
      let wrapTo: number | null = null;
      if (loop && loopEnd > loop.startMs && (this.rate > 0 ? t >= loopEnd : t <= loop.startMs)) {
        wrapTo = this.rate > 0 ? loop.startMs : reverseLoopEntry(loop.startMs, loopEnd);
      }
      if (wrapTo !== null) {
        t = wrapTo;
        this.promotePrerollsAt(t);
        this.restartAt(state, t);
      } else if (this.rate > 0 ? t >= duration : t <= 0) {
        // Each direction has its own end of the timeline to stop against.
        t = this.rate > 0 ? duration : 0;
        this.wasPlaying = false;
        this.stopAudio();
        state.setPlaying(false);
      }
      state.setCurrentTimeFromEngine(t);
      const armed = loop && loopEnd > loop.startMs ? loop : null;
      travelLimitMs = this.rate > 0 ? (armed ? loopEnd : duration) : (armed?.startMs ?? 0);
    }

    // Audio is scheduled one window at a time and decoded a window ahead of
    // that, so both have to be pushed forward as the playhead moves. Paused,
    // only the prefetch runs - which is what makes pressing play instant
    // instead of starting with a decode.
    if (this.wasPlaying) this.extendAudio(state, t);
    this.prefetchAudio(state, t);

    // Trim preview: while an edge is being dragged, the picture shows the frame
    // at that edge instead of the playhead's. Applied after the playback branch
    // so the transport clock (and `setCurrentTimeFromEngine`) stays untouched -
    // only what gets composited changes.
    // The playhead above keeps the continuous time, so it glides at the
    // display's rate; only the picture is snapped to the project's frames, and
    // only while the transport runs. Paused, scrubbing or showing a trim edge,
    // the frame asked for is exactly the one drawn.
    if (state.previewOverrideMs !== null) t = state.previewOverrideMs;
    else if (this.wasPlaying && this.audioCtx) t = this.playbackFrameTime(t, travelLimitMs);

    // Preview resolution: composite at the chosen rung while playing. A rung
    // that still can't keep up is absorbed by frame dropping (audio is the
    // clock), so the picture never changes sharpness mid-playback. The paused
    // still refines to full resolution once the playhead settles (draft while
    // scrubbing, sharp when it stops) - the Premiere "Paused Resolution = Full",
    // with "full" capped at what the monitor can show (see `pausedScale`).
    // The scopes panel just opened (or was hidden): a paused preview draws once
    // and then idles, so force one repaint on the transition so the scope
    // populates immediately from the current still instead of staying empty.
    // Tracked per subscription rather than as "is anyone listening": a panel
    // that remounts between two ticks is a new, empty canvas all the same.
    const epoch = scopeEpoch();
    if (epoch !== this.lastScopeEpoch) {
      this.lastScopeEpoch = epoch;
      if (hasScopeListeners()) this.videoDirty = true;
    }

    const rung = PREVIEW_RESOLUTION_SCALE[state.previewResolution];
    const now = performance.now();
    const renderScale =
      !this.wasPlaying && now - this.lastFrameChangeAt > PREVIEW_PAUSE_SETTLE_MS
        ? this.pausedScale(state, rung)
        : rung;

    this.schedulePrerolls(state, t, now);
    const blurQuality = this.pickBlurQuality(now);

    // Still waiting on the first frame of a clip that is on screen: ask again.
    // Paused, nothing else will - the request that would have brought the
    // picture back is the one the repaint itself issues.
    const retryWait = Math.min(
      FRAME_RETRY_MAX_MS,
      FRAME_RETRY_MS * 2 ** Math.min(this.frameRetries, 8),
    );
    if (!this.wasPlaying && this.awaitingFrame && now - this.lastFrameRetryAt > retryWait) {
      this.lastFrameRetryAt = now;
      this.frameRetries++;
      this.videoDirty = true;
    }

    // Repaint on a new frame, an edit, OR a resolution change (same frame, new rung).
    if (this.videoDirty || t !== this.lastDrawnMs || renderScale !== this.lastRenderScale ||
      (this.blurDrawn && blurQuality !== this.blurQuality)) {
      if (perfEnabled() && this.wasPlaying && this.lastDrawnMs >= 0) {
        // Audio is the clock, so a frame the renderer could not keep up with is
        // simply never drawn. Counting the frames the timeline skipped over is
        // the only way that shows up as a number instead of as "it feels rough".
        // Absolute, so a reverse pass counts its skipped frames too.
        const skipped = Math.round(Math.abs(t - this.lastDrawnMs) / FRAME_MS) - 1;
        if (skipped > 0) count('droppedFrames', skipped);
      }
      if (t !== this.lastDrawnMs) {
        this.lastFrameChangeAt = now;
        // A new frame time is a new decode to wait for: the previous one's
        // budget of retries says nothing about this one.
        this.frameRetries = 0;
      }
      this.videoDirty = false;
      this.lastDrawnMs = t;
      this.lastRenderScale = renderScale;
      this.blurQuality = blurQuality;
      this.blurDrawn = false;
      // A single bad frame must never kill the preview loop.
      const drawStarted = span();
      try {
        this.draw(state, t, renderScale);
      } catch (err) {
        console.warn('[preview] draw failed, frame dropped:', err);
      }
      endSpan('draw', drawStarted);
    }
    this.publishMeters();
    this.suspendIdleAudio(now);
    endSpan('frame', frameStarted);
    // The gap between two ticks, which is the only number that includes what
    // this loop does NOT control: React reconciliation, garbage collection, the
    // browser's own compositing. `frame` says what the engine spends; `tickGap`
    // says what the user actually gets.
    if (frameStarted !== -1) {
      if (this.lastTickAt > 0) record('tickGap', frameStarted - this.lastTickAt);
      this.lastTickAt = frameStarted;
    }
    endFrame();
  }

  private draw(state: EditorState, tMs: number, scale: number): void {
    // A render in flight owns the picture. Showing the frame being encoded is
    // the only thing on screen that says what an export is actually doing, and
    // compositing the playhead's own frame underneath it would be work nobody
    // ever sees - so this returns before any decoding is asked for.
    const rendering = renderPreviewFrame();
    if (rendering) {
      this.drawRenderPreview(rendering.bitmap);
      return;
    }

    // Hand the colour pass the project's current LUT set before any clip grades.
    // Reference-equal when nothing changed, so this is a cheap per-frame guard.
    syncLuts(state.project.luts);
    const { width, height } = outputDimensions(state.project.aspectRatio);
    // Composite at a fraction of the export size - cheaper, and the browser
    // upscales the backing store to fill the monitor.
    const w = Math.max(2, Math.round(width * scale));
    const h = Math.max(2, Math.round(height * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      // Resizing the backing store resets all context state, including the
      // resampling mode the compositor caches per context.
      invalidateResampling(this.ctx);
    }

    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, w, h);

    // Clips that hold a cursor this frame - either drawn, or warming up for a
    // cut that is about to happen. Never eviction candidates, however long ago
    // the last one was created (see trimCursors). Nested compositions feed it
    // too: the pool is flat, so a clip two precomps deep is kept alive by
    // exactly the same bookkeeping as one on the timeline in front of the user.
    const liveClipIds = new Set<string>();
    // Re-measured every pass: a clip that has no decoded frame yet is what
    // keeps the retry above alive, and it must stop the moment one lands.
    this.awaitingFrame = false;
    drawTracks(this.ctx, tracksOf(state.project, state.activeCompId), tMs, w, h, {
      compTracks: (compId) => compLanes(state, compId),
      sample: (clip, atMs, _instance, rate) =>
        this.sampleFor(state, clip, atMs, liveClipIds, rate),
      pixelScale: w / width,
    });

    this.prewarmUpcoming(state, tMs, liveClipIds);
    this.trimCursors(liveClipIds);

    if (hasScopeListeners()) {
      const started = span();
      this.publishScope();
      endSpan('scopes', started);
    }
  }

  /**
   * The decoded picture for one media clip, and the decode bookkeeping that goes
   * with asking for it: the cursor is created or promoted to the young end of
   * the pool, the clip is marked live so it survives eviction, and the frame's
   * real size feeds the pool's memory budget.
   *
   * Handed to the compositor as a callback so the SAME routine draws the
   * timeline and every composition nested inside it - the frames just come from
   * here whatever depth asked for them.
   */
  private sampleFor(
    state: EditorState,
    clip: Clip,
    tMs: number,
    live: Set<string>,
    rate: number,
  ): DrawableFrame | null {
    if (clip.kind !== 'media') return null;
    const asset = state.assets[clip.assetId];
    if (!asset) return null;
    if (asset.kind === 'image') return this.ensureStill(asset);
    let cursor = this.cursors.get(clip.id);
    if (!cursor) {
      cursor = new FrameCursor(asset, () => {
        this.videoDirty = true;
        this.frameRetries = 0;
      });
    } else {
      // Delete before re-inserting: a Map keeps insertion order, so this is
      // what moves the clip to the young end of the ranking.
      this.cursors.delete(clip.id);
    }
    this.cursors.set(clip.id, cursor);
    live.add(clip.id);
    const shutter = clipShutter(clip, tMs, timelineFps(state.project, state.assets), rate);
    if (shutter) this.blurDrawn = true;
    cursor.request(
      timelineToSourceMs(clip, tMs) / 1000,
      // Sequential decoding is a reader walking forward. Backwards, every frame
      // is behind the last one it produced, which the worker answers by
      // restarting its iterator: asking for a seek outright is the same work
      // without the iterator churn.
      this.wasPlaying && this.rate > 0,
      shouldBlendFrames(clip, tMs),
      shutter,
    );
    const sample = cursor.sampleAt(this.blurQuality);
    if (!sample) {
      this.awaitingFrame = true;
      return null;
    }
    // What the pool's memory cap is actually measured against. Taken from the
    // decoded frame rather than from the asset's declared size, so a source that
    // decodes to something unexpected is still budgeted for what it really costs.
    this.largestFrameBytes = Math.max(
      this.largestFrameBytes,
      frameBytes(sample.displayWidth, sample.displayHeight),
    );
    return sample;
  }

  /**
   * Draft while the picture is moving, the export's own rendering once it rests,
   * and no blur at all for the rest of a playback this machine cannot keep up.
   */
  private pickBlurQuality(now: number): MotionQuality | null {
    if (!this.wasPlaying) {
      this.blurFrames = 0;
      this.blurGapMs = 0;
      return now - this.lastFrameChangeAt > PREVIEW_PAUSE_SETTLE_MS ? 'final' : 'draft';
    }
    if (this.blurQuality === null) return null;
    if (this.blurDrawn) {
      const gap = now - this.lastBlurAt;
      this.blurFrames++;
      // The first gaps hold the seek and the shader compilation, not the cost.
      if (this.blurFrames > 3) this.blurGapMs += (Math.min(gap, 500) - this.blurGapMs) / 6;
      if (this.blurFrames > BLUR_LATE_FRAMES && this.blurGapMs > BLUR_LATE_GAP_MS) return null;
    }
    this.lastBlurAt = now;
    return 'draft';
  }

  /**
   * Paint the snapshot the export worker sent.
   *
   * The bitmap was downscaled from the output frame, so it already carries the
   * project's aspect ratio: the backing store simply takes its size and the
   * browser scales it to the monitor, exactly as it does for the reduced rungs
   * a playing preview composites at.
   */
  private drawRenderPreview(bitmap: ImageBitmap): void {
    const w = bitmap.width;
    const h = bitmap.height;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      // Resizing the backing store resets context state, resampling included.
      invalidateResampling(this.ctx);
    }
    this.ctx.drawImage(bitmap, 0, 0, w, h);
  }

  /**
   * The rasterized bitmap of an image asset, kicking the decode on first use.
   * `frame: null` marks one in flight (or failed) so it is asked for once, not
   * every frame.
   */
  private ensureStill(asset: MediaAsset): DrawableFrame | null {
    let entry = this.stills.get(asset.id);
    if (!entry || entry.file !== asset.file) {
      const fresh = { file: asset.file, frame: null as DrawableFrame | null };
      this.stills.set(asset.id, fresh);
      entry = fresh;
      void getStillFrame(asset).then((still) => {
        if (still && this.stills.get(asset.id) === fresh) {
          fresh.frame = still;
          this.videoDirty = true;
        }
      });
    }
    return entry.frame;
  }

  /**
   * Open the decoders of the clips the playhead is about to reach, so a cut
   * shows the incoming clip's first frame instead of the black backdrop while a
   * cold cursor demuxes and seeks.
   *
   * Playback only: paused, the playhead is not heading anywhere, and holding a
   * decoder open for a clip that may never be reached is pure cost. The warmed
   * clips join `live` so the pool cannot evict the decoder it just opened, which
   * is also why they are capped by whatever room the pool has left: a protected
   * set larger than the pool's own budget is a budget that no longer holds.
   */
  private prewarmUpcoming(state: EditorState, tMs: number, live: Set<string>): void {
    if (!this.wasPlaying) return;
    // Running backwards, the clips the playhead is about to reach are the ones
    // BEHIND it, and every frame it asks for is a seek anyway (see the request
    // in `draw`): a decoder parked on the head of a clip that will be entered
    // from its tail warms the wrong frame. Nothing is warmed in reverse.
    if (this.rate < 0) return;
    // `live` holds the clips drawn this frame - what is on screen always comes
    // first, so a stack deep enough to fill the pool simply gets no prewarm.
    const room = Math.min(PREWARM_MAX_CLIPS, this.cursorCap() - live.size);
    if (room <= 0) return;
    // Shuttling covers the same lead in less wall-clock time, so the window has
    // to grow with the rate to keep buying the same head start.
    const lead = PREWARM_LEAD_MS * Math.max(1, this.rate);
    const candidates = this.prewarmScratch;
    candidates.length = 0;
    // Into nested compositions too: a cut inside a precomp is a cut the picture
    // will show, and a decoder that has not been opened for it is the same black
    // flash it would be on the timeline in front of the user.
    forEachUpcomingMediaClip(
      tracksOf(state.project, state.activeCompId),
      tMs,
      lead,
      (compId) => compLanes(state, compId),
      (clip) => {
        const asset = state.assets[clip.assetId];
        if (!asset) return;
        // A still costs a bitmap in a per-asset cache, not a decoder: no cap
        // needed, and warming it is what keeps a photo from cutting in black.
        if (asset.kind === 'image') this.ensureStill(asset);
        else candidates.push({ clip: clip as MediaClip, asset });
      },
    );
    // The nearest cuts win the room there is: a fast-cut sequence can hold a
    // dozen clips in the lead window, and the ones after the next are not what
    // the next boundary needs decoded.
    if (candidates.length > room) {
      candidates.sort((a, b) => a.clip.timelineStartMs - b.clip.timelineStartMs);
      candidates.length = room;
    }
    for (const { clip, asset } of candidates) {
      live.add(clip.id);
      let cursor = this.cursors.get(clip.id);
      if (!cursor) {
        cursor = new FrameCursor(asset, () => {
          this.videoDirty = true;
          this.frameRetries = 0;
        });
        // Inserted without the delete/re-insert the drawn clips do: a warming
        // cursor is the youngest entry once, and `live` keeps it safe after.
        this.cursors.set(clip.id, cursor);
      }
      cursor.prewarm(
        timelineToSourceMs(clip, clip.timelineStartMs) / 1000,
        clipShutter(clip, clip.timelineStartMs, timelineFps(state.project, state.assets)),
      );
    }
  }

  /**
   * Keep a decoder parked on the frame playback is about to need.
   *
   * Two moments deserve one, and they are the same problem: a jump the transport
   * is going to make, whose destination no decoder is positioned on. An armed
   * loop about to wrap, and a paused preview about to be played. What the parked
   * decoder buys is the seek - the decode of a whole keyframe interval - being
   * paid before the jump instead of after it, where it is a picture standing
   * still while the audio has already moved on.
   */
  private schedulePrerolls(state: EditorState, tMs: number, now: number): void {
    if (this.wasPlaying) {
      const loop = state.loopEnabled ? state.loopRegion : null;
      const loopEnd = loop
        ? Math.min(loop.endMs, compDurationMs(state.project, state.activeCompId))
        : 0;
      if (!loop || loopEnd <= loop.startMs) {
        this.dropPrerolls();
        return;
      }
      // Shuttling covers the same lead in less wall-clock time, so the window
      // grows with the rate - same reasoning as the prewarm window.
      const lead = LOOP_PREROLL_LEAD_MS * Math.max(1, Math.abs(this.rate));
      if (this.rate < 0) {
        // Backwards the region is left by its in point and re-entered at its
        // out point, so that is the frame the seek has to be paid for early.
        if (tMs > loop.startMs + lead) return;
        this.parkAt(state, reverseLoopEntry(loop.startMs, loopEnd));
        return;
      }
      if (tMs < loopEnd - lead) return;
      this.parkAt(state, loop.startMs);
      return;
    }
    // A trim drag paints an edge rather than the playhead: what playback would
    // start from is not what is on screen, so there is nothing to park on yet.
    if (state.previewOverrideMs !== null) return;
    if (now - this.lastFrameChangeAt < PREROLL_SETTLE_MS) return;
    this.parkAt(state, tMs);
  }

  /** Open (or keep) a parked decoder for every video clip visible at `timelineMs`. */
  private parkAt(state: EditorState, timelineMs: number): void {
    if (this.parkedAtMs === timelineMs) return;
    // What is on screen comes first: a preroll may only use the room the pool
    // has left, and never more clips than the prewarm window allows.
    const room = Math.min(PREWARM_MAX_CLIPS, this.cursorCap() - this.cursors.size);
    const wanted = new Set<string>();
    forEachActiveMediaClip(
      tracksOf(state.project, state.activeCompId),
      timelineMs,
      (compId) => compLanes(state, compId),
      (clip, atMs, _instance, rate) => {
        const asset = state.assets[clip.assetId];
        // A still is a bitmap in a per-asset cache, not a decoder: nothing to park.
        if (!asset || asset.kind === 'image') return;
        wanted.add(clip.id);
        const parked = this.prerolls.get(clip.id);
        if (parked) {
          if (parked.timelineMs === timelineMs) return;
          parked.cursor.dispose();
          this.prerolls.delete(clip.id);
        }
        if (this.prerolls.size >= room) return;
        const cursor = new FrameCursor(asset, () => {
          this.videoDirty = true;
          this.frameRetries = 0;
        });
        // `prewarm`, not `request`: the worker leaves its iterator open on that
        // frame, so the frames after the jump come from a reader that never has
        // to seek either.
        cursor.prewarm(
          timelineToSourceMs(clip, atMs) / 1000,
          clipShutter(clip, atMs, timelineFps(state.project, state.assets), rate),
        );
        this.prerolls.set(clip.id, { cursor, timelineMs });
      },
    );
    for (const [clipId, parked] of this.prerolls) {
      if (!wanted.has(clipId)) {
        parked.cursor.dispose();
        this.prerolls.delete(clipId);
      }
    }
    // Only an instant something is ACTUALLY parked on is remembered. The guard
    // at the top of this method reads `parkedAtMs` as "this instant is already
    // covered", and a pass that parked nothing has covered nothing: the very
    // first tick after an import runs before the clip is on the timeline, finds
    // no visible video, and would otherwise claim the playhead's instant for
    // good - so a paused preview at 0 never parked a decoder at all, which is
    // exactly the frame a first press of play starts from.
    this.parkedAtMs = this.prerolls.size > 0 ? timelineMs : NaN;
  }

  /**
   * Hand the transport the decoders parked on the instant it just jumped to.
   *
   * A parked cursor already holds that frame, so the clip draws it on the very
   * next pass. Anything parked on a different instant is dropped rather than
   * promoted: showing a frame from where the playhead used to be, even for one
   * pass, is the flash this exists to remove.
   */
  private promotePrerollsAt(timelineMs: number): void {
    if (this.prerolls.size === 0) return;
    for (const [clipId, parked] of this.prerolls) {
      if (Math.abs(parked.timelineMs - timelineMs) > FRAME_MS / 2) {
        parked.cursor.dispose();
        continue;
      }
      this.cursors.get(clipId)?.dispose();
      this.cursors.set(clipId, parked.cursor);
      this.videoDirty = true;
    }
    this.prerolls.clear();
    this.parkedAtMs = NaN;
  }

  private dropPrerolls(): void {
    if (this.prerolls.size === 0 && Number.isNaN(this.parkedAtMs)) return;
    for (const parked of this.prerolls.values()) parked.cursor.dispose();
    this.prerolls.clear();
    this.parkedAtMs = NaN;
  }

  /**
   * How many decode cursors may be alive at once, right now.
   *
   * The cap is in bytes, not in cursors: eight 4K decoders are ~200 MB of
   * frames, eight 720p ones are ~25 MB, and a phone and a workstation do not
   * have the same room for either. `largestFrameBytes` is measured from the
   * frames actually in play, so a 4K timeline holds fewer cursors than an HD one
   * without anyone having to configure that.
   */
  private cursorCap(): number {
    return maxLiveCursors(
      this.largestFrameBytes,
      (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
    );
  }

  /**
   * Release the decoders of clips the playhead has moved away from.
   *
   * Run per frame rather than on project change: the cursors that pile up are
   * the ones behind a playhead that keeps moving, and nothing about the project
   * changes as it does. A released clip decodes again from its next visit,
   * which is a seek the preview already performs on every scrub.
   */
  private trimCursors(visible: ReadonlySet<string>): void {
    const max = this.cursorCap();
    count('liveCursors', this.cursors.size);
    if (this.cursors.size <= max) return;
    for (const clipId of selectCursorEvictions(this.cursors.keys(), visible, max)) {
      this.cursors.get(clipId)?.dispose();
      this.cursors.delete(clipId);
    }
  }

  /**
   * Feed the scopes, at a rate they can use rather than at the rate the picture
   * changes. A waveform is a data display, not an animation: twenty updates a
   * second is past the point where an eye can tell. While paused the snapshot
   * is taken on the repaint itself, which is rare. Guarded by
   * `hasScopeListeners`, so nothing here runs while the panel is closed.
   */
  private publishScope(): void {
    if (this.wasPlaying) {
      const now = performance.now();
      if (now - this.lastScopeAt < SCOPE_MIN_INTERVAL_MS) return;
      this.lastScopeAt = now;
    }
    this.captureScope();
  }

  /**
   * Snapshot the composited frame, downscaled, and hand it to the scopes.
   *
   * This used to be a `getImageData`, the one call in the loop that makes the
   * CPU wait for everything the GPU has queued for the canvas: measured at
   * 1.10 ms per frame on a 1080p preview, 80% of everything else the loop does
   * put together. `createImageBitmap` asks for the same pixels without waiting
   * for them, and the bitmap goes to the scopes worker as it is, so the pixels
   * never have to exist on this thread at all.
   *
   * One snapshot at a time: a new one is not started while the previous is in
   * flight, or a GPU that is behind would be handed a queue of them. A frame
   * that changed meanwhile is marked stale and snapshotted when the pending
   * one lands, straight from the canvas, which always holds a complete frame.
   * That is what keeps a paused preview, which repaints once, from leaving the
   * scope on the frame before.
   */
  private captureScope(): void {
    if (this.scopePending) {
      this.scopeStale = true;
      return;
    }
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (w === 0 || h === 0) return;
    const sw = Math.min(SCOPE_SAMPLE_WIDTH, w);
    const sh = Math.max(1, Math.round((sw * h) / w));
    this.scopeStale = false;
    this.scopePending = true;
    const scratch = this.scopeNeedsScratch;
    let capture: Promise<ImageBitmap>;
    try {
      capture = scratch
        ? this.captureScopeViaScratch(w, h, sw, sh)
        : createImageBitmap(this.canvas, {
            resizeWidth: sw,
            resizeHeight: sh,
            // Bilinear, like the `drawImage` this replaces.
            resizeQuality: 'low',
          });
    } catch (err) {
      capture = Promise.reject(err);
    }
    capture
      .then(publishScopeFrame, () => {
        // Refused with the resize options: downscale by hand from now on. A
        // failure of that path too is just a scope update that did not happen.
        if (!scratch) {
          this.scopeNeedsScratch = true;
          this.scopeStale = true;
        }
      })
      .finally(() => {
        this.scopePending = false;
        if (this.scopeStale && !this.disposed && hasScopeListeners()) this.captureScope();
      });
  }

  /** The snapshot for a browser that cannot resize in `createImageBitmap`. */
  private captureScopeViaScratch(
    w: number,
    h: number,
    sw: number,
    sh: number,
  ): Promise<ImageBitmap> {
    if (!this.scopeCanvas) {
      this.scopeCanvas = new OffscreenCanvas(sw, sh);
      this.scopeCtx = this.scopeCanvas.getContext('2d');
    }
    const ctx = this.scopeCtx;
    if (!ctx) return Promise.reject(new Error('no 2D context for the scope scratch'));
    if (this.scopeCanvas.width !== sw || this.scopeCanvas.height !== sh) {
      this.scopeCanvas.width = sw;
      this.scopeCanvas.height = sh;
    }
    ctx.drawImage(this.canvas, 0, 0, w, h, 0, 0, sw, sh);
    return createImageBitmap(this.scopeCanvas);
  }

  /** Feed the track header meters (peak per track) while audio is playing. */
  private publishMeters(): void {
    if (this.wasPlaying && this.trackBuses.size > 0 && hasLevelListeners()) {
      const levels: TrackLevels = {};
      for (const [trackId, bus] of this.trackBuses) {
        bus.analyser.getFloatTimeDomainData(bus.data);
        let peak = 0;
        for (let i = 0; i < bus.data.length; i++) {
          const v = Math.abs(bus.data[i]!);
          if (v > peak) peak = v;
        }
        levels[trackId] = peak;
      }
      publishLevels(levels);
      this.metersLive = true;
    } else if (this.metersLive) {
      this.metersLive = false;
      publishLevels({});
    }
  }

  private pruneCursors(project: Project): void {
    // Every clip, asset and lane wherever it lives: a clip inside a precomp is
    // decoded through the same flat pool, and while a composition is open its
    // lanes are the ones feeding the buses.
    const liveIds = new Set<string>();
    const liveAssetIds = new Set<string>();
    const liveTrackIds = new Set<string>();
    forEachTrackSet(project, (tracks) => {
      for (const track of tracks) {
        liveTrackIds.add(track.id);
        for (const clip of track.clips) {
          liveIds.add(clip.id);
          liveAssetIds.add(clip.assetId);
        }
      }
    });
    for (const [clipId, cursor] of this.cursors) {
      if (!liveIds.has(clipId)) {
        cursor.dispose();
        this.cursors.delete(clipId);
      }
    }
    for (const [clipId, parked] of this.prerolls) {
      if (!liveIds.has(clipId)) {
        parked.cursor.dispose();
        this.prerolls.delete(clipId);
      }
    }
    // Stills of assets no longer on the timeline: drop the lookup entry (the
    // bitmap itself is owned and closed by the media cache).
    for (const assetId of [...this.stills.keys()]) {
      if (!liveAssetIds.has(assetId)) this.stills.delete(assetId);
    }
    // Buses of deleted tracks: disconnect so they stop feeding the master.
    for (const [trackId, bus] of this.trackBuses) {
      if (!liveTrackIds.has(trackId)) {
        bus.gain.disconnect();
        bus.analyser.disconnect();
        this.trackBuses.delete(trackId);
      }
    }
  }
}
