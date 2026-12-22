import * as z from 'zod';
import type { AgentInfo, CommandImage, CommandResult } from '../protocol';

/**
 * What an engine tool is, and the one way its arguments are checked.
 *
 * A tool is defined once, here in TypeScript, next to the store it drives. Its
 * schema is exported as JSON for the Companion to list, and the same schema
 * validates what comes back, so the two can never describe different tools.
 */

// Zod compiles object parsers with `new Function` when it may. The editor's CSP
// forbids it, and even the probe for it is reported as a violation.
z.config({ jitless: true });

/**
 * A refusal an agent can act on. `message` is read by a language model, so it
 * says what was wrong and what to send instead, not just that it failed.
 */
export class CommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'CommandError';
  }
}

/** What a tool is handed besides its arguments. */
export interface CommandContext {
  signal: AbortSignal;
  /** 0..1, with an optional line saying what is going on. */
  progress: (value: number, message?: string) => void;
  agent: AgentInfo;
}

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

export interface CommandOutput {
  data: unknown;
  images?: CommandImage[];
  mutated?: boolean;
}

export interface EngineTool {
  name: string;
  title: string;
  description: string;
  input: z.ZodType;
  annotations: ToolAnnotations;
  run: (args: unknown, ctx: CommandContext) => Promise<CommandResult>;
}

/**
 * Define a tool. The arguments are parsed before `run` sees them, with every
 * problem reported at once: an agent that gets them one by one spends one round
 * trip per typo.
 */
export function defineTool<S extends z.ZodType>(tool: {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations: ToolAnnotations;
  run: (args: z.output<S>, ctx: CommandContext) => Promise<CommandOutput> | CommandOutput;
}): EngineTool {
  return {
    ...tool,
    run: async (args, ctx) => tool.run(parseArguments(tool.input, args), ctx),
  };
}

export function parseArguments<S extends z.ZodType>(schema: S, args: unknown): z.output<S> {
  const parsed = schema.safeParse(args ?? {});
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map(describeIssue);
  throw new CommandError(
    'invalid_arguments',
    `Invalid arguments. ${problems.slice(0, 12).join(' ')}${problems.length > 12 ? ` And ${problems.length - 12} more.` : ''}`,
    { issues: problems },
  );
}

/** `operations[2].at_ms`, the way the agent wrote it. */
function pathOf(path: PropertyKey[]): string {
  return path.reduce<string>(
    (out, key) => (typeof key === 'number' ? `${out}[${key}]` : out ? `${out}.${String(key)}` : String(key)),
    '',
  );
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const where = pathOf(issue.path) || 'arguments';
  if (issue.code === 'unrecognized_keys') {
    return `${where}: unknown ${issue.keys.length > 1 ? 'properties' : 'property'} ${issue.keys.map((k) => `"${k}"`).join(', ')}.`;
  }
  if (issue.code === 'invalid_union' && 'discriminator' in issue && issue.discriminator) {
    const options = 'options' in issue && Array.isArray(issue.options) ? issue.options : [];
    return `${where}: unknown value. Use one of: ${options.map(String).join(', ')}.`;
  }
  return `${where}: ${issue.message.replace(/\.$/, '')}.`;
}

/** Throw when the request was cancelled. Called between steps of a long command. */
export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new CommandError('cancelled', 'The request was cancelled.');
}
