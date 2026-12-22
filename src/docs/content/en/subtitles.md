---
title: Adding subtitles
nav: Subtitles
description: Transcribe a voice automatically, correct it, style it, and import or export SRT files.
---

## Generating them

1. Select one or more clips where someone speaks.
2. Choose `ui:menu.clip/menu.clip.captions`, or open the `ui:inspector.tab.subtitles` tab of the inspector.
3. Set the spoken language.
4. Press `ui:subtitles.generate`.

Each phrase becomes a text clip, timed to the voice.

The transcription runs on your machine. The model is downloaded once from HuggingFace, then stays in the browser. The sound is not sent anywhere.

## Choosing the model

| Model | Download | Good to know |
| --- | --- | --- |
| Tiny | 155 MB | Fast, for a very clear voice |
| Base | 290 MB | A notch more accurate |
| Small | 970 MB | A good middle ground |
| Large v3 turbo | about 800 MB | The most accurate, needs graphics acceleration |

SelfCut checks your machine and tells you what it can run. On a phone, only the light models are offered, in a smaller version, and only if the device can handle them.

## Getting a better result

- **Pick the language yourself.** Automatic detection can get it wrong on difficult audio, and the whole transcript suffers.
- **Use a larger model.** Nothing else changes the result as much.
- **Leave `ui:subtitles.enhance` off**, unless the recording really is too quiet or too boomy. On decent sound, it costs accuracy.
- If your source has several tracks, select the one with the voice in `ui:subtitles.audioTrack`.

Transcribing a passage that already has subtitles offers to replace the old ones.

## Correcting and styling

The `ui:inspector.tab.subtitles` tab lists the cues. Correct the text in place, and click a time to retime the cue.

Subtitles are text clips like any others: select several to change their font, size or position at once. `ui:inspector.outline` and `ui:inspector.box` keep them readable over a bright picture. See [Titles and transitions](../titles-transitions/).

## Importing and exporting

- `ui:menu.file/menu.file.importSubtitles` reads SRT, WebVTT, ASS and SSA files. One cue makes one clip.
- `ui:menu.file/menu.file.exportSubtitles` writes the list as SRT or WebVTT, for platforms that take a separate file.

When you export the video, the subtitles visible on the timeline become part of the picture. To deliver a clean video with an SRT file next to it, hide their track before exporting.
