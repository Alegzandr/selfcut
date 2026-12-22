---
title: Finding your way around the editor
nav: The interface
description: Where everything is on the screen, what each area is for, and how to arrange them.
---

## The areas of the screen

![The editor with its six areas numbered: menus and toolbar at the top, library on the left, preview in the middle, inspector on the right, playback bar below, timeline at the bottom.](/docs-images/en/areas.webp)

1. **The menus and the toolbar.** The menus hold every command, with its shortcut next to it. The toolbar repeats the common ones, then come undo and redo, the `ui:topbar.export` button and the format of the video.
2. **The library**: what you can add to the edit. Its three tabs are `ui:library.tab.media`, `ui:library.tab.effects` and `ui:library.tab.transitions`.
3. **The preview**: the picture under the playhead. You move and resize things directly in it. See [The preview](../preview/).
4. **The inspector**: every setting of the selected clip.
5. **The playback bar**: snapping, track height and timeline zoom on the left, playback in the middle, preview resolution and zoom on the right.
6. **The timeline**: your edit, from left to right. See [Cutting on the timeline](../timeline/).

A button is greyed out? It needs something first, most often a selected clip. Hover any button to read its name and its shortcut.

## The inspector

![The inspector of a video clip: the Clip and Subtitles tabs, then the settings sorted by group, starting with the sound.](/docs-images/en/inspector.webp)

Click a clip to open its settings. They are sorted by what you are trying to do:

| Group | What it holds |
| --- | --- |
| `ui:inspector.group.sound` | [Volume, balance, audio effects](../audio/) |
| `ui:inspector.group.timing` | [Speed](../speed/), [fades and transition](../titles-transitions/) |
| `ui:inspector.group.framing` | [Position, scale, rotation, crop](../picture/) |
| `ui:inspector.group.color` | [Colour, looks, curves, green screen](../colour/) |
| `ui:inspector.group.areas` | [Blur, adjust or mask part of the picture](../areas-animation/) |

A text, a shape or a background shows its own settings above these groups. The second tab, `ui:inspector.tab.subtitles`, lists every text in the edit.

- **Fold a group** by clicking its title. A dot next to the title of a folded group says it has settings: `ui:inspector.group.active`.
- **Type a value** by clicking the number at the end of a slider, then `key:enter`.
- **Go back to the default** by double-clicking the slider.
- **Set several clips at once**: select them all. Only the setting you touch changes, and it changes on each of them.

## Arranging the screen

- Drag the edge between two areas to resize them. Double-click it to go back to the default.
- Drag the right edge of the track headers to make them wider.
- `ui:menu.view/menu.view.media`, `ui:menu.view/menu.view.effects`, `ui:menu.view/menu.view.transitions` and `ui:menu.view/menu.view.subtitles` bring the matching panel to the front.
- `ui:menu.edit/menu.edit.preferences` changes the language, the time format and the colour behind the preview. Each option is explained in [Preferences](../preferences/).

On a phone, the same areas are arranged differently: see [Editing on a phone](../phone/).

## Finding a command again

- Look in the menus: `ui:menu.file`, `ui:menu.edit`, `ui:menu.insert`, `ui:menu.clip`, `ui:menu.view`, `ui:menu.playback` and `ui:menu.help`. The common commands are all there.
- **Right-click** a clip, a track header, a marker, a keyframe or an empty spot of the timeline: the menu offers what can be done there.
- `key:?`, or `ui:menu.help/menu.help.shortcuts`, shows every shortcut without leaving your edit.
- `ui:menu.help/menu.help.docs` brings you back here, and `ui:menu.help/menu.help.about` gives the version you are using.
