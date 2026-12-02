/**
 * Messages between the main thread and the peaks worker.
 *
 * A job covers every requested track of ONE file: the worker opens the
 * container once and answers track by track, so a short track's waveform is
 * not held back by a long one's.
 */

export type PeaksWorkerRequest =
  | {
      type: 'peaks';
      id: number;
      /** Structured-cloned by reference: the bytes are never copied. */
      file: File;
      durationMs: number;
      /** Audio track indexes; null is the source's primary track. */
      tracks: (number | null)[];
    }
  | { type: 'cancel'; id: number };

export type PeaksWorkerResponse =
  /** One track's envelope, or null when the worker could not produce it. */
  | { type: 'track'; id: number; track: number | null; peaks: number[] | null }
  /** Every track of the job has been answered. */
  | { type: 'done'; id: number }
  /** The job failed as a whole (the container would not open, say). */
  | { type: 'error'; id: number; message: string };
