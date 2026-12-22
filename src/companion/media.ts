import type { MediaAsset } from '../types';
import { useStore } from '../store/store';
import { disposeAssetResources } from '../media/mediaCache';
import { ensureAssetVisuals, type ProbeResult } from '../media/probe';
import { probeOrConvert } from '../media/probeOrConvert';
import { decodeSubtitleBytes, isSubtitleFile, parseSubtitles } from '../lib/subtitles';
import { parseCube } from '../effects/lut';
import { findExistingAsset, isDetached } from '../ui/importDedup';
import { CommandError, throwIfAborted } from './commands/define';
import { describeAsset, describePlacement } from './commands/describe';
import { unknownId } from './commands/edit/context';
import { placedClips } from './commands/edit/diff';
import { transact, whenIdle } from './commands/edit/transaction';
import { CompanionError, companionFetch, type Connection } from './connection';
import { convertMediaItem } from './convert';
import type { CommandResult, MediaImportParams, MediaItem, MediaRelinkParams } from './protocol';

/**
 * Files on disk, brought into the project by the Companion. The same probe, the
 * same library and the same placement as a file dropped on the editor, minus
 * every step where a person is asked something.
 */

export interface MediaContext {
  connection: Connection;
  signal: AbortSignal;
  progress: (value: number, message?: string) => void;
}

/** What a change to the library answers, and whether it left an undo step. */
export interface MediaChange {
  result: CommandResult;
  undoable: boolean;
}

/** Identity of a source file, which is all `findExistingAsset` looks at. */
const identityOf = ({ name, size, lastModified }: MediaItem) => ({ name, size, lastModified }) as File;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function fetchMedia(item: MediaItem, { connection, signal }: MediaContext): Promise<File> {
  const response = await companionFetch(
    connection,
    `/v1/media/${encodeURIComponent(item.mediaId)}`,
    { signal },
  );
  // A blob, never an array: the browser keeps a large one on disk, and rushes
  // are measured in gigabytes.
  const blob = await response.blob();
  if (blob.size !== item.size) {
    throw new CommandError('media_changed', `"${item.name}" changed while it was being read. Try again.`);
  }
  return new File([blob], item.name, { type: blob.type, lastModified: item.lastModified });
}

/** Read a source the way an import does, conversion by the Companion included. */
async function probeItem(item: MediaItem, file: File, ctx: MediaContext): Promise<ProbeResult> {
  const { connection, signal, progress } = ctx;
  let refusal: CompanionError | null = null;
  const convert = () =>
    convertMediaItem(connection, item.mediaId, item, {
      signal,
      onProgress: (v) => progress(v, `Converting ${item.name}`),
    }).catch((err: unknown) => {
      if (err instanceof CompanionError) refusal = err;
      throw err;
    });
  try {
    return await probeOrConvert(file, convert, { signal });
  } catch (err) {
    // The reason it was stopped, rather than what stopping it broke.
    throwIfAborted(signal);
    // The Companion had the last word on this file, and it saw more of it than
    // the browser, whose own converter this page may not even have.
    throw refusal ?? err;
  }
}

/** What one file of an import turned out to be, ready to be put in the project. */
type Prepared =
  | { kind: 'asset'; result: ProbeResult }
  | { kind: 'existing'; id: string; relink?: ProbeResult }
  | { kind: 'captions'; cues: ReturnType<typeof parseSubtitles> }
  | { kind: 'lut'; name: string; parsed: ReturnType<typeof parseCube> };

/**
 * `earlier` are the sources read for the same call. They are not in the library
 * yet, and a file listed twice is still one file.
 */
async function prepare(
  item: MediaItem,
  earlier: Record<string, MediaAsset>,
  ctx: MediaContext,
): Promise<Prepared> {
  const known = { ...useStore.getState().assets, ...earlier };
  const existing = findExistingAsset(known, identityOf(item));
  if (existing && !isDetached(existing)) return { kind: 'existing', id: existing.id };
  const file = await fetchMedia(item, ctx);
  if (isSubtitleFile(file)) {
    const cues = parseSubtitles(decodeSubtitleBytes(new Uint8Array(await file.arrayBuffer())));
    if (cues.length === 0) throw new Error(`"${item.name}" has no subtitles in it.`);
    return { kind: 'captions', cues };
  }
  if (/\.cube$/i.test(item.name)) {
    return { kind: 'lut', name: item.name.replace(/\.[^.]+$/, ''), parsed: parseCube(await file.text()) };
  }
  const result = await probeItem(item, file, ctx);
  return existing ? { kind: 'existing', id: existing.id, relink: result } : { kind: 'asset', result };
}

/**
 * Import files, as one undo step. Everything slow happens before the project is
 * touched, so a cancelled import leaves no trace of itself.
 */
export async function importMedia(
  { items, place }: MediaImportParams,
  ctx: MediaContext,
): Promise<MediaChange> {
  const ready: { item: MediaItem; prepared: Prepared }[] = [];
  const earlier: Record<string, MediaAsset> = {};
  const failed: { name: string; error: string }[] = [];
  try {
    for (const [i, item] of items.entries()) {
      throwIfAborted(ctx.signal);
      ctx.progress(i / items.length, `Reading ${item.name}`);
      try {
        const prepared = await prepare(item, earlier, {
          ...ctx,
          progress: (v, message) => ctx.progress((i + v) / items.length, message),
        });
        ready.push({ item, prepared });
        if (prepared.kind === 'asset') earlier[prepared.result.asset.id] = prepared.result.asset;
        if (prepared.kind === 'existing' && prepared.relink) {
          earlier[prepared.id] = { ...prepared.relink.asset, id: prepared.id };
        }
      } catch (err) {
        throwIfAborted(ctx.signal);
        failed.push({ name: item.name, error: messageOf(err) });
      }
    }
    if (ready.length === 0) {
      throw new CommandError(
        'import_failed',
        `Nothing was imported. ${failed.map((f) => `${f.name}: ${f.error}`).join(' ')}`,
        { failed },
      );
    }
    await whenIdle(ctx.signal);
  } catch (err) {
    for (const { prepared } of ready) {
      const unused = prepared.kind === 'asset' ? prepared.result : prepared.kind === 'existing' && prepared.relink;
      if (unused) disposeAssetResources(unused.asset.id);
    }
    throw err;
  }

  // From here to the end nothing is awaited: the project goes from before the
  // import to after it in one step.
  for (const { prepared } of ready) {
    if (prepared.kind === 'existing' && prepared.relink) replaceSource(prepared.id, prepared.relink.asset);
  }
  const { value: imported, changed } = transact(() =>
    ready.map(({ item, prepared }) => commit(item, prepared, place === 'append')),
  );
  const store = useStore.getState();
  for (const { prepared } of ready) {
    if (prepared.kind === 'asset') ensureAssetVisuals(prepared.result.asset, store);
  }
  const relinked = ready.some(({ prepared }) => prepared.kind === 'existing' && prepared.relink);
  return {
    result: {
      data: { imported, ...(failed.length > 0 ? { failed } : {}) },
      mutated: changed || relinked,
    },
    undoable: changed,
  };
}

function commit(item: MediaItem, prepared: Prepared, place: boolean): Record<string, unknown> {
  const store = useStore.getState();
  if (prepared.kind === 'lut') {
    return { name: item.name, kind: 'lut', lut_id: store.importLut(prepared.name, prepared.parsed) };
  }
  // Subtitles have no library entry, so they are placed either way, as they are
  // when a person imports them.
  if (prepared.kind === 'captions') {
    const before = placedClips(store.project);
    store.addSubtitleClips(prepared.cues);
    const [added] = [...placedClips(useStore.getState().project).values()].filter(
      ({ clip }) => !before.has(clip.id),
    );
    return { name: item.name, kind: 'captions', cues: prepared.cues.length, track_id: added?.track.id };
  }
  let id: string;
  if (prepared.kind === 'asset') {
    id = prepared.result.asset.id;
    store.addAsset(prepared.result.asset);
  } else {
    id = prepared.id;
  }
  const clip = place ? append(id) : null;
  const result = prepared.kind === 'asset' ? prepared.result : prepared.relink;
  return {
    asset_id: id,
    ...describeAsset(useStore.getState().assets[id]!),
    ...(prepared.kind === 'existing' ? { already_in_project: true } : {}),
    ...(clip ? { clip } : {}),
    ...(result?.warning ? { warning: result.warning } : {}),
    ...(result?.notice ? { note: result.notice } : {}),
  };
}

function append(assetId: string): Record<string, unknown> {
  useStore.getState().addClipFromAsset(assetId);
  const { project, selectedClipId } = useStore.getState();
  const placed = placedClips(project).get(selectedClipId!)!;
  return describePlacement(placed.clip, placed.track);
}

/** Swap an asset's source, keeping what is known of it that a probe leaves empty. */
function replaceSource(assetId: string, probed: MediaAsset): number {
  const { assets, replaceAssetSource } = useStore.getState();
  const cut = replaceAssetSource(assetId, keepVisuals(probed, assets[assetId]));
  disposeAssetResources(probed.id);
  return cut;
}

/**
 * The thumbnails and waveforms a project file carries, put back on the asset it
 * was just reunited with: they are the same file's, and take a while to redo.
 */
function keepVisuals(probed: MediaAsset, known: MediaAsset | undefined): MediaAsset {
  if (!known || Math.abs(known.durationMs - probed.durationMs) > 1) return probed;
  return {
    ...probed,
    thumbnails:
      known.thumbnails.length > probed.thumbnails.length ? known.thumbnails : probed.thumbnails,
    audioTracks: probed.audioTracks.map((track) => {
      const peaks = known.audioTracks.find((t) => t.index === track.index)?.peaks;
      return peaks && !track.peaks ? { ...track, peaks } : track;
    }),
  };
}

/** Point an asset at another file. Clips keep their place and their cut. */
export async function relinkMedia(
  { assetId, item }: MediaRelinkParams,
  ctx: MediaContext,
): Promise<MediaChange> {
  const find = (): MediaAsset => {
    const { assets } = useStore.getState();
    const asset = assets[assetId];
    if (asset) return asset;
    throw unknownId('asset', assetId, Object.values(assets).map((a) => `${a.id} (${a.file.name})`));
  };
  find();
  const { asset: probed, warning } = await probeItem(item, await fetchMedia(item, ctx), ctx);
  try {
    await whenIdle(ctx.signal);
    const existing = find();
    // A person is asked. An agent is told: a sound in place of a picture is a
    // wrong path far more often than an intention.
    if (existing.kind !== probed.kind) {
      throw new CommandError(
        'kind_mismatch',
        `Asset ${assetId} is ${existing.kind}, and "${item.name}" is ${probed.kind}. Nothing was changed.`,
      );
    }
  } catch (err) {
    disposeAssetResources(probed.id);
    throw err;
  }
  const cut = replaceSource(assetId, probed);
  const warnings = [
    ...(cut > 0 ? [`The new file is shorter: ${cut} clips were cut short to fit in it.`] : []),
    ...(warning ? [warning] : []),
  ];
  return {
    result: {
      data: { asset: describeAsset(find()), ...(warnings.length > 0 ? { warnings } : {}) },
      mutated: true,
    },
    undoable: cut > 0,
  };
}

/**
 * Reunite the assets of a project file with their sources, before it is opened.
 * One that cannot be read stays missing, which is a state the editor knows.
 */
export async function reconnectAll(
  assets: MediaAsset[],
  media: { assetId: string; item: MediaItem }[],
  ctx: MediaContext,
): Promise<{ assets: MediaAsset[]; problems: string[] }> {
  const items = new Map(media.map(({ assetId, item }) => [assetId, item]));
  const problems: string[] = [];
  const out: MediaAsset[] = [];
  for (const [i, asset] of assets.entries()) {
    throwIfAborted(ctx.signal);
    const item = items.get(asset.id);
    if (!item) {
      out.push(asset);
      continue;
    }
    ctx.progress(i / assets.length, `Opening ${item.name}`);
    try {
      const { asset: probed } = await probeItem(item, await fetchMedia(item, ctx), ctx);
      // Its decoder is made again on demand, under the id the clips know.
      disposeAssetResources(probed.id);
      if (probed.kind === asset.kind) {
        out.push({ ...keepVisuals(probed, asset), id: asset.id });
        continue;
      }
      problems.push(`${item.name}: it is ${probed.kind} now, and was ${asset.kind}.`);
    } catch (err) {
      throwIfAborted(ctx.signal);
      problems.push(`${item.name}: ${messageOf(err)}`);
    }
    out.push(asset);
  }
  return { assets: out, problems };
}
