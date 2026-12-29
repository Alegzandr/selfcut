import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { acceptLoopback, catchLinks, FakeCompanion, Impostor, STATUS } from './fakeCompanion';
import { expect, test } from './test';

/**
 * The optional Companion, seen from the editor: silent until asked for, then
 * paired, used, lost and found again, without the editing session noticing.
 *
 * One port, so one at a time.
 */
test.describe.configure({ mode: 'serial' });

const FIXTURE_MP4 = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'clip.mp4');

let companion: FakeCompanion;
let loopback: string[];
let links: string[];
let codes: string[];

test.beforeEach(async ({ page }) => {
  companion = new FakeCompanion();
  loopback = [];
  links = [];
  codes = [];
  page.on('request', (request) => {
    if (/^(http|ws):\/\/127\.0\.0\.1:478\d\d\//.test(request.url())) loopback.push(request.url());
  });
  await catchLinks(page, async (url) => {
    links.push(url.href.split('?')[0]!);
    // What the app behind the link does: start if needed, and note the code.
    const code = url.searchParams.get('code');
    if (code) {
      codes.push(code);
      companion.codes.add(code);
    }
    await companion.start().catch(() => {});
  });
});

test.afterEach(() => companion.stop());

const panel = (page: Page) => page.getByRole('dialog', { name: 'Preferences' });
const indicator = (page: Page) => page.getByRole('button', { name: /^Companion con/ });

async function openEditor(page: Page): Promise<void> {
  await page.goto('/app/');
  await expect(page.locator('canvas').first()).toBeVisible();
}

async function openPanel(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: /Local Companion/ }).click();
  await expect(panel(page).getByText('SelfCut is complete without it', { exact: false })).toBeVisible();
}

async function connect(page: Page): Promise<void> {
  await openPanel(page);
  await panel(page).getByRole('button', { name: 'Connect' }).click();
  await expect(panel(page).getByText('Companion connected')).toBeVisible();
  await acceptLoopback(page);
}

async function importFixture(page: Page): Promise<void> {
  await page.setInputFiles('input[type="file"]', FIXTURE_MP4);
  await expect(page.locator('[data-clip-id]')).toHaveCount(1);
}

test('an editor that never paired leaves the loopback alone', async ({ page }) => {
  await companion.start();
  await openEditor(page);
  await importFixture(page);
  await page.keyboard.press('Control+e');
  const sheet = page.getByRole('dialog', { name: 'Export' });
  await sheet.getByRole('button', { name: 'For my editor' }).click();
  await expect(sheet.getByText('ProRes 422 HQ')).toHaveCount(0);
  await page.waitForTimeout(1_500);

  expect(loopback).toEqual([]);
  expect(companion.requests).toEqual([]);
  expect(links).toEqual([]);
  await expect(indicator(page)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('selfcut.companion'))).toBeNull();
});

test('the landing leads to the installation, inside the editor', async ({ page }) => {
  await page.goto('/en/');
  await page.getByRole('link', { name: 'Set it up in the editor' }).click();
  await expect(panel(page).getByRole('radio', { name: 'Windows' })).toBeVisible();
  await expect(panel(page).getByText('Then press Connect.')).toBeVisible();
  // An address that opens the editor, not that panel, once it was followed.
  expect(new URL(page.url()).hash).toBe('');
  expect(loopback).toEqual([]);
  expect(links).toEqual([]);
});

test('pairs from one click, and comes back on its own', async ({ page }) => {
  await openEditor(page);
  const url = page.url();
  await connect(page);
  expect(links).toEqual(['selfcut://pair']);
  expect(page.url()).toBe(url);
  await expect(panel(page).getByText(STATUS.version)).toBeVisible();
  await expect(panel(page).getByText(STATUS.folders.renders)).toBeVisible();

  await panel(page).getByRole('button', { name: 'Set up an agent' }).click();
  await expect(panel(page).getByLabel('Claude Code command', { exact: true })).toHaveText(
    "claude mcp add --scope user selfcut -- '/opt/SelfCut Companion/selfcut-companion' mcp",
  );
  await expect.poll(() => companion.messages[0]).toMatchObject({ type: 'hello', role: 'tab', access: 'edit' });

  await page.reload();
  await expect(indicator(page)).toBeVisible();
  // Found again, not launched again.
  expect(links).toEqual(['selfcut://pair']);
});

test('a paired browser that would have to ask again stays silent on load', async ({ page }) => {
  await openEditor(page);
  // Paired in an earlier visit, the permission since reset in the browser.
  await page.evaluate(() =>
    localStorage.setItem(
      'selfcut.companion',
      JSON.stringify({ token: 'x'.repeat(43), auto: true, access: 'edit' }),
    ),
  );
  await page.reload();
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.waitForTimeout(1_500);
  expect(loopback).toEqual([]);
  expect(links).toEqual([]);
});

test('a refused permission is said, and nothing is attempted', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.permissions.query = () => Promise.resolve({ state: 'denied' } as PermissionStatus);
  });
  await openEditor(page);
  await openPanel(page);
  await panel(page).getByRole('button', { name: 'Connect' }).click();
  await expect(panel(page).getByText('The browser is blocking the Companion')).toBeVisible();
  expect(loopback).toEqual([]);
  expect(links).toEqual([]);
});

test('another program on the first port learns nothing, and is in nobody’s way', async ({ page }) => {
  const impostor = new Impostor();
  await impostor.start();
  try {
    await openEditor(page);
    await connect(page);
    await page.keyboard.press('Escape');
    const beforeReload = impostor.heard.length;
    expect(beforeReload).toBeGreaterThan(0);
    await page.reload();
    await expect(indicator(page)).toHaveAccessibleName('Companion connected');
    expect(impostor.heard.length).toBeGreaterThan(beforeReload);
    // Two page loads, one id each.
    expect(companion.pages.size).toBe(2);

    // The real one leaves, and only the other is there to answer for a while.
    await companion.stop();
    await expect(indicator(page)).toHaveAccessibleName('Companion connection lost');
    await page.waitForTimeout(3_500);
    await companion.start();
    await expect(indicator(page)).toHaveAccessibleName('Companion connected', { timeout: 30_000 });
    expect(links).toEqual(['selfcut://pair']);

    const secrets = [...codes, ...companion.tokens];
    expect(secrets).toHaveLength(2);
    const heard = impostor.heard.join('\n');
    for (const secret of secrets) expect(heard).not.toContain(secret);
    expect(heard).not.toMatch(/authorization|ticket|\/v1\/(status|session|ws)/i);
  } finally {
    await impostor.stop();
  }
});

test('losing the Companion costs the session nothing', async ({ page }) => {
  await openEditor(page);
  await connect(page);
  await page.keyboard.press('Escape');
  await companion.stop();
  await expect(indicator(page)).toHaveAccessibleName('Companion connection lost');

  await importFixture(page);
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('s');
  await expect(page.locator('[data-clip-id]')).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(page.locator('[data-clip-id]')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);

  await companion.start();
  await expect(indicator(page)).toHaveAccessibleName('Companion connected', { timeout: 30_000 });
  expect(links).toEqual(['selfcut://pair']);
});

test('the access switch reaches the Companion and survives a reload', async ({ page }) => {
  await openEditor(page);
  await connect(page);
  await panel(page).getByText('View only').click();
  await expect(panel(page).getByRole('radio', { name: 'View only' })).toBeChecked();
  await expect
    .poll(() => companion.messages.filter((m) => m.type === 'event' && m.name === 'access').at(-1))
    .toMatchObject({ access: 'view' });

  companion.messages.length = 0;
  await page.reload();
  await expect.poll(() => companion.messages[0]).toMatchObject({ type: 'hello', access: 'view' });
});

test('an agent’s edit is announced, and undone as one', async ({ page }) => {
  await openEditor(page);
  await importFixture(page);
  await connect(page);
  await page.keyboard.press('Escape');

  const agent = { id: 'agent-1', name: 'Claude Code' };
  companion.send({ type: 'agents', agents: [agent] });
  await expect(indicator(page)).toContainText('Claude Code');
  for (const [id, text] of [[1, 'Intro'], [2, 'Outro']] as const) {
    companion.send({
      type: 'request',
      id,
      method: 'command',
      params: { name: 'edit_timeline', args: { operations: [{ op: 'add_text', text, at_ms: id * 5_000 }] }, agent },
    });
    await expect
      .poll(() => companion.messages.find((m) => m.type === 'response' && m.id === id))
      .toMatchObject({ ok: true });
  }
  await expect(page.locator('[data-clip-id]')).toHaveCount(3);
  const toast = page.getByRole('status').filter({ hasText: 'Claude Code: 2 edits' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(toast).toHaveCount(0);
  await expect(page.locator('[data-clip-id]')).toHaveCount(1);
});

test('converts only the file the browser cannot read', async ({ page }) => {
  companion.converted = await readFile(FIXTURE_MP4);
  await openEditor(page);
  await connect(page);
  await page.keyboard.press('Escape');
  await page.setInputFiles('input[type="file"]', [
    { name: 'clip.mp4', mimeType: 'video/mp4', buffer: companion.converted },
    { name: 'été rush.mov', mimeType: 'video/quicktime', buffer: Buffer.from('nothing a browser can open') },
  ]);
  await expect.poll(() => companion.received, { timeout: 60_000 }).toEqual(['été rush.mov']);
  await expect(page.locator('[data-clip-id]')).toHaveCount(2);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('exports a native format, and shows where it went', async ({ page }) => {
  await openEditor(page);
  await importFixture(page);
  await connect(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+e');
  const sheet = page.getByRole('dialog', { name: 'Export' });
  await sheet.getByRole('button', { name: 'For my editor' }).click();
  await sheet.getByRole('button', { name: /^ProRes 422 HQ/ }).click();
  await sheet.getByRole('button', { name: '720p' }).click();
  await sheet.getByRole('button', { name: /^Export ProRes 422 HQ/ }).click();
  await expect(sheet.getByText('/videos/SelfCut/Renders/edit.mov')).toBeVisible({ timeout: 90_000 });
  expect(companion.frames).toBeGreaterThan(0);
  await sheet.getByRole('button', { name: 'Show in folder' }).click();
  await expect.poll(() => companion.revealed).toEqual(['/videos/SelfCut/Renders/edit.mov']);
});

test('a Companion that vanishes mid-render leaves the web formats', async ({ page }) => {
  companion.frameDelay = 400;
  await openEditor(page);
  await importFixture(page);
  await connect(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+e');
  const sheet = page.getByRole('dialog', { name: 'Export' });
  await sheet.getByRole('button', { name: 'For my editor' }).click();
  await sheet.getByRole('button', { name: /^ProRes 422 HQ/ }).click();
  await sheet.getByRole('button', { name: '720p' }).click();
  await sheet.getByRole('button', { name: /^Export ProRes 422 HQ/ }).click();
  await expect.poll(() => companion.frames, { timeout: 60_000 }).toBeGreaterThan(0);
  await companion.stop();
  await expect(sheet.getByText('The Companion stopped before the file was finished', { exact: false })).toBeVisible();
  await sheet.getByRole('button', { name: 'Back' }).click();
  await sheet.getByRole('button', { name: 'Publish' }).click();
  await expect(sheet.getByRole('button', { name: /^Export/ })).toBeEnabled();
});

test('opens the app along with the editor, and not after Disconnect', async ({ page }) => {
  await openEditor(page);
  await connect(page);
  await expect(panel(page).getByText('It opens with SelfCut', { exact: false })).toBeVisible();
  await companion.stop();
  await page.reload();
  await expect(indicator(page)).toHaveAccessibleName('Companion connected');
  expect(links).toEqual(['selfcut://pair', 'selfcut://launch']);

  await openPanel(page);
  await panel(page).getByRole('button', { name: 'Disconnect' }).click();
  await expect(panel(page).getByText('Not connected')).toBeVisible();
  await companion.stop();
  await openEditor(page);
  await page.waitForTimeout(1_500);
  expect(links).toEqual(['selfcut://pair', 'selfcut://launch']);
});

test('starts the app when a native export needs it', async ({ page }) => {
  await openEditor(page);
  await importFixture(page);
  await connect(page);
  await page.keyboard.press('Escape');
  await companion.stop();
  // Closed for longer than the editor opens it by itself.
  await page.evaluate(() => {
    const record = JSON.parse(localStorage.getItem('selfcut.companion')!) as object;
    localStorage.setItem('selfcut.companion', JSON.stringify({ ...record, misses: 3 }));
  });
  await page.reload();
  await expect(page.locator('[data-clip-id]')).toHaveCount(1);
  expect(links).toEqual(['selfcut://pair']);

  await page.keyboard.press('Control+e');
  const sheet = page.getByRole('dialog', { name: 'Export' });
  await sheet.getByRole('button', { name: 'For my editor' }).click();
  await sheet.getByRole('button', { name: /^ProRes 422 HQ/ }).click();
  await sheet.getByRole('button', { name: '720p' }).click();
  await sheet.getByRole('button', { name: /^Export ProRes 422 HQ/ }).click();
  await expect(sheet.getByText('/videos/SelfCut/Renders/edit.mov')).toBeVisible({ timeout: 90_000 });
  expect(links).toEqual(['selfcut://pair', 'selfcut://launch']);
});
