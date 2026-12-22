#!/usr/bin/env node
/**
 * The documentation's screenshots, in every language it is written in.
 *
 *   npm run dev                          # in another terminal
 *   node scripts/docs/screenshots.mjs    # all of them, or only those named
 *
 * Each one starts from an empty project and generated footage (`media.mjs`),
 * drives the real editor, and is cut to the part the page talks about. Output:
 * `public/docs-images/<lang>/<name>.webp`, and the size to reserve for each in
 * `src/docs/images.json`, which the pages read at build time.
 *
 * Needs `ffmpeg` on the PATH. Environment: `DOCS_URL` when the dev server is
 * not on port 5173, `DOCS_CHROME` for a Chromium that Playwright did not
 * install, `DOCS_MEDIA` to keep the footage between two runs, `DOCS_OUT` to
 * write the pictures elsewhere.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

import { MEDIA_NAMES, makeMedia } from './media.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = process.env.DOCS_OUT ?? path.join(ROOT, 'public/docs-images');
const MANIFEST = path.join(ROOT, 'src/docs/images.json');
const URL_BASE = process.env.DOCS_URL ?? 'http://localhost:5173';
const LANGS = { en: 'en-US', fr: 'fr-FR' };
/** Width of the track headers, where the timeline's time zero is. */
const HEADER = 192;

/** Run `fn(state, arg)` in the running editor. `state` is a snapshot: an edit shows in the next call. */
const store = (page, fn, arg) =>
  page.evaluate(
    async ([source, value]) => {
      const loaded = performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .find((name) => new URL(name).pathname === '/src/store/store.ts');
      const { useStore } = await import(loaded ?? '/src/store/store.ts');
      return (0, eval)(`(${source})`)(useStore.getState(), value);
    },
    [fn.toString(), arg],
  );

/** Numbered badges, laid over the page just before the picture is taken. */
const mark = (page, points) =>
  page.evaluate((list) => {
    for (const [i, [x, y, size = 24]] of list.entries()) {
      const badge = document.createElement('div');
      badge.textContent = String(i + 1);
      badge.style.cssText = `position:fixed;z-index:9999;left:${x - size / 2}px;top:${y - size / 2}px;width:${size}px;height:${size}px;border-radius:50%;display:grid;place-items:center;background:#ffd23f;color:#18181b;font:700 ${size * 0.58}px/1 system-ui;box-shadow:0 0 0 2px #18181b;pointer-events:none`;
      document.body.append(badge);
    }
  }, points);

const settle = (page, ms = 700) => page.waitForTimeout(ms);
const at = (ms, scale = 60) => HEADER + (ms * scale) / 1000;
const seek = (page, ms) => store(page, (s, t) => s.seek(t), ms);
/** The first clip of a track, counted from the top, or the one at `index`. */
const pick = (page, track, index = 0) =>
  store(page, (s, [t, i]) => {
    const clips = [...s.project.tracks[t].clips].sort((a, b) => a.timelineStartMs - b.timelineStartMs);
    s.selectClip(clips[i].id);
    return clips[i].id;
  }, [track, index]);
/** Bring an element to the top of the pane that scrolls it. */
const reveal = (locator) => locator.first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
const box = async (locator, pad = 0) => {
  const b = await locator.first().boundingBox();
  return { x: b.x - pad, y: b.y - pad, width: b.width + 2 * pad, height: b.height + 2 * pad };
};

/**
 * One entry per picture. `files` are the clips to import, `size` the window.
 * `run` arranges the editor and returns the rectangle to keep.
 */
const SHOTS = {
  areas: {
    files: ['interview', 'valley'], size: [1180, 760],
    async run(page) {
      await pick(page, 0);
      await settle(page, 1200);
      await mark(page, [[430, 48, 38], [110, 330, 38], [270, 340, 38], [1035, 340, 38], [760, 421, 38], [600, 700, 38]]);
      return { x: 0, y: 0, width: 1180, height: 760 };
    },
  },
  timeline: {
    files: ['interview'], size: [1000, 760],
    async run(page) {
      await store(page, (s) => { s.trimClip(s.project.tracks[0].clips[0].id, 'end', 8000); });
      await seek(page, 5000);
      await page.keyboard.press('m');
      await seek(page, 6500);
      const id = await pick(page, 0);
      await store(page, (s, clip) => s.updateClipCommitted(clip, { fadeInMs: 800 }), id);
      await settle(page);
      const clip = await box(page.locator(`[data-clip-id="${id}"]`));
      const ruler = clip.y - 14;
      const mid = clip.y + clip.height / 2;
      await mark(page, [
        [at(6500) + 24, ruler - 26], [at(5000) + 24, ruler - 26], [at(2700), ruler], [clip.x + 24, mid + 14],
        [clip.x + 74, clip.y + 24], [at(3800), mid], [clip.x + 28, clip.y + clip.height + 36], [100, mid - 5],
      ]);
      return { x: 0, y: ruler - 44, width: 760, height: 188 };
    },
  },
  inspector: {
    files: ['interview'], size: [1100, 1500],
    async run(page) {
      await pick(page, 0);
      await settle(page);
      return page.pane(286);
    },
  },
  toolbar: {
    files: ['interview'], size: [1100, 900], aspect: '9:16',
    async run(page) {
      await store(page, (s) => { s.selectClip(null); s.setPreviewGuides('social'); });
      await settle(page, 1200);
      const canvas = await box(page.locator('[data-preview-canvas]'));
      const names = ['select', 'hand', 'zoom'].map((tool) => page.t(`preview.tool.${tool}`));
      const points = [];
      for (const name of names) {
        const b = await box(page.getByRole('button', { name, exact: true }));
        points.push([b.x + b.width / 2, b.y + b.height + 14]);
      }
      const last = points.at(-1);
      points.push([last[0] + 30, last[1]], [last[0] + 60, last[1]], [last[0] + 97, last[1]], [last[0] + 127, last[1]]);
      await mark(page, points.map(([x, y]) => [x, y, 20]));
      return { x: 224, y: canvas.y - 4, width: canvas.x + canvas.width - 224 + 60, height: canvas.height + 8 };
    },
  },
  scopes: {
    files: ['interview'], size: [1200, 1000],
    async run(page) {
      await store(page, (s) => { s.selectClip(null); s.setScopesMode('waveform'); });
      await settle(page, 1500);
      return page.pane(620);
    },
  },
  keyframes: {
    files: ['valley'], size: [1100, 900],
    async run(page) {
      const id = await pick(page, 0);
      await store(page, (s, clip) => {
        for (const [t, scale, x] of [[1000, 1, 0.5], [4000, 1.4, 0.35], [7000, 1.4, 0.65]]) {
          s.seek(t);
          if (t === 1000) { s.toggleClipKeyframe(clip, 'scale', t); s.toggleClipKeyframe(clip, 'x', t); }
          s.updateClipTransformLive(clip, { scale }, t);
          s.updateClipTransformLive(clip, { x }, t);
        }
        s.toggleTrackExpanded(s.project.tracks[0].id);
      }, id);
      await settle(page);
      const lanes = await box(page.locator('[data-rowbg]'));
      return { x: 0, y: lanes.y - 42, width: 740, height: lanes.height + 42 };
    },
  },
  curves: {
    files: ['valley'], size: [1100, 900],
    async run(page) {
      const id = await pick(page, 0);
      await store(page, (s, clip) => {
        s.seek(1000); s.toggleClipKeyframe(clip, 'scale', 1000);
        s.seek(4000); s.updateClipTransformLive(clip, { scale: 1.4 }, 4000);
        s.toggleTrackExpanded(s.project.tracks[0].id);
      }, id);
      await store(page, (s, clip) => { s.setSelectedKeyframes([{ clipId: clip, prop: 'scale', t: 1000 }]); s.setCurveEditorOpen(true); }, id);
      await settle(page);
      const graph = await box(page.getByRole('img', { name: page.t('timeline.curveEditor') }));
      return { x: graph.x - 14, y: graph.y - 34, width: graph.width + 18, height: graph.height + 100 };
    },
  },
  blur: {
    files: ['interview'], size: [1180, 860],
    async run(page) {
      await pick(page, 0);
      await page.getByRole('button', { name: page.t('inspector.group.areas'), exact: false }).first().click();
      await settle(page, 400);
      await page.getByRole('button', { name: page.t('inspector.redaction.add.aria') }).first().click();
      const c = await box(page.locator('[data-preview-canvas]'));
      await page.mouse.move(c.x + c.width * 0.5, c.y + c.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(c.x + c.width * 0.465, c.y + c.height * 0.4, { steps: 6 });
      await page.mouse.up();
      await settle(page, 1500);
      await reveal(page.locator('[data-inspector-group="areas"]'));
      await settle(page, 400);
      return page.pane(956);
    },
  },
  ramp: {
    files: ['game'], size: [1100, 1160],
    async run(page) {
      const id = await pick(page, 0);
      await store(page, (s, clip) => s.trimClip(clip, 'end', 6000), id);
      const preset = page.getByRole('button', { name: page.t('inspector.speed.ramp.highlight') });
      await preset.first().click();
      await settle(page, 500);
      await reveal(page.locator('[data-inspector-group="timing"]'));
      await settle(page, 400);
      return page.pane(286);
    },
  },
  subtitles: {
    files: ['interview'], size: [1180, 900],
    async run(page) {
      await store(page, (s, lines) => {
        s.selectClip(null);
        s.addSubtitleClips(lines.map((text, i) => ({ text, startMs: 500 + i * 3000, endMs: 3200 + i * 3000 })));
        s.seek(1500); s.setInspectorTab('subtitles'); s.setInspectorOpen(true);
      }, page.lang === 'fr'
        ? ['Bonjour, moi c’est Alexandre.', 'Aujourd’hui, trois idées pour mieux filmer.', 'La première tient dans la main.']
        : ['Hello, I’m Alexandre.', 'Today, three ideas to film better.', 'The first one fits in your hand.']);
      await settle(page, 1500);
      return page.pane(956);
    },
  },
  track: {
    files: ['interview'], size: [1000, 760],
    async run(page) {
      await store(page, (s) => { s.selectClip(null); s.setTrackHeightPx(104); s.setTrackHeaderWidthPx(300); });
      await settle(page);
      const row = await box(page.locator('[data-rowbg]'));
      const buttons = await page.evaluate((y) => [...document.querySelectorAll('button')]
        .map((b) => b.getBoundingClientRect()).filter((r) => r.x < 300 && r.y > y && r.y < y + 30 && r.width > 8)
        .map((r) => [r.x + r.width / 2, y - 10, 17]), row.y);
      const sliders = await page.evaluate((y) => [...document.querySelectorAll('input[type=range]')]
        .map((b) => b.getBoundingClientRect()).filter((r) => r.x < 300 && r.y > y && r.y < y + 100)
        .map((r) => [r.x + r.width / 3, r.y + r.height / 2, 17]), row.y);
      const [, last] = sliders;
      await mark(page, [...buttons, ...sliders, [last[0], last[1] + 17, 17]]);
      return { x: 0, y: row.y - 22, width: 420, height: row.height + 22 };
    },
  },
  phone: {
    files: ['interview'], size: [390, 760], touch: true, aspect: '9:16',
    async run(page) {
      await pick(page, 0);
      await settle(page, 1500);
      return { x: 0, y: 0, width: 390, height: 760 };
    },
  },
  nest: {
    files: ['interview', 'valley'], size: [1100, 860],
    async run(page) {
      await store(page, (s) => { s.addTextClip(); });
      await store(page, (s) => { s.openComp(s.precompose(s.project.tracks.flatMap((t) => t.clips.map((c) => c.id)))); });
      await settle(page, 1500);
      const crumb = await box(page.getByRole('navigation', { name: page.t('comp.breadcrumb') }));
      return { x: 0, y: crumb.y - 6, width: 740, height: 264 };
    },
  },
  effects: {
    files: ['interview'], size: [1180, 1240],
    async run(page) {
      await pick(page, 0);
      await store(page, (s) => { s.setLibraryTab('effects'); s.setLibraryOpen(true); });
      await settle(page);
      return { x: 0, y: 80, width: 226, height: 520 };
    },
  },
  stream: {
    files: ['game'], size: [1100, 900], aspect: '9:16',
    async run(page) {
      const id = await pick(page, 0);
      await store(page, (s, clip) => { s.applyStreamLayout(clip); }, id);
      await store(page, (s) => { s.setCropEditing(false); s.selectClip(null); });
      await seek(page, 6000);
      await settle(page, 1500);
      const canvas = await box(page.locator('[data-preview-canvas]'));
      return { x: canvas.x - 40, y: canvas.y - 4, width: canvas.width + 80, height: canvas.height + 8 };
    },
  },
  pen: {
    files: ['valley'], size: [1180, 900],
    async run(page) {
      await pick(page, 0);
      await page.keyboard.press('Escape');
      await pick(page, 0);
      await page.getByRole('button', { name: page.t('preview.tool.pen.name') }).click();
      await settle(page, 400);
      const c = await box(page.locator('[data-preview-canvas]'));
      const pt = (x, y) => [c.x + c.width * x, c.y + c.height * y];
      for (const [x, y] of [[0.24, 0.62], [0.36, 0.4], [0.475, 0.2]]) { await page.mouse.click(...pt(x, y)); await settle(page, 420); }
      await page.mouse.move(...pt(0.6, 0.42)); await page.mouse.down();
      await page.mouse.move(...pt(0.64, 0.52), { steps: 5 }); await page.mouse.up();
      await page.mouse.move(...pt(0.62, 0.62));
      await settle(page, 400);
      return { x: c.x - 4, y: c.y - 4, width: c.width + 8, height: c.height + 8 };
    },
  },
  export: {
    files: ['interview'], size: [1100, 960], aspect: '9:16',
    async run(page) {
      await store(page, (s) => { s.selectClip(null); s.setNotice(null); s.setExportOpen(true); });
      await settle(page, 1500);
      return box(page.getByRole('dialog'), 0);
    },
  },
};

async function take(browser, media, lang, name) {
  const { files, size, aspect, touch, run } = SHOTS[name];
  const t = JSON.parse(fs.readFileSync(path.join(ROOT, `src/i18n/locales/${lang}.json`), 'utf8'));
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    deviceScaleFactor: 2,
    locale: LANGS[lang],
    ...(touch ? { hasTouch: true, isMobile: true } : {}),
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.lang = lang;
    page.t = (key) => {
      if (!t[key]) throw new Error(`no editor string "${key}"`);
      return t[key];
    };
    // From the preview to the inspector, `height` px from the top of both.
    page.pane = async (width) => {
      const canvas = await box(page.locator('[data-preview-canvas]'));
      return { x: size[0] - width, y: 80, width, height: canvas.y + canvas.height + 6 - 80 };
    };
    await page.goto(`${URL_BASE}/app/`);
    await page.waitForSelector('input[type=file]', { state: 'attached', timeout: 90_000 });
    await page.setInputFiles('input[type=file]', files.map((file) => media[lang][file]));
    await page.waitForSelector('[data-clip-id]', { timeout: 60_000 });
    // Waveforms and thumbnails.
    await settle(page, 3500);
    if (aspect) await store(page, (s, a) => s.setAspectRatio(a), aspect);
    // A machine without graphics acceleration shows a banner no reader will see.
    const banner = page.getByRole('button', { name: page.t('gpu.dismiss') });
    if (await banner.count()) await banner.click();
    await store(page, (s) => { s.setNotice(null); s.seek(1500); });
    const clip = await run(page);
    await store(page, (s) => s.setNotice(null));
    const png = path.join(os.tmpdir(), `docs-${lang}-${name}.png`);
    await page.screenshot({ path: png, clip });
    const webp = path.join(OUT, lang, `${name}.webp`);
    fs.mkdirSync(path.dirname(webp), { recursive: true });
    // Twice the size it is shown at, up to what a phone or a 2x screen can use.
    const width = Math.round(Math.min(clip.width * 2, 1400));
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', png,
      '-vf', `scale=${width}:-2:flags=lanczos`, '-c:v', 'libwebp', '-quality', '74', '-compression_level', '6', webp]);
    fs.rmSync(png);
    return [Math.round(clip.width), Math.round(clip.height)];
  } finally {
    await context.close();
  }
}

const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : Object.keys(SHOTS);
const browser = await chromium.launch(
  process.env.DOCS_CHROME ? { executablePath: process.env.DOCS_CHROME } : { channel: 'chromium' },
);
const dir = process.env.DOCS_MEDIA ?? fs.mkdtempSync(path.join(os.tmpdir(), 'docs-media-'));
const made = await makeMedia(browser, dir);
// Under the names a reader of that language sees in the pictures.
const media = Object.fromEntries(
  Object.entries(MEDIA_NAMES).map(([lang, files]) => [
    lang,
    Object.fromEntries(
      Object.entries(files).map(([key, name]) => {
        const target = path.join(dir, lang, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (!fs.existsSync(target)) fs.copyFileSync(made[key], target);
        return [key, target];
      }),
    ),
  ]),
);

const sizes = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : {};
/** After each picture: a run cut short must not leave files without their size. */
function writeManifest() {
  const lines = Object.entries(sizes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, [w, h]]) => `  ${JSON.stringify(key)}: [${w}, ${h}]`);
  fs.writeFileSync(MANIFEST, `{\n${lines.join(',\n')}\n}\n`);
}
for (const name of names) {
  for (const lang of Object.keys(LANGS)) {
    sizes[`${lang}/${name}`] = await take(browser, media, lang, name);
    writeManifest();
    console.log(lang, name, sizes[`${lang}/${name}`].join('x'));
  }
}
await browser.close();
