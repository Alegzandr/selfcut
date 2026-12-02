/** How many past states the undo stack retains. */
export const HISTORY_LIMIT = 50;

/**
 * The namespace every localStorage key of the app lives under.
 *
 * Not decoration: the data erase deletes by this prefix, so a preference stored
 * outside it survives a wipe the user was told was total. Keep new keys here,
 * and keep them prefixed.
 */
export const STORAGE_PREFIX = 'selfcut.';

/**
 * The app's own keys, out of everything the origin holds.
 *
 * Pure and separate from the erase itself so the rule is testable without a
 * browser. The origin is the editor's alone today, but the landing page shares
 * it, so the prefix is the contract rather than "clear() and hope".
 */
export function selfcutStorageKeys(keys: readonly string[]): string[] {
  return keys.filter((k) => k.startsWith(STORAGE_PREFIX));
}

/** localStorage key for the persisted transport time format preference. */
export const TIME_FORMAT_KEY = 'selfcut.timeFormat';
export const TRACK_HEIGHT_KEY = 'selfcut.trackHeight';

/** localStorage keys for the persisted pane widths (track headers, side panels). */
export const TRACK_HEADER_WIDTH_KEY = 'selfcut.trackHeaderWidth';
export const LIBRARY_WIDTH_KEY = 'selfcut.libraryWidth';
export const INSPECTOR_WIDTH_KEY = 'selfcut.inspectorWidth';

/** localStorage key for the persisted preview resolution preference. */
export const PREVIEW_RESOLUTION_KEY = 'selfcut.previewResolution';

/** localStorage key for the persisted video-scopes mode (waveform / parade …). */
export const SCOPES_MODE_KEY = 'selfcut.scopesMode';

/** localStorage key for the persisted colour shown around the preview frame. */
export const PREVIEW_BACKGROUND_KEY = 'selfcut.previewBackground';

/** localStorage key for the id of the project to reopen on the next startup. */
export const CURRENT_PROJECT_KEY = 'selfcut.currentProjectId';

/**
 * localStorage key for how imported media is stored: `link` (reference the
 * original file in place) or `copy`. Absent until the user chooses; see
 * `resolveStorageMode` in lib/linkedFiles.ts for the default.
 */
export const STORAGE_MODE_KEY = 'selfcut.storageMode';

/** localStorage key for the persisted master preview volume (monitoring only). */
export const PREVIEW_VOLUME_KEY = 'selfcut.previewVolume';

/** localStorage key for the persisted master preview mute (monitoring only). */
export const PREVIEW_MUTED_KEY = 'selfcut.previewMuted';

/** localStorage key for the persisted monitor guide overlay (safe zones, thirds…). */
export const PREVIEW_GUIDES_KEY = 'selfcut.previewGuides';

/** localStorage key for the persisted ripple scope (this track, or every track). */
export const RIPPLE_ACROSS_TRACKS_KEY = 'selfcut.rippleAcrossTracks';
