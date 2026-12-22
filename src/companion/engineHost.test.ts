import { beforeAll, describe, expect, it } from 'vitest';

let parseLaunch: typeof import('./engineHost').parseLaunch;
beforeAll(async () => {
  const g = globalThis as { document?: unknown };
  g.document ??= { documentElement: {} };
  ({ parseLaunch } = await import('./engineHost'));
});

const OWN = 'http://127.0.0.1:47811';
const DEV = 'http://localhost:5173';

describe('parseLaunch', () => {
  it('talks to the origin that served the page', () => {
    expect(parseLaunch('#engine=abc_-9', OWN)).toEqual({ ticket: 'abc_-9', baseUrl: OWN });
  });

  it('talks to the Companion named by a dev launch, and keeps it out of the ticket', () => {
    expect(parseLaunch('#engine=abc&companion=http://127.0.0.1:5000', DEV)).toEqual({
      ticket: 'abc',
      baseUrl: 'http://127.0.0.1:5000',
    });
  });

  it.each([
    'https://127.0.0.1:5000',
    'http://127.0.0.1',
    'http://127.0.0.1:5000/',
    'http://127.0.0.1:5000@evil.example',
    'http://127.0.0.1.evil.example:5000',
    'http://localhost:5000',
    'http://evil.example:80',
    '',
  ])('refuses %j', (companion) => {
    expect(() => parseLaunch(`#engine=abc&companion=${companion}`, DEV)).toThrow('Not the address');
  });

  it('refuses to start without a ticket', () => {
    expect(() => parseLaunch('#engine=', OWN)).toThrow('without a ticket');
  });
});
