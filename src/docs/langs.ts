import { ORIGIN, langByCode, type LangCode } from '../landing/langs';
import type { DocPageId } from './pages';

/**
 * The languages the documentation is written in: a subset of the site's. The
 * others are sent to the English pages, which says so honestly in the URL
 * rather than serving English text under a `/es/` address.
 *
 * To add one: write `content/<code>/*.md`, add the chrome to `strings.ts`, and
 * list the code here. Routes, sitemap, hreflang and links follow.
 */
export const DOC_LANGS = ['en', 'fr'] as const satisfies readonly LangCode[];

export type DocLang = (typeof DOC_LANGS)[number];

/** What a reader whose language has no documentation gets. */
const FALLBACK: DocLang = 'en';

/** The documentation language to offer to a reader of `code`. */
export function docLangFor(code: string): DocLang {
  const base = code.toLowerCase().split('-')[0];
  return DOC_LANGS.find((lang) => lang === base) ?? FALLBACK;
}

/** Path of a page, relative to the site root. Without an id: the index. */
export function docPath(lang: DocLang, page?: DocPageId): string {
  return `${langByCode(lang).path}docs/${page ? `${page}/` : ''}`;
}

export const docUrl = (lang: DocLang, page?: DocPageId): string =>
  `${ORIGIN}/${docPath(lang, page)}`;

/**
 * The hreflang set of one page. x-default is the fallback language, not the
 * unprefixed French URL as on the landing: these pages do not redirect, so the
 * default has to be the version most readers can use.
 */
export const docAlternates = (page?: DocPageId): { hreflang: string; href: string }[] => [
  ...DOC_LANGS.map((lang) => ({ hreflang: lang as string, href: docUrl(lang, page) })),
  { hreflang: 'x-default', href: docUrl(FALLBACK, page) },
];
