import { describe, expect, it } from 'vitest';
import { claudeMcpCommand, guessPlatform, mcpJson } from './setup';

describe('agent setup snippets', () => {
  it('quotes what a shell would split', () => {
    expect(
      claudeMcpCommand({ command: '/Users/Jo Doe/Library/Application Support/selfcut', args: ['mcp'] }, 'macos'),
    ).toBe("claude mcp add --scope user selfcut -- '/Users/Jo Doe/Library/Application Support/selfcut' mcp");
    expect(claudeMcpCommand({ command: "/home/o'neil/selfcut", args: ['mcp'] }, 'linux')).toContain(
      "'/home/o'\\''neil/selfcut' mcp",
    );
    expect(claudeMcpCommand({ command: 'C:\\Apps\\selfcut.exe', args: ['mcp'] }, 'windows')).toContain(
      '"C:\\Apps\\selfcut.exe" mcp',
    );
    expect(claudeMcpCommand({ command: '/opt/selfcut', args: ['mcp'] }, 'linux')).toContain('-- /opt/selfcut mcp');
  });

  it('writes a configuration that parses back, backslashes included', () => {
    const mcp = { command: 'C:\\Apps\\selfcut.exe', args: ['mcp'] };
    expect(JSON.parse(mcpJson(mcp))).toEqual({ mcpServers: { selfcut: mcp } });
  });

  it('guesses the platform', () => {
    expect(guessPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows');
    expect(guessPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('macos');
    expect(guessPlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
  });
});
