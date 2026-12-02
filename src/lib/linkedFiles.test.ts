import { beforeAll, describe, expect, it } from 'vitest';
import {
  isLinkedFileRef,
  resolveStorageMode,
  sameIdentity,
  walkDirectory,
  type LinkedFileRef,
  type ReadOnlyDirectoryHandle,
  type ReadOnlyFileHandle,
} from './linkedFiles';
import { isFolderFileRef, type FolderFileRef } from './storageFolder';
import { mediaKeyOf, mediaKeyOfParts } from './mediaKey';
import { fakeDirectoryHandle, fakeDisk, fakeFileHandle } from './linkedFilesFakes';

/**
 * The pure half of linked media: what counts as a link record, when a reopened
 * file is still the one that was linked, and which mode an import follows.
 *
 * The record checks matter more than they look. A link names one of the
 * user's original files and a folder record names a copy the app deletes, so
 * the two guards must never both say yes to one value.
 */

function media(name = 'rush.mp4', size = 1234, lastModified = 1_700_000_000_000): File {
  return new File([new Uint8Array(size)], name, { type: 'video/mp4', lastModified });
}

function linkTo(file: File, extra: Partial<LinkedFileRef> = {}): LinkedFileRef {
  return {
    linked: true,
    handle: fakeFileHandle(fakeDisk(), file) as unknown as ReadOnlyFileHandle,
    root: null,
    segments: null,
    name: file.name,
    type: file.type,
    lastModified: file.lastModified,
    size: file.size,
    ...extra,
  };
}

const folderRef: FolderFileRef = {
  folder: true,
  path: 'rush [asset_1].mp4',
  name: 'rush.mp4',
  type: 'video/mp4',
  lastModified: 1,
  size: 2,
};

describe('record type guards', () => {
  it('recognises a loose link and a link under a root', () => {
    const file = media();
    expect(isLinkedFileRef(linkTo(file))).toBe(true);
    expect(isLinkedFileRef(linkTo(file, { root: 'root_1', segments: ['day 1', 'rush.mp4'] }))).toBe(true);
  });

  it('rejects a root without a path, and a path without a root', () => {
    const file = media();
    expect(isLinkedFileRef(linkTo(file, { root: 'root_1', segments: null }))).toBe(false);
    expect(isLinkedFileRef(linkTo(file, { root: 'root_1', segments: [] }))).toBe(false);
    expect(isLinkedFileRef(linkTo(file, { root: null, segments: ['rush.mp4'] }))).toBe(false);
  });

  it('rejects anything that is not a link', () => {
    expect(isLinkedFileRef(null)).toBe(false);
    expect(isLinkedFileRef(media())).toBe(false);
    expect(isLinkedFileRef({ ...linkTo(media()), handle: null })).toBe(false);
    expect(isLinkedFileRef({ ...linkTo(media()), handle: fakeDirectoryHandle(fakeDisk(), 'd') })).toBe(false);
  });

  // The deletion paths all take a FolderFileRef. These are the checks that
  // keep a link from ever being handed to one of them.
  it('never takes a link for a folder copy, nor a folder copy for a link', () => {
    const link = linkTo(media());
    expect(isFolderFileRef(link)).toBe(false);
    expect(isLinkedFileRef(folderRef)).toBe(false);
  });

  it('trusts neither guard on a record carrying both sets of marks', () => {
    const hybrid = { ...linkTo(media()), ...folderRef };
    expect(isFolderFileRef(hybrid)).toBe(false);
    expect(isLinkedFileRef(hybrid)).toBe(false);
  });

  it('keeps the two record types apart at compile time', () => {
    const link = linkTo(media());
    // @ts-expect-error a link is not assignable to the record deletions take
    const asFolder: FolderFileRef = link;
    const root = fakeDirectoryHandle(fakeDisk(), 'rushes') as unknown as ReadOnlyDirectoryHandle;
    // @ts-expect-error an access root is not assignable to the directory type the folder I/O writes through
    const asWritable: FileSystemDirectoryHandle = root;
    // @ts-expect-error a link's handle has no way to delete an entry
    void root.removeEntry;
    // @ts-expect-error nor to open the file for writing
    void link.handle.createWritable;
    expect(asFolder).toBe(link);
    expect(asWritable).toBe(root);
  });
});

describe('sameIdentity', () => {
  it('accepts the file that was linked', () => {
    const file = media();
    expect(sameIdentity(linkTo(file), file)).toBe(true);
  });

  it('refuses a file edited since, by size or by date', () => {
    const file = media('rush.mp4', 1000, 5000);
    expect(sameIdentity(linkTo(file), media('rush.mp4', 1001, 5000))).toBe(false);
    expect(sameIdentity(linkTo(file), media('rush.mp4', 1000, 5001))).toBe(false);
  });
});

describe('media cache keys', () => {
  // The caches must hit for a linked file exactly as they do for a copied
  // one, and the startup sweep must be able to vouch for a link from its
  // record alone, without opening the original.
  it('are the same from a link record as from the file itself', () => {
    const file = media('a#b.mkv', 4096, 1_650_000_000_000);
    const ref = linkTo(file);
    expect(mediaKeyOfParts(ref.size, ref.lastModified, ref.name)).toBe(mediaKeyOf(file));
  });
});

describe('resolveStorageMode', () => {
  it('copies wherever the browser cannot link, whatever was chosen', () => {
    expect(resolveStorageMode({ supported: false, preference: 'link', folderConfigured: false })).toBe('copy');
    expect(resolveStorageMode({ supported: false, preference: null, folderConfigured: false })).toBe('copy');
  });

  it('links by default where it can', () => {
    expect(resolveStorageMode({ supported: true, preference: null, folderConfigured: false })).toBe('link');
  });

  // A storage folder chosen before this preference existed keeps doing what
  // the user set it up to do.
  it('keeps copying by default once a storage folder is configured', () => {
    expect(resolveStorageMode({ supported: true, preference: null, folderConfigured: true })).toBe('copy');
  });

  it('lets an explicit choice win either way', () => {
    expect(resolveStorageMode({ supported: true, preference: 'copy', folderConfigured: false })).toBe('copy');
    expect(resolveStorageMode({ supported: true, preference: 'link', folderConfigured: true })).toBe('link');
  });
});

describe('walkDirectory', () => {
  const disk = fakeDisk();
  const tree = fakeDirectoryHandle(disk, 'rushes', [
    fakeFileHandle(disk, media('a.mp4')),
    fakeDirectoryHandle(disk, 'day 2', [
      fakeFileHandle(disk, media('b.mp4')),
      fakeDirectoryHandle(disk, 'audio', [fakeFileHandle(disk, media('c.wav'))]),
    ]),
  ]) as unknown as ReadOnlyDirectoryHandle;

  it('finds every file with the names leading to it', async () => {
    const found = await walkDirectory(tree);
    expect(found.map((f) => f.segments)).toEqual([
      ['a.mp4'],
      ['day 2', 'b.mp4'],
      ['day 2', 'audio', 'c.wav'],
    ]);
  });

  it('keeps only the names asked for', async () => {
    const found = await walkDirectory(tree, (name) => name === 'c.wav');
    expect(found.map((f) => f.segments)).toEqual([['day 2', 'audio', 'c.wav']]);
  });

  it('only reads', () => {
    expect(disk.writes).toEqual([]);
  });
});

describe('mediaPickerTypes', () => {
  let mediaPickerTypes: typeof import('../ui/mediaPicker').mediaPickerTypes;
  let MEDIA_ACCEPT: string;

  beforeAll(async () => {
    const g = globalThis as { document?: unknown };
    g.document ??= { documentElement: {} };
    ({ mediaPickerTypes, MEDIA_ACCEPT } = await import('../ui/mediaPicker'));
  });

  // `showOpenFilePicker` throws a TypeError, and shows no dialog, for a key
  // that is not a MIME type or an extension that does not start with a dot.
  it('only uses keys and extensions the picker accepts', () => {
    for (const type of mediaPickerTypes()) {
      for (const [mime, extensions] of Object.entries(type.accept)) {
        expect(mime).toMatch(/^[a-z]+\/[a-z0-9.+*-]+$/);
        expect(extensions.length).toBeGreaterThan(0);
        for (const ext of extensions) expect(ext).toMatch(/^\.[A-Za-z0-9]{1,16}$/);
      }
    }
  });

  it('offers every extension the input accepts', () => {
    const offered = new Set(mediaPickerTypes().flatMap((type) => Object.values(type.accept).flat()));
    const accepted = MEDIA_ACCEPT.split(',').filter((token) => token.startsWith('.'));
    expect(accepted.filter((ext) => !offered.has(ext))).toEqual([]);
  });
});
