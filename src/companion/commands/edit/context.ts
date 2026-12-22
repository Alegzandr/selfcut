import { useStore } from '../../../store/store';
import type { EditorState } from '../../../store/editorState';
import { findClip, linkedPartnerIds } from '../../../store/projectOps';
import {
  compIdOfClip,
  compIdOfTrack,
  findComp,
  forEachProjectClip,
  markersOf,
  tracksOf,
  type CompId,
} from '../../../model';
import type { Clip, Marker, MediaAsset, Track } from '../../../types';
import { CommandError } from '../define';

/** Past this many, a list of valid ids costs more than it helps. */
const LISTED_IDS = 24;

/**
 * What an operation works with: ids turned into things, names given earlier in
 * the same batch turned into ids, and the store put into the state its actions
 * expect (which timeline is open, what is selected, where the playhead is).
 */
export class EditContext {
  private readonly refs = new Map<string, string>();
  /** Clips the current operation is about. Read back by the caller. */
  readonly targets = new Set<string>();
  readonly notes: string[] = [];

  constructor(
    /** The timeline that operations creating something land on. */
    private readonly home: CompId,
  ) {}

  get store(): EditorState {
    return useStore.getState();
  }

  /** Forget the previous operation. */
  begin(): void {
    this.targets.clear();
    this.notes.length = 0;
    this.open(this.home);
    this.select([]);
  }

  note(message: string): void {
    this.notes.push(message);
  }

  // --- names given by earlier operations ---

  /**
   * Name what an operation just created. The sound a clip brought along gets a
   * name of its own, since half of what follows an `add_clip` is about it.
   */
  name(ref: string | undefined, id: string): void {
    if (!ref) return;
    if (this.refs.has(ref)) {
      throw new CommandError(
        'duplicate_ref',
        `The name "${ref}" is already taken by an earlier operation. Use another one.`,
      );
    }
    this.refs.set(ref, id);
    const sound = this.linkedSound(id)[0];
    if (sound) this.refs.set(`${ref}.audio`, sound.id);
  }

  named(): Record<string, string> {
    return Object.fromEntries(this.refs);
  }

  private resolve(idOrRef: string): string {
    if (!idOrRef.startsWith('$')) return idOrRef;
    const id = this.refs.get(idOrRef.slice(1));
    if (id) return id;
    const known = [...this.refs.keys()].map((key) => `$${key}`);
    throw new CommandError(
      'unknown_ref',
      `No earlier operation of this call is named "${idOrRef}". ${
        known.length
          ? `Known names: ${known.join(', ')}.`
          : 'Set "ref" on the operation that creates it.'
      }`,
    );
  }

  // --- things ---

  /** A clip, with its timeline opened so that every action finds it. */
  clip(idOrRef: string): { clip: Clip; track: Track } {
    const id = this.resolve(idOrRef);
    const { project } = this.store;
    const found = findClip(project, id);
    if (!found) {
      const ids: string[] = [];
      forEachProjectClip(project, (clip) => ids.push(clip.id));
      throw unknownId('clip', idOrRef, ids);
    }
    this.open(compIdOfClip(project, id) ?? null);
    this.targets.add(id);
    for (const partner of linkedPartnerIds(project, id)) this.targets.add(partner);
    return found;
  }

  /** Several clips, which must share a timeline: no action spans two. */
  clips(idsOrRefs: readonly string[]): { clip: Clip; track: Track }[] {
    const found = idsOrRefs.map((id) => this.clip(id));
    const homes = new Set(found.map(({ clip }) => compIdOfClip(this.store.project, clip.id)));
    if (homes.size > 1) {
      throw new CommandError(
        'mixed_timelines',
        'These clips are not on the same timeline. Send one operation per composition.',
      );
    }
    return found;
  }

  /** A clip that paints something. The sound half of a video does not. */
  picture(idOrRef: string): { clip: Clip; track: Track } {
    const found = this.clip(idOrRef);
    if (found.track.kind === 'video') return found;
    const { project } = this.store;
    const partner = linkedPartnerIds(project, found.clip.id).find(
      (id) => findClip(project, id)?.track.kind === 'video',
    );
    throw new CommandError(
      'not_a_picture',
      `Clip ${found.clip.id} is a sound clip. ${
        partner ? `Its picture is clip ${partner}.` : 'This operation needs a clip on a video track.'
      }`,
    );
  }

  /**
   * The clips that carry a clip's sound: the linked audio clips of a video, or
   * the clip itself. A linked picture is silent in the mix, so setting the
   * volume there would succeed and change nothing anyone can hear.
   */
  sound(idOrRef: string): Clip[] {
    const { clip } = this.clip(idOrRef);
    const linked = this.linkedSound(clip.id);
    return linked.length ? linked : [clip];
  }

  private linkedSound(id: string): Clip[] {
    const { project } = this.store;
    if (findClip(project, id)?.track.kind !== 'video') return [];
    return linkedPartnerIds(project, id).flatMap((partner) => {
      const found = findClip(project, partner);
      return found?.track.kind === 'audio' ? [found.clip] : [];
    });
  }

  track(idOrRef: string, kind?: Track['kind']): Track {
    const id = this.resolve(idOrRef);
    const { project } = this.store;
    const compId = compIdOfTrack(project, id);
    const track =
      compId === undefined ? undefined : tracksOf(project, compId).find((t) => t.id === id);
    if (compId === undefined || !track) {
      const all = this.timelines().flatMap((host) => tracksOf(project, host));
      throw unknownId('track', idOrRef, all.map((t) => `${t.id} (${t.kind})`));
    }
    if (kind && track.kind !== kind) {
      throw new CommandError(
        'wrong_track_kind',
        `Track ${id} holds ${track.kind === 'audio' ? 'sound' : 'pictures'}, and this needs ${
          kind === 'audio' ? 'an audio' : 'a video'
        } track.`,
      );
    }
    this.open(compId);
    return track;
  }

  /** A track something is about to be put on: never a locked one. */
  openTrack(idOrRef: string, kind: Track['kind']): Track {
    const track = this.track(idOrRef, kind);
    if (track.locked) throw lockedTrack(track);
    return track;
  }

  marker(idOrRef: string): Marker {
    const id = this.resolve(idOrRef);
    const { project } = this.store;
    for (const host of this.timelines()) {
      const marker = markersOf(project, host).find((m) => m.id === id);
      if (!marker) continue;
      this.open(host);
      return marker;
    }
    const all = this.timelines().flatMap((host) => markersOf(project, host));
    throw unknownId('marker', idOrRef, all.map((m) => m.id));
  }

  asset(id: string): MediaAsset {
    const { assets } = this.store;
    const asset = assets[id];
    if (asset) return asset;
    throw unknownId('asset', id, Object.values(assets).map((a) => `${a.id} (${a.file.name})`));
  }

  checkLut(id: string): void {
    const luts = this.store.project.luts ?? [];
    if (luts.some((lut) => lut.id === id)) return;
    throw unknownId('LUT', id, luts.map((lut) => `${lut.id} (${lut.name})`));
  }

  /** Every timeline of the project, its own first. */
  private timelines(): CompId[] {
    return [null, ...(this.store.project.comps ?? []).map((comp) => comp.id)];
  }

  // --- what the actions read ---

  /** The lanes of the timeline currently open, top to bottom. */
  tracks(): Track[] {
    return tracksOf(this.store.project, this.store.activeCompId);
  }

  /**
   * Open a timeline without the ceremony `openComp` has for a person: no seek,
   * nothing that would have to be undone afterwards.
   */
  private open(compId: CompId): void {
    if (this.store.activeCompId !== compId) useStore.setState({ activeCompId: compId });
  }

  select(ids: readonly string[]): void {
    useStore.setState({ selectedClipIds: [...ids], selectedClipId: ids.at(-1) ?? null });
  }

  /** Where the actions that work "at the playhead" should work. */
  playheadAt(ms: number): void {
    useStore.setState({ currentTimeMs: ms });
  }

  /** Change fields of one clip through the store, whatever was selected. */
  patch(clipId: string, change: (clip: Clip) => Partial<Clip>): void {
    this.select([clipId]);
    const found = findClip(this.store.project, clipId);
    // Worked out on the plain clip, not inside the action: there it would be
    // handed a draft, which cannot be cloned.
    if (found) this.store.updateClipCommitted(clipId, change(found.clip));
  }
}

export function lockedTrack(track: Track): CommandError {
  return new CommandError(
    'track_locked',
    `Track ${track.id}${track.name ? ` ("${track.name}")` : ''} is locked and this operation would change its clips. Leave it alone, or unlock it first with {"op":"update_track","track_id":"${track.id}","locked":false}.`,
    { track_id: track.id },
  );
}

export function unknownId(kind: string, id: string, valid: readonly string[]): CommandError {
  const more = valid.length - LISTED_IDS;
  const list = valid.slice(0, LISTED_IDS).join(', ');
  return new CommandError(
    'not_found',
    valid.length === 0
      ? `There is no ${kind} "${id}", and the project has none yet.`
      : `There is no ${kind} "${id}". Valid: ${list}${more > 0 ? `, and ${more} more (see get_project)` : ''}.`,
  );
}

/** The timeline an argument names: the project's own when it is left out. */
export function timelineArgument(id: string | undefined): CompId {
  if (!id) return null;
  const { project } = useStore.getState();
  if (!findComp(project, id)) {
    throw unknownId(
      'composition',
      id,
      (project.comps ?? []).map((comp) => `${comp.id} (${comp.name})`),
    );
  }
  return id;
}
