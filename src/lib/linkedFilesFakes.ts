/**
 * Test doubles for the linked-media tests: file-system handles that record
 * every call that could change a disk, and an in-memory IndexedDB just large
 * enough for the persistence layer.
 *
 * Not a `.test.ts` file so that both suites can share it; nothing in the app
 * imports it.
 */

/** A call that would have changed something on disk, had the handle been real. */
export interface DiskWrite {
  on: string;
  method: string;
  arg?: unknown;
}

/** What the fakes saw, shared by every handle made from one `FakeDisk`. */
export interface FakeDisk {
  /** Every destructive or writing call, in order. Empty is the invariant. */
  writes: DiskWrite[];
  /** Every permission mode asked of any handle, by `query` or `request`. */
  modes: string[];
  /** Handles `requestPermission` was called on, by name. */
  prompts: string[];
}

export function fakeDisk(): FakeDisk {
  return { writes: [], modes: [], prompts: [] };
}

export interface FakeFileHandle {
  kind: 'file';
  name: string;
  /** The entry this handle stands for: two handles on one file share it. */
  entry: object;
  permission: PermissionState;
  /** What a click on "allow" turns `prompt` into. */
  onRequest: PermissionState;
  file: File | null;
  getFile(): Promise<File>;
  isSameEntry(other: { entry?: object }): Promise<boolean>;
  queryPermission(d: { mode: string }): Promise<PermissionState>;
  requestPermission(d: { mode: string }): Promise<PermissionState>;
  createWritable(): Promise<never>;
  remove(): Promise<void>;
  move(): Promise<void>;
}

export function fakeFileHandle(
  disk: FakeDisk,
  file: File,
  permission: PermissionState = 'granted',
): FakeFileHandle {
  const handle: FakeFileHandle = {
    kind: 'file',
    name: file.name,
    entry: {},
    permission,
    onRequest: 'granted',
    file,
    async getFile() {
      if (handle.permission !== 'granted') throw new DOMException('not allowed', 'NotAllowedError');
      if (!handle.file) throw new DOMException('gone', 'NotFoundError');
      return handle.file;
    },
    async isSameEntry(other) {
      return other.entry === handle.entry;
    },
    async queryPermission(d) {
      disk.modes.push(d.mode);
      return handle.permission;
    },
    async requestPermission(d) {
      disk.modes.push(d.mode);
      disk.prompts.push(handle.name);
      if (handle.permission === 'prompt') handle.permission = handle.onRequest;
      return handle.permission;
    },
    async createWritable() {
      disk.writes.push({ on: handle.name, method: 'createWritable' });
      throw new Error('a linked file was opened for writing');
    },
    async remove() {
      disk.writes.push({ on: handle.name, method: 'remove' });
    },
    async move() {
      disk.writes.push({ on: handle.name, method: 'move' });
    },
  };
  return handle;
}

export type FakeEntry = FakeFileHandle | FakeDirectoryHandle;

export interface FakeDirectoryHandle {
  kind: 'directory';
  name: string;
  entry: object;
  permission: PermissionState;
  onRequest: PermissionState;
  children: Map<string, FakeEntry>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FakeFileHandle>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FakeDirectoryHandle>;
  removeEntry(name: string, options?: unknown): Promise<void>;
  resolve(descendant: { entry?: object }): Promise<string[] | null>;
  values(): AsyncIterable<FakeEntry>;
  isSameEntry(other: { entry?: object }): Promise<boolean>;
  queryPermission(d: { mode: string }): Promise<PermissionState>;
  requestPermission(d: { mode: string }): Promise<PermissionState>;
  remove(): Promise<void>;
  move(): Promise<void>;
}

/**
 * A directory. Pass `sharing` to make a second handle on the same directory:
 * that is what the user picking one folder twice produces, and how the
 * storage folder and an access root can be the same place on disk.
 */
export function fakeDirectoryHandle(
  disk: FakeDisk,
  name: string,
  children: FakeEntry[] = [],
  sharing?: FakeDirectoryHandle,
): FakeDirectoryHandle {
  const dir: FakeDirectoryHandle = {
    kind: 'directory',
    name,
    entry: sharing?.entry ?? {},
    permission: 'granted',
    onRequest: 'granted',
    children: sharing?.children ?? new Map(children.map((c) => [c.name, c])),
    async getFileHandle(childName, options) {
      if (options?.create) disk.writes.push({ on: name, method: 'getFileHandle:create', arg: childName });
      const child = dir.children.get(childName);
      if (!child || child.kind !== 'file') throw new DOMException('missing', 'NotFoundError');
      return child;
    },
    async getDirectoryHandle(childName, options) {
      if (options?.create) disk.writes.push({ on: name, method: 'getDirectoryHandle:create', arg: childName });
      const child = dir.children.get(childName);
      if (!child || child.kind !== 'directory') throw new DOMException('missing', 'NotFoundError');
      return child;
    },
    async removeEntry(childName) {
      disk.writes.push({ on: name, method: 'removeEntry', arg: childName });
      dir.children.delete(childName);
    },
    async resolve(descendant) {
      for (const child of dir.children.values()) {
        if (child.entry === descendant.entry) return [child.name];
        if (child.kind === 'directory') {
          const below = await child.resolve(descendant);
          if (below) return [child.name, ...below];
        }
      }
      return null;
    },
    async *values() {
      yield* dir.children.values();
    },
    async isSameEntry(other) {
      return other.entry === dir.entry;
    },
    async queryPermission(d) {
      disk.modes.push(d.mode);
      return dir.permission;
    },
    async requestPermission(d) {
      disk.modes.push(d.mode);
      disk.prompts.push(name);
      if (dir.permission === 'prompt') dir.permission = dir.onRequest;
      return dir.permission;
    },
    async remove() {
      disk.writes.push({ on: name, method: 'remove' });
    },
    async move() {
      disk.writes.push({ on: name, method: 'move' });
    },
  };
  return dir;
}

/* -------------------------------------------------------------------------- */
/* IndexedDB                                                                  */
/* -------------------------------------------------------------------------- */

interface FakeStore {
  keyPath: string | null;
  data: Map<string, unknown>;
}

/**
 * The slice of IndexedDB lib/idb.ts and lib/persistence.ts use. Values are
 * kept by reference rather than structured-cloned, which is what lets a test
 * find the very handle it stored. A transaction completes once its requests
 * have settled and someone is listening, the way the real one commits when
 * the event loop finds nothing left pending on it.
 */
export class FakeIndexedDB {
  stores = new Map<string, FakeStore>();
  version = 0;
  deleted: string[] = [];

  /** The raw contents of a store, for assertions. */
  dump(name: string): Map<string, unknown> {
    return this.stores.get(name)?.data ?? new Map();
  }

  open(_name: string, version: number) {
    const req: { result?: unknown; error: null; onupgradeneeded?: (e: { oldVersion: number }) => void; onsuccess?: () => void; onerror?: () => void } = { error: null };
    setTimeout(() => {
      req.result = this.connection();
      if (this.version < version) {
        const oldVersion = this.version;
        this.version = version;
        req.onupgradeneeded?.({ oldVersion });
      }
      req.onsuccess?.();
    }, 0);
    return req;
  }

  deleteDatabase(name: string) {
    const req: { onsuccess?: () => void; onerror?: () => void; onblocked?: () => void } = {};
    setTimeout(() => {
      this.deleted.push(name);
      this.stores.clear();
      this.version = 0;
      req.onsuccess?.();
    }, 0);
    return req;
  }

  async databases() {
    return [{ name: 'selfcut', version: this.version }];
  }

  private connection() {
    const stores = this.stores;
    return {
      objectStoreNames: { contains: (name: string) => stores.has(name) },
      createObjectStore: (name: string, options?: { keyPath?: string }) => {
        stores.set(name, { keyPath: options?.keyPath ?? null, data: new Map() });
      },
      deleteObjectStore: (name: string) => void stores.delete(name),
      close: () => undefined,
      transaction: (_names: string | string[], _mode?: string) => transaction(stores),
    };
  }
}

function transaction(stores: Map<string, FakeStore>) {
  let pending = 0;
  let done = false;
  const tx: {
    error: null;
    oncomplete?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    objectStore: (name: string) => unknown;
    commit: () => void;
  } = {
    error: null,
    // It does by itself, see `settle`.
    commit: () => {},
    objectStore: (name: string) => {
      const store = stores.get(name);
      if (!store) throw new Error(`no object store ${name}`);
      const sortedKeys = () => [...store.data.keys()].sort();
      return {
        put: (value: unknown, key?: string) =>
          request(() => {
            const k = store.keyPath ? (value as Record<string, string>)[store.keyPath]! : key!;
            store.data.set(k, value);
            return k;
          }),
        get: (key: string) => request(() => store.data.get(key)),
        delete: (key: string) => request(() => void store.data.delete(key)),
        getAll: () => request(() => sortedKeys().map((k) => store.data.get(k))),
        getAllKeys: () => request(() => sortedKeys()),
      };
    },
  };
  // Polled rather than fired once: callers attach `oncomplete` after their
  // last request, sometimes a few microtasks later.
  const settle = (tries = 0) => {
    setTimeout(() => {
      if (done || pending > 0) return;
      if (tx.oncomplete) {
        done = true;
        tx.oncomplete();
      } else if (tries < 20) {
        settle(tries + 1);
      }
    }, 0);
  };
  function request<T>(run: () => T) {
    const req: { result?: T; error: null; onsuccess?: () => void; onerror?: () => void } = { error: null };
    pending += 1;
    // The write is applied at once and reported later, so two requests queued
    // back to back see each other in order.
    req.result = run();
    queueMicrotask(() => {
      queueMicrotask(() => {
        req.onsuccess?.();
        pending -= 1;
        settle();
      });
    });
    return req;
  }
  settle();
  return tx;
}
