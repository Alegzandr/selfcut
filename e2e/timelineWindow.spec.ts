import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './test';
import { appModuleUrl } from './appModule';

/**
 * The timeline only builds the clips near the viewport.
 *
 * A clip far off screen is a stand-in: same id, same kind, same place and size,
 * none of the machinery. What has to hold is that nobody can tell - the lane
 * still counts every clip, the selected clip is always the real one wherever
 * the view is, and a clip reached by scrolling is real by the time it is used.
 */

const FIXTURE_MP4 = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'clip.mp4');

test('a long cut renders stand-ins off screen and real clips where it matters', async ({ page }) => {
  await page.goto('/app/');
  await page.setInputFiles('input[type="file"]', FIXTURE_MP4);
  await expect(page.locator('[data-clip-id]')).toHaveCount(1);
  const url = await appModuleUrl(page, '/src/store/store.ts');

  await page.evaluate(async (mod) => {
    interface Clip {
      id: string;
      linkId?: string;
      timelineStartMs: number;
    }
    interface Track {
      id: string;
      clips: Clip[];
    }
    const { useStore } = (await import(mod)) as {
      useStore: {
        getState: () => { project: { tracks: Track[] } };
        setState: (patch: unknown) => void;
      };
    };
    const state = useStore.getState();
    const track = state.project.tracks.find((t) => t.clips.length > 0)!;
    const seed = track.clips[0]!;
    const laid = Array.from({ length: 300 }, (_, i) => ({
      ...seed,
      id: `win-${i}`,
      linkId: undefined,
      timelineStartMs: i * 3000,
    }));
    useStore.setState({
      project: {
        ...state.project,
        tracks: state.project.tracks.map((t) => (t.id === track.id ? { ...t, clips: laid } : t)),
      },
    });
  }, url);

  // Every clip is still an element of the lane: scroll width, drop targeting
  // and anything counting clips read the same timeline as before.
  await expect(page.locator('[data-clip-id^="win-"]')).toHaveCount(300);
  // But most of a fifteen-minute cut is nowhere near the viewport.
  expect(await page.locator('[data-clip-stub]').count()).toBeGreaterThan(200);
  await expect(page.locator('[data-clip-id="win-0"]')).not.toHaveAttribute('data-clip-stub');

  // Selected far off screen: it is what the inspector and the keyboard act on,
  // so it is real without the view having to go there.
  await page.evaluate(async (mod) => {
    const { useStore } = (await import(mod)) as {
      useStore: { getState: () => { selectClip: (id: string) => void } };
    };
    useStore.getState().selectClip('win-290');
  }, url);
  await expect(page.locator('[data-clip-id="win-290"]')).not.toHaveAttribute('data-clip-stub');
  await expect(page.locator('[data-clip-id="win-290"]')).toHaveAttribute('aria-pressed', 'true');

  // Reached by scrolling and pressed at once: the press lands on the clip,
  // whether the window has caught up yet or not. Near the top edge, because
  // the middle of a real clip is its volume line, which takes the press for
  // itself.
  await page.locator('[data-clip-id="win-200"]').click({ position: { x: 30, y: 5 } });
  await expect(page.locator('[data-clip-id="win-200"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-clip-id="win-200"]')).not.toHaveAttribute('data-clip-stub');
});
