/**
 * Keep the screen, and so the machine, awake while something long is running.
 *
 * A render is minutes of work that needs nobody at the keyboard, which is
 * exactly when a laptop dims, sleeps and takes the render with it - and a phone
 * does the same in thirty seconds. The Screen Wake Lock API is the browser's
 * answer: held while the work runs, released the moment it ends.
 *
 * Two things about it shape this helper. The browser drops the lock on its own
 * whenever the tab is hidden, and does not give it back - so it is asked for
 * again each time the page becomes visible while the hold is still wanted. And
 * the request can simply be refused (battery saver, policy, an old Safari),
 * which must never fail the work it was meant to protect: every path here is
 * best-effort and silent.
 *
 * Holds are counted, so two jobs overlapping share one sentinel and the screen
 * is let go only when the last of them is done.
 */

interface Sentinel {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

interface WakeLockApi {
  request(type: 'screen'): Promise<Sentinel>;
}

let holds = 0;
let sentinel: Sentinel | null = null;
let requesting = false;

function api(): WakeLockApi | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock ?? null;
}

async function acquire(): Promise<void> {
  const wakeLock = api();
  if (!wakeLock || requesting || holds === 0) return;
  if (sentinel && !sentinel.released) return;
  // Asking while hidden is always refused; the visibility listener asks again.
  if (document.visibilityState !== 'visible') return;
  requesting = true;
  try {
    const next = await wakeLock.request('screen');
    if (holds === 0) {
      // Everything finished while the request was in flight.
      void next.release().catch(() => undefined);
      return;
    }
    sentinel = next;
    next.addEventListener('release', () => {
      if (sentinel === next) sentinel = null;
    });
  } catch {
    /* refused: the work goes on, the screen follows the system's own timer */
  } finally {
    requesting = false;
  }
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') void acquire();
}

/**
 * Hold the screen awake until the returned function is called. Safe to call
 * anywhere; the release is idempotent.
 */
export function holdWakeLock(): () => void {
  if (!api()) return () => {};
  holds++;
  if (holds === 1) document.addEventListener('visibilitychange', onVisibility);
  void acquire();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds--;
    if (holds > 0) return;
    document.removeEventListener('visibilitychange', onVisibility);
    const held = sentinel;
    sentinel = null;
    void held?.release().catch(() => undefined);
  };
}
