import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProbeResult } from './probe';

const probeFile = vi.fn<(file: File) => Promise<ProbeResult>>();
const disposed: string[] = [];
vi.mock('./probe', () => ({ probeFile: (file: File) => probeFile(file) }));
vi.mock('./mediaCache', () => ({ disposeAssetResources: (id: string) => disposed.push(id) }));

const { probeOrConvert } = await import('./probeOrConvert');

const rush = new File(['prores'], 'rush.mov', { type: 'video/quicktime', lastModified: 7 });
const made = new File(['h264'], 'rush.mp4', { type: 'video/mp4' });
const asset = (id: string, warning?: string) => ({ asset: { id }, warning }) as unknown as ProbeResult;
const answer = (native: () => ProbeResult, converted: () => ProbeResult) =>
  probeFile.mockImplementation(async (file) => (file === made ? converted() : native()));
const unreadable = (): never => {
  throw new Error('unreadable');
};

beforeEach(() => {
  disposed.length = 0;
  probeFile.mockReset();
});

describe('probeOrConvert', () => {
  it('converts nothing the browser can read', async () => {
    answer(() => asset('native'), unreadable);
    const convert = vi.fn(async () => made);
    expect((await probeOrConvert(rush, convert)).asset.id).toBe('native');
    expect(convert).not.toHaveBeenCalled();
  });

  it('prefers the converted picture to a sound alone, under the identity that was picked', async () => {
    answer(() => asset('sound', 'no picture'), () => asset('converted'));
    const { asset: result } = await probeOrConvert(rush, async () => made);
    expect(result).toMatchObject({
      id: 'converted',
      originalSource: { name: 'rush.mov', size: rush.size, lastModified: 7 },
    });
    expect(disposed).toEqual(['sound']);
  });

  it("falls back on the browser's own outcome", async () => {
    answer(() => asset('sound', 'no picture'), () => asset('worse', 'no picture'));
    expect((await probeOrConvert(rush, async () => made)).asset.id).toBe('sound');
    expect(disposed).toEqual(['worse']);
    answer(unreadable, unreadable);
    await expect(probeOrConvert(rush, async () => null)).rejects.toThrow('unreadable');
    await expect(probeOrConvert(rush, () => Promise.reject(new Error('gone')))).rejects.toThrow('unreadable');
  });

  it('leaves nothing behind when it is abandoned during the conversion', async () => {
    answer(() => asset('sound', 'no picture'), () => asset('converted'));
    const abort = new AbortController();
    const result = probeOrConvert(
      rush,
      async () => {
        abort.abort(new Error('stopped'));
        return made;
      },
      { signal: abort.signal },
    );
    await expect(result).rejects.toThrow('stopped');
    expect(disposed).toEqual(['sound', 'converted']);
  });
});
