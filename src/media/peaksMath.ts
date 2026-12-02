/**
 * The waveform envelope math, and nothing else.
 *
 * Peaks are computed in three places: the peaks worker (the normal path), the
 * main-thread fallback for when that worker cannot run, and the transcode
 * publish, which has the whole track in hand. They are persisted in project
 * files and compared bin for bin, so the three must agree exactly. Keeping the
 * arithmetic in one dependency-free module is what guarantees that, and what
 * lets it be unit-tested in node, where neither a Worker nor a decoder exists.
 */

/**
 * Samples read per bin. Decimating harder is cheaper but keeps missing the
 * actual peak inside the bin, which reads as a jittery envelope rather than a
 * smooth one.
 */
export const SAMPLES_PER_BIN = 64;

/**
 * Peak resolution: 150 bins per second. The waveform interpolates between bins,
 * so this sets how much real detail exists rather than where stair-stepping
 * starts - but below ~100 bins/s the envelope visibly smooths away transients
 * at the zoom levels used for cutting on beats.
 *
 * The cap keeps hour-long footage from dominating the project file; peaks are
 * serialized (see `projectFile.ts`), rounded to 3 decimals by `normalizePeaks`.
 */
export function expectedPeakBins(durationMs: number): number {
  return Math.round(Math.min(200000, Math.max(200, (durationMs / 1000) * 150)));
}

/**
 * Scale an envelope to 0..1 in place, rounded to 3 decimals - full float
 * precision is invisible on a 64px-tall bar and triples the serialized size.
 */
export function normalizePeaks(out: number[]): number[] {
  let max = 0;
  for (const v of out) if (v > max) max = v;
  if (max > 0) for (let i = 0; i < out.length; i++) out[i] = Math.round((out[i]! / max) * 1000) / 1000;
  return out;
}

/**
 * An envelope filled chunk by chunk, as a decoder hands the track over - the
 * full PCM is never materialized, so hour-long footage costs one packet of
 * memory at a time.
 */
export class PeakEnvelope {
  private readonly durationSec: number;
  private readonly bins: number;
  private readonly out: number[];

  constructor(durationMs: number) {
    this.durationSec = durationMs / 1000;
    this.bins = expectedPeakBins(durationMs);
    this.out = new Array<number>(this.bins).fill(0);
  }

  /**
   * Fold one decoded chunk in. `data` holds the first channel; only its first
   * `frames` samples are read, so the caller can reuse one scratch buffer that
   * is larger than the chunk. `timestampSec` is where the chunk starts.
   */
  add(data: Float32Array, frames: number, timestampSec: number, sampleRate: number): void {
    const { durationSec, bins, out } = this;
    // Sampling every few frames is plenty for a visual envelope.
    const stride = Math.max(1, Math.floor(((durationSec / bins) * sampleRate) / SAMPLES_PER_BIN));
    for (let j = 0; j < frames; j += stride) {
      const bin = Math.floor(((timestampSec + j / sampleRate) / durationSec) * bins);
      if (bin < 0 || bin >= bins) continue;
      const v = Math.abs(data[j]!);
      if (v > out[bin]!) out[bin] = v;
    }
  }

  /** The normalized envelope. The instance must not be added to afterwards. */
  finish(): number[] {
    return normalizePeaks(this.out);
  }
}

/**
 * The same normalized envelope, computed from a whole track already in memory.
 *
 * `data` is read at `j * step` and scaled by `scale`, so one loop serves both a
 * planar float channel (step 1, scale 1) and the first channel of interleaved
 * 16-bit PCM (step = channel count, scale 1/32768) without converting either.
 */
export function peaksFromPcm(
  data: ArrayLike<number>,
  frames: number,
  sampleRate: number,
  step = 1,
  scale = 1,
): number[] {
  const durationMs = (frames / sampleRate) * 1000;
  const bins = expectedPeakBins(durationMs);
  const out = new Array<number>(bins).fill(0);
  const stride = Math.max(1, Math.floor(frames / bins / SAMPLES_PER_BIN));
  for (let j = 0; j < frames; j += stride) {
    const bin = Math.floor((j / frames) * bins);
    if (bin < 0 || bin >= bins) continue;
    const v = Math.abs(data[j * step]!) * scale;
    if (v > out[bin]!) out[bin] = v;
  }
  return normalizePeaks(out);
}

/** What the streaming pass needs of a decoded chunk: mediabunny's AudioSample. */
export interface PeakSample {
  readonly numberOfFrames: number;
  readonly sampleRate: number;
  /** Start of the chunk, in seconds. */
  readonly timestamp: number;
  copyTo(destination: Float32Array, options: { planeIndex: number; format: 'f32-planar' }): void;
  close(): void;
}

/**
 * Envelope of a whole track from its decoded samples, in decode order.
 *
 * Every sample is closed here, including the one in hand when `alive` turns
 * false. The first channel is copied into ONE scratch buffer that only ever
 * grows: a track is tens of thousands of packets, and an AudioBuffer per packet
 * (what the main-thread fallback pays) is garbage the collector has to chase
 * for the whole pass.
 */
export async function peaksFromSamples(
  samples: AsyncIterable<PeakSample>,
  durationMs: number,
  alive: () => boolean = () => true,
): Promise<number[] | null> {
  const envelope = new PeakEnvelope(durationMs);
  let scratch = new Float32Array(0);
  for await (const sample of samples) {
    try {
      if (!alive()) return null;
      const frames = sample.numberOfFrames;
      if (scratch.length < frames) scratch = new Float32Array(frames);
      // A view of exactly the chunk, so a decoder that checks the destination
      // against the plane size sees the size it expects.
      sample.copyTo(scratch.subarray(0, frames), { planeIndex: 0, format: 'f32-planar' });
      envelope.add(scratch, frames, sample.timestamp, sample.sampleRate);
    } finally {
      sample.close();
    }
  }
  return envelope.finish();
}
