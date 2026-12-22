import * as z from 'zod';
import { useStore } from '../../store/store';
import { compDurationMs } from '../../model';
import { CommandError, defineTool } from './define';
import { describePlacement } from './describe';
import { idOrRef, round } from './fields';
import { CLIP_OPERATIONS } from './edit/clipOperations';
import { EditContext, lockedTrack, timelineArgument } from './edit/context';
import { deepEqual, diffClips, placedClips, sideEffects, violatedLocks } from './edit/diff';
import { LOOK_OPERATIONS } from './edit/lookOperations';
import type { Operation } from './edit/operation';
import { PROJECT_OPERATIONS } from './edit/projectOperations';
import { transact, whenIdle } from './edit/transaction';

export const OPERATIONS: readonly Operation[] = [
  ...CLIP_OPERATIONS,
  ...LOOK_OPERATIONS,
  ...PROJECT_OPERATIONS,
];
const BY_NAME = new Map(OPERATIONS.map((op) => [op.name, op]));

const MAX_OPERATIONS = 500;
/** Past this many clips the positions are in `get_project`, not in the reply. */
const LISTED_CLIPS = 200;
const LISTED_WARNINGS = 60;

const operationSchema = z.discriminatedUnion(
  'op',
  OPERATIONS.map((op) => op.schema) as unknown as [z.ZodObject, ...z.ZodObject[]],
);

const input = z.strictObject({
  operations: z
    .array(operationSchema)
    .min(1)
    .max(MAX_OPERATIONS)
    .describe('Applied in order, each seeing the result of the one before.'),
  composition_id: idOrRef()
    .optional()
    .describe('Composition that new clips, tracks and markers go into. Default: the main timeline.'),
  dry_run: z
    .boolean()
    .default(false)
    .describe('Work everything out and report it, but change nothing. The ids it reports are not real.'),
  summary: z
    .string()
    .max(120)
    .optional()
    .describe('What this edit does, in a few words, shown to the user next to an Undo button.'),
});

interface OperationReport {
  index: number;
  op: string;
  changed: boolean;
  [extra: string]: unknown;
}

function runOperation(
  op: Operation,
  args: Record<string, unknown>,
  index: number,
  edit: EditContext,
): { report: OperationReport; touched: string[]; warnings: string[] } {
  const start = useStore.getState();
  const before = placedClips(start.project);
  edit.begin();
  // Each operation is a gesture of its own, so that overlaps are settled before
  // the next one reads the timeline, by the code that settles a person's drag.
  start.beginGesture();
  const { info } = op.run(args, edit) ?? {};
  useStore.getState().endGesture();

  const { project, assets } = useStore.getState();
  const [violated] = op.ignoresLocks ? [] : violatedLocks(start.project, project);
  if (violated) throw lockedTrack(violated);

  const after = placedClips(project);
  const diff = diffClips(before, after);
  const changed = assets !== start.assets || !deepEqual(start.project, project);
  const warnings = [
    ...edit.notes,
    ...sideEffects(before, after, diff, {
      targets: edit.targets,
      ripples: op.ripples(args),
      overlaps: op.overlaps,
    }),
    ...(changed ? [] : ['This operation changed nothing: things were already that way.']),
  ];
  return {
    report: {
      index,
      op: op.name,
      changed,
      ...(diff.created.length ? { created: diff.created } : {}),
      ...(diff.removed.length ? { removed: diff.removed } : {}),
      ...info,
    },
    touched: [...diff.created, ...diff.changed],
    warnings: warnings.map((text) => `operations[${index}] ${op.name}: ${text}`),
  };
}

/** "trim_clip x3, add_text": what the user is told when the agent said nothing. */
export function summarize(operations: readonly { op: string }[]): string {
  const counts = new Map<string, number>();
  for (const { op } of operations) counts.set(op, (counts.get(op) ?? 0) + 1);
  const names = [...counts].map(([op, n]) => `${op.replaceAll('_', ' ')}${n > 1 ? ` x${n}` : ''}`);
  return names.length > 4 ? `${names.slice(0, 4).join(', ')}, ...` : names.join(', ');
}

export const editTimeline = defineTool({
  name: 'edit_timeline',
  title: 'Edit the timeline',
  description: `Change the project: one call, any number of operations, one undo step. If any operation fails nothing is applied, and the error names it.

Times are milliseconds on the timeline unless a field says otherwise. Positions and sizes are fractions of the frame (0.5 is the middle). Tracks are listed top to bottom and the top one is drawn over the others.

An operation can name what it creates with "ref", and later ones use "$name" as an id:
{"operations":[{"op":"add_clip","asset_id":"a1","source_in_ms":2000,"source_out_ms":5000,"ref":"intro"},{"op":"set_audio","clip_ids":["$intro"],"volume_db":-6},{"op":"add_text","text":"Hello","at_ms":500,"duration_ms":2000,"y":0.8}]}

Two clips that overlap on a track crossfade. The reply gives the resulting position of every clip that changed and warns about what was not asked for, such as a clip pushed aside: read the warnings.`,
  input,
  annotations: { readOnlyHint: false, destructiveHint: true },
  run: async ({ operations, composition_id, dry_run }, ctx) => {
    await whenIdle(ctx.signal);
    const home = timelineArgument(composition_id);
    const edit = new EditContext(home);
    const reports: OperationReport[] = [];
    const warnings: string[] = [];
    const touched = new Set<string>();

    const { value, changed } = transact(
      () => {
        operations.forEach((raw, index) => {
          const args = raw as Record<string, unknown> & { op: string };
          try {
            const result = runOperation(BY_NAME.get(args.op)!, args, index, edit);
            reports.push(result.report);
            warnings.push(...result.warnings);
            for (const id of result.touched) touched.add(id);
          } catch (err) {
            throw blame(err, index, args.op);
          }
        });
        const { project } = useStore.getState();
        const placed = placedClips(project);
        const clips = [...touched].flatMap((id) => {
          const found = placed.get(id);
          return found ? [describePlacement(found.clip, found.track)] : [];
        });
        return { clips, durationMs: round(compDurationMs(project, home)) };
      },
      { dryRun: dry_run },
    );

    const refs = edit.named();
    return {
      data: {
        applied: changed && !dry_run,
        ...(dry_run ? { dry_run: true, would_change: changed } : {}),
        operations: reports,
        ...(Object.keys(refs).length ? { created: refs } : {}),
        clips: value.clips.slice(0, LISTED_CLIPS),
        ...(value.clips.length > LISTED_CLIPS
          ? { more_clips_changed: value.clips.length - LISTED_CLIPS }
          : {}),
        duration_ms: value.durationMs,
        warnings: warnings.slice(0, LISTED_WARNINGS),
        ...(warnings.length > LISTED_WARNINGS
          ? { more_warnings: warnings.length - LISTED_WARNINGS }
          : {}),
      },
      mutated: changed && !dry_run,
    };
  },
});

/** Say which operation a refusal came from. An unforeseen error is one too. */
function blame(err: unknown, index: number, op: string): CommandError {
  const where = `operations[${index}] (${op}): `;
  const rolledBack = ' Nothing was applied.';
  if (err instanceof CommandError) {
    return new CommandError(err.code, `${where}${err.message}${rolledBack}`, {
      ...(err.details as object | undefined),
      operation: index,
      op,
    });
  }
  return new CommandError(
    'operation_failed',
    `${where}${err instanceof Error ? err.message : String(err)}.${rolledBack}`,
    { operation: index, op },
    { cause: err },
  );
}
