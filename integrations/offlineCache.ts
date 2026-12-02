import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Tell the service worker what this build is made of.
 *
 * `public/coop-sw.js` keeps an offline copy of the editor (see its header). It
 * cannot discover the build's file names on its own, and it has to change byte
 * for byte whenever they do - that difference is the only thing that makes a
 * browser install the new worker. So the built copy gets three things written
 * into it:
 *
 *  - `precache`: what a first visit fetches up front so the second one works
 *    with no network. The editor document, its scripts and styles, the UI
 *    fonts. Not the wasm runtimes: those are tens of megabytes each, wanted by
 *    a minority of sessions, and cached the first time they are actually used.
 *  - `assets`: every hashed file of this build, so the worker can drop the
 *    ones a previous build left behind.
 *  - `staticRev`: a hash over the unhashed runtime files. Their URLs do not
 *    change when their contents do, so the bucket they are kept in is named
 *    after this instead.
 */

const SW_FILE = 'coop-sw.js';
const BUILD_BLOCK = /\/\* __BUILD_START__ \*\/[\s\S]*?\/\* __BUILD_END__ \*\//;

/** Directories of unhashed files the worker caches on use. Mirrors STATIC_PATHS
 * in the worker; only their contents matter here, for the revision. */
const STATIC_DIRS = ['ffmpeg', 'ffmpeg-mt', 'onnxruntime', 'fonts'];

/** The faces the editor's own interface is set in. The others are title fonts,
 * fetched when a text clip first asks for one. */
const UI_FONT = /^madefor-.*\.woff2$/;

const PRECACHED_ASSET = /\.(?:js|css)$/;

function walk(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory()
      ? walk(full, base)
      : [path.relative(base, full).split(path.sep).join('/')];
  });
}

export function offlineCache(): AstroIntegration {
  return {
    name: 'selfcut:offline-cache',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const dist = fileURLToPath(dir);
        const swPath = path.join(dist, SW_FILE);
        const source = await fs.promises.readFile(swPath, 'utf8');
        // Fail the build rather than ship a worker that silently caches nothing.
        if (!BUILD_BLOCK.test(source)) {
          throw new Error(`[offline-cache] ${SW_FILE} has no __BUILD_START__/__BUILD_END__ block`);
        }

        const assets = walk(path.join(dist, 'assets'))
          .sort()
          .map((file) => `assets/${file}`);

        const hash = createHash('sha256');
        for (const sub of STATIC_DIRS) {
          for (const file of walk(path.join(dist, sub)).sort()) {
            hash.update(`${sub}/${file}\0`);
            hash.update(await fs.promises.readFile(path.join(dist, sub, file)));
          }
        }
        const staticRev = hash.digest('hex').slice(0, 12);

        const fonts = walk(path.join(dist, 'fonts'))
          .filter((file) => UI_FONT.test(file))
          .sort()
          .map((file) => `fonts/${file}`);

        const precache = [
          'app/',
          ...assets.filter((file) => PRECACHED_ASSET.test(file)),
          ...fonts,
          'manifest.webmanifest',
          'icon-192.png',
        ];

        const block = [
          '/* __BUILD_START__ */',
          `const BUILD = ${JSON.stringify({ precache, assets, staticRev })};`,
          '/* __BUILD_END__ */',
        ].join('\n');
        await fs.promises.writeFile(swPath, source.replace(BUILD_BLOCK, () => block));
        logger.info(
          `${SW_FILE} -> ${precache.length} precached, ${assets.length} assets, static ${staticRev}`,
        );
      },
    },
  };
}
