import * as z from 'zod';
import type { MediaAsset, Project } from '../types';
import { useStore } from '../store/store';
import { createEmptyProject } from '../store/projectOps';
import { parseProjectFile, serializeProject } from '../lib/projectFile';
import { ensureAssetVisuals } from '../media/probe';
import { PRESETS, presetsForAspect, type ExportPreset } from '../export/presets';
import type { AgentEdit } from './client';
import { CommandError, findTool, isMutating } from './commands';
import { parseArguments, throwIfAborted } from './commands/define';
import { aspectRatio } from './commands/fields';
import { summarize } from './commands/editTimeline';
import { companionFetch, type Connection } from './connection';
import { nativeFrameSize } from './frameSize';
import { importMedia, reconnectAll, relinkMedia } from './media';
import type { CommandResult, RequestMap, RequestMethod } from './protocol';

/**
 * What a page answers, method by method. The session carries the messages and
 * decides who may ask. Everything here may throw: the session turns it into an
 * error the other side can read.
 */

export interface RequestContext {
  connection: Connection;
  role: 'tab' | 'engine';
  signal: AbortSignal;
  progress: (value: number, message?: string) => void;
  /** Called once the store holds the edit, and only when it left an undo step. */
  onAgentEdit: (edit: AgentEdit) => void;
}

interface Method {
  /** Whether it can change the project, given what it was asked. */
  writes: (params: unknown) => boolean;
  /** Replaces the project, so it is not one the project's own change can cancel. */
  replaces?: boolean;
  run: (params: unknown, ctx: RequestContext) => Promise<CommandResult>;
}

// Unknown fields are dropped, not refused: a newer Companion may say more.
const agentInfo = z.object({ id: z.string(), name: z.string() });
const item = z.object({
  mediaId: z.string().min(1),
  name: z.string().min(1),
  size: z.number().min(0),
  lastModified: z.number(),
});

function method<M extends RequestMethod>(
  schema: z.ZodType<RequestMap[M]>,
  def: {
    writes: boolean | ((params: RequestMap[M]) => boolean);
    replaces?: boolean;
    run: (params: RequestMap[M], ctx: RequestContext) => Promise<CommandResult>;
  },
): Method {
  const { writes } = def;
  return {
    replaces: def.replaces,
    writes: (params) =>
      typeof writes === 'function' ? writes(parseArguments(schema, params)) : writes,
    run: async (params, ctx) => def.run(parseArguments(schema, params), ctx),
  };
}

export const METHODS: Record<RequestMethod, Method> = {
  command: method<'command'>(z.object({ name: z.string(), args: z.unknown(), agent: agentInfo }), {
    writes: ({ name }) => isMutating(findTool(name)),
    run: async ({ name, args, agent }, ctx) => {
      const result = await findTool(name).run(args, {
        signal: ctx.signal,
        progress: ctx.progress,
        agent,
      });
      // Undo and redo leave no step of their own, so there is nothing to offer
      // to take back.
      if (result.mutated && name === 'edit_timeline') {
        const { operations, summary } = args as { operations: { op: string }[]; summary?: string };
        ctx.onAgentEdit({
          agent,
          tool: name,
          summary: summary?.trim() || summarize(operations),
          operations: operations.length,
        });
      }
      return result;
    },
  }),

  'project.load': method<'project.load'>(
    z.object({
      document: z.string().nullable(),
      name: z.string(),
      aspectRatio: aspectRatio().optional(),
      media: z.array(z.object({ assetId: z.string(), item })),
    }),
    {
      writes: true,
      replaces: true,
      run: async (params, ctx) => {
        // The user's tab holds the user's project. Only the page the Companion
        // opened for itself may be told to hold another.
        if (ctx.role !== 'engine') {
          throw new CommandError('not_supported', "A project cannot be loaded into the user's tab.");
        }
        const { document, name, media } = params;
        const loaded =
          document === null
            ? { project: newProject(params.aspectRatio), assets: [] }
            : parseProjectFile(document);
        const { assets, problems } = await reconnectAll(loaded.assets, media, ctx);
        rememberSizes(document);
        const { project } = loaded;
        useStore.getState().hydrate({ ...project, name: project.name || name }, assets);
        for (const asset of assets) {
          if (!asset.disconnected) ensureAssetVisuals(asset, useStore.getState());
        }
        return {
          data: {
            missing: assets
              .filter((asset) => asset.disconnected)
              .map((asset) => ({ asset_id: asset.id, name: asset.file.name })),
            ...(problems.length > 0 ? { problems } : {}),
          },
        };
      },
    },
  ),

  'project.serialize': method<'project.serialize'>(z.object({}), {
    writes: false,
    run: async () => {
      const { project, assets } = useStore.getState();
      return {
        data: { document: serializeProject(project, withSourceIdentity(assets)), name: project.name ?? '' },
      };
    },
  }),

  'media.import': method<'media.import'>(
    z.object({ items: z.array(item).min(1), place: z.enum(['none', 'append']), agent: agentInfo }),
    {
      writes: true,
      run: async (params, ctx) => {
        const { result, undoable } = await importMedia(params, ctx);
        if (undoable) {
          ctx.onAgentEdit({
            agent: params.agent,
            tool: 'import_media',
            summary: params.items.map(({ name }) => name).join(', '),
            operations: params.items.length,
          });
        }
        return result;
      },
    },
  ),

  'media.relink': method<'media.relink'>(z.object({ assetId: z.string(), item, agent: agentInfo }), {
    writes: true,
    run: async (params, ctx) => {
      const { result, undoable } = await relinkMedia(params, ctx);
      if (undoable) {
        ctx.onAgentEdit({
          agent: params.agent,
          tool: 'relink_media',
          summary: params.item.name,
          operations: 1,
        });
      }
      return result;
    },
  }),

  render: method<'render'>(
    z
      .object({
        presetId: z.string().optional(),
        native: z.enum(['prores422hq', 'prores4444', 'dnxhr_hq', 'h264_hw', 'hevc_hw']).optional(),
        resolution: z.enum(['720', '1080', '1440', '4k']).optional(),
        range: z
          .object({ startMs: z.number().min(0), endMs: z.number() })
          .refine((r) => r.endMs > r.startMs, 'endMs must be after startMs')
          .nullish(),
        normalize: z.boolean().optional(),
        outputId: z.string().min(1),
        agent: agentInfo,
      })
      .refine(
        (r) => (r.presetId === undefined) !== (r.native === undefined),
        'give presetId or native, one of them',
      ),
    { writes: false, run: (params, ctx) => (params.native ? renderNative : renderPreset)(params, ctx) },
  ),
};

function newProject(aspect: Project['aspectRatio'] | undefined): Project {
  const project = createEmptyProject();
  return aspect ? { ...project, aspectRatio: aspect } : project;
}

// --- documents ---

/**
 * How big the sources of the loaded project are, by asset id. The stand-in a
 * missing file gets is empty, and saving that size would make the file one the
 * Companion can no longer recognize when it turns up.
 */
const sourceSizes = new Map<string, number>();

function rememberSizes(document: string | null): void {
  sourceSizes.clear();
  if (document === null) return;
  const { assets } = JSON.parse(document) as {
    assets?: { id: string; source?: { size?: number } }[];
  };
  for (const { id, source } of assets ?? []) {
    if (typeof source?.size === 'number') sourceSizes.set(id, source.size);
  }
}

/**
 * The library as a project file should name it: by the files on the user's disk.
 * A source that had to be converted is held here as the result of that, under a
 * size found nowhere, and the next opening has to look for the original.
 */
function withSourceIdentity(assets: Record<string, MediaAsset>): Record<string, MediaAsset> {
  return Object.fromEntries(
    Object.entries(assets).map(([id, asset]) => {
      const { name, size, lastModified } = asset.file;
      const known = asset.disconnected ? sourceSizes.get(id) : undefined;
      const source = asset.originalSource ?? { name, size: known ?? size, lastModified };
      return [id, { ...asset, file: source as File }];
    }),
  );
}

// --- renders ---

type RenderRequest = RequestMap['render'];

function presetFor(id: string, project: Project): ExportPreset {
  const valid = presetsForAspect(project.aspectRatio);
  const preset = valid.find((p) => p.id === id);
  if (preset) return preset;
  const other = PRESETS.find((p) => p.id === id);
  throw new CommandError(
    'unknown_preset',
    other?.kind === 'mp4'
      ? `Preset "${id}" is for ${other.aspect} and this project is ${project.aspectRatio}. Valid: ${valid.map((p) => p.id).join(', ')}.`
      : `There is no preset "${id}". Valid: ${valid.map((p) => p.id).join(', ')}.`,
  );
}

/** Run a render the caller can stop, whichever side makes it. */
async function cancellable<T>(
  handle: { promise: Promise<T>; cancel: () => void },
  signal: AbortSignal,
): Promise<T> {
  signal.addEventListener('abort', handle.cancel, { once: true });
  if (signal.aborted) handle.cancel();
  try {
    return await handle.promise;
  } finally {
    signal.removeEventListener('abort', handle.cancel);
  }
}

/** What is left of the bar for handing the finished file over. */
const DELIVERY_SHARE = 0.03;

async function renderPreset(params: RenderRequest, ctx: RequestContext): Promise<CommandResult> {
  const { project, assets } = useStore.getState();
  const preset = presetFor(params.presetId!, project);
  const { startExport } = await import('../export/exporter');
  throwIfAborted(ctx.signal);
  const { blob, normalization } = await cancellable(
    startExport(
      project,
      assets,
      preset,
      (v) => ctx.progress(v * (1 - DELIVERY_SHARE), 'Rendering'),
      params.range,
      { unattended: true, normalize: params.normalize ?? true },
    ),
    ctx.signal,
  );
  ctx.progress(1 - DELIVERY_SHARE, 'Saving');
  await companionFetch(ctx.connection, `/v1/outputs/${encodeURIComponent(params.outputId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: blob!,
    signal: ctx.signal,
  });
  ctx.progress(1);
  return {
    data: {
      preset: preset.id,
      ...(preset.kind === 'mp4' ? { width: preset.width, height: preset.height } : {}),
      ...(normalization ? { loudness_gain_db: Math.round(normalization.gainDb * 10) / 10 } : {}),
    },
  };
}

async function renderNative(params: RenderRequest, ctx: RequestContext): Promise<CommandResult> {
  const { project, assets } = useStore.getState();
  const { width, height } = nativeFrameSize(project.aspectRatio, params.resolution ?? '1080');
  const { startNativeExport } = await import('./nativeExport');
  throwIfAborted(ctx.signal);
  await cancellable(
    startNativeExport(
      {
        connection: ctx.connection,
        project,
        assets,
        format: params.native!,
        width,
        height,
        region: params.range,
        normalize: params.normalize ?? false,
        name: project.name || 'selfcut',
        outputId: params.outputId,
      },
      (v) => ctx.progress(v, 'Rendering'),
    ),
    ctx.signal,
  );
  return { data: { native_format: params.native, width, height } };
}
