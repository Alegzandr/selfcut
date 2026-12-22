import type { MediaAsset, Project } from '../types';
import { forEachProjectClip } from '../model';
import { decodeImageFile, needsDomRasterization } from '../media/stillImage';

/** The sources a `FrameRenderer` in a worker has to be handed. */
export interface RenderSources {
  files: Record<string, File>;
  /** Rasterized here because they need the DOM. The caller closes or transfers them. */
  stills: Record<string, ImageBitmap>;
  /** Stills the worker decodes itself, from `files`. */
  rasterStills: string[];
}

export function closeStills({ stills }: Pick<RenderSources, 'stills'>): void {
  for (const bitmap of Object.values(stills)) bitmap.close();
}

/**
 * Collect what `project` draws from. `checkpoint` runs between two sources and
 * throws to give up, which is how a cancel gets in.
 */
export async function gatherRenderSources(
  project: Project,
  assets: Record<string, MediaAsset>,
  checkpoint: () => void = () => {},
): Promise<RenderSources> {
  const files: Record<string, File> = {};
  const stills: Record<string, ImageBitmap> = {};
  const rasterStills: string[] = [];
  try {
    // Every clip in the project, compositions included: a source used only
    // inside a precomp is still a source the worker has to be handed, and
    // one missing from this map renders as a black layer in the file.
    const sources: MediaAsset[] = [];
    const seen = new Set<string>();
    forEachProjectClip(project, (clip) => {
      const asset = assets[clip.assetId];
      if (asset && !seen.has(asset.id)) {
        seen.add(asset.id);
        sources.push(asset);
      }
    });
    for (const asset of sources) {
      checkpoint();
      files[asset.id] = asset.file;
      if (asset.kind !== 'image') continue;
      // A raster still is NOT decoded here. Its file is already in the
      // request and crosses to every worker by reference, so the worker
      // that draws it decodes it, when a frame first shows it. Decoded
      // here it was ~48 MB per 12 MP photo, held for the whole render,
      // copied into every worker and copied again at every slice - and
      // WebKit refuses to make that copy at all.
      if (!needsDomRasterization(asset.file)) {
        rasterStills.push(asset.id);
        continue;
      }
      // An SVG is rasterized here (it needs the DOM, unavailable in the
      // worker) and handed over as a bitmap. One that fails to decode is
      // skipped: its clips render nothing rather than killing the export.
      try {
        stills[asset.id] = await decodeImageFile(asset.file);
      } catch {
        // Fall through - the worker simply has no bitmap for this asset.
      }
    }
    checkpoint();
  } catch (err) {
    // Release every bitmap decoded before the abort - they are GPU-backed
    // and are otherwise only ever freed by being transferred to the worker,
    // so a cancel here would leak one per still, every attempt.
    closeStills({ stills });
    throw err;
  }
  return { files, stills, rasterStills };
}
