import { canConvert, ensureCompanion, useCompanion } from '../../companion/store';
import { t } from '../../i18n';
import type { ProbeOptions, ProbeResult } from '../../media/probe';
import { probeOrConvert } from '../../media/probeOrConvert';

/**
 * Probe a file for an import. For everyone without a Companion this is
 * `probeFile` and nothing else: what the browser can read never leaves it.
 */
export const probeForImport = (
  file: File,
  { onStatus, ...options }: ProbeOptions & { onStatus: (status: string) => void },
): Promise<ProbeResult> => probeOrConvert(file, () => convert(file, onStatus), options);

async function convert(file: File, onStatus: (status: string) => void): Promise<File | null> {
  if (!canConvert(useCompanion.getState())) return null;
  const abort = new AbortController();
  useCompanion.setState({ conversion: { cancel: () => abort.abort() } });
  onStatus(t('app.remux.preparing', { name: file.name }));
  try {
    const connection = await ensureCompanion();
    if (!connection || abort.signal.aborted) return null;
    const { convertWithCompanion } = await import('../../companion/convert');
    return await convertWithCompanion(connection, file, {
      signal: abort.signal,
      onProgress: (ratio) =>
        onStatus(`${t('app.remux.converting', { name: file.name })} ${Math.round(ratio * 100)}%`),
    });
  } catch {
    // Canceled, disconnected or beyond ffmpeg too: the browser's own verdict stands.
    return null;
  } finally {
    useCompanion.setState({ conversion: null });
  }
}
