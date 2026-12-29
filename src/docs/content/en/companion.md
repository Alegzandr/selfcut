---
title: The Local Companion
description: An optional app that lets AI agents work in SelfCut, adds professional formats, and opens files the browser cannot read.
---

SelfCut is complete in your browser. You need nothing from this page to edit, caption, grade and export a video.

The Local Companion is a small, free app for Windows, macOS and Linux. On a computer, it adds three things:

- [AI agents](../agents/) that work on your project with you,
- [exports in ProRes and DNxHR](../native-formats/), or through your graphics chip,
- [opening files](../native-formats/) the browser cannot read.

## Installing it

The easiest way is from [the editor](/app/), on your computer: choose `ui:menu.edit/menu.edit.companion`, and it offers the right installation for your system. You can also install it from here.

**On Windows**

1. [Download the Companion](https://github.com/Alegzandr/selfcut/releases/latest/download/selfcut-companion-windows-x64.exe).
2. Open the file. Windows may say that it protected your PC, because it does not know this app yet. If you downloaded the file from the link above, click **More info**, then **Run anyway**.
3. The app puts itself in place and its icon appears next to the clock.
4. Delete the downloaded file if you like. It is no longer needed.

**On macOS and Linux**

Open the Terminal application, paste this line and press Enter:

```
curl -fsSL https://selfcut.alegzandr.com/install.sh | sh
```

The installation is for your account only and needs no administrator password.

## Connecting the editor

1. Open SelfCut in Chrome or Edge.
2. Choose `ui:menu.edit/menu.edit.companion`, then press `ui:companion.connect`.
3. The browser asks whether to open SelfCut Companion. Accept.
4. It may also ask whether SelfCut can reach your local network, or apps on this device. Accept that too, or the two cannot talk to each other.

You do this once per browser.

## Opening and closing

Once connected, the Companion opens with SelfCut and closes by itself about 30 seconds after you leave the last SelfCut tab. If an export or an agent is still at work, it waits for them.

Your browser asks to confirm when SelfCut opens it. Tick the box that always allows it, and the question does not come back. If the Companion does not open three times in a row, SelfCut stops trying until you connect again or a ProRes export needs it.

To stop using it, press `ui:companion.disconnect`: SelfCut no longer opens it. With `ui:companion.forget`, this browser also loses its access until you connect it again.

## What the panel shows

`ui:menu.edit/menu.edit.companion` is where everything about the Companion is set. Once connected, it shows:

| Line | What it means |
| --- | --- |
| `ui:companion.version` | The version of the Companion on this computer |
| `ui:companion.formats` | The [extra formats](../native-formats/) this computer can write |
| `ui:companion.renders` | The folder where its exports arrive |
| `ui:companion.agents` | What [agents](../agents/) may do, and which ones are connected |
| `ui:companion.mcp.title` | The texts to copy into your agent |

At the top right of the editor, a small icon tells you that the Companion is connected. When an agent is working, its name is shown there. The icon turns orange if the connection is lost, and a click on it opens the panel. Without a Companion, there is no icon.

## The icon next to the clock

The Companion has no window. It is an icon next to the clock on Windows and Linux, and in the menu bar on a Mac. Click it to open its menu:

| Entry | What it does |
| --- | --- |
| **Ready, nothing connected** | The Companion is running, and neither an editor nor an agent is using it |
| **Connected to the editor** | SelfCut is open and connected. When an agent works, its name appears here |
| **Open SelfCut** | Opens the editor in your browser |
| **Open renders folder** | Opens the folder where its exports arrive |
| **Forget paired browsers** | Withdraws the access of every browser. Each one has to connect again |
| **Version, up to date** | Click to look for a new version |
| **Restart to update** | A new version is ready. Click to switch to it now, or leave it: it happens by itself later |
| **Quit** | Closes the Companion. It opens again the next time you open SelfCut, or when an agent needs it |

If you do not see the icon on Windows, click the arrow next to the clock: Windows hides some of them there. On Linux, some desktops such as GNOME only show it with an extension. The Companion works without it.

It does not start with your computer. If you or an agent opened it and SelfCut never connected to it, it stays until you quit it.

## Updates

They happen on their own, without a window or a question. The Companion waits until nobody is using it to restart. If a new version does not start, the one before comes back by itself.

You can also install it again over the old one. If an export is in progress, the installation waits up to a minute for it, then leaves the old version in place: do it again once the export is done.

## If it stops

Your edit carries on, because your project lives in the browser. Only an export the Companion was writing has to be started again. SelfCut reconnects when it is back.

## Messages you may see

While it connects:

- `ui:companion.phase.connecting`\
  SelfCut checks whether the Companion is already open. This takes a moment.
- `ui:companion.phase.launching`\
  The browser is asking whether to open it. Accept. If you do not see the question, it may be behind another window. `ui:companion.cancel` stops the attempt.

When something is in the way:

- `ui:companion.failure.notFound`\
  Install it, or open it yourself like any other app, then press `ui:companion.retry`.
- `ui:companion.failure.notPaired`\
  The browser's question was closed or refused. Press `ui:companion.retry` and accept it.
- `ui:companion.phase.blocked`\
  You, or your browser, refused access earlier. Click the icon to the left of the address, open the site settings, allow access to the local network or to apps on this device, then press `ui:companion.retry`.
- `ui:companion.phase.incompatible`\
  One of the two is older than the other. Quit the Companion from its icon, reload SelfCut, then connect again. If the message stays, install the Companion again.
- `ui:companion.failure.browser`\
  Use Chrome or Edge.
- `ui:companion.failure.error`\
  Quit the Companion from its icon, open it again and connect. If you pressed the button many times in a row, wait a minute first.

Later on:

- `ui:companion.phase.lost`\
  The Companion was closed, or is restarting for an update. Your project is safe and you can keep editing. SelfCut reconnects by itself for about ten minutes. After that, press `ui:companion.connect`.
- `ui:companion.phase.absent`\
  Nothing is wrong: this browser is not using the Companion at the moment.

## What stays private

Your videos stay on your computer. The Companion only goes online to look for its updates, and only the browsers you connected can use it.

The exception is what an AI agent asks for, if you use one. See [what your agent receives](../agents/).

## Which browsers

Chrome and Edge. Safari does not let a website reach an app on your computer: the editor works there in full, without the Companion. There is no Companion for phones and tablets.

## Removing it

- **Windows**: in Settings, Apps, remove SelfCut Companion.
- **macOS**: quit it from its icon, then move SelfCut Companion to the Trash. It is in the Applications folder of your user folder.
- **Linux**: paste this line in a terminal.

```
~/.local/bin/selfcut-companion uninstall
```

Your exports and your projects stay. So do the copies kept from before an agent changed a project file: see [getting a project back](../troubleshooting/).
