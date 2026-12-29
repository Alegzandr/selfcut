import { test, expect, type Page } from './test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Shortcuts right after a slider. A range input keeps the focus once it is
 * released, and the editor's shortcuts used to stay out of every focused input,
 * so Ctrl+Z, Space or S did nothing until the user clicked somewhere else.
 */

const FIXTURE_PNG = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'checker.png');

const clip = (page: Page) => page.locator('[data-clip-id]').first();
const scale = (page: Page) =>
  page.locator('[data-inspector-group] label').filter({ hasText: /^Scale/ }).locator('input[type=range]').first();

test.beforeEach(async ({ page }) => {
  await page.goto('/app/');
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.setInputFiles('input[type=file]', FIXTURE_PNG);
  await clip(page).click();
  await expect(scale(page)).toHaveValue('1');
});

async function dragScale(page: Page): Promise<string> {
  // Scrolls it into view and waits for the opening inspector to settle.
  await scale(page).hover();
  const box = (await scale(page).boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, y, { steps: 6 });
  await page.mouse.up();
  await expect(scale(page)).toBeFocused();
  const value = await scale(page).inputValue();
  expect(Number(value)).toBeGreaterThan(2);
  return value;
}

test('Ctrl+Z takes back a slider drag without a click elsewhere first', async ({ page }) => {
  const dragged = await dragScale(page);

  await page.keyboard.press('Control+z');
  // Undo drops the selection, so the clip is picked again to read its slider.
  // The clip still being there is half the check: one press, one step.
  await clip(page).click();
  await expect(scale(page)).toHaveValue('1');

  await page.keyboard.press('Control+y');
  await clip(page).click();
  await expect(scale(page)).toHaveValue(dragged);
});

test('a slider moved with the arrow keys is an undo step of its own', async ({ page }) => {
  const dragged = await dragScale(page);
  await page.keyboard.press('ArrowRight');
  await expect(scale(page)).not.toHaveValue(dragged);

  await page.keyboard.press('Control+z');
  await clip(page).click();
  await expect(scale(page)).toHaveValue(dragged);
});

test('Space and S reach the timeline after a slider, the bare arrows do not', async ({ page }) => {
  await page.keyboard.press('Home');
  await dragScale(page);

  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Pause', exact: false }).first()).toBeVisible();
  // Let the playhead get inside the clip, where there is something to split.
  await page.waitForTimeout(500);
  await page.keyboard.press('Space');
  await expect(scale(page)).toBeFocused();

  const before = Number(await scale(page).inputValue());
  await page.keyboard.press('ArrowRight');
  expect(Number(await scale(page).inputValue())).toBeCloseTo(before + 0.01, 5);

  await page.keyboard.press('s');
  await expect(page.locator('[data-clip-id]')).toHaveCount(2);
});
