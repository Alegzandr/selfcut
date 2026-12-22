---
title: Preferences
description: Change the language, the way time is written, the reach of ripple edits, the preview background and the storage of your media.
---

Open them with `ui:menu.edit/menu.edit.preferences`. Each change applies at once and is remembered in this browser, for all your projects.

## General

- `ui:topbar.language`: SelfCut speaks eight languages. Your projects do not change with it.
- `ui:preferences.timeFormat`: `ui:preferences.timeFormat.decimal` reads easily. `ui:preferences.timeFormat.timecode` counts frames, which helps with an edit accurate to the frame.
- `ui:preferences.ripple`: what moves when you delete a clip and close the gap, with `key:shift+del` for example.

| `ui:preferences.ripple` | What moves |
| --- | --- |
| `ui:preferences.ripple.track` | Only the track you are editing. The other tracks stay where they are |
| `ui:preferences.ripple.all` | Every unlocked track shifts together, and titles or music stay in step with the picture |

If your titles slide out of place each time you remove a passage, `ui:preferences.ripple.all` is the answer. More in [Cutting](../timeline/).

## Preview

`ui:preferences.previewBackground` colours the area around the picture. It is never exported.

- `ui:preferences.previewBackground.neutral` is the best choice for [correcting colour](../colour/): it does not influence the eye.
- `ui:preferences.previewBackground.black` shows what a video looks like in full screen.
- `ui:preferences.previewBackground.white` or `ui:preferences.previewBackground.custom` helps to spot the edges of a dark picture.

## Captions

`ui:preferences.captions.model` opens the list of models that turn speech into text. Choose the one to use, download another or delete it: see [Choosing the model](../subtitles/#choosing-the-model).

The language and `ui:subtitles.enhance` are not here, because they change from one video to the next. They are in the `ui:inspector.tab.subtitles` tab, next to the button.

## Companion

What the optional Companion is allowed to do. It has [its own page](../companion/).

## Data

The space used, where your media goes, and the button that erases everything. It is all explained in [Projects and storage](../projects/#choosing-where-media-goes).
