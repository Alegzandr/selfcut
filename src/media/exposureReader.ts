import type { VideoSample } from 'mediabunny';
import { advancesToNextFrame } from './frameMatch';
import { MAX_FRAME_INTERVAL_SEC, exposureHalfSec, exposureReachSec, type Shutter } from './exposure';

/** The one thing asked of a sink: samples in time order from an instant on. */
export interface SampleSource {
  samples(startSec: number): AsyncGenerator<VideoSample, void, unknown>;
}

/** The decoded frames an exposure is rendered from. The reader keeps owning them. */
export interface Exposure {
  samples: VideoSample[];
  /** Index in `samples` of the frame shown when the blur cannot be rendered. */
  main: number;
  centerSec: number;
  halfSec: number;
}

/**
 * Most intervals an exposure is spread over. A clip at 16x spans dozens of
 * source frames per picture; past a few, more of them add decoder memory and
 * analysis time and no visible difference.
 */
const MAX_INTERVALS = 4;

/** A forward gap longer than this is a seek, not a walk. Same as the plain readers. */
const SEEK_AHEAD_SEC = 1;

/**
 * Sequential reader for motion blurred clips: the frames around an instant,
 * where the plain readers hand over one.
 *
 * Shared by the preview worker and the export, for the usual reason: a blur is
 * judged on screen and rendered to the file, so both have to expose the same
 * frames. What it returns depends on the instant and the shutter alone, never on
 * where the walk began, so two workers rendering neighbouring slices agree.
 */
export class ExposureReader {
  private iterator: AsyncGenerator<VideoSample, void, unknown> | null = null;
  private exhausted = false;
  /** Whether nothing exists in the source before the oldest frame held. */
  private fromHead = false;
  private held: VideoSample[] = [];

  constructor(
    private readonly source: SampleSource,
    /** Called on every decoded frame, so a watchdog can tell slow from stuck. */
    private readonly onProgress?: () => void,
  ) {}

  /** The frames held until the next call; null when nothing decodes there. */
  async read(targetSec: number, shutter: Shutter): Promise<Exposure | null> {
    const target = Math.max(0, targetSec);
    const reach = exposureReachSec(shutter);
    // Frames closer together than this carry nothing the exposure needs.
    const spacing = (2 * reach) / MAX_INTERVALS;
    const oldest = this.held[0];
    const newest = this.held.at(-1);
    if (
      !this.iterator ||
      !oldest ||
      (oldest.timestamp > target - reach && !this.fromHead) ||
      (target > newest!.timestamp + SEEK_AHEAD_SEC && !this.exhausted)
    ) {
      await this.open(target - reach - MAX_FRAME_INTERVAL_SEC);
    }

    let found = await this.locate(target, shutter, spacing);
    if (found && this.held[0]!.timestamp > found.centerSec - found.halfSec && !this.fromHead) {
      await this.open(found.centerSec - found.halfSec - MAX_FRAME_INTERVAL_SEC);
      found = await this.locate(target, shutter, spacing);
    }
    if (!found) return null;

    const { held } = this;
    const { centerSec, halfSec } = found;
    let from = 0;
    while (from < held.length - 2 && held[from + 1]!.timestamp <= centerSec - halfSec) from++;
    let to = from + 1;
    while (to < held.length - 1 && held[to]!.timestamp < centerSec + halfSec) to++;
    // Everything older than this exposure is behind the walk for good.
    for (const sample of held.splice(0, from)) sample.close();
    if (from > 0) this.fromHead = false;
    const samples = held.slice(0, to - from + 1);
    let main = 0;
    while (
      main < samples.length - 1 &&
      advancesToNextFrame(samples[main]!.timestamp, samples[main + 1]!.timestamp, centerSec)
    ) {
      main++;
    }
    return { samples, main, centerSec, halfSec };
  }

  private async locate(
    target: number,
    shutter: Shutter,
    spacing: number,
  ): Promise<{ centerSec: number; halfSec: number } | null> {
    const { held } = this;
    await this.pullUntil(target, spacing);
    if (held.length === 0) return null;
    let at = 0;
    while (
      at < held.length - 1 &&
      advancesToNextFrame(held[at]!.timestamp, held[at + 1]!.timestamp, target)
    ) {
      at++;
    }
    const main = held[at]!.timestamp;
    if (at === held.length - 1) await this.pullUntil(main + 1e-6, spacing);
    // The shorter of the two gaps around the frame: a hold on either side of it
    // says the picture stopped changing, not that the shutter stayed open.
    const step = Math.min(
      held[at + 1] ? held[at + 1]!.timestamp - main : Infinity,
      held[at - 1] ? main - held[at - 1]!.timestamp : Infinity,
      MAX_FRAME_INTERVAL_SEC,
    );
    const halfSec = exposureHalfSec(shutter, step);
    // Centred on the frame itself wherever one is shown as shot, so what stands
    // still in it stays exactly as sharp. Between two frames only when the clip
    // is slowed down, or so fast that frames are skipped anyway.
    const between = shutter.interpolate || spacing > step;
    const centerSec = between
      ? Math.min(Math.max(target, held[0]!.timestamp), held.at(-1)!.timestamp)
      : main;
    await this.pullUntil(centerSec + halfSec, spacing);
    return { centerSec, halfSec };
  }

  /** Decode forward until a frame at or past `sec` is held, or the source ends. */
  private async pullUntil(sec: number, spacing: number): Promise<void> {
    const { held } = this;
    while (!this.exhausted && (held.length === 0 || held.at(-1)!.timestamp < sec)) {
      const { value, done } = await this.iterator!.next();
      if (done || !value) {
        this.exhausted = true;
        return;
      }
      this.onProgress?.();
      // Same ownership rule as the other readers: mediabunny may close a yielded
      // sample again from its own cleanup, which a clone makes harmless.
      const sample = value.clone();
      value.close();
      const last = held.at(-1);
      // One frame per fixed slot of time, so the choice does not depend on where
      // the walk started.
      if (last && spacing > 0 && slot(last.timestamp, spacing) === slot(sample.timestamp, spacing)) {
        sample.close();
        continue;
      }
      held.push(sample);
    }
  }

  private async open(fromSec: number): Promise<void> {
    await this.close();
    const start = Math.max(0, fromSec);
    this.iterator = this.source.samples(start);
    const { value, done } = await this.iterator.next();
    if (done || !value) {
      this.exhausted = true;
      return;
    }
    this.onProgress?.();
    this.held.push(value.clone());
    value.close();
    // The iterator opens on the frame showing at `start`: one that begins later
    // means there was none before it.
    this.fromHead = start === 0 || this.held[0]!.timestamp > start;
  }

  async close(): Promise<void> {
    for (const sample of this.held) sample.close();
    this.held.length = 0;
    const it = this.iterator;
    this.iterator = null;
    this.exhausted = false;
    this.fromHead = false;
    try {
      await it?.return(undefined);
    } catch {
      // Iterator cleanup failures are non-fatal.
    }
  }
}

function slot(sec: number, spacing: number): number {
  return Math.floor(sec / spacing + 1e-6);
}
