---
title: Native exports and conversion
nav: Native formats
description: Export in ProRes and DNxHR, use your graphics chip, and import files the browser cannot read.
---

This page needs the [Local Companion](../companion/), on a computer. Everything described in [Exporting a video](../export/) works without it.

## Install ffmpeg first

These features rely on ffmpeg, a free tool that you install yourself. It unlocks the formats below and the conversion of files.

| System | What to do |
| --- | --- |
| Windows | Open the Terminal application and paste `winget install ffmpeg` |
| macOS | With [Homebrew](https://brew.sh), paste `brew install ffmpeg` in Terminal |
| Linux | Install ffmpeg from your software manager |

Then open `ui:menu.edit/menu.edit.companion`. The `ui:companion.formats` line shows what your computer can write:

- A list of formats: everything is ready.
- `ui:companion.formats.noFfmpeg`\
  Install ffmpeg as above, then close the panel and open it again. If the message stays, quit the Companion from its icon and connect again.
- `ui:companion.formats.none`\
  ffmpeg is there but cannot write any of these formats. Install it again as above, to get a complete version.

## Which format to choose

| Format | When to choose it |
| --- | --- |
| `ui:export.native.prores422hq.label` | The usual master for Premiere Pro, DaVinci Resolve and Final Cut |
| `ui:export.native.dnxhr_hq.label` | The same job, for Avid |
| `ui:export.native.prores4444.label` | Full colour resolution, for keying and heavy grading |
| `ui:export.native.hevc_hw.label` | A finished video, when the browser is slow at H.265 |
| `ui:export.native.h264_hw.label` | A finished video, when the browser is slow at H.264 |

ProRes and DNxHR work on every computer. Their files are very large. The last two depend on your graphics chip, so you only see them if yours can do it.

## Exporting

1. Press `key:ctrl+E`.
2. For ProRes or DNxHR, choose `ui:export.door.handoff`. For the last two, choose `ui:export.door.publish`, then `ui:export.group.custom`.
3. Pick the format, then the resolution, from 720p to 4K.
4. Start the export. If the Companion is not open, you see `ui:export.native.starting` while SelfCut opens it.
5. Keep the tab open until the end: the picture is still made there.

The picture and the sound are the same as with any other export. `ui:export.cancel` stops the render and leaves no unfinished file behind.

The formats appear once SelfCut has been connected to the Companion. Before that, one line takes their place, with a link to the panel: `ui:export.native.quiet`

## If the export stops

- `ui:export.native.unavailable`\
  Open the Companion yourself, then start the export again.
- `ui:export.native.lost`\
  It was closed during the render. Start the export again.
- If the message says that the Companion could not finish the file, it also gives the reason. The most common is a full disk: a few minutes of ProRes in 4K take tens of gigabytes.
- `ui:export.native.revealFailed`\
  Open the folder from the Companion's icon, with **Open renders folder**.

In every case your project is untouched, and the other formats in the list still work.

## Where the file goes

Into the `SelfCut/Renders` folder, in your videos folder. When the export ends, `ui:export.native.reveal` takes you to it. A file is never replaced: if the name is taken, the new one gets a number.

## Importing what the browser cannot read

You have nothing to do. When SelfCut cannot read the picture of a file, a ProRes clip for example, the Companion converts it during the import. A message with the name of the file and a percentage shows the progress. `ui:companion.cancel` stops the conversion, and the file is then imported as if there were no Companion.

The browser tries on its own first, which can take a moment the first time. A long file can take several minutes.

Your project receives a copy made for editing. Your original file does not change, but the export starts from the copy. For the best possible master, give your editor [the editing folder](../handoff/) and your original files.

If the file still arrives without its picture, check that the Companion is connected and that ffmpeg is installed. If both are fine, the file is probably damaged or protected: try to play it in another program.
