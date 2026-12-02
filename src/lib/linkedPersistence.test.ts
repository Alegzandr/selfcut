import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MediaAsset } from '../types';
import type { FolderFileRef } from './storageFolder';
import type { ReadOnlyDirectoryHandle, ReadOnlyFileHandle } from './linkedFiles';
import {
  FakeIndexedDB,
  fakeDirectoryHandle,
  fakeDisk,
  fakeFileHandle,
  type FakeDirectoryHandle,
  type FakeDisk,
  type FakeFileHandle,
} from './linkedFilesFakes';

/**
 * Linked media through the persistence layer, against handles that record
 * every call able to change a disk.
 *
 * The invariant under test is the one a mistake would be unforgivable on: a
 * link points at the user's original footage, and no path - removing the
 * asset, deleting its project, the orphan sweep, a library move, the full data
 * erase - may delete, move or write to it, or ask for more than read access.
 * Each of those paths is run here over a library holding a link, and the disk
 * is then checked for writes.
 *
 * The store drags in the DOM on import; stubbed and dynamically imported like
 * the other store tests. IndexedDB is an in-memory stand-in.
 */

const idb = new FakeIndexedDB();

let useStore: typeof import('../store/store').useStore;
let persistence: typeof import('./persistence');
let linked: typeof import('./linkedFiles');
let storageFolder: typeof import('./storageFolder');
let missing: typeof import('./missingSource');
let resetData: typeof import('./resetData');

beforeAll(async () => {
  const g = globalThis as { document?: unknown; indexedDB?: unknown };
  g.document ??= { documentElement: {} };
  g.indexedDB = idb;
  ({ useStore } = await import('../store/store'));
  persistence = await import('./persistence');
  linked = await import('./linkedFiles');
  storageFolder = await import('./storageFolder');
  missing = await import('./missingSource');
  resetData = await import('./resetData');
});

const FILES = 'assetFiles';
const ASSETS = 'assets';
const PROJECTS = 'project';
const SETTINGS = 'settings';

let disk: FakeDisk;
let seq = 0;
/** Fresh ids per test: the persistence module remembers what it wrote. */
const nextId = (prefix: string) => `${prefix}_${++seq}`;

function media(name: string, size = 2048, lastModified = 1_700_000_000_000): File {
  return new File([new Uint8Array(size)], name, { type: 'video/mp4', lastModified });
}

function assetOf(id: string, file: File, extra: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id,
    file,
    kind: 'video',
    durationMs: 5000,
    width: 1920,
    height: 1080,
    hasAudio: false,
    audioTracks: [],
    thumbnails: [],
    ...extra,
  };
}

/** A file the user picked while linking: a File that came with a handle. */
async function pickLinked(name: string): Promise<{ file: File; handle: FakeFileHandle }> {
  const handle = fakeFileHandle(disk, media(name));
  const file = await linked.fileFromHandle(handle as unknown as ReadOnlyFileHandle);
  return { file, handle };
}

/** Open a new project holding `assets`, and write it all to the database. */
async function saveProject(assets: MediaAsset[]): Promise<string> {
  const s = useStore.getState();
  s.resetProject();
  const projectId = nextId('project');
  useStore.setState({
    project: { ...useStore.getState().project, id: projectId },
    currentProjectId: projectId,
    assets: Object.fromEntries(assets.map((a) => [a.id, a])),
  });
  await persistence.saveWholeProject();
  return projectId;
}

beforeEach(async () => {
  disk = fakeDisk();
  for (const name of [FILES, ASSETS, PROJECTS, SETTINGS]) idb.dump(name).clear();
  // The folder state is module-level and outlives a test's database.
  if (storageFolder.getStorageFolder().handle) await storageFolder.setStorageFolder(null);
});

describe('a link through the persistence helpers', () => {
  it('is stored as a record holding the handle, and no bytes', async () => {
    const { file, handle } = await pickLinked('rush.mp4');
    const id = nextId('asset');
    await saveProject([assetOf(id, file)]);

    const record = idb.dump(FILES).get(id);
    expect(record).not.toBeInstanceOf(File);
    expect(linked.isLinkedFileRef(record)).toBe(true);
    expect(record).toMatchObject({
      linked: true,
      root: null,
      segments: null,
      name: 'rush.mp4',
      size: file.size,
      lastModified: file.lastModified,
    });
    expect((record as { handle: unknown }).handle).toBe(handle);
    // Not counted among the files the browser holds: there are no bytes here
    // for the "move to the folder" note to offer to move.
    expect(await persistence.countBrowserHeldFiles()).toBe(0);
  });

  it('round-trips: the restore reopens the original from the record', async () => {
    const { file } = await pickLinked('rush.mp4');
    const id = nextId('asset');
    const projectId = await saveProject([assetOf(id, file)]);

    const restored = await persistence.loadProjectById(projectId);
    expect(restored?.assets).toHaveLength(1);
    expect(restored!.assets[0]!.file).toBe(file);
    expect(restored!.assets[0]!.disconnected).toBe(false);
    expect(linked.getLockedLinks().has(id)).toBe(false);
  });

  it('keeps storing a File that came without a handle as a File', async () => {
    const file = media('from-input.mp4');
    const id = nextId('asset');
    await saveProject([assetOf(id, file)]);
    expect(idb.dump(FILES).get(id)).toBe(file);
    expect(await persistence.countBrowserHeldFiles()).toBe(1);
  });

  it('records a file found under an access root by root and path', async () => {
    const inner = fakeFileHandle(disk, media('b.mp4'));
    const dir = fakeDirectoryHandle(disk, 'rushes', [fakeDirectoryHandle(disk, 'day 2', [inner])]);
    const root = await linked.addAccessRoot(dir as unknown as ReadOnlyDirectoryHandle);
    const file = await linked.fileFromHandle(inner as unknown as ReadOnlyFileHandle, {
      root,
      segments: ['day 2', 'b.mp4'],
    });
    const id = nextId('asset');
    const projectId = await saveProject([assetOf(id, file)]);
    expect(idb.dump(FILES).get(id)).toMatchObject({ linked: true, root, segments: ['day 2', 'b.mp4'] });

    // The file's own handle wants a prompt; the root is allowed. One
    // permission on the folder is enough to reopen the file.
    inner.permission = 'granted';
    const stored = idb.dump(FILES).get(id) as { handle: FakeFileHandle };
    stored.handle = fakeFileHandle(disk, media('b.mp4'), 'prompt');
    const restored = await persistence.loadProjectById(projectId);
    expect(restored!.assets[0]!.disconnected).toBe(false);
    expect(disk.prompts).toEqual([]);
  });

  it('keeps the access roots under a key of their own, apart from the storage folder', async () => {
    const dir = fakeDirectoryHandle(disk, 'rushes');
    const id = await linked.addAccessRoot(dir as unknown as ReadOnlyDirectoryHandle);
    const settings = idb.dump(SETTINGS);
    expect(settings.get('storageFolder')).toBeUndefined();
    expect(settings.get('linkedAccessRoots')).toEqual([{ id, handle: dir }]);
    // The same folder picked again is the same root.
    const again = fakeDirectoryHandle(disk, 'rushes', [], dir);
    expect(await linked.addAccessRoot(again as unknown as ReadOnlyDirectoryHandle)).toBe(id);
  });
});

describe('a link the browser will not open yet', () => {
  it('restores disconnected and waiting, without prompting', async () => {
    const { file, handle } = await pickLinked('rush.mp4');
    const id = nextId('asset');
    const projectId = await saveProject([assetOf(id, file)]);

    handle.permission = 'prompt';
    const restored = await persistence.loadProjectById(projectId);
    const asset = restored!.assets[0]!;
    expect(asset.disconnected).toBe(true);
    expect(missing.isMissingSource(asset.file)).toBe(true);
    expect(asset.file.name).toBe('rush.mp4');
    expect(linked.getLockedLinks().has(id)).toBe(true);
    expect(disk.prompts).toEqual([]);
  });

  it('is not overwritten by a save of the placeholder standing in for it', async () => {
    const { file, handle } = await pickLinked('rush.mp4');
    const id = nextId('asset');
    const projectId = await saveProject([assetOf(id, file)]);
    handle.permission = 'prompt';
    const restored = await persistence.loadProjectById(projectId);
    const waiting = restored!.assets[0]!;

    const renamed = { ...waiting, thumbnails: ['data:,'] };
    await persistence.syncAssets({ [id]: renamed }, { [id]: waiting }, useStore.getState().project);
    expect(linked.isLinkedFileRef(idb.dump(FILES).get(id))).toBe(true);
  });

  it('asks once per access root, read-only, and reopens every file under it', async () => {
    const a = fakeFileHandle(disk, media('a.mp4'));
    const b = fakeFileHandle(disk, media('b.mp4'));
    const dir = fakeDirectoryHandle(disk, 'rushes', [a, b]);
    const root = await linked.addAccessRoot(dir as unknown as ReadOnlyDirectoryHandle);
    const ids = [nextId('asset'), nextId('asset')];
    const files = [
      await linked.fileFromHandle(a as unknown as ReadOnlyFileHandle, { root, segments: ['a.mp4'] }),
      await linked.fileFromHandle(b as unknown as ReadOnlyFileHandle, { root, segments: ['b.mp4'] }),
    ];
    const projectId = await saveProject(ids.map((id, i) => assetOf(id, files[i]!)));

    // A new session: nothing is allowed until the user clicks.
    dir.permission = 'prompt';
    for (const id of ids) {
      (idb.dump(FILES).get(id) as { handle: FakeFileHandle }).handle = fakeFileHandle(disk, media('x'), 'prompt');
    }
    const restored = await persistence.loadProjectById(projectId);
    expect(restored!.assets.every((asset) => asset.disconnected)).toBe(true);
    // The real reconnect probes the media, which needs a decoder; what is
    // under test here is which file it is handed.
    const reopened: Record<string, File> = {};
    useStore.setState({
      assets: Object.fromEntries(restored!.assets.map((asset) => [asset.id, asset])),
      reconnectAsset: async (id: string, file: File) => {
        reopened[id] = file;
        const current = useStore.getState().assets[id]!;
        useStore.setState({
          assets: { ...useStore.getState().assets, [id]: { ...current, file, disconnected: false } },
        });
      },
    });

    const result = await persistence.reconnectLinkedAssets({ ask: true });
    expect(result).toEqual({ reconnected: 2, locked: 0 });
    expect(disk.prompts).toEqual(['rushes']);
    expect(reopened[ids[0]!]).toBe(files[0]);
    expect(reopened[ids[1]!]).toBe(files[1]);
    expect(linked.getLockedLinks().has(ids[0]!)).toBe(false);
    expect(new Set(disk.modes)).toEqual(new Set(['read']));
  });

  it('stops asking at the first refusal', async () => {
    const picks = [await pickLinked('a.mp4'), await pickLinked('b.mp4'), await pickLinked('c.mp4')];
    const ids = picks.map(() => nextId('asset'));
    const projectId = await saveProject(ids.map((id, i) => assetOf(id, picks[i]!.file)));
    for (const { handle } of picks) {
      handle.permission = 'prompt';
      handle.onRequest = 'denied';
    }
    const restored = await persistence.loadProjectById(projectId);
    useStore.setState({ assets: Object.fromEntries(restored!.assets.map((a) => [a.id, a])) });

    const result = await persistence.reconnectLinkedAssets({ ask: true });
    expect(result.reconnected).toBe(0);
    expect(disk.prompts).toHaveLength(1);
  });

  it('upgrades loose links inside a granted folder to root and path', async () => {
    const { file, handle } = await pickLinked('a.mp4');
    const outside = await pickLinked('elsewhere.mp4');
    const ids = [nextId('asset'), nextId('asset')];
    await saveProject([assetOf(ids[0]!, file), assetOf(ids[1]!, outside.file)]);

    const dir = fakeDirectoryHandle(disk, 'rushes', [fakeDirectoryHandle(disk, 'day 1', [handle])]);
    expect(await persistence.adoptAccessRoot(dir as unknown as ReadOnlyDirectoryHandle)).toBe(1);
    const roots = idb.dump(SETTINGS).get('linkedAccessRoots') as { id: string }[];
    const root = roots.find((r) => (r as unknown as { handle: unknown }).handle === dir)!.id;
    expect(idb.dump(FILES).get(ids[0]!)).toMatchObject({ linked: true, root, segments: ['day 1', 'a.mp4'] });
    expect(idb.dump(FILES).get(ids[1]!)).toMatchObject({ linked: true, root: null, segments: null });
    expect(disk.writes).toEqual([]);
  });
});

describe('a link whose original is no longer what was linked', () => {
  it('stays disconnected, and not waiting, when the file was edited', async () => {
    const { file, handle } = await pickLinked('rush.mp4');
    const id = nextId('asset');
    const projectId = await saveProject([assetOf(id, file)]);

    handle.file = media('rush.mp4', file.size + 1, file.lastModified + 60_000);
    const restored = await persistence.loadProjectById(projectId);
    expect(restored!.assets[0]!.disconnected).toBe(true);
    expect(linked.getLockedLinks().has(id)).toBe(false);
  });

  it('stays disconnected when the file is gone, without failing the restore', async () => {
    const { file, handle } = await pickLinked('rush.mp4');
    const kept = await pickLinked('kept.mp4');
    const ids = [nextId('asset'), nextId('asset')];
    const projectId = await saveProject([assetOf(ids[0]!, file), assetOf(ids[1]!, kept.file)]);

    handle.file = null;
    const restored = await persistence.loadProjectById(projectId);
    const byId = Object.fromEntries(restored!.assets.map((a) => [a.id, a]));
    expect(byId[ids[0]!]!.disconnected).toBe(true);
    expect(byId[ids[1]!]!.disconnected).toBe(false);
  });
});

/**
 * Every path that deletes something, run over a link. In each, the link's
 * record may go; its file, its handle and its root must see nothing but reads.
 */
describe('deletion paths never reach a linked original', () => {
  /** A project with one linked asset under an access root, and one loose. */
  async function linkedLibrary() {
    const inRoot = fakeFileHandle(disk, media('in-root.mp4'));
    const dir = fakeDirectoryHandle(disk, 'rushes', [inRoot]);
    const root = await linked.addAccessRoot(dir as unknown as ReadOnlyDirectoryHandle);
    const rooted = await linked.fileFromHandle(inRoot as unknown as ReadOnlyFileHandle, {
      root,
      segments: ['in-root.mp4'],
    });
    const loose = await pickLinked('loose.mp4');
    const ids = [nextId('asset'), nextId('asset')];
    const assets = [assetOf(ids[0]!, rooted), assetOf(ids[1]!, loose.file)];
    const projectId = await saveProject(assets);
    return { projectId, ids, assets, dir };
  }

  const expectUntouched = () => {
    expect(disk.writes).toEqual([]);
    expect(disk.modes.filter((mode) => mode !== 'read')).toEqual([]);
  };

  it('removing the asset, and undoing the removal', async () => {
    const { ids, assets } = await linkedLibrary();
    const project = useStore.getState().project;
    const before = Object.fromEntries(assets.map((a) => [a.id, a]));

    await persistence.syncAssets({}, before, project);
    expect(idb.dump(ASSETS).size).toBe(0);
    expectUntouched();

    // The undo brings the same assets back: their Files still know their
    // handles, so they are still links and still nothing is copied.
    await persistence.syncAssets(before, {}, project);
    for (const id of ids) expect(linked.isLinkedFileRef(idb.dump(FILES).get(id))).toBe(true);
    expect(idb.dump(ASSETS).size).toBe(2);
    expectUntouched();
  });

  it('deleting the project', async () => {
    const { projectId } = await linkedLibrary();
    await persistence.deleteProjectFromDb(projectId);
    expect(idb.dump(FILES).size).toBe(0);
    expect(idb.dump(ASSETS).size).toBe(0);
    expectUntouched();
  });

  it('the orphan sweep', async () => {
    await linkedLibrary();
    // No project is valid any more: everything in the library is an orphan.
    await persistence.sweepOrphanAssets(new Set());
    expect(idb.dump(FILES).size).toBe(0);
    expect(idb.dump(ASSETS).size).toBe(0);
    expectUntouched();
  });

  it('relinking the asset to another file', async () => {
    const { ids, assets } = await linkedLibrary();
    const project = useStore.getState().project;
    const replacement = media('replacement.mp4');
    const next = { ...assets[1]!, file: replacement };
    await persistence.syncAssets(
      { [ids[0]!]: assets[0]!, [ids[1]!]: next },
      { [ids[0]!]: assets[0]!, [ids[1]!]: assets[1]! },
      project,
    );
    expect(idb.dump(FILES).get(ids[1]!)).toBe(replacement);
    expectUntouched();
  });

  /**
   * The storage folder and an access root on the SAME directory, holding both
   * a copy the app made and an original the user linked. The folder is
   * read-write and its copies are the app's to delete; the link next to them
   * is not, whatever handle it is reached through.
   */
  async function sharedDirectoryLibrary() {
    const original = fakeFileHandle(disk, media('original.mp4'));
    const copyRef: FolderFileRef = {
      folder: true,
      path: 'copy [asset_copy].mp4',
      name: 'copy.mp4',
      type: 'video/mp4',
      lastModified: 1,
      size: 16,
    };
    const copy = fakeFileHandle(disk, media(copyRef.path, 16, 1));
    const storageDir = fakeDirectoryHandle(disk, 'library', [original, copy]);
    const rootDir = fakeDirectoryHandle(disk, 'library', [], storageDir);
    await storageFolder.setStorageFolder(storageDir as unknown as FileSystemDirectoryHandle);
    const root = await linked.addAccessRoot(rootDir as unknown as ReadOnlyDirectoryHandle);
    const file = await linked.fileFromHandle(original as unknown as ReadOnlyFileHandle, {
      root,
      segments: ['original.mp4'],
    });
    const linkId = nextId('asset');
    const copyId = nextId('asset');
    const projectId = await saveProject([assetOf(linkId, file)]);
    // The copied asset, as an earlier import with the folder in use left it.
    const { file: _file, ...meta } = assetOf(copyId, media('copy.mp4'));
    idb.dump(ASSETS).set(copyId, { ...meta, projectId });
    idb.dump(FILES).set(copyId, copyRef);
    // Asking the storage folder for read-write access is its own business;
    // only what happens from here on is under test.
    disk.modes.length = 0;
    return { projectId, linkId, copyId, copyRef, storageDir: storageDir as FakeDirectoryHandle };
  }

  it('deleting a project whose link lives in the storage folder itself', async () => {
    const { projectId, copyRef, storageDir } = await sharedDirectoryLibrary();
    await persistence.deleteProjectFromDb(projectId);
    // The app's copy goes, by name. The linked original sits right next to it
    // and is still there.
    expect(disk.writes).toEqual([{ on: 'library', method: 'removeEntry', arg: copyRef.path }]);
    expect([...storageDir.children.keys()]).toEqual(['original.mp4']);
  });

  it('moving the library to a folder, and back to the browser', async () => {
    const { linkId, copyId, storageDir } = await sharedDirectoryLibrary();
    idb.dump(ASSETS).delete(copyId);
    idb.dump(FILES).delete(copyId);
    const link = idb.dump(FILES).get(linkId);

    const elsewhere = fakeDirectoryHandle(disk, 'elsewhere');
    const into = await persistence.moveLibraryToFolder(
      elsewhere as unknown as FileSystemDirectoryHandle,
      storageDir as unknown as FileSystemDirectoryHandle,
      () => undefined,
    );
    const back = await persistence.moveLibraryToBrowser(
      storageDir as unknown as FileSystemDirectoryHandle,
      () => undefined,
    );
    // A link is not a library copy: neither move has anything to do with it.
    expect(into).toEqual({ moved: 0, failed: 0 });
    expect(back).toEqual({ moved: 0, failed: 0 });
    expect(idb.dump(FILES).get(linkId)).toBe(link);
    expectUntouched();
  });

  // Last: the erase suspends persistence for the rest of the page's life.
  it('the full data erase', async () => {
    const { copyRef, storageDir } = await sharedDirectoryLibrary();
    const loose = await pickLinked('loose.mp4');
    idb.dump(FILES).set(nextId('asset'), linked.linkRecordFor(loose.file));

    await resetData.eraseSelfcutData({ keepModels: false });
    expect(idb.deleted).toContain('selfcut');
    expect(disk.writes).toEqual([{ on: 'library', method: 'removeEntry', arg: copyRef.path }]);
    expect([...storageDir.children.keys()]).toEqual(['original.mp4']);
    expect(disk.modes.filter((mode) => mode !== 'read')).toEqual([]);
  });
});
