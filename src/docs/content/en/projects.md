---
title: Projects and storage
description: Where your work lives, how to keep a copy, how to change machine and how to find a file that has moved.
---

## Automatic saving

Your project is saved in the browser as you go. Close the tab, come back later: it is there, at the same place.

> These projects exist only in this browser, on this device. Clearing the site's data deletes them, and a private window forgets them when it closes.

**`msg:save.failing.message`** The browser has no room left, or refuses to write. Press `ui:save.failing.action` at once, then [free up some space](../projects/#freeing-up-space).

## Several projects

`ui:menu.file/menu.file.projects` lists all your projects.

- **Open one**: click it. The one on screen carries the `ui:projects.currentBadge` badge.
- **Rename**: the pencil, `ui:projects.rename`. A name per video avoids a list of `ui:projects.untitled`.
- **Delete**: the bin, `ui:projects.delete`. A message asks first. The project and its media leave the browser, your original files do not move.
- **Start another**: `ui:projects.new`, or `ui:menu.file/menu.file.new`. The previous one stays in the list.

To make a variant of an edit, for example a short version, save it as a file with `ui:menu.file/menu.file.saveAs`, then open that file: you will have two independent projects.

## Keeping a copy

`ui:menu.file/menu.file.save`, or `key:ctrl+S`, writes a `.selfcut` file. It holds the edit, not the media, so it stays light. Keep it next to your footage.

- The next `key:ctrl+S` updates the same file.
- `ui:menu.file/menu.file.saveAs`, or `key:ctrl+shift+S`, writes another one.

It is the best protection for a project that matters: a file does not disappear with the browser's data.

## Moving to another machine

1. Save the project with `key:ctrl+S`.
2. Copy the `.selfcut` file and your footage to the other machine.
3. There, open SelfCut and use `ui:menu.file/menu.file.open`, or `key:ctrl+O`.
4. The media show as disconnected. Press `ui:restore.reconnectFolder` and choose the folder with the footage.

**`msg:errors.project.invalidFile`** The file is damaged, or is not a SelfCut project. Try another copy.

**`msg:errors.project.futureVersion`** The page you have open is an old one. Reload it to get the latest version.

## Reconnecting files

A file that was moved, renamed or is missing shows as `ui:library.disconnected`. The edit is intact, only the picture is gone.

- `ui:restore.reconnectFolder`: choose a folder, and SelfCut finds the files in it by name.
- `ui:restore.reconnect`: pick them one by one.
- For a single file: right-click its card in the `ui:library.tab.media` tab, then `ui:library.reconnect`.

If the new file is shorter than the original, or of another kind, SelfCut warns you before replacing it. The clips that depend on it may be trimmed.

The same menu holds `ui:library.replaceSource`, to swap a shot for a better version of itself without touching the edit.

## Allowing access after a restart

When your media is linked rather than copied, the browser may ask for your permission again after a restart. `ui:restore.linked.grantFolder` settles it for every file in a folder.

- `msg:restore.linked.denied` You answered no, or closed the question.
- `msg:restore.linked.folderNoMatch` Choose the folder where the files really are, or the one above it.
- `msg:storage.folder.banner` Press `ui:storage.folder.allow`: this is the folder you chose for the copies.

## Choosing where media goes

`ui:menu.edit/menu.edit.preferences`, on the `ui:preferences.tab.data` tab, sets what happens to the files you import.

`ui:preferences.data.mode` offers two ways:

| | `ui:preferences.data.mode.link` | `ui:preferences.data.mode.copy` |
| --- | --- | --- |
| Disk space | None | As much as your footage |
| If you move the original | You have to reconnect it | Nothing happens |
| After a restart | The browser may ask for permission | Nothing to do |

`ui:preferences.data.location` decides where copies are kept. `ui:preferences.data.location.choose` picks a folder, on an external drive for example, and `ui:preferences.data.location.revert` goes back to `ui:preferences.data.location.browser`. If copies already exist, `ui:preferences.data.location.move` takes them along.

These options need Chrome, Edge or a browser of the same family, such as Brave or Opera.

## Freeing up space

The `ui:preferences.data.usage` part of the same tab shows what takes up space. From the gentlest to the most radical:

1. Delete finished projects from `ui:menu.file/menu.file.projects`.
2. Delete the transcription models you no longer use, from the `ui:preferences.tab.captions` tab.
3. Switch to `ui:preferences.data.mode.link` for the next imports.
4. `ui:preferences.data.reset.button` erases everything SelfCut has stored: projects, media and settings. You can keep the transcription models. This is final, but your original files are never touched.

**`msg:preferences.data.reset.blocked`**

## Offline

After a first visit, the editor opens without a network. Only what has to be downloaded, such as a transcription model or the audio converter, needs a connection the first time.
