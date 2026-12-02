import { describe, expect, it, beforeAll } from 'vitest';

let shortcutKey: typeof import('./useEditorHotkeys').shortcutKey;

beforeAll(async () => {
  // The hook's module reaches the store, whose i18n touches `document` on load.
  const g = globalThis as { document?: unknown };
  g.document ??= { documentElement: {} };
  ({ shortcutKey } = await import('./useEditorHotkeys'));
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
