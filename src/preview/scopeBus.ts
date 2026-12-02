/**
 * Tiny pub/sub for downsampled preview frames, decoupling the playback engine
 * from the video scopes panel. Mirrors `meterBus`: the engine publishes a small
 * snapshot of the composited frame as it repaints, but ONLY while a scope is
 * mounted, so a closed scopes panel costs the render loop nothing.
 *
 * The snapshot travels as an `ImageBitmap` rather than as pixels: producing
 * one does not make the main thread wait for the GPU, and it can be handed to
 * the scopes worker without a copy. A bitmap has exactly one owner, so a frame
 * goes to ONE listener, the most recent subscriber (there is one scopes panel),
 * and that listener must close it or transfer it away.
 */
type ScopeListener = (frame: ImageBitmap) => void;

const listeners: ScopeListener[] = [];
let epoch = 0;

export function publishScopeFrame(frame: ImageBitmap): void {
  const owner = listeners[listeners.length - 1];
  if (owner) owner(frame);
  else frame.close();
}

/**
 * Whether a scope is currently mounted. The engine snapshots the frame on its
 * repaints to feed these, which is pure waste when the scopes panel is closed,
 * the overwhelmingly common case.
 */
export function hasScopeListeners(): boolean {
  return listeners.length > 0;
}

/**
 * Bumped by every subscription. A paused preview publishes nothing until it
 * repaints, so the engine watches this to give each new subscriber a frame:
 * the listener count alone misses a panel that unmounts and remounts between
 * two ticks, which would leave the new one empty.
 */
export function scopeEpoch(): number {
  return epoch;
}

export function subscribeScopeFrame(fn: ScopeListener): () => void {
  listeners.push(fn);
  epoch++;
  return () => {
    const at = listeners.indexOf(fn);
    if (at !== -1) listeners.splice(at, 1);
  };
}
