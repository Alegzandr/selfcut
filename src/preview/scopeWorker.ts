import { ScopePainter } from './scopePaint';
import type { ScopeMode } from './scopes';
import type { ScopeWorkerRequest, ScopeWorkerResponse } from './scopeProtocol';

/**
 * Scopes worker: owns the scopes panel's canvas and everything that feeds it.
 *
 * Reading a snapshot's pixels back, binning them and painting the trace is a
 * few hundred thousand loop iterations, twenty times a second while playing.
 * On the main thread that is time taken from the preview loop and from React;
 * here it costs the UI nothing, and the painted canvas reaches the screen
 * without the main thread being involved at all.
 */

function post(message: ScopeWorkerResponse): void {
  (self as unknown as Worker).postMessage(message);
}

let painter: ScopePainter | null = null;
let mode: ScopeMode = 'off';

self.onmessage = (event: MessageEvent<ScopeWorkerRequest>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init':
      mode = msg.mode;
      painter = new ScopePainter(msg.canvas);
      if (!painter.usable) {
        painter = null;
        post({ type: 'unsupported' });
      }
      break;
    case 'mode':
      mode = msg.mode;
      // No new frame comes with a mode change: redraw from the one in hand.
      painter?.paint(mode);
      break;
    case 'frame':
      try {
        if (painter) {
          painter.setFrame(msg.bitmap);
          painter.paint(mode);
        } else {
          msg.bitmap.close();
        }
      } finally {
        // Acknowledged whatever happened: the main thread sends the next frame
        // only after this, and one bad frame must not stop the scope for good.
        post({ type: 'painted' });
      }
      break;
  }
};
