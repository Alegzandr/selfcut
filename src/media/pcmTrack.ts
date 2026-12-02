import { peaksFromPcm } from './peaksMath';

/**
 * A transcoded track as the converter wrote it: 16-bit interleaved PCM, kept in
 * the bytes ffmpeg returned.
 *
 * The transcode used to hand its WAV to `decodeAudioData`, which builds ONE
 * float AudioBuffer of the whole track - twice the size of the WAV, in a single
 * allocation, on top of the WAV itself. A two-hour track is 1.4 GB of WAV and
 * 2.8 GB of AudioBuffer, and that allocation is exactly where a long rip
 * failed. None of it was needed: the mix only ever reads 30 s segments, and
 * converting a 16-bit sample to float is a division. So the bytes stay as they
 * are, and floats are made per segment, when a segment is read.
 *
 * Nothing is lost by it. The WAV was already 16-bit, and `sample / 32768` is
 * the conversion the browser's own WAV decoder applies.
 */

/** Where the samples are inside a WAV file, and how to read them. */
export interface PcmLayout {
  sampleRate: number;
  numberOfChannels: number;
  /** Byte offset of the first sample. */
  dataOffset: number;
  /** Frames per channel. */
  length: number;
}

/** One 16-bit sample as the float the Web Audio API works in. */
export const S16_SCALE = 1 / 32768;

const BYTES_PER_SAMPLE = 2;

function fourCC(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
}

/**
 * Locate the 16-bit PCM inside a WAV, or null for anything else.
 *
 * Walks the RIFF chunks rather than assuming a 44-byte header: ffmpeg writes a
 * LIST chunk (its encoder tag) between `fmt ` and `data`. Null rather than a
 * throw, because the caller has a slower path that copes with any WAV.
 */
export function parseWavPcm16(bytes: Uint8Array): PcmLayout | null {
  if (bytes.byteLength < 12 || fourCC(bytes, 0) !== 'RIFF' || fourCC(bytes, 8) !== 'WAVE') {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sampleRate = 0;
  let numberOfChannels = 0;
  let at = 12;
  while (at + 8 <= bytes.byteLength) {
    const id = fourCC(bytes, at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ') {
      if (body + 16 > bytes.byteLength) return null;
      const format = view.getUint16(body, true);
      // 1 is integer PCM; 0xFFFE (extensible) wraps the same samples when the
      // sub-format is PCM, which the 16-bit check below is enough to trust for
      // the one writer this reads.
      if (format !== 1 && format !== 0xfffe) return null;
      if (view.getUint16(body + 14, true) !== 16) return null;
      numberOfChannels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
    } else if (id === 'data') {
      if (sampleRate <= 0 || numberOfChannels <= 0) return null;
      // The declared size is not trusted: a stream over 4 GB cannot state its
      // length in a WAV header, and a writer that could not seek back leaves a
      // placeholder (0 or all ones) there. What is actually present is what
      // counts, and `data` is the last chunk ffmpeg writes.
      const declared = size === 0 || size === 0xffffffff ? Infinity : size;
      const available = Math.min(declared, bytes.byteLength - body);
      const length = Math.floor(available / (numberOfChannels * BYTES_PER_SAMPLE));
      return length > 0 ? { sampleRate, numberOfChannels, dataOffset: body, length } : null;
    }
    // Chunks are word-aligned: an odd size is followed by a pad byte.
    at = body + size + (size & 1);
  }
  return null;
}

/**
 * Copy one channel out of interleaved 16-bit samples, as floats.
 *
 * `samples` starts on a frame boundary; `out.length` frames are written.
 */
export function deinterleaveS16<T extends Float32Array>(
  samples: Int16Array,
  numberOfChannels: number,
  channel: number,
  out: T,
): T {
  for (let i = 0, j = channel; i < out.length; i++, j += numberOfChannels) {
    out[i] = samples[j]! * S16_SCALE;
  }
  return out;
}

/**
 * Samples of a byte range as an Int16Array. A view when the bytes happen to be
 * aligned (always, for what ffmpeg returns), a copy otherwise.
 */
export function int16View(bytes: Uint8Array, byteOffset: number, sampleCount: number): Int16Array {
  const start = bytes.byteOffset + byteOffset;
  if (start % BYTES_PER_SAMPLE === 0) return new Int16Array(bytes.buffer, start, sampleCount);
  const copy = bytes.slice(byteOffset, byteOffset + sampleCount * BYTES_PER_SAMPLE);
  return new Int16Array(copy.buffer, 0, sampleCount);
}

/**
 * The transcoded track, readable wherever an AudioBuffer was.
 *
 * It implements the AudioBuffer interface because that is the type the
 * transcode has always resolved with, and everything between the converter and
 * the cache (the store's publish step, the tests that inspect a result) is
 * written against it. `setTranscodedAudio` recognizes this class and takes the
 * bytes as they are; anything else still gets correct samples through
 * `getChannelData`, at the price of allocating the channel it asks for.
 */
export class TranscodedPcm implements AudioBuffer {
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly length: number;
  readonly duration: number;
  /** The whole file as ffmpeg wrote it, header included. */
  readonly bytes: Uint8Array;
  /** Byte offset of the first sample inside `bytes`. */
  readonly dataOffset: number;

  constructor(bytes: Uint8Array, layout: PcmLayout) {
    this.bytes = bytes;
    this.sampleRate = layout.sampleRate;
    this.numberOfChannels = layout.numberOfChannels;
    this.length = layout.length;
    this.dataOffset = layout.dataOffset;
    this.duration = layout.length / layout.sampleRate;
  }

  /** Bytes one frame (one sample per channel) occupies. */
  get bytesPerFrame(): number {
    return this.numberOfChannels * BYTES_PER_SAMPLE;
  }

  /** `frames` frames of one channel starting at `from`, as floats. */
  readChannel(channel: number, from: number, frames: number): Float32Array<ArrayBuffer> {
    const start = Math.max(0, Math.min(from, this.length));
    const count = Math.max(0, Math.min(frames, this.length - start));
    const samples = int16View(
      this.bytes,
      this.dataOffset + start * this.bytesPerFrame,
      count * this.numberOfChannels,
    );
    return deinterleaveS16(samples, this.numberOfChannels, channel, new Float32Array(count));
  }

  /**
   * Waveform envelope of the first channel, read straight off the 16-bit
   * samples: same bins as a pass over the float channel, with no float channel.
   */
  peaks(): number[] {
    const samples = int16View(this.bytes, this.dataOffset, this.length * this.numberOfChannels);
    return peaksFromPcm(samples, this.length, this.sampleRate, this.numberOfChannels, S16_SCALE);
  }

  /** A fresh float copy of a whole channel. Costly on a long track: see above. */
  getChannelData(channel: number): Float32Array<ArrayBuffer> {
    if (channel < 0 || channel >= this.numberOfChannels) {
      throw new RangeError(`channel ${channel} is out of range`);
    }
    return this.readChannel(channel, 0, this.length);
  }

  copyFromChannel(destination: Float32Array, channelNumber: number, bufferOffset = 0): void {
    destination.set(this.readChannel(channelNumber, bufferOffset, destination.length));
  }

  copyToChannel(): void {
    // The bytes are the converter's output and the source every segment is
    // read back from: nothing writes into them.
    throw new Error('TranscodedPcm is read-only');
  }
}
