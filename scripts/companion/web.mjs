/**
 * Build the editor for the Companion: `companion/web`, which companion/build.rs
 * embeds in the binary for the headless engine page.
 *
 * It is the same build as the site, minus what that page never asks for. The
 * landing pages and their chunks are nobody's business there. The wasm runtimes
 * are tens of megabytes against the few the whole binary weighs, and native
 * ffmpeg does their job. The service worker only adds headers the Companion
 * sends itself.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const target = path.join(root, 'companion', 'web');

/** Files at the root of the site that the page's head points at. */
const ROOT_FILES = [
  'manifest.webmanifest',
  'favicon.ico',
  'favicon-16.png',
  'favicon-32.png',
  'icon-192.png',
  'apple-touch-icon.png',
];

// Not `dist`: a dev server or a preview may be serving that one.
const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'selfcut-web-'));
try {
  build();
  const files = [
    'app/index.html',
    ...reachableAssets(),
    // All of them: a title rendered by the engine has to look like the one in
    // the tab, whichever face it is set in.
    ...fs.readdirSync(path.join(dist, 'fonts')).map((file) => `fonts/${file}`),
    ...ROOT_FILES,
  ];
  fs.rmSync(target, { recursive: true, force: true });
  let bytes = 0;
  for (const file of files) {
    const to = path.join(target, file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(dist, file), to);
    bytes += fs.statSync(to).size;
  }
  console.log(`companion/web: ${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
} finally {
  fs.rmSync(dist, { recursive: true, force: true });
}

function build() {
  const astro = path.join(root, 'node_modules', 'astro', 'bin', 'astro.mjs');
  // The binary serves from the root of its own origin, whatever the site does.
  const env = { ...process.env };
  delete env.VITE_BASE;
  const { status, error } = spawnSync(process.execPath, [astro, 'build', '--outDir', dist], {
    cwd: root,
    stdio: 'inherit',
    env,
  });
  if (error) throw error;
  if (status !== 0) throw new Error(`astro build failed (${status})`);
}

/**
 * Everything the editor's document can end up loading from /assets/, followed
 * by name. Names carry a content hash, so finding one in a file means a
 * reference to it, whether an import, a worker URL or a preload list.
 */
function reachableAssets() {
  const assets = fs.readdirSync(path.join(dist, 'assets'));
  const found = new Set();
  const queue = ['app/index.html'];
  while (queue.length > 0) {
    const text = fs.readFileSync(path.join(dist, queue.pop()), 'utf8');
    for (const asset of assets) {
      if (found.has(asset) || !text.includes(asset)) continue;
      found.add(asset);
      if (/\.(?:js|css)$/.test(asset)) queue.push(`assets/${asset}`);
    }
  }
  if (found.size === 0) throw new Error('the editor references no assets: did its build change?');
  return [...found].sort().map((asset) => `assets/${asset}`);
}
