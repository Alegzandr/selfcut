import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DesktopIcon, LinkBreak2Icon } from '@radix-ui/react-icons';
import { useCompanion } from '../../companion/store';
import { openPreferences } from '../preferencesTab';
import { Tooltip } from '../Tooltip';

/**
 * The Companion, in the menu bar, for those who have one.
 *
 * Shown while connected and after a connection dropped, never to announce that
 * the app is missing: an editor without it has nothing to report. Names the
 * agents at work when there are any, since that is the part worth a glance.
 */
export function CompanionIndicator() {
  const { t } = useTranslation();
  const phase = useCompanion((s) => s.phase);
  const agents = useCompanion((s) => s.agents);
  const shown = phase === 'connected' || phase === 'lost';
  const names = agents.map((a) => a.name).join(', ');

  // Only a change made while the editor is running is announced: a page that
  // opens already connected has nothing new to say.
  const [spoken, setSpoken] = useState('');
  useEffect(
    () =>
      useCompanion.subscribe((s, prev) => {
        if (s.phase === prev.phase) return;
        if (s.phase === 'lost' || (s.phase === 'connected' && prev.phase !== 'absent')) {
          setSpoken(t(`companion.phase.${s.phase}`));
        }
      }),
    [t],
  );

  const lost = phase === 'lost';
  const Icon = lost ? LinkBreak2Icon : DesktopIcon;
  return (
    <>
      <span role="status" className="sr-only">
        {spoken}
      </span>
      {shown && (
        <Tooltip label={t(`companion.phase.${phase}`)}>
          <button
            type="button"
            className="mr-1 flex max-w-56 items-center gap-1.5 rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
            aria-label={`${t(`companion.phase.${phase}`)}${names ? ` (${names})` : ''}`}
            onClick={() => openPreferences('companion')}
          >
            <Icon className={`h-3.5 w-3.5 flex-none ${lost ? 'text-amber-300' : 'text-emerald-400'}`} />
            <span className="truncate">{names || t('companion.name')}</span>
          </button>
        </Tooltip>
      )}
    </>
  );
}
