---
title: Correcting colour
nav: Colour
description: Brighten a picture, remove a colour cast, apply a look, use the curves and key out a green screen.
---

Select a clip, then open `ui:inspector.group.color` in the inspector. Everything here also works on several selected clips at once.

## Correcting a picture

A good order to work in:

1. **Light.** Set `ui:inspector.adjust.brightness`, then `ui:inspector.adjust.contrast`.
2. **Colour cast.** Move `ui:inspector.adjust.temperature` to the right if the picture is too blue, to the left if it is too orange. `ui:inspector.adjust.tint` does the same between green and pink.
3. **Strength.** Finish with `ui:inspector.adjust.saturation`, lightly.

| Setting | What it is for |
| --- | --- |
| `ui:inspector.adjust.vignette` | Darkens the corners, to draw the eye to the centre |
| `ui:inspector.adjust.blur` | Blurs the whole picture, for a background behind a text |
| `ui:inspector.adjust.sharpen` | Brings out the details. A little is enough, too much looks harsh |
| `ui:inspector.adjust.motionBlur` | Blurs what moves and leaves the rest sharp, see below |

- To compare with the original, press `key:ctrl+Z` then `key:ctrl+shift+Z`.
- `ui:inspector.reset` clears all the adjustments of the clip.
- Your screen may mislead you: the [scopes](../preview/#reading-the-scopes) measure the picture.
- Each of these settings can change over time with [keyframes](../animation/).

### Making movement smoother

Footage shot with a fast shutter, or captured from a game, looks jerky because every frame is perfectly sharp. `ui:inspector.adjust.motionBlur` follows what moves between the frames and adds the blur a camera would have recorded.

- **50%** looks like a camera: start there. It is also what the effect of the same name sets. Above 100%, the blur becomes a style.
- What stands still stays sharp: a caption in the footage, a logo, the interface of a game.
- It works on video clips only, and reads the movement inside the footage: a zoom or a slide added in SelfCut is not blurred.
- On a clip that is slowed down, it also rebuilds the frames in between.

While playing, the preview shows a lighter version. Pause to see the picture as it will be exported. **The blur disappears while playing?** The computer cannot keep up: it is still there when paused, and in the export. The export takes longer with this setting.

**The outline of an object looks torn?** The movement is too fast or too repetitive to follow, such as a fence going past. Lower the setting for that shot, or split the clip around it.

To correct a single part of the picture, such as a sky or a face, see [Adjusting part of the picture](../areas-animation/#adjusting-part-of-the-picture).

## Matching two shots

1. Correct the first shot until you like it.
2. Put the playhead on the cut and go from one to the other with `key:left` and `key:right`.
3. On the second, correct the light first, then the temperature.
4. Open the `ui:preview.scopes.parade` scope: the shots match when the three colours sit at similar heights.

For shots filmed with the same camera in the same light, save time: correct one, [save its settings](../effects/#saving-your-own-settings) and apply them to the others.

## Applying a look

A look, also called a LUT, is a file that recolours the whole picture, to give it the style of a film for example. You can find many online, as `.cube` files.

1. Press `ui:inspector.lut.import` next to `ui:inspector.lut` and choose the file.
2. It applies to the selected clip. Lower `ui:inspector.lut.intensity` if it is too strong.

The looks you imported stay with the project: pick them again in the same menu, or in the `ui:library.tab.effects` tab, where they can be applied to other clips. `ui:inspector.lut.none` removes it from the clip.

Correct the light before judging a look: it assumes a well exposed picture. If the file is refused, `msg:errors.lut.invalid` means it is damaged or in another format.

## Curves

Under `ui:inspector.group.colorAdvanced`, `ui:inspector.curves` gives finer control than the sliders. The dark areas are on the left, the bright ones on the right. Pull the line up to brighten, down to darken.

- **More contrast**: lower the line slightly on the left and raise it slightly on the right. It takes the shape of an S.
- **Lift the blacks**, for a faded look: raise the point at the far left.
- **Act on one colour**: choose `ui:inspector.curves.r.short`, `ui:inspector.curves.g.short` or `ui:inspector.curves.b.short` instead of `ui:inspector.curves.master.short`. Raising blue on the left tints the shadows blue, for example.

Click the line to add a point, drag it to move it, and double-click it to remove it.

## Removing a green screen

1. Put the shot with the green screen on a track above the new background.
2. Select it and turn on `ui:inspector.chroma`, under `ui:inspector.group.colorAdvanced`.
3. If the screen is not green, change `ui:inspector.chroma.color`.
4. Raise `ui:inspector.chroma.similarity` until the screen disappears, without eating into the person.
5. Raise `ui:inspector.chroma.smoothness` to soften the edges, in the hair especially.
6. `ui:inspector.chroma.spill` removes the green reflection on skin and hair.

**Some of the screen remains?** It is probably lit unevenly. Crop or [mask](../areas-animation/#masking) what is far from the person, and only key the rest.
