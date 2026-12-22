import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { appModuleUrl } from './appModule';
import { expect, ffprobe, test, type Rig } from './companion-rig';

/** An agent working on what the user is looking at. */

/**
 * Pair the tab with the Companion. The page hands a `selfcut://` link to the
 * operating system, which runs the binary with it: here the test does.
 */
async function pair(page: Page, rig: Rig): Promise<void> {
  await page.exposeFunction('openInOs', (url: string) => rig.command(url).then(() => {}));
  await page.addInitScript((port) => {
    const src = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src')!;
    Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
      ...src,
      set(this: HTMLIFrameElement, url: string) {
        if (!url.startsWith('selfcut:')) return src.set!.call(this, url);
        void (window as unknown as { openInOs: (url: string) => void }).openInOs(url);
      },
    });
    // The editor knows three ports. The one of this test stands in for them, so
    // that a Companion of the person running it is left alone.
    const real = window.fetch;
    window.fetch = (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      return /^http:\/\/127\.0\.0\.1:4781[1-3]\//.test(url)
        ? real(url.replace(/:4781[1-3]/, `:${port}`), init)
        : real(input, init);
    };
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(String(url).replace(/:4781[1-3]/, `:${port}`), protocols);
      }
    };
  }, rig.port);
  await page.goto('/app/');
  await expect(page.getByText('Drop your clips')).toBeVisible();
  const store = await appModuleUrl(page, '/src/companion/store.ts');
  const outcome = await page.evaluate(async (module) => {
    const { connectCompanion, useCompanion } = await import(module);
    await connectCompanion();
    const { phase, failure } = useCompanion.getState();
    return `${phase} ${failure}`;
  }, store);
  expect(outcome).toBe('connected null');
}

/**
 * As much of the store as is read here. Typed by hand rather than with
 * `typeof import('../src/…')`: that would pull the app's source into this
 * config's TypeScript program, where `import.meta.env` is not declared.
 */
interface StoreModule {
  useStore: {
    getState: () => {
      project: { tracks: { clips: { kind: string; text?: { content: string } }[] }[] };
      past: unknown[];
    };
  };
}

/** Read the editor's own store. */
async function shown(page: Page): Promise<{ texts: string[]; undo: number }> {
  const store = await appModuleUrl(page, '/src/store/store.ts');
  return page.evaluate(async (module) => {
    const { useStore } = (await import(module)) as StoreModule;
    const { project, past } = useStore.getState();
    const clips = project.tracks.flatMap((track) => track.clips);
    const texts = clips.flatMap((clip) => (clip.text ? [clip.text.content] : []));
    return { texts, undo: past.length };
  }, store);
}

async function setAccess(page: Page, access: 'edit' | 'view' | 'off'): Promise<void> {
  const store = await appModuleUrl(page, '/src/companion/store.ts');
  await page.evaluate(async ([module, value]) => (await import(module!)).setAgentAccess(value), [
    store,
    access,
  ]);
}

test('an agent edits the project the user has open', async ({ page, rig, agent }) => {
  await pair(page, rig);
  const status = await agent.do('companion_status');
  expect(status.tabs).toHaveLength(1);
  expect(status.tabs[0]).toMatchObject({ id: 'live', access: 'edit' });

  const clip = await rig.place('clip.mp4');
  const before = await shown(page);
  await agent.do('import_media', { paths: [clip], place: 'append' });
  const edited = await agent.do('edit_timeline', {
    summary: 'Add a title',
    operations: [{ op: 'add_text', text: 'Live from the agent', at_ms: 0, duration_ms: 800 }],
  });
  expect(edited.project).toBe('live');
  const after = await shown(page);
  expect(after.texts).toEqual(['Live from the agent']);
  // Each call is one step the user can take back.
  expect(after.undo - before.undo).toBe(2);

  const preview = await agent.call('preview_frames', { times_ms: [200] });
  expect(preview.isError, preview.text).toBe(false);
  expect(preview.images).toHaveLength(1);

  // The user takes it back themselves, and the agent sees that.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await shown(page)).texts).toEqual([]);
  expect(JSON.stringify(await agent.do('get_project'))).not.toContain('Live from the agent');

  // A copy on disk is a project of its own.
  const copy = path.join(rig.dir, 'copy.selfcut');
  const saved = await agent.do('save_project_as', { path: copy });
  expect(saved.missing_media).toEqual([]);
  expect(JSON.parse(await readFile(copy, 'utf8')).format).toBe('selfcut-project');

  const file = await agent.render({ preset: 'youtube-720', range: { start_ms: 0, end_ms: 500 } });
  expect((await ffprobe(file.path)).streams.some((stream) => stream.codec_name === 'h264')).toBe(true);
});

test('the user decides, and leaves when they want', async ({ page, rig, agent }) => {
  await pair(page, rig);
  await agent.do('get_project');
  await setAccess(page, 'view');
  const operations = [{ op: 'add_text', text: 'no', at_ms: 0 }];
  await expect
    .poll(async () => (await agent.call('edit_timeline', { operations })).text)
    .toContain('Companion menu');
  await agent.do('get_project');
  await setAccess(page, 'off');
  await expect.poll(async () => (await agent.call('get_project')).isError).toBe(true);
  expect((await shown(page)).texts).toEqual([]);
  expect((await agent.do('list_projects')).live).toEqual([{ access: 'off' }]);

  await setAccess(page, 'edit');
  await expect.poll(async () => (await agent.call('edit_timeline', { operations })).isError).toBe(false);

  // The Companion going away takes nothing from the person editing.
  await rig.command('quit');
  await expect.poll(() => rig.running()).toBe(false);
  expect((await shown(page)).texts).toEqual(['no']);

  // And neither does the tab going away surprise the agent.
  await page.close();
  expect(await agent.refused('get_project', { project: 'live' })).toContain('open_project');
  await agent.do('create_project', { name: 'On my own' });
});
