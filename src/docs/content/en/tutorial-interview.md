---
title: "Tutorial: a clean interview with music"
nav: An interview or a podcast
description: Remove the mistakes, even out the voices, cover the cuts with other shots, and lay music under the conversation.
---

**What you will make**: an interview without hesitations, with a voice that is easy to follow, a few shots to illustrate it and discreet music.

**What you need**: a recording of a conversation, one or two other shots, and a piece of music you have the right to use. **How long it takes**: about thirty minutes for five minutes of video.

You will learn to cut out a mistake, treat a voice, cover a cut with another shot and balance music. For an audio podcast, skip step 4.

## 1. Bring in the conversation

1. Start an empty project with `ui:menu.file/menu.file.new`.
2. Drag the recording onto the timeline.
3. Drop the other shots and the music in the `ui:library.tab.media` tab of the library, so that they wait there. On the timeline, they would line up after the interview.

## 2. Remove the mistakes

Listen to everything once without cutting. On the first listen, press `key:M` at each problem: a marker stays at that place. Then go from one to the next with `key:shift+M`.

1. Put the playhead just before the mistake and press `key:S`.
2. Put it just after and press `key:S` again.
3. Click the piece in the middle and press `key:shift+del`.

The picture and the sound are cut together, and the rest moves forward.

> Cut during a silence or on the first letter of a word. The drawing of the sound on the clip shows where the silences are: the line is flat.

## 3. Make the voice pleasant

1. Right-click the header of the `A1` track and choose `ui:ctx.track.balanceVolume`. Every piece comes to the same level, even if someone moved away from the microphone.
2. Open the `ui:library.tab.effects` tab and drag `ui:inspector.audioFx.voice` onto the header of `A1`. The voice becomes clearer, over the whole track.
3. Listen again with headphones.

**It sounds harsh?** Press the wand in the header of `A1` and lower the strength of the effect.

## 4. Cover the cuts with other shots

A shot of what is being talked about hides the jump of a cut, and wakes up the viewer.

1. Add a track with `ui:timeline.addVideoTrack`, below the timeline. If it is not at the top, open the options of its header and choose `ui:track.moveUp`.
2. Drag a shot from the library onto that track, above the cut you want to hide. The interview disappears behind it, the voice goes on.
3. The shot brings its own sound. Click it, choose `ui:menu.clip/menu.clip.unlink`, then click its sound only and press `key:del`.
4. To shorten it, click the shot exactly where it should end, then press `key:]`.

Three to five seconds are enough for each shot.

## 5. Lay the music

1. Drag the music from the library below the last track, at the very start. A new track is created for it.
2. Click it. In the inspector, click the value of `ui:inspector.volume`, type `-18` and press `key:enter`.
3. The music is still selected. Press `key:home`, then `key:ctrl+right` until the end of the interview.
4. Press `key:]`. The music stops with the interview.
5. Drag the handle in its top right corner to the left, for two seconds: it fades out.

You should follow every word without effort. If you have to listen for the words, lower the music by another 3 dB.

## 6. Export

1. Press `key:ctrl+E`.
2. For a video, choose a preset of `ui:export.group.social`. For a podcast, `ui:export.group.audio` and the 192 version.
3. Leave `ui:export.normalize` ticked: your episode will be as loud as the others.
4. Press the button at the bottom.

## To go further

- Add captions, as in the [previous tutorial](../tutorial-short/#6-add-the-captions).
- Lower the music only while someone speaks: [Lowering music under a voice](../audio/#lowering-music-under-a-voice).
- Hand over to a professional: [Handing the edit to an editor](../handoff/).
