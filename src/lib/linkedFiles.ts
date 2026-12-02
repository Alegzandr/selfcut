import { SETTINGS_STORE, db, requestDone, txDone } from './idb';
import { STORAGE_MODE_KEY } from '../store/constants';
import { getStorageFolder, subscribeStorageFolder } from './storageFolder';

/**
 * Linked media: the library referencing the user's ORIGINAL files in place,
 * the way a desktop editor does, instead of keeping a copy of every import.
 *
 * A copy costs the file's size again on disk and the time to write it, which
 * for a card of rushes is gigabytes and minutes spent to end up with the same
 * bytes twice. The File System Access API hands out a `FileSystemFileHandle`
 * for a file the user picked or dropped, and a handle can be stored in
 * IndexedDB: the database then holds a few hundred bytes per asset and the
 * footage stays where it is.
 *
 * THE RULE THIS MODULE EXISTS TO ENFORCE: a linked file is the user's own
 * footage, and SelfCut never deletes, moves, renames, truncates or writes to
 * it. Three things make that a property of the types rather than of care:
 *
 *  - Handles reached through a link are only ever typed as `ReadOnlyFileHandle`
 *    and `ReadOnlyDirectoryHandle` below, which have no `removeEntry`,
 *    `createWritable`, `move` or `remove`, and no way to create an entry. Code
 *    that tried to call one would not compile, and such a handle is not
 *    assignable to the `FileSystemDirectoryHandle` the storage-folder I/O takes.
 *  - A link record (`LinkedFileRef`) shares no discriminant with the
 *    storage-folder record (`FolderFileRef`): no `folder: true`, and no `path`
 *    string that could be read as a name inside the storage folder. Every
 *    deletion path in persistence.ts takes a `FolderFileRef`.
 *  - Permission is only ever queried and requested with `mode: 'read'`.
 *
 * The storage folder (lib/storageFolder.ts) is the opposite kind of place: a
 * directory opened read-write whose files are the app's copies and do get
 * deleted. The two never share a handle, a settings key or a type, even when
 * the user happens to point both at the same directory on disk.
 *
 * Chromium desktop only. Everything here is feature-detected; a browser
 * without the API never produces a handle, so it never produces a link, and
 * keeps copying exactly as before.
 */

/** Read-only permission, the only mode a link is ever asked for. */
const READ = { mode: 'read' } as const;

/**
 * The part of a `FileSystemFileHandle` a link may use. Deliberately without
 * `createWritable`, `move` and `remove`.
 */
export interface ReadOnlyFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
  isSameEntry(other: ReadOnlyFileHandle | ReadOnlyDirectoryHandle): Promise<boolean>;
  queryPermission?(descriptor: typeof READ): Promise<PermissionState>;
  requestPermission?(descriptor: typeof READ): Promise<PermissionState>;
}

/**
 * The part of a `FileSystemDirectoryHandle` an access root may use.
 * Deliberately without `removeEntry`, and with lookups that take no options:
 * `{ create: true }` is a write, and it cannot be expressed through this type.
 */
export interface ReadOnlyDirectoryHandle {
  readonly kind: 'directory';
  readonly name: string;
  getFileHandle(name: string): Promise<ReadOnlyFileHandle>;
  getDirectoryHandle(name: string): Promise<ReadOnlyDirectoryHandle>;
  resolve(possibleDescendant: ReadOnlyFileHandle): Promise<string[] | null>;
  isSameEntry(other: ReadOnlyFileHandle | ReadOnlyDirectoryHandle): Promise<boolean>;
  values?(): AsyncIterable<ReadOnlyFileHandle | ReadOnlyDirectoryHandle>;
  queryPermission?(descriptor: typeof READ): Promise<PermissionState>;
  requestPermission?(descriptor: typeof READ): Promise<PermissionState>;
}

/**
 * What FILES_STORE holds for an asset that references an original file.
 *
 * `name`, `type`, `lastModified` and `size` are the file's identity at the
 * time it was linked: the caches key on them (lib/mediaKey.ts), the relink
 * flow matches on the name, and a reopened file is only trusted when its size
 * and mtime still match (`sameIdentity`).
 *
 * `handle` is always kept. `root` and `segments` are set when the file sits
 * under an access root: the id of that root and the names leading from it to
 * the file. Such a file is reopened by walking from the root, so the single
 * permission the user grants on the root covers every file under it; a loose
 * file (`root: null`) needs its own.
 *
 * `segments` is an array on purpose, and the field is not called `path`: no
 * code that deletes `ref.path` from the storage folder can be handed one.
 */
export interface LinkedFileRef {
  linked: true;
  handle: ReadOnlyFileHandle;
  root: string | null;
  segments: string[] | null;
  name: string;
  type: string;
  lastModified: number;
  size: number;
}

export function isLinkedFileRef(value: unknown): value is LinkedFileRef {
  if (typeof value !== 'object' || value === null) return false;
  const ref = value as LinkedFileRef & { folder?: unknown; path?: unknown };
  // A record carrying the storage folder's marks is not a link, whatever else
  // it says: the two kinds must never be mistaken for one another.
  if (ref.folder !== undefined || ref.path !== undefined) return false;
  const rooted =
    typeof ref.root === 'string' &&
    Array.isArray(ref.segments) &&
    ref.segments.length > 0 &&
    ref.segments.every((s) => typeof s === 'string' && s.length > 0);
  const loose = ref.root === null && ref.segments === null;
  return (
    ref.linked === true &&
    typeof ref.handle === 'object' &&
    ref.handle !== null &&
    ref.handle.kind === 'file' &&
    typeof ref.handle.getFile === 'function' &&
    (rooted || loose) &&
    typeof ref.name === 'string' &&
    typeof ref.type === 'string' &&
    typeof ref.lastModified === 'number' &&
    typeof ref.size === 'number'
  );
}

/**
 * True when `file` is still the file the record was made from. Size and mtime
 * are what the OS changes on any edit, and they are two thirds of every cache
 * key: a file that fails this is a different media as far as the caches, the
 * peaks and the clips trimmed against its duration are concerned.
 */
export function sameIdentity(
  ref: Pick<LinkedFileRef, 'size' | 'lastModified'>,
  file: Pick<File, 'size' | 'lastModified'>,
): boolean {
  return ref.size === file.size && ref.lastModified === file.lastModified;
}

/* -------------------------------------------------------------------------- */
/* Storage mode                                                               */
/* -------------------------------------------------------------------------- */

/** `link`: reference originals in place. `copy`: keep a copy in the library. */
export type StorageMode = 'link' | 'copy';

/**
 * The mode imports follow, from what the browser can do, what the user chose
 * and whether a storage folder is configured.
 *
 * An explicit choice always wins where linking is possible at all. Without
 * one, linking is the default, except with a storage folder configured: that
 * folder is itself an explicit choice ("copy my media there"), made before
 * this preference existed, and it keeps meaning what it meant.
 */
export function resolveStorageMode(input: {
  supported: boolean;
  preference: StorageMode | null;
  folderConfigured: boolean;
}): StorageMode {
  if (!input.supported) return 'copy';
  if (input.preference) return input.preference;
  return input.folderConfigured ? 'copy' : 'link';
}

interface FilePickerWindow {
  showOpenFilePicker?: unknown;
  showDirectoryPicker?: unknown;
}

/** True where the browser can hand out file handles at all. */
export function linkingSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as FilePickerWindow;
  return typeof w.showOpenFilePicker === 'function' && typeof w.showDirectoryPicker === 'function';
}

function readPreference(): StorageMode | null {
  try {
    const stored = localStorage.getItem(STORAGE_MODE_KEY);
    return stored === 'link' || stored === 'copy' ? stored : null;
  } catch {
    return null;
  }
}

const modeListeners = new Set<() => void>();

/** The mode in effect right now. Cheap: called on every picker and drop. */
export function storageMode(): StorageMode {
  return resolveStorageMode({
    supported: linkingSupported(),
    preference: readPreference(),
    folderConfigured: getStorageFolder().handle !== null,
  });
}

/** True when an import should reference the original rather than copy it. */
export function linkingActive(): boolean {
  return storageMode() === 'link';
}

export function setStorageMode(mode: StorageMode): void {
  try {
    localStorage.setItem(STORAGE_MODE_KEY, mode);
  } catch {
    /* the preference just will not persist */
  }
  for (const fn of [...modeListeners]) fn();
}

/**
 * Shaped for `useSyncExternalStore`. Also fires when the storage folder
 * changes, since the default depends on whether one is configured.
 */
export function subscribeStorageMode(fn: () => void): () => void {
  modeListeners.add(fn);
  const offFolder = subscribeStorageFolder(fn);
  return () => {
    modeListeners.delete(fn);
    offFolder();
  };
}

/* -------------------------------------------------------------------------- */
/* Access roots                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Where the access roots are kept in SETTINGS_STORE. A key of its own, apart
 * from the storage folder's: that one is a read-write directory of app-owned
 * copies, these are read-only views of the user's own folders.
 */
const ROOTS_KEY = 'linkedAccessRoots';

interface StoredRoot {
  id: string;
  handle: ReadOnlyDirectoryHandle;
}

function isStoredRoot(value: unknown): value is StoredRoot {
  if (typeof value !== 'object' || value === null) return false;
  const root = value as StoredRoot;
  return (
    typeof root.id === 'string' &&
    typeof root.handle === 'object' &&
    root.handle !== null &&
    root.handle.kind === 'directory'
  );
}

/** Every access root this session knows, by id. */
const roots = new Map<string, ReadOnlyDirectoryHandle>();

export function accessRoot(id: string): ReadOnlyDirectoryHandle | null {
  return roots.get(id) ?? null;
}

/**
 * Read the stored roots. Runs once at startup, before the project is restored,
 * for the same reason the storage folder is loaded first: whether a linked
 * asset can be opened is decided by what its root answers.
 */
export async function loadAccessRoots(): Promise<void> {
  try {
    const d = await db();
    const stored = await requestDone(
      d.transaction(SETTINGS_STORE, 'readonly').objectStore(SETTINGS_STORE).get(ROOTS_KEY),
    );
    if (!Array.isArray(stored)) return;
    for (const root of stored) if (isStoredRoot(root)) roots.set(root.id, root.handle);
  } catch (err) {
    console.warn('[linkedFiles] access roots could not be read:', err);
  }
}

/** Read, change and write the stored list in one transaction. */
async function updateStoredRoots(change: (list: StoredRoot[]) => StoredRoot[]): Promise<void> {
  const d = await db();
  const tx = d.transaction(SETTINGS_STORE, 'readwrite');
  const store = tx.objectStore(SETTINGS_STORE);
  const stored = await requestDone(store.get(ROOTS_KEY));
  const list = Array.isArray(stored) ? stored.filter(isStoredRoot) : [];
  store.put(change(list), ROOTS_KEY);
  await txDone(tx);
}

/**
 * Remember a directory the user granted, and return its id. A directory that
 * is already a root keeps the id it has, so picking the same folder twice does
 * not split its files between two roots (and two prompts).
 */
export async function addAccessRoot(dir: ReadOnlyDirectoryHandle): Promise<string> {
  for (const [id, known] of roots) {
    if (await known.isSameEntry(dir).catch(() => false)) {
      // The handle just picked carries this session's permission; the stored
      // one may still be waiting for it.
      roots.set(id, dir);
      return id;
    }
  }
  const id = `root_${crypto.randomUUID().slice(0, 8)}`;
  roots.set(id, dir);
  try {
    await updateStoredRoots((list) => [...list.filter((r) => r.id !== id), { id, handle: dir }]);
  } catch (err) {
    // Not fatal: the files under it still carry their own handle, and are
    // simply asked for one by one next session.
    console.warn('[linkedFiles] access root could not be saved:', err);
  }
  return id;
}

/**
 * Forget the roots no link refers to any more. Only records are dropped: a
 * root is a remembered permission, there is nothing on disk to clean up.
 */
export async function pruneAccessRoots(inUse: ReadonlySet<string>): Promise<void> {
  const stale = [...roots.keys()].filter((id) => !inUse.has(id));
  if (stale.length === 0) return;
  for (const id of stale) roots.delete(id);
  try {
    await updateStoredRoots((list) => list.filter((r) => inUse.has(r.id)));
  } catch (err) {
    console.warn('[linkedFiles] unused access roots could not be pruned:', err);
  }
}

/* -------------------------------------------------------------------------- */
/* Files that came with a handle                                              */
/* -------------------------------------------------------------------------- */

/** Where a File came from, for the record `putAsset` writes. */
export interface LinkSource {
  handle: ReadOnlyFileHandle;
  root: string | null;
  segments: string[] | null;
}

/**
 * Files obtained from a handle, so a write can tell "this File can be linked"
 * from "this File has to be copied". Same pattern as `folderRefOf`: the File
 * object itself is the key, and a File the import pipeline replaced (a remuxed
 * container, a generated clip) is a different object and is copied as before.
 */
const linkSources = new WeakMap<File, LinkSource>();

export function linkSourceOf(file: File): LinkSource | undefined {
  return linkSources.get(file);
}

/** The record to store for `file`, or null when it did not come from a handle. */
export function linkRecordFor(file: File): LinkedFileRef | null {
  const source = linkSources.get(file);
  if (!source) return null;
  return {
    linked: true,
    handle: source.handle,
    root: source.root,
    segments: source.segments,
    name: file.name,
    type: file.type,
    lastModified: file.lastModified,
    size: file.size,
  };
}

/**
 * Where `handle` sits under a known root, if it sits under one. Asked of every
 * root: a failure (a root whose permission is pending may refuse to answer) is
 * the same as "not under this one".
 */
async function locateUnderRoots(
  handle: ReadOnlyFileHandle,
): Promise<{ root: string; segments: string[] } | null> {
  for (const [id, dir] of roots) {
    const segments = await dir.resolve(handle).catch(() => null);
    if (segments && segments.length > 0) return { root: id, segments };
  }
  return null;
}

/**
 * The File behind a handle the user just picked or dropped, remembered as
 * linkable. `under` names the root and path when the caller already knows
 * them (a directory walk); otherwise the known roots are asked.
 */
export async function fileFromHandle(
  handle: ReadOnlyFileHandle,
  under?: { root: string; segments: string[] },
): Promise<File> {
  const file = await handle.getFile();
  const located = under ?? (await locateUnderRoots(handle));
  linkSources.set(file, {
    handle,
    root: located?.root ?? null,
    segments: located?.segments ?? null,
  });
  return file;
}

/** One file found by a directory walk. */
export interface WalkedFile {
  handle: ReadOnlyFileHandle;
  segments: string[];
}

/**
 * Every file under `dir`, depth first, with the names leading to it. `wanted`
 * filters by file name before anything is opened: relinking walks a folder
 * for a handful of names, and must not open every file of a whole drive.
 */
export async function walkDirectory(
  dir: ReadOnlyDirectoryHandle,
  wanted: (name: string) => boolean = () => true,
  prefix: string[] = [],
): Promise<WalkedFile[]> {
  const out: WalkedFile[] = [];
  if (!dir.values) return out;
  try {
    for await (const entry of dir.values()) {
      const segments = [...prefix, entry.name];
      if (entry.kind === 'file') {
        if (wanted(entry.name)) out.push({ handle: entry, segments });
      } else {
        out.push(...(await walkDirectory(entry, wanted, segments)));
      }
    }
  } catch (err) {
    // A subfolder the OS will not let us list is skipped, not fatal.
    console.warn('[linkedFiles] could not list', prefix.join('/') || dir.name, err);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Reopening a link                                                           */
/* -------------------------------------------------------------------------- */

async function permissionOf(
  handle: ReadOnlyFileHandle | ReadOnlyDirectoryHandle,
): Promise<PermissionState> {
  // No permission model on the handle (a private-file-system handle in some
  // browsers): reading is simply allowed.
  if (!handle.queryPermission) return 'granted';
  try {
    return await handle.queryPermission(READ);
  } catch {
    return 'denied';
  }
}

/**
 * Ask for read access. Needs a user gesture; called without one it resolves
 * `prompt` and shows nothing. Read-only, always: see the top of the file.
 */
export async function requestReadAccess(
  handle: ReadOnlyFileHandle | ReadOnlyDirectoryHandle,
): Promise<PermissionState> {
  if ((await permissionOf(handle)) === 'granted') return 'granted';
  if (!handle.requestPermission) return 'denied';
  try {
    return await handle.requestPermission(READ);
  } catch {
    return 'denied';
  }
}

/**
 * What became of an attempt to open a link:
 *  - `ready`: the original, readable and unchanged.
 *  - `locked`: the browser wants a permission only a user gesture can ask for.
 *  - `gone`: access is there but the file is not, or it is no longer the file
 *    that was linked. The asset stays disconnected and is relinked by hand.
 */
export type LinkedOpen =
  | { status: 'ready'; file: File }
  | { status: 'locked' }
  | { status: 'gone' };

async function handleUnderRoot(ref: LinkedFileRef): Promise<ReadOnlyFileHandle | 'locked' | null> {
  if (ref.root === null || ref.segments === null) return null;
  const dir = roots.get(ref.root);
  if (!dir) return null;
  if ((await permissionOf(dir)) !== 'granted') return 'locked';
  try {
    let at = dir;
    for (const name of ref.segments.slice(0, -1)) at = await at.getDirectoryHandle(name);
    return await at.getFileHandle(ref.segments[ref.segments.length - 1]!);
  } catch {
    return null;
  }
}

/**
 * Open the original a record points at, without prompting. Never throws: one
 * dead handle must not take the restore of a whole project down with it.
 *
 * The root is tried first, because its permission is the one the user was
 * asked for; the record's own handle is the fallback for a loose file, and
 * for a file whose root is gone or no longer leads to it.
 */
export async function openLinkedFile(ref: LinkedFileRef): Promise<LinkedOpen> {
  try {
    const viaRoot = await handleUnderRoot(ref);
    let handle: ReadOnlyFileHandle;
    if (viaRoot && viaRoot !== 'locked') {
      handle = viaRoot;
    } else if ((await permissionOf(ref.handle)) === 'granted') {
      handle = ref.handle;
    } else {
      // Whichever of the two is waiting, a click on the banner can ask.
      return { status: 'locked' };
    }
    const file = await handle.getFile();
    if (!sameIdentity(ref, file)) return { status: 'gone' };
    // The root and path are kept as recorded even when the file was reached
    // through its own handle, so the next write does not quietly demote it to
    // a loose link that needs a prompt of its own.
    linkSources.set(file, { handle, root: ref.root, segments: ref.segments });
    return { status: 'ready', file };
  } catch {
    // NotFoundError (moved, renamed, deleted, drive unplugged) and anything
    // else the file system can answer: the original is not there to read.
    return { status: 'gone' };
  }
}

/* -------------------------------------------------------------------------- */
/* Assets waiting for a permission                                            */
/* -------------------------------------------------------------------------- */

/**
 * Ids of the assets whose link is `locked`: restored disconnected, and one
 * click on the banner away from being readable. Kept apart from the store's
 * `disconnected` flag because that flag does not say WHY, and the banner
 * offers a different button for "needs your permission" than for "not found".
 */
let lockedIds: ReadonlySet<string> = new Set();
const lockedListeners = new Set<() => void>();

export function getLockedLinks(): ReadonlySet<string> {
  return lockedIds;
}

export function subscribeLockedLinks(fn: () => void): () => void {
  lockedListeners.add(fn);
  return () => void lockedListeners.delete(fn);
}

export function setLinkLocked(id: string, locked: boolean): void {
  if (lockedIds.has(id) === locked) return;
  const next = new Set(lockedIds);
  if (locked) next.add(id);
  else next.delete(id);
  lockedIds = next;
  for (const fn of [...lockedListeners]) fn();
}
