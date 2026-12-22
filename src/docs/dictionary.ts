import { appStringsFor } from '../landing/appStrings';
import type { DocLang } from './langs';
import type { AppDictionary } from './render';

/**
 * Keys the editor draws as a glyph and a sentence cannot: an arrow character
 * in the middle of a line reads as punctuation, and aloud as nothing at all.
 */
const KEY_NAMES: Record<DocLang, AppDictionary> = {
  en: {
    'shortcuts.key.left': 'Left',
    'shortcuts.key.right': 'Right',
    'shortcuts.key.up': 'Up',
    'shortcuts.key.down': 'Down',
  },
  fr: {
    'shortcuts.key.left': 'Gauche',
    'shortcuts.key.right': 'Droite',
    'shortcuts.key.up': 'Haut',
    'shortcuts.key.down': 'Bas',
  },
};

/** What the pages of a language may quote: the editor's strings, and the keys above. */
export const docDictionary = (lang: DocLang): AppDictionary => ({
  ...appStringsFor(lang),
  ...KEY_NAMES[lang],
});
