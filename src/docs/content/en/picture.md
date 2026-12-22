---
title: Framing and cropping
nav: Framing
description: Zoom, move, rotate and crop a shot, put two videos side by side, and lay out a facecam above a game.
---

## Moving and resizing in the preview

Click a clip on the timeline, or directly in the picture. A blue frame appears around it.

| Gesture | Effect |
| --- | --- |
| Drag inside the frame | Moves the picture |
| Drag a corner | Makes it larger or smaller |
| Drag the middle of an edge | Stretches it in one direction |
| Drag just outside a corner | Rotates it, with a stop every 15 degrees |

Blue lines appear when the picture is centred or touches an edge, and it sticks to them. Hold `key:shift` to move freely.

The exact values are in the inspector, under `ui:inspector.group.framing`: `ui:inspector.scale`, `ui:inspector.stretchX`, `ui:inspector.stretchY`, `ui:inspector.positionX`, `ui:inspector.positionY` and `ui:inspector.rotation`. At 100 %, the shot fits in the frame. Beyond that, it loses a little sharpness. `ui:inspector.reset` puts everything back.

## Filling the frame, or showing everything

A horizontal shot in a vertical project leaves empty space above and below. Two answers:

- **Fill**: click the format button at the top, 9:16 for example. The shots are enlarged until there is no bar left. Then drag each one sideways to keep the subject in view.
- **Show everything**: `key:shift` and click on the same button. The bars stay, or put a [background](../titles-transitions/#backgrounds-and-shapes) behind.

After a click, a message offers to switch from one to the other. The change applies to the whole project.

## Zooming on a cut

`key:P`, or `ui:menu.clip/menu.clip.punchIn`, cycles through 100, 120 and 140 %. In an interview, a zoom on every other shot is often enough to hide the jump between two sentences.

`ui:inspector.zoomAnim` slowly moves the frame in or out for the length of the clip: above 100 % it moves in, below it moves out. It brings a still photo to life. For a zoom at an exact moment, use [keyframes](../animation/).

## Cropping

`ui:inspector.crop.edit` removes the edges of a shot, for example the bar of a screen recording.

1. Select the clip and press `ui:inspector.crop.edit`. The whole shot shows, with an amber frame.
2. Drag the corners to choose what stays. Drag inside the frame to move it.
3. Press `ui:inspector.crop.done`, or `key:esc`.

The rest of the shot is enlarged to fit. `ui:inspector.cropLeft`, `ui:inspector.cropTop`, `ui:inspector.cropWidth` and `ui:inspector.cropHeight` give the exact values.

To keep a circle or a free outline rather than a rectangle, use a [mask](../areas-animation/#masking).

## Two videos in the same picture

Put one of the shots on a track above the other: `ui:menu.insert/menu.insert.videoTrack` if there is none, then drag the clip onto it.

- **Picture in picture**: pull a corner of the top shot to shrink it, then drag it into a corner of the frame.
- **Side by side**: set `ui:inspector.cropWidth` to 50 % and `ui:inspector.cropLeft` to 25 % on both, to keep the centre of each. Then set `ui:inspector.positionX` to 25 % for the first and 75 % for the second.
- **One above the other**: the same with `ui:inspector.cropHeight`, `ui:inspector.cropTop` and `ui:inspector.positionY`.

Both sounds are heard together: mute one of the two tracks if needed.

## Facecam and gameplay

![A vertical video in two bands, the face of the player above and the game below.](/docs-images/en/stream.webp)

1. Switch the project to 9:16 and select the clip.
2. Choose `ui:menu.clip/menu.clip.stream`, or `ui:inspector.streamLayout` in the inspector.
3. The facecam takes the top of the picture and the game the rest. The crop of the facecam opens at once: move the rectangle onto your face, wherever it is in the recording.
4. Press `key:esc`, then select the clip below to frame the game the same way with `ui:inspector.crop.edit`.

The two pictures and the sound are linked: a cut applies to all three. Undo with `key:ctrl+Z` if the shot does not suit it.
