import { describe, expect, it } from 'vitest';
import {
  PeakEnvelope,
  SAMPLES_PER_BIN,
  expectedPeakBins,
  peaksFromPcm,
  peaksFromSamples,
  type PeakSample,
} from './peaksMath';

/**
 * Peaks are persisted in project files, so moving the pass into a worker must
 * not move a single bin. The two functions below are the main-thread loops as
 * they were before the move, kept here verbatim as the reference the shared
 * math is held to.
 */

interface Chunk {
  data: Float32Array;
  sampleRate: number;
  timestamp: number;
}

function normalize(out: number[]): number[] {
  let max = 0;
  for (const v of out) if (v > max) max = v;
  if (max > 0) for (let i = 0; i < out.length; i++) out[i] = Math.round((out[i]! / max) * 1000) / 1000;
  return out;
}

/** The old `streamPeaks` loop, over chunks instead of a decoder. */
function legacyStreamPeaks(chunks: Chunk[], durationMs: number): number[] {
  const durationSec = durationMs / 1000;
  const bins = expectedPeakBins(durationMs);
  const out = new Array<number>(bins).fill(0);
  for (const { data, sampleRate: sr, timestamp } of chunks) {
    const stride = Math.max(1, Math.floor(((durationSec / bins) * sr) / SAMPLES_PER_BIN));
    for (let j = 0; j < data.length; j += stride) {
      const bin = Math.floor(((timestamp + j / sr) / durationSec) * bins);
      if (bin < 0 || bin >= bins) continue;
      const v = Math.abs(data[j]!);
      if (v > out[bin]!) out[bin] = v;
    }
  }
  return normalize(out);
}

/** The old `peaksFromBuffer`, over a channel instead of an AudioBuffer. */
function legacyBufferPeaks(data: Float32Array, sampleRate: number): number[] {
  const durationMs = (data.length / sampleRate) * 1000;
  const bins = expectedPeakBins(durationMs);
  const out = new Array<number>(bins).fill(0);
  const stride = Math.max(1, Math.floor(data.length / bins / SAMPLES_PER_BIN));
  for (let j = 0; j < data.length; j += stride) {
    const bin = Math.floor((j / data.length) * bins);
    if (bin < 0 || bin >= bins) continue;
    const v = Math.abs(data[j]!);
    if (v > out[bin]!) out[bin] = v;
  }
  return normalize(out);
}

/** Deterministic noise: the test must fail the same way twice. */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x80000000 - 1;
  };
}

/** A track cut into packets of uneven size, the way a decoder delivers one. */
function packets(seconds: number, sampleRate: number, seed: number): Chunk[] {
  const next = noise(seed);
  const total = seconds * sampleRate;
  const chunks: Chunk[] = [];
  for (let at = 0, k = 0; at < total; k++) {
    const frames = Math.min(total - at, k % 3 === 0 ? 1024 : 1536);
    const data = new Float32Array(frames);
    // An amplitude swell on top of the noise, so bins differ from one another.
    for (let i = 0; i < frames; i++) data[i] = next() * (0.2 + 0.8 * Math.sin((at + i) / 9000) ** 2);
    chunks.push({ data, sampleRate, timestamp: at / sampleRate });
    at += frames;
  }
  return chunks;
}

interface Log {
  closed: number;
  destinations: Set<ArrayBufferLike>;
}

const newLog = (): Log => ({ closed: 0, destinations: new Set() });

/** Chunks dressed as the decoder's samples, counting what is done to them. */
function asSamples(chunks: Chunk[], log: Log): AsyncGenerator<PeakSample> {
  return (async function* (): AsyncGenerator<PeakSample> {
    for (const chunk of chunks) {
      yield {
        numberOfFrames: chunk.data.length,
        sampleRate: chunk.sampleRate,
        timestamp: chunk.timestamp,
        copyTo(destination, options) {
          expect(options).toEqual({ planeIndex: 0, format: 'f32-planar' });
          expect(destination.length).toBe(chunk.data.length);
          log.destinations.add(destination.buffer);
          destination.set(chunk.data);
        },
        close() {
          log.closed++;
        },
      };
    }
  })();
}

describe('worker-path peaks', () => {
  it.each([
    ['a short clip at 48 kHz', 7, 48000],
    ['a clip long enough to decimate, at 44.1 kHz', 95, 44100],
  ])('match the main-thread pass bin for bin: %s', async (_name, seconds, sampleRate) => {
    const chunks = packets(seconds, sampleRate, 1234);
    const durationMs = seconds * 1000;
    const log = newLog();

    const peaks = await peaksFromSamples(asSamples(chunks, log), durationMs);

    expect(peaks).toEqual(legacyStreamPeaks(chunks, durationMs));
    expect(peaks).toHaveLength(expectedPeakBins(durationMs));
    expect(Math.max(...peaks!)).toBe(1);
    // Every sample released, and copied through a scratch buffer that was only
    // reallocated to grow (1024 first, then 1536): never one per packet.
    expect(log.closed).toBe(chunks.length);
    expect(log.destinations.size).toBe(2);
  });

  it('does not read a longer packet\'s leftovers out of the scratch buffer', async () => {
    // A loud long packet followed by a quiet short one: reading past the short
    // packet's frames would pick the loud leftovers up.
    const loud = { data: new Float32Array(2048).fill(0.9), sampleRate: 48000, timestamp: 0 };
    const quiet = { data: new Float32Array(512).fill(0.1), sampleRate: 48000, timestamp: 0.5 };
    const peaks = await peaksFromSamples(asSamples([loud, quiet], newLog()), 1000);
    expect(peaks).toEqual(legacyStreamPeaks([loud, quiet], 1000));
  });

  it('stops, and still closes the sample in hand, once the job is no longer wanted', async () => {
    const log = newLog();
    let seen = 0;
    const peaks = await peaksFromSamples(asSamples(packets(4, 48000, 99), log), 4000, () => ++seen <= 3);
    expect(peaks).toBeNull();
    expect(log.closed).toBe(4);
  });

  it('is the same accumulator the main-thread fallback feeds', () => {
    const chunks = packets(12, 48000, 7);
    const envelope = new PeakEnvelope(12_000);
    for (const c of chunks) envelope.add(c.data, c.data.length, c.timestamp, c.sampleRate);
    expect(envelope.finish()).toEqual(legacyStreamPeaks(chunks, 12_000));
  });
});

describe('peaksFromPcm', () => {
  it('matches the old whole-buffer pass on a float channel', () => {
    const next = noise(42);
    const data = Float32Array.from({ length: 48000 * 70 }, () => next());
    expect(peaksFromPcm(data, data.length, 48000)).toEqual(legacyBufferPeaks(data, 48000));
  });

  it('reads the first channel of interleaved 16-bit PCM to the same bins', () => {
    const next = noise(5);
    const frames = 48000 * 70;
    const interleaved = new Int16Array(frames * 2);
    const left = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      interleaved[i * 2] = Math.round(next() * 32767);
      interleaved[i * 2 + 1] = 32767; // A loud right channel must not leak in.
      left[i] = interleaved[i * 2]! / 32768;
    }
    expect(peaksFromPcm(interleaved, frames, 48000, 2, 1 / 32768)).toEqual(
      legacyBufferPeaks(left, 48000),
    );
  });
});
