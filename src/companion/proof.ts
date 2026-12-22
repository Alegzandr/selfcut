/**
 * Proving who answers, as `docs/companion-architecture.md` lays it down.
 *
 * Any program can listen on the Companion's ports first. So a secret is never
 * sent to find out who is there: both sides show that they know it, for one
 * nonce and one port, and what they show opens nothing anywhere else.
 */

/** A pairing code or a page token, reduced to what may be said about it. */
export interface Secret {
  /** Says which secret is meant, without helping to find it. */
  id: string;
  key: CryptoKey;
}

const utf8 = new TextEncoder();
const HMAC = { name: 'HMAC', hash: 'SHA-256' };

export async function secretOf(value: string): Promise<Secret> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(value)));
  const label = utf8.encode('selfcut-id');
  const named = new Uint8Array(label.length + hash.length);
  named.set(label);
  named.set(hash, label.length);
  const [id, key] = await Promise.all([
    crypto.subtle.digest('SHA-256', named),
    crypto.subtle.importKey('raw', hash, HMAC, false, ['sign', 'verify']),
  ]);
  return { id: base64url(new Uint8Array(id)), key };
}

/** 32 random bytes: a pairing code, or a nonce, which must be new every time. */
export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

const message = (...lines: (string | number)[]) => utf8.encode(lines.join('\n'));

/** What the page posts to pair, in place of the code. */
export async function pairingProof({ key }: Secret, port: number, nonce: string): Promise<string> {
  const proof = await crypto.subtle.sign(HMAC, key, message('selfcut-pair', 'client', port, nonce));
  return base64url(new Uint8Array(proof));
}

/** Whether a token handed over by `port` comes from whoever holds the code. */
export function provesPairing(
  secret: Secret,
  port: number,
  nonce: string,
  token: string,
  proof: unknown,
): Promise<boolean> {
  return verify(secret, message('selfcut-pair', 'server', port, nonce, token), proof);
}

/** Whether `port` knows the page's token. */
export function provesToken(secret: Secret, port: number, nonce: string, proof: unknown): Promise<boolean> {
  return verify(secret, message('selfcut-prove', port, nonce), proof);
}

/** Anything at all may have been answered: what is not a proof proves nothing. */
async function verify({ key }: Secret, signed: BufferSource, proof: unknown): Promise<boolean> {
  if (typeof proof !== 'string' || !/^[\w-]{43}$/.test(proof)) return false;
  const bytes = Uint8Array.from(atob(proof.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  return crypto.subtle.verify(HMAC, key, bytes, signed);
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
