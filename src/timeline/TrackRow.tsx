import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Clip, Track } from '../types';
import { clipDurationMs, isTrackSoloedOut, trackCrossfades } from '../model';
import { trackDisplayName } from './trackName';
import { ClipView } from './ClipView';
import { useStore } from '../store/store';
import { TrackKeyframeLanes } from './TrackKeyframeLanes';
import { trackRowHeightPx } from './trackHeight';
import { useTimelineViewport } from './viewport';

/**
 * How far past each edge of the viewport clips stay fully rendered. Generous on
 * purpose: a clip is promoted before it scrolls into view rather than as it
 * does, and the next clip a Tab press lands on is normally already real.
 */
const CLIP_WINDOW_MARGIN_PX = 1200;

/**
 * What a clip far outside the viewport is rendered as.
 *
 * A full `ClipView` is a drag controller, half a dozen store subscriptions, a
 * filmstrip or a waveform, fades, keyframes and badges - and every one of them
 * re-renders on each zoom step, visible or not. On a long cut that is hundreds
 * of clips doing all of it for pixels nobody can see.
 *
 * The stand-in keeps exactly what the rest of the timeline reads off a clip
 * element: its id, its kind, its place and its size. So the scroll width, the
 * drop targeting and anything counting clips see the same lane, and scrolling
 * a stub towards the viewport swaps the real clip in before it gets there. A
 * selected clip is never a stub: it is what a drag, the inspector and the
 * keyboard are acting on, wherever the view happens to be.
 */
const ClipStub = memo(function ClipStub({
  clip,
  trackKind,
  left,
  width,
}: {
  clip: Clip;
  trackKind: Track['kind'];
  left: number;
  width: number;
}) {
  return (
    <div
      data-clip-id={clip.id}
      data-clip-kind={trackKind}
      data-clip-stub
      aria-hidden="true"
      // A programmatic scroll can put a stub under the pointer for the frame it
      // takes the window to catch up. A click in that frame still means "this
      // clip": selecting it makes it real, where doing nothing would swallow
      // the click whole. On the click and not the press, because selecting
      // swaps this element out, and a press and release that land on two
      // different elements reach the lane as a click on empty space.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        useStore.getState().selectClip(clip.id);
      }}
      className={`absolute top-1 bottom-1 rounded-md border border-transparent ${trackKind === 'video' ? 'bg-blue-950' : 'bg-emerald-950'}`}
      style={{ left, width }}
    />
  );
});

interface Props {
  track: Track;
  /** 1-based position among the tracks of its kind, for the accessible name. */
  ordinal: number;
  pxPerMs: number;
}

/**
 * The clip lane for one track. Its controls live in {@link TrackHeader}, in the
 * fixed pane to the left, so this row is pure timeline: background + clips.
 */
export const TrackRow = memo(function TrackRow({ track, ordinal, pxPerMs }: Props) {
  const { t } = useTranslation();
  const xfades = trackCrossfades(track.clips);
  const baseHeightPx = useStore((s) => s.trackHeightPx);
  const expanded = useStore((s) => s.expandedTrackIds.includes(track.id));
  const soloedOut = useStore((s) => isTrackSoloedOut(track, s.project));
  const rowHeight = trackRowHeightPx(track, baseHeightPx, expanded);
  // Only the clips near the viewport are real. See `ClipStub`.
  const win = useTimelineViewport(CLIP_WINDOW_MARGIN_PX);
  const padLeft = useStore((s) => s.timelinePadLeft);
  const selectedIds = useStore((s) => s.selectedClipIds);

  // "Video track 2, muted, locked" - the row's name plus its toggled states,
  // so a screen reader hears why the clips inside refuse to change.
  const kindLabel = t(track.kind === 'video' ? 'a11y.track.video' : 'a11y.track.audio', { n: ordinal });
  const rowLabel = [
    // A named lane reads as "Music (audio track 2)": the name first, the
    // position kept so the count still matches the header.
    track.name ? `${trackDisplayName(track, ordinal, t)} (${kindLabel})` : kindLabel,
    track.muted ? t('a11y.track.state.muted') : null,
    track.solo ? t('a11y.track.state.solo') : null,
    track.hidden ? t('a11y.track.state.hidden') : null,
    track.locked ? t('a11y.track.state.locked') : null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <div
      role="listitem"
      aria-label={rowLabel}
      className={`relative border-b border-hair ${track.hidden || soloedOut ? 'opacity-40' : ''}`}
      style={{ height: rowHeight }}
      data-rowbg
      data-track-id={track.id}
    >
      {/* A locked lane reads as frozen and swallows every pointer gesture on its
          clips, so a drag that starts here cannot move, trim or fade anything.
          The row background stays live underneath, so scrubbing still works. */}
      {track.locked && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-20 bg-[repeating-linear-gradient(45deg,transparent,transparent_6px,rgb(250_204_21/0.06)_6px,rgb(250_204_21/0.06)_12px)]"
        />
      )}
      {/* Clip lane sits at the top; when the track is expanded, the keyframe
          lanes take the rest, so the clip band stays the same size the user
          set with the vertical-zoom slider. */}
      {/* data-clip-lane: this wrapper covers the whole clip band, so every press
          on empty space in the band lands here rather than on the row
          background. Without the marker the timeline reads those presses as
          "not a background surface" and a collapsed track loses click-to-seek,
          marquee select and its context menu entirely. It cannot simply carry
          `data-rowbg`: the clip drag resolves its rows container with
          `closest('[data-rowbg]').parentElement`, which this element would
          intercept. */}
      <div className="relative" data-clip-lane style={{ height: baseHeightPx }}>
        {/* `contents` when unlocked so the wrapper adds no box at all; when locked
            it turns into a plain static div, which swallows pointer events for
            its children without becoming their positioning ancestor. */}
        <div className={track.locked ? 'pointer-events-none' : 'contents'}>
          {track.clips.map((clip) => {
            const left = padLeft + clip.timelineStartMs * pxPerMs;
            const width = Math.max(6, clipDurationMs(clip) * pxPerMs);
            // Null until the timeline has measured itself: everything renders.
            const onScreen = !win || (left < win.right && left + width > win.left);
            return onScreen || selectedIds.includes(clip.id) ? (
              <ClipView
                key={clip.id}
                clip={clip}
                trackKind={track.kind}
                trackNumber={ordinal}
                pxPerMs={pxPerMs}
                xfadeInMs={xfades.get(clip.id)?.inMs ?? 0}
                xfadeOutMs={xfades.get(clip.id)?.outMs ?? 0}
              />
            ) : (
              <ClipStub key={clip.id} clip={clip} trackKind={track.kind} left={left} width={width} />
            );
          })}
        </div>
      </div>
      {expanded && <TrackKeyframeLanes track={track} pxPerMs={pxPerMs} />}
    </div>
  );
});
