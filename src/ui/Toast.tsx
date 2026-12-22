import { useEffect } from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { useEnterMotion } from './motion';
import { CheckIcon, ExclamationTriangleIcon } from '@radix-ui/react-icons';
import { useStore } from '../store/store';

const DISMISS_MS = 5000;
/** A toast with a button is read, then decided on, then aimed at. */
const DISMISS_WITH_ACTION_MS = 8000;

export function Toast() {
  const error = useStore((s) => s.error);
  const notice = useStore((s) => s.notice);
  const action = useStore((s) => s.noticeAction);
  // One slot, two tones: raising either message clears the other in the store,
  // so at most one of the two is ever set.
  const message = error ?? notice;
  const isError = error !== null;
  // An action belongs to a notice only: an error offers nothing to undo.
  const noticeAction = isError ? null : action;

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => {
      const s = useStore.getState();
      if (isError) s.setError(null);
      else s.setNotice(null);
    }, noticeAction ? DISMISS_WITH_ACTION_MS : DISMISS_MS);
    return () => clearTimeout(timer);
  }, [message, isError, noticeAction]);

  const Icon = isError ? ExclamationTriangleIcon : CheckIcon;
  const toast = useEnterMotion({ y: 24, opacity: 0 });

  return (
    <AnimatePresence>
      {message && (
        <m.div
          {...toast}
          role={isError ? 'alert' : 'status'}
          aria-live={isError ? 'assertive' : 'polite'}
          className={`fixed bottom-4 left-1/2 z-50 flex max-w-[90vw] -translate-x-1/2 items-center gap-2 rounded-xl border px-4 py-2.5 text-sm shadow-xl ${
            isError
              ? 'border-red-900 bg-red-950 text-red-200'
              : 'border-hair-strong bg-zinc-900 text-zinc-200'
          }`}
          onClick={() => {
            const s = useStore.getState();
            if (isError) s.setError(null);
            else s.setNotice(null);
          }}
        >
          <Icon className={`h-4 w-4 flex-none ${isError ? 'text-red-400' : 'text-emerald-400'}`} />
          {/* Multi-file import failures arrive as several lines: show them all. */}
          <span className="min-w-0 whitespace-pre-line">{message}</span>
          {/* The toast's own button - the visible, tappable half of a choice the
              app made on the user's behalf. Placed inside the dismissable
              surface, so its click must not bubble into the dismiss handler. */}
          {noticeAction && (
            <button
              type="button"
              className="touch-hit ml-1 flex-none rounded-lg bg-zinc-800 px-2.5 py-1 text-xs font-semibold text-zinc-100 hover:bg-zinc-700 active:bg-zinc-600"
              onClick={(e) => {
                e.stopPropagation();
                noticeAction.run();
              }}
            >
              {noticeAction.label}
            </button>
          )}
        </m.div>
      )}
    </AnimatePresence>
  );
}
