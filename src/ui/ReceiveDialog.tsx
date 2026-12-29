import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, m } from 'framer-motion';
import { formatBytes } from '../lib/bytes';
import { dismissReceive, useReceive, type ReceiveState } from '../receive/receive';
import { useEnterMotion } from './motion';
import { useModalDialog } from './useModalDialog';

const QUIET = 'touch-hit rounded-lg px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800';
const MAIN = 'touch-hit rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-900 hover:bg-white';

/**
 * A clip on its way from Rollback: why the browser is about to ask something,
 * how far the transfer is, or what went wrong and what to do about it.
 *
 * A click outside does nothing, unlike the other dialogs: a transfer of a
 * gigabyte should not be lost to one. Escape and the button both cancel it.
 */
export function ReceiveDialog() {
  const { t } = useTranslation();
  const dialog = useEnterMotion({ y: 8, scale: 0.96 });
  const state = useReceive((s) => s.state);
  const open = state.phase !== 'idle';
  const panelRef = useRef<HTMLDivElement>(null);
  // The panel itself takes focus: its buttons change along the way, and one
  // that disappears would drop the focus behind the overlay.
  useModalDialog(open, panelRef, { onEscape: dismissReceive, initialFocus: panelRef });

  const title =
    state.phase === 'explain'
      ? t('receive.explain.title')
      : state.phase === 'failed'
        ? t('receive.failed.title')
        : t('receive.receiving.title');

  return (
    <AnimatePresence>
      {open && (
        <m.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
        >
          <m.div
            ref={panelRef}
            {...dialog}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            tabIndex={-1}
            className="w-full max-w-sm sheet p-5 outline-none"
          >
            <h2 className="title-display text-sm text-zinc-50">{title}</h2>
            <Body state={state} />
            <div className="mt-5 flex justify-end gap-2">
              {state.phase !== 'opening' && (
                <button className={QUIET} onClick={dismissReceive}>
                  {state.phase === 'failed' ? t('receive.close') : t('receive.cancel')}
                </button>
              )}
              {state.phase === 'explain' && (
                <button className={MAIN} onClick={state.proceed}>
                  {t('confirm.continue')}
                </button>
              )}
              {state.phase === 'failed' && state.retry && (
                <button className={MAIN} onClick={state.retry}>
                  {t('receive.retry')}
                </button>
              )}
            </div>
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}

function Body({ state }: { state: ReceiveState }) {
  const { t } = useTranslation();
  const text = 'mt-2 text-xs leading-relaxed text-zinc-400';
  if (state.phase === 'explain') return <p className={text}>{t('receive.explain')}</p>;
  if (state.phase === 'failed') {
    return (
      <p role="alert" className={text}>
        {state.failure === 'noSpace' && state.room
          ? t('receive.failed.noSpace.sizes', {
              needed: formatBytes(state.room.needed),
              available: formatBytes(state.room.available),
            })
          : (state.message ?? t(`receive.failed.${state.failure}`))}
      </p>
    );
  }
  if (state.phase === 'idle') return null;

  const percent = state.phase === 'receiving' ? Math.floor((state.received / state.total) * 100) : null;
  return (
    <>
      {state.phase !== 'connecting' && (
        <p className="mt-2 truncate text-xs text-zinc-200" title={state.name}>
          {state.name}
        </p>
      )}
      <div
        className="mt-3 h-1 w-full overflow-hidden rounded-full bg-zinc-800"
        role="progressbar"
        aria-label={t('receive.receiving.title')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <div
          className={`h-full rounded-full ${percent === null ? 'w-full bg-blue-500/40' : 'bg-blue-400'}`}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
      <p className="mt-2 text-xs tabular-nums text-zinc-400">
        {state.phase === 'receiving'
          ? `${percent} % · ${t('receive.progress', {
              received: formatBytes(state.received),
              total: formatBytes(state.total),
            })}`
          : t(state.phase === 'opening' ? 'receive.opening' : 'receive.connecting')}
      </p>
    </>
  );
}
