# Receiving a clip from Rollback

Rollback is a Windows app that records game clips. Its "Open in SelfCut" button
opens the browser on SelfCut with the clip already on the timeline of a new
project. The file goes from one program to the other on the same computer:
nothing passes through the internet, and the Local Companion is not involved.

This document is the contract between the two. When code and document disagree,
fix one of them in the same change, and tell the other side.

## The contract

1. Rollback opens `https://selfcut.alegzandr.com/app/#receive=<port>.<ticket>`
   - `port`: 47821, 47822 or 47823. Nothing else is accepted.
   - `ticket`: 43 base64url characters.
2. SelfCut asks for `GET http://127.0.0.1:<port>/v1/clip` with
   `Authorization: Bearer <ticket>`.
3. Rollback answers 200 with the bytes of the file and:

   | Header | |
   | --- | --- |
   | `Content-Type` | `video/mp4` |
   | `Content-Length` | the size of the file, never 0 |
   | `X-File-Name` | the name of the file, through `encodeURIComponent` |
   | CORS | what the origin needs, `X-File-Name` and `Content-Length` exposed, preflight included |

4. Otherwise: `401` unknown ticket, `403` origin refused, `410` already fetched or
   expired.
5. A ticket is good for one complete transfer and lives 5 minutes. A transfer that
   was interrupted can be started again within that time. Rollback accepts only
   the origin `https://selfcut.alegzandr.com`, and closes its port after the
   transfer.

The `Authorization` header makes the browser send a preflight first. The error
answers need `Access-Control-Allow-Origin` as much as the 200 does: without it
the page cannot read the status, and says that Rollback did not answer.

## What SelfCut does with it

- The hash is read once and taken off the address before anything else, so a
  reload or a bookmark repeats nothing. A link opened in a tab that is already on
  the editor works too.
- Without such a hash there is no request to this computer, and no question from
  the browser. A malformed one is an expired link: no request either.
- Chrome asks once whether the page may access the apps on this device. A dialog
  says why first, and only when the browser is about to ask.
- The clip comes first, the project second. The file is fetched whole, then
  probed, then a project named after it is created and the clip placed at 0
  through the normal import. Until then the open project is not touched, and a
  failure leaves no empty project behind.
- It waits for `initPersistence()`: the restore of the last session would replace
  the new project.
- The project open before is kept, in this tab or in another.
- Every audio track gets a clip on its own track, linked to the picture. That is
  what an import does with any video. Rollback writes the sound of the computer
  first and the microphone second.

### Where the bytes go

The file is written to the origin's private storage (`received/`) as it arrives,
never held in memory whole. The library then makes its own copy, in the browser or
in the storage folder, as for any import. So before the first byte the room for
both is checked, or for one where a storage folder takes the other.

The received file stays for as long as the page does, because the open project
decodes from it. A Web Lock says so to other tabs, and the next start deletes what
no page holds. The exception is a private window, whose database refers to the
file instead of copying it: there it stays until the window closes, and takes
everything with it.

### What can go wrong

| Failure | When | Same link again |
| --- | --- | --- |
| `expired` | 401, 410, malformed link | no |
| `blocked` | the browser denies access to the apps on this device | yes |
| `unreachable` | nothing answered | yes |
| `browser` | nothing answered, in Safari, which blocks 127.0.0.1 from https pages | no |
| `noSpace` | not enough room, checked first and on every write | yes |
| `interrupted` | the connection dropped, or fewer bytes than announced | yes |
| `refused` | 403 | no |
| `unexpected` | any other answer: status, type, no size | yes |
| `unreadable` | it arrived, and the browser cannot decode it | no |

## Security

- `connect-src` allows `http://127.0.0.1` on the three ports and nothing more. The
  same list (`RECEIVE_PORTS`) validates the link and builds the CSP.
- The link gives a port out of three and a ticket. Host, path and method are
  constants, and a redirect is an error.
- The ticket is never logged, displayed or stored, and leaves the address at once.
- The file name is another program's text: `clipFileName` drops paths, control and
  bidirectional characters, bounds the length and forces `.mp4`. Private storage
  uses a random name instead.
- Whoever listens on the port could answer in Rollback's place. All it can do is
  hand over a file, which is treated like any file dragged onto the editor. It
  would learn a ticket that opens one clip, once.

## Layout

```
src/receive/link.ts        ports, parsing of the hash, file and project names
src/receive/transfer.ts    the request, the writing, the failures
src/receive/receive.ts     the steps in order, and their state for the dialog
src/ui/ReceiveDialog.tsx   explanation, progress, errors
src/lib/loopback.ts        the browser's permission, shared with the Companion
src/lib/opfs.ts            openReceivedFile, sweepReceivedFiles
e2e/receiveClip.spec.ts    all of it, against e2e/fakeRollback.ts
```
