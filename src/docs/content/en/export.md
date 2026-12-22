---
title: Exporting a video
nav: Exporting
description: Choose the right preset, check before you publish, and understand what each option does.
---

`key:ctrl+E` opens the export window. It starts with a question: what is this file for?

- `ui:export.door.publish` makes a finished video, ready to post.
- `ui:export.door.handoff` prepares what someone needs to carry on the edit elsewhere. That side has [its own page](../handoff/).

![The export window: the two purposes at the top, the presets, the name of the file, the box that reads through the edit, and the button that starts.](/docs-images/en/export.webp)

## Making the file

1. Press `key:ctrl+E`, or the purple `ui:menu.file.export` button.
2. Choose a preset. When in doubt, take the one in Full HD 1080p.
3. Read the `ui:review.title` box.
4. Type a name in `ui:export.fileName` if you want one of your own.
5. Press the button at the bottom, then choose where the file goes.
6. At the end, the window gives the name of the file. `ui:export.newExport` goes back to the presets, to make another version.

**The button does nothing?** `msg:errors.export.emptyProject`

## Choosing a preset

Presets follow the format of the project. A 9:16 edit therefore offers TikTok, Reels and Shorts.

- `ui:export.group.social`: from 720p to 4K. When in doubt, take Full HD 1080p.
- `ui:export.group.custom`: more specific uses.
- `ui:export.group.audio`: the mix alone, as an MP3.

| Custom preset | When to choose it |
| --- | --- |
| `ui:export.preset.hevc1080.label` | Same picture, about half the file size. Plays on Apple devices and recent Windows |
| `ui:export.preset.av1_1080.label` | The smallest file. Slower to make |
| `ui:export.preset.cinema24.label` | A film cadence, whatever the footage |
| `ui:export.preset.light1080.label` | Sending through a messaging app or by email |

The frame rate follows your footage, unless the preset sets one. If your browser cannot make H.265 or AV1, the file comes out in H.264.

A higher number of pixels does not improve small footage: a video filmed in 1080p gains nothing from a 4K export.

### A box named Force, with a number of frames

It shows when the preset allows more frames per second than your footage has. The extra frames are copies: only animated movements, such as a zoom or a moving title, look smoother. Leave it off in most cases.

### Exporting the sound alone

`ui:export.group.audio` makes an MP3 in three sizes. 320 for music, 192 for a podcast, 128 for a very light file.

With the optional Companion, `ui:export.group.custom` can also list formats encoded by your graphics chip. See [Native exports](../native-formats/).

## Before you publish

The `ui:review.title` box reads through the edit and points out what people would notice once it is online:

- a missing source file,
- a black gap between two clips,
- a text placed under the app's buttons,
- a shot that does not fill the frame,
- a video without subtitles,
- platform loudness switched off.

Each remark has its button, which fixes it or takes you to the right place: `ui:review.action.reconnect`, `ui:review.action.goTo`, `ui:review.action.moveText`, `ui:review.action.show`, `ui:review.action.fill`, `ui:review.action.captions` or `ui:review.action.loudness`. You can also ignore them: only a missing source file prevents the export.

## Platform loudness

`ui:export.normalize` brings the whole mix to the level most platforms play at. Your video sounds neither quieter nor louder than its neighbours. The balance between your tracks does not change, and SelfCut remembers your choice.

At the end, the window tells you how much the volume moved. If it stops short of the target, a few very loud moments are in the way: apply `ui:inspector.audioFx.leveler` to the voice, as explained in [Adjusting the sound](../audio/#effects).

## Exporting only a passage

1. Put the playhead where the passage starts and press `key:I`.
2. Go to its end and press `key:O`.
3. Open the export with `key:ctrl+E`. `ui:export.regionOnly` is already ticked, with the length of the passage.

Untick it to export the whole video without losing the region. `msg:errors.export.emptyRegion` means that the edit became shorter: set the region again.

## While it renders

Everything is computed on your machine: a faster one finishes sooner. The preview shows the progress, with the time elapsed and the time left.

- Keep the tab open.
- `key:esc` does not stop a render in progress, to avoid accidents. The `ui:export.cancel` button does.
- On Chrome and Edge, you choose where the file goes at the start. Elsewhere, it lands in your downloads.
- `msg:export.fallback.oneEncoder` or `msg:export.fallback.softwareEncoder` is not an error: SelfCut found another way, and the file will be complete.

If the export fails, see [The export is slow or stops](../troubleshooting/#the-export-is-slow-or-stops).

## Checking the result

Watch the file once from beginning to end before posting it, on a phone if it is meant for phones. Listen with headphones and then without.

If something is wrong, close the window, correct the edit and export again: your project did not move.
