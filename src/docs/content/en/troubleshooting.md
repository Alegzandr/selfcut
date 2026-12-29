---
title: Solving a problem
nav: Troubleshooting
description: Every message SelfCut can show and what to do about it, plus choppy playback, missing sound, a lost file or an export that fails.
---

You see a message and wonder what it wants from you? Search this page for its first words with `key:ctrl+F`.

## The editor does not open

| Message | What to do |
| --- | --- |
| `msg:unsupported.title` | Your browser is too old or cannot work with video. Update Chrome or Edge, or use Safari 16.4 and later |
| `msg:errors.app.staleBuild` | Reload the page. Your project is saved |

## Playback is choppy

1. Lower `ui:preview.quality.title` in the preview. The export keeps its full quality.
2. Look for this banner, the most common cause: `msg:gpu.softwareRendering` In Chrome and Edge, the setting is under System and mentions graphics acceleration.
3. Close other tabs that are playing video.

## A clip has no sound

- Is the track muted, or is another one soloed?
- Is the volume of the preview, at the top right, on mute?
- Does the clip carry a speed ramp? It turns the sound off.
- Does the `ui:library.tab.media` tab offer `ui:library.audio.activate`? The track has to be [converted](../import/#an-audio-track-to-activate) first.

`msg:errors.audio.outOfMemory`

The file is very long. Closing the other tabs is usually enough. Otherwise, split the video into shorter files before importing it.

`msg:errors.volume.balance.none` The clips you selected hold no sound, or a silence. `msg:errors.volume.balance.failed` Try again with fewer clips.

## When a file does not come in

| Message | What to do |
| --- | --- |
| `msg:errors.media.unsupportedFormat` | SelfCut does not know this kind of file. See the [accepted formats](../import/#accepted-formats) |
| `msg:errors.media.importFailed` | The file is damaged or incomplete. Check that it plays elsewhere, then copy it again from the camera or the phone |
| `msg:errors.media.noTrack` | The file has the name of a video but holds neither picture nor sound |
| `msg:errors.media.invalidDuration` | The recording was probably interrupted. Open it in another player and save it again |
| `msg:errors.media.converterUnavailable` | Check your connection and import again: this format needs a tool that is downloaded the first time |
| `msg:errors.media.noCues` | The subtitle file is empty, or its times are unreadable. Open it in a text editor to check |

## A video arrives without a picture

Your browser cannot read this kind of picture. The message begins like `msg:errors.media.videoAudioOnly` or `msg:errors.media.undecodableVideo`

Try another browser, or convert the video to H.264 before importing it. The optional Companion can also [convert it for you](../native-formats/).

## A track cannot be converted

`msg:errors.media.transcodeFailed` or `msg:errors.media.subtitleFailed` means the conversion stopped before the end. Close other tabs to free some memory and start again. If it fails twice, the track is damaged in the file.

For subtitles marked `ui:library.subtitles.bitmap`, no conversion is possible: they are pictures of text. Look for an `.srt` file of the same video.

## A source is disconnected

The preview shows `msg:preview.disconnected`, and a banner says one of these:

- `msg:restore.disconnected_other` The file was moved, renamed or deleted. See [Reconnecting files](../projects/#reconnecting-files).
- `msg:restore.linked.needsAccess_other` The file is where it should be, but the browser wants your agreement again. See [Allowing access after a restart](../projects/#allowing-access-after-a-restart).
- `msg:storage.folder.denied` Answer yes this time, or connect the external drive that holds the folder.

## Your work is not being saved

`msg:errors.persistence.saveFailed`

1. Press `ui:save.failing.action`, or `key:ctrl+S`, to put the project in a file.
2. [Free up some space](../projects/#freeing-up-space).
3. Check that you are not in a private window.

`msg:errors.project.saveFailed` The place you chose refused the file. Save it in another folder.

## The transcript is poor

Pick the language by hand and use a larger model. More advice in [Adding subtitles](../subtitles/#getting-a-better-result).

| Message | What to do |
| --- | --- |
| `msg:errors.captions.download` | Check your connection, then press the button again. A company or school network may block the download |
| `msg:errors.captions.storage` | [Free up some space](../projects/#freeing-up-space), or pick a smaller model |
| `msg:errors.captions.failed` | Reload the page and pick a smaller model |
| `msg:subtitles.noSpeech` | The clip holds no voice, or it is very faint. Check the audio track |
| `msg:errors.subtitles.empty` | There is no text on the timeline yet |
| `msg:errors.subtitles.exportFailed` | Save the file in another folder |

## A preset or a look is refused

- `msg:errors.preset.invalidFile` Choose a `.sfx` file made by SelfCut.
- `msg:errors.preset.futureVersion` Reload the page to get the latest version.
- `msg:errors.preset.saveFailed` Save it in another folder.
- `msg:preset.rejected` It holds settings for the picture and your clip only has sound, or the other way round.
- `msg:track.fx.rejected` An audio effect goes on an audio track, a video effect on a video track. Zooms only go on a clip.
- `msg:errors.lut.invalid` Choose a `.cube` file. Other kinds of looks are not read.
- `msg:errors.lut.unreadable` The file has moved, or is still being downloaded.

## The export is slow or stops

- Check graphics acceleration, as for playback.
- Try a lower resolution, or an H.264 preset rather than H.265 or AV1.
- Free up disk space: a 4K export can weigh several gigabytes.
- Export a short region to find out whether one passage is causing it.

| Message | What to do |
| --- | --- |
| `msg:errors.export.emptyProject` | Put at least one clip on the timeline |
| `msg:errors.export.emptyRegion` | Clear the region with a click on the bar at the top of the timeline, or set it again |
| `msg:errors.export.noAudibleAudio` | Everything is muted, or there is no sound at all |
| `msg:errors.export.disconnectedSources` | [Reconnect the files](../projects/#reconnecting-files) |
| `msg:errors.export.storageTooSmall` | Free up space on the disk, or export in 1080p |
| `msg:errors.export.storageFull` | The same: the file grew larger than expected |
| `msg:errors.export.tooLargeForMemory` | Use Chrome or Edge, or export in several regions |
| `msg:errors.export.videoEncoderUnsupported` | Choose 1080p rather than 4K, or change browser |
| `msg:errors.export.encoderStalled` | Reload the page first: it is often enough |
| `msg:errors.export.audioMixFailed` | Close the other tabs and export again |
| `msg:errors.handoff.tooLarge` | Untick the box and send the footage separately |

If the message only says that the export failed, or that the browser refused to copy something, reload the page and export again. Your project is saved. If it happens again, [report it](../troubleshooting/#reporting-a-problem).

`msg:errors.export.canceled` You stopped it yourself: there is nothing to fix.

## The Companion does not connect

First, check that it is installed: open SelfCut Companion yourself, and its icon shows next to the clock, or in the menu bar on a Mac.

- "`ui:companion.phase.blocked`": click the icon to the left of the address, open the site settings, and allow access to the local network or to apps on this device. Then press `ui:companion.retry`.
- The browser no longer offers to open it: open SelfCut Companion yourself, like any other app, then press `ui:companion.connect` again.
- "`ui:companion.phase.incompatible`": quit the Companion from its icon, reload SelfCut, and connect again.
- You are using Safari: it does not allow this connection. Use Chrome or Edge.

In the meantime, everything else in SelfCut works as usual.

## ProRes and DNxHR are missing

They need ffmpeg, a free tool. [Install it](../native-formats/), then open `ui:menu.edit/menu.edit.companion` again. The two formats that use your graphics chip only appear if yours can produce them.

## An agent cannot work on a project

- It does not see the project you have open: check that the Companion is connected, and that `ui:companion.access` is not set to `ui:companion.access.off`.
- It sees it but cannot change it: the setting is on `ui:companion.access.view`.
- It cannot open a project file by itself: this needs Chrome, Edge or Brave on your computer.
- It cannot find your videos: put them in your user folder, outside hidden folders.

## Getting back a project an agent changed

In the project you have open, press `key:ctrl+Z` until you are back where you were.

For a project file, the Companion kept a copy from before the agent's first change. Open this folder and look for the name of your project:

| System | Folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\SelfCut Companion\backups` |
| macOS | `~/Library/Application Support/SelfCut Companion/backups` |
| Linux | `~/.local/state/selfcut-companion/backups` |

On Windows, paste this line in the address bar of the File Explorer. On a Mac, use Go, Go to Folder in the Finder.

## An unexpected error

A message that begins with `msg:errors.app.unexpected` does not stop your work. Save with `key:ctrl+S`, then reload the page if something behaves oddly.

If the editor stops, use `ui:crash.save` before anything else. Your project is still in memory.

1. `ui:crash.retry` often brings it back.
2. Otherwise, `ui:crash.reload`.
3. If it stops again on the same project, open the copy you have just saved.

## Reporting a problem

Open an issue on [GitHub](https://github.com/Alegzandr/selfcut/issues) with your browser, its version, the exact message and what you were doing. Do not attach a personal video: the page is public.
