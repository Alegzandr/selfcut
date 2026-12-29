---
title: Effects and presets
nav: Effects and presets
description: Apply a ready-made effect to a clip or a whole track, and save your own settings to use them again.
---

## Applying an effect

![The Effects tab of the library: your presets, your looks, then the video and audio effects.](/docs-images/en/effects.webp)

Open the `ui:library.tab.effects` tab of the library.

- **On the selected clip**: double-click the effect.
- **On any clip**: drag the effect onto it.
- **On a whole track**: drag it onto the header of the track.

An effect is nothing more than settings filled in for you. Afterwards, you find them in the inspector and can change every one of them.

| Video effect | What it sets |
| --- | --- |
| `ui:inspector.filters.bw` `ui:inspector.filters.warm` `ui:inspector.filters.cool` `ui:inspector.filters.vintage` `ui:inspector.filters.vivid` | The [colour adjustments](../colour/) |
| `ui:inspector.adjust.vignette` `ui:inspector.adjust.blur` `ui:inspector.adjust.sharpen` | The slider of the same name |
| `ui:inspector.adjust.motionBlur` | The slider of the same name, on [video clips only](../colour/#making-movement-smoother) |
| `ui:menu.clip.punchIn` | A [zoom on the cut](../picture/#zooming-on-a-cut) |
| `ui:inspector.zoomAnim` | A slow move in or out |

The audio effects are explained in [Adjusting the sound](../audio/#effects).

**Nothing happens?** `msg:library.effects.noSelection` An audio effect needs a clip with sound, a video effect needs a clip with a picture: otherwise the message is `msg:library.effects.rejected`

### Removing an effect

- **Video**: press `ui:inspector.reset` next to `ui:inspector.adjust`, or put the slider back with a double-click.
- **Audio**: press the cross next to the effect, under `ui:inspector.audioFx`.

## Effects on a whole track

The wand in the header of a track, `ui:track.fx.open`, shows the settings applied to everything it holds, now and later. They come on top of the effects of each clip.

- On a video track: a look and the colour adjustments, to give the whole video the same style.
- On an audio track: the five audio effects, for every take of the same voice for example.

These settings stay the same from beginning to end: they cannot be animated. A zoom does not apply to a track, only to a clip.

## Saving your own settings

A preset keeps the settings of a clip that make sense elsewhere: the colour sliders, the position, the scale and the rotation, their keyframes, the slow zoom and the audio effects. Imported looks, curves, the green screen, the crop, areas and speed are not part of it.

1. Select the clip and choose `ui:menu.file/menu.file.savePreset`. You get a `.sfx` file.
2. In any project, `ui:menu.file/menu.file.importPreset` brings it in. If clips are selected, it applies to them at once.
3. It then waits under `ui:library.effects.presets`, in the `ui:library.tab.effects` tab, ready for other clips.

> Presets stay in the list until you close the tab. Keep the file: you will need it to import them again next time.

**The shot moved when you applied a preset?** It also carries the framing of the clip it comes from. `ui:inspector.reset`, next to `ui:inspector.transform`, puts the picture back without touching the colours.

**`msg:errors.preset.empty`** The clip only has its original settings: there is nothing to save yet.

**`msg:preset.truncated`** The preset holds an animation longer than the clip that receives it. The end of the movement is missing: check it.
