import { describe, expect, it, beforeAll } from 'vitest';

let shortcutKey: typeof import('./useEditorHotkeys').shortcutKey;
let fieldKeepsKey: typeof import('./useEditorHotkeys').fieldKeepsKey;

beforeAll(async () => {
  // The hook's module reaches the store, whose i18n touches `document` on load.
  const g = globalThis as { document?: unknown };
  g.document ??= { documentElement: {} };
  ({ shortcutKey, fieldKeepsKey } = await import('./useEditorHotkeys'));
});

describe('shortcutKey', () => {
  it('follows the printed letter on Latin layouts', () => {
    // AZERTY: the key in the QWERTY "Q" position types "a".
    expect(shortcutKey({ key: 'a', code: 'KeyQ' })).toBe('a');
    expect(shortcutKey({ key: 'Z', code: 'KeyW' })).toBe('z');
  });

  it('falls back to the physical key when the layout types no Latin letter', () => {
    // Russian: the key in the "Z" position types "я".
    expect(shortcutKey({ key: 'я', code: 'KeyZ' })).toBe('z');
    expect(shortcutKey({ key: 'Σ', code: 'KeyS' })).toBe('s');
    // An input method in the middle of composing.
    expect(shortcutKey({ key: 'Process', code: 'KeyL' })).toBe('l');
  });

  it('leaves punctuation and named keys alone', () => {
    // AZERTY again: "," sits where QWERTY has M, and must not become "m".
    expect(shortcutKey({ key: ',', code: 'KeyM' })).toBe(',');
    expect(shortcutKey({ key: 'ArrowLeft', code: 'ArrowLeft' })).toBe('arrowleft');
    expect(shortcutKey({ key: 'é', code: 'Digit2' })).toBe('é');
  });
});

describe('fieldKeepsKey', () => {
  const press = (key: string, mods: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {}) => ({
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...mods,
  });
  const field = (tagName: string, type?: string) => ({ tagName, type, isContentEditable: false });

  it('lets undo and redo through a field that holds no text', () => {
    for (const target of [field('INPUT', 'checkbox'), field('INPUT', 'color'), field('SELECT')]) {
      expect(fieldKeepsKey(target, press('z', { ctrlKey: true }))).toBe(false);
      expect(fieldKeepsKey(target, press('Z', { metaKey: true }))).toBe(false);
      expect(fieldKeepsKey(target, press('y', { ctrlKey: true }))).toBe(false);
      // Everything else stays with the control.
      expect(fieldKeepsKey(target, press('z'))).toBe(true);
      expect(fieldKeepsKey(target, press('ArrowLeft'))).toBe(true);
    }
  });

  it('leaves a slider only the keys that move it', () => {
    const slider = field('INPUT', 'range');
    for (const key of ['ArrowLeft', 'ArrowUp', 'Home', 'End', 'PageUp']) {
      expect(fieldKeepsKey(slider, press(key))).toBe(true);
    }
    for (const key of [' ', 's', 'z', 'Delete', 'Escape']) {
      expect(fieldKeepsKey(slider, press(key))).toBe(false);
    }
    expect(fieldKeepsKey(slider, press('z', { ctrlKey: true }))).toBe(false);
    expect(fieldKeepsKey(slider, press('ArrowRight', { ctrlKey: true }))).toBe(false);
    expect(fieldKeepsKey(slider, press('ArrowRight', { altKey: true }))).toBe(false);
  });

  it('leaves a text field its own undo', () => {
    const undo = press('z', { ctrlKey: true });
    for (const target of [field('INPUT', 'text'), field('INPUT', 'number'), field('TEXTAREA')]) {
      expect(fieldKeepsKey(target, undo)).toBe(true);
    }
    expect(fieldKeepsKey({ tagName: 'DIV', isContentEditable: true }, undo)).toBe(true);
  });

  it('keeps nothing outside a form field', () => {
    expect(fieldKeepsKey(field('BUTTON', 'button'), press('s'))).toBe(false);
  });
});
