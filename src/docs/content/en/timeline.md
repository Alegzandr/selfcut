---
title: Cutting on the timeline
nav: The timeline
description: Split, trim, move, close gaps and organise tracks.
---

## Getting around

`key:space` starts and stops playback. `key:J`, `key:K` and `key:L` work as they do in other editors: back, stop, forward. Press `key:J` or `key:L` again to go faster, up to eight times the speed.

When stopped, the left and right arrows move by one frame. With `key:ctrl`, they jump from cut to cut.

The wheel scrolls the timeline, `key:ctrl` and the wheel zoom. `key:shift+Z` shows the whole project.

## Splitting and trimming

- `key:S` splits the selected clips at the playhead. With nothing selected, it splits every clip under it.
- Drag the edge of a clip to shorten it, or to bring back what you cut. Nothing is ever lost: the original file is left alone.
- `key:[` and `key:]` bring the start or the end of the clip to the playhead.
- `key:alt` and drag slides the take inside the clip, without changing its place or its length.

## Deleting and closing up

- `key:del` deletes and leaves the space empty. The other clips stay put.
- `key:shift+del` deletes and brings what follows closer.
- `key:ctrl+backspace` closes the gap under the playhead.

By default, only the current track closes up. To shift every track together, change `ui:preferences.ripple` in `ui:menu.edit/menu.edit.preferences`.

## Moving and copying

Drag a clip to move it, including to another track. With `key:ctrl`, you move a copy. `key:ctrl+shift+V` pastes at the playhead and pushes what follows to make room.

Snapping lines clips up with cuts, markers and the playhead. `key:N` turns it on or off, and `key:shift` inverts it for a single drag.

## Tracks

Add as many tracks as you need with `ui:menu.insert/menu.insert.videoTrack` and `ui:menu.insert/menu.insert.audioTrack`, or drop a clip outside the existing ones. The top video track sits in front of the others.

Each track header lets you mute the sound, hide the picture, lock the track and set its volume or opacity. A right click opens the rest: solo, rename, move, apply effects.

## Markers and region

- `key:M` adds a marker. Double-click it to name it. Keys 1 to 9 jump straight to each one.
- `key:I` and `key:O` set a region. `key:Q` loops it, and the export can be limited to it.

## Nesting clips

`key:ctrl+shift+C` gathers the selected clips into a single one, the nest. You can then frame it, add an effect or change its speed in one go. Double-click it to edit what is inside, and use `ui:menu.clip/comp.up` to leave. The same nest can be used several times: a change applies everywhere.
