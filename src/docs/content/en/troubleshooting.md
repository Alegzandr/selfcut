---
title: Solving a problem
nav: Troubleshooting
description: Choppy playback, missing sound, a lost file, an export that fails, and where to start.
---

## The editor does not open

SelfCut needs a recent browser feature, WebCodecs. Update Chrome or Edge, or use Safari 16.4 and later.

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

The browser cannot decode its codec. The import message names it. Try another browser, or convert the video to H.264 before importing it.

## The transcript is poor

Pick the language by hand and use a larger model. More advice in [Adding subtitles](../subtitles/).

## The export is slow or stops

- Check graphics acceleration, as for playback.
- Try a lower resolution, or an H.264 preset rather than H.265 or AV1.
- Free up disk space: a 4K export can weigh several gigabytes.
- Export a short region to find out whether one passage is causing it.

## An unexpected error

If the editor stops, use `ui:crash.save` before reloading. Your project is still in memory.

## Reporting a problem

Open an issue on [GitHub](https://github.com/Alegzandr/selfcut/issues) with your browser, its version and what you were doing. Do not attach a personal video: the page is public.
