---
title: "A shared-folder exchange in the web app"
---

# A shared-folder exchange in the web app: what a browser gets from a folder

_Status: measured.
The web app runs no shared-folder exchange; the command line application does.
Whether to build it is open.
Nothing here is normative. See [docs/notes/README.md](README.md)._

## The short answer

In Chrome on a Mac, on a local folder, the file operations the protocol needs held, apart from an exclusive create.
On two network (SMB) shares mounted on that Mac, they did not all hold.

## What the protocol needs of a folder

The two parties share nothing but the files in one directory, which they change by writing, renaming, and deleting, and read by listing and opening
([Core principle](../spec/FILE_SYNC.md#core-principle-the-directory-is-the-state-machine)).

- By default a file takes its final name by rename once written, so nobody reads half of it, and a reader waits for the byte count the name states ([Invariants](../spec/FILE_SYNC.md#invariants), I4a and I5a).
- The default rendezvous also needs an exclusive create for its lock file ([Phase 1, lock path](../spec/FILE_SYNC_RUN.md#phase-1----rendezvous-lock-path)).

## What was measured

On 2026-12-26, Chrome 159 on macOS 27.2.1 was given a folder dropped onto a page (not chosen in the folder picker).
It read at once and asked the person once before writing.
The other side was a script making the command line's file calls, not the command line itself, and no exchange was run.

The network shares were on one Samba 4.23 server: one keeps named streams, as a Windows server does, and one does not.
The script reached them as a second, Linux, SMB client.

On all three folders, renames onto new and existing names succeeded, and each side's listing showed the other's changes within 15 ms.
Deleting a file worked too.
Chrome writes through a `<name>.crswap` file beside the target, which a partner sees.

There is no exclusive create: Chrome "created" a lock file the other side already held.
Both parties would have to set [`lockless_rendezvous`](../EXCHANGE_REFERENCE.md), which uses no lock.
Chrome also refused names holding `:` or `"`, and writes to names over 248 bytes.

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
  A plain Node write there made one too, and the protocol's name check reads a `._` copy of a hello as a partner's hello.

An earlier run in Chromium 161 on Linux, on a container folder and on a Mac folder mounted into the container, agreed with the local result:
renames, listings, reads during a replacement, and a hidden tab all held, and there was no exclusive create.

## What the run does not show

- Whether Chrome, the macOS SMB client, Samba, or the reading program causes each failure.
  No plain program ran the same operations on the Mac's mount for comparison.
- A Windows file server: one Samba server was tried.
- Chrome on Windows.
- Synced folders (Dropbox, OneDrive, iCloud).

## What it means for the web app

A shared-folder exchange would need the lockless rendezvous on both sides.
This run does not support offering it over a network folder.
Two agencies usually reach one folder through a network share or a sync tool, and the first failed here while the second was not measured.

For a shared folder, the web app produces an exchange file that the command line application runs ([DESIGN.md](../DESIGN.md)).
The measuring scripts and raw results are not in the repository.
