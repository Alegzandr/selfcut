---
title: Nesting clips
nav: Nested clips
description: Gather several clips into one, to move it, frame it, reuse it or keep a long edit readable.
---

A **nest** is a clip that contains other clips. From the outside, it behaves like a single one. Inside, it has its own timeline, with its own tracks and markers.

## When it helps

- **An intro or an end card** made of a background, a logo and a text, that you want to move as one.
- **One setting for several clips**: a zoom, a fade, a colour, a speed.
- **The same thing in several places**: change it once, it changes everywhere.
- **A long edit**: one nest per chapter, and the main timeline stays short.

## Creating a nest

1. Select the clips. Their linked sound comes with them.
2. Press `key:ctrl+shift+C`, or use `ui:menu.clip/comp.precompose`.

The clips are replaced by a single one, and the nest opens. The volume, opacity and effects of the tracks come along, so the result looks and sounds the same.

## Going in and out

![The timeline inside a nest, with the path back to the main timeline above it.](/docs-images/en/nest.webp)

- **Go in**: double-click the nest on the timeline, or select it and press `key:enter`. `ui:menu.clip/comp.open` does the same.
- **Come out**: press `key:esc`, use `ui:menu.clip/comp.up`, or click `ui:comp.mainTimeline` in the path above the timeline.

While you are inside, the preview and the total duration are those of the nest. **Where has my edit gone?** You are most likely inside a nest: the path above the timeline says so.

## Using it again

As soon as a project has a nest, the `ui:library.tab.media` tab shows a `ui:comp.library` section. Each card says how many times the nest is used.

- **Drag the card** to the timeline, or press the plus, to use it once more. Any later change inside applies everywhere.
- `ui:comp.duplicate`, in the right-click menu, makes an independent copy, to create a variant.
- `ui:comp.rename` and the colours, in the same menu, help tell them apart. The inspector of a nest offers them as well.
- `ui:comp.delete` removes the nest and every clip that plays it. SelfCut asks first if it is in use.

## If you changed its length

Adding or removing clips inside does not change the length of the clip that is already on the timeline. Select it and press `ui:comp.fit` in the inspector, or drag its edge.

## Undoing a nest

Select it and choose `ui:menu.clip/comp.decompose`. Its clips go back to the timeline, on new tracks. If the nest itself has a colour, a mask, fades or a speed, a message warns you that they will be lost.

## What it cannot do

- A nest cannot contain itself, even through another one: `msg:comp.cycleRefused`
- If you change the format of the project, check the framing of your nests: they keep the position and scale you gave them.
