---
title: Cutting on the timeline
nav: Cutting
description: Play, split, trim, move, copy, close gaps and adjust cuts to the frame.
---

![A clip selected on the timeline, with numbers on the playhead, a marker, the ruler, the edge of the clip, the fade handle, the volume line, the linked sound and the track header.](/docs-images/en/timeline.webp)

1. **The playhead**: the instant shown in the preview, and where most commands act.
2. **A marker**. See [Tracks, markers and regions](../tracks/#markers).
3. **The ruler**: click or drag on it to move the playhead.
4. **The edge of the clip**: drag it to shorten or lengthen.
5. **The fade handle**, in each top corner.
6. **The volume line**.
7. **The sound** of the video, linked to its picture.
8. **The track header**. See [Tracks](../tracks/#the-track-header).

## Playing and moving around

`key:space` starts and stops playback. The rest depends on how far you want to go:

| Keys | Effect |
| --- | --- |
| `key:left` `key:right` | One frame when stopped, 5 seconds back or 10 forward during playback |
| `key:shift+left` `key:shift+right` | One second |
| `key:ctrl+left` `key:ctrl+right` | The previous or next cut |
| `key:home` `key:end` | The start or the end of the project |
| `key:J` `key:K` `key:L` | Backwards, stop, forwards. Press `key:J` or `key:L` again to go faster, up to 8 times the speed |

Click the time in the playback bar to type where to go: `0:42` jumps there, `+5` moves five seconds ahead, `-5` five seconds back. Click the total duration to see the time that is left instead.

Without the keyboard, use the buttons of the playback bar, or `ui:menu.playback.playPause` and `ui:menu.playback.start` in the `ui:menu.playback` menu. Backwards playback is silent, that is normal.

## Zooming the timeline

- `key:ctrl+wheel`, `key:up` and `key:down`, or `key:plus` and `key:minus`, zoom around the playhead. The magnifiers in the playback bar, and `ui:menu.view.zoomIn` and `ui:menu.view.zoomOut` in the `ui:menu.view` menu, do the same.
- `key:shift+Z` fits the whole project in the window: `ui:menu.view/menu.view.zoomFit`.
- `key:wheel` moves along the timeline, `key:alt+wheel` goes up and down the tracks.

## Selecting clips

| Gesture | Selects |
| --- | --- |
| `key:click` | One clip |
| `key:ctrl+click` | Adds or removes a clip |
| `key:shift+click` | Everything from the last clip to this one |
| `key:dragBackground` | What the box touches |
| `key:ctrl+A`, or `ui:menu.edit/menu.edit.selectAll` | Everything |
| `key:ctrl+shift+A`, or `ui:menu.edit/menu.edit.selectForward` | Everything that ends after the playhead |

`key:esc`, or a click on an empty spot, deselects. A purple outline shows the clips linked to the one you selected.

## Splitting

Put the playhead where you want the cut and press `key:S`, or use `ui:menu.clip/menu.clip.split`.

- If a selected clip is under the playhead, only that one is split, along with its linked sound.
- Otherwise, every clip under the playhead is split, on every track. Lock a track to protect it.

**Nothing happens?** The playhead is not over a clip, or the track is locked.

## Trimming

- **Drag an edge** to shorten the clip, or to bring back what you removed. Nothing is ever lost: the original file is left alone.
- `key:[` and `key:]` bring the start or the end of the selected clip to the playhead.

**The edge refuses to go further?** You have reached the end of the original video. Slow the clip down, or cover the gap with another shot. Images, titles and backgrounds have no such limit.

### Fine adjustments around a cut

These four gestures save many small moves. Hold the keys, then drag:

| Gesture | What it does | When to use it |
| --- | --- | --- |
| `key:ctrl+alt+dragTrimEdge` | Trims, and everything after follows | To shorten a shot without leaving a gap |
| `key:alt+dragTrimEdge` | Moves the cut between two clips that touch | To cut a little earlier or later without changing the total length |
| `key:alt+drag` | Slides the video inside the clip | To keep the place and the length, but show another moment |
| `key:ctrl+dragTrimEdge` | Stretches the clip by changing its speed | To make a shot fill an exact length |

## Moving

Drag a clip along its track, or onto another one. Below the last track, it gets a new one. Press `key:esc` before letting go to cancel.

- `key:,` and `key:.` move the selected clips by one frame, and so do `key:alt+left` and `key:alt+right`.
- `key:alt+shift+left` and `key:alt+shift+right` move them by ten frames.
- `key:alt+up` and `key:alt+down` send them to the track above or below.

### Snapping

Clips stick to cuts, markers, the playhead and the edges of the region. `key:N`, or `ui:menu.view/menu.view.snap`, turns this on or off. `key:shift` inverts it for a single drag, when a clip insists on sticking to the wrong place.

### If two clips overlap

On the same track, the overlap becomes a crossfade: the first clip melts into the second. Two crossed blue lines show it. If you did not want it, drag the second clip further, or press `key:ctrl+Z`.

## Copying

- `key:ctrl+drag` moves a copy and leaves the original in place.
- `key:ctrl+D`, or `ui:menu.clip/menu.clip.duplicate`, puts a copy right after the selection.
- `key:ctrl+C` copies, `key:ctrl+X` cuts, `key:ctrl+V` pastes at the playhead, on the same track. The `ui:menu.edit` menu has them too: `ui:menu.edit.copy`, `ui:menu.edit.cut` and `ui:menu.edit.paste`.
- `key:ctrl+shift+V`, or `ui:menu.edit/menu.edit.pasteInsert`, pastes and pushes everything after the playhead to make room.

A plain paste can land on top of what is already there. If it does, undo and paste with room made for it.

## Deleting and closing gaps

- `key:del` deletes and leaves the space empty. The other clips stay put.
- `key:shift+del`, or `ui:menu.clip/menu.clip.rippleDelete`, deletes and brings what follows closer.
- `key:ctrl+backspace`, or `ui:menu.edit/menu.edit.closeGap`, closes the gap under the playhead.
- A right click in the gap offers `ui:ctx.timeline.closeGap` as well.

By default, only the track you are working on closes up. If the other tracks drift out of step, set `ui:preferences.ripple` to `ui:preferences.ripple.all` in [Preferences](../preferences/#general).

## Undoing

`key:ctrl+Z` goes back, up to 50 steps, and `key:ctrl+shift+Z` or `key:ctrl+Y` comes forward again. The same commands are in the `ui:menu.edit` menu: `ui:menu.edit.undo` and `ui:menu.edit.redo`. The list is emptied when you close the tab.
