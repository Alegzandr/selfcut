import { test, expect, type Page } from './test';
import { makeWav } from './wav';
import { appModuleUrl } from './appModule';

/**
 * Imported media is linked to the original file, not copied.
 *
 * The OS file dialog cannot be driven from a test, so `showOpenFilePicker` is
 * replaced with one that hands back a file in the origin's private file
 * system. That is a genuine `FileSystemFileHandle` - it clones into IndexedDB,
 * reopens after a reload, and can be deleted - so everything past the dialog is
 * the real code path.
 *
 * The file stands in for one of the user's originals, which gives this spec
 * its one hard rule: whatever the editor does with the asset, that file is
 * still there afterwards, byte for byte.
 */

const FOLDER = 'selfcut-e2e-originals';
const NAME = 'interview.wav';
const BYTES = [...makeWav({ seconds: 3 })];

/** Put the "original" on disk and route the file dialog to it. */
async function stubPicker(page: Page, opts: { locked?: boolean } = {}): Promise<void> {
  await page.addInitScript(
    ({ folder, name, bytes, locked }) => {
      const original = async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true });
        try {
          return await dir.getFileHandle(name);
        } catch {
          const handle = await dir.getFileHandle(name, { create: true });
          const writable = await handle.createWritable();
          await writable.write(new Uint8Array(bytes));
          await writable.close();
          return handle;
        }
      };
      (window as unknown as { showOpenFilePicker: () => Promise<FileSystemFileHandle[]> }).showOpenFilePicker =
        async () => [await original()];
      // A handle read back from IndexedDB normally starts a session without
      // its permission. The private file system never withholds it, so the
      // state is forced: `prompt` until the page asks, `granted` after.
      if (locked) {
        const proto = FileSystemFileHandle.prototype as unknown as {
          queryPermission: () => Promise<string>;
          requestPermission: () => Promise<string>;
        };
        let granted = false;
        proto.queryPermission = async () => (granted ? 'granted' : 'prompt');
        proto.requestPermission = async () => {
          granted = true;
          (window as unknown as { permissionAsks: number }).permissionAsks =
            ((window as unknown as { permissionAsks?: number }).permissionAsks ?? 0) + 1;
          return 'granted';
        };
      }
    },
    { folder: FOLDER, name: NAME, bytes: BYTES, locked: opts.locked ?? false },
  );
}

/** Size of the original, or null when it is gone. */
async function originalSize(page: Page): Promise<number | null> {
  return page.evaluate(
    async ({ folder, name }) => {
      try {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
        return (await (await dir.getFileHandle(name)).getFile()).size;
      } catch {
        return null;
      }
    },
    { folder: FOLDER, name: NAME },
  );
}

/** What the database holds for each library file. */
async function fileRecordKinds(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const req = indexedDB.open('selfcut');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const d = req.result;
          const get = d.transaction('assetFiles', 'readonly').objectStore('assetFiles').getAll();
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            d.close();
            resolve(
              (get.result as unknown[]).map((v) =>
                v instanceof File
                  ? 'file'
                  : typeof v === 'object' && v !== null && (v as { linked?: unknown }).linked === true
                    ? 'link'
                    : typeof v,
              ),
            );
          };
        };
      }),
  );
}

async function importThroughPicker(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Import files' }).click();
  await expect(page.getByLabel('1 file')).toBeVisible();
  await expect.poll(() => fileRecordKinds(page)).toEqual(['link']);
}

test('the file dialog accepts the media filter', async ({ page }) => {
  await page.goto('/app/');
  const picker = await appModuleUrl(page, '/src/ui/mediaPicker.ts');
  // A malformed `types` list is a TypeError and no dialog at all. Called with
  // no user gesture the real picker refuses anyway - but it validates its
  // options first, so the refusal it gives says whether the list is well formed.
  const refusal = await page.evaluate(async (url) => {
    const { mediaPickerTypes } = (await import(url)) as { mediaPickerTypes: () => unknown };
    try {
      await (
        window as unknown as { showOpenFilePicker: (o: unknown) => Promise<unknown> }
      ).showOpenFilePicker({ multiple: true, types: mediaPickerTypes() });
      return 'opened';
    } catch (err) {
      return (err as Error).name;
    }
  }, picker);
  expect(refusal).not.toBe('TypeError');
});

test('an import links to the original and copies nothing', async ({ page }) => {
  await stubPicker(page);
  await page.goto('/app/');
  await importThroughPicker(page);

  // The database holds a reference, and the original is where it was.
  expect(await fileRecordKinds(page)).toEqual(['link']);
  expect(await originalSize(page)).toBe(BYTES.length);

  // It reopens after a reload, playable, with no banner and no relink.
  await page.reload();
  await expect(page.getByLabel('1 file')).toBeVisible();
  await expect(page.getByText('waiting for your permission')).toHaveCount(0);
  const store = await appModuleUrl(page, '/src/store/store.ts');
  const restored = await page.evaluate(async (url) => {
    const { useStore } = (await import(url)) as {
      useStore: { getState: () => { assets: Record<string, { disconnected?: boolean; file: File }> } };
    };
    const asset = Object.values(useStore.getState().assets)[0]!;
    return { disconnected: asset.disconnected === true, size: asset.file.size };
  }, store);
  expect(restored).toEqual({ disconnected: false, size: BYTES.length });
});

test('removing the asset leaves the original alone', async ({ page }) => {
  await stubPicker(page);
  await page.goto('/app/');
  await importThroughPicker(page);

  const store = await appModuleUrl(page, '/src/store/store.ts');
  await page.evaluate(async (url) => {
    const { useStore } = (await import(url)) as {
      useStore: { getState: () => { assets: Record<string, unknown>; removeAsset: (id: string) => void } };
    };
    const s = useStore.getState();
    for (const id of Object.keys(s.assets)) s.removeAsset(id);
  }, store);
  await expect(page.getByLabel('1 file')).toHaveCount(0);
  // A reload runs the orphan sweep, which is what finally drops the record.
  await page.reload();
  await expect.poll(() => fileRecordKinds(page)).toEqual([]);
  expect(await originalSize(page)).toBe(BYTES.length);
});

test('a link waiting on its permission is reopened by one click', async ({ page }) => {
  await stubPicker(page);
  await page.goto('/app/');
  await importThroughPicker(page);

  // Next session: the browser has not kept the permission.
  await stubPicker(page, { locked: true });
  await page.reload();
  const banner = page.getByText('waiting for your permission');
  await expect(banner).toBeVisible();

  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect(banner).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { permissionAsks?: number }).permissionAsks)).toBe(1);

  const store = await appModuleUrl(page, '/src/store/store.ts');
  // Polled: the banner goes as soon as the permission is granted, but the asset
  // is only marked connected once its file has been read back, a beat later -
  // reading it once raced that under parallel load.
  await expect
    .poll(() =>
      page.evaluate(async (url) => {
        const { useStore } = (await import(url)) as {
          useStore: { getState: () => { assets: Record<string, { disconnected?: boolean }> } };
        };
        return Object.values(useStore.getState().assets).map((a) => a.disconnected === true);
      }, store),
    )
    .toEqual([false]);
  expect(await originalSize(page)).toBe(BYTES.length);
});
