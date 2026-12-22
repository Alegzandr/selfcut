/**
 * Write companion/schema/engine-tools.json: the engine tools as the Companion
 * lists them to agents. `src/companion/commands` is their only definition, and
 * `src/companion/commands/schema.test.ts` fails when this file lags behind it.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../..', import.meta.url));
const out = fileURLToPath(new URL('../../companion/schema/engine-tools.json', import.meta.url));

// The tools stand on the editor's store, which looks for a page to put its
// language on. There is none here, and the schemas do not depend on it.
globalThis.document ??= { documentElement: {} };

const server = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { toolDefinitions } = await server.ssrLoadModule('/src/companion/commands/index.ts');
  const tools = toolDefinitions();
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(tools, null, 2)}\n`);
  console.log(`${relative(root, out)}: ${tools.length} tools`);
} finally {
  await server.close();
}
