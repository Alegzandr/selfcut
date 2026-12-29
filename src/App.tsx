import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, m } from "framer-motion";
import { useEnterMotion } from "./ui/motion";
import {
  Cross2Icon,
  DownloadIcon,
  LightningBoltIcon,
  LinkBreak1Icon,
  LockClosedIcon,
  UploadIcon,
} from "@radix-ui/react-icons";
import { useStore } from "./store/store";
import { initPersistence } from "./lib/persistence";
import { startCompanion, useCompanion } from "./companion/store";
import { saveProjectFile, unbindProjectFile } from "./lib/projectFile";
import { HEALTHY, getSaveHealth, subscribeSaveHealth } from "./lib/saveHealth";
import { filesFromDrop, openFolderPicker, openMediaPicker } from "./ui/mediaPicker";
import { grantStorageFolderAccess } from "./ui/storageFolderActions";
import { allowLinkedAccess, grantLinkedFolder } from "./ui/linkedFileActions";
import { getLockedLinks, subscribeLockedLinks } from "./lib/linkedFiles";
import { useStorageFolder } from "./ui/StorageLocation";
import { MenuBar } from "./ui/MenuBar";
import { TopBar } from "./ui/TopBar";
import { Transport } from "./ui/Transport";
import { Toast } from "./ui/Toast";
import { UnsupportedScreen, isSupported } from "./ui/UnsupportedScreen";
import { PreviewCanvas } from "./preview/PreviewCanvas";
import { PreviewToolbar } from "./preview/PreviewToolbar";
import { Scopes } from "./preview/ScopesPanel";
import { ScopesMenu } from "./preview/ScopesMenu";
import { Timeline } from "./timeline/Timeline";
import { Inspector } from "./inspector/Inspector";
import { ExportSheet } from "./export/ExportSheet";
import { useImport } from "./ui/useImport";
import { MediaLibrary } from "./ui/MediaLibrary";
import { MobileBottomBar } from "./ui/MobileBottomBar";
import { ShortcutsHelp } from "./ui/ShortcutsHelp";
import { Preferences } from "./ui/Preferences";
import { followPreferencesLink } from "./ui/preferencesTab";
import { About } from "./ui/About";
import { followReceiveLink } from "./receive/receive";
import { ReceiveDialog } from "./ui/ReceiveDialog";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { ProjectLibrary } from "./ui/ProjectLibrary";
import { confirmDiscardProject } from "./ui/projectActions";
import { ContextMenu } from "./ui/menu/ContextMenu";
import { A11yAnnouncer } from "./ui/A11yAnnouncer";
import { useEditorHotkeys } from "./ui/useEditorHotkeys";
import { useFileDragOverlay } from "./ui/useFileDragOverlay";
import { useIsCoarsePointer } from "./lib/device";
import { TrackSettingsSheet } from "./timeline/TrackSettingsSheet";
import { isSoftwareRendering } from "./lib/gpu";
import { PerfOverlay } from "./perf/PerfOverlay";

const PREVIEW_FRAC_KEY = "selfcut.previewFrac";
const DEFAULT_PREVIEW_FRAC = 0.42;

/** Draggable horizontal divider: resize the preview/timeline split (desktop). */
function SplitHandle({ onFrac }: { onFrac: (frac: number, commit: boolean) => void }) {
  const { t } = useTranslation();
  // Top edge of the preview row, read once per drag: what sits above it (menu
  // bar, top bar, any banner) is not a constant, and a guessed offset parks the
  // divider that far from the pointer.
  const rowTop = useRef<number | null>(null);
  const fracAt = (clientY: number) => (clientY - (rowTop.current ?? 0)) / window.innerHeight;
  return (
    <div
      className="group relative z-10 -my-1 h-2 flex-none cursor-row-resize touch-none"
      title={t("app.split.handle")}
      onPointerDown={(e) => {
        const row = e.currentTarget.previousElementSibling;
        rowTop.current = row ? row.getBoundingClientRect().top : 0;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (rowTop.current === null) return;
        onFrac(fracAt(e.clientY), false);
      }}
      onPointerUp={(e) => {
        if (rowTop.current === null) return;
        onFrac(fracAt(e.clientY), true);
        rowTop.current = null;
      }}
      onPointerCancel={() => (rowTop.current = null)}
      onDoubleClick={() => onFrac(DEFAULT_PREVIEW_FRAC, true)}
    >
      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-zinc-800 transition-colors group-hover:h-1 group-hover:bg-brand-500/60" />
    </div>
  );
}

/** localStorage that cannot throw: private modes and a full quota both do. */
function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* the preference just will not persist */
  }
}

export default function App() {
  const { t } = useTranslation();
  const [supported] = useState(isSupported);
  const importFiles = useImport();
  const dragging = useFileDragOverlay();
  // While the timeline is showing where the files would land, the full-screen
  // overlay would only bury that preview under a wash of blue.
  const droppingOnTimeline = useStore((s) => s.dropPreview !== null);
  const coarse = useIsCoarsePointer();
  const [previewFrac, setPreviewFrac] = useState(() => {
    const stored = Number(readPref(PREVIEW_FRAC_KEY));
    return stored >= 0.2 && stored <= 0.65 ? stored : DEFAULT_PREVIEW_FRAC;
  });
  // Stored once the drag ends, not on every pointermove: a synchronous storage
  // write per move is work on the one thread the drag needs free.
  const applyPreviewFrac = (frac: number, commit: boolean) => {
    const clamped = Math.min(0.65, Math.max(0.2, frac));
    setPreviewFrac(clamped);
    if (commit) writePref(PREVIEW_FRAC_KEY, String(clamped));
  };

  useEditorHotkeys();

  // Restore the last session from IndexedDB and keep it saved from then on.
  useEffect(() => {
    void initPersistence();
  }, []);

  // A browser already paired with the Local Companion picks it up again; every
  // other one reads a localStorage key and does nothing. Never on touch: it is
  // an app for the computer the editor runs on.
  useEffect(() => {
    if (!coarse) startCompanion();
  }, [coarse]);

  useEffect(followPreferencesLink, []);
  // A clip sent by Rollback, when that is what opened this page.
  useEffect(() => followReceiveLink(supported ? importFiles : null), [supported, importFiles]);

  // The editor ships its own right-click menu, so the native one is suppressed
  // everywhere except text fields, where copy/paste/spellcheck stays useful.
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);

  if (!supported) return <UnsupportedScreen />;

  return (
    <div
      className="flex h-dvh flex-col overflow-hidden bg-zinc-950 text-zinc-100"
      onDragOver={(e) => {
        // Accepting the drag everywhere is what keeps the browser from taking
        // the file over and navigating away from the editor. The overlay's own
        // state is tracked on the window, by `useFileDragOverlay`.
        e.preventDefault();
      }}
      onDrop={(e) => {
        // The timeline claims the file drops that land on it - it places them
        // at the exact spot they were let go. A prevented default is how it
        // says so; the event still reaches here, so the files are not imported
        // twice.
        if (e.isDefaultPrevented()) return;
        e.preventDefault();
        if (e.dataTransfer.files.length) {
          // Called here, synchronously: the handles of dropped files can only
          // be asked for while the event is being dispatched.
          void filesFromDrop(e.dataTransfer).then((files) => importFiles(files));
        }
      }}
    >
      {!coarse && <MenuBar />}
      <TopBar />
      <SoftwareRenderingBanner />
      <SaveFailureBanner />
      <StorageFolderBanner />
      <LinkedAccessBanner />
      <DisconnectedBanner />
      <div
        className="flex flex-none border-b border-hair"
        style={{ height: coarse ? "34dvh" : `${previewFrac * 100}dvh` }}
      >
        <MediaLibrary />
        <div className="relative min-w-0 flex-1">
          <PreviewCanvas />
          <PreviewToolbar />
          <ImportingBadge />
          <Scopes />
          <ScopesMenu />
          <PerfOverlay />
        </div>
        {!coarse && <Inspector />}
      </div>
      {!coarse && <SplitHandle onFrac={applyPreviewFrac} />}
      <Transport />
      <Timeline />
      {coarse && <MobileBottomBar />}

      {coarse && <Inspector />}
      <ExportSheet />
      <ShortcutsHelp />
      <Preferences />
      <About />
      <ProjectLibrary />
      <ReceiveDialog />
      <ConfirmDialog />
      <TrackSettingsSheet />
      {/* Mounted on touch too: the track header's "…" button opens this same
          menu, and while it was desktop-only that button did nothing - track
          hide, expand, lock and per-track captions were unreachable on a
          phone. Nothing opens it by itself on touch (long-press keeps the
          native menu), so mounting it costs a null render. */}
      <ContextMenu />
      <Toast />
      <A11yAnnouncer />

      <AnimatePresence>
        {dragging && !droppingOnTimeline && (
          <m.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 border-4 border-dashed border-brand-500 bg-brand-500/10 backdrop-blur-sm"
          >
            <UploadIcon className="h-12 w-12 text-blue-400" />
            <p className="text-sm font-medium text-blue-200">
              {t("app.drop.title")}
            </p>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}

const GPU_WARNING_KEY = "selfcut.gpuWarningDismissed";

/**
 * Performance warning: shown when the browser is compositing in software.
 * Everything still works, so the banner is advisory and dismissible for good -
 * the user has to change a browser setting to fix it, and nagging every launch
 * would not help.
 */
function SoftwareRenderingBanner() {
  const { t } = useTranslation();
  // Probed once per session: the renderer cannot change while the page lives.
  const [software] = useState(() => {
    if (readPref(GPU_WARNING_KEY) === "1") return false;
    return isSoftwareRendering();
  });
  const [dismissed, setDismissed] = useState(false);
  if (!software || dismissed) return null;

  return (
    <div className="flex flex-none items-center gap-x-3 gap-y-1.5 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
      <LightningBoltIcon className="h-4 w-4 flex-none text-amber-300" />
      <span className="min-w-0 flex-1">{t("gpu.softwareRendering")}</span>
      <button
        className="touch-hit flex-none rounded p-1 text-amber-200/80 hover:bg-amber-400/10 hover:text-amber-100"
        title={t("gpu.dismiss")}
        aria-label={t("gpu.dismiss")}
        onClick={() => {
          writePref(GPU_WARNING_KEY, "1");
          setDismissed(true);
        }}
      >
        <Cross2Icon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/**
 * Persistence warning: shown for as long as local saving is failing.
 *
 * A toast would be wrong here. Storage that is full or blocked stays full or
 * blocked, and the consequence - work that is not being saved - lasts as long
 * as the session does. So the warning lasts too, and it carries the one action
 * that actually rescues the work: writing the project out to a real file.
 */
function SaveFailureBanner() {
  const { t } = useTranslation();
  const health = useSyncExternalStore(
    subscribeSaveHealth,
    getSaveHealth,
    () => HEALTHY,
  );
  if (!health.failing) return null;

  return (
    <div
      role="status"
      className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100"
    >
      <DownloadIcon
        className="h-4 w-4 flex-none text-rose-300"
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">{t("save.failing.message")}</span>
      <button
        className="flex-none rounded bg-rose-400/20 px-2.5 py-1 font-medium text-rose-100 hover:bg-rose-400/30"
        onClick={() => {
          const { project, assets } = useStore.getState();
          void saveProjectFile(project, assets, true).catch(() => {
            /* the picker was dismissed, or the write failed: the banner stays */
          });
        }}
      >
        {t("save.failing.action")}
      </button>
    </div>
  );
}

/**
 * Storage-folder access: shown when the library lives in a folder of the
 * user's choosing and this session has not been allowed into it yet.
 *
 * The browser forgets the permission between visits and only a click can ask
 * for it again, so the restore leaves every folder-backed asset disconnected
 * and this banner carries the one button that puts them all right. Hidden
 * during a library move, which has its own progress line in Preferences.
 */
function StorageFolderBanner() {
  const { t } = useTranslation();
  const folder = useStorageFolder();
  if (!folder.handle || folder.access === "granted" || folder.moving) return null;

  return (
    <div
      role="status"
      className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
    >
      <LockClosedIcon className="h-4 w-4 flex-none text-amber-300" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        {t("storage.folder.banner", { name: folder.name })}
      </span>
      <button
        className="flex-none rounded bg-amber-400/20 px-2.5 py-1 font-medium text-amber-100 hover:bg-amber-400/30"
        onClick={() => void grantStorageFolderAccess()}
      >
        {t("storage.folder.allow")}
      </button>
    </div>
  );
}

/**
 * Linked-media access: shown when the library references original files the
 * browser will not let this session read until the user says so again.
 *
 * Nothing is missing here, which is why it is not the disconnected banner
 * below: the files are where they were, and one click reopens them. The
 * second button grants a whole folder instead, so that the loose files in it
 * stop needing a permission each.
 */
function LinkedAccessBanner() {
  const { t } = useTranslation();
  const assets = useStore((s) => s.assets);
  const locked = useSyncExternalStore(subscribeLockedLinks, getLockedLinks, getLockedLinks);
  const waiting = Object.values(assets).filter((a) => a.disconnected && locked.has(a.id));
  if (waiting.length === 0) return null;

  return (
    <div
      role="status"
      className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
    >
      <LockClosedIcon className="h-4 w-4 flex-none text-amber-300" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        {t("restore.linked.needsAccess", { count: waiting.length })}
      </span>
      <button
        className="flex-none rounded bg-amber-400/20 px-2.5 py-1 font-medium text-amber-100 hover:bg-amber-400/30"
        onClick={() => void allowLinkedAccess()}
      >
        {t("storage.folder.allow")}
      </button>
      <button
        className="flex-none rounded bg-amber-400/20 px-2.5 py-1 font-medium text-amber-100 hover:bg-amber-400/30"
        onClick={() => void grantLinkedFolder()}
        title={t("restore.linked.grantFolderHint")}
      >
        {t("restore.linked.grantFolder")}
      </button>
    </div>
  );
}

/**
 * Restore warning: shown when a reopened session has assets whose source file
 * can no longer be read. Offers to reconnect the files in bulk (matched by
 * name) or to start a fresh project.
 */
function DisconnectedBanner() {
  const { t } = useTranslation();
  // Select the stable assets reference and derive in render: returning a fresh
  // array straight from the selector would make Zustand loop (new ref each run).
  const assets = useStore((s) => s.assets);
  const folder = useStorageFolder();
  const locked = useSyncExternalStore(subscribeLockedLinks, getLockedLinks, getLockedLinks);
  // A linked source waiting on its permission is not lost, and the banner
  // above is the one that speaks for it.
  const disconnected = Object.values(assets).filter((a) => a.disconnected && !locked.has(a.id));
  if (disconnected.length === 0) return null;
  // While the storage folder is waiting on its permission, the disconnected
  // assets are its: the banner above resolves them in one click, and offering
  // a file picker for the same files would only have them copied in twice.
  if (folder.handle && folder.access !== "granted") return null;

  // Only the names being looked for: a folder pick walks the whole tree, and
  // must not open every file in it to find three.
  const names = new Set(disconnected.map((a) => a.file.name));
  const reconnectFrom = (open: typeof openFolderPicker) => () => {
    open((files) => {
      const { reconnectAsset } = useStore.getState();
      // Match each picked file back to a disconnected asset by file name.
      const byName = new Map(disconnected.map((a) => [a.file.name, a.id]));
      for (const file of files) {
        const id = byName.get(file.name);
        if (id) {
          void reconnectAsset(id, file);
          byName.delete(file.name);
        }
      }
    }, (name) => names.has(name));
  };

  return (
    <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
      <LinkBreak1Icon className="h-4 w-4 flex-none text-amber-300" />
      <span className="min-w-0 flex-1">
        {t("restore.disconnected", { count: disconnected.length })}
      </span>
      <button
        className="flex-none rounded bg-amber-400/20 px-2.5 py-1 font-medium text-amber-100 hover:bg-amber-400/30"
        onClick={reconnectFrom(openMediaPicker)}
      >
        {t("restore.reconnect")}
      </button>
      <button
        className="flex-none rounded bg-amber-400/20 px-2.5 py-1 font-medium text-amber-100 hover:bg-amber-400/30"
        onClick={reconnectFrom(openFolderPicker)}
        title={t("restore.reconnectFolderHint")}
      >
        {t("restore.reconnectFolder")}
      </button>
      <button
        className="flex-none rounded px-2.5 py-1 font-medium text-amber-200/80 hover:bg-amber-400/10 hover:text-amber-100"
        onClick={() => {
          void confirmDiscardProject().then((ok) => {
            if (!ok) return;
            useStore.getState().resetProject();
            // As in File ▸ New: unbind so a later save cannot overwrite the file
            // the discarded project came from.
            unbindProjectFile();
          });
        }}
      >
        {t("restore.startNew")}
      </button>
    </div>
  );
}

function ImportingBadge() {
  const { t } = useTranslation();
  const badge = useEnterMotion({ opacity: 0, y: -8 });
  const importing = useStore((s) => s.importing);
  // The detailed line (remuxing a container) takes over the badge while it lasts;
  // the rest of an import is quick enough for the generic label.
  const importStatus = useStore((s) => s.importStatus);
  // Converting a long file through the Companion takes minutes, and unlike the
  // rest of an import it can be called off.
  const conversion = useCompanion((s) => s.conversion);
  return (
    <AnimatePresence>
      {importing && (
        <m.div
          {...badge}
          className="absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-full bg-zinc-800/90 px-3 py-1.5 text-xs text-zinc-200 shadow-lg"
        >
          <span className="h-2 w-2 animate-pulse rounded-full bg-blue-400" />
          {importStatus ?? t("app.importing")}
          {conversion && (
            <button
              className="-my-0.5 rounded-full bg-zinc-700 px-2 py-0.5 text-2xs font-medium text-zinc-100 hover:bg-zinc-600"
              onClick={conversion.cancel}
            >
              {t("companion.cancel")}
            </button>
          )}
        </m.div>
      )}
    </AnimatePresence>
  );
}
