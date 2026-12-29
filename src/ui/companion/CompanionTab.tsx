import { useEffect, useId, useState, type ReactNode } from 'react';
import type { ParseKeys } from 'i18next';
import { useTranslation } from 'react-i18next';
import { CheckIcon, CopyIcon, ExternalLinkIcon, UpdateIcon } from '@radix-ui/react-icons';
import type { AgentAccess } from '../../companion/protocol';
import {
  cancelConnect,
  connectCompanion,
  disconnectCompanion,
  forgetCompanion,
  refreshCompanion,
  setAgentAccess,
  useCompanion,
  type CompanionFailure,
} from '../../companion/store';
import { docHref } from '../docHref';
import { Row, Rows, ROW_BUTTON_CLASS } from '../preferenceRows';
import { NATIVE_NAMES } from './nativeFormats';
import {
  claudeMcpCommand,
  guessPlatform,
  mcpJson,
  PLATFORMS,
  SHELL_INSTALL,
  WINDOWS_DOWNLOAD,
  type Platform,
} from './setup';

/**
 * The Companion section of Preferences.
 *
 * Its first sentence says what the app adds, and that the editor is complete
 * without it. Everything after follows the connection: one button while there
 * is none, the way to install it when that button found nothing, and what it
 * offers once it is there.
 */
export function CompanionTab() {
  const { t, i18n } = useTranslation();
  const connected = useCompanion((s) => s.phase === 'connected' && s.status !== null);
  // The one step left is on another page of the guide then.
  const noFfmpeg = useCompanion((s) => s.status?.ffmpeg.available === false);
  return (
    <>
      <p className="text-xs leading-relaxed text-zinc-400">{t('companion.intro')}</p>
      <Connection />
      {connected ? <Connected /> : <Setup />}
      <p className="mt-4 text-2xs">
        <TextLink href={docHref(i18n.resolvedLanguage, noFfmpeg ? 'native-formats' : 'companion')}>{t('companion.guide')}</TextLink>
      </p>
    </>
  );
}

const FAILURES: Record<CompanionFailure, ParseKeys> = {
  notFound: 'companion.failure.notFound',
  notPaired: 'companion.failure.notPaired',
  browser: 'companion.failure.browser',
  error: 'companion.failure.error',
};

/** The state in words, and the one or two things that can be done about it. */
function Connection() {
  const { t } = useTranslation();
  const phase = useCompanion((s) => s.phase);
  const failure = useCompanion((s) => s.failure);
  const paired = useCompanion((s) => s.paired);
  const busy = phase === 'connecting' || phase === 'launching';

  const detail: ParseKeys | null =
    phase === 'launching'
      ? 'companion.launching.hint'
      : phase === 'blocked'
        ? 'companion.blocked'
        : phase === 'incompatible'
          ? 'companion.incompatible'
          : phase === 'lost'
            ? 'companion.lost.hint'
            : phase === 'absent' && failure
              ? FAILURES[failure]
              : null;

  return (
    <div className="mt-3 rounded-xl border border-hair-strong bg-zinc-950/40 p-3.5">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {/* Mounted for as long as the section is, so every change of state is
            announced from the same live region. */}
        <p role="status" className="flex min-w-0 items-center gap-2 text-xs font-medium text-zinc-100">
          {busy && <UpdateIcon aria-hidden className="h-3.5 w-3.5 flex-none animate-spin text-blue-400" />}
          {phase === 'connected' && <CheckIcon aria-hidden className="h-4 w-4 flex-none text-emerald-400" />}
          {t(`companion.phase.${phase}`)}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {busy ? (
            <button
              type="button"
              className={ROW_BUTTON_CLASS}
              // This button takes the place of Connect under the pointer: the
              // second half of a double click is not a change of mind.
              onClick={(e) => {
                if (e.detail < 2) void cancelConnect();
              }}
            >
              {t('companion.cancel')}
            </button>
          ) : phase === 'connected' ? (
            <button type="button" className={ROW_BUTTON_CLASS} onClick={() => void disconnectCompanion()}>
              {t('companion.disconnect')}
            </button>
          ) : (
            <button
              type="button"
              className="rounded-lg brand-quiet px-3 py-1.5 text-xs font-medium"
              onClick={() => void connectCompanion()}
            >
              {t(failure || phase === 'blocked' || phase === 'incompatible' ? 'companion.retry' : 'companion.connect')}
            </button>
          )}
          {/* The way to unpair is wanted most when connecting no longer works. */}
          {paired && !busy && (
            <button type="button" className={ROW_BUTTON_CLASS} onClick={() => void forgetCompanion()}>
              {t('companion.forget')}
            </button>
          )}
        </div>
      </div>
      <div aria-live="polite">
        {detail && <p className="mt-2 text-2xs leading-relaxed text-zinc-400">{t(detail)}</p>}
      </div>
    </div>
  );
}

/**
 * How to get the app. In view for someone who never connected one, which is why
 * they are here. Folded for a browser that did, until it is known to be missing.
 */
function Setup() {
  const { t } = useTranslation();
  const missing = useCompanion((s) => s.failure === 'notFound');
  const usable = useCompanion((s) => s.failure !== 'browser');
  const [platform, setPlatform] = useState<Platform>(() => guessPlatform(navigator.userAgent));
  const [open, setOpen] = useState(() => !useCompanion.getState().paired);
  if (!usable) return null;

  return (
    <Disclosure label={t('companion.install.title')} open={open || missing} onToggle={setOpen}>
      <Segmented
        label={t('companion.install.platform')}
        value={platform}
        options={PLATFORMS.map(({ id, label }) => ({ value: id, label }))}
        onChange={setPlatform}
      />
      <p className="mt-2.5 text-2xs leading-relaxed text-zinc-400">
        {t(platform === 'windows' ? 'companion.install.windows' : 'companion.install.shell')}
      </p>
      {platform === 'windows' ? (
        <a href={WINDOWS_DOWNLOAD} className={`mt-2 inline-flex ${ROW_BUTTON_CLASS}`}>
          {t('companion.install.download')}
        </a>
      ) : (
        <Snippet text={SHELL_INSTALL} label={t('companion.install.command')} />
      )}
      <p className="mt-2.5 text-2xs leading-relaxed text-zinc-400">{t('companion.install.after')}</p>
    </Disclosure>
  );
}

const ACCESS: readonly { value: AgentAccess; labelKey: ParseKeys; hintKey: ParseKeys }[] = [
  { value: 'edit', labelKey: 'companion.access.edit', hintKey: 'companion.access.edit.hint' },
  { value: 'view', labelKey: 'companion.access.view', hintKey: 'companion.access.view.hint' },
  { value: 'off', labelKey: 'companion.access.off', hintKey: 'companion.access.off.hint' },
];

function Connected() {
  const { t } = useTranslation();
  const status = useCompanion((s) => s.status);
  const agents = useCompanion((s) => s.agents);
  const access = useCompanion((s) => s.access);
  const [setupOpen, setSetupOpen] = useState(false);

  // ffmpeg installed since, a folder moved: the section shows the present.
  useEffect(() => {
    void refreshCompanion();
  }, []);

  if (!status) return null;
  const { ffmpeg, formats, folders, version, platform, mcp } = status;

  return (
    <>
      <p className="mt-3 text-2xs leading-relaxed text-zinc-400">{t('companion.along')}</p>
      <Rows>
        <Row label={t('companion.version')}>
          <Value>{version}</Value>
        </Row>
        <Row label={t('companion.formats')}>
          <Value>
            {ffmpeg.available && formats.length > 0
              ? formats.map((f) => NATIVE_NAMES[f.id]).join(', ')
              : t(ffmpeg.available ? 'companion.formats.none' : 'companion.formats.noFfmpeg')}
          </Value>
        </Row>
        <Row label={t('companion.renders')}>
          <Value>
            <span className="break-all">{folders.renders}</span>
          </Value>
        </Row>
      </Rows>

      <h3 className="mt-4 text-xs font-semibold text-zinc-100">{t('companion.agents')}</h3>
      <div className="mt-2.5">
        <Segmented
          label={t('companion.access')}
          value={access}
          options={ACCESS.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))}
          onChange={(value) => void setAgentAccess(value)}
        />
        <p aria-live="polite" className="mt-2 text-2xs leading-relaxed text-zinc-400">
          {t(ACCESS.find((a) => a.value === access)!.hintKey)}
        </p>
        <p className="mt-1.5 text-2xs leading-relaxed text-zinc-400">{t('companion.agents.privacy')}</p>
        <p role="status" className="mt-2.5 text-xs text-zinc-300">
          {agents.length > 0
            ? t('companion.agents.connected', { names: agents.map((a) => a.name).join(', ') })
            : t('companion.agents.none')}
        </p>
      </div>

      <Disclosure label={t('companion.mcp.title')} open={setupOpen} onToggle={setSetupOpen}>
        <p className="text-2xs leading-relaxed text-zinc-400">{t('companion.mcp.claude')}</p>
        <Snippet text={claudeMcpCommand(mcp, platform)} label={t('companion.mcp.claude.label')} />
        <p className="mt-3 text-2xs leading-relaxed text-zinc-400">{t('companion.mcp.json')}</p>
        <Snippet text={mcpJson(mcp)} label={t('companion.mcp.json.label')} />
      </Disclosure>
    </>
  );
}

const Value = ({ children }: { children: ReactNode }) => (
  <span className="min-w-0 max-w-72 select-text text-right text-xs leading-relaxed text-zinc-200">{children}</span>
);

function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 rounded text-zinc-300 underline decoration-zinc-600 underline-offset-2 hover:text-zinc-100"
    >
      {children}
      <ExternalLinkIcon aria-hidden className="h-3 w-3" />
    </a>
  );
}

function Disclosure({
  label,
  open,
  onToggle,
  children,
}: {
  label: string;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="mt-4 border-t border-hair pt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onToggle(!open)}
        className="rounded text-xs font-medium text-zinc-300 hover:text-zinc-100"
      >
        <span aria-hidden className={`mr-1.5 inline-block text-zinc-500 transition-transform ${open ? 'rotate-90' : ''}`}>
          ›
        </span>
        {label}
      </button>
      <div id={id} hidden={!open} className="mt-2.5">
        {children}
      </div>
    </div>
  );
}

/** One choice out of a few, as native radios: arrow keys and names come with them. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs text-zinc-300">{label}</legend>
      <div className="flex gap-1">
        {options.map((option) => (
          <label
            key={option.value}
            className={`flex-1 cursor-pointer rounded-lg px-2 py-1.5 text-center text-xs has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand-400 ${
              value === option.value ? 'brand-on font-medium' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700/60'
            }`}
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const COPIED_MS = 2_000;

/** A command to paste somewhere else, with the button that copies it. */
function Snippet({ text, label }: { text: string; label: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <div className="mt-1.5 flex items-start gap-2 rounded-lg border border-hair bg-zinc-950 py-1.5 pl-2.5 pr-1.5">
      {/* Focusable: it scrolls sideways, and the keyboard has to reach that. */}
      <pre
        tabIndex={0}
        aria-label={label}
        className="min-w-0 flex-1 select-text overflow-x-auto py-1 font-mono text-2xs leading-relaxed text-zinc-200"
      >
        {text}
      </pre>
      <button
        type="button"
        aria-label={t('companion.copy.label', { what: label })}
        className="flex flex-none items-center gap-1 rounded-md px-2 py-1 text-2xs text-zinc-300 hover:bg-zinc-800"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            // Refused: the text is selectable, and saying "copied" would be a lie.
            () => undefined,
          )
        }
      >
        {copied ? <CheckIcon aria-hidden className="h-3 w-3 text-emerald-400" /> : <CopyIcon aria-hidden className="h-3 w-3" />}
        <span aria-live="polite">{t(copied ? 'companion.copied' : 'companion.copy')}</span>
      </button>
    </div>
  );
}
