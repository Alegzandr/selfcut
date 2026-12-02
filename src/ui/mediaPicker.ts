/**
 * Programmatic media picker: builds a hidden <input type="file">, clicks it and
 * forwards the chosen files. Lets any command (menu bar, mobile tool rail) open
 * the OS file dialog without owning a React ref to an <input> in the DOM.
 */
/**
 * Everything the import pipeline can handle. Containers follow what mediabunny
 * reads (ISOBMFF, QuickTime, Matroska/WebM, MPEG-TS, MP3, WAVE, Ogg, ADTS,
 * FLAC); stills and subtitles have their own paths. The wildcards keep files
 * with a correct MIME type but an unlisted extension selectable - the probe
 * validates for real, this list only drives the OS dialog filter.
 */
import { PROJECT_FILE_EXT } from '../lib/projectFile';
import { PRESET_FILE_EXT } from '../effects/presetFile';
import {
  addAccessRoot,
  fileFromHandle,
  linkingActive,
  walkDirectory,
  type ReadOnlyDirectoryHandle,
  type ReadOnlyFileHandle,
} from '../lib/linkedFiles';

const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.ts', '.mts', '.m2ts', '.3gp', '.3g2'];
const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.aac', '.adts', '.ogg', '.oga', '.opus', '.flac', '.mka', '.weba'];
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.svg'];
const SUBTITLE_EXTENSIONS = ['.srt', '.vtt', '.ass', '.ssa'];

/** Subtitle containers the parser reads. */
export const SUBTITLE_ACCEPT = SUBTITLE_EXTENSIONS.join(',');

/** Everything the importer takes. Extensions as well as MIME classes: the OS
 * has no type for several of these containers, and a class alone hides them. */
export const MEDIA_ACCEPT = [
  'video/*,audio/*,image/*',
  VIDEO_EXTENSIONS.join(','),
  AUDIO_EXTENSIONS.join(','),
  IMAGE_EXTENSIONS.join(','),
  SUBTITLE_ACCEPT,
].join(',');

/** One entry of `showOpenFilePicker`'s `types`. */
export interface PickerAcceptType {
  description: string;
  accept: Record<string, string[]>;
}

/**
 * The same list as MEDIA_ACCEPT, in the shape `showOpenFilePicker` wants: MIME
 * types mapped to extensions. That API is strict where `<input accept>` is
 * lenient - a key that is not a MIME type or an extension without its dot is a
 * TypeError and no dialog at all - so the classes carry the extensions rather
 * than a made-up type per container. The description is never shown next to a
 * translated UI string of its own, and the OS dialog is in the system's
 * language anyway, so it stays a plain word. Exported for its test.
 */
export function mediaPickerTypes(): PickerAcceptType[] {
  return [
    {
      description: 'Media',
      accept: {
        'video/*': VIDEO_EXTENSIONS,
        'audio/*': AUDIO_EXTENSIONS,
        'image/*': IMAGE_EXTENSIONS,
        'text/plain': SUBTITLE_EXTENSIONS,
      },
    },
  ];
}

interface OpenPickerWindow {
  showOpenFilePicker?: (options: {
    id?: string;
    multiple?: boolean;
    excludeAcceptAllOption?: boolean;
    types?: PickerAcceptType[];
  }) => Promise<ReadOnlyFileHandle[]>;
  showDirectoryPicker?: (options: {
    id?: string;
    mode?: 'read';
    startIn?: ReadOnlyFileHandle | string;
  }) => Promise<ReadOnlyDirectoryHandle>;
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/**
 * Open the media dialog. While linking is on (lib/linkedFiles.ts) this is the
 * File System Access picker, whose files come with a handle and can therefore
 * be referenced in place instead of copied. Everywhere else, and whenever that
 * picker cannot be used, it is the hidden `<input>` as before, whose plain
 * Files are copied into the library.
 */
export function openMediaPicker(onFiles: (files: Iterable<File>) => void): void {
  const show = linkingActive() ? (window as OpenPickerWindow).showOpenFilePicker : undefined;
  if (!show) {
    pick(onFiles, false);
    return;
  }
  void (async () => {
    let handles: ReadOnlyFileHandle[];
    try {
      handles = await show({ id: 'selfcut-media', multiple: true, types: mediaPickerTypes() });
    } catch (err) {
      // Backing out of the dialog is not an error.
      if (isAbort(err)) return;
      try {
        // A filter this browser will not take must not cost the import: the
        // dialog without one still opens, and the probe validates anyway.
        if (!(err instanceof TypeError)) throw err;
        handles = await show({ id: 'selfcut-media', multiple: true });
      } catch (retryErr) {
        if (isAbort(retryErr)) return;
        console.warn('[mediaPicker] file picker unavailable, using the input:', retryErr);
        pick(onFiles, false);
        return;
      }
    }
    const files: File[] = [];
    for (const handle of handles) {
      try {
        files.push(await fileFromHandle(handle));
      } catch (err) {
        console.warn('[mediaPicker] could not open', handle.name, err);
      }
    }
    if (files.length > 0) onFiles(files);
  })();
}

/**
 * Subtitles-only variant. The generic media picker already accepts them, but
 * "Import subtitles" has to be findable as its own action - a caption file is
 * not something users think to look for behind "Import media".
 */
export function openSubtitlePicker(onFiles: (files: FileList) => void): void {
  pick(onFiles, false, { accept: SUBTITLE_ACCEPT });
}

/** Project-file variant: a single `.selfcut` document, not media. */
export function openProjectPicker(onFile: (file: File) => void): void {
  pick(
    (files) => {
      const file = files[0];
      if (file) onFile(file);
    },
    false,
    { accept: PROJECT_FILE_EXT, multiple: false },
  );
}

/**
 * Effects-preset variant: a single `.sfx` document. Some OS dialogs will not
 * filter on an extension they do not know, which is harmless - the parser
 * rejects anything that is not a preset.
 */
export function openPresetPicker(onFile: (file: File) => void): void {
  pick(
    (files) => {
      const file = files[0];
      if (file) onFile(file);
    },
    false,
    { accept: PRESET_FILE_EXT, multiple: false },
  );
}

/**
 * LUT variant: a single `.cube` colour table. Some OS dialogs won't filter on an
 * extension they don't know, which is harmless - the parser rejects anything
 * that is not a valid cube file.
 */
export function openCubePicker(onFile: (file: File) => void): void {
  pick(
    (files) => {
      const file = files[0];
      if (file) onFile(file);
    },
    false,
    { accept: '.cube', multiple: false },
  );
}

/**
 * Folder variant: the OS dialog selects a directory and hands back every file
 * inside it. Used to relink sources in bulk after a folder was renamed or moved
 * - the browser never exposes a path, so the caller matches on `file.name`.
 * No `accept` filter here: it is ignored in directory mode, and the probe
 * rejects anything unreadable anyway.
 */
export function openFolderPicker(
  onFiles: (files: Iterable<File>) => void,
  wanted?: (name: string) => boolean,
): void {
  const show = linkingActive() ? (window as OpenPickerWindow).showDirectoryPicker : undefined;
  if (!show) {
    pick(onFiles, true);
    return;
  }
  // While linking, the folder is opened as a directory handle, read-only, and
  // remembered as an access root: the files found in it are recorded by their
  // path under it, so one permission on the folder reopens all of them next
  // session. `wanted` keeps the walk from opening files nobody asked about.
  void (async () => {
    try {
      const dir = await show({ id: 'selfcut-media-folder', mode: 'read' });
      const found = await walkDirectory(dir, wanted);
      if (found.length === 0) return;
      const root = await addAccessRoot(dir);
      const files: File[] = [];
      for (const { handle, segments } of found) {
        try {
          files.push(await fileFromHandle(handle, { root, segments }));
        } catch (err) {
          console.warn('[mediaPicker] could not open', handle.name, err);
        }
      }
      if (files.length > 0) onFiles(files);
    } catch (err) {
      if (isAbort(err)) return;
      console.warn('[mediaPicker] directory picker unavailable, using the input:', err);
      pick(onFiles, true);
    }
  })();
}

/**
 * Ask the user for a folder to read from, opening next to `startIn` when one
 * is given. Read-only. Resolves null when the user backs out or the browser
 * has no such picker.
 */
export async function pickReadableFolder(
  startIn: ReadOnlyFileHandle | null,
): Promise<ReadOnlyDirectoryHandle | null> {
  const show = (window as OpenPickerWindow).showDirectoryPicker;
  if (!show) return null;
  try {
    return await show({ mode: 'read', ...(startIn ? { startIn } : { id: 'selfcut-media-folder' }) });
  } catch (err) {
    if (isAbort(err)) return null;
    throw err;
  }
}

/**
 * The files of a drop, with their handles where the browser offers them.
 *
 * `getAsFileSystemHandle()` only answers while the drop event is being
 * dispatched: every call has to be made before the first await, which is why
 * this collects all the promises up front and why callers must invoke it
 * synchronously from their handler. The plain `files` list is captured at the
 * same moment, as the fallback and as the answer for everything that is not a
 * linkable file (a browser without the method, linking turned off, a dropped
 * directory, which keeps behaving as it did).
 */
export function filesFromDrop(data: DataTransfer): Promise<File[]> {
  const plain = [...data.files];
  if (!linkingActive()) return Promise.resolve(plain);
  type HandleItem = DataTransferItem & {
    getAsFileSystemHandle?: () => Promise<ReadOnlyFileHandle | ReadOnlyDirectoryHandle | null>;
  };
  const items = [...data.items].filter((item) => item.kind === 'file') as HandleItem[];
  // The two lists describe the same files in the same order. If they do not
  // line up there is no telling which handle belongs to which file.
  if (items.length !== plain.length || items.some((item) => !item.getAsFileSystemHandle)) {
    return Promise.resolve(plain);
  }
  const pending = items.map((item) => item.getAsFileSystemHandle!().catch(() => null));
  return Promise.all(
    pending.map(async (promise, i) => {
      const fallback = plain[i]!;
      try {
        const handle = await promise;
        if (!handle || handle.kind !== 'file') return fallback;
        const file = await fileFromHandle(handle);
        // Belt and braces: a handle that does not describe the dropped file
        // is not used.
        const same =
          file.name === fallback.name &&
          file.size === fallback.size &&
          file.lastModified === fallback.lastModified;
        return same ? file : fallback;
      } catch {
        return fallback;
      }
    }),
  );
}

/**
 * The input of the picker last opened, until it reports back. A cancelled
 * picker fires `cancel` rather than `change`, and browsers without that event
 * report nothing at all: the next pick sweeps the leftover away, so at most
 * one hidden input ever sits in the document.
 */
let pending: HTMLInputElement | null = null;

function pick(
  onFiles: (files: FileList) => void,
  directory: boolean,
  opts: { accept?: string; multiple?: boolean } = {},
): void {
  pending?.remove();
  const input = document.createElement('input');
  pending = input;
  input.type = 'file';
  if (directory) {
    // Not in the HTMLInputElement typings, but supported by every target browser.
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
  } else {
    input.accept = opts.accept ?? MEDIA_ACCEPT;
  }
  input.multiple = opts.multiple ?? true;
  input.style.display = 'none';
  const done = () => {
    input.remove();
    if (pending === input) pending = null;
  };
  input.addEventListener('change', () => {
    if (input.files?.length) onFiles(input.files);
    done();
  });
  input.addEventListener('cancel', done);
  document.body.appendChild(input);
  input.click();
}
