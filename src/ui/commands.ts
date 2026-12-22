import type { ComponentType } from 'react';
import type { ParseKeys } from 'i18next';
import {
  EnterIcon,
  ExitIcon,
  ArchiveIcon,
  BlendingModeIcon,
  BookmarkIcon,
  CardStackIcon,
  CardStackPlusIcon,
  ChatBubbleIcon,
  CheckboxIcon,
  ClipboardIcon,
  ColumnSpacingIcon,
  DoubleArrowRightIcon,
  GridIcon,
  PinRightIcon,
  TrackNextIcon,
  WidthIcon,
  CopyIcon,
  CursorArrowIcon,
  DesktopIcon,
  DiscIcon,
  DownloadIcon,
  DrawingPinIcon,
  EnterFullScreenIcon,
  FileIcon,
  FilePlusIcon,
  GearIcon,
  HandIcon,
  InfoCircledIcon,
  KeyboardIcon,
  Link2Icon,
  LinkBreak2Icon,
  LoopIcon,
  MagicWandIcon,
  MagnifyingGlassIcon,
  MaskOnIcon,
  MixerHorizontalIcon,
  MixerVerticalIcon,
  PinLeftIcon,
  PlayIcon,
  ReaderIcon,
  ReloadIcon,
  ResetIcon,
  ScissorsIcon,
  ShadowIcon,
  SewingPinIcon,
  SpeakerLoudIcon,
  SquareIcon,
  StackIcon,
  StarIcon,
  TargetIcon,
  TextIcon,
  TrackPreviousIcon,
  TrashIcon,
  UploadIcon,
  VideoIcon,
  ViewHorizontalIcon,
  ViewVerticalIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '@radix-ui/react-icons';
import { useStore, getSelectedClip, getSelectedTrackKind, getLinkTargets, getLanes, getCues } from '../store/store';
import {
  compPath,
  defaultLocalAdjust,
  defaultRedaction,
  isCompClip,
  isTextClip,
  sortedMarkers,
} from '../model';
import type { LibraryTab } from '../store/editorState';
import { useImport } from './useImport';
import { openPreferences } from './preferencesTab';
import { useIsCoarsePointer } from '../lib/device';
import { openMediaPicker, openSubtitlePicker } from './mediaPicker';
import { exportSubtitles } from './subtitleActions';
import { openProject, saveProject } from './projectActions';
import { createNewProject, refreshProjects } from './projectLibraryActions';
import { unbindProjectFile } from '../lib/projectFile';
import { applyPresetToClips, exportClipPreset, importPreset } from './presetActions';
import { clipDisplayName } from './clipName';
import { decomposeWithConfirm } from './compActions';
import { balanceClipVolumes, balanceTargets } from './volumeBalanceActions';
import i18n, { t } from '../i18n';
import { docHref } from './docHref';
import { zoomAtPlayhead, zoomToFit } from '../timeline/zoom';
import { PREVIEW_GUIDE_MODES } from '../preview/guides';
import { isViewReset } from '../preview/view';

/**
 * A single editor action, resolved against the current store state. The desktop
 * menu bar and the mobile CapCut tool rails both consume this map, so a command
 * (its handler, its enabled/checked state, its shortcut hint) is described once.
 */
export interface Command {
  id: string;
  labelKey: ParseKeys;
  /**
   * An already-translated label that wins over `labelKey`. For the few commands
   * whose text is interpolated (the shape tool names its armed primitive), so
   * every surface renders the same string without knowing the parameters.
   */
  label?: string;
  /**
   * A longer line for the toolbar tooltip: what the tool does, or how to
   * override it. Menus and lists keep showing `labelKey`, so a hint never turns
   * into a paragraph-wide menu row.
   */
  hintKey?: ParseKeys;
  icon?: ComponentType<{ className?: string }>;
  /** Display-only accelerator, e.g. "Ctrl+Z" - the real binding lives in useEditorHotkeys. */
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  /** Toggle state: a checkmark replaces the icon when true. */
  checked?: boolean;
  danger?: boolean;
}

/**
 * The documentation, in a tab of its own: reading it must not cost the edit on
 * screen. It is written in fewer languages than the editor speaks, so the
 * address follows the interface language only as far as the pages do.
 */
function openDocs(): void {
  window.open(docHref(i18n.resolvedLanguage), '_blank', 'noopener');
}

/**
 * Build the command map. Subscribes only to the primitive slices that drive
 * enabled/checked flags (never `currentTimeMs`), so an open menu does not
 * re-render 60×/s during playback.
 */
export function useEditorCommands(): Record<string, Command> {
  const importFiles = useImport();
  const coarse = useIsCoarsePointer();
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const selectedId = useStore((s) => s.selectedClipId);
  const hasSelection = useStore((s) => s.selectedClipIds.length > 0);
  const hasClipboard = useStore((s) => s.clipboard !== null);
  const snapEnabled = useStore((s) => s.snapEnabled);
  const previewTool = useStore((s) => s.previewTool);
  // Subscribe to the boolean, not the view: panning must not re-render every menu.
  const previewFitted = useStore((s) => isViewReset(s.previewView));
  const loopEnabled = useStore((s) => s.loopEnabled);
  const selectedClip = useStore(getSelectedClip);
  // The lane the clip sits on: the audio half of a linked pair carries the same
  // (video) asset as its partner, so the asset kind alone cannot tell a picture
  // from a waveform.
  const selectedTrackKind = useStore(getSelectedTrackKind);
  const onVideoTrack = selectedTrackKind !== 'audio';
  // Stream layout only makes sense on a real media clip (not text/solid overlays).
  const canStream = selectedClip !== null && selectedClip.assetId !== '' && onVideoTrack;
  // Blurring a region needs a picture to blur: every generated clip has one, a
  // media clip only when its asset is not pure audio.
  const selectedAssetKind = useStore((s) => (selectedClip ? s.assets[selectedClip.assetId]?.kind : undefined));
  const canRedact =
    selectedClip !== null &&
    onVideoTrack &&
    (selectedClip.kind !== 'media' || selectedAssetKind === 'video' || selectedAssetKind === 'image');
  const isLinked = selectedClip !== null && selectedClip.linkId != null;
  // Link is offered when the selection resolves to a joinable A/V pair (two
  // clips on opposite tracks, or one clip with an obvious partner from the same
  // source). Subscribe to the boolean only - the pair is resolved in onClick.
  const canLink = useStore((s) => getLinkTargets(s) !== null);
  const inspectorTab = useStore((s) => s.inspectorTab);
  // Captioning needs a selected clip whose source actually carries sound: the
  // pane can state why it is greyed out, a menu row cannot.
  const canCaption = useStore((s) => {
    const clip = getSelectedClip(s);
    return clip?.kind === 'media' && !!s.assets[clip.assetId]?.hasAudio;
  });
  // Balancing needs sound to measure behind at least one selected clip (the
  // linked audio partner of a video clip counts), and one pass at a time.
  const canBalance = useStore(
    (s) => balanceTargets(s.project, s.assets, s.selectedClipIds).length > 0,
  );
  const volumeBalancing = useStore((s) => s.volumeBalancing);
  // Exporting needs something to write: subscribe to the boolean, not the cue
  // list, so a typo in one caption does not re-render every menu.
  const hasCues = useStore((s) =>
    getLanes(s).some((track) => track.clips.some(isTextClip)),
  );
  const libraryTab = useStore((s) => s.libraryTab);
  const previewGuides = useStore((s) => s.previewGuides);
  const hasMarkers = useStore((s) => getCues(s).length > 0);

  // The comp clip the selection is standing on, if it is one - what "open" and
  // "un-precompose" act upon. A boolean, so the menus do not re-render when the
  // composition behind it is edited.
  const selectedComp = useStore((s) => {
    const clip = getSelectedClip(s);
    return clip && isCompClip(clip) ? clip.compId : null;
  });
  const insideComp = useStore((s) => s.activeCompId !== null);

  const st = useStore.getState;

  /**
   * Wrap the selection in a composition and step into it.
   *
   * Stepping in is the point: precomposing is something you do BECAUSE you want
   * to work on those clips as a unit, and leaving the user on the parent
   * timeline staring at one collapsed layer would make them find the way in
   * themselves, every single time.
   */
  const precomposeSelection = () => {
    const compId = st().precompose();
    if (compId) st().openComp(compId);
  };

  /** Show a library bin: pick its tab, and on mobile raise the drawer holding it. */
  const showLibraryTab = (tab: LibraryTab) => {
    st().setLibraryTab(tab);
    st().setLibraryOpen(true);
  };

  /**
   * The cue list is a pane of the inspector column, so showing it means picking
   * its tab - and on mobile also opening the sheet, which is otherwise only
   * raised by selecting a clip.
   */
  const toggleSubtitlesPane = () => {
    const showing = st().inspectorTab === 'subtitles';
    st().setInspectorTab(showing ? 'clip' : 'subtitles');
    st().setInspectorOpen(!showing);
  };

  /** Cue to the next / previous marker (the keyboard's Shift+M pair). */
  const jumpMarker = (dir: -1 | 1) => {
    const s = st();
    const markers = sortedMarkers(getCues(s));
    const target =
      dir === 1
        ? markers.find((m) => m.timeMs > s.currentTimeMs + 1)
        : [...markers].reverse().find((m) => m.timeMs < s.currentTimeMs - 1);
    if (target) s.seek(target.timeMs);
  };

  const list: Command[] = [
    // ── File ──────────────────────────────────────────────────────────────
    {
      id: 'file.new',
      labelKey: 'menu.file.new',
      icon: FileIcon,
      // Multi-project: a new project no longer throws the old one away — it opens
      // a fresh untitled project alongside it, and the old one stays in the
      // browser. The new project is not tied to any `.selfcut` file yet.
      onClick: () => {
        void createNewProject().then(() => unbindProjectFile());
      },
    },
    { id: 'file.open', labelKey: 'menu.file.open', icon: ArchiveIcon, shortcut: 'Ctrl+O', onClick: () => openProject() },
    {
      id: 'file.projects',
      labelKey: 'menu.file.projects',
      icon: StackIcon,
      onClick: () => {
        st().setProjectLibraryOpen(true);
        void refreshProjects();
      },
    },
    { id: 'file.save', labelKey: 'menu.file.save', icon: DiscIcon, shortcut: 'Ctrl+S', onClick: () => saveProject(false) },
    { id: 'file.saveAs', labelKey: 'menu.file.saveAs', icon: CardStackIcon, shortcut: 'Ctrl+Shift+S', onClick: () => saveProject(true) },
    { id: 'file.import', labelKey: 'menu.file.import', icon: FilePlusIcon, onClick: () => openMediaPicker(importFiles) },
    // Its own entry rather than a note under Import: dropping an .srt on the
    // window has always worked, but nothing on screen ever said so.
    { id: 'file.importSubtitles', labelKey: 'menu.file.importSubtitles', hintKey: 'menu.file.importSubtitles.hint', icon: ChatBubbleIcon, onClick: () => openSubtitlePicker(importFiles) },
    // The way back out: cues are edited on the timeline, so the file they came
    // from is stale the moment anything is retimed or rewritten.
    { id: 'file.exportSubtitles', labelKey: 'menu.file.exportSubtitles', hintKey: 'menu.file.exportSubtitles.hint', icon: ChatBubbleIcon, disabled: !hasCues, onClick: () => exportSubtitles() },
    // Presets are files like a project or a render is, so they belong with the
    // other file actions rather than tucked inside the panel that happens to
    // edit the look. Import both shelves and applies: the file dialog is the
    // expensive part, and it would be odd to pick a preset and see nothing move.
    {
      id: 'file.importPreset',
      labelKey: 'menu.file.importPreset',
      icon: UploadIcon,
      onClick: () =>
        importPreset((presetName, look) => {
          st().addLoadedPreset(presetName, look);
          if (st().selectedClipIds.length > 0) applyPresetToClips(look, st().selectedClipIds);
        }),
    },
    {
      id: 'file.savePreset',
      labelKey: 'menu.file.savePreset',
      icon: StarIcon,
      disabled: selectedClip === null,
      // Called straight from the click: the save picker needs transient user
      // activation, which would be gone after an await.
      onClick: () => {
        const clip = getSelectedClip(st());
        if (!clip) return;
        exportClipPreset(clip.id, clipDisplayName(clip, st().assets[clip.assetId], t, st().project));
      },
    },
    { id: 'file.export', labelKey: 'menu.file.export', icon: DownloadIcon, shortcut: 'Ctrl+E', onClick: () => st().setExportOpen(true) },

    // ── Edit ──────────────────────────────────────────────────────────────
    { id: 'edit.undo', labelKey: 'menu.edit.undo', icon: ResetIcon, shortcut: 'Ctrl+Z', disabled: !canUndo, onClick: () => st().undo() },
    { id: 'edit.redo', labelKey: 'menu.edit.redo', icon: ReloadIcon, shortcut: 'Ctrl+Shift+Z', disabled: !canRedo, onClick: () => st().redo() },
    { id: 'edit.cut', labelKey: 'menu.edit.cut', icon: ScissorsIcon, shortcut: 'Ctrl+X', disabled: !hasSelection, onClick: () => st().cutClips(st().selectedClipIds) },
    { id: 'edit.copy', labelKey: 'menu.edit.copy', icon: CopyIcon, shortcut: 'Ctrl+C', disabled: !hasSelection, onClick: () => st().copyClips(st().selectedClipIds) },
    { id: 'edit.paste', labelKey: 'menu.edit.paste', icon: ClipboardIcon, shortcut: 'Ctrl+V', disabled: !hasClipboard, onClick: () => st().pasteAtPlayhead() },
    // Insert rather than overlap: what was at the playhead slides right to
    // make room, the Vegas "Paste Insert" and Premiere's plain paste.
    { id: 'edit.pasteInsert', labelKey: 'menu.edit.pasteInsert', hintKey: 'menu.edit.pasteInsert.hint', icon: PinRightIcon, shortcut: 'Ctrl+Shift+V', disabled: !hasClipboard, onClick: () => st().pasteInsertAtPlayhead() },
    // The empty space under the playhead, on every track that has one there:
    // the cut-room move after a plain delete left a hole.
    { id: 'edit.closeGap', labelKey: 'menu.edit.closeGap', hintKey: 'menu.edit.closeGap.hint', icon: ColumnSpacingIcon, shortcut: 'Ctrl+Backspace', onClick: () => st().closeGapsAtPlayhead() },
    { id: 'edit.selectAll', labelKey: 'menu.edit.selectAll', icon: CheckboxIcon, shortcut: 'Ctrl+A', onClick: () => st().selectAllClips() },
    { id: 'edit.selectForward', labelKey: 'menu.edit.selectForward', hintKey: 'menu.edit.selectForward.hint', icon: DoubleArrowRightIcon, shortcut: 'Ctrl+Shift+A', onClick: () => st().selectClipsAfterPlayhead() },
    { id: 'edit.preferences', labelKey: 'menu.edit.preferences', icon: GearIcon, onClick: () => st().setPreferencesOpen(true) },
    // An app for a computer, so a phone's menu sheet does not list it.
    ...(coarse
      ? []
      : [{ id: 'edit.companion', labelKey: 'menu.edit.companion' as const, icon: DesktopIcon, onClick: () => openPreferences('companion') }]),

    // ── Insert ────────────────────────────────────────────────────────────
    { id: 'insert.text', labelKey: 'menu.insert.text', icon: TextIcon, shortcut: 'T', onClick: () => st().addTextClip() },
    { id: 'insert.color', labelKey: 'menu.insert.color', icon: SquareIcon, onClick: () => st().addSolidClip('color') },
    { id: 'insert.gradient', labelKey: 'menu.insert.gradient', icon: BlendingModeIcon, onClick: () => st().addSolidClip('gradient') },
    { id: 'insert.videoTrack', labelKey: 'menu.insert.videoTrack', icon: VideoIcon, onClick: () => st().addTrack('video') },
    { id: 'insert.audioTrack', labelKey: 'menu.insert.audioTrack', icon: SpeakerLoudIcon, onClick: () => st().addTrack('audio') },
    { id: 'insert.marker', labelKey: 'menu.insert.marker', icon: BookmarkIcon, shortcut: 'M', onClick: () => st().addMarkerAtPlayhead() },

    // ── Composition ───────────────────────────────────────────────────────
    {
      id: 'clip.precompose',
      labelKey: 'comp.precompose',
      icon: StackIcon,
      shortcut: 'Ctrl+Shift+C',
      disabled: !hasSelection,
      onClick: precomposeSelection,
    },
    {
      id: 'comp.open',
      labelKey: 'comp.open',
      icon: EnterIcon,
      disabled: !selectedComp,
      onClick: () => selectedComp && st().openComp(selectedComp),
    },
    {
      id: 'comp.decompose',
      labelKey: 'comp.decompose',
      icon: ExitIcon,
      disabled: !selectedComp || !selectedId,
      onClick: () => selectedId && void decomposeWithConfirm(selectedId),
    },
    {
      id: 'comp.up',
      labelKey: 'comp.up',
      icon: ExitIcon,
      shortcut: 'Esc',
      disabled: !insideComp,
      onClick: () => {
        // One step up the trail the user actually walked in - which is not
        // always the root: a precomp inside a precomp goes back to its parent.
        const state = st();
        const trail = compPath(state.project, state.activeCompId, '');
        st().openComp(trail[trail.length - 2]?.compId ?? null);
      },
    },

    // ── Clip ──────────────────────────────────────────────────────────────
    { id: 'clip.split', labelKey: 'menu.clip.split', icon: ViewVerticalIcon, shortcut: 'S', onClick: () => st().splitAtPlayhead() },
    // C (Premiere) and B (Resolve) also split - see useEditorHotkeys. Only S is
    // advertised here: a menu row listing three keys reads as a puzzle.
    { id: 'clip.duplicate', labelKey: 'menu.clip.duplicate', icon: CardStackPlusIcon, shortcut: 'Ctrl+D', disabled: !hasSelection, onClick: () => st().duplicateClips(st().selectedClipIds) },
    { id: 'clip.punchIn', labelKey: 'menu.clip.punchIn', icon: TargetIcon, shortcut: 'P', disabled: !selectedId || !onVideoTrack, onClick: () => st().punchZoomSelected() },
    { id: 'clip.stream', labelKey: 'menu.clip.stream', icon: ViewHorizontalIcon, disabled: !canStream, onClick: () => selectedId && st().applyStreamLayout(selectedId) },
    // Blur a face, a plate, a screen. Adds the region and opens it for editing
    // rather than dropping an invisible one on the clip: the whole point is that
    // the next thing the user does is drag it onto the thing to hide.
    {
      id: 'clip.blurRegion',
      labelKey: 'menu.clip.blurRegion',
      hintKey: 'menu.clip.blurRegion.hint',
      icon: ShadowIcon,
      disabled: !canRedact,
      onClick: () => {
        if (!selectedId) return;
        const id = st().addClipRedaction(selectedId, defaultRedaction());
        st().setSelectedRedactionId(id);
        st().setInspectorOpen(true);
      },
    },
    // The same grade the inspector's Adjust sliders write, on a mask. Opened
    // straight away for the same reason the blur region is: an empty region on
    // an unopened panel is a feature nobody finds twice.
    {
      id: 'clip.maskedFx',
      labelKey: 'menu.clip.maskedFx',
      hintKey: 'menu.clip.maskedFx.hint',
      icon: MaskOnIcon,
      disabled: !canRedact,
      onClick: () => {
        if (!selectedId) return;
        const id = st().addClipLocalAdjust(selectedId, defaultLocalAdjust());
        st().setSelectedLocalAdjustId(id);
        st().setInspectorOpen(true);
      },
    },
    // Auto-captions live in the subtitles pane, and the pane is where the
    // language, the model and the audio track are chosen - so this opens it on
    // the selected clip rather than firing a transcription blind. The row is
    // here because a clip with sound is the thing people right-click when they
    // want it captioned; the View menu entry alone was a place nobody looked.
    {
      id: 'clip.captions',
      labelKey: 'menu.clip.captions',
      hintKey: 'menu.clip.captions.hint',
      icon: ChatBubbleIcon,
      disabled: !canCaption,
      onClick: () => {
        st().setInspectorTab('subtitles');
        st().setInspectorOpen(true);
      },
    },
    // Loudness-match the selection: measure each clip (ITU-R BS.1770) and set
    // its volume so they all sound as loud as each other. Async, and one pass
    // at a time - the flag greys the row out while the measurement runs.
    {
      id: 'clip.balanceVolume',
      labelKey: 'menu.clip.balanceVolume',
      hintKey: 'menu.clip.balanceVolume.hint',
      icon: MixerVerticalIcon,
      disabled: !canBalance || volumeBalancing,
      onClick: () => void balanceClipVolumes(st().selectedClipIds),
    },
    { id: 'clip.adjust', labelKey: 'menu.clip.adjust', icon: MixerHorizontalIcon, disabled: !selectedId, onClick: () => st().setInspectorOpen(true) },
    { id: 'clip.link', labelKey: 'menu.clip.link', icon: Link2Icon, disabled: !canLink, onClick: () => { const targets = getLinkTargets(st()); if (targets) st().linkClips(targets); } },
    { id: 'clip.unlink', labelKey: 'menu.clip.unlink', icon: LinkBreak2Icon, disabled: !isLinked, onClick: () => selectedId && st().unlinkClip(selectedId) },
    { id: 'clip.delete', labelKey: 'menu.clip.delete', icon: TrashIcon, shortcut: 'Del', danger: true, disabled: !hasSelection, onClick: () => st().deleteClips(st().selectedClipIds, false) },
    { id: 'clip.rippleDelete', labelKey: 'menu.clip.rippleDelete', icon: PinLeftIcon, shortcut: 'Shift+Del', danger: true, disabled: !hasSelection, onClick: () => st().deleteClips(st().selectedClipIds, true) },

    // ── Preview tools ─────────────────────────────────────────────────────
    // Modes of the preview surface, not one-shot actions: exactly one is always
    // active, so they read as a radio group (`checked` lights the pressed one).
    { id: 'preview.toolSelect', labelKey: 'preview.tool.select', icon: CursorArrowIcon, shortcut: 'V', checked: previewTool === 'select', onClick: () => st().setPreviewTool('select') },
    { id: 'preview.toolHand', labelKey: 'preview.tool.hand.name', hintKey: 'preview.tool.hand', icon: HandIcon, shortcut: 'H', checked: previewTool === 'hand', onClick: () => st().setPreviewTool('hand') },
    { id: 'preview.toolZoom', labelKey: 'preview.tool.zoom.name', hintKey: 'preview.tool.zoom', icon: MagnifyingGlassIcon, shortcut: 'Z', checked: previewTool === 'zoom', onClick: () => st().setPreviewTool('zoom') },
    { id: 'preview.resetView', labelKey: 'preview.view.reset', icon: EnterFullScreenIcon, disabled: previewFitted, onClick: () => st().resetPreviewView() },

    // ── View ──────────────────────────────────────────────────────────────
    { id: 'view.zoomIn', labelKey: 'menu.view.zoomIn', icon: ZoomInIcon, shortcut: '+', onClick: () => zoomAtPlayhead(1.25) },
    { id: 'view.zoomOut', labelKey: 'menu.view.zoomOut', icon: ZoomOutIcon, shortcut: '−', onClick: () => zoomAtPlayhead(1 / 1.25) },
    { id: 'view.zoomFit', labelKey: 'menu.view.zoomFit', icon: WidthIcon, shortcut: 'Shift+Z', onClick: () => zoomToFit() },
    // The monitor's guide overlays: a radio group like the preview tools.
    ...PREVIEW_GUIDE_MODES.map((mode): Command => ({
      id: `view.guides.${mode}`,
      labelKey: `preview.guides.${mode}` as ParseKeys,
      icon: GridIcon,
      checked: previewGuides === mode,
      onClick: () => st().setPreviewGuides(mode),
    })),
    { id: 'view.subtitles', labelKey: 'menu.view.subtitles', icon: ChatBubbleIcon, checked: inspectorTab === 'subtitles', onClick: () => toggleSubtitlesPane() },
    // The library's three bins. Desktop docks the column permanently, so these
    // only pick a tab; on mobile they also raise the drawer that holds it.
    { id: 'view.media', labelKey: 'menu.view.media', icon: ArchiveIcon, checked: libraryTab === 'media', onClick: () => showLibraryTab('media') },
    { id: 'view.effects', labelKey: 'menu.view.effects', icon: MagicWandIcon, checked: libraryTab === 'effects', onClick: () => showLibraryTab('effects') },
    { id: 'view.transitions', labelKey: 'menu.view.transitions', icon: BlendingModeIcon, checked: libraryTab === 'transitions', onClick: () => showLibraryTab('transitions') },
    { id: 'view.snap', labelKey: 'menu.view.snap', hintKey: snapEnabled ? 'transport.snapping.on' : 'transport.snapping.off', icon: DrawingPinIcon, shortcut: 'N', checked: snapEnabled, onClick: () => st().toggleSnap() },

    // ── Playback ──────────────────────────────────────────────────────────
    { id: 'playback.playPause', labelKey: 'menu.playback.playPause', icon: PlayIcon, shortcut: 'Space', onClick: () => st().setPlaying(!st().playing) },
    { id: 'playback.start', labelKey: 'menu.playback.start', icon: TrackPreviousIcon, shortcut: 'Home', onClick: () => st().seek(0) },
    { id: 'playback.loop', labelKey: 'menu.playback.loop', icon: LoopIcon, shortcut: 'Q', checked: loopEnabled, onClick: () => st().toggleLoopEnabled() },
    { id: 'playback.regionIn', labelKey: 'menu.playback.regionIn', icon: SewingPinIcon, shortcut: 'I', onClick: () => st().setRegionEdgeAtPlayhead('in') },
    { id: 'playback.regionOut', labelKey: 'menu.playback.regionOut', icon: SewingPinIcon, shortcut: 'O', onClick: () => st().setRegionEdgeAtPlayhead('out') },
    { id: 'playback.nextMarker', labelKey: 'menu.playback.nextMarker', icon: TrackNextIcon, shortcut: 'Shift+M', disabled: !hasMarkers, onClick: () => jumpMarker(1) },
    { id: 'playback.prevMarker', labelKey: 'menu.playback.prevMarker', icon: TrackPreviousIcon, shortcut: 'Ctrl+Shift+M', disabled: !hasMarkers, onClick: () => jumpMarker(-1) },

    // ── Help ──────────────────────────────────────────────────────────────
    { id: 'help.docs', labelKey: 'menu.help.docs', icon: ReaderIcon, onClick: openDocs },
    { id: 'help.shortcuts', labelKey: 'menu.help.shortcuts', icon: KeyboardIcon, shortcut: '?', onClick: () => st().setShortcutsOpen(true) },
    { id: 'help.about', labelKey: 'menu.help.about', icon: InfoCircledIcon, onClick: () => st().setAboutOpen(true) },
  ];

  return Object.fromEntries(list.map((c) => [c.id, c]));
}
