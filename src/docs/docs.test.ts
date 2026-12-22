import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

import { LANGS } from '../landing/langs';
import { MENUS } from '../ui/menu/appMenus';
import { SHORTCUT_GROUPS, keyAtoms } from '../ui/shortcutGroups';
import { docDictionary } from './dictionary';
import images from './images.json';
import { DOC_LANGS, docAlternates, docLangFor, docPath } from './langs';
import { DOC_PAGES } from './pages';
import { frenchSpacing, keyCombo, message, renderDoc, uiLabel } from './render';

const DIR = new URL('./content/', import.meta.url);
const read = (lang: string, page: string): string =>
  fs.readFileSync(new URL(`${lang}/${page}.md`, DIR), 'utf8');

const headingLevels = (source: string): string[] =>
  [...source.matchAll(/^(#{2,}) /gm)].map((m) => m[1]!);

/** The anchor Astro gives a heading: lowercase, accents kept, punctuation dropped. */
const slug = (heading: string): string =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\- ]/gu, '')
    .replaceAll(' ', '-');

const anchors = (source: string): string[] =>
  [...source.matchAll(/^#{2,} (.+)$/gm)].map((m) => slug(m[1]!));

/** The pictures of a page, as `<alt>` and `<lang>/<name>`. */
const pictures = (source: string): { alt: string; name: string }[] =>
  [...source.matchAll(/^!\[([^\]]*)\]\(\/docs-images\/(.+)\.webp\)$/gm)].map((m) => ({
    alt: m[1]!,
    name: m[2]!,
  }));

const IMAGES_DIR = new URL('../../public/docs-images/', import.meta.url);

describe.each(DOC_LANGS)('documentation in %s', (lang) => {
  const app = docDictionary(lang);

  it('has exactly the pages the table of contents lists', () => {
    const files = fs.readdirSync(new URL(`${lang}/`, DIR)).map((file) => file.replace(/\.md$/, ''));
    expect(new Set(files)).toEqual(new Set(DOC_PAGES));
  });

  it.each(DOC_PAGES)('%s holds together', (page) => {
    const source = read(lang, page);
    expect(source).toMatch(/^---\ntitle: .+\n(nav: .+\n)?description: .+\n---\n/);
    // YAML reads an unquoted ": " as a nested key, and the build stops there.
    expect(source.split('\n---\n')[0]).not.toMatch(/^\w+: (?!"[^"]*"$).*(: |"$)/m);
    // Banned from user-facing copy, here as in the dictionaries. A tilde is
    // only ever part of an address or of a path to paste.
    const written = source.replace(/`[^`]*`/g, '').replace(/\]\([^)]+\)/g, ']');
    expect(written).not.toMatch(/[—;~\u2190-\u21ff]|\p{Extended_Pictographic}/u);
    // Every label and key it quotes exists in the editor.
    for (const [, kind, value] of source.matchAll(/`(ui|key|msg):([^`]+)`/g)) {
      if (kind === 'ui') expect(() => uiLabel(value!, app)).not.toThrow();
      else if (kind === 'msg') expect(() => message(value!, app)).not.toThrow();
      else expect(() => keyCombo(value!, app)).not.toThrow();
    }
    // A heading is an anchor and a contents entry: plain text in both.
    expect(source).not.toMatch(/^#.*`/m);
    // Two sections of the same name would share one anchor.
    expect(new Set(anchors(source)).size).toBe(anchors(source).length);
    for (const [, target] of source.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https:\/\/|^\/app\/$|^\/docs-images\//.test(target!)) continue;
      const [, linked, anchor] = /^\.\.\/([a-z-]+)\/(?:#(.+))?$/.exec(target!) ?? [];
      expect(DOC_PAGES, `link to ${target}`).toContain(linked);
      if (anchor) expect(anchors(read(lang, linked!)), `link to ${target}`).toContain(anchor);
    }
    // Pictures: taken in the language of the page, and described in words.
    expect(pictures(source).length).toBe(source.split('![').length - 1);
    for (const { alt, name } of pictures(source)) {
      expect(name.startsWith(`${lang}/`), name).toBe(true);
      expect(Object.keys(images)).toContain(name);
      expect(fs.existsSync(new URL(`${name}.webp`, IMAGES_DIR)), name).toBe(true);
      expect(alt.length, `description of ${name}`).toBeGreaterThan(40);
    }
    expect(pictures(source).map(({ name }) => name.slice(3))).toEqual(
      pictures(read('en', page)).map(({ name }) => name.slice(3)),
    );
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
 * Nobody should meet something in the editor that no page mentions. What the
 * pages quote is compared with what the editor offers: a new menu command, a
 * new shortcut, a new setting or a new error fails here until it is written
 * about, or listed below with the reason why it is not.
 */
describe('coverage of the editor', () => {
  const app = docDictionary('en');
  const quoted = (kind: 'ui' | 'key' | 'msg', pages: readonly string[] = DOC_PAGES): string[] =>
    pages.flatMap((page) =>
      [...read('en', page).matchAll(new RegExp(`\`${kind}:([^\`]+)\``, 'g'))].map((m) => m[1]!),
    );
  const trimmed = (label: string): string => label.replace(/(?:…| -|\s*\([^(]*\{\{.*\))$/, '');
  const strings = new Set([...quoted('ui').flatMap((path) => path.split('/')), ...quoted('msg')]);
  /** By label too: what counts is that the reader finds the words on screen. */
  const labels = new Set([...strings].map((key) => trimmed(app[key] ?? key)));
  const isQuoted = (key: string): boolean => strings.has(key) || labels.has(trimmed(app[key] ?? key));
  /** The singular and the plural of a message are one message. */
  const isExplained = (key: string): boolean =>
    isQuoted(key) || isQuoted(key.replace(/_one$/, '_other')) || isQuoted(key.replace(/_other$/, '_one'));

  it('cites every command of the menus', () => {
    // `commands.ts` builds its map inside a hook: its source is the list.
    const source = fs.readFileSync(new URL('../ui/commands.ts', import.meta.url), 'utf8');
    const labelKeys = new Map(
      [...source.matchAll(/id: '([\w.]+)',\s+labelKey: '([\w.]+)'/g)].map((m) => [m[1]!, m[2]!]),
    );
    const commands = MENUS.flatMap((menu) => menu.items).filter((id) => id !== '---');
    const missing = commands.filter((id) => {
      const key = labelKeys.get(id) ?? id.replace(/^view\./, 'preview.');
      expect(app[key], `label of the command ${id}`).toBeDefined();
      return !isQuoted(key);
    });
    expect(missing).toEqual([]);
  });

  it('cites every shortcut outside the shortcuts page', () => {
    // "{{ctrl}} + C / X / V" holds three shortcuts, the modifiers said once.
    const combos = (keys: string): string[] => {
      const parts = keys
        .replace(/\{\{or\}\}|…/g, '/')
        .replace(/\{\{(\w+)\}\}/g, '$1')
        .replace('←', 'left')
        .replace('→', 'right')
        .replace('↑', 'up')
        .replace('↓', 'down')
        .split(' / ')
        .map((part) => part.trim().split(' + '));
      const modifiers = parts[0]!.slice(0, -1);
      return parts.map((part) => (part.length > 1 ? part : [...modifiers, ...part]).join('+'));
    };
    /** Gestures the pages describe in a sentence, around the words of their label. */
    const DESCRIBED: Readonly<Record<string, string>> = {
      'shortcuts.navigate.timecodeEntry': 'timeline: "Click the time in the playback bar"',
      'shortcuts.region.select': 'tracks: "drag across the top bar"',
      'shortcuts.region.clear': 'tracks: "Click the top bar"',
      'shortcuts.region.moveMarker': 'tracks: "Move it: drag it"',
      'shortcuts.region.renameMarker': 'tracks: "Name it: double-click it"',
      'shortcuts.region.deleteMarker': 'tracks: "right-click it"',
      'shortcuts.region.fromClip': 'tracks: "Double-click a clip"',
      'shortcuts.edit.crossfade': 'titles-transitions: "Overlap two clips"',
      'shortcuts.edit.fade': 'audio: "Fades", titles-transitions: "Fades at the start and the end"',
      'shortcuts.keyframe.menu': 'animation: "Right click"',
    };
    const cited = new Set(quoted('key', DOC_PAGES.filter((page) => page !== 'shortcuts')));
    const missing = SHORTCUT_GROUPS.flatMap((group) =>
      group.rows
        .filter(([, description]) => !(description in DESCRIBED))
        .flatMap(([keys]) => combos(keys))
        // Backspace does what Del does, and the pages name one of the two.
        .filter((combo) => combo !== 'backspace' && !cited.has(combo)),
    );
    expect(missing).toEqual([]);
  });

  /** Why a string of the editor is in no page. */
  const EXCEPTIONS: Readonly<Record<string, readonly string[]>> = {
    'the plain close button of a panel': ['inspector.close', 'preferences.close'],
    'read aloud by a screen reader, next to a visible label that is quoted': [
      'inspector.redaction.add.aria',
      'inspector.localAdjust.add.aria',
      'inspector.tabs',
      'inspector.textColor',
      'inspector.solid.firstColor',
      'inspector.solid.secondColor',
      'inspector.entry.label',
      'inspector.keyframe',
      'inspector.align.left',
      'inspector.align.center',
      'inspector.align.right',
      'inspector.redaction.toggle',
      'inspector.redaction.remove',
      'inspector.localAdjust.toggle',
      'inspector.localAdjust.remove',
      'inspector.audioFx.remove',
    ],
    'drawn with an arrow, which a sentence cannot quote: "Slide, in four directions"': [
      'inspector.transition.slideLeft',
      'inspector.transition.slideRight',
      'inspector.transition.slideUp',
      'inspector.transition.slideDown',
    ],
    'a letter or a colour at the end of a slider or of a curve': [
      'inspector.pan.left',
      'inspector.pan.center',
      'inspector.curves.master',
      'inspector.curves.r',
      'inspector.curves.g',
      'inspector.curves.b',
    ],
    'a value, a counter or a state that explains itself': [
      'inspector.zoomAnim.off',
      'inspector.easing.selected_one',
      'inspector.easing.selected_other',
      'inspector.mask.tracking',
      'inspector.balanceVolume.running',
      'inspector.redaction.region',
      'inspector.localAdjust.region',
      'inspector.speed.range',
    ],
    'a placeholder, or what an empty list says to do': [
      'inspector.textPlaceholder',
      'inspector.redaction.empty',
      'inspector.localAdjust.empty',
      'inspector.audioFx.empty',
    ],
    'the title of a row whose choices are quoted': ['inspector.redaction.mode'],
    'a lane that can show values and has no control to set them': ['inspector.opacity'],
    'the same action as the Delete key, on touch screens': ['inspector.deleteClip'],
    'the name of a card in the inspector: the pages say "areas"': ['inspector.redaction'],
    'the reverse of a switch that is quoted': [
      'track.collapse',
      'track.show',
      'track.unlock',
      'track.unmute',
      'track.unsolo',
      'ctx.keyframe.deleteMany',
    ],
    'carries a value: quoted through its spoken name': ['track.opacity', 'track.volume', 'track.meter.title'],
    'a name with its number, or the title of a panel': [
      'track.label.video',
      'track.label.audio',
      'track.fx.title',
    ],
    'what an empty panel says to do': ['track.fx.empty'],
    'the sheet of a touch screen, described on the phone page': ['track.settings'],
    'the word is an ordinary one, and the tab is the first of the window': ['preferences.tab.general'],
    'an entry of the marker menu, described in tracks': ['ctx.marker.goto', 'ctx.marker.delete'],
    'swatches of the preview background, next to the ones that are quoted': [
      'preferences.previewBackground.charcoal',
      'preferences.previewBackground.grey',
    ],
    'the same message with the name of a track in it': ['errors.audio.outOfMemoryTrack'],
    'internal words: troubleshooting describes the message instead of quoting it': [
      'errors.export.workerCrashed',
      'errors.export.workerCrashedDetail',
      'errors.export.cannotClone',
    ],
  };
  const excepted = new Set(Object.values(EXCEPTIONS).flat());

  it('cites every control of the inspector, of the tracks and of the preferences', () => {
    const controls = Object.keys(app).filter(
      (key) =>
        /^(inspector|track|ctx|preferences\.(tab|timeFormat|ripple|previewBackground|captions))\./.test(key) &&
        // A tooltip says what the control does, which is what the pages do too.
        !/[.](hint|dragHint)(\.|$)/.test(key),
    );
    expect(controls.length).toBeGreaterThan(150);
    expect(controls.filter((key) => !excepted.has(key) && !isExplained(key))).toEqual([]);
  });

  it('explains every message that asks something of the reader', () => {
    const asks =
      /^(errors|export\.fallback|review\.action)\.|^(gpu\.softwareRendering|save\.failing\.message|crash\.(save|retry|reload)|unsupported\.title|preset\.(rejected|truncated)|track\.fx\.rejected|comp\.cycleRefused|subtitles\.noSpeech|preview\.disconnected|preferences\.data\.reset\.blocked)$|^library\.(effects|transitions)\.(rejected|noSelection)$|^restore\.(disconnected_|linked\.(needsAccess|denied|folderNoMatch))|^storage\.folder\.(banner|denied)$|^inspector\.speed\.(mutedAudio|unreached|frozen)$/;
    const messages = Object.keys(app).filter((key) => asks.test(key));
    expect(messages.length).toBeGreaterThan(60);
    expect(messages.filter((key) => !excepted.has(key) && !isExplained(key))).toEqual([]);
  });

  it('has no exception that is out of date', () => {
    expect([...excepted].filter((key) => app[key] === undefined || strings.has(key))).toEqual([]);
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
    /selfcut:\/\/|localhost|loopback|127\.0\.0\.1/i,
    // Not the "port" of "portée": `\b` stops at an accent.
    /(?<!\p{L})ports?(?!\p{L})/iu,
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
      .replace(/`(ui|key|msg):[^`]+`/g, '')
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

  it('prints whole messages, with dots where the editor fills something in', () => {
    expect(message('a.count', app)).toBe('<b class="ui">… files</b>');
    expect(() => message('a.gone', app)).toThrow(/a\.gone/);
  });

  it('gives a picture its size, and loads it late', () => {
    const html = renderDoc('<p><img src="/docs-images/en/x.webp" alt="A"></p>', 'en', app, { 'en/x': [40, 30] });
    expect(html).toContain('width="40" height="30" loading="lazy"');
    expect(html).toMatch(/^<figure><a href="\/docs-images\/en\/x\.webp">/);
    expect(() => renderDoc('<p><img src="/docs-images/en/x.webp" alt="A"></p>', 'en', app)).toThrow(/x\.webp/);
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
