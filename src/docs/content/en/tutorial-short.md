---
title: "Tutorial: a vertical short with captions"
nav: A vertical short
description: Turn a horizontal video into a short for TikTok, Reels or Shorts, reframed, tightened, titled and captioned.
---

**What you will make**: a vertical video of less than a minute, taken from a horizontal one, that people can follow without sound.

**What you need**: a video of someone speaking to the camera, two or three minutes long at most. **How long it takes**: about twenty minutes the first time.

You will learn to change the format, reframe, cut, zoom on a cut, write a title, add captions and export.

## 1. Bring the video in

1. Open the editor and start an empty project with `ui:menu.file/menu.file.new`.
2. Drag your video onto the timeline.

The video and its sound arrive on two tracks, linked together. Press `key:space` to play, and again to stop.

## 2. Make it vertical

1. Click `9:16` at the top right.
2. The video is enlarged until it fills the frame. If your subject is off to one side, click the clip on the timeline, then drag the picture sideways in the preview.

You should see the face in the middle, with no black bar.

## 3. Keep the best part

People decide in two seconds whether to stay. Start right on the first interesting sentence.

1. Play the video and stop just before that sentence. Move frame by frame with `key:left` and `key:right`.
2. Press `key:S` to split.
3. Click the piece before the cut, then press `key:shift+del`. It disappears and the rest moves to the start.
4. Do the same with every hesitation: `key:S` before, `key:S` after, click the piece in the middle, `key:shift+del`.

**You removed too much?** `key:ctrl+Z` goes back as many steps as you want.

> Trim the silences rather than the words. A tiny breath between two sentences sounds natural, none at all sounds rushed.

## 4. Hide the cuts with a zoom

Each cut makes the face jump a little. A change of size turns that jump into a choice.

1. Click a clip, one out of two.
2. Press `key:P`. The picture zooms to 120 %.
3. Press it again for 140 %, and once more to go back to 100 %.

## 5. Write the title

1. Press `key:home` to go to the start, then `key:T`.
2. In the inspector, replace the text with your promise in five or six words, for example "Alexandre's trick for calm interviews".
3. Click the timeline, so that the keyboard goes back to the editor.
4. Turn on `ui:menu.view/preview.guides.social`. In red, everything the app will cover.
5. Drag the title in the preview to a clear area, near the top.
6. Give it an `ui:inspector.outline` or a `ui:inspector.box` so that it stays readable.

The title lasts three seconds. Drag its right edge on the timeline to keep it longer.

## 6. Add the captions

1. Right-click the header of the sound track, `A1`, and choose `ui:ctx.track.captions`.
2. In the `ui:inspector.tab.subtitles` tab, choose the language, then press `ui:subtitles.generate`.
3. Wait. The first time, the model has to be downloaded.
4. Read every line and correct the names and the mistakes in the list.

The captions sit at the right height for a vertical video. To change their look, see [Correcting and styling](../subtitles/#correcting-and-styling).

> Do the captions last. If you cut afterwards, those around the cut have to be moved back into place.

## 7. Check and export

1. Watch the whole video once, from `key:home`.
2. Press `key:ctrl+E`. The first group already offers TikTok, Reels and Shorts.
3. Choose Full HD 1080p.
4. Read the `ui:review.title` box. If a text is badly placed, `ui:review.action.moveText` fixes it.
5. Press the button at the bottom and choose where to save the file.

Your short is ready to send to your phone and post.

## To go further

- Slow down or speed up a moment: [Changing the speed](../speed/).
- Put a picture over the voice: the [next tutorial](../tutorial-interview/).
- Make the title move: [Animating with keyframes](../animation/).
