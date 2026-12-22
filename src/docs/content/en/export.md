---
title: Exporting a video
nav: Exporting
description: Choose the right preset, check before you publish, and understand what each option does.
---

`key:ctrl+E` opens the export window. It starts with a question: what is this file for?

- `ui:export.door.publish` makes a finished video, ready to post.
- `ui:export.door.handoff` prepares what someone needs to carry on the edit elsewhere. That side has [its own page](../handoff/).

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

The frame rate follows your footage, unless the preset sets one. If your browser cannot encode H.265 or AV1, the file comes out in H.264.

With the optional Companion, `ui:export.group.custom` can also list formats encoded by your graphics chip. See [Native exports](../native-formats/).

## Before you publish

The `ui:review.title` box reads through the edit and points out what people would notice once it is online:

- a missing source file,
- a black gap between two clips,
- a text placed under the app's buttons,
- a shot that does not fill the frame,
- a video without subtitles,
- platform loudness switched off.

Each remark has its button, which fixes it or takes you to the right place.

## Platform loudness

`ui:export.normalize` brings the whole mix to the level most platforms play at. Your video sounds neither quieter nor louder than its neighbours. The balance between your tracks does not change.

## Exporting only a passage

Set a region with `key:I` and `key:O`, then tick `ui:export.regionOnly` in the export window.

## While it renders

Everything is computed on your machine: a faster one finishes sooner. The preview shows the progress.

- Keep the tab open.
- `key:esc` does not stop a render in progress, to avoid accidents. The `ui:export.cancel` button does.
- On Chrome and Edge, you choose where the file goes at the start. Elsewhere, it lands in your downloads.
