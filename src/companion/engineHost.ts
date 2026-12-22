import i18n from '../i18n';
import { APP_VERSION } from '../app/config';
import { warmMediabunny } from '../media/mediabunnyModule';
import { connectionTo } from './connection';
import { openSession } from './session';

/**
 * The editor without an editor: the store, the compositor and the exporter, on a
 * page the Companion opened for itself, holding the projects agents work on when
 * no tab does.
 *
 * Nothing is kept here. The Companion writes the project to its file after every
 * change, so this page can be closed at any moment and opened again on the file.
 */
export async function startEngine(): Promise<void> {
  const { hash } = location;
  // Worth nothing once used, and no reason to leave it in the address bar.
  history.replaceState(null, '', location.pathname);
  document.title = 'SelfCut engine';
  // What this page says is read by agents and by the Companion's log.
  void i18n.changeLanguage('en');
  warmMediabunny();

  const { ticket, baseUrl } = parseLaunch(hash, location.origin);
  const response = await fetch(`${baseUrl}/v1/engine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket }),
  });
  if (!response.ok) throw new Error(`The Companion refused the engine: ${response.status}`);
  const { token } = (await response.json()) as { token: string };
  await openSession({
    connection: connectionTo(baseUrl, token),
    role: 'engine',
    access: 'edit',
    appVersion: APP_VERSION,
    onAgents: () => {},
    onAgentEdit: () => {},
    // Without a Companion there is nobody left to work for.
    onClose: () => window.close(),
  });
}

/**
 * What the Companion wrote in the address: `#engine=<ticket>`, and its own
 * address after it when the page is served by a dev server instead of by itself.
 * Anything but a port of this computer is refused rather than corrected, since
 * whoever answers there gets to drive the page.
 */
export function parseLaunch(hash: string, origin: string): { ticket: string; baseUrl: string } {
  const params = new URLSearchParams(hash.slice(1));
  const ticket = params.get('engine');
  if (!ticket) throw new Error('The engine was opened without a ticket.');
  const companion = params.get('companion');
  if (companion !== null && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(companion)) {
    throw new Error(`Not the address of a Companion: ${companion}`);
  }
  return { ticket, baseUrl: companion ?? origin };
}
