/**
 * What the browser lets this page do with the programs of this computer.
 *
 * Shared by the two features that talk to one: the Local Companion
 * (`src/companion/`) and the clips Rollback hands over (`src/receive/`).
 * Neither function sends anything.
 */

export type LoopbackPermission = 'granted' | 'prompt' | 'denied' | 'unsupported';

/**
 * Whether a request to the loopback would go through, ask, or be refused.
 *
 * Chrome renamed the permission when it split "apps on this device" from "the
 * local network", and other browsers have neither name: `query` rejects an
 * unknown one. No name at all means no such question exists here.
 */
export async function loopbackPermission(): Promise<LoopbackPermission> {
  for (const name of ['loopback-network', 'local-network-access']) {
    try {
      return (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch {
      /* not a permission this browser knows */
    }
  }
  return 'unsupported';
}

/** Safari alone still treats http://127.0.0.1 as insecure from an https page. */
export function loopbackIsMixedContent(): boolean {
  return (
    location.protocol === 'https:' &&
    /Safari\//.test(navigator.userAgent) &&
    !/Chrom(e|ium)|CriOS|FxiOS|EdgiOS|Android/.test(navigator.userAgent)
  );
}
