import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

import { appStringsFor } from '../landing/appStrings';
import { LANGS } from '../landing/langs';
import { SHORTCUT_GROUPS, keyAtoms } from '../ui/shortcutGroups';
import { DOC_LANGS, docAlternates, docLangFor, docPath } from './langs';
import { DOC_PAGES } from './pages';
import { frenchSpacing, keyCombo, renderDoc, uiLabel } from './render';

const DIR = new URL('./content/', import.meta.url);
const read = (lang: string, page: string): string =>
  fs.readFileSync(new URL(`${lang}/${page}.md`, DIR), 'utf8');

const headingLevels = (source: string): string[] =>
  [...source.matchAll(/^(#{2,}) /gm)].map((m) => m[1]!);

describe.each(DOC_LANGS)('documentation in %s', (lang) => {
  const app: Record<string, string> = appStringsFor(lang);

  it('has exactly the pages the table of contents lists', () => {
    const files = fs.readdirSync(new URL(`${lang}/`, DIR)).map((file) => file.replace(/\.md$/, ''));
    expect(new Set(files)).toEqual(new Set(DOC_PAGES));
  });

  it.each(DOC_PAGES)('%s holds together', (page) => {
    const source = read(lang, page);
    expect(source).toMatch(/^---\ntitle: .+\n(nav: .+\n)?description: .+\n---\n/);
    // YAML reads an unquoted ": " as a nested key, and the build stops there.
    expect(source.split('\n---\n')[0]).not.toMatch(/^\w+: (?!"[^"]*"$).*(: |"$)/m);
    // Em dashes are banned from user-facing copy, here as in the dictionaries.
    expect(source).not.toContain('—');
    // Every label and key it quotes exists in the editor.
    for (const [, kind, value] of source.matchAll(/`(ui|key):([^`]+)`/g)) {
      if (kind === 'ui') expect(() => uiLabel(value!, app)).not.toThrow();
      else expect(() => keyCombo(value!, app)).not.toThrow();
    }
    // A heading is an anchor and a contents entry: plain text in both.
    expect(source).not.toMatch(/^#.*`/m);
    for (const [, target] of source.matchAll(/\]\(([^)]+)\)/g)) {
      if (target!.startsWith('https://') || target === '/app/') continue;
      const linked = /^\.\.\/([a-z-]+)\/$/.exec(target!)?.[1];
      expect(DOC_PAGES, `link to ${target}`).toContain(linked);
    }
    // A section added in one language and forgotten in the other.
    expect(headingLevels(source)).toEqual(headingLevels(read('en', page)));
  });

  it('names every key and gesture of the shortcut tables', () => {
    const tokens = SHORTCUT_GROUPS.flatMap((g) => g.rows.flatMap(([keys]) => keyAtoms(keys)))
      .map((atom) => atom.token)
      .filter((token) => token !== null);
    expect(tokens.filter((token) => !app[`shortcuts.key.${token}`])).toEqual([]);
  });
});

/**
 * The documentation is for people who edit videos. What they do, see and get
 * belongs in it. How it works does not: that is for the README and `docs/`.
 */
describe('words for people rather than developers', () => {
  const JARGON: readonly RegExp[] = [
    /webcodecs|webgl|wasm|webassembly|opfs|indexeddb|hugging ?face/i,
    /\bcodecs?\b|\bcontainers?\b|\bconteneurs?\b|chromium|\blufs\b/i,
    // The format. The `.xml` file is something the reader has to pick.
    /\bXML\b/,
    /selfcut:\/\/|localhost|loopback|127\.0\.0\.1|\bports?\b/i,
    /websocket|\bhttps?\b|\bjson\b|\brust\b|github actions|headless/i,
    /\b(tokens?|jetons?|secrets?|hash(es)?|origins?|signatures?)\b/i,
    /environment variable|variable d'environnement|command[- ]line|ligne de commande/i,
    /nvenc|\bqsv\b|\bamf\b|vaapi|videotoolbox|prores_ks/i,
    // Command options, and the names of agent tools.
    /(^|\s)--?[a-z]/,
    /\b[a-z]+_[a-z_]+\b/,
  ];
  /** Named only where the reader has to install it. */
  const FFMPEG_PAGES: readonly string[] = ['native-formats', 'troubleshooting'];

  /** Without the commands to paste, the quoted labels and the link targets. */
  const prose = (source: string): string =>
    source
      .replace(/^```[\s\S]*?^```$/gm, '')
      .replace(/`(ui|key):[^`]+`/g, '')
      .replace(/\]\([^)]+\)/g, ']');

  it.each(DOC_LANGS.flatMap((lang) => DOC_PAGES.map((page) => [lang, page] as const)))(
    '%s/%s',
    (lang, page) => {
      const text = prose(read(lang, page));
      for (const term of JARGON) expect(text).not.toMatch(term);
      if (!FFMPEG_PAGES.includes(page)) expect(text).not.toMatch(/ffmpeg/i);
    },
  );
});

describe('addresses', () => {
  it('sends each language of the site to pages that exist', () => {
    expect(docPath('fr')).toBe('docs/');
    expect(docPath('en', 'export')).toBe('en/docs/export/');
    for (const { code } of LANGS) expect(DOC_LANGS).toContain(docLangFor(code));
    expect(docLangFor('fr-CA')).toBe('fr');
    expect(docLangFor('ja')).toBe('en');
  });

  it('declares every language plus a default', () => {
    expect(docAlternates('export').map((a) => a.hreflang)).toEqual(['en', 'fr', 'x-default']);
  });
});

describe('rendering', () => {
  const app = {
    'a.menu': 'File',
    'a.item': 'Export…',
    'a.html': 'B&W',
    'a.value': 'Loudness ({{lufs}} LUFS)',
    'a.count': '{{count}} files',
    'shortcuts.key.ctrl': 'Ctrl',
  };

  it('prints labels, without what announces a dialog or a value', () => {
    const html = renderDoc('<p><code>ui:a.menu/a.item</code></p>', 'en', app);
    expect(html).toContain('<b class="ui">File</b>');
    expect(html).toContain('<b class="ui">Export</b>');
    expect(uiLabel('a.html', app)).toBe('<b class="ui">B&amp;W</b>');
    expect(uiLabel('a.value', app)).toBe('<b class="ui">Loudness</b>');
    expect(() => uiLabel('a.count', app)).toThrow(/a\.count/);
  });

  it('prints shortcuts as keys, and leaves other code alone', () => {
    expect(keyCombo('ctrl+E', app)).toBe('<kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>E</kbd>');
    expect(renderDoc('<code>.selfcut</code>', 'en', app)).toBe('<code>.selfcut</code>');
  });

  it('refuses a label or a key the editor does not have', () => {
    expect(() => uiLabel('a.gone', app)).toThrow(/a\.gone/);
    expect(() => keyCombo('hyper+E', app)).toThrow(/hyper/);
  });

  it('keeps French punctuation with its word, outside tags', () => {
    expect(frenchSpacing('<a title="a : b">Prêt ?</a> 32 Mo')).toBe(
      '<a title="a : b">Prêt\u00a0?</a> 32\u00a0Mo',
    );
    const command = '<pre><code>a | b ; c ? 3 s</code></pre>';
    expect(frenchSpacing(command)).toBe(command);
  });
});
