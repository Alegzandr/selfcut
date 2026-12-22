import type { DocLang } from './langs';

/**
 * The notations the documentation adds to Markdown, all written as inline code
 * and all resolved against the *editor's* dictionary:
 *
 * - `ui:menu.file.export` is the label the editor shows for that key. Menu
 *   paths join keys with a slash: `ui:menu.file/menu.file.export`.
 * - `key:ctrl+shift+Z` is a shortcut. Named keys are the `shortcuts.key.*`
 *   suffixes, so a French page prints "Maj" without anyone writing it.
 *
 * - `msg:errors.badMedia` is a whole message, as the editor says it. What it
 *   fills in at run time, a file name or a count, prints as three dots.
 *
 * The point is that a page cannot quote a button that no longer exists, or
 * keep calling it by its old name: an unknown key fails the build and
 * `docs.test.ts`, and a renamed label is renamed here too.
 */
const TOKEN = /<code>(ui|key|msg):([^<]+)<\/code>/g;

export type AppDictionary = Readonly<Record<string, string>>;

const escapeHtml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function lookup(app: AppDictionary, key: string): string {
  const label = app[key];
  if (label === undefined) throw new Error(`[docs] unknown editor string "${key}"`);
  // What a label ends on means something on screen and nothing in a sentence:
  // the dots that announce a dialog, the dash or the bracket before a value.
  const text = label.replace(/(?:…| -|\s*\([^(]*\{\{.*\))$/, '');
  if (text.includes('{{')) throw new Error(`[docs] "${key}" needs a value, it cannot be quoted`);
  return text;
}

/** The HTML for one `ui:` token. */
export function uiLabel(path: string, app: AppDictionary): string {
  const labels = path.split('/').map((key) => escapeHtml(lookup(app, key)));
  // The visible separator is drawn by the stylesheet; the comma is what a
  // screen reader, or a copy and paste, gets between two menu levels.
  return labels
    .map((label) => `<b class="ui">${label}</b>`)
    .join('<span class="ui-sep"><span class="sr-only">, </span></span>');
}

/** The HTML for one `msg:` token. */
export function message(key: string, app: AppDictionary): string {
  const text = app[key];
  if (text === undefined) throw new Error(`[docs] unknown editor string "${key}"`);
  return `<b class="ui">${escapeHtml(text.replace(/\{\{[^}]*\}\}/g, '…'))}</b>`;
}

/** The HTML for one `key:` token. */
export function keyCombo(combo: string, app: AppDictionary): string {
  return combo
    .split('+')
    .map((key) => {
      const named = app[`shortcuts.key.${key}`];
      // A single character is the key itself; a longer name has to resolve.
      if (named === undefined && key.length > 1 && !/^F\d+$/.test(key)) {
        throw new Error(`[docs] unknown key "${key}" in "${combo}"`);
      }
      return `<kbd>${escapeHtml(named ?? key)}</kbd>`;
    })
    .join('<span class="kbd-plus">+</span>');
}

/**
 * French puts a non-breaking space before double punctuation and inside
 * guillemets. The Markdown is written with ordinary ones, which a line break
 * would take advantage of. Text only: tags and attributes are skipped, and so
 * is code, which is there to be copied and pasted.
 */
export function frenchSpacing(html: string): string {
  return html
    .split(/(<code[^>]*>[\s\S]*?<\/code>|<[^>]+>)/)
    .map((part) =>
      part.startsWith('<')
        ? part
        : part
            .replace(/ ([:;?!»%])/g, '\u00a0$1')
            .replace(/« /g, '«\u00a0')
            .replace(/(\d) (?=(?:Go|Mo|Mbps|kbps|kHz|LUFS|dB|ips|dBFS|bits|s|ms)\b)/g, '$1\u00a0'),
    )
    .join('');
}

/** Width and height a picture takes on the page, by `<lang>/<name>`. */
export type ImageSizes = Readonly<Record<string, readonly number[]>>;

/**
 * A picture alone in its paragraph becomes a figure. Its size is written down
 * so that nothing moves when it arrives, and it only arrives when the reader
 * gets near it. The link opens it alone, to be looked at closely on a phone.
 */
function figure(src: string, attributes: string, sizes: ImageSizes): string {
  const name = /^\/docs-images\/(.+)\.webp$/.exec(src)?.[1];
  const size = name === undefined ? undefined : sizes[name];
  if (!size) throw new Error(`[docs] no size known for the picture "${src}"`);
  const [width, height] = size;
  return `<figure><a href="${src}"><img src="${src}"${attributes} width="${width}" height="${height}" loading="lazy" decoding="async"></a></figure>`;
}

/** Compiled Markdown to the HTML the page prints. */
export function renderDoc(
  html: string,
  lang: DocLang,
  app: AppDictionary,
  images: ImageSizes = {},
): string {
  const resolved = html
    .replace(/<p>\s*<img src="([^"]+)"([^>]*?)\s*\/?>\s*<\/p>/g, (_, src: string, rest: string) =>
      figure(src, rest, images),
    )
    .replace(TOKEN, (_, kind: string, value: string) => {
      if (kind === 'key') return keyCombo(value, app);
      return kind === 'ui' ? uiLabel(value, app) : message(value, app);
    });
  return lang === 'fr' ? frenchSpacing(resolved) : resolved;
}
