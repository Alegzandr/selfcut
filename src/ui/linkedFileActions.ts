import { t } from '../i18n';
import { useStore } from '../store/store';
import {
  adoptAccessRoot,
  lockedLooseLinkHandle,
  reconnectLinkedAssets,
} from '../lib/persistence';
import type { ReadOnlyDirectoryHandle } from '../lib/linkedFiles';
import { pickReadableFolder } from './mediaPicker';

/**
 * The two commands of the linked-media banner: allow the browser to read the
 * originals again after a restart, and grant a whole folder so that later
 * restarts need a single permission. The persistence layer does the opening;
 * this decides the order of operations and what the user is told.
 *
 * Both must be called straight from a click: a permission prompt and a picker
 * each need the user gesture.
 */

/**
 * Ask for read access to every linked file still waiting on it (the access
 * roots first, one prompt each) and reopen what was granted.
 */
export async function allowLinkedAccess(): Promise<void> {
  try {
    const { reconnected, locked } = await reconnectLinkedAssets({ ask: true });
    if (locked > 0 && reconnected === 0) useStore.getState().setError(t('restore.linked.denied'));
  } catch (err) {
    console.warn('[linkedFiles] reconnect failed:', err);
    useStore.getState().setError(t('restore.linked.denied'));
  }
}

/**
 * Pick a folder, read-only, and record every loose link inside it by its path
 * under that folder. The dialog opens next to one of the waiting files, so the
 * folder to choose is usually the one already on screen.
 */
export async function grantLinkedFolder(): Promise<void> {
  const startIn = await lockedLooseLinkHandle();
  let dir: ReadOnlyDirectoryHandle | null;
  try {
    dir = await pickReadableFolder(startIn).catch((err: unknown) => {
      // A browser that will not start next to a file it may not read yet can
      // still open the dialog where it last was.
      if (!startIn) throw err;
      return pickReadableFolder(null);
    });
  } catch (err) {
    console.warn('[linkedFiles] folder picker failed:', err);
    useStore.getState().setError(t('preferences.data.location.pickFailed'));
    return;
  }
  if (!dir) return;
  try {
    await adoptAccessRoot(dir);
    // No prompts here: the picker has spent the click, and the folder just
    // chosen is readable without one.
    const { reconnected } = await reconnectLinkedAssets({ ask: false });
    if (reconnected === 0) useStore.getState().setNotice(t('restore.linked.folderNoMatch'));
  } catch (err) {
    console.warn('[linkedFiles] folder grant failed:', err);
    useStore.getState().setError(t('restore.linked.denied'));
  }
}
