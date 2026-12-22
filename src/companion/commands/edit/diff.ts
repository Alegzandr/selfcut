import type { Clip, Project, Track } from '../../../types';
import { clipDurationMs, clipEndMs, forEachTrackSet } from '../../../model';
import { round } from '../fields';

/**
 * What an operation really did, read off the project before and after it.
 *
 * Asked of the data rather than of each operation, because the interesting part
 * is what nobody asked for: a neighbour pushed by the overlap rules, a linked
 * partner that slid out of sync, two clips that now crossfade.
 */

/** Structural equality of plain data. Shared references are taken as equal. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  // An absent key and an undefined one mean the same everywhere in the model.
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (!deepEqual(left[key], right[key])) return false;
  }
  return true;
}

export interface Placed {
  clip: Clip;
  track: Track;
}

export function placedClips(project: Project): Map<string, Placed> {
  const out = new Map<string, Placed>();
  forEachTrackSet(project, (tracks) => {
    for (const track of tracks) for (const clip of track.clips) out.set(clip.id, { clip, track });
  });
  return out;
}

export interface ProjectDiff {
  created: string[];
  removed: string[];
  /** Present on both sides and different in any way. */
  changed: string[];
  /** The part of `changed` that starts elsewhere or sits on another track. */
  moved: string[];
}

export function diffClips(before: Map<string, Placed>, after: Map<string, Placed>): ProjectDiff {
  const diff: ProjectDiff = { created: [], removed: [], changed: [], moved: [] };
  for (const [id, now] of after) {
    const was = before.get(id);
    if (!was) {
      diff.created.push(id);
      continue;
    }
    if (was.clip === now.clip && was.track.id === now.track.id) continue;
    if (deepEqual(was.clip, now.clip) && was.track.id === now.track.id) continue;
    diff.changed.push(id);
    if (
      Math.abs(was.clip.timelineStartMs - now.clip.timelineStartMs) > 0.01 ||
      was.track.id !== now.track.id
    ) {
      diff.moved.push(id);
    }
  }
  for (const id of before.keys()) if (!after.has(id)) diff.removed.push(id);
  return diff;
}

/** Pairs of clips that overlap on a track, by "earlier|later" id, in ms. */
function overlapsOf(placed: Map<string, Placed>, around: Iterable<string>): Map<string, number> {
  const tracks = new Set<Track>();
  for (const id of around) {
    const found = placed.get(id);
    if (found) tracks.add(found.track);
  }
  const out = new Map<string, number>();
  for (const track of tracks) {
    const sorted = [...track.clips].sort((a, b) => a.timelineStartMs - b.timelineStartMs);
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1]!;
      const b = sorted[i]!;
      const ms = Math.min(clipEndMs(a), clipEndMs(b)) - b.timelineStartMs;
      // Below half a millisecond is the rounding of a butt cut.
      if (ms > 0.5) out.set(`${a.id}|${b.id}`, ms);
    }
  }
  return out;
}

/** How far a linked clip plays from where its partner expects it. */
function linkOffsets(placed: Map<string, Placed>, linkIds: Set<string>): Map<string, number> {
  const groups = new Map<string, Clip[]>();
  for (const { clip } of placed.values()) {
    if (clip.kind !== 'media' || !clip.linkId || !linkIds.has(clip.linkId)) continue;
    groups.set(clip.linkId, [...(groups.get(clip.linkId) ?? []), clip]);
  }
  const out = new Map<string, number>();
  for (const [linkId, clips] of groups) {
    const origins = clips.map((c) => c.timelineStartMs - c.sourceInMs / c.speed);
    out.set(linkId, Math.max(...origins) - Math.min(...origins));
  }
  return out;
}

export interface SideEffectOptions {
  /** Clips the operation was about, whose movement is what was asked for. */
  targets: ReadonlySet<string>;
  /** The operation shifts everything downstream on purpose. */
  ripples: boolean;
  /** The operation opens an overlap on purpose. */
  overlaps: boolean;
}

/** Everything worth telling an agent it did not ask for, as sentences. */
export function sideEffects(
  before: Map<string, Placed>,
  after: Map<string, Placed>,
  diff: ProjectDiff,
  { targets, ripples, overlaps }: SideEffectOptions,
): string[] {
  const out: string[] = [];
  if (!ripples) {
    for (const id of diff.moved) {
      if (targets.has(id)) continue;
      const was = before.get(id)!.clip.timelineStartMs;
      const now = after.get(id)!.clip.timelineStartMs;
      if (Math.abs(now - was) <= 0.5) continue;
      out.push(
        `Clip ${id} was pushed from ${round(was)} to ${round(now)} ms: only two clips may overlap at one time on a track.`,
      );
    }
  }
  const touched = [...diff.created, ...diff.changed];
  if (!overlaps) {
    const old = overlapsOf(before, [...touched, ...diff.removed]);
    for (const [pair, ms] of overlapsOf(after, touched)) {
      if ((old.get(pair) ?? 0) >= ms - 0.5) continue;
      const [a, b] = pair.split('|') as [string, string];
      const track = after.get(a)!.track;
      const long = ms >= clipDurationMs(after.get(b)!.clip) - 0.5 ? ' (the whole of the second one)' : '';
      out.push(
        `Clips ${a} and ${b} now overlap by ${round(ms)} ms on ${track.kind} track ${track.id}${long}: overlapping clips on one track crossfade.`,
      );
    }
  }
  const links = new Set(
    touched.flatMap((id) => {
      const linkId = after.get(id)?.clip.linkId;
      return linkId ? [linkId] : [];
    }),
  );
  if (links.size > 0) {
    const old = linkOffsets(before, links);
    for (const [linkId, offset] of linkOffsets(after, links)) {
      if (offset > 1 && offset - (old.get(linkId) ?? 0) > 1) {
        out.push(`The linked clips of group ${linkId} are now ${round(offset)} ms out of sync.`);
      }
    }
  }
  return out;
}

/**
 * Locked tracks whose clips are not the ones they were. A lock is enforced in
 * the editor by making the clips unselectable, which means nothing to an agent
 * that names them directly, and nothing to a clip pushed by its neighbour.
 */
export function violatedLocks(before: Project, after: Project): Track[] {
  const now = new Map<string, Track>();
  forEachTrackSet(after, (tracks) => {
    for (const track of tracks) now.set(track.id, track);
  });
  const out: Track[] = [];
  forEachTrackSet(before, (tracks) => {
    for (const track of tracks) {
      if (!track.locked) continue;
      const kept = now.get(track.id);
      if (kept?.clips === track.clips) continue;
      if (!kept || !deepEqual(kept.clips, track.clips)) out.push(track);
    }
  });
  return out;
}
