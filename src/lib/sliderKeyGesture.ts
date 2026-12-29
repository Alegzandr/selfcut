import type { FocusEvent, KeyboardEvent } from 'react';

/** The keys a native range input answers by changing its value. */
export const SLIDER_VALUE_KEYS: ReadonlySet<string> = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

/**
 * Handlers that make a keyboard edit of a range input one undo step, the way
 * its pointer handlers do for a drag: the value is written live, so without a
 * gesture around it nothing reaches the history. A held key is one step.
 *
 * Blur closes only a gesture opened here: a press elsewhere fires `pointerdown`
 * before the blur, and the gesture open by then may belong to that new drag.
 */
export function sliderKeyGesture(begin: () => void, end: () => void) {
  return {
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (!SLIDER_VALUE_KEYS.has(e.key)) return;
      held.add(e.currentTarget);
      begin();
    },
    onKeyUp: (e: KeyboardEvent<HTMLInputElement>) => {
      if (SLIDER_VALUE_KEYS.has(e.key) && held.delete(e.currentTarget)) end();
    },
    onBlur: (e: FocusEvent<HTMLInputElement>) => {
      if (held.delete(e.currentTarget)) end();
    },
  };
}

/** Sliders with a value key down, by element so an unmounted one leaves no trace. */
const held = new WeakSet<HTMLInputElement>();
