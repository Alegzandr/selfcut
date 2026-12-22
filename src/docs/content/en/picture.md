---
title: Framing, speed and colour
description: Zoom, crop, slow down, correct the picture and key out a green screen.
---

## Framing

Select a clip and handle it in the preview: move it, pull a corner to enlarge it, rotate it. The exact values are in the inspector, under `ui:inspector.group.framing`.

- `key:P` cycles through 100, 120 and 140 %. A zoom on every cut is often enough to hide a jump in an interview.
- `ui:inspector.crop.edit` crops the picture by drawing a rectangle.
- `ui:inspector.zoomAnim` slowly moves the frame in or out for the length of the clip.

## Facecam and gameplay

Switch the project to 9:16, then choose `ui:menu.clip/menu.clip.stream`. SelfCut makes two bands out of a single video: the facecam on top, the game below. Then adjust the crop of each one.

## Changing the speed

The `ui:inspector.speed` slider goes from 0.1 to 8 times the original speed. The pitch of the sound changes with it.

For slow motion, `ui:inspector.speed.frames` offers two results: `ui:inspector.speed.frames.smooth` blends the frames, `ui:inspector.speed.frames.sharp` keeps them separate, which suits text and screen recordings better.

### Speed ramps

`ui:inspector.speed.ramp` varies the speed along the clip, with four starting points: `ui:inspector.speed.ramp.slowDown`, `ui:inspector.speed.ramp.speedUp`, `ui:inspector.speed.ramp.highlight` and `ui:inspector.speed.ramp.whip`. Then move the points on the clip.

A clip is silent for as long as it carries a ramp. To keep some ambient sound, put it on another track.

## Correcting colour

The `ui:inspector.group.color` group holds brightness, contrast, saturation, temperature, tint, vignette, blur and sharpening.

A good order to work in:

1. Set the brightness, then the contrast.
2. Correct the temperature if the picture leans blue or orange.
3. Finish with the saturation, lightly.

The `ui:library.tab.effects` tab also has ready-made looks, and `ui:library.lut.import` adds your own.

### Curves and green screen

Under `ui:inspector.group.colorAdvanced`, curves act on the whole picture or on a single colour.

`ui:inspector.chroma` makes the chosen colour transparent. Put the background on a track below, raise `ui:inspector.chroma.similarity` until the screen disappears, then `ui:inspector.chroma.smoothness` to soften the edges. `ui:inspector.chroma.spill` removes the green reflection on skin and hair.

## Reusing your settings

Select a clip and choose `ui:menu.file/menu.file.savePreset`. The resulting `.sfx` file can be brought into any project with `ui:menu.file/menu.file.importPreset`.
