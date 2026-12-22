---
title: The preview and its tools
nav: The preview
description: Zoom in on the picture, show guides, choose the tools, make playback smoother and check the light with the scopes.
---

![The toolbar of the preview, its seven buttons numbered, above a vertical video covered in red where the app puts its own buttons.](/docs-images/en/toolbar.webp)

## The tools

1. `ui:preview.tool.select`, `key:V`: select, move, resize and rotate what is in the picture.
2. `ui:preview.tool.hand.name`, `key:H`: drag the view when you are zoomed in.
3. `ui:preview.tool.zoom.name`, `key:Z`: zoom in on a detail.
4. The Shape tool, `key:R`: [draw a shape](../titles-transitions/#backgrounds-and-shapes).
5. `ui:preview.tool.pen.name`: [draw the outline of a mask](../areas-animation/#drawing-an-outline-with-the-pen).
6. `ui:preview.guides`: lines and areas to help with framing.
7. `ui:preview.view.reset`: back to the whole picture.

The hand and the zoom only change your view, never the edit. Something no longer moves when you drag it? Go back to the select tool with `key:V`.

## Zooming in on the picture

- With the Zoom tool, `key:click` moves closer and `key:alt+click` moves away. `key:dragMagnifier` zooms on the box you draw.
- `key:ctrl+wheel` zooms wherever the pointer is, whatever the tool.
- `key:middleDrag` moves the view, whatever the tool.
- The `ui:preview.zoom.level` menu, at the right end of the playback bar, offers fixed values and `ui:preview.zoom.fit`.

100 % shows the whole picture. Zoomed in, the select tool still moves clips: take the hand to move the view.

## The guides

The `ui:preview.guides` button goes through them one after the other, and they are also in the `ui:menu.view` menu:

- `ui:preview.guides.safe`: keep titles inside the inner frame, some screens cut the edges.
- `ui:preview.guides.thirds`: put the eyes or the horizon on a line, the subject on a crossing.
- `ui:preview.guides.social`: in red, what the destination app will cover with its buttons, caption and account name.
- `ui:preview.guides.off` clears the picture.

Guides are never exported.

## If playback struggles

The `ui:preview.quality.title` menu, at the right end of the playback bar, sets how fine the preview is: `ui:preview.quality.full`, 1/2, 1/4 or 1/8. It starts on 1/2. The lower it is, the smoother the playback.

- The export does not depend on it: it is always made at full quality.
- To judge sharpness or a detail, switch to `ui:preview.quality.full` for a moment.

If 1/8 is still choppy, see [Playback is choppy](../troubleshooting/#playback-is-choppy).

## Reading the scopes

![The waveform displayed over the picture, in the preview of an interview.](/docs-images/en/scopes.webp)

Eyes get used to a picture, and screens are not all set the same. The scopes measure it instead. On a computer, press the `ui:preview.scopes.title` button, at the bottom left of the preview, and pick one.

| Scope | How to read it |
| --- | --- |
| `ui:preview.scopes.waveform` | The brightness, from left to right as in the picture. The bottom is black, the top is white. Flat against the top, the whites are burnt. Flat against the bottom, the blacks have no detail left |
| `ui:preview.scopes.parade` | The same for red, green and blue, side by side. On something white or grey, the three should be at the same height. If blue is higher, the picture leans blue |
| `ui:preview.scopes.histogram` | How many dark areas on the left and bright areas on the right. Everything on the left means a dark picture, everything in the middle a dull one |
| `ui:preview.scopes.vectorscope` | The colours, around a centre. The further from the centre, the stronger the colour. A cloud that leans to one side means a colour cast |

They follow playback, and move while you turn the settings of the [colour group](../colour/).

## The volume while you edit

The slider at the top right sets the volume of the preview: click the speaker to mute it, double-click the slider to go back to 0 dB. It never changes the exported video.
