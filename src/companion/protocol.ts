/**
 * The contract with the Local Companion, as types.
 *
 * Mirrors `docs/companion-architecture.md`, which is the reference and explains
 * the why. Types and constants only: this module is imported by the connection
 * stub that ships with the editor, so it must stay free of dependencies.
 */

export const COMPANION_PROTOCOL = 1;

/**
 * The only ports the Companion listens on, in the order it tries them. The CSP
 * in `astro.config.ts` lists the same three, so adding one means changing both.
 */
export const COMPANION_PORTS = [47811, 47812, 47813] as const;

/** `off` hides the project from agents, `view` lets them read and preview it. */
export type AgentAccess = 'edit' | 'view' | 'off';

export interface AgentInfo {
  id: string;
  name: string;
}

export type NativeFormatId = 'prores422hq' | 'prores4444' | 'dnxhr_hq' | 'h264_hw' | 'hevc_hw';

export interface NativeFormat {
  id: NativeFormatId;
  ext: 'mov' | 'mp4';
  /** The encoder ffmpeg will run, e.g. `hevc_videotoolbox`. */
  encoder: string;
  hardware: boolean;
}

export interface CompanionHello {
  app: 'selfcut-companion';
  version: string;
  protocol: number;
}

export interface CompanionStatus {
  version: string;
  platform: 'windows' | 'macos' | 'linux';
  /** What an MCP client has to be configured with. */
  mcp: { command: string; args: string[] };
  ffmpeg: { available: boolean; version?: string };
  /** Native formats this machine can really produce. */
  formats: NativeFormat[];
  folders: { projects: string; renders: string };
  agents: AgentInfo[];
}

export interface EncodeRequest {
  format: NativeFormatId;
  width: number;
  height: number;
  fps: number;
  /** Exact number of frames that will be posted. */
  frames: number;
  audio: boolean;
  /** Base name, without extension. */
  name: string;
  /** Average bitrate for the hardware formats, bits/s. */
  videoBitrate?: number;
  /** Set when an agent asked for the render: names the destination. */
  outputId?: string;
}

export interface EncodeResult {
  path: string;
  name: string;
  size: number;
}

export interface ConvertStatus {
  state: 'running' | 'done' | 'failed';
  progress: number;
  error?: string;
  name?: string;
  size?: number;
}

export interface CompanionErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export interface ProjectBrief {
  id: string;
  name: string;
  durationMs: number;
  clips: number;
  /** Bumped on every change to the project, for a client that wants to notice one. */
  revision: number;
}

/** A file on the Companion's side, fetched from `/v1/media/:mediaId`. */
export interface MediaItem {
  mediaId: string;
  name: string;
  size: number;
  lastModified: number;
}

export interface CommandImage {
  mimeType: string;
  /** Base64, no data: prefix. */
  data: string;
  label?: string;
}

export interface CommandResult {
  data: unknown;
  images?: CommandImage[];
  /** The project changed. The Companion rewrites the engine's file on it. */
  mutated?: boolean;
}

export interface CommandParams {
  name: string;
  args: unknown;
  agent: AgentInfo;
}

export interface ProjectLoadParams {
  /** A `.selfcut` document, or null for a new project. */
  document: string | null;
  name: string;
  aspectRatio?: '16:9' | '9:16' | '1:1' | '4:5';
  media: { assetId: string; item: MediaItem }[];
}

export interface MediaImportParams {
  items: MediaItem[];
  place: 'none' | 'append';
  agent: AgentInfo;
}

export interface MediaRelinkParams {
  assetId: string;
  item: MediaItem;
  agent: AgentInfo;
}

export interface RenderParams {
  /** A preset of `src/export/presets.ts`... */
  presetId?: string;
  /** ...or a native format, at `resolution` in the project's aspect ratio. */
  native?: NativeFormatId;
  resolution?: '720' | '1080' | '1440' | '4k';
  range?: { startMs: number; endMs: number } | null;
  /** Bring the mix to the platform loudness. Default: true for presets, false for native. */
  normalize?: boolean;
  outputId: string;
  agent: AgentInfo;
}

/** Requests the Companion sends, by method. */
export interface RequestMap {
  command: CommandParams;
  'project.load': ProjectLoadParams;
  'project.serialize': Record<string, never>;
  'media.import': MediaImportParams;
  'media.relink': MediaRelinkParams;
  render: RenderParams;
}

export type RequestMethod = keyof RequestMap;

export type CompanionToPage =
  | { type: 'request'; id: number; method: string; params: unknown }
  | { type: 'cancel'; id: number }
  | { type: 'agents'; agents: AgentInfo[] };

export type PageToCompanion =
  | {
      type: 'hello';
      role: 'tab' | 'engine';
      protocol: number;
      appVersion: string;
      access: AgentAccess;
      project: ProjectBrief | null;
    }
  | { type: 'progress'; id: number; value: number; message?: string }
  | { type: 'response'; id: number; ok: true; result: CommandResult }
  | { type: 'response'; id: number; ok: false; error: CompanionErrorBody }
  | { type: 'event'; name: 'project'; project: ProjectBrief | null }
  | { type: 'event'; name: 'access'; access: AgentAccess };
