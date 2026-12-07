import { describe, expect, it } from 'vitest';
import { SCRATCH_GRACE_MS, scratchShortfall, scratchToSweep } from './opfs';

describe('scratchToSweep', () => {
  const now = 10 * SCRATCH_GRACE_MS;
  const old = (name: string, ageMs = 2 * SCRATCH_GRACE_MS) => ({ name, lastModified: now - ageMs });

  it('removes old, unlocked files only', () => {
    const entries = [old('a.mp4'), old('b.mp4'), { name: 'young.mp4', lastModified: now - 1000 }];
    expect(scratchToSweep(entries, now, new Set(['b.mp4']))).toEqual(['a.mp4']);
  });

  it('never removes a kept name, however old', () => {
    expect(scratchToSweep([old('mine.mp4')], now, new Set(), { keep: ['mine.mp4'] })).toEqual([]);
  });

  it('spares the most recent other file when a new export starts', () => {
    // The previous export's file may still be downloading: it goes once the new
    // render has finished, not when it starts.
    const entries = [old('older.mp4', 5 * SCRATCH_GRACE_MS), old('last.mp4'), old('new.mp4')];
    expect(
      scratchToSweep(entries, now, new Set(), { keep: ['new.mp4'], keepNewest: true }),
    ).toEqual(['older.mp4']);
  });

  it('reclaims the previous file once the new export is the one kept', () => {
    const entries = [old('last.mp4'), { name: 'new.mp4', lastModified: now }];
    expect(scratchToSweep(entries, now, new Set(), { keep: ['new.mp4'] })).toEqual(['last.mp4']);
  });
});

describe('scratchShortfall', () => {
  const MB = 1024 * 1024;

  it('lets a render through when the browser will not say how much room there is', () => {
    expect(scratchShortfall(50_000 * MB, null)).toBeNull();
  });

  it('lets a render through when it fits with its margin', () => {
    expect(scratchShortfall(100 * MB, 200 * MB)).toBeNull();
  });

  it('refuses one that does not, and reports both figures', () => {
    const shortfall = scratchShortfall(1000 * MB, 900 * MB);
    expect(shortfall).not.toBeNull();
    expect(shortfall!.available).toBe(900 * MB);
    expect(shortfall!.needed).toBeGreaterThan(1000 * MB);
  });

  it('trusts a successful reservation over an estimate that says there is no room', () => {
    // A freshly cleared origin has been seen reporting about 1 KB of room.
    expect(scratchShortfall(25 * MB, 1024, 'fits')).toBeNull();
  });

  it('refuses when the reservation was refused, whatever the estimate says', () => {
    const shortfall = scratchShortfall(25 * MB, 10_000 * MB, 'full');
    expect(shortfall).not.toBeNull();
    expect(shortfall!.available).toBeLessThanOrEqual(shortfall!.needed);
  });

  it('asks for a margin over the estimate, which an encoder only roughly holds', () => {
    // Exactly the estimate is not enough room.
    expect(scratchShortfall(1000 * MB, 1000 * MB)).not.toBeNull();
  });
});
