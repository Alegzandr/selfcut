---
title: Areas and animation
description: Blur a face, adjust part of the picture, follow a movement and animate with keyframes.
---

## Blurring a face or a number plate

1. Select the clip and choose `ui:menu.clip/menu.clip.blurRegion`.
2. In the preview, place the area over what has to be hidden. Its corners resize it.
3. Choose `ui:inspector.redaction.mode.blur` or `ui:inspector.redaction.mode.pixelate`, and the strength.

A clip can carry as many areas as you need. `ui:inspector.redaction.invert` does the opposite: everything is hidden except the area.

## Following a movement

An area can stay with what it covers:

1. Bring the playhead to the moment the subject appears.
2. Place the area over it, as tightly as you can.
3. Press `ui:inspector.mask.track`. Tracking starts at the playhead and moves forward.
4. Watch the whole passage again.

If tracking slips, go back to that point, place the area again and restart from there. `ui:inspector.mask.clearMotion` erases it all and lets you start over.

> Tracking can lose the subject when it passes behind something or leaves the frame. If you are protecting someone's identity, check the export frame by frame at those moments.

## Adjusting part of the picture

`ui:menu.clip/menu.clip.maskedFx` applies the colour settings to one area only: darken a sky, brighten a face. Adjusted areas can be tracked and animated like blurred ones.

## Masking

Under `ui:inspector.group.areas`, `ui:inspector.mask` keeps only the part of the clip inside a shape: a rectangle, an ellipse or a free outline drawn with the pen. This is what you need for a split screen, or for a shot that reveals itself. `ui:inspector.mask.feather` softens the edge.

To draw with the pen: a click makes a corner, a drag makes a curve, and a click on the first point closes the shape.

## Animating with keyframes

A keyframe remembers the value of a setting at one moment. Between two keyframes, SelfCut works out the path.

1. Place the playhead where the movement starts.
2. Click the icon to the left of the setting, for example `ui:inspector.scale`.
3. Move forward, then change the value. The second keyframe creates itself.

Position, scale, stretch, rotation and every colour setting can be animated this way.

### Softening the movement

A movement at constant speed looks mechanical. Select its keyframes and press `key:F9` to smooth it.

`key:E` unfolds the keyframes under the clip, where they move like clips. `key:G` opens the curve editor, to shape the acceleration by hand.
