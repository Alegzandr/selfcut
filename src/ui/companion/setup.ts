import type { CompanionStatus } from '../../companion/protocol';

/** The commands the Companion panel hands out, as text to copy. */

export type Platform = CompanionStatus['platform'];

export const PLATFORMS: readonly { id: Platform; label: string }[] = [
  { id: 'windows', label: 'Windows' },
  { id: 'macos', label: 'macOS' },
  { id: 'linux', label: 'Linux' },
];

/** On Windows a download opened once installs itself. The name is CI's. */
export const WINDOWS_DOWNLOAD =
  'https://github.com/Alegzandr/selfcut/releases/latest/download/selfcut-companion-windows-x64.exe';

/**
 * Elsewhere a downloaded file is not one that opens: it has to be made
 * executable first, and macOS quarantines it. One line does all of it.
 */
export const SHELL_INSTALL = 'curl -fsSL https://selfcut.alegzandr.com/install.sh | sh';

/** A guess for the first tab shown: every platform stays one click away. */
export function guessPlatform(userAgent: string): Platform {
  if (/Windows/i.test(userAgent)) return 'windows';
  if (/Mac OS|Macintosh/i.test(userAgent)) return 'macos';
  return 'linux';
}

type Mcp = CompanionStatus['mcp'];

/** The block most MCP clients keep in their settings file. */
export function mcpJson({ command, args }: Mcp): string {
  return JSON.stringify({ mcpServers: { selfcut: { command, args } } }, null, 2);
}

/** The same, as the one command Claude Code takes. */
export function claudeMcpCommand({ command, args }: Mcp, platform: Platform): string {
  const words = [command, ...args].map((word) => quote(word, platform));
  return `claude mcp add --scope user selfcut -- ${words.join(' ')}`;
}

/**
 * Install paths carry spaces ("Application Support", a full name as a user
 * folder), and on Windows backslashes, which Git Bash would eat unquoted.
 */
function quote(word: string, platform: Platform): string {
  if (/^[\w@%+=:,./-]+$/.test(word)) return word;
  return platform === 'windows' ? `"${word}"` : `'${word.replaceAll("'", `'\\''`)}'`;
}
