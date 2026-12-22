import { describe, expect, it } from 'vitest';
import { LevelMeter } from './levels';

const RATE = 8000;

/** `ms` of a constant level. */
const level = (ms: number, value: number) => new Float32Array((ms / 1000) * RATE).fill(value);

function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

describe('LevelMeter', () => {
  const sound = join(level(1000, 0.5), level(600, 0.001), level(1000, 0.5), level(200, 0));

  it('finds the pauses that are long and quiet enough', () => {
    const meter = new LevelMeter(0, 2800);
    meter.add([sound], RATE, 0);
    expect(meter.silences(-40, 500)).toEqual([{ startMs: 1000, endMs: 1600 }]);
    expect(meter.silences(-40, 100)).toHaveLength(2);
    // -60 dB is the level of the quiet stretch, so nothing under -70 but the end.
    expect(meter.silences(-70, 100)).toEqual([{ startMs: 2600, endMs: 2800 }]);
  });

  it('reads the same sound the same way in pieces and from an offset', () => {
    const meter = new LevelMeter(500, 2800);
    const cut = RATE * 1.3;
    meter.add([sound.subarray(0, cut)], RATE, 0);
    meter.add([sound.subarray(cut)], RATE, 1300);
    expect(meter.silences(-40, 500)).toEqual([{ startMs: 1000, endMs: 1600 }]);
  });

  it('reports levels in dBFS, with a floor instead of -Infinity', () => {
    const meter = new LevelMeter(0, 2800);
    meter.add([sound], RATE, 0);
    const readings = meter.levels(14);
    expect(readings).toHaveLength(14);
    expect(readings[0]).toEqual({ at_ms: 0, rms_dbfs: -6, peak_dbfs: -6 });
    expect(readings.at(-1)).toEqual({ at_ms: 2600, rms_dbfs: -120, peak_dbfs: -120 });
  });
});
