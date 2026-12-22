import * as z from 'zod';
import type { CommandResult } from '../protocol';
import { CommandError, type CommandContext, type EngineTool, type ToolAnnotations } from './define';
import { editTimeline } from './editTimeline';
import { inspectMedia, measureLoudness, previewFrames } from './media';
import { getClips, getProject, history, listOptions } from './read';

export { CommandError } from './define';

/** The engine tools, in the order an agent should discover them. */
export const TOOLS: readonly EngineTool[] = [
  getProject,
  getClips,
  editTimeline,
  history,
  previewFrames,
  inspectMedia,
  measureLoudness,
  listOptions,
];

const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

export function findTool(name: string): EngineTool {
  const tool = BY_NAME.get(name);
  if (tool) return tool;
  throw new CommandError(
    'unknown_tool',
    `There is no tool "${name}" here. Known tools: ${[...BY_NAME.keys()].join(', ')}. The editor and the Companion may be of different versions.`,
  );
}

/** Whether a tool can change the project, which a view-only session refuses. */
export function isMutating(tool: EngineTool): boolean {
  return !tool.annotations.readOnlyHint;
}

export async function runCommand(
  name: string,
  args: unknown,
  ctx: CommandContext,
): Promise<CommandResult> {
  return findTool(name).run(args, ctx);
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: unknown;
  annotations: ToolAnnotations;
}

/**
 * The tools as the Companion lists them, for `companion/schema/engine-tools.json`.
 * The schema of what goes in, so a field with a default is not a required one.
 */
export function toolDefinitions(): ToolDefinition[] {
  return TOOLS.map(({ name, title, description, input, annotations }) => ({
    name,
    title,
    description,
    inputSchema: z.toJSONSchema(input, { target: 'draft-2020-12', io: 'input' }),
    annotations,
  }));
}
