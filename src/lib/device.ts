import { useSyncExternalStore } from 'react';

const QUERY = '(pointer: coarse)';

// One query for the whole app. The hook is called by every clip and every
// tooltip, and a MediaQueryList plus a listener apiece is several hundred of
// each on a long timeline, all reporting the same boolean.
let mq: MediaQueryList | null = null;
const query = (): MediaQueryList => (mq ??= window.matchMedia(QUERY));

function subscribe(onChange: () => void): () => void {
  const list = query();
  list.addEventListener('change', onChange);
  return () => list.removeEventListener('change', onChange);
}

const snapshot = (): boolean => query().matches;

/** True on touch-first devices (phones/tablets) - drives the CapCut-style timeline mode. */
export function useIsCoarsePointer(): boolean {
  return useSyncExternalStore(subscribe, snapshot);
}
