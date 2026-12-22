---
title: Importing media
nav: Importing
description: Accepted formats, the ways to add files, and what to do when an audio track stays silent.
---

## Adding files

There are three ways in, depending on what you want to do:

- **Onto the timeline**: the file is imported and placed where you drop it. Several files follow each other end to end.
- **Anywhere else in the window**: the file joins the `ui:library.tab.media` tab and waits.
- `ui:menu.file/menu.file.import` opens the file picker.

A file that is already in the library is not imported twice.

## Accepted formats

| Type | Formats |
| --- | --- |
| Video | MP4, M4V, MOV, WebM, MKV, TS, MTS, M2TS, 3GP |
| Audio | MP3, WAV, M4A, AAC, OGG, Opus, FLAC, WebA |
| Image | PNG, JPEG, WebP, AVIF, BMP, SVG, GIF (first frame only) |
| Subtitles | SRT, WebVTT, ASS, SSA |

An image lasts five seconds by default, and stretches as far as you like.

Two `.mp4` files are not always alike: if your browser cannot read the picture of a video, only its sound is imported, and a message tells you. If you use the Companion, it [converts the file](../native-formats/) instead.

## A video and its audio

A video with sound becomes one picture clip and one clip per audio track, linked together. They move, split and get deleted as one. To treat them separately, use `ui:menu.clip/menu.clip.unlink`.

## An audio track to activate

Browsers do not read some sound formats, such as AC-3, E-AC-3 or DTS, common in films. The track then appears in the `ui:library.tab.media` tab with an `ui:library.audio.activate` button, which converts it on your machine.

The first conversion downloads a 32 MB converter, then reads the whole file. On a long recording, expect several minutes. You can keep editing in the meantime.

## Subtitles inside the file

If a video contains subtitle tracks, the `ui:library.tab.media` tab offers to import them as clips. Image-based subtitles, common on discs, are not text and cannot be converted.

## Link or copy

On Chrome and Edge for desktop, SelfCut reads your files where they are, without duplicating them. A large shoot takes no extra space, but a file you move or rename has to be reconnected. Other browsers keep a copy in their own storage.

The choice is in `ui:menu.edit/menu.edit.preferences`, on the `ui:preferences.tab.data` tab. See [Projects and storage](../projects/).
