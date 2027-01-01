# Local Companion: architecture and protocol

The Companion is an optional native app. SelfCut never needs it: every editing
and export feature of the browser editor works without it, and a Companion that
goes away mid-session costs nothing but the extra capabilities.

This document is the contract between the three parts that talk to each other.
When code and document disagree, fix one of them in the same change.

## The one decision everything follows from

**The Companion holds no editing code.** SelfCut already has one engine: the
Zustand store, `src/model/`, the compositor and the exporter. A native
reimplementation would drift from it. So the Companion is a broker written in
Rust, and the engine always runs where it already works, in a page:

- **a tab**: the user's own editor, connected to the Companion. It owns its
  project (IndexedDB, undo history) and simply answers requests about it.
- **the engine**: the same web app, embedded in the Companion binary, opened in
  a headless Chrome / Edge / Chromium found on the machine. It holds the
  projects agents open from disk when no tab is involved.

Both run the same bridge code (`src/companion/`) and the same commands, so an
edit, a preview frame or a render is the same whoever asked for it.

```
 MCP client ──stdio──> selfcut-companion mcp ──┐ HTTP, agent secret
                                               v
 user's tab  <──WebSocket + HTTP, paired──> Companion (tray) ──> ffmpeg
 engine page <──WebSocket + HTTP, ticket──>    │
      ^── headless browser launched by ────────┘ files on disk
```

## The native app

- One Rust binary, `selfcut-companion`. No window, ever: a notification-area
  (tray) icon and its menu are the whole interface.
- `selfcut-companion` runs the tray app and the server. A second launch hands
  its arguments to the running instance and exits.
- `selfcut-companion <selfcut://...>` is what the OS runs for a link. The link
  comes alone: with any option or command next to it, nothing runs.
- `selfcut-companion mcp` is the stdio MCP server an agent spawns. It starts the
  tray app when it is not running, then forwards to it.
- `install`, `uninstall`, `status`, `doctor`, `update`, `quit` are support
  commands. `--no-tray` runs the server alone (headless Linux, tests).

**Install** is silent: run from anywhere, the binary copies itself to the
per-user application folder, registers `selfcut://`, starts from there. No
administrator rights, no wizard. It does not start at login: the editor opens it
as it loads, an agent when it first needs it. Over a running Companion that is exporting or
converting, it waits up to a minute, then gives up and says so.

**Closing.** It closes with the editor: 10 s after the last tab is gone, or 2
minutes after a link when no tab came, or after a tab went silent without closing
(the machine slept). It first waits for whatever else is there:
an agent, the engine, a job. Started by hand or by an agent, it stays until a tab
has been connected to it, or until it is told to quit. With `--no-tray` it always
stays. When an update is waiting, it restarts into it instead, with
`--for-editor`, so that the new version is watched as it starts, and closes in
its turn.

**Uninstall** removes the app, its registration and its private state, except
the `backups` folder: those copies of projects exist nowhere else.

**Updates** are silent: the release published by CI on GitHub is checked at
start and every 12 hours, downloaded, verified, swapped in, and picked up when
the app is idle (no tab, no engine, no job, no agent) or at the next start.

Before the swap the new version runs its own `self-test`: it serves on a free
port with a scratch state, answers, and has the editor in it. Then it is on
trial. The version before is kept in the state folder (`previous`), and
`update.json` counts the starts of the new one. The trial ends well after 30 s of
running and answering, or when it quits because it was asked to. It ends badly
when the version before, which waits for it, gets no answer within a minute, or
at the third start that did not last. The version before then takes its place
back, and that release is not installed again.

**Releases** are made by `.github/workflows/companion.yml`: a version in
`companion/Cargo.toml` that has no release yet is built for the five targets and
published as `companion-v<version>` once merged to `main`. With the optional
repository secret `COMPANION_SIGNING_KEY` (Ed25519, PEM) builds embed its public
half and refuse any update it did not sign, so that key can never be lost. The
checks in `companion-check.yml` gate a release and run on pull requests. They do
not gate the deploy of the site, which must not wait for an optional app.

## Ports and discovery

Loopback only: `127.0.0.1`, first free of **47811, 47812, 47813**. The three
ports are what the hosted editor's CSP allows, so there is no scan beyond them.

The editor **never** probes on its own for a visitor who has not opted in:
browsers show a local-network permission prompt for it. It probes when the user
asks to connect, and at load only when this browser is already paired and the
permission is already granted.

In that same case, a page that finds no Companion at load opens
`selfcut://launch`, once, when it is visible. Quitting from the tray is therefore
respected until the next load. After three loads in a row that got no answer (the
app was removed, or the browser's question was refused) they stop doing it, until
the next connection. Chrome and Edge let one such link through without a click
since the last interaction with any page, and ask nothing when the user ticked
"always allow".

`selfcut://` links:

| Link | Meaning |
| --- | --- |
| `selfcut://pair?code=<43 char base64url>` | start if needed, and accept this pairing code once, within 2 minutes |
| `selfcut://launch` | start if needed, nothing else |

Pairing needs no typing. The page generates 32 random bytes, opens the `pair`
link (the browser asks the user whether to open the Companion), then proves to
`/v1/pair` that it knows the same code. The code travelled through the operating system, and
the request carries an `Origin` the browser vouches for: together they say which
page the user meant. The post may come first: it waits up to 20 s for the link.

### Proving who answers

Any program, another user's included, can listen on the three ports first and
answer `/v1/hello`. So neither side hands over a secret, or anything that opens
the other side, before the other has proved itself. Everything below is
HMAC-SHA-256, in unpadded base64url, over lines joined by `\n`:

- `K` = SHA-256 of the shared secret (the pairing code, the page token or the
  agent secret), taken over the UTF-8 text of the secret as it travels, not over
  the bytes that text decodes to. Its 32 raw bytes are the HMAC key. It is what
  the Companion stores for a page token.
- `id(K)` = SHA-256 of `selfcut-id` followed by the 32 bytes of `K`, in base64url.
  It says which secret is meant and opens nothing.
- `nonce` = 32 random bytes in base64url, new for every request.
- `port` = the port the page connected to, and the one the Companion listens on.
  It is part of every proof, so an impostor cannot have the real one answer for
  it.

**Pairing.** The page posts `{id, nonce, proof}` to `/v1/pair` on every port that
answers `/v1/hello`, with `proof = HMAC(K, "selfcut-pair\nclient\n<port>\n<nonce>")`
and never the code itself. The answer is `{token, proof}` with
`proof = HMAC(K, "selfcut-pair\nserver\n<port>\n<nonce>\n<token>")`. The page
drops an answer whose proof is wrong.

**Afterwards.** Before a page sends its token anywhere, it posts `{id, nonce}` to
`/v1/prove` and checks `proof = HMAC(K, "selfcut-prove\n<port>\n<nonce>")`. It
does so once per connection it opens, and again whenever it has lost it. `404
unknown` means the pairing is not known there. The `mcp` process does the same
with the agent secret.

`companion/schema/proofs.json` holds worked examples. The tests on both sides
check against them.

### The page id

The tabs of a browser share one token, so a token does not say which of them is
asking. Every page picks a random id when it loads (1 to 64 characters of
`A-Za-z0-9_-`), keeps it for as long as it lives, its WebSocket reconnecting
included, and sends it as `X-Session` with every authenticated request,
`POST /v1/session` too.

An encode or a conversion belongs to the token and the page id it was started
with. Five seconds after the last WebSocket of that pair closed, unless the page
is back by then, what it started is stopped and its partial files are removed.
A reloaded page has a new id: what it had running before ends the same way. The
id is no credential. It opens nothing, and only ever reaches jobs started with
the same token.

## Security model

Defends against: any web page the user visits, DNS rebinding, other users of the
same machine, an agent talked into touching files it should not. Does not defend
against malware already running as the user.

- Binds `127.0.0.1` only. `Host` must be `127.0.0.1:<port>` or
  `localhost:<port>`, else 403.
- A request carrying an `Origin` must carry an allowed one:
  `https://selfcut.alegzandr.com`, the Companion's own origin, or one added with
  `--allow-origin` (development). CORS headers are echoed only for those.
- Three credentials that never stand in for one another:
  - **page token**: 32 random bytes from pairing, bound to the origin that
    paired, stored hashed (SHA-256), revocable from the tray and the editor;
  - **engine ticket**: single use, 30 s, given to the page the Companion opened
    itself, exchanged for an in-memory page token. It reaches the page through a
    private file of its profile, not a command line others could read;
  - **agent secret**: regenerated at each start, in the state file (mode 0600 /
    per-user profile). Requests carrying any `Origin` are refused on agent and
    control routes, so no page can use it even if it leaked.
- Constant-time comparison for all three. Five wrong pairing codes in a minute
  lock pairing for a minute.
- **Files**: agents read and write only inside allowed roots (default: the
  user's home, minus dot-directories and the OS's own private folders), after
  resolving symlinks. Only media, subtitle, `.cube` and `.selfcut` files are
  read. Writes create new files; replacing one takes `overwrite: true`, and only
  for the extensions the Companion produces. A file any project uses as a source
  is never replaced, whatever was passed.
- `selfcut-companion mcp --root <folder>` confines that agent: its folders travel
  with each of its calls and replace the default for it, whether or not the tray
  app was already running.
- ffmpeg is given files nobody vouches for. It reads real media containers only
  (`-format_whitelist`), so that a playlist or a manifest dressed as a video
  cannot make it open something else.
- The user's tab decides what agents may do with it: `edit`, `view` or `off`.
  Enforced in the page. Every agent edit is one undo step there.
- Updates come over TLS from the pinned repository's releases, match the
  digest GitHub publishes for the asset, never go down in version, and must
  carry a valid ed25519 signature whenever the build embeds a public key. The
  version before is kept until the new one has started and answered, and comes
  back if it does not.

## HTTP API

JSON unless said otherwise. Errors: status >= 400 and
`{"error":{"code":"snake_case","message":"for a human","details":{}?}}`.
`P` = page token (`Authorization: Bearer`), `A` = agent secret.

| Route | Auth | |
| --- | --- | --- |
| `GET /v1/hello` | origin only | `{app:"selfcut-companion", version, protocol:1}` |
| `POST /v1/pair` `{id, nonce, proof}` | origin only | `{token, proof}` |
| `POST /v1/prove` `{id, nonce}` | origin, or none for an agent process | `{proof}` |
| `DELETE /v1/pair` | P | forget this token |
| `POST /v1/engine` `{ticket}` | own origin | `{token}` |
| `GET /v1/status` | P or A | `Status`, below |
| `POST /v1/session` | P | `{ticket}` for the WebSocket, single use, 30 s |
| `GET /v1/ws` | WS subprotocols `selfcut.v1`, `ticket.<ticket>` | session |
| `GET /v1/media/:id` | P | file bytes, `Range` supported |
| `POST /v1/media/:id/convert` | P | `{id}`: a convert job on a file on disk |
| `PUT /v1/outputs/:id` | P | raw body: the finished file of a render; `{path, name, size}` |
| `POST /v1/encode` `EncodeRequest` | P | `{id, name}` |
| `PUT /v1/encode/:id/audio` | P | WAV body, before the first frame |
| `POST /v1/encode/:id/frames?index=n` | P | body: 1..k whole RGBA frames |
| `POST /v1/encode/:id/finish` | P | `{path, name, size}` |
| `DELETE /v1/encode/:id` | P | abort, delete the partial file |
| `POST /v1/convert` | P | body: a source file, `X-File-Name` percent-encoded; `{id}` |
| `GET /v1/convert/:id` | P | `{state:"running"\|"done"\|"failed", progress, error?, name?, size?}` |
| `GET /v1/convert/:id/file` | P | the converted file |
| `DELETE /v1/convert/:id` | P | cancel, clean up |
| `POST /v1/reveal` `{path}` | P | show an output of this session in the file manager |
| `GET /v1/agent/tools` | A | `{tools, instructions}` in MCP shape |
| `POST /v1/agent/call` `{tool, arguments, client:{id,name}}` | A | NDJSON stream, below |
| `POST /v1/control/link` `{url}` | A | a `selfcut://` link from a second launch |
| `POST /v1/control/quit` `{ifIdle?}` | A | with `ifIdle`, `409 busy` while an export, a conversion or a call runs |
| `GET /app/`, `/assets/`, ... | none | the embedded editor, with COOP/COEP/CORP |

```ts
interface Status {
  version: string;
  platform: 'windows' | 'macos' | 'linux';
  /** What an MCP client has to be configured with. */
  mcp: { command: string; args: string[] };
  ffmpeg: { available: boolean; version?: string };
  /** Native export formats this machine can really produce (probed, not assumed). */
  formats: NativeFormat[];
  folders: { projects: string; renders: string };
  agents: { id: string; name: string }[];
}
interface NativeFormat {
  id: 'prores422hq' | 'prores4444' | 'dnxhr_hq' | 'h264_hw' | 'hevc_hw';
  ext: 'mov' | 'mp4';
  /** Encoder ffmpeg will run, e.g. "hevc_videotoolbox". */
  encoder: string;
  hardware: boolean;
}
interface EncodeRequest {
  format: NativeFormat['id'];
  width: number; height: number; fps: number;
  /** Exact number of frames that will be posted. */
  frames: number;
  audio: boolean;
  /** Base name without extension. */
  name: string;
  /** Average video bitrate for the hardware formats, bits/s. */
  videoBitrate?: number;
  /** Present when an agent asked: where the file goes. */
  outputId?: string;
}
```

`fps` is 1 to 480. Width and height are even, except for ProRes 4444.

Frames are 8-bit RGBA, tightly packed, straight from the compositor. The
response to each `frames` post is the backpressure. ffmpeg converts to BT.709
limited range and tags the file so.

`POST /v1/agent/call` answers with one JSON object per line:
`{"type":"progress","value":0.4,"message":"..."}` any number of times, then
exactly one `{"type":"result","content":[...],"structuredContent":{...},"isError":false}`
in the shape of an MCP `tools/call` result. Closing the connection cancels.

## Session protocol (WebSocket, JSON text frames)

Page → Companion, first message:

```ts
{ type: 'hello', role: 'tab' | 'engine', protocol: 1, appVersion: string,
  access: 'edit' | 'view' | 'off', project: ProjectBrief | null }
```

Then, both directions:

```ts
// Companion → page
{ type: 'request', id: number, method: string, params: object }
{ type: 'cancel', id: number }
{ type: 'agents', agents: { id: string; name: string }[] }
// page → Companion
{ type: 'progress', id: number, value: number, message?: string }
{ type: 'response', id: number, ok: true, result: CommandResult }
{ type: 'response', id: number, ok: false, error: { code: string; message: string; details?: unknown } }
{ type: 'event', name: 'project', project: ProjectBrief | null }   // debounced
{ type: 'event', name: 'access', access: 'edit' | 'view' | 'off' }

interface ProjectBrief { id: string; name: string; durationMs: number; clips: number; revision: number }
interface CommandResult {
  data: unknown;                     // becomes structuredContent
  images?: { mimeType: string; data: string /* base64 */; label?: string }[];
  mutated?: boolean;                 // the project changed: the engine's file is rewritten
}
```

`ping`/`pong` are WebSocket level, every 20 s. The Companion closes with 4400
(no valid `hello`), 4401 (credential revoked), 4403 (wrong role) or 4426
(another protocol version).

A request whose connection dropped after it was sent may have been carried out:
an edit is never retried, and the agent is told that its outcome is unknown.

Methods the page answers:

| Method | Params | Who |
| --- | --- | --- |
| `command` | `{name, args, agent:{id,name}}` | both: an engine tool, below |
| `project.load` | `{document: string \| null, name, aspectRatio?, media: {assetId, item: MediaItem}[]}` | engine only |
| `project.serialize` | `{}` → `data: {document: string, name: string}` | both |
| `media.import` | `{items: MediaItem[], place: 'none' \| 'append', agent}` | both |
| `media.relink` | `{assetId, item: MediaItem, agent}` | both |
| `render` | `RenderParams` | both |

```ts
interface MediaItem { mediaId: string; name: string; size: number; lastModified: number }
interface RenderParams {
  presetId?: string;                 // a web preset ("youtube-1080", ...), or
  native?: NativeFormat['id'];       // a native format at `width`x`height`
  resolution?: '720' | '1080' | '1440' | '4k';
  range?: { startMs: number; endMs: number } | null;
  normalize?: boolean;               // default true for web presets
  outputId: string;                  // PUT /v1/outputs/:id, or EncodeRequest.outputId
  agent: { id: string; name: string };
}
```

`document` is a `.selfcut` file, byte for byte the format the editor saves. The
format is untouched by the Companion: it keeps the location of the sources in
its own state (matched by name, size and date, then by looking next to the
project), so a project file never carries a path from someone's machine.

## MCP tools

Two families, one list for the agent.

**Engine tools** are defined once, in TypeScript, in
`src/companion/commands/`: name, description, zod schema, implementation over the
store. `npm run companion:schema` writes `companion/schema/engine-tools.json`,
which the Rust binary embeds; a unit test fails when it is stale.

**Companion tools** (projects on disk, files, renders, jobs) are defined in
Rust, because they are about the machine.

Every tool takes an optional `project`: the id returned by `list_projects`,
`create_project` or `open_project`. Omitted, it means the project this agent used
last, else the one open in the user's tab, else an error that says what to do.

## Rust module boundary

`companion/src/agent/` (tools, jobs, MCP stdio) sits on top of the rest through
these, and nothing else:

```rust
/// Everything shared, cheap to clone (Arc inside).
pub struct App { pub hub: Hub, pub engine: Engine, pub files: Files, pub media: Media,
                 pub outputs: Outputs, pub config: Config, .. }

#[derive(Serialize)] pub struct ApiError { code: Cow<'static, str>, message: String, details: Option<Value> }

impl Hub {     // connected pages
    pub fn pages(&self) -> Vec<PageInfo>;            // id, role, access, project brief
    /// Dropping the future sends `cancel` to the page.
    pub async fn request(&self, page: PageId, method: &str, params: Value,
        progress: Option<mpsc::UnboundedSender<Progress>>) -> Result<CommandResult, ApiError>;
    pub fn set_agents(&self, agents: Vec<AgentInfo>);
}
impl Engine {  // the headless page
    pub async fn ensure(&self) -> Result<PageId, ApiError>;  // launch or reuse, waits for `hello`
    pub fn hold(&self) -> EngineHold;                        // no idle shutdown while alive
    pub async fn shutdown(&self);
}
impl Files {   // the path jail
    pub fn read_path(&self, path: &str) -> Result<PathBuf, ApiError>;
    pub fn write_path(&self, path: &str, overwrite: bool) -> Result<PathBuf, ApiError>;
    pub fn roots(&self) -> &[PathBuf];
}
impl Media {   // files pages may fetch from /v1/media/:id
    pub fn register(&self, path: &Path) -> Result<MediaItem, ApiError>;
    pub fn path_of(&self, media_id: &str) -> Option<PathBuf>;
    /// Remembered location of a source, by name + size + date.
    pub fn locate(&self, name: &str, size: u64, last_modified: i64, near: Option<&Path>) -> Option<PathBuf>;
}
impl Outputs { // destinations of renders
    pub fn create(&self, path: PathBuf, overwrite: bool) -> String;  // output id; written atomically
    pub fn finished(&self, id: &str) -> Option<OutputFile>;          // path, size
    pub fn discard(&self, id: &str);
}
```

## Layout

```
companion/            the Rust crate
  schema/             generated engine tool definitions
src/companion/        everything in the web app that knows the Companion exists
  protocol.ts         types above, ports, constants
  client.ts           discovery, pairing, selfcut:// launch, HTTP
  session.ts          the WebSocket session and request dispatch
  store.ts            connection state for the UI (its own small store)
  commands/           engine tools
  engineHost.ts       the headless page
  nativeExport.ts     compositor frames → ffmpeg
  convert.ts          sources the browser cannot read
src/ui/companion/     the panel, native formats, messages about agents' edits
e2e/companion-*.spec  the real binary with an MCP client
                      (playwright.companion.config.ts)
```

`src/companion/` is loaded with dynamic imports: a visitor who never connects
downloads none of it beyond a stub.
