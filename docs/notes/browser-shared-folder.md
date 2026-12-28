---
title: "A shared-folder exchange in the web app"
---

# A shared-folder exchange in the web app: what a browser gets from a folder

_Status: measured, and decided on 2026-12-27: the web app does not run a shared-folder exchange.
The console and the command line application do.
The question is reopened if an agency asks for it ([The decision](#the-decision)).
Nothing here is normative. See [docs/notes/README.md](README.md)._

## The short answer

| In Chrome | Mac, local folder | Mac, two network (SMB) shares | Windows, local folder and network share |
| --- | --- | --- | --- |
| Every write whole, or an error | yes | no | yes |
| The partner reads only whole files | yes | no | yes |
| Renaming onto a file the partner is reading | worked | worked | often refused, with an error |
| Each side's listing shows the other's changes | yes | yes | yes |
| Delete | yes | not for an accented name | yes |
| Exclusive create | no | no | no |

These are the results of a few short runs, not guarantees.

## The decision

The web app states the limit and points people to the console or the command line.
It is not built because of the failures in the table above: a write to a Mac's network share that is lost without an error, renames that Windows refuses, and no exclusive create on any system.
An agency that asks for it reopens the question, and [What it means for the web app](#what-it-means-for-the-web-app) lists what a build would have to handle.
[DESIGN.md](../DESIGN.md#web-application) states the limit as the web app's one exception to matching the command line.

## What the protocol needs of a folder

The two parties share nothing but the files in one directory, which they change by writing, renaming, and deleting, and read by listing and opening
([Core principle](../spec/FILE_SYNC.md#core-principle-the-directory-is-the-state-machine)).

- By default a file takes its final name by rename once written, so nobody reads half of it, and a reader waits for the byte count the name states ([Invariants](../spec/FILE_SYNC.md#invariants), I4a and I5a).
- The default rendezvous also needs an exclusive create for its lock file ([Phase 1, lock path](../spec/FILE_SYNC_RUN.md#phase-1----rendezvous-lock-path)).

In the Mac and Windows runs, the other side was a script making the command line's file calls, not the command line itself, and no exchange was run.

On both, Chrome writes through a `<name>.crswap` file beside the target, which a partner sees.
There is no exclusive create on either: Chrome "created" a lock file the other side already held.
Both parties would have to set [`lockless_rendezvous`](../EXCHANGE_REFERENCE.md), which uses no lock.

## Chrome on a Mac

On 2026-12-26, Chrome 159 on macOS 27.2.1 was given a folder dropped onto a page (not chosen in the folder picker).
It read at once and asked the person once before writing.

The network shares were on one Samba 4.23 server: one keeps named streams, as a Windows server does, and one does not.
The script reached them as a second, Linux, SMB client.

On all three folders, renames onto new and existing names succeeded, and each side's listing showed the other's changes within 15 ms.
Deleting a file worked too, apart from the accented name below.
Chrome refused names holding `:` or `"`, and writes to names over 248 bytes.

### What failed on the network shares

| | Local folder | Share with named streams | Share without |
| --- | --- | --- | --- |
| Partner reads not whole, during 25 renames onto one name | 0 of 1640 | 274 of 882 | 523 of 1540 |
| 32 MiB write | read back whole | reported success, file held 0 bytes | `NotFoundError`, file held 0 bytes |
| Removing a file with an accented name | worked | `NotFoundError` | `NotFoundError` |

- Some of the partial reads reported the file's full size and returned no bytes, or returned NUL bytes among the data.
  Reads during in-place rewrites failed the same way.
  A read that ended in a missing-name or busy error is not counted as partial.
- On the share without named streams, writes of new files often failed: 60 of 100 in the one case that counted them.
- That share also gained `._<name>` files beside the files written, some left behind.
  A plain Node write there made one too.
  The protocol leaves `._` names out of every listing ([File taxonomy](../spec/FILE_SYNC.md#file-taxonomy)).

## Chrome on Windows

On 2026-12-27, Chrome 159 on Windows 11 was given three folders, each chosen in Chrome's own folder picker: a local folder, and two on a Windows Server 2025 file server, one through a mapped drive and one through its server path.
The script worked on the server's own disk for the two network folders.

| | Local folder | Mapped drive | Server path |
| --- | --- | --- | --- |
| Writes that arrived whole, 100 bytes to 32 MiB | 215 of 215 | 215 of 215 | 215 of 215 |
| Writes with the connection cut: whole, error, lost without an error | not run | 11, 2, 0 | 11, 2, 0 |
| Replacing a file by rename while the partner reads it: failed | 51 of 100 | 44 of 100 | 42 of 100 |
| Rewriting a file in place while the partner reads it: failed | 35 of 100 | 40 of 100 | 49 of 100 |
| Replacing a file by rename with no reader: failed | 0 of 40 | 0 of 40 | 0 of 40 |
| The partner's renames onto a file Chrome is reading: refused | 35 of 267 | 147 of 265 | 127 of 263 |
| Longest wait for a change to show in the other side's listing | 419 ms | 289 ms | 522 ms |

### What held

- No write was lost without an error, in 645 plain writes and 26 with the connection cut.
  The cuts blocked the network for 10 or 120 seconds, or had the server close the open files or the session.
- Every read the partner made was whole, during renames and in-place rewrites alike.
- Delete worked, also straight after a write.

The 32 MiB write that failed on the Mac's network shares did not fail here, in 40 writes to each folder.

### What did not hold

- **Replacing a file while the partner reads it without pause.**
  The page got an `InvalidStateError` each time.
  Each try wrote a temporary file and renamed it, and the count does not say which of the two failed.
  When the script instead reached the server path through the share, 58 of 100 failed.
  The first write of a new file there failed with the same error, while the script was only listing the folder.
- **The partner's own renames onto a file Chrome is reading.** They were refused with `EPERM`.
- **A long name in a long path.**
  A 248-byte name failed on all three folders, because of the length of the whole path and not of the name.
  Chrome wrote files up to a path of 252 characters, since `.crswap` adds 7.
  The protocol allows names up to 255 bytes ([enforcement site 5](../spec/FILE_SYNC.md#the-five-enforcement-sites)); names built from the default ids, up to 110 characters in this run, were accepted.
- **A connection cut for 120 seconds.**
  The error reached the page only after about 83 seconds.
  An empty file was left under the final name, which these tests wrote to directly, with a `.crswap` file beside it.

Names holding `:` or `"` were refused, as on the Mac.

### After a browser restart

After the first restart Chrome asked again, and one press of "Allow on every visit" gave back all three folders.
After the second, the last one tried, it asked nothing.
Files in the chosen folder could then be written and renamed, but in a subfolder a rename was refused (`NotAllowedError`), while a write there still worked.

## Chromium on Linux

A run in Chromium 161, on a container folder and on a Mac folder mounted into the container, agreed with the Mac's local result:
renames, listings, reads during a replacement, and a hidden tab all held, and there was no exclusive create.
After a restart with "Allow on every visit", a rename in a subfolder was refused, as on Windows.

## What the runs do not show

- What causes each failure, or why the Mac's shares lost data and the Windows ones did not.
  The browser's system and the file server both differed, and no run crossed them: Chrome on a Mac with a Windows server, or Chrome on Windows with Samba.
- How often a real exchange would meet a refused rename.
- Synced folders (Dropbox, OneDrive, iCloud).
- Browsers other than Chrome and Chromium.

## What it means for the web app

This section is this page's reading of the results, not a measurement.

A shared-folder exchange would need the lockless rendezvous on both sides, on every system.
On a Mac's network share it could not rely on Chrome's answer, which reported success for an empty file.
On Windows, a build would have to handle:

- **A refused rename.** It would have to try again; the protocol's own [rename retry](../spec/FILE_SYNC_RUN.md#sftp-rename-retry) is for SFTP.
  The tests were harsher than an exchange, whose [message loop](../spec/FILE_SYNC_RUN.md#phase-2----message-loop-delete-mode) renames onto a new name, or one the partner has already deleted.
  The failed first write above shows that a new name is not always spared.
- **The restart.** The exchange's files would have to be in the chosen folder itself, not in a subfolder.
- **The path's length.** It would need shorter names, or a check that the longest name fits the folder.
- **A cut connection.** By default the empty file would have a temporary name, which no partner reads.
  With [`write_without_renaming`](../spec/FILE_SYNC_RUN.md#writing-without-renaming) it would have the final name, and the partner would wait for the byte count that name states.

For a shared folder, the web app produces an exchange file that the command line application runs ([DESIGN.md](../DESIGN.md)).
The measuring scripts and raw results are not in the repository.
