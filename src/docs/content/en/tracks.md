---
title: Tracks, markers and regions
nav: Tracks, markers, region
description: Organise the edit in layers, mute or lock a track, leave notes on the timeline and work on one passage.
---

## How tracks work

Tracks are layers. The video track at the top covers the ones below it, so a title or an inserted shot goes above the main footage. Audio tracks are all heard together, whatever their order.

- `ui:menu.insert/menu.insert.videoTrack` and `ui:menu.insert/menu.insert.audioTrack` add one. The buttons below the last track do the same.
- Dropping a clip below the last track also creates one, of the right kind.
- Adding a text, a shape or a background creates a track on top if there is no free room.

**A shot hides everything?** It is on a track above and fills the frame. Move its track down, shrink it, or lower its opacity.

## The track header

![The header of a video track, its controls numbered from the arrow that unfolds the keyframes to the level meter.](/docs-images/en/track.webp)

1. `ui:track.expand`: shows the [keyframes](../animation/) under the clips. `key:E` does it for the selected clips.
2. `ui:track.mute`: the track is no longer heard.
3. `ui:track.solo`: only this track is heard. Several can be in solo at once.
4. `ui:track.hide`: its picture disappears, from the export too. Video tracks only.
5. `ui:track.lock`: nothing on it can be selected, moved or cut.
6. `ui:track.fx.open`: [effects on the whole track](../effects/#effects-on-a-whole-track).
7. `ui:track.more`: the same menu as a right click.
8. `ui:a11y.track.volume`, on top of the volume of each clip. A double-click returns to 0 dB.
9. `ui:a11y.track.opacity`, to make everything on the track see-through.
10. The level meter. A red dot means [clipping](../audio/#the-meter).

Muting, soloing and hiding also apply to the exported file. Check them if something is missing from the final video.

## The track menu

Right-click a header to find:

- `ui:track.rename`, or double-click the name. "Voice", "Music" and "Titles" are easier to read than V1, V2 and A1.
- `ui:track.moveUp` and `ui:track.moveDown`, to change what covers what.
- `ui:ctx.track.captions` and `ui:ctx.track.balanceVolume`, to handle every clip of the track at once.
- `ui:track.delete`, which removes the track with its clips. `key:ctrl+Z` brings it back.

## Changing the height of the tracks

The `ui:timeline.trackHeight.label` button, in the playback bar, offers `ui:timeline.trackHeight.compact`, `ui:timeline.trackHeight.default` and `ui:timeline.trackHeight.tall`. Compact shows more tracks at once, tall shows the waveform better. Compact headers leave out the opacity and the level meter: choose a taller size to get them back.

## Markers

A marker is a note stuck to an instant: a beat of the music, a mistake to come back to, the start of a chapter.

- `key:M`, or `ui:menu.insert/menu.insert.marker`, places one at the playhead, even during playback.
- **Name it**: double-click it and type.
- **Move it**: drag it.
- **Colour or delete it**: right-click it. Six colours are available.
- **Go to it**: click it, press `key:1` to `key:9`, or use `key:shift+M` and `key:ctrl+shift+M` for the next and the previous one. The `ui:menu.playback` menu has them as `ui:menu.playback.nextMarker` and `ui:menu.playback.prevMarker`.

Clips snap to markers: tap `key:M` in time with the music, then drop each cut on a beat. A right click on the timeline offers `ui:ctx.timeline.removeAllMarkers`. Markers never appear in the exported video.

## Working on one passage

A region marks out a passage, between two yellow corners at the top of the timeline.

1. Press `key:I` at the start of the passage and `key:O` at the end. You can also drag across the top bar.
2. Press `key:Q`, or the loop button in the playback bar, to play it over and over.
3. Drag a corner to adjust it.

- Double-click a clip to make a region of its exact length.
- Click the top bar to remove the region.
- With a region, the export window offers to [render only that passage](../export/#exporting-only-a-passage).

The same commands are in the `ui:menu.playback` menu: `ui:menu.playback.regionIn`, `ui:menu.playback.regionOut` and `ui:menu.playback.loop`.
