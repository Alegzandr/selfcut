import { useRef } from 'react';
import type { ParseKeys } from 'i18next';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, m } from 'framer-motion';
import { useEnterMotion } from './motion';
import { Cross2Icon } from '@radix-ui/react-icons';
import { useStore } from '../store/store';
import { Kbd } from './Kbd';
import { SHORTCUT_GROUPS, SKIP_SECONDS, keyAtoms } from './shortcutGroups';
import { Tooltip } from './Tooltip';
import { useModalDialog } from './useModalDialog';

/** One `keys` template, as keycaps and the words between them. */
function ShortcutKeys({ template }: { template: string }) {
  const { t } = useTranslation();
  return keyAtoms(template).map(({ kind, label, token }, i) => {
    const text = token ? t(`shortcuts.key.${token}` as ParseKeys) : label;
    return kind === 'word' ? (
      <span key={i} className="text-zinc-400">
        {text}
      </span>
    ) : (
      <Kbd key={i} strong>
        {text}
      </Kbd>
    );
  });
}

/**
 * The shortcut reference, toggled with `?`.
 *
 * Escape is deliberately *not* handled here: `useEditorHotkeys` owns this
 * panel's dismissal so that `?` and Escape both reach the same switch. Every
 * other key is swallowed there while the panel is open.
 */
export function ShortcutsHelp() {
  const { t } = useTranslation();
  const dialog = useEnterMotion({ y: 8, scale: 0.96 });
  const open = useStore((s) => s.shortcutsOpen);
  const { setShortcutsOpen } = useStore.getState();
  const panelRef = useRef<HTMLDivElement>(null);

  // Move focus into the panel and hand it back on close, and keep Tab inside.
  // Without this the caret stays on whatever opened the dialog, so a screen
  // reader keeps reading the editor behind the overlay and Page Down scrolls
  // the timeline rather than the 62 rows the user just asked to see. No
  // Escape handler: see above.
  useModalDialog(open, panelRef, { initialFocus: panelRef });

  return (
    <AnimatePresence>
      {open && (
        <m.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setShortcutsOpen(false)}
        >
          <m.div
            ref={panelRef}
            {...dialog}
            // Explicit ease-out rather than the default spring: a reference
            // sheet should arrive and settle, not overshoot.
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortcuts-title"
            tabIndex={-1}
            className="flex max-h-[85dvh] w-full max-w-4xl flex-col xl:max-w-6xl overflow-hidden sheet outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Outside the scroller: with nine groups to page through, the way
                out must not scroll away with them. */}
            <div className="flex flex-none items-center justify-between border-b border-hair px-5 py-3">
              <h2 id="shortcuts-title" className="title-display text-sm text-zinc-50">
                {t('shortcuts.title')}
              </h2>
              <Tooltip label={t('shortcuts.close')} shortcut="Esc">
                <button
                  className="touch-hit rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 active:bg-zinc-700/70"
                  onClick={() => setShortcutsOpen(false)}
                >
                  <Cross2Icon className="h-4 w-4" />
                </button>
              </Tooltip>
            </div>

            {/* `pb-0`: the last group's own bottom margin is the padding. Doubling them
                put the sheet 4px over the fold and raised a scrollbar for nothing. */}
            <div className="overflow-y-auto px-5 pt-4 pb-0">
              {/* Multi-column rather than a grid: the browser balances the nine
                  groups by height, where a grid would leave a four-row group
                  padding out the space next to a ten-row one. */}
              <div className="gap-x-8 sm:columns-2 xl:columns-3">
                {SHORTCUT_GROUPS.map((g) => (
                  <section key={g.title} className="mb-4 break-inside-avoid">
                    <h3 className="mb-2 border-b border-hair pb-1.5 text-2xs font-semibold uppercase tracking-wide text-zinc-400">
                      {t(g.title)}
                    </h3>
                    <dl className="space-y-1">
                      {g.rows.map(([keys, desc]) => (
                        <div
                          key={desc}
                          className="grid grid-cols-[10rem_minmax(0,1fr)] items-start gap-x-3 text-xs"
                        >
                          <dt className="flex flex-wrap items-center gap-1">
                            <ShortcutKeys template={keys} />
                          </dt>
                          {/* The skip row is the one description carrying
                              numbers, and they are constants rather than
                              prose: interpolate them for every row, the rest
                              simply have no placeholder to fill. */}
                          <dd className="leading-5 text-zinc-300">
                            {t(desc, SKIP_SECONDS)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                ))}
              </div>
            </div>
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
