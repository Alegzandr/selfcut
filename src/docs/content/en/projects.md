---
title: Projects and storage
description: Where your work lives, how to keep a copy, and how to find a file that has moved.
---

## Automatic saving

Your project is saved in the browser as you go. Close the tab, come back later: it is there.

`ui:menu.file/menu.file.projects` lists all your projects, to switch between them, rename them or delete them.

> These projects exist only in this browser, on this device. Clearing the site's data deletes them, and a private window forgets them when it closes.

## Keeping a copy

`ui:menu.file/menu.file.save`, or `key:ctrl+S`, writes a `.selfcut` file. It holds the edit, not the media, so it stays light. Keep it next to your footage.

To open it on another machine, use `ui:menu.file/menu.file.open`, then reconnect the files as described below.

## Reconnecting files

A file that was moved, renamed or is missing shows as `ui:library.disconnected`. The edit is intact, only the picture is gone.

- `ui:restore.reconnectFolder`: choose a folder, and SelfCut finds the files in it by name.
- `ui:restore.reconnect`: pick them one by one.

If the new file is shorter than the original, the clips that depend on it are trimmed. SelfCut warns you first.

## Allowing access after a restart

When your media is linked rather than copied, the browser may ask for your permission again after a restart. `ui:restore.linked.grantFolder` settles it for every file in a folder.

## Choosing where media goes

`ui:menu.edit/menu.edit.preferences`, on the `ui:preferences.tab.data` tab:

- `ui:preferences.data.mode.link`: your files are read where they are. No space is lost.
- `ui:preferences.data.mode.copy`: SelfCut keeps its own copy. You can move the original freely.
- `ui:preferences.data.location.choose`: copies go to the folder you pick, on an external drive for example.

These options need Chrome, Edge or a browser of the same family, such as Brave or Opera.

## Freeing up space

The same tab breaks down the storage used. `ui:preferences.data.reset.button` erases everything SelfCut has stored. This is final, but your original files are never touched.

## Offline

After a first visit, the editor opens without a network. Only what has to be downloaded, such as a transcription model or the audio converter, needs a connection the first time.
