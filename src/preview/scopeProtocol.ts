import type { ScopeMode } from './scopes';

/** Main thread to the scopes worker. */
export type ScopeWorkerRequest =
  /** Once, first: the panel's canvas, handed over for good. */
  | { type: 'init'; canvas: OffscreenCanvas; mode: ScopeMode }
  | { type: 'mode'; mode: ScopeMode }
  /** A snapshot of the preview, transferred; the worker closes it. */
  | { type: 'frame'; bitmap: ImageBitmap };

/** The scopes worker to the main thread. */
export type ScopeWorkerResponse =
  /** A frame has been analysed and painted: the worker can take the next one. */
  | { type: 'painted' }
  /** No 2D context on an OffscreenCanvas in this worker: paint on the main thread. */
  | { type: 'unsupported' };
