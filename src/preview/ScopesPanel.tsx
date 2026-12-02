import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Cross2Icon } from '@radix-ui/react-icons';
import { useStore } from '../store/store';
import { useIsCoarsePointer } from '../lib/device';
import { subscribeScopeFrame } from './scopeBus';
import { ScopePainter } from './scopePaint';
import type { ScopeWorkerRequest, ScopeWorkerResponse } from './scopeProtocol';
import type { ScopeMode } from './scopes';

/**
 * Video scopes overlay: a colourist's instruments docked on the monitor. The
 * playback engine publishes a small snapshot of the composited frame (via
 * `scopeBus`, only while this is mounted); it is turned into the waveform, RGB
 * parade, histogram or vectorscope so exposure and colour can be judged by the
 * signal instead of by an uncalibrated screen.
 *
 * The analysis and the drawing happen in a worker that owns the panel's canvas
 * (`scopeWorker.ts`), so an open scope takes nothing from the preview loop. On
 * a browser that cannot hand a canvas to a worker, the same painter runs here.
 *
 * Desktop only: reading scopes is a fine-pointer, second-screen habit, and the
 * touch layout has no room to float a panel over the frame.
 */

/** What paints the panel's canvas for as long as the panel is open. */
interface ScopeSession {
  setMode(mode: ScopeMode): void;
  /** Takes ownership of the bitmap. */
  push(bitmap: ImageBitmap): void;
  dispose(): void;
}

/**
 * The canvas a session paints on, created by hand rather than rendered by
 * React: a canvas can be transferred to a worker exactly once, and an element
 * React owns outlives the effect that transferred it (StrictMode runs every
 * effect twice on the same element, and a fallback needs a fresh one). Each
 * session gets its own and removes it when it ends.
 */
function mountCanvas(host: HTMLElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.className = 'block h-auto w-full';
  host.appendChild(canvas);
  return canvas;
}

/** Paint on the main thread: the fallback, with the same painter the worker runs. */
function openLocalSession(host: HTMLElement, initialMode: ScopeMode): ScopeSession {
  const canvas = mountCanvas(host);
  const painter = new ScopePainter(canvas);
  let mode = initialMode;
  let raf = 0;
  const render = () => {
    raf = 0;
    painter.paint(mode);
  };
  return {
    setMode(next) {
      mode = next;
      // A mode change brings no new frame: redraw from the one in hand.
      painter.paint(mode);
    },
    push(bitmap) {
      painter.setFrame(bitmap);
      // Coalesce bursts into one paint per display frame.
      if (!raf) raf = requestAnimationFrame(render);
    },
    dispose() {
      if (raf) cancelAnimationFrame(raf);
      canvas.remove();
    },
  };
}

/**
 * Paint in the scopes worker, on a canvas transferred to it. Returns null where
 * that cannot even be attempted; `onUnsupported` is called if the worker turns
 * out unable to draw (or dies), after the session has cleaned up after itself.
 */
function openWorkerSession(
  host: HTMLElement,
  initialMode: ScopeMode,
  onUnsupported: () => void,
): ScopeSession | null {
  if (
    typeof Worker === 'undefined' ||
    typeof OffscreenCanvas === 'undefined' ||
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== 'function'
  ) {
    return null;
  }
  let worker: Worker;
  try {
    worker = new Worker(new URL('./scopeWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  const canvas = mountCanvas(host);
  const send = (message: ScopeWorkerRequest, transfer: Transferable[] = []) =>
    worker.postMessage(message, transfer);

  // One frame in the worker at a time. A frame that arrives while it is busy
  // waits here, and replaces the one already waiting: a scope that is behind
  // should show the newest picture next, not work through a backlog.
  let busy = false;
  let waiting: ImageBitmap | null = null;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    waiting?.close();
    waiting = null;
    worker.terminate();
    canvas.remove();
  };
  const fail = () => {
    if (disposed) return;
    dispose();
    onUnsupported();
  };
  worker.onmessage = (event: MessageEvent<ScopeWorkerResponse>) => {
    if (event.data.type === 'unsupported') {
      fail();
      return;
    }
    busy = false;
    if (waiting) {
      const next = waiting;
      waiting = null;
      busy = true;
      send({ type: 'frame', bitmap: next }, [next]);
    }
  };
  worker.onerror = fail;

  try {
    const offscreen = canvas.transferControlToOffscreen();
    send({ type: 'init', canvas: offscreen, mode: initialMode }, [offscreen]);
  } catch {
    dispose();
    return null;
  }
  return {
    setMode(mode) {
      if (!disposed) send({ type: 'mode', mode });
    },
    push(bitmap) {
      if (disposed) {
        bitmap.close();
      } else if (busy) {
        waiting?.close();
        waiting = bitmap;
      } else {
        busy = true;
        send({ type: 'frame', bitmap }, [bitmap]);
      }
    },
    dispose,
  };
}

export function Scopes() {
  const { t } = useTranslation();
  const mode = useStore((s) => s.scopesMode);
  const coarse = useIsCoarsePointer();
  const hostRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<ScopeSession | null>(null);
  const modeRef = useRef(mode);
  const open = mode !== 'off' && !coarse;

  // One session for as long as the panel is open: switching scope keeps the
  // worker, its canvas and the frame it holds, so the new scope draws at once.
  useEffect(() => {
    const host = hostRef.current;
    if (!open || !host) return;
    let unsubscribe = () => {};
    const subscribe = () => {
      unsubscribe = subscribeScopeFrame((bitmap) => {
        if (sessionRef.current) sessionRef.current.push(bitmap);
        else bitmap.close();
      });
    };
    const fallBack = () => {
      sessionRef.current = openLocalSession(host, modeRef.current);
      // The frame the worker held went with it, and a paused preview will not
      // send another by itself: a new subscription is what asks for one.
      unsubscribe();
      subscribe();
    };
    sessionRef.current =
      openWorkerSession(host, modeRef.current, fallBack) ??
      openLocalSession(host, modeRef.current);
    subscribe();
    return () => {
      unsubscribe();
      sessionRef.current?.dispose();
      sessionRef.current = null;
    };
  }, [open]);

  // Declared after the session effect, so on the commit that opens the panel
  // the session already exists when this runs.
  useEffect(() => {
    modeRef.current = mode;
    if (mode !== 'off') sessionRef.current?.setMode(mode);
  }, [mode]);

  if (!open) return null;

  return (
    <div className="absolute right-2 top-2 z-20 w-56 overflow-hidden rounded-lg border border-hair-strong bg-zinc-900/80 shadow-xl shadow-black/50 backdrop-blur">
      <div className="flex items-center justify-between border-b border-hair px-2 py-1">
        <span className="text-2xs font-medium uppercase tracking-wide text-zinc-400">
          {t(`preview.scopes.${mode}`)}
        </span>
        <button
          aria-label={t('preview.scopes.off')}
          title={t('preview.scopes.off')}
          className="touch-hit rounded p-0.5 text-zinc-500 hover:bg-zinc-800/80 hover:text-zinc-200"
          onClick={() => useStore.getState().setScopesMode('off')}
        >
          <Cross2Icon className="h-3.5 w-3.5" />
        </button>
      </div>
      {/* The session mounts its own canvas in here; see `mountCanvas`. */}
      <div ref={hostRef} />
    </div>
  );
}
