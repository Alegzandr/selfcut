import { describe, expect, it } from 'vitest';
import { clipFileName, clipProjectName, isReceiveHash, parseReceiveHash } from './link';

const TICKET = 'AZaz09_-'.repeat(5) + 'abc';

describe('parseReceiveHash', () => {
  it('reads the three ports Rollback may be on', () => {
    for (const port of [47821, 47822, 47823]) {
      expect(parseReceiveHash(`#receive=${port}.${TICKET}`)).toEqual({ port, ticket: TICKET });
    }
  });

  it('refuses everything else', () => {
    for (const hash of [
      '',
      '#companion',
      '#receive=',
      `#receive=47820.${TICKET}`,
      `#receive=47811.${TICKET}`,
      `#receive=80.${TICKET}`,
      `#receive=047821.${TICKET}`,
      `#receive=47821.${TICKET.slice(1)}`,
      `#receive=47821.${TICKET}a`,
      `#receive=47821.${TICKET}\n`,
      `#receive=47821.${TICKET.slice(1)}=`,
      `#receive=47821.${TICKET.slice(1)}+`,
      `#receive=47821@evil.example.${TICKET}`,
      `#receive=evil.example:47821.${TICKET}`,
      `#receive=47821.${TICKET}&port=1`,
      `#receive=47821.${TICKET}/../x`,
      `#x#receive=47821.${TICKET}`,
    ]) {
      expect(parseReceiveHash(hash), hash).toBeNull();
    }
  });

  it('still knows a malformed link for one, so that it leaves the address', () => {
    expect(isReceiveHash('#receive=nonsense')).toBe(true);
    expect(isReceiveHash('#companion')).toBe(false);
  });
});

describe('clipFileName', () => {
  it('decodes the name', () => {
    expect(clipFileName(encodeURIComponent('Élimination x3 (100%).mp4'))).toBe('Élimination x3 (100%).mp4');
  });

  it('keeps no path, no control character and no change of direction', () => {
    expect(clipFileName(encodeURIComponent('..\\..\\Windows\\a.mp4'))).toBe('a.mp4');
    expect(clipFileName(encodeURIComponent('/etc/passwd'))).toBe('passwd.mp4');
    expect(clipFileName(encodeURIComponent('a\u0000\n\u202Eb\u2028.mp4'))).toBe('ab.mp4');
  });

  it('is always a video, whatever it claims to be', () => {
    expect(clipFileName('clip.srt')).toBe('clip.srt.mp4');
    expect(clipFileName('Clip.MP4')).toBe('Clip.mp4');
  });

  it('has something to show for a name that is missing, broken or empty', () => {
    for (const header of [null, '', '%E0%A4%A', '%20.mp4', '.mp4']) {
      expect(clipFileName(header)).toBe('Rollback.mp4');
    }
  });

  it('is of a bounded length, and never cuts a character in two', () => {
    const name = clipFileName(encodeURIComponent('🎮'.repeat(500)));
    expect(name).toBe(`${'🎮'.repeat(120)}.mp4`);
  });

  it('names the project after the file, without its extension', () => {
    expect(clipProjectName('My clip.v2.mp4')).toBe('My clip.v2');
  });
});
