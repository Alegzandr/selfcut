---
title: Working with an AI agent
nav: AI agents
description: Connect Claude Code, Claude Desktop or another agent, ask for edits in plain words, and decide what it may see and change.
---

If you already use an AI agent, it can work in SelfCut: find footage, cut, add titles, adjust the sound and the colour, look at the result and export it. What it makes is an ordinary project, which you can open and change.

SelfCut does not provide an agent: you bring yours. Any agent that supports MCP will do, Claude Code and Claude Desktop among them.

## Setting up your agent

[Install the Companion and connect the editor](../companion/) first. Then choose `ui:menu.edit/menu.edit.companion` and open `ui:companion.mcp.title`. It shows two texts to copy, ready for your computer.

**With Claude Code**

1. Copy the first text.
2. Paste it in a terminal and press Enter.
3. Start Claude Code again.

**With Claude Desktop**

1. Copy the second text.
2. In Claude Desktop, open Settings, Developer, Edit Config.
3. Paste the text in the file that opens, save it, and restart Claude Desktop. If the file already lists other tools, add the `selfcut` part next to them.

**With another agent**, paste the second text in its settings, where it lists its tools.

You do this once. From then on, your agent opens the Companion when it needs it.

**To check that it works**, ask your agent: "What is open in SelfCut?" It should name your project. In the panel, `ui:companion.agents.none` is replaced by the name of your agent.

## What you can ask for

Say what you want as you would to a person.

| You want to | For example |
| --- | --- |
| Start a project | "Create a 9:16 project called Recap with the videos from my Trip folder." |
| Sort footage | "Look through these clips and tell me which ones are sharp." |
| Cut | "Close the gaps between the clips and cut the silences out of the interview." |
| Add text | "Open on the title Highlights #12, and add the subtitles from interview.srt." |
| Adjust | "Turn the music down under the voice, and warm up the second shot." |
| Check | "Look at one frame every five seconds and fix what is badly framed." |
| Export | "Export it for TikTok in 1080p, then a ProRes master." |

It can also blur an area, animate a move, set transitions and speed, place markers and change the format of the project.

## In front of you, or on its own

**In the project you have open.** Say so: "in the project I have open". The edits land on your timeline as you watch, and you can keep working. With SelfCut open in several tabs, the agent takes the one you used last. If you open another project in that tab, it stops rather than change the wrong one.

**In a project file.** An agent can create a project or open one of your `.selfcut` files, even when SelfCut is closed. This needs Chrome, Edge or Brave on your computer. The file is saved after every change. Open it with `ui:menu.file/menu.file.open` to see the result.

To let an agent try things without touching your edit, ask it to work on a copy.

## Deciding what it may do

In `ui:menu.edit/menu.edit.companion`, choose what agents get for the projects open in this browser:

| Setting | The agent can |
| --- | --- |
| `ui:companion.access.edit` | See the project, export it and change it |
| `ui:companion.access.view` | See the project and export it, without changing it |
| `ui:companion.access.off` | See nothing of it |

The choice applies at once, even to an agent at work. It does not cover the project files on your disk, which an agent can open by itself.

## Undoing

Each change an agent makes is a step you can undo. A message tells you which agent did what, with an `ui:companion.undo` button. When several changes follow each other closely, the message counts them and the button takes them all back. If the agent itself went back a step, there is no button: use `key:ctrl+Z` or `key:ctrl+shift+Z`. `key:ctrl+Z` works as always.

## Your files

- An agent can use the files in your user folder, but not hidden folders or those of the system.
- It only opens videos, sounds, images, subtitles, `.cube` colour files and SelfCut projects.
- Your videos are never changed.
- It should only replace a file when you ask for it. Otherwise it creates a new one.
- Before an agent first changes one of your project files, the Companion keeps a copy. See [getting a project back](../troubleshooting/).
- If you save a project file while an agent is working on it, yours stays as it is. The agent's version is placed next to it.

The projects it creates go to the `SelfCut/Projects` folder, in your videos folder.

## What your agent receives

Your video files stay on your computer. What the agent looks at is sent to it, and usually to the company that provides it, under that company's terms:

- the names of the files and folders it goes through,
- the content of the project, texts included,
- the images it asks for, taken from your videos or from the edit.

SelfCut sends these to nobody else. For a project that must not leave your computer, choose `ui:companion.access.off` and do not ask an agent to open its file.

## Limits

- An agent can make mistakes. Look at the result before you publish it.
- An agent does not hear your video. It judges the sound by its levels and its silences.
- It cannot start the automatic subtitles. Give it a text or a subtitle file, or [transcribe in the editor](../subtitles/) first.
- If the videos of a project file have moved, it looks near the project and among those it already knows. If it does not find them, tell it where they are.
- It does not change a project saved by a newer version of SelfCut than its own, so that nothing is lost from it. The Companion updates itself: quit it from its icon, open it again and try a little later.
