/**
 * The link Rollback opens to hand a clip over: `/app/#receive=<port>.<ticket>`.
 *
 * The contract is in `docs/receive-clip.md`. Free of dependencies, because
 * `astro.config.ts` builds the CSP from the ports below.
 */

/** The only ports a link can name. */
export const RECEIVE_PORTS = [47821, 47822, 47823] as const;

export interface ReceiveLink {
  port: (typeof RECEIVE_PORTS)[number];
  /** 32 random bytes in base64url. A secret: never logged, never displayed. */
  ticket: string;
}

const PREFIX = '#receive=';

/** Whether a hash is meant for this feature, well formed or not. */
export function isReceiveHash(hash: string): boolean {
  return hash.startsWith(PREFIX);
}

/** The link in a hash, or null for anything that is not exactly one. */
export function parseReceiveHash(hash: string): ReceiveLink | null {
  const match = /^#receive=(\d{5})\.([A-Za-z0-9_-]{43})$/.exec(hash);
  const port = RECEIVE_PORTS.find((known) => String(known) === match?.[1]);
  return match && port ? { port, ticket: match[2]! } : null;
}

/** Longer than any clip is called, shorter than what a title bar can bear. */
const MAX_NAME = 120;

/**
 * The clip's name out of `X-File-Name`, which another program wrote.
 *
 * It ends up in the interface, in the project and in the names of exported
 * files: no path, no control or direction-changing character, a bounded length,
 * and always `.mp4`, since imports go by the extension.
 */
export function clipFileName(header: string | null): string {
  let name = '';
  try {
    name = decodeURIComponent(header ?? '');
  } catch {
    /* not percent-encoded as agreed: as good as no name */
  }
  const base = name
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.mp4$/i, '');
  const short = [...base].slice(0, MAX_NAME).join('').trim();
  return `${short || 'Rollback'}.mp4`;
}

/** What the project is called: the file's name without its extension. */
export function clipProjectName(fileName: string): string {
  return fileName.replace(/\.mp4$/, '');
}
