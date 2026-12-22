import { docLangFor, docPath } from '../docs/langs';
import type { DocPageId } from '../docs/pages';

/** The documentation in the reader's language, or the closest it is written in. */
export const docHref = (language: string | undefined, page?: DocPageId): string =>
  `${import.meta.env.BASE_URL}${docPath(docLangFor(language ?? 'en'), page)}`;
