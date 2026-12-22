---
title: Solving a problem
nav: Troubleshooting
description: Choppy playback, missing sound, a lost file, an export that fails, and where to start.
---

## The editor does not open

SelfCut needs a recent browser. Update Chrome or Edge, or use Safari 16.4 and later.

## Playback is choppy

1. Lower `ui:preview.quality.title` in the preview. The export keeps its full quality.
2. If a banner says that graphics acceleration is disabled, turn it on in the browser settings, then reload the page. This is the most common cause.
3. Close other tabs that are playing video.

## A clip has no sound

- Is the track muted, or is another one soloed?
- Does the clip carry a speed ramp? It turns the sound off.
- Does the `ui:library.tab.media` tab offer `ui:library.audio.activate`? The track has to be [converted](../import/) first.

## A source is disconnected

The file was moved or renamed, or the browser lost the right to read it. See [Reconnecting files](../projects/).

## A video arrives without a picture

Your browser cannot read this kind of picture. Try another browser, or convert the video to H.264 before importing it. The optional Companion can also [convert it for you](../native-formats/).

## The transcript is poor

Pick the language by hand and use a larger model. More advice in [Adding subtitles](../subtitles/).

## The export is slow or stops

- Check graphics acceleration, as for playback.
- Try a lower resolution, or an H.264 preset rather than H.265 or AV1.
- Free up disk space: a 4K export can weigh several gigabytes.
- Export a short region to find out whether one passage is causing it.

## The Companion does not connect

First, check that it is installed: its icon shows next to the clock, or in the menu bar on a Mac.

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

If the editor stops, use `ui:crash.save` before reloading. Your project is still in memory.

## Reporting a problem

Open an issue on [GitHub](https://github.com/Alegzandr/selfcut/issues) with your browser, its version and what you were doing. Do not attach a personal video: the page is public.
