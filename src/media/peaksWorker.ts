import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { peaksFromSamples } from './peaksMath';
import type { PeaksWorkerRequest, PeaksWorkerResponse } from './peaksProtocol';

/**
 * Waveform worker: reads whole audio tracks for their envelope, off the UI
 * thread.
 *
 * The pass decodes every packet of a track, right after import, which on the
 * hour-long recordings this editor is for is seconds of demuxing and sample
 * conversion. On the main thread that competed with the very first interactions
 * with a freshly imported clip. Here it owns its own Input (a File crosses the
 * boundary by reference), so nothing it does is visible to the editor except
 * the envelope it posts back.
 */

function post(message: PeaksWorkerResponse): void {
  (self as unknown as Worker).postMessage(message);
}

/** Jobs still wanted. A cancel removes the id, and the decode loops notice. */
const live = new Set<number>();

/** Same track resolution rule as `resolveAudioTrack` in mediaCache. */
async function trackPeaks(
  input: Input,
  index: number | null,
  durationMs: number,
  alive: () => boolean,
): Promise<number[] | null> {
  const track =
    index == null
      ? await input.getPrimaryAudioTrack()
      : ((await input.getAudioTracks())[index] ?? (await input.getPrimaryAudioTrack()));
  if (!track || !(await track.canDecode())) return null;
  return peaksFromSamples(new AudioSampleSink(track).samples(), durationMs, alive);
}

async function run(job: Extract<PeaksWorkerRequest, { type: 'peaks' }>): Promise<void> {
  const { id } = job;
  const alive = () => live.has(id);
  live.add(id);
  let input: Input | null = null;
  try {
    input = new Input({ formats: ALL_FORMATS, source: new BlobSource(job.file) });
    const opened = input;
    // Concurrently, over the one Input: each track has its own decoder, and
    // the demuxer's reads are shared rather than repeated per track.
    await Promise.all(
      job.tracks.map(async (track) => {
        let peaks: number[] | null = null;
        try {
          peaks = await trackPeaks(opened, track, job.durationMs, alive);
        } catch (err) {
          // One unreadable track must not cost the others their waveform. The
          // main thread retries a null on its own decoder before giving up.
          console.warn('[peaksWorker] track failed', track, err);
        }
        if (alive()) post({ type: 'track', id, track, peaks });
      }),
    );
    if (alive()) post({ type: 'done', id });
  } catch (err) {
    if (alive()) {
      post({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
    }
  } finally {
    live.delete(id);
    input?.dispose();
  }
}

self.onmessage = (event: MessageEvent<PeaksWorkerRequest>) => {
  const message = event.data;
  if (message.type === 'cancel') live.delete(message.id);
  else void run(message);
};
