/**
 * The documentation's table of contents: which pages exist, in what order, and
 * under which heading. The order is the reading order - it drives the sidebar,
 * the index and the previous/next links alike.
 *
 * An id is also the page's file name (`content/<lang>/<id>.md`) and its URL
 * segment, the same in every language: a link between two pages, or from one
 * language to the other, never needs a lookup table. `docs.test.ts` fails when
 * a page listed here is missing in a language, or a file is not listed here.
 *
 * No Astro or Vite import here: the sitemap integration reads this from Node.
 */
export const DOC_GROUPS = [
  { id: 'start', pages: ['getting-started', 'interface', 'import', 'how-do-i'] },
  { id: 'learn', pages: ['tutorial-short', 'tutorial-interview', 'tutorial-gameplay'] },
  {
    id: 'edit',
    pages: ['timeline', 'tracks', 'nesting', 'audio', 'subtitles', 'titles-transitions'],
  },
  {
    id: 'picture',
    pages: ['preview', 'picture', 'speed', 'colour', 'effects', 'areas-animation', 'animation'],
  },
  { id: 'deliver', pages: ['export', 'handoff'] },
  { id: 'companion', pages: ['companion', 'native-formats', 'agents'] },
  { id: 'reference', pages: ['projects', 'preferences', 'phone', 'shortcuts', 'glossary', 'troubleshooting'] },
] as const;

export type DocGroupId = (typeof DOC_GROUPS)[number]['id'];
export type DocPageId = (typeof DOC_GROUPS)[number]['pages'][number];

export const DOC_PAGES: readonly DocPageId[] = DOC_GROUPS.flatMap((group) => [...group.pages]);
