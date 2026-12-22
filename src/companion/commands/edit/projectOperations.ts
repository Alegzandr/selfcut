import * as z from 'zod';
import { dbToGain } from '../../../lib/gain';
import { markersOf, forEachProjectClip } from '../../../model';
import type { Marker, Track } from '../../../types';
import { CommandError } from '../define';
import { aspectRatio, fraction, idOrRef, markerColor, refName, round, timeMs, volumeDb } from '../fields';
import { lockedTrack, type EditContext } from './context';
import { moveTrackTo, needsOneOf, newTrack, operation } from './operation';

/** Operations on tracks, markers and the project itself. */

const addTrack = operation({
  name: 'add_track',
  description:
    'Add an empty track. A video track goes on top, over everything, unless index says otherwise. Track 0 is the topmost picture.',
  fields: {
    kind: z.enum(['video', 'audio']),
    name: z.string().max(200).optional(),
    index: z.number().int().min(0).max(1000).optional().describe('Position from the top.'),
    ref: refName().optional(),
  },
  run: ({ kind, name, index, ref }, edit) => {
    const { id } = newTrack(edit, kind);
    if (index !== undefined) moveTrackTo(edit, id, index);
    if (name) edit.store.renameTrack(id, name);
    edit.name(ref, id);
    return { info: { track_id: id } };
  },
});

const updateTrack = operation({
  name: 'update_track',
  description:
    'Rename a track, or set its state and levels. A muted track is silent, a hidden one is not drawn, solo silences or hides the others of its kind. A locked track refuses every change to its clips.',
  fields: {
    track_id: idOrRef(),
    name: z.string().max(200).optional().describe('"" goes back to the default name.'),
    muted: z.boolean().optional(),
    hidden: z.boolean().optional(),
    solo: z.boolean().optional(),
    locked: z.boolean().optional(),
    volume_db: volumeDb().optional(),
    opacity: fraction().optional().describe('Video tracks only.'),
  },
  check: needsOneOf('name', 'muted', 'hidden', 'solo', 'locked', 'volume_db', 'opacity'),
  run: ({ track_id, name, volume_db, opacity, muted, hidden, solo, locked }, edit) => {
    const track = edit.track(track_id);
    if (opacity !== undefined && track.kind !== 'video') {
      throw new CommandError('invalid_arguments', `Track ${track.id} holds sound and has no opacity.`);
    }
    const patch: Partial<Track> = {
      ...(muted === undefined ? {} : { muted }),
      ...(hidden === undefined ? {} : { hidden }),
      ...(solo === undefined ? {} : { solo }),
      ...(locked === undefined ? {} : { locked }),
      ...(volume_db === undefined ? {} : { volume: dbToGain(volume_db) }),
      ...(opacity === undefined ? {} : { opacity }),
    };
    if (Object.keys(patch).length > 0) edit.store.updateTrack(track.id, patch);
    if (name !== undefined) edit.store.renameTrack(track.id, name);
  },
});

const removeTrack = operation({
  name: 'remove_track',
  description: 'Remove a track and every clip on it. Clips linked to them on other tracks stay.',
  fields: { track_id: idOrRef() },
  run: ({ track_id }, edit) => {
    const track = edit.track(track_id);
    if (track.locked) throw lockedTrack(track);
    edit.store.removeTrack(track.id);
  },
});

const moveTrack = operation({
  name: 'move_track',
  description: 'Change the stacking order. Track 0 is drawn over the others.',
  fields: {
    track_id: idOrRef(),
    index: z.number().int().min(0).max(1000).describe('New position from the top.'),
  },
  run: ({ track_id, index }, edit) => moveTrackTo(edit, edit.track(track_id).id, index),
});

/** The markers of the timeline currently open. */
const markers = (edit: EditContext): Marker[] => markersOf(edit.store.project, edit.store.activeCompId);

function writeMarker(
  edit: EditContext,
  id: string,
  { label, color }: { label?: string; color?: Marker['color'] },
): void {
  if (label !== undefined) edit.store.renameMarker(id, label);
  if (color !== undefined) edit.store.setMarkerColor(id, color);
}

const addMarker = operation({
  name: 'add_marker',
  description: 'Mark a moment of the timeline, for the user or for later operations.',
  fields: {
    at_ms: timeMs(),
    label: z.string().max(500).default(''),
    color: markerColor().optional(),
    ref: refName().optional(),
  },
  run: ({ at_ms, label, color, ref }, edit) => {
    const before = new Set(markers(edit).map((m) => m.id));
    edit.playheadAt(at_ms);
    edit.store.addMarkerAtPlayhead();
    const marker = markers(edit).find((m) => !before.has(m.id));
    if (!marker) {
      throw new CommandError(
        'marker_exists',
        `There is already a marker at ${round(at_ms)} ms. Use update_marker to change it.`,
      );
    }
    writeMarker(edit, marker.id, { label, color });
    edit.name(ref, marker.id);
    return { info: { marker_id: marker.id } };
  },
});

const updateMarker = operation({
  name: 'update_marker',
  description: 'Move, rename or recolour a marker.',
  fields: {
    marker_id: idOrRef(),
    at_ms: timeMs().optional(),
    label: z.string().max(500).optional(),
    color: markerColor().optional(),
  },
  check: needsOneOf('at_ms', 'label', 'color'),
  run: ({ marker_id, at_ms, label, color }, edit) => {
    const { id } = edit.marker(marker_id);
    if (at_ms !== undefined) edit.store.moveMarker(id, at_ms);
    writeMarker(edit, id, { label, color });
  },
});

const removeMarkers = operation({
  name: 'remove_markers',
  description: 'Remove markers by id, or every marker of the timeline.',
  fields: {
    marker_ids: z.array(idOrRef()).min(1).max(5000).optional(),
    all: z.literal(true).optional(),
  },
  check: ({ marker_ids, all }) =>
    (marker_ids === undefined) === (all === undefined) ? 'give marker_ids or "all": true' : null,
  run: ({ marker_ids }, edit) => {
    if (!marker_ids) return edit.store.removeAllMarkers();
    for (const id of marker_ids) edit.store.removeMarker(edit.marker(id).id);
  },
});

const setAspectRatio = operation({
  name: 'set_aspect_ratio',
  description:
    'Change the shape of the video. Clips nobody framed by hand are reframed, and the others keep their framing: check them with preview_frames.',
  fields: {
    aspect_ratio: aspectRatio(),
    framing: z
      .enum(['fill', 'fit'])
      .default('fill')
      .describe('"fill" covers the new frame and crops, "fit" keeps the whole picture with bars.'),
  },
  ignoresLocks: true,
  run: ({ aspect_ratio, framing }, edit) => ({
    info: { clips_reframed: edit.store.setAspectRatio(aspect_ratio, framing) },
  }),
});

const renameProject = operation({
  name: 'rename_project',
  description: 'Name the project.',
  fields: { name: z.string().trim().min(1).max(200) },
  run: ({ name }, edit) => edit.store.renameCurrentProject(name),
});

const removeAsset = operation({
  name: 'remove_asset',
  description:
    'Take an asset out of the project, with every clip that uses it. The file on disk is not touched.',
  fields: { asset_id: z.string() },
  run: ({ asset_id }, edit) => {
    const asset = edit.asset(asset_id);
    let clips = 0;
    forEachProjectClip(edit.store.project, (clip) => {
      if (clip.assetId === asset.id) clips++;
    });
    edit.store.removeAsset(asset.id);
    return { info: { clips_removed: clips } };
  },
});

export const PROJECT_OPERATIONS = [
  addTrack,
  updateTrack,
  removeTrack,
  moveTrack,
  addMarker,
  updateMarker,
  removeMarkers,
  setAspectRatio,
  renameProject,
  removeAsset,
];
