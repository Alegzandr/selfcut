import { describe, expect, it } from 'vitest';
import vectors from '../../companion/schema/proofs.json';
import { pairingProof, provesPairing, provesToken, randomToken, secretOf } from './proof';

/** The same file the native side is tested against: neither can drift alone. */
describe.each(vectors)('the proofs shared with the Companion, on port $port', (v) => {
  it('are the ones it computes', async () => {
    const secret = await secretOf(v.secret);
    expect(secret.id).toBe(v.id);
    expect(await pairingProof(secret, v.port, v.nonce)).toBe(v.pairClient);
    expect(await provesPairing(secret, v.port, v.nonce, v.token, v.pairServer)).toBe(true);
    expect(await provesToken(secret, v.port, v.nonce, v.prove)).toBe(true);
  });

  it('are worth nothing anywhere else', async () => {
    const secret = await secretOf(v.secret);
    const { port, nonce, token, pairServer, prove } = v;
    expect(await provesToken(secret, port + 1, nonce, prove)).toBe(false);
    expect(await provesToken(secret, port, token, prove)).toBe(false);
    expect(await provesToken(await secretOf(token), port, nonce, prove)).toBe(false);
    expect(await provesPairing(secret, port + 1, nonce, token, pairServer)).toBe(false);
    expect(await provesPairing(secret, port, nonce, nonce, pairServer)).toBe(false);
    // One side's proof sent back to it, or that of another exchange.
    expect(await provesPairing(secret, port, nonce, token, v.pairClient)).toBe(false);
    expect(await provesToken(secret, port, nonce, pairServer)).toBe(false);
  });
});

it('takes whatever was answered for a proof, and refuses it', async () => {
  const secret = await secretOf(randomToken());
  for (const answer of [undefined, null, 7, '', 'é', '='.repeat(43), 'A'.repeat(43), 'A'.repeat(4_000), {}]) {
    expect(await provesToken(secret, 47811, randomToken(), answer)).toBe(false);
  }
});
