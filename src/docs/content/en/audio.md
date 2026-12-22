---
title: Adjusting the sound
nav: Sound
description: Volumes, music under a voice, fades, effects, linked sound, and what to do when nothing is heard.
---

## The volume of a clip

Four ways, from the quickest to the most precise:

- **Drag the volume line** drawn across the clip. A double-click on it returns to 0 dB.
- **Use the slider** `ui:inspector.volume` in the inspector, under `ui:inspector.group.sound`.
- **Click the number** next to the slider and type a value, such as `-12`.
- **Right-click the volume line** to type a value without leaving the timeline.

The scale runs from silence to +12 dB. As a rule of thumb, 6 dB less sounds clearly quieter, and 10 dB less sounds about half as loud.

> The slider at the top right of the window only changes what you hear while editing. It never changes the exported video.

## Lowering music under a voice

1. Select the music and press `key:S` where the voice starts, then where it stops.
2. Lower the volume of the middle piece, by 12 to 18 dB to begin with.
3. To soften the change, stretch the edges of the pieces slightly over each other. The overlap becomes a crossfade.

If the voice speaks from beginning to end, there is nothing to split: lower the whole music track in its [header](../tracks/#the-track-header).

## Bringing clips to the same level

Two takes recorded at different distances do not sound equally loud.

- **A few clips**: select them and choose `ui:menu.clip/menu.clip.balanceVolume`.
- **One clip**: press `ui:inspector.balanceVolume` under its volume.
- **A whole track**: right-click its header and pick `ui:ctx.track.balanceVolume`.

SelfCut measures how loud each clip sounds and sets the volumes so that they match. If a take is so quiet that +12 dB is not enough, the message says how many clips fell short: add `ui:inspector.audioFx.leveler` to those.

> This command sets clips against each other. The overall level of the video is a separate matter, handled [at export](../export/#platform-loudness).

## Fades

Drag the handle in the top corner of a clip to bring the sound up or down gently. The exact lengths are in the inspector, `ui:inspector.fadeIn` and `ui:inspector.fadeOut`, up to 5 seconds. On a video clip, the same gesture acts on the picture.

A click or a pop on a cut? A fade of 0.1 second on each side usually removes it.

## Linking picture and sound

A video brings its sound with it, on an audio track. The two are linked: they move, split and get deleted together. The chain icon on the clip shows it.

- **Separate them**: select the clip and choose `ui:menu.clip/menu.clip.unlink`. Each one can then be trimmed, moved or deleted alone.
- **Put them back together**: select both and choose `ui:menu.clip/menu.clip.link`. The same command links a recording made with a separate microphone to its picture.

To **replace the sound of a camera** with a better recording: place the good sound on an audio track, line up the waveforms, unlink the video, delete its original sound, then link the picture to the new one.

To **keep only the picture** of a shot: unlink it, then delete the sound clip. To keep only the sound, delete the picture clip.

## Effects

The `ui:library.tab.effects` tab has five audio effects:

| Effect | What it does |
| --- | --- |
| `ui:inspector.audioFx.leveler` | Narrows the gap between loud and quiet passages |
| `ui:inspector.audioFx.voice` | Makes a voice clearer |
| `ui:inspector.audioFx.bass` | Strengthens the low end |
| `ui:inspector.audioFx.reverb` | Adds the echo of a room |
| `ui:inspector.audioFx.echo` | Repeats the sound, fainter each time |

Double-click an effect to apply it to the selected clip, or drag it onto a clip. On a track header, it applies to the whole track. Its strength is then in the inspector, under `ui:inspector.audioFx`, at 50 % to begin with. The cross removes it.

For a voice, start with `ui:inspector.audioFx.voice`, then `ui:inspector.audioFx.leveler` if the level still jumps around. Stay below 50 % until you hear the need for more.

## Mono and balance

- A microphone plugged into a single channel is only heard on one side. Set `ui:inspector.channels` to `ui:inspector.mono` to bring it back to the centre. `ui:inspector.stereo` is the normal setting.
- `ui:inspector.balance` moves the sound towards the left or the right.

## The meter

Each track shows its level during playback. A red dot means clipping: the sound is too loud and will crackle. Lower one of the clips playing at that moment, or the track.

## If you hear nothing

Check in this order:

1. The preview volume, at the top right: `ui:master.unmute` if it is muted.
2. The track: is it muted, or is another one in solo?
3. The clip: is its volume line at the very bottom? A clip that was unlinked passes its sound to the audio clip.
4. A [speed ramp](../speed/#speed-ramps): it silences the clip.
5. The library: if it offers `ui:library.audio.activate`, the track has to be [converted first](../import/#an-audio-track-to-activate).
6. Backwards playback, with `key:J`, is always silent.
