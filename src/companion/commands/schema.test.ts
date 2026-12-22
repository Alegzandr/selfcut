import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ToolDefinition } from './index';

let definitions: ToolDefinition[];

beforeAll(async () => {
  const g = globalThis as { document?: unknown };
  g.document ??= { documentElement: {} };
  definitions = (await import('./index')).toolDefinitions();
});

describe('companion/schema/engine-tools.json', () => {
  it('is what the code defines', async () => {
    const path = new URL('../../../companion/schema/engine-tools.json', import.meta.url);
    const written = JSON.parse(await readFile(path, 'utf8')) as unknown;
    expect(written, 'stale: run `npm run companion:schema`').toEqual(
      JSON.parse(JSON.stringify(definitions)),
    );
  });

  it('describes every tool the way MCP lists one', () => {
    for (const tool of definitions) {
      expect(tool.name).toMatch(/^[a-z][a-z_]*$/);
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.description.length).toBeGreaterThan(40);
    }
  });

  it('describes every operation of edit_timeline', () => {
    const edit = definitions.find((tool) => tool.name === 'edit_timeline')!;
    const { operations } = (edit.inputSchema as {
      properties: { operations: { items: { oneOf: { description?: string }[] } } };
    }).properties;
    for (const op of operations.items.oneOf) expect(op.description).toBeTruthy();
  });
});
