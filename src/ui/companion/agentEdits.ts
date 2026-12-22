import type { AgentEdit } from '../../companion/client';
import { t } from '../../i18n';
import { useStore } from '../../store/store';

/**
 * Say what an agent just did to the project, with the way back.
 *
 * An agent works in bursts: ten edits in three seconds is one intention, and
 * ten toasts would each push the last one's Undo off the screen. So edits that
 * follow one another are counted into one message, and its button takes the
 * whole burst back.
 *
 * What makes that safe is checking the history rather than the clock. An edit
 * joins the burst only when the undo step it left starts from exactly the
 * project the burst had reached, and the offer is withdrawn as soon as anything
 * else touches the project: this button must never undo the user's own work.
 */

interface Burst {
  agentId: string;
  /** Undo steps the burst is made of. */
  steps: number;
  /** The project as the burst left it. */
  project: unknown;
  message: string;
}

let burst: Burst | null = null;
let watching: (() => void) | null = null;

/** Between an edit landing in the store and its report arriving here. */
const REPORT_GRACE_MS = 250;

export function showAgentEdit({ agent, summary }: Pick<AgentEdit, 'agent' | 'summary'>): void {
  const s = useStore.getState();
  const last = s.past.at(-1)?.project;
  // Agents can undo and redo as well. An undo left no step of its own (an edit
  // would have cleared the redo stack), so what a button here would take back
  // is whatever came before, quite possibly the user's own work. Said, then,
  // but not offered.
  if (last === undefined || s.future.length > 0) {
    forget();
    s.setNotice(t('companion.agentEdit', { agent: agent.name, summary }));
    return;
  }

  // The toast is still up, nobody else edited, and the new step continues it.
  const joins = burst?.agentId === agent.id && s.notice === burst.message && last === burst.project;
  const steps = joins ? burst!.steps + 1 : 1;
  const message =
    steps === 1
      ? t('companion.agentEdit', { agent: agent.name, summary })
      : t('companion.agentEdits', { agent: agent.name, count: steps });
  burst = { agentId: agent.id, steps, project: s.project, message };

  const mine = burst;
  s.setNotice(message, { label: t('companion.undo'), run: () => undoBurst(mine) });
  watch();
}

function undoBurst(mine: Burst): void {
  forget();
  const { undo, setNotice } = useStore.getState();
  if (useStore.getState().project === mine.project) {
    for (let i = 0; i < mine.steps; i++) undo();
  }
  setNotice(null);
}

/** Withdraw the offer once the project has moved on without the agent. */
function watch(): void {
  watching ??= useStore.subscribe((s, prev) => {
    if (!burst) return;
    // Dismissed, timed out or replaced: nothing left to withdraw.
    if (s.notice !== burst.message) return forget();
    if (s.project === prev.project || s.project === burst.project) return;
    const mine = burst;
    setTimeout(() => {
      if (burst !== mine || useStore.getState().project === mine.project) return;
      const { notice, setNotice } = useStore.getState();
      forget();
      if (notice === mine.message) setNotice(null);
    }, REPORT_GRACE_MS);
  });
}

function forget(): void {
  burst = null;
  watching?.();
  watching = null;
}
