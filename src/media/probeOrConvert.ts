import { disposeAssetResources } from './mediaCache';
import { probeFile, type ProbeOptions, type ProbeResult } from './probe';
import { isImageFile } from './stillImage';

/**
 * Probe a source, with a conversion as the last resort.
 *
 * `probeFile` first, and alone whenever it is enough. Only a file it gives up on
 * goes to `convert`, including the half-failure where the sound came in and the
 * picture did not (a ProRes rush, typically). When the conversion does not work
 * out either, or there is none to be had (null), the outcome is the browser's
 * own, word for word.
 *
 * The asset comes back under an id nobody else knows, and whatever was probed
 * and not returned has been disposed of: a call abandoned half-way leaves
 * nothing behind.
 */
export async function probeOrConvert(
  file: File,
  convert: () => Promise<File | null>,
  options: ProbeOptions = {},
): Promise<ProbeResult> {
  const { signal } = options;
  let partial: ProbeResult | null = null;
  let failure: unknown;
  try {
    partial = await probeFile(file, undefined, options);
    // A warning means the picture was left behind: see ProbeResult.
    if (!partial.warning) return partial;
  } catch (err) {
    failure = err;
  }

  let converted: ProbeResult | null = null;
  if (!isImageFile(file) && !signal?.aborted) {
    converted = await convert()
      .then((made) => made && probeFile(made, undefined, { signal }))
      .catch(() => null);
  }
  if (signal?.aborted) {
    for (const unused of [partial, converted]) if (unused) disposeAssetResources(unused.asset.id);
    throw failure ?? signal.reason;
  }
  if (converted && !converted.warning) {
    if (partial) disposeAssetResources(partial.asset.id);
    // The identity of the file that was picked, as a remux keeps it: importing
    // it again finds this asset instead of converting it a second time.
    const originalSource = { name: file.name, size: file.size, lastModified: file.lastModified };
    return { ...converted, asset: { ...converted.asset, originalSource } };
  }
  if (converted) disposeAssetResources(converted.asset.id);
  if (partial) return partial;
  throw failure;
}
