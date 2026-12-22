---
title: Handing the edit to an editor
nav: To Premiere or Resolve
description: Prepare a folder with the timeline, the sound and the footage for Premiere Pro or DaVinci Resolve.
---

You rough it out in SelfCut and someone else finishes? Open the export with `key:ctrl+E`, then choose `ui:export.door.handoff`.

## The editing folder

Choose `ui:handoff.folder.label`, then press `ui:handoff.cta`. It produces a ZIP archive that contains:

- **the timeline**, with the cuts, the tracks, the speeds and the levels,
- **one WAV file per audio track**, 24-bit and 48 kHz, all lined up from the start,
- **the footage** the edit uses,
- **a README file** that sums this up for the person receiving it.

If your editor already has the original files, untick `ui:handoff.includeRushes`. The timeline will find them by name. Do the same if you see `msg:errors.handoff.tooLarge`

To hand over only a passage, [set a region](../export/#exporting-only-a-passage) first.

## Opening it

Unpack the archive first.

- **Premiere Pro**: File menu, Import, then the `.xml` file.
- **DaVinci Resolve**: File menu, Import, Timeline, then the `.xml` file.

When the application asks for the media, point it to one file in the footage folder. The others follow.

**A clip stays offline?** Its file was renamed after the export. Give it back its original name: that is how the timeline recognises it.

## What does not carry over

Not everything carries over from one program to another. Left out:

- titles, colours and shapes,
- clips with a speed ramp,
- framing, colours, effects, areas and transitions.

Export a video master as well, so that your editor can see the intended result.

## The sound stays raw

On this side of the export, nothing is normalized: the volumes are those of the timeline. The final mix belongs to your editor.

## Video masters

For a picture that will be graded or edited again, `ui:export.group.handoff` offers files much heavier than the ones made for posting:

- `ui:export.preset.ultra4k.label` for archiving and grading,
- `ui:export.preset.master1080.label` for a 1080p with almost no loss,
- `ui:export.preset.smooth120.label` to keep a high frame rate and slow it down later.

If your editor asks for ProRes or DNxHR, the optional Companion adds them to this list. See [Native exports](../native-formats/).
