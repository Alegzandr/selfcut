# SelfCut for AI agents (MCP)

With the [Local Companion](https://selfcut.alegzandr.com/en/docs/companion/) installed, any agent that speaks the
Model Context Protocol can edit video in SelfCut: look at footage, cut it, add
titles and captions, check frames, render files. It works through the editor's
own engine, never by clicking in it, so what it makes is an ordinary SelfCut
project that you can open and change.

None of this is needed to use SelfCut. The editor in the browser stays complete
without the Companion and without an agent.

## Connect an agent

The Companion menu in SelfCut shows the exact command for your machine. Most
clients take this form:

```json
{
  "mcpServers": {
    "selfcut": {
      "command": "/path/to/selfcut-companion",
      "args": ["mcp"]
    }
  }
}
```

With Claude Code: `claude mcp add selfcut -- /path/to/selfcut-companion mcp`.

The client starts that process, which speaks MCP on stdin and stdout. Nothing
else starts until the agent first uses a tool: then the Companion appears in the
notification area, if it was not there yet. When it restarts, for an update for
example, the agent carries on with its next call.

## Where an agent works

**On what you see.** When SelfCut is open and connected, its project is called
`live`. You watch the edits happen, and each call is one undo step. You decide
what agents may do there, in the Companion menu: edit, look, or nothing.

**On its own.** An agent can create a project or open a `.selfcut` file without a
tab. That takes Chrome, Edge or Chromium on the machine, which the Companion
runs without a window. These projects save themselves after every change.

Every tool that works on a project takes an optional `project`: `live`, or the id
that `list_projects`, `create_project` and `open_project` return. Left out, it
means the project this agent used last, else the live one. When that project is
gone (the tab was closed, or you opened another project in it) the agent gets an
error instead of quietly editing something else.

## Tools

Times are milliseconds, positions and sizes are fractions of the frame (0.5 is
the middle), volumes are dB. The definitions the agent receives hold every
argument with its limits; this is the overview.

### Projects and files

| Tool | |
| --- | --- |
| `companion_status` | What is connected and open, ffmpeg, native formats, folders |
| `list_projects` | The live project, the ones opened from disk, the files in the projects folder |
| `create_project` | A new project and its file. `name`, `aspect_ratio`, `path` |
| `open_project` | Open a `.selfcut` file. Lists sources that were not found |
| `close_project` | Let go of a project opened from disk |
| `save_project_as` | Write a copy, of the live project too. `path`, `overwrite` |
| `list_media` | Media, subtitle, LUT and project files of a folder. `directory`, `recursive` |
| `import_media` | Bring files into the project. `paths`, `place`: `none` or `append` |
| `relink_media` | Point an asset at its file after it moved. `asset_id`, `path` |

### Looking and editing

| Tool | |
| --- | --- |
| `get_project` | Tracks, clips, markers, assets, duration |
| `get_clips` | Everything about some clips |
| `list_options` | Presets, effects, transitions, fonts and limits, by name |
| `inspect_media` | What is in a source: tracks, silences, levels, pictures |
| `edit_timeline` | A list of operations applied as one undo step, or not at all |
| `preview_frames` | Frames of the timeline as the export would draw them |
| `measure_loudness` | Loudness of the mix, in LUFS |
| `history` | Undo and redo |

`edit_timeline` carries all the editing: placing, trimming, splitting and moving
clips, speed, text, captions, shapes, sound, framing, colour, keyframes, masks,
redactions, transitions, effects, tracks and markers. `dry_run` checks a list of
operations without applying it.

### Rendering

| Tool | |
| --- | --- |
| `render_project` | Start a render and wait for it a little. `preset`, or `native_format` and `resolution`; `range`, `normalize`, `path`, `overwrite`, `wait_seconds` |
| `get_job` | Progress and result. `wait_seconds` answers as soon as it ends |
| `cancel_job` | Stop a render and drop what it wrote |
| `list_jobs` | Renders since the Companion started |

Presets are the ones of the export sheet (`youtube-1080`, `tiktok-1080`,
`mp3-192`, ...) and have to fit the project's shape. Native formats go through
ffmpeg: `prores422hq`, `prores4444`, `dnxhr_hq`, and `h264_hw` or `hevc_hw` where
the graphics card has an encoder. Without a `path`, the file goes to the renders
folder under a new name.

## Three workflows

### A rough cut from a folder

> Make a 30 second cut of the best moments in ~/Videos/trip, 16:9, with a title.

1. `companion_status`, then `list_media {"directory": "~/Videos/trip"}`
2. `create_project {"name": "Trip", "aspect_ratio": "16:9"}`
3. `import_media {"paths": ["~/Videos/trip/a.mp4", "~/Videos/trip/b.mp4"]}`, which
   returns an `asset_id` for each
4. `inspect_media` on each one, with pictures to choose from, or with silences to
   cut a recording
5. One `edit_timeline` for the cut:

   ```json
   {
     "summary": "Rough cut",
     "operations": [
       { "op": "add_clip", "asset_id": "a1", "source_in_ms": 4000, "source_out_ms": 9000, "ref": "open" },
       { "op": "add_clip", "asset_id": "a2", "source_in_ms": 500, "source_out_ms": 7500, "ref": "walk" },
       { "op": "set_transition", "clip_id": "$walk", "type": "dissolve", "duration_ms": 400 },
       { "op": "add_text", "text": "Trip", "at_ms": 300, "duration_ms": 2500, "y": 0.8 }
     ]
   }
   ```

6. `preview_frames {"count": 8}`, look, correct
7. `render_project {"preset": "youtube-1080"}`, then `get_job` until it is done

### Captions and a vertical version

> Caption interview.selfcut with interview.srt, and give me a vertical one too.

1. `open_project {"path": "~/Videos/interview.selfcut"}`
2. `import_media {"paths": ["~/Videos/interview.srt"]}`: the subtitles become a
   caption track, timed on the timeline
3. `preview_frames` where someone speaks, then
   `render_project {"preset": "youtube-1080"}`
4. `save_project_as {"path": "~/Videos/interview vertical.selfcut"}`, then
   `open_project` on that copy: the horizontal project stays as it is
5. `edit_timeline {"operations": [{"op": "set_aspect_ratio", "aspect_ratio": "9:16"}]}`
6. `preview_frames`: the framing of each shot is worth a look, and
   `set_transform` moves the ones that lost their subject
7. `render_project {"preset": "tiktok-1080"}`

Without a subtitle file, the agent can write the cues itself with the
`add_captions` operation, as long as it knows what is said and when.

### Working on your open project

> Tighten the project I have open: cut the pauses, and lower the music under the voice.

1. `get_project {"project": "live"}`
2. `inspect_media` with silences on the recording
3. `edit_timeline` with the cuts, and a `summary` that SelfCut shows you
4. `measure_loudness`, then `set_audio` on the music
5. `preview_frames`, and it tells you what it did

Each call is one undo step in your editor. To have it work on the side instead,
ask for a copy: `save_project_as`, then `open_project`.

## Your files

- Agents read and write inside your home folder, minus hidden folders and the
  system's private ones. To confine an agent, put `--root <folder>` before `mcp`
  in its settings: that folder replaces your home for this agent, whether or not
  the Companion was already running, and for no other. It can be repeated. The
  agent then sees no project, render or source outside of it. The project open in
  your browser is not a folder: the Companion menu decides about that one.
- They read media, subtitles, `.cube` and `.selfcut` files, nothing else.
- They create files. Replacing one takes `overwrite: true`, and only for the
  kinds of files SelfCut makes.
- Footage is never replaced, `overwrite` or not. That covers the files agents
  worked with since the Companion started and the last 2,000 from before, under
  whatever name, and files that a project open in the Companion or in a tab names
  by the same name and size. It cannot cover a project it has never opened.
- Before the first change to an existing project file, the original is copied to
  the `backups` folder of the Companion's private data. The ten latest of each
  project are kept.
- If a project file changed on disk while an agent was editing it, that file is
  left alone: the agent's version goes to `name (agent version).selfcut` next to
  it.
- A project saved by a newer SelfCut than the one inside the Companion can be
  looked at and rendered. It is not edited if that would lose part of the file.
- Pictures an agent asks for (`preview_frames`, `inspect_media`) are sent to the
  provider of its model, like the rest of your conversation with it. SelfCut
  itself sends them nowhere.

## Limits

- **No transcription.** Captions come from cues the agent writes or from a
  subtitle file. The automatic captions of the editor are not a tool.
- Agents see pictures and numbers, they do not hear: `inspect_media` and
  `measure_loudness` describe sound with levels.
- One project at a time is loaded without a tab. Going from one to another reads
  its sources again, which takes a while with large footage, and drops its undo
  history. While one is being rendered, the others have to wait.
- One render at a time per project.
- Renders are forgotten when the Companion stops. The files stay.
- A project file names its sources without saying where they are. The Companion
  finds the ones it has seen before and the ones next to the project; the rest
  has to be relinked.
- A `.selfcut` file over 48 MB is refused. Real ones are far below that.
- When you shut agents out of a tab, the Companion cannot tell which files that
  tab uses, unless an agent worked with them before.
- Without a Chromium-based browser, only the live project can be edited.

## When something fails

Tools answer errors that say what to do next, with a code for programs. The ones
worth knowing:

| Code | |
| --- | --- |
| `access_off`, `access_view_only` | Set in the Companion menu, by the user only |
| `project_gone` | The tab was closed or shows another project: say which one with `project` |
| `project_conflict` | The file changed under the agent. The edit is applied, in a file next to it |
| `render_running` | Wait with `get_job`, or `cancel_job` |
| `page_gone`, `connection_lost` | It is not known whether the edit was made: look before trying again |
| `path_not_allowed` | Outside the folders this agent may use |
| `is_a_source` | The file to replace is footage. Write to another path |
| `project_newer` | Saved by a newer SelfCut: update the Companion, edit it in the browser, or edit a copy |
| `project_too_large` | Not a project, whatever its name says |

`selfcut-companion doctor` checks ffmpeg, the browser and the folders. To talk to
the server by hand:

```
npx @modelcontextprotocol/inspector /path/to/selfcut-companion mcp
```
