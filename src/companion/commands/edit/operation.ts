import * as z from 'zod';
import type { Track } from '../../../types';
import { idOrRef } from '../fields';
import type { EditContext } from './context';

/** What an operation answers, besides what the project diff already shows. */
export interface OperationResult {
  /** Extra facts the agent cannot read off the clips, merged into its result. */
  info?: Record<string, unknown>;
}

export interface Operation {
  name: string;
  schema: z.ZodObject;
  /** Moving the clips downstream is the point, not a side effect to report. */
  ripples: (args: Record<string, unknown>) => boolean;
  /** Opening an overlap is the point. */
  overlaps: boolean;
  /** Applies to the whole project, locked tracks included, as it does in the editor. */
  ignoresLocks: boolean;
  run: (args: Record<string, unknown>, edit: EditContext) => OperationResult | void;
}

/**
 * One edit an agent can ask for. `run` drives the store's own actions and never
 * writes the project itself: what a clip does when it is trimmed, moved or
 * split is decided in one place, for agents and people alike.
 */
export function operation<S extends z.ZodRawShape>(def: {
  name: string;
  description: string;
  fields: S;
  /** A rule across fields: the message to refuse with, or null when it holds. */
  check?: (args: z.output<z.ZodObject<S>>) => string | null;
  ripples?: boolean | ((args: z.output<z.ZodObject<S>>) => boolean);
  overlaps?: boolean;
  ignoresLocks?: boolean;
  run: (args: z.output<z.ZodObject<S>>, edit: EditContext) => OperationResult | void;
}): Operation {
  const { check, ripples = false } = def;
  const base = z.strictObject({ op: z.literal(def.name), ...def.fields });
  const schema = check
    ? base.superRefine((args, ctx) => {
        const problem = check(args as unknown as z.output<z.ZodObject<S>>);
        if (problem) ctx.addIssue({ code: 'custom', message: problem });
      })
    : base;
  return {
    name: def.name,
    schema: schema.describe(def.description) as unknown as z.ZodObject,
    ripples:
      typeof ripples === 'function'
        ? (ripples as (args: Record<string, unknown>) => boolean)
        : () => ripples,
    overlaps: def.overlaps ?? false,
    ignoresLocks: def.ignoresLocks ?? false,
    run: def.run as Operation['run'],
  };
}

export const clipIds = () => z.array(idOrRef()).min(1).max(500);

/** "Give at least one of these", for the operations made of optional fields. */
export function needsOneOf(...fields: string[]): (args: Record<string, unknown>) => string | null {
  return (args) =>
    fields.some((field) => args[field] !== undefined)
      ? null
      : `set at least one of ${fields.join(', ')}`;
}

/**
 * A track opened for what is about to be put on it. Pictures go on top, where
 * they are seen, and sound at the bottom, where its order means nothing.
 */
export function newTrack(edit: EditContext, kind: Track['kind']): Track {
  const before = new Set(edit.tracks().map((t) => t.id));
  edit.store.addTrack(kind);
  const track = edit.tracks().find((t) => !before.has(t.id))!;
  if (kind === 'video') moveTrackTo(edit, track.id, 0);
  return edit.tracks().find((t) => t.id === track.id)!;
}

export function moveTrackTo(edit: EditContext, trackId: string, index: number): void {
  const at = () => edit.tracks().findIndex((t) => t.id === trackId);
  const goal = Math.min(index, edit.tracks().length - 1);
  while (at() > goal) edit.store.moveTrack(trackId, -1);
  while (at() < goal) edit.store.moveTrack(trackId, 1);
}

/** The track a `track_id` argument means, `"new"` included. */
export function targetTrack(
  edit: EditContext,
  trackId: string | undefined,
  kind: Track['kind'],
): string | undefined {
  if (trackId === undefined) return undefined;
  return trackId === 'new' ? newTrack(edit, kind).id : edit.openTrack(trackId, kind).id;
}

export const trackTarget = (kind: string) =>
  idOrRef().describe(`${kind} track to use, or "new" for a track of its own.`);
