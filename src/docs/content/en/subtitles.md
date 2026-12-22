---
title: Adding subtitles
nav: Subtitles
description: Transcribe a voice automatically, correct it, style it, and import or export SRT files.
---

## Generating them

![The Subtitles tab: the language, the button that starts the transcription, then the list of cues with their times. The current one shows on the picture.](/docs-images/en/subtitles.webp)

1. Right-click the header of the track where someone speaks and choose `ui:ctx.track.captions`. For a single clip, select it and choose `ui:menu.clip/menu.clip.captions`.
2. In the `ui:inspector.tab.subtitles` tab, set `ui:subtitles.language`.
3. Press `ui:subtitles.generate`.

Each phrase becomes a text clip, timed to the voice, on a track of its own above the footage. You can keep editing while it works, and stop it with the cross next to the progress bar.

The transcription runs on your machine. The model is downloaded the first time, which can take a few minutes, then stays in the browser. The sound is not sent anywhere.

> Select the picture **or** its sound, not both: a passage selected twice is transcribed twice.

## Choosing the model

The model is what listens and writes. `ui:menu.edit/menu.edit.preferences`, tab `ui:preferences.tab.captions`, is where you pick one, download it ahead of time or delete it.

| Model | Download | Good to know |
| --- | --- | --- |
| Tiny | 155 MB | Fast, for a very clear voice |
| Base | 290 MB | A notch more accurate |
| Small | 970 MB | A good middle ground |
| Large v3 turbo | about 800 MB | The most accurate, needs graphics acceleration |

SelfCut checks your machine and marks each model: `ui:captions.models.fit.recommended`, `ui:captions.models.fit.usable`, `ui:captions.models.fit.slow` or `ui:captions.models.fit.unsupported`. On a phone, only the light models are offered, in a smaller version, and only if the device can handle them.

## Getting a better result

- **Pick the language yourself.** Automatic detection can get it wrong on difficult audio, and the whole transcript suffers.
- **Use a larger model.** Nothing else changes the result as much.
- **Leave `ui:subtitles.enhance` off**, unless the recording really is too quiet or too boomy. On decent sound, it costs accuracy.
- If your source has several tracks, select the one with the voice in `ui:subtitles.audioTrack`.

Transcribing a passage that already has subtitles offers to replace the old ones.

**`ui:subtitles.noSpeech`?** The clip holds music or silence, the wrong audio track is selected, or the voice is very faint. Raising the volume of the clip changes nothing here: try `ui:subtitles.enhance`.

## Correcting and styling

The `ui:inspector.tab.subtitles` tab lists the cues, in order.

- **Correct**: click the text and type.
- **Retime**: click the start or the end time and type another one, or drag the edges of the clip on the timeline.
- **Go to a cue**: click it, the playhead follows.
- **Delete**: the bin on the cue, `ui:subtitles.delete`.
- **Split a cue that is too long**: put the playhead inside it and press `key:S`, then correct each half.
- **Add one by hand**: `key:T` at the right moment.

To change the look of **all of them**, select them on the timeline with `key:dragBackground`, then change the font, the size or the position once in the `ui:inspector.tab.clip` tab. `ui:inspector.outline` and `ui:inspector.box` keep them readable over a bright picture. All the text settings are in [Titles and transitions](../titles-transitions/#styling-a-text).

On a vertical video, captions are placed above the area that TikTok, Reels and Shorts cover with their buttons. Turn on `ui:menu.view/preview.guides.social` if you move them.

## Importing and exporting

- `ui:menu.file/menu.file.importSubtitles` reads SRT, WebVTT, ASS and SSA files. One cue makes one clip.
- `ui:menu.file/menu.file.exportSubtitles` writes the list as SRT or WebVTT, for platforms that take a separate file.

When you export the video, the subtitles visible on the timeline become part of the picture. To deliver a clean video with an SRT file next to it, hide their track before exporting: `ui:track.hide`.

If a video already contains subtitles, see [Subtitles inside the file](../import/#subtitles-inside-the-file).
