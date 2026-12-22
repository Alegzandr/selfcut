/**
 * How loud a recording is from moment to moment.
 *
 * Kept as energy per short window rather than read off the waveform peaks: those
 * are normalized to the loudest sample of the file, so on a quiet recording a
 * threshold in dB would mean nothing.
 */

/** Short enough to find the edge of a word, long enough to be a level at all. */
const WINDOW_MS = 20;

/** What the quietest reading is called. JSON has no -Infinity. */
const FLOOR_DB = -120;

const toDb = (value: number) =>
  value <= 0 ? FLOOR_DB : Math.max(FLOOR_DB, Math.round(20 * Math.log10(value) * 10) / 10);

export class LevelMeter {
  private readonly energy: Float64Array;
  private readonly count: Float64Array;
  private readonly peak: Float32Array;

  constructor(
    private readonly fromMs: number,
    private readonly toMs: number,
  ) {
    const windows = Math.max(1, Math.ceil((toMs - fromMs) / WINDOW_MS));
    this.energy = new Float64Array(windows);
    this.count = new Float64Array(windows);
    this.peak = new Float32Array(windows);
  }

  /** Fold in decoded sound whose first sample plays at `startMs`. Extra is ignored. */
  add(channels: readonly Float32Array[], sampleRate: number, startMs: number): void {
    const length = channels[0]?.length ?? 0;
    const first = Math.max(0, Math.ceil(((this.fromMs - startMs) / 1000) * sampleRate));
    const last = Math.min(length, Math.ceil(((this.toMs - startMs) / 1000) * sampleRate));
    for (const data of channels) {
      for (let i = first; i < last; i++) {
        const window = Math.floor((startMs + (i / sampleRate) * 1000 - this.fromMs) / WINDOW_MS);
        if (window < 0 || window >= this.energy.length) continue;
        const value = data[i]!;
        this.energy[window]! += value * value;
        this.count[window]! += 1;
        const size = Math.abs(value);
        if (size > this.peak[window]!) this.peak[window] = size;
      }
    }
  }

  private rms(from: number, to: number): number {
    let energy = 0;
    let count = 0;
    for (let i = from; i < to; i++) {
      energy += this.energy[i]!;
      count += this.count[i]!;
    }
    return count === 0 ? 0 : Math.sqrt(energy / count);
  }

  /** Stretches of at least `minMs` that stay under `thresholdDb`. */
  silences(thresholdDb: number, minMs: number): { startMs: number; endMs: number }[] {
    const limit = 10 ** (thresholdDb / 20);
    const out: { startMs: number; endMs: number }[] = [];
    let start = -1;
    for (let i = 0; i <= this.energy.length; i++) {
      const quiet = i < this.energy.length && this.rms(i, i + 1) < limit;
      if (quiet && start < 0) start = i;
      if (quiet || start < 0) continue;
      const startMs = this.fromMs + start * WINDOW_MS;
      const endMs = Math.min(this.toMs, this.fromMs + i * WINDOW_MS);
      if (endMs - startMs >= minMs) out.push({ startMs, endMs });
      start = -1;
    }
    return out;
  }

  /** At most `points` readings, evenly spaced. */
  levels(points: number): { at_ms: number; rms_dbfs: number; peak_dbfs: number }[] {
    const total = this.energy.length;
    const n = Math.min(points, total);
    return Array.from({ length: n }, (_, i) => {
      const from = Math.floor((i * total) / n);
      const to = Math.max(from + 1, Math.floor(((i + 1) * total) / n));
      let peak = 0;
      for (let w = from; w < to; w++) peak = Math.max(peak, this.peak[w]!);
      return {
        at_ms: Math.round(this.fromMs + from * WINDOW_MS),
        rms_dbfs: toDb(this.rms(from, to)),
        peak_dbfs: toDb(peak),
      };
    });
  }
}
