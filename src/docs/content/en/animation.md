---
title: Animating with keyframes
nav: Animation
description: Make a setting change over time, soften the movement, and shape it with the curve editor.
---

A keyframe remembers the value of a setting at one moment. Between two keyframes, SelfCut works out the path: that is how a picture moves, a zoom starts at the right word, or a shot slowly loses its colours.

## Creating a movement

For example, a zoom on a face:

1. Select the clip and put the playhead where the zoom should start.
2. In the inspector, click the diamond to the left of `ui:inspector.scale`. It turns blue: the first keyframe is there.
3. Move the playhead to the end of the movement.
4. Change the scale. The second keyframe creates itself.
5. Go back and play.

From then on, any change to that setting makes a keyframe at the playhead, or updates the one that is already there. Moving or resizing in the preview counts as well.

You can animate `ui:inspector.positionX`, `ui:inspector.positionY`, `ui:inspector.scale`, `ui:inspector.stretchX`, `ui:inspector.stretchY`, `ui:inspector.rotation`, every [colour setting](../colour/) and the [movement of an area](../areas-animation/#following-a-movement). To make something appear or disappear, use its [fades](../titles-transitions/#fades-at-the-start-and-the-end) instead.

**To hold still between two movements**, place two keyframes with the same value: one where the first movement ends, one where the next begins.

## Seeing and moving keyframes

![A track unfolded on the timeline, with one line per setting and the white dots of the keyframes.](/docs-images/en/keyframes.webp)

`key:E`, or the arrow in the header of the track, unfolds one line per setting under the clips.

| Gesture | Effect |
| --- | --- |
| `key:click` on a keyframe | Selects it and moves the playhead there |
| `key:ctrl+click` | Adds it to the selection |
| `key:dragBackground` | Selects several |
| `key:drag` | Changes its moment |
| `key:del` | Deletes it. The clip stays |
| Right click | Offers the easing, the curve editor and `ui:ctx.keyframe.delete` |

To stop animating a setting altogether, delete all its keyframes. In the inspector, clicking the diamond again removes only the one under the playhead.

## Softening the movement

A movement at constant speed looks mechanical. Easing makes it start and stop like something real. Select the keyframes, then:

| Easing | Keys | Effect |
| --- | --- | --- |
| `ui:inspector.easing.linear` | `key:alt+1` | Constant speed |
| `ui:inspector.easing.in` | `key:alt+2` or `key:shift+F9` | Starts gently |
| `ui:inspector.easing.out` | `key:alt+3` or `key:ctrl+shift+F9` | Stops gently |
| `ui:inspector.easing.inOut` | `key:alt+4` or `key:F9` | Both: the most natural |
| `ui:inspector.easing.hold` | `key:alt+5` | No movement, then a jump to the next value |

The easing of a keyframe rules the path from it to the next one. New keyframes use `ui:inspector.easing.inOut`.

## The curve editor

![The curve editor: the curve of the movement, its two handles, and the ready-made easings below.](/docs-images/en/curves.webp)

To shape a movement by hand, select a keyframe and press `key:G`, or use the `ui:timeline.curveEditor` button above the track headers.

- From left to right, time passes. From bottom to top, the movement progresses. A steep curve is a fast movement, a flat one a slow movement.
- Drag the two round handles to change it. Double-click one to put it back.
- The buttons below apply a ready-made easing.

**No handles?** `ui:inspector.easing.hold` has no curve, and neither has a selection that mixes several easings.

## If it does not move as expected

- **It moves from the very start of the clip**: the first keyframe is missing where the movement should begin.
- **It slides slowly for a long time**: two keyframes are far apart. Add one just before the movement, with the value of the first.
- **Nothing moves**: there is only one keyframe, or they all hold the same value.
- **Another setting jumps**: the select tool changed the position and the scale at once in the preview. Unfold the track and delete the keyframes you did not want.

For a simple slow zoom over a whole clip, `ui:inspector.zoomAnim` does it [without any keyframe](../picture/#zooming-on-a-cut).
