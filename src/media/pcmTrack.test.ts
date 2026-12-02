import { describe, expect, it } from 'vitest';
import { TranscodedPcm, parseWavPcm16 } from './pcmTrack';
import { peaksFromPcm } from './peaksMath';

/** A 16-bit WAV as ffmpeg writes it: `fmt `, an odd-sized LIST chunk, `data`. */
function wav(
  samples: Int16Array,
  { sampleRate = 48000, channels = 2, list = true, dataSize = samples.byteLength, bits = 16 } = {},
): Uint8Array {
  const listBody = list ? 27 : 0; // Odd on purpose: chunks are padded to a word.
  const listBytes = list ? 8 + listBody + 1 : 0;
  const bytes = new Uint8Array(12 + 24 + listBytes + 8 + samples.byteLength);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, bits, true);
  let at = 36;
  if (list) {
    ascii(at, 'LIST');
    view.setUint32(at + 4, listBody, true);
    at += listBytes;
  }
  ascii(at, 'data');
  view.setUint32(at + 4, dataSize, true);
  bytes.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), at + 8);
  return bytes;
}

/** Stereo ramp: frame i is i on the left and -i on the right. */
function ramp(frames: number): Int16Array {
  const samples = new Int16Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    samples[i * 2] = i;
    samples[i * 2 + 1] = -i;
  }
  return samples;
}

describe('parseWavPcm16', () => {
  it('finds the samples behind the chunks ffmpeg puts in front of them', () => {
    expect(parseWavPcm16(wav(ramp(100)))).toEqual({
      sampleRate: 48000,
      numberOfChannels: 2,
      dataOffset: 12 + 24 + 36 + 8,
      length: 100,
    });
    expect(parseWavPcm16(wav(ramp(100), { list: false }))?.dataOffset).toBe(44);
  });

  it('measures the data itself when the header cannot state its size', () => {
    for (const dataSize of [0xffffffff, 0, 4000]) {
      expect(parseWavPcm16(wav(ramp(100), { dataSize }))?.length).toBe(100);
    }
  });

  it('declines anything that is not 16-bit PCM in a WAV', () => {
    expect(parseWavPcm16(new Uint8Array(64))).toBeNull();
    expect(parseWavPcm16(wav(ramp(100), { bits: 24 }))).toBeNull();
    expect(parseWavPcm16(wav(new Int16Array(0)))).toBeNull();
  });
});

describe('TranscodedPcm', () => {
  const bytes = wav(ramp(1000), { sampleRate: 100 });
  const pcm = new TranscodedPcm(bytes, parseWavPcm16(bytes)!);

  it('answers like the AudioBuffer the browser would have decoded', () => {
    expect(pcm.numberOfChannels).toBe(2);
    expect(pcm.sampleRate).toBe(100);
    expect(pcm.length).toBe(1000);
    expect(pcm.duration).toBe(10);
    const left = pcm.getChannelData(0);
    const right = pcm.getChannelData(1);
    expect(left).toHaveLength(1000);
    expect(left[999]).toBe(999 / 32768);
    expect(right[999]).toBe(-999 / 32768);
    const window = new Float32Array(4);
    pcm.copyFromChannel(window, 1, 10);
    expect([...window]).toEqual([-10, -11, -12, -13].map((v) => v / 32768));
  });

  it('reads a range without expanding the channel, clipped to the track', () => {
    expect([...pcm.readChannel(0, 998, 10)]).toEqual([998 / 32768, 999 / 32768]);
    expect(pcm.readChannel(0, 5000, 10)).toHaveLength(0);
  });

  it('reads samples that do not sit on a 2-byte boundary', () => {
    const shifted = new Uint8Array(bytes.byteLength + 1);
    shifted.set(bytes, 1);
    const odd = shifted.subarray(1);
    const unaligned = new TranscodedPcm(odd, parseWavPcm16(odd)!);
    expect(unaligned.readChannel(1, 500, 1)[0]).toBe(-500 / 32768);
    expect(unaligned.peaks()).toEqual(pcm.peaks());
  });

  it('computes the peaks a pass over the float channel would', () => {
    expect(pcm.peaks()).toEqual(peaksFromPcm(pcm.getChannelData(0), pcm.length, pcm.sampleRate));
  });
});
