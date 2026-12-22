---
title: Adjusting the sound
nav: Sound
description: Volumes, fades, effects and a steady level from one clip to the next.
---

## The volume of a clip

Drag the volume line on the clip, or use the `ui:inspector.volume` slider in the inspector. The scale runs from silence to +12 dB. A double-click returns to 0 dB.

## Lowering music under a voice

1. Select the music and press `key:S` where the voice starts, then where it stops.
2. Lower the volume of the middle piece, by 12 to 18 dB to begin with.
3. To soften the change, stretch the edges of the pieces slightly over each other. The overlap becomes a crossfade.

## Bringing clips to the same level

Two takes recorded at different distances do not sound equally loud. Select them and choose `ui:menu.clip/menu.clip.balanceVolume`. SelfCut measures how loud each one sounds and sets the faders so that they match.

For a whole track, right-click its header and pick `ui:ctx.track.balanceVolume`.

> This command sets clips against each other. The overall level of the video is a separate matter, handled [at export](../export/).

## Fades

Drag the handle in the top corner of a clip to bring the sound up or down gently. On a video clip, the same gesture acts on the picture.

## Effects

The `ui:library.tab.effects` tab has five audio effects:

- `ui:inspector.audioFx.leveler` narrows the gap between loud and quiet passages.
- `ui:inspector.audioFx.voice` makes a voice clearer.
- `ui:inspector.audioFx.bass` strengthens the low end.
- `ui:inspector.audioFx.reverb` and `ui:inspector.audioFx.echo` add space.

Double-click an effect to apply it to the selected clip, or drag it onto a clip. On a track header, it applies to the whole track.

## Mono and balance

A microphone plugged into a single channel is only heard on one side. Set `ui:inspector.channels` to `ui:inspector.mono` to bring it back to the centre.

## The meter

Each track shows its level during playback. A red dot means clipping: lower one of the clips playing at that moment.
