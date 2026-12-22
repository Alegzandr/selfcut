import { test, expect } from './test';
import { appModuleUrl } from './appModule';
import { makeWav } from './wav';

/**
 * Saves are debounced, so the last edit is usually still unwritten when the
 * page goes away, and the write made on the way out has to survive the page.
 */
test('an edit made right before the page reloads is not lost', async ({ page }) => {
  await page.goto('/app/');
  const store = await appModuleUrl(page, '/src/store/store.ts');
  await page.setInputFiles('input[type="file"]', {
    name: 'long-take.wav',
    mimeType: 'audio/wav',
    buffer: makeWav({ seconds: 5 }),
  });
  const clip = page.locator('[data-clip-id]');
  await expect(clip).toHaveCount(1);

  // More than once: what is being ruled out is a race.
  for (const label of ['first', 'second', 'third']) {
    const loaded = page.waitForEvent('load');
    await page.evaluate(
      async ([url, text]) => {
        const { useStore } = await import(url!);
        const { project } = useStore.getState();
        useStore.setState({ project: { ...project, markers: [{ id: 'marker', time: 1, label: text }] } });
        setTimeout(() => location.reload(), 0);
      },
      [store, label],
    );
    await loaded;
    await expect(clip).toHaveCount(1);
    const markers = await page.evaluate(
      async (url) => (await import(url)).useStore.getState().project.markers as { label: string }[],
      store,
    );
    expect(markers.map((marker) => marker.label)).toEqual([label]);
  }
});
