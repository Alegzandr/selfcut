---
title: Blurring, adjusting or masking an area
nav: Areas and masks
description: Hide a face, brighten part of the picture, cut out a shape with the pen, and make an area follow a movement.
---

Everything on this page is in the inspector, under `ui:inspector.group.areas`. An area always belongs to one clip.

## Blurring a face or a number plate

![A blurred area placed over the eyes of a person in the preview, and its settings in the inspector.](/docs-images/en/blur.webp)

1. Select the clip and choose `ui:menu.clip/menu.clip.blurRegion`.
2. In the preview, drag the area over what has to be hidden. Its corners resize it.
3. Choose `ui:inspector.redaction.mode.blur` or `ui:inspector.redaction.mode.pixelate`, then `ui:inspector.redaction.amount`.
4. If the subject moves, make the area [follow it](../areas-animation/#following-a-movement).

- `ui:inspector.redaction.add` places another one. A clip can carry as many as you need, each with its own settings. Click an area in the preview to select it.
- `ui:inspector.redaction.invert` does the opposite: everything is hidden except the area.
- The eye hides an area for a moment, to check what is behind it. The bin deletes it.

> To hide something that must never be recognised, prefer a strong setting and an area that is clearly larger than the subject. A light blur can let someone guess.

## Adjusting part of the picture

`ui:menu.clip/menu.clip.maskedFx` applies the [colour settings](../colour/) to one area only: `ui:inspector.adjust.brightness`, `ui:inspector.adjust.contrast`, `ui:inspector.adjust.saturation`, `ui:inspector.adjust.temperature`, `ui:inspector.adjust.tint` and `ui:inspector.adjust.sharpen`.

- **Darken a sky that is too bright**: a rectangle over the top of the picture, brightness down, a wide feather.
- **Draw attention to a face**: an ellipse around it, brightness slightly up.
- **Darken everything else**: the same ellipse, `ui:inspector.localAdjust.invert`, brightness down.

These areas have an amber outline in the preview, blurred ones a blue outline.

## The shape of an area

All areas share the same settings, and so does the mask:

| Setting | Effect |
| --- | --- |
| `ui:inspector.mask.shape` | `ui:inspector.mask.rect`, `ui:inspector.mask.ellipse` or `ui:inspector.mask.pen` |
| `ui:inspector.mask.x` `ui:inspector.mask.y` | The place of the centre |
| `ui:inspector.mask.width` `ui:inspector.mask.height` | The size |
| `ui:inspector.mask.feather` | Softens the edge, up to 30 %. The transition becomes invisible |
| `ui:inspector.mask.motion` | Moves the shape over time |

## Masking

`ui:inspector.mask` keeps only the part of the clip inside a shape. The rest becomes transparent and shows the track below.

- **A round facecam**: turn the mask on with `ui:inspector.mask.ellipse`, then drag the clip where you want it.
- **A person in front of a title**: put a copy of the shot above the title and mask it around the person.
- **A split screen with a slanted edge**: draw the outline of one half with the pen.

`ui:inspector.mask.invert` keeps the outside and makes a hole in the shape. The mask stays still in the frame when you move the clip behind it: use its own centre settings to move it.

## Drawing an outline with the pen

![An outline being drawn with the pen around the top of a mountain, with its corners and the handles of a curve.](/docs-images/en/pen.webp)

1. Select the clip. To draw a blurred or adjusted area, open that area first. Otherwise, the pen draws the mask of the clip.
2. Take the pen in the bar of the preview, or press `ui:inspector.mask.pen` under `ui:inspector.mask.shape`.
3. `key:click` places a corner. Press, drag and let go to make a curve.
4. Click the first point to close the shape. A double-click closes it too.

- `key:esc` drops the drawing in progress.
- Afterwards, go back to the select tool with `key:V` and drag the points or the handles of the curves to correct them.
- A shape needs at least three points: with fewer, nothing is kept.
- Few points make a better curve: one at each change of direction is enough.

**The pen is greyed out?** Select a clip with a picture first.

## Following a movement

An area can stay with what it covers, on a video:

1. Bring the playhead to the moment the subject appears.
2. Place the area over it, as tightly as you can.
3. Press `ui:inspector.mask.track`. Tracking starts at the playhead and moves forward.
4. Watch the whole passage again.

If tracking slips, go back to that point, place the area again and restart from there. `ui:inspector.mask.clearMotion` erases it all and lets you start over.

By hand, use the diamonds next to `ui:inspector.mask.offsetX`, `ui:inspector.mask.offsetY`, `ui:inspector.mask.scale` and `ui:inspector.mask.rotation`. They work like all [keyframes](../animation/): one at the start, one at the end, others in between if the movement is not straight.

> Tracking can lose the subject when it passes behind something or leaves the frame. If you are protecting someone's identity, check the export frame by frame at those moments.
