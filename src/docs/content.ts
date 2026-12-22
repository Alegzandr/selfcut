import type { MarkdownInstance } from 'astro';

import { SHORTCUT_GROUPS } from '../ui/shortcutGroups';
import { docDictionary } from './dictionary';
import images from './images.json';
import type { DocLang } from './langs';
import { DOC_PAGES, type DocPageId } from './pages';
import { frenchSpacing, renderDoc } from './render';

/**
 * Reads the Markdown pages at build time.
 *
 * A glob rather than a content collection: the pages are listed by hand in
 * `pages.ts` anyway, and `astro:content` only typechecks after a sync step the
 * plain `tsc` of this repository does not run.
 */
interface Frontmatter {
  title: string;
  /** Under the title, on the index, and as the meta description. */
  description: string;
  /** A shorter title for the sidebar. */
  nav?: string;
}

const FILES = import.meta.glob<MarkdownInstance<Frontmatter>>('./content/*/*.md', { eager: true });

export interface DocHeading {
  slug: string;
  text: string;
}

export interface Doc {
  id: DocPageId;
  title: string;
  description: string;
  nav: string;
  headings: DocHeading[];
  html: string;
}

function fileOf(lang: DocLang, id: DocPageId): MarkdownInstance<Frontmatter> {
  const file = FILES[`./content/${lang}/${id}.md`];
  if (!file) throw new Error(`[docs] no "${id}" page in "${lang}"`);
  return file;
}

/** Title and description only: what the sidebar, the index and the pager need. */
export function docSummary(lang: DocLang, id: DocPageId): Pick<Doc, 'id' | 'title' | 'description' | 'nav'> {
  const { title, description, nav = title } = fileOf(lang, id).frontmatter;
  // Front matter skips the Markdown compiler, which curls the apostrophes of
  // the article below.
  const typeset = (text: string): string => {
    const curled = text.replaceAll("'", '’');
    return lang === 'fr' ? frenchSpacing(curled) : curled;
  };
  return { id, title: typeset(title), description: typeset(description), nav: typeset(nav) };
}

/** Id of a group's heading on the shortcuts page. */
export const shortcutGroupSlug = (titleKey: string): string => titleKey.replace('shortcuts.group.', '');

export async function loadDoc(lang: DocLang, id: DocPageId): Promise<Doc> {
  const file = fileOf(lang, id);
  const app = docDictionary(lang);
  const headings = file
    .getHeadings()
    .filter((heading) => heading.depth === 2)
    .map(({ slug, text }) => ({ slug, text }));
  if (id === 'shortcuts') {
    // Its tables are drawn from the editor's own list, below the prose.
    headings.push(
      ...SHORTCUT_GROUPS.map((group) => ({ slug: shortcutGroupSlug(group.title), text: app[group.title] ?? '' })),
    );
  }
  return {
    ...docSummary(lang, id),
    headings,
    html: renderDoc(await file.compiledContent(), lang, app, images),
  };
}

/** The routes of one language: the index (no `page` param), then every page. */
export const docRoutes = (): { page: string | undefined; id: DocPageId | undefined }[] => [
  { page: undefined, id: undefined },
  ...DOC_PAGES.map((id) => ({ page: id, id })),
];
