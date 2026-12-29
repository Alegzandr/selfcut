import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { appModuleUrl } from './appModule';
import { acceptLoopback } from './fakeCompanion';
import { FakeRollback } from './fakeRollback';
import { expect, test } from './test';
import { makeWav } from './wav';

/**
 * A clip handed over by Rollback (docs/receive-clip.md): from the link to the
 * timeline of a project of its own, without touching the one that was open.
 *
 * One port, so one at a time.
 */
test.describe.configure({ mode: 'default' });

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const NAME = 'Élimination x3 (100%)';

let rollback: FakeRollback;
let loopback: string[];

test.beforeEach(async ({ context }) => {
  rollback = new FakeRollback(await readFile(path.join(FIXTURES, 'gameplay.mp4')), `${NAME}.mp4`);
  loopback = [];
  context.on('request', (request) => {
    if (new URL(request.url()).hostname === '127.0.0.1') loopback.push(request.url());
  });
});

test.afterEach(() => rollback.stop());

const dialog = (page: Page) => page.getByRole('dialog');
const clips = (page: Page) => page.locator('[data-clip-id]');

interface Lane {
  kind: string;
  clips: { id: string; start: number; end: number; audio: number | null; link: string | null }[];
}

/** The open project and what is stored, as the app itself sees them. */
async function editor(page: Page) {
  const store = await appModuleUrl(page, '/src/store/store.ts');
  const persistence = await appModuleUrl(page, '/src/lib/persistence.ts');
  return page.evaluate(
    async ([storeUrl, persistenceUrl]) => {
      const s = (await import(storeUrl!)).useStore.getState();
      const { listProjectMetas } = await import(persistenceUrl!);
      const assets = Object.values(s.assets) as {
        disconnected?: boolean;
        file: File;
        audioTracks: { peaks?: number[] }[];
      }[];
      return {
        id: s.currentProjectId as string,
        name: s.project.name as string | undefined,
        aspectRatio: s.project.aspectRatio as string,
        selected: s.selectedClipId as string | null,
        lanes: s.project.tracks.map((track: { kind: string; clips: Record<string, unknown>[] }) => ({
          kind: track.kind,
          clips: track.clips.map((clip) => ({
            id: clip.id,
            start: clip.timelineStartMs,
            end: clip.sourceOutMs,
            audio: clip.audioTrackIndex ?? null,
            link: clip.linkId ?? null,
            transform: clip.transform ?? null,
          })),
        })) as (Lane & { clips: { transform: unknown }[] })[],
        files: assets.map((asset) => ({ name: asset.file.name, size: asset.file.size })),
        disconnected: assets.some((asset) => asset.disconnected),
        // The loudest point of each half of each track.
        loudest: assets.flatMap((asset) =>
          asset.audioTracks.map(({ peaks = [] }) => {
            const half = Math.floor(peaks.length / 2);
            return [peaks.slice(0, half * 0.9), peaks.slice(half)].map((part) => Math.max(0, ...part));
          }),
        ),
        stored: ((await listProjectMetas()) as { id: string; name?: string }[]).map(({ id, name }) => ({ id, name })),
      };
    },
    [store, persistence],
  );
}

/** A project with one sound in it, saved, and its page left open. */
async function workOnSomething(page: Page): Promise<string> {
  await page.goto('/app/');
  await page.setInputFiles('input[type="file"]', {
    name: 'voice.wav',
    mimeType: 'audio/wav',
    buffer: makeWav({ seconds: 2 }),
  });
  await expect(clips(page)).toHaveCount(1);
  await expect.poll(async () => (await editor(page)).stored.length).toBe(1);
  // The timeline is saved a moment after the library.
  await page.waitForTimeout(1500);
  return (await editor(page)).id;
}

/** Open the link as the operating system does: a new tab, the permission given. */
async function openLink(page: Page): Promise<Page> {
  const tab = await page.context().newPage();
  await tab.addInitScript(() => performance.setResourceTimingBufferSize(20_000));
  await acceptLoopback(tab);
  await tab.goto(rollback.link);
  return tab;
}

/** What the private storage holds of clips that arrived. */
function receivedFiles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('received', { create: true });
    const names: string[] = [];
    for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
    return names;
  });
}

test('without a link, nothing is asked of this computer', async ({ page }) => {
  await rollback.start();
  await page.goto('/app/');
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(dialog(page)).toHaveCount(0);
  expect(loopback).toEqual([]);
});

test('the clip lands in a project of its own, next to the one already open', async ({ page }) => {
  await rollback.start();
  const previous = await workOnSomething(page);
  const tab = await openLink(page);

  await expect(clips(tab)).toHaveCount(3);
  await expect(dialog(tab)).toHaveCount(0);
  await expect(tab.getByText('The clip is in a new project', { exact: false })).toBeVisible();
  expect(new URL(tab.url()).hash).toBe('');
  expect(rollback.requests).toEqual(['GET /v1/clip']);

  const got = await editor(tab);
  expect(got.name).toBe(NAME);
  expect(got.aspectRatio).toBe('16:9');
  expect(got.files).toEqual([{ name: `${NAME}.mp4`, size: (await readFile(path.join(FIXTURES, 'gameplay.mp4'))).length }]);
  expect(got.lanes.map((lane) => lane.kind)).toEqual(['video', 'audio', 'audio']);
  const [picture, game, mic] = got.lanes.map((lane) => lane.clips[0]!);
  expect(got.selected).toBe(picture!.id);
  expect(picture!.transform).toBeNull();
  // The game and the microphone, each on its own track, in step with the picture.
  expect([game!.audio, mic!.audio]).toEqual([0, 1]);
  for (const sound of [game!, mic!]) {
    expect(sound).toMatchObject({ start: 0, end: picture!.end, link: picture!.link });
  }
  expect(picture!.link).not.toBeNull();
  // Both really decode, and are not the same one twice: the game is there
  // throughout, the microphone only speaks in the second half.
  await expect
    .poll(async () => (await editor(tab)).loudest.map((track) => track.map((peak) => peak > 0.1)))
    .toEqual([
      [true, true],
      [false, true],
    ]);

  // The first tab is still on its own project, and still saves it.
  expect((await editor(page)).id).toBe(previous);
  await expect(clips(page)).toHaveCount(1);
  expect(got.stored.map(({ id }) => id).sort()).toEqual([previous, got.id].sort());
});

test('reloading brings the clip back from storage, and asks for nothing', async ({ page }) => {
  await rollback.start();
  const tab = await openLink(page);
  await expect(clips(tab)).toHaveCount(3);
  const { id } = await editor(tab);
  await tab.waitForTimeout(1500);

  // Twice: the second start is the one that follows a sweep.
  for (let i = 0; i < 2; i++) {
    await tab.reload();
    await expect(clips(tab)).toHaveCount(3);
    await tab.waitForTimeout(500);
    const after = await editor(tab);
    expect(after.id).toBe(id);
    expect(after.disconnected).toBe(false);
  }
  await expect(dialog(tab)).toHaveCount(0);
  expect(rollback.requests).toHaveLength(1);
});

test('an ordinary profile keeps one copy, and drops the file it arrived in', async ({ playwright }, info) => {
  // The other tests run in private windows, whose database only refers to the
  // file and which therefore keep it. This one has a profile on disk.
  await rollback.start();
  const { channel, launchOptions } = info.project.use;
  const context = await playwright.chromium.launchPersistentContext(info.outputPath('profile'), {
    ...launchOptions,
    channel,
    locale: 'en-US',
    baseURL: info.project.use.baseURL,
  });
  try {
    const tab = await openLink(await context.newPage());
    await expect(clips(tab)).toHaveCount(3);
    expect(await receivedFiles(tab)).toHaveLength(1);
    await tab.waitForTimeout(1500);
    await tab.reload();
    await expect.poll(() => receivedFiles(tab)).toEqual([]);
    await tab.reload();
    await expect(clips(tab)).toHaveCount(3);
    expect((await editor(tab)).disconnected).toBe(false);
  } finally {
    await context.close();
  }
});

test('the browser question is explained before it is asked', async ({ page }) => {
  await rollback.start();
  await page.goto(rollback.link);
  await expect(dialog(page)).toContainText('access the apps on this device');
  expect(new URL(page.url()).hash).toBe('');
  expect(loopback).toEqual([]);

  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(loopback).toEqual([]);
});

/** The open project is the previous one, and no other was made. */
async function expectUntouched(tab: Page, previous: string): Promise<void> {
  const now = await editor(tab);
  expect(now.id).toBe(previous);
  expect(now.stored.map(({ id }) => id)).toEqual([previous]);
  await expect(clips(tab)).toHaveCount(1);
}

test('an expired link says so and changes nothing', async ({ page }) => {
  await rollback.start();
  const previous = await workOnSomething(page);
  rollback.refusal = 410;
  const tab = await openLink(page);
  await expect(dialog(tab).getByRole('alert')).toContainText('no longer valid');
  await expect(dialog(tab).getByRole('button', { name: 'Try again' })).toHaveCount(0);
  await expectUntouched(tab, previous);
});

test('Rollback closed: said, then received once it is back', async ({ page }) => {
  const previous = await workOnSomething(page);
  const tab = await openLink(page);
  await expect(dialog(tab).getByRole('alert')).toContainText('Rollback did not answer');
  await expectUntouched(tab, previous);

  await rollback.start();
  await dialog(tab).getByRole('button', { name: 'Try again' }).click();
  await expect(clips(tab)).toHaveCount(3);
});

test('a transfer can be watched and canceled', async ({ page }) => {
  await rollback.start();
  const previous = await workOnSomething(page);
  rollback.hold = true;
  const tab = await openLink(page);
  await expect(dialog(tab)).toContainText(`${NAME}.mp4`);
  await expect(dialog(tab).getByRole('progressbar')).toHaveAttribute('aria-valuenow', /^(49|50)$/);

  await dialog(tab).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(tab)).toHaveCount(0);
  await expect.poll(() => rollback.dropped).toBe(1);
  await expectUntouched(tab, previous);
  // What had arrived is not kept.
  expect(await receivedFiles(tab)).toEqual([]);
});

test('a transfer cut short can be started again', async ({ page }) => {
  await rollback.start();
  const previous = await workOnSomething(page);
  rollback.cuts = 1;
  const tab = await openLink(page);
  await expect(dialog(tab).getByRole('alert')).toContainText('stopped before the end');
  await expectUntouched(tab, previous);
  await dialog(tab).getByRole('button', { name: 'Try again' }).click();
  await expect(clips(tab)).toHaveCount(3);
});

test('a link followed in a tab already on the editor works there', async ({ page }) => {
  await rollback.start();
  const previous = await workOnSomething(page);
  await acceptLoopback(page);
  await page.goto(rollback.link);
  await expect(clips(page)).toHaveCount(3);
  expect(new URL(page.url()).hash).toBe('');
  expect((await editor(page)).stored).toHaveLength(2);
  // And the way back is the one the app offers.
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: /Projects/ }).click();
  await expect(page.getByRole('dialog', { name: 'Projects' })).toContainText(NAME);
  expect((await editor(page)).stored.map(({ id }) => id)).toContain(previous);
});

test('a malformed link reaches no one', async ({ page }) => {
  await acceptLoopback(page);
  await page.goto(`/app/#receive=47811.${rollback.ticket}`);
  await expect(dialog(page).getByRole('alert')).toContainText('no longer valid');
  expect(new URL(page.url()).hash).toBe('');
  expect(loopback).toEqual([]);
});

test('a file that cannot be read leaves the open project alone', async ({ page }) => {
  rollback = new FakeRollback(Buffer.from('not a video at all, whatever the header says'), 'broken.mp4');
  await rollback.start();
  const previous = await workOnSomething(page);
  const tab = await openLink(page);
  await expect(dialog(tab).getByRole('alert')).toContainText('broken.mp4', { timeout: 60_000 });
  await expectUntouched(tab, previous);
});
