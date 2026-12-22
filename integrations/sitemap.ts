import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AstroIntegration } from 'astro';

import { DOC_LANGS, docAlternates, docUrl } from '../src/docs/langs';
import { DOC_PAGES } from '../src/docs/pages';
import { ALTERNATES, LANGS, urlOf } from '../src/landing/langs';

/**
 * The sitemap lists the landing and the documentation. /app/ is an empty shell with no
 * crawlable content, so it would add a URL without adding anything to index.
 * <changefreq> and <priority> are omitted on purpose: Google ignores both.
 *
 * Written by hand rather than with @astrojs/sitemap because that integration's
 * i18n mode keys locales by path prefix, and the default language here is
 * served from the root with no prefix at all - its alternates would come out
 * wrong.
 */

/** The files that decide what a landing page looks like, whatever its language. */
const SHELL_PATHS = [
  'src/layouts/Landing.astro',
  'src/components/landing',
  'src/styles/landing.css',
];

/** The same for the documentation: what every page is built from. */
const DOCS_SHELL_PATHS = ['src/layouts/Docs.astro', 'src/components/docs', 'src/styles/docs.css'];

/** One <url>, with the language set it belongs to. */
function urlEntry(
  loc: string,
  lastmod: string,
  alternates: readonly { hreflang: string; href: string }[],
): string {
  return [
    '  <url>',
    `    <loc>${loc}</loc>`,
    `    <lastmod>${lastmod}</lastmod>`,
    ...alternates.map(
      ({ hreflang, href }) =>
        `    <xhtml:link rel="alternate" hreflang="${hreflang}" href="${href}" />`,
    ),
    '  </url>',
  ].join('\n');
}

/**
 * Last commit date (YYYY-MM-DD) of the newest of `files`, for <lastmod>.
 *
 * Deploys build from a fresh clone, where every mtime is the checkout time, so
 * mtime alone would stamp today's date on every page at every deploy. Google
 * ignores a lastmod that always says "now". The commit date instead only moves
 * when the page's sources actually change. mtime is the fallback for a file
 * that has no commit yet (a locale added but not yet committed) or a checkout
 * without git history.
 */
function lastCommitDate(root: string, files: string[]): string {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', ...files], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (out) return out;
  } catch {
    // No git binary or no repository: fall through to the mtimes.
  }
  const mtimes = files.map((file) =>
    fs.statSync(path.join(root, file)).mtime.toISOString().slice(0, 10),
  );
  return mtimes.sort().at(-1) ?? '';
}

export function sitemap(): AstroIntegration {
  return {
    name: 'selfcut:sitemap',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const root = process.cwd();
        const shellDate = lastCommitDate(root, SHELL_PATHS);

        // A page changes when either its shell or its own text changes.
        const landing = LANGS.map((lang) => {
          const localeDate = lastCommitDate(root, [`src/landing/locales/${lang.code}.json`]);
          return urlEntry(urlOf(lang), localeDate > shellDate ? localeDate : shellDate, ALTERNATES);
        });

        const docsShellDate = lastCommitDate(root, DOCS_SHELL_PATHS);
        const docs = DOC_LANGS.flatMap((lang) =>
          // The index first: it lists every page, so any of them can change it.
          [undefined, ...DOC_PAGES].map((page) => {
            const textDate = lastCommitDate(root, [
              page ? `src/docs/content/${lang}/${page}.md` : `src/docs/content/${lang}`,
            ]);
            return urlEntry(
              docUrl(lang, page),
              textDate > docsShellDate ? textDate : docsShellDate,
              docAlternates(page),
            );
          }),
        );
        const entries = [...landing, ...docs];

        const xml = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
          ...entries,
          '</urlset>',
          '',
        ].join('\n');

        await fs.promises.writeFile(path.join(fileURLToPath(dir), 'sitemap.xml'), xml);
        logger.info(`sitemap.xml -> ${entries.length} URLs`);
      },
    },
  };
}
