---
title: Titles and transitions
description: Write on the picture, style the text, add backgrounds and shapes, and move from one shot to the next.
---

## Adding text

`key:T`, or `ui:menu.insert/menu.insert.text`, creates a text clip at the playhead. It lasts three seconds, on a track above the footage.

1. Type in the box of the inspector. `key:enter` starts a new line.
2. Move the text in the preview. Blue lines show when it is centred or lined up with an edge.
3. Pull a corner to make it larger or smaller.
4. On the timeline, drag the edges of the clip to change how long it stays.

**The shortcut types a letter?** The cursor is still in the text box. Click the timeline first.

## Styling a text

| Setting | What it does |
| --- | --- |
| `ui:inspector.font` | Six faces: Archivo, Inter, Anton, Bebas Neue, Playfair Display and Caveat |
| `ui:inspector.style` | The colour, `ui:inspector.bold`, `ui:inspector.outline` and `ui:inspector.box` |
| `ui:inspector.align` | Lines up the text on the left, in the centre or on the right of its block |
| `ui:inspector.size` | The size of the letters, as a share of the height of the picture |
| `ui:inspector.textWidth` | The width of the block. Longer lines wrap |

- `ui:inspector.outline` draws a dark line around the letters. `ui:inspector.box` puts a rounded panel behind each line. One of the two is almost always needed over moving footage.
- To give several texts the same look, select them all before changing a setting.
- To reuse a title elsewhere in the video, copy it: `key:ctrl+C`, then `key:ctrl+V` at the right moment.
- To make a title fade in and out, use its fade handles, like on any clip.

> Before placing text for TikTok, Reels or Shorts, turn on `ui:menu.view/preview.guides.social`: you will see the areas the app covers.

## Backgrounds and shapes

`ui:menu.insert/menu.insert.color` and `ui:menu.insert/menu.insert.gradient` create a full background, handy behind a title or an end card. In the inspector, `ui:inspector.fill` switches from one to the other, `ui:inspector.colors` sets the colours and `ui:inspector.direction` turns the gradient. Put the track of the background below the one of the title.

For a shape, take the Shape tool with `key:R` and draw in the preview. The small arrow next to the tool chooses between `ui:preview.shape.rect`, `ui:preview.shape.ellipse` and `ui:preview.shape.polygon`. `key:shift+drag` gives a perfect square or circle. The inspector then offers:

- `ui:inspector.shape.kind`, to change your mind about the shape,
- `ui:inspector.shape.fill`, `ui:inspector.shape.stroke` and `ui:inspector.shape.strokeWidth`,
- `ui:inspector.shape.radius` for the corners of a rectangle,
- `ui:inspector.shape.sides` for a polygon, from 3 to 12.

To make a shape or a background see-through, put it on a track of its own and lower the opacity slider in the [header of that track](../tracks/#the-track-header). A dark rectangle at 50 % behind a text keeps it readable anywhere.

## Transitions

There are two ways to make one:

- **Overlap two clips** on the same track. The change becomes a dissolve, as long as the overlap.
- **Pick one in the `ui:library.tab.transitions` tab**: select the second of the two clips, then double-click a transition. You can also drag it onto that clip.

The second clip moves back half a second to create the overlap, and brings its sound with it. Everything after stays where it was: `key:ctrl+backspace` closes the gap that may appear.

| Transition | Good for |
| --- | --- |
| `ui:inspector.transition.dissolve` | Time passing, a change of place |
| `ui:inspector.transition.dipBlack` | The end of a chapter |
| `ui:inspector.transition.dipWhite` | A flash, a memory |
| Slide, in four directions | A list, a sequence of similar shots |
| `ui:inspector.transition.wipe` | A before and after |
| `ui:inspector.transition.zoom` | Something lively |

- **Change the length**: move or stretch either clip so that the overlap changes. The inspector shows the result under `ui:inspector.transition`.
- **Change the style**: double-click another transition.
- **Remove it**: move the clips apart until they no longer overlap.

**It refuses to apply?** `msg:library.transitions.rejected` Close the gap with `key:ctrl+backspace` and try again.

Most cuts need no transition at all. A plain cut goes unnoticed, which is usually what you want.

## Fades at the start and the end

To open or close a video on black, drag the handle in the top corner of the clip. The exact settings are in the inspector, under `ui:inspector.group.timing`: `ui:inspector.fadeIn` and `ui:inspector.fadeOut`, up to 5 seconds. The sound has [its own fades](../audio/#fades).
