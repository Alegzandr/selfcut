---
title: Importing media
nav: Importing
description: Accepted formats, the ways to add files, the media library, and what to do when a file is refused or stays silent.
---

## Adding files

There are three ways in, depending on what you want to do:

- **Onto the timeline**: the file is imported and placed where you drop it. Several files follow each other end to end.
- **Anywhere else in the window**: the file joins the `ui:library.tab.media` tab and waits.
- `ui:menu.file/menu.file.import` opens the file picker, and the files join the library.

A file that is already in the library is not imported twice: a message says so, and the one you have stays.

## Working from the library

The `ui:library.tab.media` tab keeps everything the project can use, whether it is on the timeline or not.

- **Drag a card** to the timeline: the clip lands exactly where the outline shows it. Below the last track, it gets a track of its own.
- `ui:library.add`, the plus on the card, puts the file after the last clip of the first track that suits it.
- `ui:library.remove` takes the file out of the project, along with every clip that uses it. The file on your disk is not touched, and `key:ctrl+Z` brings it all back.
- A right click on the card, then `ui:library.replaceSource`, swaps a file for another one without redoing the edit, for example a corrected version of the same shot.

> Deleting a clip from the timeline does not remove its file from the library. You can always use it again.

## Accepted formats

| Type | Formats |
| --- | --- |
| Video | MP4, M4V, MOV, WebM, MKV, TS, MTS, M2TS, 3GP |
| Audio | MP3, WAV, M4A, AAC, OGG, Opus, FLAC, WebA |
| Image | PNG, JPEG, WebP, AVIF, BMP, SVG, GIF (first frame only) |
| Subtitles | SRT, WebVTT, ASS, SSA |

An image lasts five seconds by default, and stretches as far as you like.

## If a file is refused

Two `.mp4` files are not always alike: if your browser cannot read the picture of a video, only its sound is imported, and a message tells you. If you use the Companion, it [converts the file](../native-formats/) instead.

If nothing comes in at all, the message says why. [Troubleshooting](../troubleshooting/#when-a-file-does-not-come-in) goes through each of them.

## A video and its audio

A video with sound becomes one picture clip and one clip per audio track, linked together. They move, split and get deleted as one. To treat them separately, see [Linking picture and sound](../audio/#linking-picture-and-sound).

## An audio track to activate

Browsers do not read some sound formats, such as AC-3, E-AC-3 or DTS, common in films. The track then appears in the `ui:library.tab.media` tab with an `ui:library.audio.activate` button, which converts it on your machine.

The first conversion downloads a 32 MB converter, then reads the whole file. On a long recording, expect several minutes. You can keep editing in the meantime. If a file holds many tracks, a window lets you choose which ones to bring in.

## Subtitles inside the file

If a video contains subtitle tracks, the `ui:library.tab.media` tab offers to import them as clips. Image-based subtitles, common on discs, are not text and cannot be converted.

## Link or copy

On Chrome and Edge for desktop, SelfCut reads your files where they are, without duplicating them. A large shoot takes no extra space, but a file you move or rename has to be reconnected. Other browsers keep a copy in their own storage.

The choice is in `ui:menu.edit/menu.edit.preferences`, on the `ui:preferences.tab.data` tab. See [Projects and storage](../projects/).
