import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './test';
import { appModuleUrl } from './appModule';

/**
 * What the motion blur actually renders.
 *
 * A blur that is merely plausible passes the eye on a still and falls apart in
 * motion, so the engine is held to a ground truth: the same scene drawn at many
 * instants of the exposure and averaged in linear light, which is what a camera
 * records. The rest checks that both render paths go through it and agree.
 */

const FIXTURE_MP4 = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'clip.mp4');

test.beforeEach(async ({ page }) => {
  await page.goto('/app/');
  await expect(page.locator('canvas').first()).toBeVisible();
});

type Scene = 'object' | 'still' | 'cut';

/** Render the middle frame of a drawn scene, and score it. PSNR in dB. */
async function render(page: import('@playwright/test').Page, scene: Scene) {
  const url = await appModuleUrl(page, '/src/preview/motionBlur.ts');
  return page.evaluate(
    async ({ mod, kind }) => {
      const { renderMotionBlur } = (await import(mod)) as {
        renderMotionBlur: (req: unknown) => OffscreenCanvas | null;
      };
      const W = 480;
      const H = 270;
      const make = () =>
        new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;

      // Blotches at every scale, from a fixed seed: something to track.
      const texture = (seed: number, hue: number) => {
        const g = make();
        let s = seed;
        const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
        g.fillStyle = `hsl(${hue} 30% 40%)`;
        g.fillRect(0, 0, W, H);
        for (let i = 0; i < 700; i++) {
          const r = 2 + 26 * rnd() ** 3;
          g.fillStyle = `hsl(${hue + 70 * rnd()} ${20 + 50 * rnd()}% ${15 + 65 * rnd()}%)`;
          g.beginPath();
          g.ellipse(rnd() * W, rnd() * H, r, r * (0.4 + rnd()), rnd() * 3, 0, 7);
          g.fill();
        }
        return g.canvas;
      };
      const back = texture(11, 90);
      const front = texture(97, 330);
      const draw = (g: OffscreenCanvasRenderingContext2D, t: number) => {
        g.drawImage(kind === 'cut' && t > 0.5 ? front : back, 0, 0);
        if (kind !== 'object') return;
        g.save();
        g.beginPath();
        g.ellipse(210 + 36 * t, 130 - 6 * t, 60, 60, 0, 0, 7);
        g.clip();
        g.drawImage(front, -120 + 36 * t, -6 * t);
        g.restore();
        // A burnt-in caption: thin, still, over whatever moves.
        g.fillStyle = '#fff';
        g.font = 'bold 22px sans-serif';
        g.fillText('CAPTION', 300, 230);
      };
      const frame = (t: number) => {
        const g = make();
        draw(g, t);
        return {
          key: `${kind}${t}`,
          timestamp: (t + 1) / 30,
          frame: {
            displayWidth: W,
            displayHeight: H,
            draw: (to: OffscreenCanvasRenderingContext2D, ...a: number[]) =>
              (to.drawImage as (...args: unknown[]) => void)(g.canvas, ...a),
          },
          pixels: g.getImageData(0, 0, W, H).data,
        };
      };
      const frames = [frame(-1), frame(0), frame(1)];
      const out = renderMotionBlur({ frames, centerSec: 1 / 30, halfSec: 0.25 / 30, quality: 'final' });
      const shot = frames[1]!.pixels;
      if (!out) return { blurred: false as const };
      const g = make();
      g.drawImage(out, 0, 0);
      const got = g.getImageData(0, 0, W, H).data;

      const linear = Array.from({ length: 256 }, (_, i) => {
        const v = i / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      const light = new Float32Array(W * H * 4);
      const N = 32;
      for (let i = 0; i < N; i++) {
        const s = make();
        draw(s, ((i + 0.5) / N - 0.5) * 0.5);
        const { data } = s.getImageData(0, 0, W, H);
        for (let p = 0; p < data.length; p++) light[p]! += linear[data[p]!]! / N;
      }
      const truth = Uint8ClampedArray.from(light, (v) =>
        255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055),
      );
      const psnr = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
        let e = 0;
        for (let p = 0; p < a.length; p++) if (p % 4 < 3) e += (a[p]! - b[p]!) ** 2;
        return 10 * Math.log10((255 * 255 * W * H * 3) / Math.max(e, 1e-3));
      };
      const worst = (x0: number, y0: number, x1: number, y1: number) => {
        let m = 0;
        for (let y = y0; y < y1; y++)
          for (let x = x0; x < x1; x++)
            for (let c = 0; c < 3; c++) {
              const p = (y * W + x) * 4 + c;
              m = Math.max(m, Math.abs(got[p]! - shot[p]!));
            }
        return m;
      };
      return {
        blurred: true as const,
        before: psnr(shot, truth),
        after: psnr(got, truth),
        // Far from the object, and over the caption.
        stillArea: worst(0, 0, 100, H),
        caption: worst(300, 205, 420, 240),
        toShot: psnr(got, shot),
      };
    },
    { mod: url, kind: scene },
  );
}

test('matches a real exposure, and leaves what stands still untouched', async ({ page }) => {
  const r = await render(page, 'object');
  if (!r.blurred) throw new Error('nothing was rendered');
  expect(r.after).toBeGreaterThan(38);
  expect(r.after - r.before).toBeGreaterThan(8);
  expect(r.stillArea).toBeLessThanOrEqual(1);
  expect(r.caption).toBeLessThanOrEqual(1);
});

test('a still shot comes back as shot', async ({ page }) => {
  expect((await render(page, 'still')).blurred).toBe(false);
});

test('a cut inside the footage does not bleed into the frame before it', async ({ page }) => {
  const r = await render(page, 'cut');
  if (r.blurred) expect(r.toShot).toBeGreaterThan(45);
});

test('the export renders the same frame wherever it starts, and the preview shows the blur', async ({
  page,
}) => {
  await page.setInputFiles('input[type="file"]', FIXTURE_MP4);
  await expect(page.locator('[data-clip-id]')).toHaveCount(1);
  const store = await appModuleUrl(page, '/src/store/store.ts');
  const renderer = await appModuleUrl(page, '/src/export/frameRenderer.ts');

  const preview = () =>
    page.evaluate(() => {
      const canvas = [...document.querySelectorAll('canvas')].sort(
        (a, b) => b.width * b.height - a.width * a.height,
      )[0]!;
      const g = new OffscreenCanvas(320, 180).getContext('2d')!;
      g.drawImage(canvas, 0, 0, 320, 180);
      return [...g.getImageData(0, 0, 320, 180).data];
    });
  const seek = (ms: number) =>
    page.evaluate(
      async ({ url, at }) => {
        const { useStore } = await import(url);
        useStore.getState().seek(at);
      },
      { url: store, at: ms },
    );
  await seek(1000);
  await expect.poll(async () => (await preview()).some((v, i) => i % 4 < 3 && v > 40)).toBe(true);
  await page.waitForTimeout(500);
  const sharp = await preview();

  await page.evaluate(async (url) => {
    const { useStore } = await import(url);
    const s = useStore.getState();
    const id = s.project.tracks.flatMap((t: { clips: { id: string }[] }) => t.clips)[0].id;
    s.applyEffectPreset('motionBlur', [id]);
  }, store);
  await expect
    .poll(async () => {
      const now = await preview();
      return now.filter((v, i) => Math.abs(v - sharp[i]!) > 24).length;
    }, { timeout: 30_000 })
    .toBeGreaterThan(50);

  const r = await page.evaluate(
    async ([storeUrl, rendererUrl]) => {
      const { useStore } = await import(storeUrl!);
      const { FrameRenderer } = await import(rendererUrl!);
      const s = useStore.getState();
      const files = Object.fromEntries(
        Object.values(s.assets as Record<string, { id: string; file: File }>).map((a) => [a.id, a.file]),
      );
      const run = async (project: unknown, from: number) => {
        const fr = new FrameRenderer({ project, files, stills: {}, width: 320, height: 180, fps: 30, startMs: 0 });
        for (let i = from; i <= 30; i++) await fr.renderFrame(i);
        const data = fr.canvas.getContext('2d').getImageData(0, 0, 320, 180).data as Uint8ClampedArray;
        await fr.dispose();
        return data;
      };
      const plain = structuredClone(s.project);
      for (const t of plain.tracks) for (const c of t.clips) delete c.color;
      const [walked, jumped, shot] = [await run(s.project, 26), await run(s.project, 30), await run(plain, 30)];
      const differing = (a: Uint8ClampedArray, b: Uint8ClampedArray, by: number) =>
        a.reduce((n, v, i) => n + (Math.abs(v - b[i]!) > by ? 1 : 0), 0);
      return { seams: differing(walked, jumped, 0), blurred: differing(jumped, shot, 24) };
    },
    [store, renderer],
  );
  expect(r.blurred).toBeGreaterThan(50);
  expect(r.seams).toBe(0);
});
