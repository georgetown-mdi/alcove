---
title: "Credential and Result File Storage"
---

# Credential and result file storage

This document specifies how Alcove writes its owner-only credential and result
files: the POSIX exclusive-create, exact-mode, and atomic-rename discipline, the
platform-dependent `fsync` durability and cross-write crash-ordering guarantee
laid over it, the macOS `F_FULLFSYNC` caveat and NFSv4-ACL strip, the
writable-and-readable-parent pre-flight, and the Windows ACL-narrowing and
load-check internals. It is the implementation-level complement to the
**Key file security** overview in
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#key-file-security), which says what
these files protect and states the operator-facing required permissions,
warnings, and remediation commands; this document covers how each write is
constructed. The same construction governs every owner-only artifact written in
one shot: the key file (`.alcove.key`), the invitation `alcove invite` saves to
a file at a terminal, which holds the same shared secret until the first
exchange replaces it, the signing identity, the self-attested exchange record
and the private verification-keys file beside it (see [EXCHANGE_RECORD.md](EXCHANGE_RECORD.md)), the signed receipt, the
operator config `alcove.yaml` a command writes fresh, and the credentials file
that holds the operator's SMB password to `smbclient` for `doctor probe`. It is
therefore specified once here and referenced from each. The console's
server writes its own secrets through the same function: a pasted
credential, the files it writes for a run, and the invitation text it hands to
`alcove`. A command editing an
existing `alcove.yaml` takes the same construction with the file's own mode in
place of `0600`, as
[Rewriting the configuration in place](#rewriting-the-configuration-in-place)
sets out, and a rewrite of the key file or the signing identity takes it
through a symlink at the path, as
[Rewriting a secret file](#rewriting-a-secret-file) sets out. Two owner-only artifacts are written on the
same principle without taking that construction, and each is specified where it
diverges: the result CSV, streamed to the temp file and renamed onto its
destination when the stream closes ([Result CSV output](#result-csv-output)), and the `--log-file` descriptor,
opened in append mode and given the extended-ACL strip at that open
([macOS extended-ACL strip](#macos-extended-acl-strip)). What a saved exchange in
the browser signs in to its SFTP server with is kept in browser storage, not a
file, and is specified in [A saved exchange's SFTP
sign-in](#a-saved-exchanges-sftp-sign-in); the browser's signing
identities are kept the same way, and are specified in
[Browser signing identities](#browser-signing-identities). This document does not
cover what the files contain or the threat model (see
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md)). Intended readers are security
auditors and implementors.

## POSIX write discipline

The CLI writes `.alcove.key` with mode `0600` (owner-read-only). The write goes
to a temp file, beside the destination on Linux and in
[a folder of its own](#the-folder-a-temp-file-is-created-in) there on macOS and
Windows, created on an exclusive, non-following descriptor
(`O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW`) whose mode is set on the descriptor
before any content is written, then atomically renamed into place, mirroring the
Windows create-then-restrict discipline below: a symlink planted at the temp
path cannot redirect the write to another file.

A process killed between the temp file's creation and the last step leaves it,
owner-only, as `<name>.tmp.<process id>` beside the key file or signing identity
it was for; on macOS and Windows that name is the folder's, with the temp file
inside. A later run removes it only where its process id is the same, as in
a plain `docker run`. A create-if-absent write (below) into a folder that allows
creating a file but not deleting one leaves it too, without a message.

**Create-if-absent is a second final step, not a second write path.** The writer
takes one option, and under it the temp file is `link`ed to the destination
instead of being renamed onto it. `link()` refuses an existing destination, so
the write either creates the file or fails, and the failure is its own refusal
naming the path rather than an overwrite; an `EPERM` from a filesystem that does
not support the call, where the destination exists, is read as that same
refusal. The temp name is then unlinked best-effort, the destination already
being correct, and a failure to unlink it does not undo the creation. The
parent-directory flush that follows is part of the write: if it fails, the
destination just linked is removed before the failure is raised, so the caller
never sees a failure beside a file it created. That removal is best-effort, and
a removal that also fails leaves the file in place.
Everything ahead of the final step is identical, so the mode, the exclusive
non-following temp create, and the `fsync` ordering below hold for both steps.
Create-if-absent is what every file written where none should exist takes: a
signing identity being created for the first time; a key file provisioned from
an invitation by `exchange --invitation`, or by an offline `invite`, an offline
`accept`, or a zero-setup `--save`; the key file an online `invite` or `accept`
saves at its first terms exchange; a configuration those commands and an online
`invite` or `accept` write fresh; an `alcove init` config the operator asked
to create rather than replace; an invitation saved to a file; and a terms
update saved to one. Each command that writes a key, an identity, or a
configuration checks the paths before it starts, and the create-if-absent write
refuses a file that appeared after the check the same way. A saved invitation
or terms update is named for the second it was made, with no check first. Where
something, a symlink included, is at an invitation's name, the write is tried
again under that name with `-2` added, then `-3`, and so on, and the file is
written under the first name that is free. On any other failure, `alcove
invite` prints the invitation instead. A terms update is tried under one name.
An `exchange --invitation` run that finds the key store already holding that invitation's key writes no key at all
([EXCHANGE_FILE.md](EXCHANGE_FILE.md#exchange---invitation-fail-closed-ordering)).
The rename is what a rotating key file, a regenerated
signing identity, a rewritten config, an exchange record, and a receipt take,
each overwriting by design.
A rotating key file and a regenerated signing identity are written
through a symlink at their path to the file it names, as
[Rewriting a secret file](#rewriting-a-secret-file) sets out.

An offline `accept` that keeps an existing configuration, and an offline
`invite` from one, write their records into it before the key file: the key
file is the last write, so a record write that fails, as in a read-only
configuration directory, leaves no key file and the same command can be run
again.

**The symlink refusal has a residual window.** What the exclusive non-following
create closes is a redirected *write*: the content goes into the temp inode
through the descriptor that create returned, so no planted link can steer the
bytes into another file. What it does not close is the interval between that
descriptor's close and the rename or link that follows. A party with write
permission on the containing directory can replace the temp name with a symlink
inside that interval, and the rename or link then leaves the destination name a
link that redirects a later *reader*. It exposes no secret -- the bytes were
written to the real inode, never through a link -- and the next write of the
same artifact heals the name. Closing it needs `renameat2(RENAME_NOREPLACE)` or
`O_TMPFILE`, neither of which Node's `fs` exposes, so this format records the
window rather than claiming it shut. What bounds it is that the directory
holding a credential is the operator's own: a party that can plant the link can
already replace the file.

Each of those three properties is POSIX.1-2017 (IEEE Std 1003.1-2017) behavior,
and portable as such. `open()` makes the existence check and the creation atomic
against another thread opening the same name with `O_CREAT | O_EXCL`, and fails
with `[EEXIST]` when the path names a symlink whatever its contents;
`O_NOFOLLOW` refuses a symlinked final component with `[ELOOP]` on any open, so
the refusal does not rest on the exclusive create alone. `fchmod()` on the open
descriptor sets the exact mode, where the mode passed to `open()` is masked by
the process file-mode creation mask. `rename()` keeps the destination name
resolving throughout to either the file it named before the call or the one
being renamed onto it, so no window exposes a partially written or wrongly
permissioned file at the destination path.

Durability across a power loss is a separate property, and it is the platform's
rather than POSIX's. The temp file's data is `fsync`'d before the rename and the
parent directory is `fsync`'d after it, so on Linux -- the CLI's production
target (the Docker image) -- a crash cannot expose the rename while losing the
file's contents. Because each write flushes its own directory entry before
returning, two sequential writes are crash-ordered there: if the second's rename
is durable, the first's is too. That is the guarantee the self-attested exchange
record relies on (it writes the private verification-keys file before the
summary record, so a crash between the two preserves the salts; see
[EXCHANGE_RECORD.md](EXCHANGE_RECORD.md)), and the one that keeps a freshly
rotated token from being lost.

Neither half of it is POSIX-grounded. `fsync()` belongs to the File
Synchronization option, the nature of the transfer it requests is
implementation-defined, and its rationale states that a null implementation is
explicitly intended to be permitted; in the middle ground between the extremes
it describes, `fsync()` "might or might not actually cause data to be written
where it is safe from a power failure". What an `fsync()` on a directory
descriptor commits is not specified at all, so the directory-entry flush the
cross-write ordering depends on rests entirely on the platform. The macOS and
Windows sections below scope what holds away from Linux: on macOS the ordering
survives process death but not necessarily a true power loss, and on Windows the
directory flush is unreachable.

## The folder a temp file is created in

On macOS and Windows a new file takes access entries from the folder it is
created in, beside or in place of what the create asks for. There the owner-only
temp file is created in a folder that passes on no other account's entry:

1. What an earlier run with the same process id left at
   `<destination>.tmp.<pid>` is removed.
2. A folder is created at that name, in the destination's own directory, with
   mode `0700`. The create is not recursive, so anything at the name refuses it,
   a symlink included.
3. The folder is narrowed to the current user while it is empty: on macOS its
   extended ACL is deleted ([macOS extended-ACL
   strip](#macos-extended-acl-strip)), and on Windows its inherited entries are
   removed and the current user is granted Modify with an entry that files
   created in it inherit, `(OI)(M)`.
4. The temp file, `alcove.tmp`, is created in it, exclusively, and is then given
   its own mode and access list as the sections on each platform state. It has no
   entry for another account from the moment it is created.
5. The content is written and flushed, and the file is renamed or linked from the
   folder to the destination. The folder is in the destination's directory, so
   the move stays on one volume and is atomic as a rename beside it is.
6. The emptied folder is removed, and then, on macOS, the destination's
   directory is flushed.

On macOS this covers every owner-only file and the edit of an `alcove.yaml` in
place, and on Windows every owner-only file, which an edited `alcove.yaml` is
there. `writeFileAtomic`, whose file is not limited to its owner, creates its
temp file beside the destination on every platform. On Linux every temp file is
created beside its destination and no folder is made: the mode a file is created
with is its whole access there.

The check of a run's output folder, made before the partner is contacted, writes
its probe file this way on macOS and Windows and then removes it, so a folder that
allows a new file and refuses a new folder is refused there. A failure of the
access-list command is told apart there as the
[key-file pre-flight](#writable-and-readable-parent-pre-flight) tells it: a volume
that cannot hold the run's files safely, or a folder that could not be checked.
Where the check passes and only the removal of that folder fails, the run goes on,
and the folder left behind is empty and can be deleted.

**A failure or an ended run.** A failure at any step removes the temp file and
the folder before it is raised. A run that ends between two steps leaves the
folder, empty or with the temp file in it, under the name a temp file has on
Linux. A later write of that destination with the same process id removes it.
The [key-file pre-flight](#writable-and-readable-parent-pre-flight) removes one
its own probe left, and the console's sweep one a pasted credential's write left
([SERVER_JOB_CONNECTIONS.md](SERVER_JOB_CONNECTIONS.md#keeping-a-pasted-credential)).

**What the removal deletes.** From a folder at the name, only an entry called
`alcove.tmp`, and then the folder if it is empty. A folder that holds anything
else stays, and refuses the write. A symlink at either name is deleted and not
followed. A file at the folder's name is deleted.

Stated limits:

- The removal looks at the name and then acts on it, and the temp file is created
  by its path, since Node's `fs` has no call relative to an open folder. A party
  with write permission on the destination's directory can replace the folder with
  a symlink in between. An `alcove.tmp` in the folder the symlink names is then
  the file removed, or the temp file is created there, still exclusively and
  narrowed before any content is written. What bounds it is what bounds the window
  [POSIX write discipline](#posix-write-discipline) records.
- Two processes with one process id share a temp name. Each container's Alcove is
  process 1, so two containers writing one file do. The rule that runs of one
  exchange must not overlap ([CLI.md](../CLI.md#runs-that-overlap-and-runs-that-wait))
  already excludes that.
- A file another program puts in a folder left by an ended run, such as the
  `.DS_Store` of a folder opened in the macOS Finder, keeps that folder from being
  removed. A write of the same destination by a process with the same id is then
  refused until the folder is deleted by hand.
- The construction was not run on macOS or Windows when it was written
  (2027-01-02). The nightly platform workflow
  (`.github/workflows/nightly_platform.yaml`) runs the tests that read a temp
  file's access list as it is created, on both.

## Rewriting the configuration in place

Every command that edits an existing `alcove.yaml` writes it through one writer
(`writeFileInPlace`, `packages/party-files/src/fileUtils.ts`): `alcove config set`,
`alcove accept` into a kept configuration and its write-back of a take that
fails, `alcove invite` and `alcove terms update` from a configuration, and the pins,
records, and column and cleaning blocks `alcove exchange` writes. The
writer keeps what the operator set on the file:

- **A symlink is written through.** The path is resolved, every link followed,
  to the file it names, and that file is replaced by the construction above: a
  temp file created in that file's own directory, or in the folder made there,
  and renamed onto it. The link is left in place. A link naming nothing is
  refused, and nothing is created where it points.
- **The mode is kept and gains no bit.** The temp file is created `0600`, given
  the owner and group of the file it replaces where this user may set them --
  any owner and group as root, and otherwise a group this user is in -- and then
  that file's permission bits (the `0777` mask; the set-user-ID, set-group-ID,
  and sticky bits are not kept). Where the group cannot be kept, the group bits
  are cleared, since they would apply to this user's own group, and the command
  warns naming the file. Where only the owner cannot be kept, the file becomes
  this user's, who could already read and write it.
- **A file that cannot be written is declined.** The writer checks that the file
  is writable by this user (`access(W_OK)`) before it writes, because the rename
  would otherwise replace a file marked read-only. A directory that refuses the
  temp file or the rename is declined at that step. Either way the file is left
  as it was, and the command fails naming the file, and the file a link names.
- **A file that is not there** is created owner-only by the construction above.

The check that refuses a certificate-mode run before it connects, where the
run cannot record the partner pin its first contact adopts
(`assertPartnerFingerprintRecordable`), tests the same two conditions: the file,
the one a link names, and its directory writable by this user.

On Windows the rewritten file is made owner-only, as the construction above
makes every file: Node's `fs` cannot carry an access list across a rename, so
narrowing is the one choice there. On macOS the temp file's extended ACL is
cleared as every temp file's is
([macOS extended-ACL strip](#macos-extended-acl-strip)).

Stated limits:

- A hard link to the file is not kept: the rename gives the path a new file, and
  any other name for the old one keeps the old content.
- The link is resolved once, before the write. A link changed between that and
  the rename does not move the write, which lands beside the file first
  resolved.

A rewrite of the key file or the signing identity follows a link as this
writer does, and is set out in
[Rewriting a secret file](#rewriting-a-secret-file).
Every other owner-only file -- exchange
records, receipts, terms update files, and a configuration a command writes
fresh -- takes the construction above unchanged: mode `0600`, and a link at its
path replaced by a regular file.

A failure flushing the folder after the rename is reported as a failed write,
although the file already holds the new content.

## Rewriting a secret file

Every write that replaces an existing key file or signing identity goes through
one writer (`rewriteFileOwnerOnly`, `packages/party-files/src/fileUtils.ts`): each write of
the key file a run makes -- the rotation-in-flight marker, the rotated key, the
marker's removal, the write that drops the previous secret, and the one that
clears a pending relay registration -- the key file `alcove accept` replaces
in a kept configuration, and the identity `alcove signing fingerprint --force`
regenerates.

- **A symlink is written through.** The path is resolved, every link followed,
  to the file it names, and that file is replaced by the construction above: a
  temp file created in that file's own directory, or in the folder made there,
  and renamed onto it. The link is left in place.
- **The file stays owner-only.** The temp file is created as every owner-only
  temp file is: mode `0600` on POSIX, its extended ACL cleared on macOS, and an
  access list narrowed to the current user on Windows. The rename gives the
  file the link names that access, whatever access it had before.
- **A link naming nothing is refused**, and nothing is created where it points.
  The key-file pre-flight refuses it before the run, naming the link
  ([Writable-and-readable-parent pre-flight](#writable-and-readable-parent-pre-flight)).
- **A file with another hard link is replaced by the rename**, and the other
  name keeps the previous secret. The run warns before it starts, naming the
  path: an exchange from the key-file pre-flight, and `alcove signing fingerprint` just
  before it writes the identity.
- **A file that is not there** is created owner-only at the path by the
  construction above.

A write that must create the file where none is -- the create-if-absent step
under [POSIX write discipline](#posix-write-discipline) -- does not follow a
link: any entry at the path, a link included, is refused.

Stated limit: the link is resolved once, before the write. A link changed
between that and the rename does not move the write, which lands beside the
file first resolved.

Three commands make a signing identity: alcove signing fingerprint, alcove
config set where it sets signing.mode to certificate and no file is at the
location the changed configuration resolves to, and alcove accept where the
operator takes its offer at a terminal and no file is at the location the
accepted configuration resolves to. All three make it with one function,
under the same refusals. alcove accept makes it after the invitation is
accepted and before it writes the configuration or the key file, and loads one
put there since it asked. Stated limit: it compares the path of the place it
asked about with the path that place has then, so a folder unmounted while the
question waits, whose path stays the same, is not noticed, and the key is made
at that path on the disk beneath. alcove config set never replaces an
identity: it loads one already there, and refuses a file that does not load,
exiting 64 with the configuration unchanged. It makes the identity after every
check of the changed configuration and before it writes that configuration, so
a write that fails leaves an identity that the next try loads.

An identity found beside the configuration is read from wherever the
configuration is kept. A configuration kept in a folder a partner can write,
such as an exchange's shared folder, lets that partner supply the identity this
party signs with. In the image with nothing mounted at /run/signing, a
command that makes the identity creates it beside the configuration, except where that
file is inside a folder the configuration's filedrop connection shares (path,
inbound_path or outbound_path), where a partner could read its private key and
sign as this party. There alcove signing fingerprint and alcove config set
write nothing and exit 64, naming /run/signing and signing.identity_file, and
alcove signing fingerprint refuses a --force regeneration of an
identity already there the same way. alcove accept makes no offer there: it
says why, naming /run/signing and signing.identity_file, or, for a new
configuration, /run/signing and --identity-file with the command that makes the
key first, and goes on as it does with no key. Each decides this with the test
alcove exchange warns by, which reads each shared folder as a run opens it, a
backslash as a separator, and a link at the key's path that names no file is no
exception. alcove accept also makes no offer where the key's path, inside a
shared folder or not, is a link that names no file, and says why before it shows
the terms. alcove signing fingerprint and alcove config set decide it over the
folders the configuration file names; a folder a later run is given with
--outbound-path is not checked. Where it
creates the identity there, alcove signing fingerprint says once that a signing folder
of its own is optional and how to mount one. A run warns that its identity is
beside the configuration, except in the image with nothing mounted at
/run/signing, and alcove exchange also warns of an identity inside its shared
folder; neither refuses it. Keep the configuration out of the shared folder, or
name the identity with signing.identity_file. When an identity is both there
and in the signing folder, the lookup reads both files whole, so one that is
not a regular file, such as a named pipe, stalls every command that looks for
the identity.

alcove accept decides whether a place for the key is in a shared folder over
every folder it knows by path to be shared: those the kept configuration, the
file URL, --folder-path and --outbound-path name, and the invitation's own, read
as paths. A pair of folders the acceptance takes from the invitation replaces
the file URL's folder. alcove accept checks at the offer and again where it
makes the key, and a key refused there exits 64 with nothing written. The line
that withholds the offer states none of the shared folder's text, since a kept
configuration can hold the path an earlier invitation wrote: it names the folder
the configuration goes in, and says that folder is, or is inside, the shared
folder. On Windows, a folder the invitation writes as a network path is not
compared, because resolving it would contact a host the partner chose. A
network path in a kept configuration is compared, whichever invitation wrote
it: the operator accepted that configuration, and its exchanges open the same
path.

Stated limit: a shared folder reached at a path these do not name, such as the
path a container mounts it at, is not recognized. So in every other filedrop
exchange a key beside the configuration comes with one line naming the
configuration's folder, and none of the invitation's text. alcove accept adds it
to the offer, and says to answer no if that is the folder shared with the
partner, who could read the key and sign as this party. alcove signing
fingerprint and alcove config set print it after they make a key where there was
none.

alcove accept offers a key at the path a kept signing.identity_file names, or in
the signing folder, inside a folder it knows to be shared too. The offer then
adds one line saying that the place is inside the shared folder, and that the
partner could read the key and sign as this party. That line does not state the
shared folder's text either.

A path named with --identity-file or signing.identity_file is resolved first,
through the links and the current-folder and parent-folder segments of its
folders. Every command reads and writes the resolved location. A command that
makes the identity creates the folders missing on the way to that location. In
the image with nothing mounted at /run/signing, it refuses a resolved path under
/run/signing, before it makes a key, exiting 64 and naming both remedies;
alcove accept makes no offer for such a path and says why. So
/run/signing/../x is not refused, and /run//signing/x and an alias of
/run/signing are. An identity written into any other part of the container's
own filesystem is lost with the container.

## macOS durability

The macOS statements in this section and the next (the `F_FULLFSYNC` caveat and the NFSv4 ACL behavior) were not run on macOS and are unverified as of 2026-09-29: the documentation audit that day ran on Linux only.

Node's `fs` exposes `fsync` (`fsync(2)`), not the macOS `F_FULLFSYNC`, so on
macOS the flush moves the data from the OS to the drive but does not force the
drive to commit its volatile cache to stable media and does not stop the drive
reordering writes; databases such as SQLite and Postgres use `F_FULLFSYNC` on
macOS precisely for that stronger guarantee. So on macOS the crash-ordering
above holds against process death but not necessarily a true power loss -- a
power loss may show a later write while losing an earlier one -- which is
recoverable by re-running. Linux, the CLI's production target (the Docker
image), flushes durably with `fsync`, so the guarantee holds there in full.

## macOS extended-ACL strip

On Unix the owner-only guarantee is enforced through the POSIX mode bits
(`0600`), which is sufficient on Linux -- the production/Docker target, where
`chmod` also collapses any POSIX ACL mask. On macOS an extended (NFSv4) ACL is
governed separately from the mode bits, so an ACL entry a file inherits from its
parent directory's inheritable ACEs grants another principal access that a
`0600` mode does not remove. Every owner-only artifact written into such a
directory would otherwise hold it, since each lands either in place or on a
fresh inode that still inherits the directory's ACEs.

Each writer therefore clears the file's extended ACL at the point where it
enforces the mode, on macOS alone: `execFileSync("/bin/chmod", [...flags, "-N",
file])`, run on the temp file after its `fchmod` and before any content is
written. The owner-only writers run it first on
[the folder](#the-folder-a-temp-file-is-created-in) the temp file is created in,
so that the file inherits no entry. The file's own strip stays, so that neither
depends on the other.
`-N` deletes the ACL entirely -- on an artifact Alcove writes, no ACE is
intended, so the mode is meant to be the file's whole access story. There is no
`--` separator: macOS's `chmod` has none and fails trying to open it as a file
(driven on the real tool, 2026-08-17, recorded on the introducing pull
request). A relative operand is absolutized by prefixing the process working
directory and nothing else -- no path join, no normalization, no resolution, so
no `..` segment is collapsed and no separator is rewritten. The one exception is
a working directory of `/`, the only one that already ends in a separator: its
own trailing separator is dropped, so the prefix emits `/name` rather than a
`//name` whose leading double separator POSIX leaves to the implementation. The
operand is thus the writer's own path against the same working directory, and
the kernel resolves it exactly as it resolved the writer's open, `..` through a
symlink included; a lexical collapse would instead aim the strip at a different
file than the one the content lands in. It also begins with `/`, so it cannot
land in the option position, regardless of how any chmod build parses a
dash-leading operand. The absolute `/bin/chmod` keeps the resolution off `PATH`,
and there is no shell -- the operand is a single argument. It is a subprocess
rather than a syscall because Node's `fs` exposes no ACL API.

Building that operand is itself inside the fail-closed boundary, because it can
fail on its own: `process.cwd()` raises `ENOENT` once the working directory has
been removed and a `chdir` has invalidated Node's cached value, and that is a
strip which did not run rather than a bare errno escaping past the writers'
contract. Only a relative path reaches for the working directory, so a path that
is already absolute is stripped without consulting it, and a removed working
directory cannot refuse that write.

Whether the strip follows a symlink at the path is per call site, and each one
takes the posture its own write took, so the ACL cleared belongs to the file the
content lands in:

| Call site | Flags | Why |
| --------- | ----- | --- |
| Temp-file writers (`writeFileOwnerOnly`, `rewriteFileOwnerOnly`, `writeFileInPlace`, `writeFileAtomic`, and the result CSV's `createOwnerOnlyWriteStream`) | `-h -N` | The path is Alcove's own temp path, a folder made by a create that refuses an existing entry or a file opened with `O_EXCL` and `O_NOFOLLOW`; a symlink at it is one planted in the create window. `-h` acts on the named entry, so following one cannot redirect the strip onto another file's ACL while the content goes to the temp file. |
| `--log-file` descriptor (`configureLogFile`) | `-N` | The path is an operator-supplied flag value, opened for appending without `O_NOFOLLOW` -- an exclusive create is tried first only to learn whether the run created the file, and an existing entry is then opened `"a"` -- so a symlink there is followed and the lines land in its target. `chmod` resolves the path for the same reason: acting on the link node would clear an ACL that governs nothing while the lines landed in a target whose ACEs still stood. Because the strip re-resolves the path rather than acting on the open descriptor -- Node's `fs` exposes no fd-based ACL API -- a path swapped between the open and the strip aims the two at different files. |
| `doctor probe` work directory (`runProbe`) | `-h -N` | The path is one `mkdtemp` created itself, so a symlink at it is one planted in the window after that create. `-h` acts on the named entry, so following one cannot clear an unrelated directory's ACL while the credentials file is created under an inheritable ACE that still stands. |

The strip covers every artifact this document's write construction produces --
the key file, the signing identity, the exchange record and its verification
keys, the signed receipt, the operator config, the `doctor probe`
credentials file, and the result CSV. It runs at any mode, including the
`0644` of the native console's record of its folder and address, because
an inherited ACE can grant access (write included) that the explicit mode
withholds. The credentials file is the case where the directory rather than the
destination has the ACE: it is written into a `mkdtemp` directory under the
operator's `TMPDIR`, so an inheritable ACE set there reaches the password
through it.

That directory is therefore stripped in its own right, at `mkdtemp` and before
the credentials file exists. Deleting its ACL removes both the ACE on the
directory an `smbclient` run reads through and the `file_inherit` /
`directory_inherit` flags that would otherwise copy that ACE onto everything
created inside it -- the credentials file, the write probe, and the marker file
-- since an inherited ACE is resolved at creation time from the parent's ACL.
The operand is the directory's own entry: there is no `-R`, and at that point the
directory is empty. The credentials file keeps the writer's own strip as well, so
neither the inheritance nor the file's own ACL depends on the other being
cleared.

A refused strip's message does not name that directory: the probe passes
`os.tmpdir()` as `reportedPath`, composing the message at the moment the strip
throws, and the probe removes the `mkdtemp` directory afterwards, in its
catch. The message therefore names the surviving parent that holds the
inheritable ACE, not the directory that is about to be removed, and that is the path the generic `ls -le` /
`chmod -N` remediation copy points the operator at. On a shared or system
`TMPDIR` (`TMPDIR=/tmp`, say), that parent is not Alcove's own: running
`chmod -N` against it would clear every principal's ACEs on a directory other
software shares, not just the inheritable one this run left behind. The
operator should inspect and remove only the inheritable entries at that path,
or relocate `TMPDIR` for the run, rather than clearing a directory other
software depends on.

That the directory-operand form works at all -- that `/bin/chmod -h -N` accepts
a directory as its operand, and that clearing the ACL there drops both the
`file_inherit` and `directory_inherit` flags -- was driven against the real tool
on 2026-09-01: `npx vitest run apps/cli/test/unit/doctor/extendedAclCoverage.test.ts`
on a macOS host, 10 passed and 1 skipped, the skip being the Linux-only "no
strip is attempted on the host's real platform" leg. Both facts come from the
"nothing under an inheriting TMPDIR has an ACE" leg, which pins the
inheritance first -- a control directory and a control file created under the
same root do have the ACE -- and then finds no ACE on the stripped work
directory, on the credentials file, or on a file created beside it afterwards.
The nightly platform workflow (`.github/workflows/nightly_platform.yaml`) runs
the CLI unit suite on a macOS runner and on a Windows runner, so those
macOS-gated legs, and the Windows-gated ones, run nightly; the pull-request gate
runs on Linux only, where they skip.

The `--log-file` descriptor is stripped at its own open instead, between that
open and the installation of the sink that writes the first line -- the same
placement, the point where the file's mode is enforced. Its content is the run's
diagnostics, which at the default level can name the partner, the linkage keys,
and the columns of the exchange. That strip runs on a file the open created and one it appends
to alike, unlike the `0600` mode, which the open applies on creation only. The
mode an operator leaves on a file they supplied is a value they can read and set,
while an ACE grants access the mode cannot express on a file the run is about to
write those diagnostics into.

That strip runs only when `fstat` of the open descriptor reports a regular file.
A terminal, pipe, FIFO, socket or device node -- `/dev/stderr` on a pipe, the
case a scheduler capturing stderr meets -- is not stripped: it keeps no
diagnostics at rest for an ACE to expose. The decision is read from the
descriptor rather than from a fresh look at the path, so a path swapped after
the open cannot turn the strip off for the regular file the lines land in; the
strip itself still re-resolves the path, the limitation the table above states.
A failed `fstat` is refused like a failed strip. A FIFO or other non-regular
log path is not stripped, so its own mode governs who can open it and read the
lines as they are written.

A regular file named through a descriptor path -- `/dev/stdin`, `/dev/stdout`,
`/dev/stderr` or `/dev/fd/N` once resolved -- cannot be stripped at all: the
`chmod` child resolves that path against its own descriptors, not the CLI's, so
it would fail or act on whatever its own descriptor names (`/dev/null` for its
standard streams). When the file's device and inode match stderr's, as
`--log-file /dev/stderr` with stderr redirected to a file gives, the strip is
skipped and the run goes on: that file is the operator's own redirect target and
already receives the run's diagnostics. The flag adds one line to it: the
disclosure digest an exchange writes only when a log file is set and the level
is `warn` or more verbose, a sha256 over the disclosure lines, the party
identity and the destination. Every other
regular file reached through a descriptor path is refused on macOS before any
line is written, as a usage error (exit 64) asking for the file's own path. On
other platforms, where no strip runs, it is accepted. Named by its ordinary path
(`--log-file run.log 2>>run.log`), stderr's file is stripped like any other, and
refused when that strip fails.

A log path that is a symlink to a descriptor path is not recognized as one, so it takes the ordinary strip through the link. The strip's child process resolves the descriptor path against its own descriptors, so as an ordinary user the strip fails and the run is refused, and run as root it may act on `/dev/null` and leave the file's ACL in place (unmeasured on macOS; behavior unchanged from before this change).

A failed strip is fail-closed, exactly as a failed `icacls` narrowing is on
Windows: no content is written. The temp-file writers unlink the temp file on the
way out, so nothing reaches the destination -- and for the `doctor probe`
credentials file the run goes with it, its whole `mkdtemp` directory removed and
the checks abandoned, rather than a password being delivered through a file whose
ACL could not be cleared. A refused strip of the work directory ends the run on
the same terms one step earlier, the directory removed before the password has
been composed into a file at all. The result CSV is written through a temp
file the same way, so an existing file at its output path keeps its rows and no
file is created there.

The `--log-file` open is refused on the same terms. The descriptor is released
and the diagnostic sink is never installed, so no line can reach the file: an
existing one keeps its content and a file the open created is left behind empty
and `0600`. The command reports it as a usage error
(exit 64) before any exchange work begins, with the strip's refusal as its
cause, which is how that open reports a log file it cannot open at all.

The refusal names the file and attaches the underlying failure as its `cause`, so
the display sink renders that failure as its own chain link. Which of two
messages it states turns on whether `chmod` was spawned at all, which
`execFileSync` reports through two fields: the exit status of a child that ran
to completion, and the termination signal of one that died on a kill. A spawned
child sets one of them whatever else went wrong, so the discriminant is either
field being present rather than the value in it:

| Failure | Refusal |
| ------- | ------- |
| `chmod` was spawned: it has an exit status (a numeric `status`, `0` included) or a termination signal (a `signal` string). A nonzero exit is one shape; the 5 s timeout is two more, since the kill leaves a signal and no status on a child that dies on it, but the exit status the child chose and no signal on one that ignores `SIGTERM` and finishes afterwards | "Could not clear extended ACLs on _file_", followed by the `ls -le` / `chmod -N` remediation |
| The strip never ran, with neither a status nor a signal: no `/bin/chmod`, an exec the OS refused, or a `process.cwd()` that threw before the command line existed | "Could not run the extended-ACL strip on _file_; no content was written" |
| Either shape above, at the `doctor probe` work-directory strip: `reportedPath` there is `os.tmpdir()`, not the `mkdtemp` directory the strip operand names, because the probe passes the temp root as the reported path and removes the `mkdtemp` directory after the strip throws | Names the operator's temp root (`os.tmpdir()`), the surviving ancestor that holds the inheritable ACE, in place of _file_ -- not the removed `mkdtemp` directory |

Those field shapes are captured from `execFileSync` in the CLI unit tests and
fed to the classifier rather than modeled there, so a runtime that reshaped them
reddens the suite instead of silently re-routing a refusal.

The split exists because only the first case puts the remedy in the operator's
hands. A spawned `chmod -N` may have begun altering an existing destination's
ACL before it exited, was killed, or outlived the kill, so the ACL is the
obstacle to inspect. Sending them after `ls -le` on a host that could not run
`chmod` at all points them at something that was never in the way. The errno
separating the second case's causes rides in on the `cause` rather than being
enumerated in the message.

What that `cause` discloses is Node's own text for the failure, in one of two
forms. A child that ran to completion untimed renders
`Command failed: /bin/chmod <flags> <operand>`, so the whole command line
reaches the operator -- and for the temp-file writers the operand is the temp
path, `<destination>.tmp.<pid>` or the file in the folder there. A spawn
failure and both timeout shapes render
`spawnSync /bin/chmod <errno>` instead, naming the binary and no operand. The
temp path is Alcove's own construction and holds no content when the strip
refuses, and the refusal message already names the destination it derives from,
so what the first form adds beyond the errno is this process's pid.

Off macOS no strip is attempted: on Linux the numeric `chmod` already collapses
the POSIX ACL mask, and Windows owner-only enforcement is the `icacls`
narrowing below. The operator-facing remediation for a file Alcove did not
write (`ls -le` to inspect, `chmod -N` to clear) is in
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#required-permissions).

## Writable-and-readable-parent pre-flight

Before the handshake of a recurring exchange or an online setup, Alcove
validates that the key file can be written, because a write of the rotated
shared secret that fails at the terms exchange can desynchronize the two
parties' tokens and force a re-invitation.

A quick exchange with `--save` is not checked: on a volume that cannot hold the
key file, it completes, and says that the configuration and key were not saved.

On POSIX the key file's parent directory must be both writable and readable by
the owner: the post-write parent-directory `fsync` opens the parent for reading,
so a write-only (mode `0o300`) parent that passes a naive writability check
would still fail the durability flush after rotation. The pre-flight therefore
rejects a writable-but-not-readable parent up front.

The parent's permissions are the last of what it establishes, and not all of it.
Every command trims surrounding whitespace from `--key-file` where it reads the
flag, so the path the key is loaded from is the path the rotated key is saved
to. The pre-flight trims again and returns the trimmed path, which the caller
writes with. In order:

1. **A path that is not a non-empty string** is rejected.
2. **The key path itself is examined, and a symlink at it followed.** The write
   goes through a link to the file it names
   ([Rewriting a secret file](#rewriting-a-secret-file)), so every step below
   tests that file and its directory, not the link's. A link naming nothing is
   rejected, naming the link, and one that cannot be followed for any other
   reason, a loop among them, is rejected naming the errno. A path, or the file a link names, that exists as
   a directory or as any other non-regular entry is rejected: the write
   replaces that file in place, so a directory there would fail after the
   handshake. A key file with another hard link is not rejected: the run warns,
   naming the path, that the other name keeps the previous secret.
3. **An errno the checks below cannot reproduce ends the pre-flight.** Only
   `ENOENT`, `ENOTDIR`, `EACCES`, and `ELOOP` continue it; anything else --
   `ENAMETOOLONG` above all, or an `EIO` from a network mount -- is rejected
   there, naming the errno, because a pre-flight that passed on such a path
   would leave the write to fail after the secret had rotated.
4. **The parent directory is created when it is absent**, recursively, mirroring
   what the write itself would do. This is a side effect the pre-flight does not
   unwind: the creation is logged and stays even where the handshake or the
   exchange then fails. After creating it, the pre-flight runs again from step 1,
   once: a path such as `new/../key` names nothing until `new` exists.
5. **A parent that exists and is not a directory** is rejected.
6. **The key's name and the temp name the write creates first,
   `<name>.tmp.<pid>`, are examined for `ENAMETOOLONG`**, once the parent
   exists: under a missing directory the lookup fails `ENOENT` before it
   measures the final component, so step 3 alone passes an over-long name
   there. The temp name's final component is longer than the key's own, so a
   name within a few bytes of the limit fits and would fail at the write. On
   macOS and Windows the path examined is the temp file's in the folder of that
   name, `<name>.tmp.<pid>/alcove.tmp`, so a path within a few bytes of the
   system's limit on a whole path is rejected too.
7. **An empty probe file is written through the save's own writer**
   (`writeFileOwnerOnly`) and then removed. An access check is not enough:
   `access()` reports only the read-only attribute on Windows and can misreport
   under Linux capabilities such as `CAP_DAC_OVERRIDE`.
   - The probe takes each step the save takes: the temp file's folder on macOS
     and Windows, the exclusive create of the temp file, its owner-only mode, the
     macOS access-list strip or the Windows `icacls` narrowing of each, the file's
     flush, the rename or link into place, and on
     POSIX the parent directory's flush.
   - The probe is put in place with a hard link only where the run's next save
     is exclusive: an online `invite` or `accept`, and the
     `exchange --invitation` run that stores the invitation's key. Every other
     run's probe is renamed into place, so a recurring exchange runs on a volume
     with no hard links.
   - A `mkdir`, `unlink`, `open`, or `rename` that fails is refused as a parent
     that is not writable, except the `open` of the parent for its flush (step
     8), refused as not readable.
   - What the volume refused is refused as a volume that cannot hold the key
     file safely, with the remedy to choose a key file path on another volume:
     any other failed system call except a program start (`link`, `fsync`,
     `fchmod`, `write`, `close` and the like), and an access-list step whose
     `/bin/chmod` or `icacls` ran and exited with a non-zero status. Limit:
     `icacls` may exit so for a cause that is not the volume, such as an account
     name Windows cannot resolve, and the refusal then names the volume all the
     same.
   - Any other failure (a program that did not start or was ended by its time
     limit or a signal, `whoami` however it failed, or an error of a kind not
     foreseen) is refused as a parent that could not be checked, with what
     failed and the remedy to run the command again and, if it fails again, to
     correct that cause or choose a key file path in another folder.
   - The probe is named `.alcove-write-probe-<pid>-<8 hex>`, and its temp file,
     or the folder that file is in, has `.tmp.<pid>` after that. Both are
     removed whether or not the probe passes. A probe left by an interrupted run is swept first, its temp file
     only once it was last modified at least 60 seconds ago, since a concurrent
     run's probe fails if its temp file is removed. That age is an arbitrary
     working value. Every failure of the sweep is ignored as cosmetic.
8. **Readability is established by the probe's parent-directory flush**, which
   opens the parent for reading, on POSIX only -- on Windows opening a directory
   fails outright and the parent flush is skipped, so there is no read
   requirement to verify there.
9. **A key file that is a mount point of its own is rejected**, as a key file
   bind-mounted alone into a container is: the write's rename cannot replace a
   mount point and fails `EBUSY`. The key path's directory entry, its parent
   resolved, is looked up among the mount points `/proc/self/mountinfo` lists,
   so this is checked on Linux only; where that file cannot be read the step
   passes. The device number is not a substitute: a bind mount can share it with
   the directory it is mounted into.

Each rejection is a usage error (exit 64) that says what is wrong with the key
path, its parent, or its volume, states the remedy to apply before running the
exchange, and ends with the one consequence every rejection shares: otherwise
the run could not save the key file.

## Windows write discipline and load check

The Windows statements in this section (the `icacls` narrowing, the load-time check with PowerShell `Get-Acl`, and the `FlushFileBuffers` calls) were not run on Windows and are unverified as of 2026-09-29: the documentation audit that day ran on Linux only.

The CLI and the console start `icacls`, `whoami` and PowerShell by their full paths under the `System32` folder of `%SystemRoot%`, or of `C:\Windows` where that variable is unset, not a full path with its drive or network share, or a `\\?\` or `\\.\` path (`packages/party-files/src/windowsPrograms.ts`), and never by a bare name.

The CLI enforces ACLs on write: in
[a folder narrowed first](#the-folder-a-temp-file-is-created-in), it creates an
empty placeholder file, narrows its ACL with `icacls /inheritance:r /grant:r` to grant Modify (`M`) to the
current user only, then writes the token into the already-protected file. The
entries `/inheritance:r` removes are the inherited ones -- the default
`BUILTIN\Users` read is the entry it exists for -- and explicit entries stay;
on the `windows-latest` runner this is measured on, a file created in the
checkout directory has no inherited entry at all, its SYSTEM,
`BUILTIN\Administrators` and owner entries all being explicit, so there the
narrowing removes nothing, while a file created under a directory that holds
an inheritable grant receives every entry as inherited (measured on the same
runner; the `icacls` fixture in the load-check tests is that listing), which
is the case the narrowing exists for. If the `icacls` call fails (for example
in a restricted container environment), the placeholder is deleted and an
error is raised; no key material is written. The folder is narrowed with the
same command line, its grant `(OI)(M)` in place of `(M)`, and a failure there is
the same refusal. A placeholder created in it inherits that one entry. The
placeholder is narrowed all the same, so that its entry is its own once it is
moved: what Windows does to an inherited entry at a move was not measured.

A `--log-file` the run creates is narrowed by the same `icacls` command line,
on the path, while the append descriptor the run will write through is held
open, and before the diagnostic sink is installed, so no line is written before
the narrowing. If it fails, the descriptor is released, the empty file removed,
and the open refused as a usage error (exit 64) before any exchange work begins.
An existing log file is appended to with the access list it already has.
A log file created through a dangling symlink is opened by the fallback path and keeps its inherited Windows ACL, though the POSIX mode still applies.

**Limit: a new `--log-file` is not created in a narrowed folder.** On macOS and
Windows it is created at its own path and then narrowed, so an account that
opened it in that moment, which an entry inherited from its folder can allow,
can read the lines written later. Name a log file in a folder that grants no
other account access.

Owner-only on Windows means the owner plus two well-known principals, SYSTEM
(`S-1-5-18`) and `BUILTIN\Administrators` (`S-1-5-32-544`), which the narrowing
leaves in place. Both hold standing access to every file on the host and
Administrators can take ownership at will, so excluding them would defend
against nothing this control addresses -- other local users -- and the load
check below exempts them for the same reason.

One handle serves the placeholder's whole life: the writer keeps the
exclusive-create handle open while `icacls` narrows the path, writes the content
through that same handle, and closes it before the rename, so the write and the
narrowing act on one descriptor. A truncating reopen of the narrowed path is
refused -- Node maps `O_TRUNC` without `O_CREAT` to the `TRUNCATE_EXISTING`
disposition, which Windows rejects with `EINVAL` -- while a plain write reopen
is not; the single handle is kept for the one-descriptor property, not because
reopening fails.

On Windows the token's data is flushed the same way as on Unix -- the writer
`FlushFileBuffers` it through that handle before the rename -- but the
parent-directory flush is not
reachable: Node's `fs` exposes no way to open a directory handle and
`FlushFileBuffers` it (the directory `fsync` the Unix path performs). So the
cross-write crash-ordering guarantee above is confined to the Unix write path,
and NTFS metadata journaling governs the durability of the directory entry here.
The operation is recoverable in any case -- a lost rotated token or exchange
record is re-produced by re-running -- so the residual Windows gap is a
durability one, not a confidentiality one.

On load, the CLI first reads the file's access rules through PowerShell, off
`System.IO.FileInfo.GetAccessControl()` and by SID, so both inherited and
explicit ACEs are checked and no display name has to be resolved; SYSTEM
(`S-1-5-18`) and Administrators (`S-1-5-32-544`) are not flagged. `Get-Acl` is
not used: it lives in a module an environment with strict application control
can refuse to load, and that refusal is a non-terminating error, so the command
still exits successfully with nothing listed.

The load check has three results:

- The access list was checked and grants no principal other than the owner and
  the two exempt ones the access that tier judges, across the entries it
  inspects -- read access over inherited and explicit entries for the
  PowerShell tier, any access at all over explicit allow entries for `icacls`
  (the two differ; see below). Nothing is logged.
- It was checked and does grant another principal read access. The
  over-permissive warning names the file, the secret it holds, and the
  remediation. For the key file `alcove exchange` loads, the line is
  information and names no remediation, since that run's save of the next secret
  makes the file owner-only
  ([A run that ends before it saves](#a-run-that-ends-before-it-saves-the-key-file)).
- It could not be checked. A warning says so, naming the file and the `icacls`
  invocation that reads its access list by hand.

A tier that measures nothing produces the third result, never the first. That
rule is what makes the silent result mean something: an unread listing, one
holding no entry the tier inspects, and no identity to judge a listing against
are each indistinguishable from a file that grants nothing, so any of them
passing silently would report a file as owner-only without having examined it.

The PowerShell listing is therefore taken whole or not at all. A PowerShell that
cannot be run, a read that fails, an empty rule set, and output that is not the
listing's `sid;rights;type` shape throughout -- each principal a SID in string
form, each rights and type an integer -- count as a failure to read. On any of
those the CLI falls back to `icacls`.

`icacls` prints inherited entries as well as explicit ones, marking an inherited
entry `(I)` and a deny entry `(DENY)` before the rights; both are structural
tokens rather than localized words, measured against the tool on a
`windows-latest` runner. That tier judges explicit allow entries alone, so those
are the only ones that tell it anything, and a listing of inherited and deny
entries only -- what a file that inherits its whole access list prints, a
foreign grant among them -- is the unchecked result rather than the silent one.
On a host where a new file's SYSTEM and Administrators entries are explicit
rather than inherited, the tier names them too: its warning says what it did not
inspect, and a warning about a file that is in fact narrowed is the direction
that does not hide one that is not.

**The fallback judges the principal, not the rights.** The PowerShell tier masks
the rights an entry grants -- `FILE_READ_DATA`, `GENERIC_READ`, or `GENERIC_ALL`,
on Allow entries only -- so what it warns about is read access specifically. The
`icacls` tier inspects no rights at all: that tool's rights notation is complex
and locale-adjacent, so the tier compares each surviving entry's principal
against the current user, case-folded, and warns where any of them differs
whatever the entry grants. A write-only grant on a credential file therefore
warns here and not in the tier above. That is the safe direction for an advisory
check -- a grant a secret file should not hold either way -- and the warning
states that inherited entries and specific rights were not inspected rather than
claiming the entry grants read.

The tier is read whole or not at all as well: `icacls` failing to run, and
output holding no line of an entry's `principal:(flags)` shape, both count as a
failure to read, for the same reason an empty PowerShell listing does. Three
warnings report the unchecked result, each naming the `icacls` invocation to
check the file by hand: the access list could not be read (neither tier produced
entries), it holds no entry this check inspects, and the current user could not
be determined -- `whoami` failed, so `icacls` output that was read has no
identity to be judged against. The operator is trusted and the check is
advisory, so an access list that could not be checked is reported rather than
treated as a refusal to load. `fs.statSync` is not used for either check because
it returns simulated POSIX mode bits that do not reflect the actual ACL.

The `icacls` remediation the overview shows uses `%USERDOMAIN%\%USERNAME%`, the
domain-qualified name (e.g. `CORP\alice` or `COMPUTER\alice`) that `icacls`
requires to resolve domain accounts unambiguously; this matches the value the
CLI obtains internally via `whoami`. On a standalone (non-domain) machine
`%USERDOMAIN%` equals the computer name, which is correct.

## A run that ends before it saves the key file

`alcove exchange` reports a key file other users can read as information on
load, because its save of the next secret makes the file owner-only. The key
file module keeps the path of a file so reported until a save of it returns
(`keyFilesLeftReadable`, `apps/cli/src/keyFile.ts`). When the run fails, or is
stopped by `SIGINT` or `SIGTERM` once the exchange has set its signal handlers
(`runProtocol`, `apps/cli/src/protocol.ts`), a path still kept is checked again,
on POSIX and Windows alike, and gives the ordinary over-permissive or unchecked
warning. A failed run gives it ahead of the line stating the failure, and the
check changes no exit code. A file restricted or removed since the load gives
nothing. The marker written before the key exchange is a save, so a run that
fails after it leaves the file owner-only and gives no warning.

A process ended by `SIGKILL`, or by any signal before those handlers are set,
such as while it reads the input file, registers with a relay or checks the
server's host key, gives only the information line.

## Result CSV output

The matched-records CSV that `alcove exchange` writes to an output path -- the
most sensitive artifact the tool produces -- is created owner-only on the same
principle as the key file: `0600` on Unix and an `icacls`-narrowed ACL on
Windows, applied before any rows are written, so the output is not left world- or
group-readable by an inherited umask. On macOS and Windows the file is created in
[a folder already narrowed to the current
user](#the-folder-a-temp-file-is-created-in), so it has no inherited entry for
another account, and its own access list is then narrowed before any row is
written.

**The rows go to a temp file that is renamed onto the output path.** The
result set may be large, so its rows are streamed rather than buffered, into
the temp file the credential writers use, created the same way. On
POSIX that is an exclusive, non-following create
(`O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW`), the mode forced to exactly
`0600` on that descriptor, and the extended-ACL strip of the temp path,
without following a link. On Windows it is an exclusive create whose ACL is
narrowed while its handle stays open, the rows then written through that
handle. The temp file's name carries the process id, and the result's name the
time of the run. Closing the stream after its last row flushes the temp file's
data, renames it onto the output path, and flushes the parent directory, as the
[POSIX write discipline](#posix-write-discipline) does for the key file, and the
write is reported complete only once that rename has returned.

**What each way of ending leaves.** The exchange record, its keys, and the
signed receipt, where the run makes them, are written before the first row, so a
run that ends during this write has them.

- **The write completes.** The result is at the output path, and no temp file.
- **The write fails.** No temp file, and the output path as it was, except where
  only the parent directory's flush failed (below).
- **`SIGINT` or `SIGTERM`.** The result, where its write completes within 3
  seconds of the signal or before the connection has closed. Otherwise no temp
  file, and the output path as it was: the run says that the result was not
  saved, removes the temp file, with its folder on macOS and Windows, and ends,
  on a second signal too. It waits at most 1 second for the removal; in a
  folder that does not respond by then, the temp file stays, as after a kill. Where the removal failed, or was not
  confirmed in that second, the run then logs one line at error level for each
  such file, with its full path, that says to delete it. `process.exit` would wait for a write inside
  a system call, so the run replaces its process image, as with [a busy PSI
  worker](THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon); on Windows it
  kills its own process, which ends with code 1. Measured 2027-01-02 on Linux,
  with the write blocked on a full FIFO: the process ended 3.05 s after one
  signal and 0.05 s after a second. With a removal that never returned, it ended
  1.03 s after the message. **Limit:** the run creates the temp file, renames it,
  and flushes the folder on its main thread, and no signal is handled while such
  a call does not return. With the main thread blocked on that FIFO, the process
  was still there 13 s after the first of two signals, until `SIGKILL`.
  **Limit:** on Windows, where the volume puts off the deletion of an open file
  (a network share or a FAT volume), the folder can stay, empty, after a stopped
  run, and the run then names it; this was not run.
- **The process is killed, or the power fails.** `<result>.csv.tmp.<process id>`
  stays in the output folder, owner-only, with the rows written so far; on macOS
  and Windows it is a folder with the temp file in it. No later
  run removes it, because the result's name differs each run.

**What already holds the output path is replaced, not written through.** The
rename puts the new file at the output path whatever entry was there before:
a file, a file that shares its data with another link, or a symlink, dangling
or not. A link's target, and the other links of a shared file, are left
unchanged. The residual window the POSIX write discipline records between the
temp file's close and the rename applies here as well.

**A refusal or a failure leaves the output path as it was.** A mode that
cannot be set (`EPERM`), an extended ACL that cannot be cleared, or an
`icacls` narrowing that fails closes the temp file's descriptor and removes
the temp file before the refusal is raised, so no row is written at relaxed
permissions and a file already at the output path keeps its content. A write,
flush, close, or rename that fails once rows have been written removes the
temp file the same way, and the failure ends the run. The one failure after the rename is the parent directory's flush: the output path then already holds the new rows, and the run still ends on that failure, since the rename may not survive a crash. A Windows narrowing
refusal is the one the credential writer raises: it names the path, states
that no content was written and the path is unchanged, and gives the manual
remedy. Writing the result to
stdout (no output path given) applies no permission handling -- in particular,
redirecting stdout to a file with a shell `>` leaves that file at the shell's
umask, since the shell, not the CLI, creates it; pass an output folder to get the
owner-only treatment. Because that exposure is silent, the CLI detects the
redirect at runtime -- `fs.fstatSync(1).isFile()` is true for a `> file`
redirect but false for a TTY, a pipe, or `/dev/null` -- and emits a one-line
notice naming the umask exposure and pointing at the OUTPUT_FOLDER
alternative. The notice goes through the logger, so it lands on stderr under the
default sink and is captured by `--log-file`, and never corrupts the result CSV
on stdout; it is emitted at error level rather than warn so a routine
`--log-level error` (which suppresses warn) does not hide a sensitive-data
exposure -- the same error-level-for-a-must-stay-visible-advisory choice the
exchange recovery hint makes. `--log-level silent`, which suppresses every
level, does suppress it, consistent with that flag meaning emit nothing: an
operator who silences all diagnostics forgoes this one too. A TTY, a pipe, and
`/dev/null` do not fire; only a redirect that leaves an under-permissioned
regular file behind. The check is
fd-1-local: a redirect applied outside this process -- e.g. on the host across a
container boundary, where the CLI's own fd 1 is a pipe to the runtime -- is
undetectable and does not fire, so the absence of the notice is not a guarantee
the output is owner-only.

## A saved exchange's SFTP sign-in

A recurring SFTP exchange saved in the web application signs in with the
person's own private key or password, which the browser keeps only where they
choose to save it. The code is
`apps/web/src/psi/managed/managedSftpCredential.ts`.

- **What is stored.** One value in the `sftpClientKeys` object store of the
  managed-exchange IndexedDB database, under the exchange record's `id`:
  - `method: "key-file"`, with the private `CryptoKey`, its `kind`, and the SSH
    public-key blob. The key is the one a key file's read gives, which is not
    extractable ([Browser SSH key files](#browser-ssh-key-files)); the file, its
    text, its name and its passphrase are not stored.
  - `method: "password"`, with the password as plain text.
  - No `method`, with an ECDSA P-256 `CryptoKeyPair` whose private key is not
    extractable: the key an earlier build made for each saved SFTP exchange. A
    current build makes none and signs in with a stored one until it is replaced
    or forgotten. The value has the shape that build wrote, so the database
    version did not move.
- **IndexedDB keeps the flag.** It stores a `CryptoKey` by structured clone,
  which keeps it non-extractable, and WebCrypto refuses `exportKey` and
  `wrapKey` on it. A stored private key that is extractable, or a value of
  another shape, is refused rather than used.
- **When it is written.** By the save of a one-off run's exchange, by **Save
  sign-in** on the exchange's page, at once; or, for one given there to a run
  with the choice to save ticked or **Replace** open,
  when the server has accepted it (`onSignedIn` in `openSftpRunConnection`,
  called as the run's connection opens). A refused sign-in writes nothing, and a
  run that fails after that point leaves it saved. A server that accepts the
  sign-in and then starts no SFTP session does not count as having accepted it.
  `rememberManagedSftpCredential` writes only while the stored record still runs
  over SFTP and names the same host, port, username and relay as the record the
  page showed when it was given (`sameSftpAccountAndRelay`). An import writes
  none.
- **Saving a one-off exchange.** With **Keep my SFTP sign-in for later runs**
  ticked, as it is at first, the save writes what the run signed in with under
  the new record's `id`, in the transaction that adds the record
  (`depositOffer`, `createManagedExchange`). Where either write fails, neither
  is stored, and the page still holds the sign-in for another try. Unticked,
  nothing of it is written. The offer shows the choice only while the page holds
  what the run signed in with, and `storableSftpCredential` gives the value, the
  same as for a sign-in given on the exchange's page. `createManagedExchange`
  refuses one for a record with no SFTP run here.
- **When it is read.** `openManagedSftpRunConnection`
  (`apps/web/src/psi/managed/managedSftpRun.ts`) signs in with what the person
  gave for the run, or else with what is stored, read in one transaction with the
  record. A given one travels with the record the page showed when it was given
  (`GivenSftpSignIn`), and the run is refused before it dials where the stored
  record names another host, port, username or relay than that one
  (`ManagedSftpAccountChangedError`). A stored one is refused where the stored
  record differs in one of them from the record the run started from. So a given
  one goes to no server it was not given for, and a stored one to another server
  only after an edit on the page and a yes to that server's key: at the
  question about the key, or at an import's question, which says that a replace
  takes the key in the file and keeps the sign-in.
- **Not in the record.** Neither the record, the export artifact nor the
  command-line export holds any of it
  ([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#a-record-that-runs-over-sftp)).
- **What is not kept.** Given on the exchange's page and not saved, a password
  or an opened key is in the page's memory until the run takes it or the page
  closes. How long a one-off run's is held is under
  [Browser SFTP run password](#browser-sftp-run-password).
- **Removal.** `forgetManagedSftpCredential` deletes it alone.
  `deleteManagedExchange` deletes it in the same transaction as the record, and
  `clearManagedExchanges` clears every one. An import that replaces a stored
  record deletes it in the replace's transaction unless both records run over
  SFTP here and name the same host, port, username and relay
  (`sameSftpAccountAndRelay`): the relay decides which server is reached. An
  import that keeps those and changes the pinned host key keeps it. The replace
  is refused, and the sign-in left as it is, where the stored record's account,
  relay or pinned host keys are not those the import's question was made over
  (`sameSftpAccountRelayAndPins`), and where the import's question did not say
  what the replace does to the sign-in stored by then, which [asks
  again](MANAGED_EXCHANGE_CUSTODY.md#replacing-a-saved-copy). One left under the
  id of a removed exchange is deleted [at app
  start](MANAGED_EXCHANGE_RUNS.md#what-is-cleared-at-app-start). An edit on
  the exchange's page (`updateManagedExchangeLocalFields`) deletes it in the
  edit's transaction where the username changes, and keeps it where the relay,
  folder, host or port does. The two rules differ because a file can come from
  someone else, while the person types the edit; and a new host or port has no
  confirmed key, so the sign-in is sent there only once the person has confirmed
  it or replaced the exchange with an import that pins one ([Changing its
  connection](MANAGED_EXCHANGE_RECORD.md#a-record-that-runs-over-sftp)).
- **What it exposes.** Script running in the application's origin, or anyone
  who opens the browser profile in the browser, can sign with a stored key, and
  can read a stored password. They cannot read a private key out through the
  browser. Someone who reads the profile's files on disk can: Chromium and
  Firefox write a private key's number unencrypted into the profile
  ([the measurement](#stored-keys-measured-on-disk)). The overview is in
  [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#a-saved-sftp-sign-in-at-rest).

**Held by**: `apps/web/test/unit/psi/managedSftpSettings.test.ts` (what each edit
on the page keeps and removes, and where a key check or a run beside one signs
in); `apps/web/test/unit/psi/managedSftpCredential.test.ts` (each value
stored and read back after the store module is loaded again, a value no run can
use, one saved with a new exchange stored in its transaction or not at all, the
removals above, an import asking again over a sign-in saved, replaced or
forgotten since its question, none written by a restore, and no run for another
account); `apps/web/test/browser/removedExchangePrune.test.ts` (one left under a
removed exchange's id deleted at app start); `apps/web/test/browser/managedSftpSignIn.test.ts` (against OpenSSH's
sshd in Chromium: an exchange run to its end with a key saved from an encrypted
file after the page is opened anew, with a password given for one run, and on a
schedule with each saved kind; one given for a run saved once the server accepts
it, though the run fails later, and a refused one neither saved nor put in the
place of a saved one; one given on the page sent to neither server where another
tab changed the record; no export of the stored key; the file's text, its
name, the passphrase and an unsaved password in no browser storage, backup or
export; a schedule with nothing saved opening no connection; and no connection
sending any message of a sign-in, by the type of each message before it is
encrypted, to a server whose key is not the pinned one or is not trusted);
`apps/web/test/unit/exchange/serverRefusalRuns.test.ts` (no sign-in where a retry
meets another host key).

### Stored keys measured on disk

58 key files of the kinds and formats [below](#browser-ssh-key-files) were read
and stored in IndexedDB as an exchange's are, and the profile's files were then
scanned for each key's private number. This was on 2026-12-30, on macOS 27.2.1
(arm64), in Playwright's builds of each browser, not in Safari itself.

| Browser | Private number found |
| --- | --- |
| Chromium 161.0.8219.4 | 56 of 58 |
| Firefox 162.0.1 | 48 of 58: every file but the ten RSA 2048 ones |
| WebKit 27.2 | 0 of 58 |

A number the scan did not find is not shown to be absent: it looks for the
number's plain bytes alone, and in Firefox it also missed random bytes stored as
a control. The same trial stored each key not extractable and signed in with it
after a reload and a restart, in all three.

## Browser signing identities

A browser party's receipt-signing identities are kept in browser storage, on
the pattern of the stored SFTP key above: each is a v1, an ECDSA-only v2, or a
dual v2 signing certificate
([SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#the-v2-signing-identity)) and the
private keys that sign for it, the ECDSA P-256 key and, beside a dual
certificate, the ML-DSA-87 key. The code is
`apps/web/src/psi/signingIdentityStore.ts`; the model behind it is
[web-receipt-signing.md](../notes/web-receipt-signing.md).

- **Storage.** The certificate and each private key's `CryptoKey` are kept in
  the `signingIdentities` object store of the managed-exchange IndexedDB
  database, under the certificate's fingerprint. No exchange owns an identity:
  deleting or clearing saved exchanges leaves it, and only its own delete
  removes it. It is not part of any record and never enters the export
  artifact: an exchange that signs holds only the identity's fingerprint.
- **No version of its own.** The store's entries have no version and take no
  migration step: an entry's certificate version says which members it has. An
  entry with a v1 certificate and a P-256 key alone, as builds that made only
  v1 identities stored it, is read as it is and stays usable. The `succession`
  an entry Alcove 0.9.0-beta.2 stored may hold is ignored, whatever its value
  ([SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#changing-a-signing-key)).
- **Made in the browser.** `createSigningIdentity` builds the command line's
  identity file (`alcove-signing-identity/v2`) from newly generated keys: a
  dual identity where the browser signs with ML-DSA-87 (the signing probe under
  [SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#where-a-runtime-offers-ml-dsa-87)), and
  an ECDSA-only one where it cannot. It stores the private keys imported from
  that file not extractable. The signed-receipt setting calls it when the
  operator turns the setting on and the store lists no entries, usable or not,
  and when they press its button for a new one. The sentence beside the setting
  that says so shows once the store has been listed: it is absent until that
  first listing returns, and where another tab deletes the last identity after
  it. Turning it on makes none where
  the listing fails or the party name is blank. An identity still being made when the operator turns the setting off is
  stored, not chosen, and its file is not offered. The page
  holds the file's text, the one readable copy of the private keys, only to
  offer it as a download named `alcove-signing-identity-<name>.json`, the name
  reduced by `exchangeLabelFileFragment`, or `alcove-signing-identity.json`
  where the name reduces to nothing. It drops the text when the operator
  presses Done, when a later make or load succeeds, or when the
  operator leaves the page; a make or load that is refused or fails
  leaves it offered.
  JavaScript cannot erase a string, so the text stays in the page's memory
  until it is collected.
- **Loaded from a file.** `loadSigningIdentityFile` reads the command line's
  identity file through the sensitive JSON parse and states no part of the file
  in a refusal. It reads a v1 file, an ECDSA-only v2 file, and a dual v2 file,
  the last only where the browser signs with ML-DSA-87. It refuses a
  file over `MAX_SIGNING_IDENTITY_FILE_BYTES`, one of another format version,
  a dual v2 file where the browser cannot sign with ML-DSA-87, a damaged one,
  one whose private key is not its certificate's, and one whose name the
  linkage terms cannot state. The dual refusal comes before either private
  key in the file is imported, and names that cause and two places that sign
  with the identity: a browser that signs with ML-DSA-87, and the command line
  app. Each key is imported not extractable. Loading an identity already held
  replaces its stored entry.
- **Every read is checked.** A read from storage refuses an entry whose
  private keys are not private `CryptoKey`s, are extractable, or do not sign
  for its certificate (`assertSigningKeyHandle`), one whose certificate
  does not parse, and one whose fingerprint is not the key it is stored under. The
  list of identities shows a refused entry as unusable, with its delete.
- **No export path.** Once the offer at creation is dropped, nothing reads the
  private keys: WebCrypto refuses `exportKey` and `wrapKey` on them.
- **The file it writes.** The download takes the browser's default
  permissions, not owner-only, and `alcove` warns when it loads an identity
  file other users can read
  ([SECURITY_DESIGN.md](../SECURITY_DESIGN.md#required-permissions)).
- **What it exposes.** Script running in the application's origin, or anyone
  who opens the browser profile in the browser, can sign as the identity, and
  so sign receipts in its name; script in the origin can also read a new
  identity's file while it is offered, and for up to 60 seconds after each
  save, through the download's object URL (`REVOKE_DELAY_MS` in
  `apps/web/src/components/blobDownload.ts`). Someone who reads the profile's
  files on disk can read the private key, as for the stored SFTP key above
  (measured in Chromium and Firefox for that key, and not found by a scan in
  WebKit; not measured for this one).
- **The list.** The hosted app's recurring-exchanges page lists each identity's
  name and fingerprint, copies the fingerprint, and deletes the identity, with
  the controls that make a new one or load one from a file. An unusable entry
  is listed by the key it is stored under. A load that replaces an unusable
  entry before the list's first read reports the identity as already in this
  browser. The console withholds it: the console's browser does no exchange
  work, and the console's identity is the container's file
  ([console-signing-identity-custody.md](../notes/console-signing-identity-custody.md)).
- **Signing an exchange.** The hosted app's invite and accept screens offer a
  signed receipt on an exchange run in the browser, with an identity made,
  chosen from this store, or loaded from a file through the same calls as the
  list. The run signs with the stored `CryptoKey`, which is not extractable.
  The console withholds the setting, for the reason above. Turning the setting
  on chooses the stored identity whose certificate names exactly the party name,
  where exactly one such identity is usable. Where the store has entries and no such identity, the operator
  chooses.
- **A resumed invitation whose identity is gone.** An invitation kept for a
  resume holds its identity's fingerprint alone. Where no usable entry is
  stored under it, the resume offer takes an identity file through
  `loadExpectedSigningIdentityFile`: the file is refused as
  `loadSigningIdentityFile` refuses it, and is stored as that call stores it
  only where its certificate's fingerprint is the one the invitation kept. A
  file holding any other identity stores nothing. The console keeps no
  invitation for a resume, so it offers no such load.
- **A command-line exchange imported with its key file.** Where the
  configuration signs, the import asks which identity it signs with: one
  chosen from this store, or one loaded from a file through
  `loadPartySigningIdentityFile`. Each is taken only where its certificate
  names the party the configuration's terms state. A loaded file is refused as
  `loadSigningIdentityFile` refuses it and is stored as that call stores it,
  only where its certificate names that party; a file naming another party
  stores nothing. The console offers no such import: its saved-exchange routes
  redirect.
- **A saved exchange that signs.** An exchange saved to run again from a
  signed run, or imported from a command-line configuration that signs, keeps
  the identity's fingerprint and the partner's pin in its record, the pin
  being, for an imported exchange, the configuration's `partner_fingerprint`
  or, where it names none, the certificate the partner presents at the first
  run ([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#persisted-across-runs)).
  Each run loads the identity by that fingerprint through the checked read
  above, and stops before connecting where none is usable. A scheduled run
  does the same with nobody present, so the stored `CryptoKey` signs a receipt
  for each scheduled run while the app is open. The exchange's page changes
  which identity the exchange signs with, or turns signing off, through the
  same calls as the list; it takes only an identity whose certificate names the
  party name the agreed terms state.

**Held by**: `apps/web/test/unit/psi/signingIdentityStore.test.ts` (a loaded
identity file signs a receipt that verifies, every export path refused, a
mismatched or damaged file refused, the offered file's name and fingerprint,
each refused stored entry, and a file for the party stored while another
party's file stores nothing; a dual or ECDSA-only identity made by the
browser's ML-DSA-87 support, a dual file loaded where the browser signs and
refused before any key import where it cannot, a v1 entry stored by an earlier
build still signing, and a file and a stored entry with a `succession`, valid
or malformed, still signing);
`apps/web/test/browser/signingIdentities.test.ts`
(the same in Chromium's IndexedDB, and the list, with the offer kept through a
refused make or load; an identity made in Chromium is dual with both keys not
extractable);
`apps/web/test/interop/signingIdentityFileCli.test.ts` (a file the browser
offers loads in the built `alcove` under the same fingerprint, and one
`alcove` made loads in the browser);
`apps/web/test/browser/signedReceiptCard.test.ts` (an exchange's identity
made, reused, or loaded in Chromium, the party name it sets, and the sentence a
different name gets); `apps/web/test/interop/cliWebSignedReceipt.test.ts` (a
web party signing with a stored identity and the built `alcove` complete a
signed exchange with either side inviting, and both receipts pass
`alcove record verify`); `apps/web/test/browser/pendingInvitationRecord.test.ts`
(a resumed invitation's identity file loaded and stored, another identity's
file and a mismatched one storing nothing, and the discard);
`apps/web/test/unit/psi/managedCommandLineKeyImport.test.ts` (a
configuration that signs asks for its identity once both files are read and
writes nothing, runs with an identity for its party, and refuses one naming
another party); `apps/web/test/unit/psi/managedCommandLineSigningImport.test.ts`
(an imported exchange signs with the chosen identity under the configuration's
pin, against a command-line partner, and its receipt verifies);
`apps/web/test/browser/savedExchanges.test.ts` (the import's identity question
in Chromium: a loaded file lands the pair, a file for another party is refused
with nothing stored, and a held identity is offered);
`apps/web/test/browser/verify.test.ts` (a receipt signed with a stored
identity verifies on the Verify page with the fingerprint of that identity);
`apps/web/test/browser/consoleInviter.test.ts` and
`apps/web/test/browser/consoleAcceptor.test.ts` (no browser identity control on
the console's invite and accept screens).

## Browser TURN provider token

A saved exchange whose own relay names a relay provider's TURN key
([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#persisted-across-runs))
mints each run's TURN credential with that key's API token
([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#provider-minted-credentials)),
which the web application keeps in browser storage beside the record. The
code is `apps/web/src/psi/managed/managedExchangeStore.ts` and
`managedTurnProviderToken.ts` beside it.

- **Entry.** The operator types the token under Connection settings on the
  exchange's page, in a password field with `autocomplete="off"`, beside the
  key id. A key id that differs from the saved one needs its token where the
  exchange's allowed relays keep the provider's TURN host; a blank token keeps
  the saved one for the same key. A token is 1 to 1024 visible
  ASCII characters after trimming (`turnProviderTokenProblem` in
  `apps/web/src/psi/transport/providerTurn.ts`). The page shows whether a
  token is saved, never the token.
- **Storage.** The token is a plain string in the `turnProviderTokens` object
  store of the managed-exchange IndexedDB database (`IDB_VERSION` 4), under
  the record's `id`, written in the same transaction as the record's
  Connection settings (`updateManagedExchangeLocalFields`), or as the record
  itself where a finished one-off exchange is saved
  (`createManagedExchange`). The store holds an entry only beside a record whose `ownRelay` names a provider's key: a write
  that leaves the record naming none deletes it, and so does one that changes
  the provider or key id without a token (`keepTurnProviderTokenBeside`). The
  token is not part of the record and never enters the export artifact, the
  command-line export or an invitation.
- **Import.** A backup restore, a pair import and the completion of a
  configuration-only record write no token, and a replace of a stored copy
  keeps the stored token only where the replacing record names the same
  provider and key id. A run of an exchange holding no token fails before
  any request to the provider, naming the setting to fill in. The command-line export names an
  `@`-file for the token, which it does not write
  ([MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)).
- **A one-off exchange.** The invite and accept screens take a key id and
  token under Connection settings, and hold the token in the page's memory
  alone until a save. The settings they commit name the key id without the
  token (`exchangeConnectionRead` in
  `apps/web/src/recurring/managedConnectionSettingsModel.ts`), so the
  invitation, the entry kept for a reload, the saved record, its exports,
  the page's address, its log and its error messages never hold it. The
  waiting entry and the saved record hold the key id; the invitation holds
  neither. The screen clears the token when the run fails and when the
  operator leaves the run by the page's own controls. A retry, a run
  resumed after a reload and an accept started again after its token was
  cleared each take it again
  (`apps/web/src/web/useRunSecretRetry.tsx`). Each asks for it, as the
  settings do, only where the run mints from the key: the exchange's allowed
  relays keep the provider's TURN host (`runNeedsTurnToken` in
  `apps/web/src/psi/transport/providerTurn.ts`). A browser Back from a run
  under way, on the invite or the accept screen, keeps the token in the
  page's memory: the next invitation created there, or the next Start, sends
  it again without asking, and a save of that run stores it. Resuming an earlier
  invitation clears a token typed at the review step of a new one.
- **A finished one-off exchange.** Once the run finishes, the screen keeps the
  token in memory while it shows the finished run with the offer to save it as
  recurring, before and after a save, and clears it when another step of the
  page is shown, by a browser Back included
  (`apps/web/src/web/useFinishedRunSecrets.ts`). Leaving the page
  discards it with the page's memory. It is cleared as the run finishes where
  no save is offered with it: a sample run, a run resumed after a reload, a
  run whose finished screen is not the step shown, and an exchange whose
  allowed relays leave the provider's TURN host out. Stated limit: where
  this browser cannot store recurring exchanges, the finished screen offers no
  save button and still holds the token in memory until it is left. Stated
  limit: a browser that keeps a left page in memory for its own Back button
  keeps the token with it, and clearing drops the page's reference without
  overwriting the memory.
- **Saving a one-off exchange.** The save writes the token held at that moment
  to the `turnProviderTokens` store under the new record's `id`, in the
  transaction that adds the record (`depositManagedExchange`,
  `createManagedExchange`). Where either write fails, neither is stored, and
  the page still holds the token for another try. A save started before the
  operator leaves the screen completes with the token. Without a save,
  nothing is written.
  The save writes no token where the saved exchange's runs would not mint with
  it (`turnTokenToSave` in `apps/web/src/exchange/oneOffTurnKey.ts`): an SFTP
  exchange, or allowed relays that leave the provider's TURN host out. The
  offer says nothing of a token there. An operator who leaves the finished
  screen and returns to it can still save the exchange, with the key id and no
  token. The offer states which of the two the save does, and once saved the
  screen states what that save stored, whether or not the page still holds the
  token.
- **Removal.** `deleteManagedExchange` deletes the token in the same
  transaction as the record, and `clearManagedExchanges` clears every token.
- **What it exposes.** The token is readable at rest: script running in the
  application's origin, and anyone who opens the browser profile or reads its
  files, can read it, unlike a saved SFTP private key, which the browser holds
  non-extractable ([A saved exchange's SFTP
  sign-in](#a-saved-exchanges-sftp-sign-in)). With
  a Cloudflare TURN key's API token as the bearer, minting for that key
  answered 201, minting for another key id 404, revoking a credential minted
  for that key 204, and token verification, the account and zone lists, and
  listing, reading, editing and deleting the account's TURN keys 401 or 403
  (driven on 2026-12-09 against Cloudflare's API with a key made for the run;
  other calls not measured). So a reader of the token can mint relay
  credentials under the operator's account, and use the relay billed to it,
  until the key is deleted. The user guide suggests a TURN key made for the
  browser alone, so deleting it leaves the command line's key working
  ([MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#a-cloudflare-turn-key)).

**Held by**: `apps/web/test/unit/psi/managedTurnProvider.test.ts` (the token
written and deleted in the record's transactions, a new record's included,
kept or dropped by a replace, cleared with every store, absent from the record, the export
artifact, the command-line export and an invitation's relay, none written by a
restore or a pair import, and a run with no token stopping before any
request); `apps/web/test/unit/recurring/managedConnectionSettingsModel.test.ts`
(when the form requires a token and when a blank one keeps the saved one);
`apps/web/test/browser/oneOffTurnKey.test.ts` and
`apps/web/test/unit/exchange/oneOffTurnKey.test.ts` (a one-off token absent
from the invitation, both storages, every IndexedDB store, the address, the
log, the failure copy, the saved record and its exports, dropped when the
run fails or the operator leaves it by the page's own controls, kept by a
browser Back from a run under way, dropped when an earlier invitation is
resumed, and asked for only where the run mints;
after a finished run, written by a save to the token store alone, written
nowhere without a save or by one that fails, dropped by a browser Back, the
offer and the saved state stating what the save stores, and not saved where
the allowed relays leave the provider out).

## Browser SFTP run password

A one-off browser SFTP run signs in with a password typed at the run, or with
the person's own key file (below). The web application writes neither anywhere,
unless the person saves the exchange and keeps the sign-in with it ([A saved
exchange's SFTP sign-in](#a-saved-exchanges-sftp-sign-in)).

- **Apart from the connection.** The typed password is never put in the SFTP
  connection (`SFTPConnectionConfig`), which a page may keep or save. It goes
  to the SFTP transport beside the connection (`BrowserSftpTransportOptions`
  in `apps/web/src/psi/transport/browserSsh/browserSftpTransport.ts`), and the
  hosted form holds it apart from the connection's values
  (`HostedSftpConnectionFields`, `apps/web/src/web/`).
- **The entry kept for a reload.** The entry the tab keeps to offer an
  invitation back holds the username, and neither the password nor anything
  derived from it (`sftpFieldsToKeep` in
  `apps/web/src/exchange/pendingInvitationSftp.ts`); an entry read back with
  any other member is removed. The offer asks for the password or the key file
  again, and drops it when the invitation is discarded or left, or expires
  while it is offered. An expiry while another step is shown drops it only once
  the person returns to the offer, creates an invitation that runs in this
  browser, or leaves the page. Resuming the invitation drops a password or key
  given at the review step of a new one.
- **After the run.** The typed password or opened key is dropped when the run
  completes or fails. What a completed run signed in with (`signedInWith`,
  `apps/web/src/exchange/hostedSftpRun.ts`) stays in the page's memory only
  while its screen offers the save. It is dropped once the exchange is saved,
  with the choice to keep it ticked or not, when another step of the page is
  shown, by a browser Back included, as another run starts, and at once where the
  run fails or offers no save: a sample run, a run resumed after a reload, a run
  whose finished screen is not the step shown, and a browser that cannot store
  recurring exchanges (`apps/web/src/web/useFinishedRunSecrets.ts`). Leaving the
  page discards it. Stated limit: dropping it drops the page's reference without
  overwriting the memory.
- **The field.** It is a password input with `autocomplete="new-password"`, as
  the console's pasted credential field is, since the value is the SFTP
  server's password and never one the browser saved for this site. Whether a
  browser's password manager still offers to save it is not measured.
- **A key-only server.** A server that takes no password is told apart from a
  refused password by the methods its authentication failure names, and its
  message points to the private key file choice. The client sends the password as
  its first sign-in request, once the server's host key has passed, so a
  key-only server receives it before its failure names its methods (measured
  against an ssh2 server with dev-tunnels-ssh 3.12.42).

**Held by**: `apps/web/test/browser/browserSshClient.test.ts` (password
sign-in, a refused password, and a key-only server, against OpenSSH's sshd);
`apps/web/test/browser/hostedSftpConnection.test.ts` (the typed password absent
from the connection, the URL, cookies, and both storages);
`apps/web/test/browser/oneOffSftpSignIn.test.ts` (on both exchange pages, what a
completed run signed in with saved beside the exchange by the ticked choice,
stored nowhere unticked or by a save that fails, and held no longer after the
save, a browser Back, a failed run or another run's start);
`apps/web/test/browser/hostedSftpScreenExchange.test.ts` (against OpenSSH's sshd,
an exchange saved with its password or key run again with nobody present);
`apps/web/test/unit/exchange/pendingInvitation.test.ts` (every write of the
entry kept for a reload identical whatever the password).

## Browser SSH key files

`readSshKeyFile` (`apps/web/src/psi/transport/browserSsh/sshKeyFile.ts`) reads
a person's own SSH private key file and gives a key the browser SSH client
signs in with. A one-off SFTP run offers it beside the password, on either
exchange page, on an invitation taken up again after a reload, and beside a
retry, and a saved SFTP exchange's page offers it for its runs
(`SftpSignInFields`, `apps/web/src/web/`).

- **In the page.** The file is read as it is chosen. While a passphrase is asked
  for, the unopened file and the typed passphrase are held in that control alone,
  and both are dropped once the file is open, or once the browser cannot read it.
  The opened key is held where a typed
  password is (`SftpSignIn`, `apps/web/src/exchange/sftpSignIn.ts`), and is
  dropped where a password is: when the run fails, once a completed run's save is
  done or not offered
  ([After the run](#browser-sftp-run-password)), when the person
  starts over, when an invitation is created that this tab does not run over
  SFTP, and at the moments
  [the entry kept for a reload](#browser-sftp-run-password) states. Choosing
  another file, or the password, drops the key at once and ends a read under
  way. The passphrase field is a password
  input with `autocomplete="new-password"`, in a form that Enter submits;
  whether a browser offers to save the passphrase is not measured.
- **For a saved exchange.** The opened key is stored only where the choice to
  keep it is ticked, on the exchange's page or as a one-off run's exchange is
  saved, or where **Replace** is open on the exchange's page, which shows no box
  ([A saved exchange's SFTP
  sign-in](#a-saved-exchanges-sftp-sign-in)).

- **What it reads.** Ed25519, RSA, and ECDSA over P-256, P-384 and P-521, in
  OpenSSH's format (`openssh-key-v1`), PKCS#8, and the older PEM forms, PKCS#1
  for RSA and SEC1 for ECDSA.
- **What an RSA key signs as.** `rsa-sha2-512` only. A server that takes only
  `rsa-sha2-256` refuses it, and the refusal's message names `rsa-sha2-512` for
  the server's administrator to check. The server's `server-sig-algs` list
  (RFC 8308) does not show this case: OpenSSH 9.2p1 limited to `rsa-sha2-256`
  still lists both (driven on 2026-12-30). A server that closes the connection
  instead of answering gives the message for a sign-in that did not finish, which
  does not name the algorithm.
- **Protected files.** An OpenSSH file under `bcrypt` with AES-CTR, AES-CBC or
  AES-GCM; a PKCS#8 file under PBES2 with PBKDF2 (HMAC with SHA-1, SHA-256,
  SHA-384 or SHA-512) and AES-CBC; and an older PEM file under AES-CBC, whose
  key is derived with MD5. Each AES takes a 128 or 256-bit key: a 192-bit one is
  refused as a cipher the browser cannot use, since Chromium's WebCrypto has none.
- **Bounds, checked before the work they bound.** The file is at most 64 KiB,
  checked before it is read. A derivation runs at most 1,024 bcrypt rounds,
  about 10 seconds, or 10,000,000 PBKDF2 iterations, about 2 seconds (Chromium
  on a development machine, the bcrypt time scaled from 100 rounds). All three
  are arbitrary working values.
- **Refusals.** Each is a `BrowserSshKeyFileError` whose `refusal` names the
  cause and whose message states the next step: a file too large, a file the
  browser could not read (as one moved, deleted or changed since it was chosen),
  not a key file, a public key file, a PuTTY file, a kind of key or a cipher the browser
  cannot use (3DES, ChaCha20-Poly1305 and scrypt among them), too many rounds, a
  passphrase missing or wrong, a key the browser refused to import, or a damaged
  file. A refused import says that this browser could not use the key and that the
  file may be damaged, and keeps WebCrypto's error as its `cause`, which the page
  writes to the console in diagnostic mode only. Any other error of WebCrypto's or
  of a parser is reported as a damaged file. A worker that does not run says
  nothing about the file and is a `BcryptWorkerFailedError`, whose message says to
  reload the page. The file is read whole before
  a session takes its key, so nothing of a refused file or its passphrase is
  sent. An encrypted OpenSSH file makes the page fetch the bcrypt worker's script
  from its own origin, by a request that states neither. The message has nothing
  of the file or the passphrase. It names a kind of key or a cipher only
  from a fixed table (`KEY_FILE_ALGORITHM_NAMES`, `browserSshErrors.ts`); an
  identifier the table lacks gets general words, since damage can make one of
  the key's own bytes.
- **The public key is compared.** The public half is derived from the private
  one and compared with every copy of the public key the file states; an RSA key's
  numbers are checked against one another. A file that disagrees with itself is
  refused: as a key the browser refused to import where the import refuses it,
  and as a damaged file otherwise. One whose key block has bytes or elements left
  over is damaged. A PKCS#8
  file's attributes are allowed and not read, and neither is text outside the
  first private key block. Stated limit: an ECDSA or Ed25519 file outside
  OpenSSH's format may state no public key, which leaves nothing to compare.
  AES-CBC does not detect a change, so damage to such a file, encrypted or not,
  can give another key, which the server refuses unless it lists that key.
  Firefox imports an ECDSA key whose file states a wrong public point, and gives
  back that point, so the comparison passes there; the server then refuses the
  sign-in.
- **The key it gives.** The session's `CryptoKey` is not extractable, and
  WebCrypto refuses to export it. It lives in the page's memory, unless it is
  saved for an exchange.
- **bcrypt runs in a worker**
  (`apps/web/src/psi/workers/bcryptPbkdf.worker.ts`), so the page stays
  responsive, and an abort ends the worker.
- **When it signs.** Once for a sign-in, after the server's host key was
  accepted, on each connection a run opens
  ([SFTP_CONNECTION.md](SFTP_CONNECTION.md#sftp-host-key-verification)).
- **Written nowhere.** The file, its text, the passphrase and the derived bytes
  go to no storage, log, error or URL.
- **What cannot be cleared from memory.** The byte buffers a read makes for the
  file, the passphrase and the numbers are overwritten with zeros when it ends,
  accepted or refused. An abort rejects at once and stops the read at the step
  under way: when that returns, the read makes no further WebCrypto call, drops
  what the call gave, and overwrites the buffers. These are left to the browser's garbage
  collector, which overwrites nothing on demand: the chosen file as the
  browser holds it; the file's text, its decoded form and the passphrase, which
  are strings; WebCrypto's own copies; an RSA key's numbers, which the check holds as
  `BigInt`s and hexadecimal strings; the worker's memory, which goes with the
  worker; and, for Ed25519 and ECDSA, the private number in the JSON Web Key
  the public half is read from. That export takes a second import of the key
  that is extractable, dropped once the public half is read.
- **Measured in.** Playwright's builds of Chromium 161.0.8219.4, Firefox 162.0.1
  and WebKit 27.2, on 2026-12-30: in each, 58 files of the kinds and formats
  above were read, gave their own public key, and signed in to OpenSSH's sshd.
  Safari itself is not measured.

**Held by**: `apps/web/test/unit/psi/browserSsh/sshKeyFile.test.ts` (each kind
and format, each refusal, each bound at its value and one past it, a few hundred
seeded damages a kind, each copy of the public key changed, bytes and elements
left over in each format, a refusal by WebCrypto at each call a read makes, no
further call by a read ended during any of them,
signatures checked by `node:crypto`, no message
quoting a damaged file, and, after a read of each format accepted or refused, no
run of the file (but its public key and its format's fixed bytes), its private
numbers, the passphrase or a derived key in any buffer the read copied, filled
or exchanged with the platform);
`bcryptPbkdf.test.ts` beside it (the derivation against the `bcrypt-pbkdf`
package, and MD5 against `node:crypto`); `apps/web/test/browser/sshKeyFile.test.ts`
(each format, cipher and derivation read in Chromium, a sign-in to OpenSSH's sshd
with each kind, the refusal by one that takes only `rsa-sha2-256`, no signature
before the host key is accepted on the first connection and on a retry, an abort
ending the worker, and nothing written, logged or sent on success or on any refusal);
`apps/web/test/browser/sftpSignInFields.test.ts` (the page's control: refusals
shown, a wrong passphrase, Cancel, and a choice made during a read);
`apps/web/test/browser/acceptHostedSftp.test.ts` (no sign-in where the server's
key is declined, with a password and with a key file);
`apps/web/test/browser/hostedSftpScreenExchange.test.ts` (a whole exchange with an
encrypted key file against OpenSSH's sshd, across a reload, with nothing of the
file or passphrase in the browser's storage or the URL, saved as a recurring
exchange or not).

## Vault key store

With a [`key_store`](../EXCHANGE_REFERENCE.md#key-store) block, the CLI keeps the shared secret in a Vault KV version 2 secret instead of the key file, in each command that [the reference lists](../EXCHANGE_REFERENCE.md#key-store). Stated limits, which apply to all of them:

- An `http` address is accepted and nothing warns. Over it, the pod's service account token, the Vault token and the shared secret cross the network unencrypted.
- When Vault refuses a request's token, that request signs in again at most once. A request refused after that fails with the step to check the Vault policy, even where the token was the cause.
- A check-and-set conflict writes no further version. A conflict on the rotation's save, or on the marker written before the key exchange, stops the run. A conflict on clearing a marker after the exchange only warns, and the run keeps its outcome.
- To learn whether a kept configuration names the block, an online `alcove accept` reads that configuration before it checks for a key file, with or without the block. When the configuration is refused and a key file is also present, the configuration's refusal is the one reported.
- An `alcove accept` over a kept configuration whose secret holds no key, other than an online one that runs the exchange, writes the configuration's records first and the secret last, as a check-and-set naming the version its opening read found (`saveAcceptedKeyInStore`, `apps/cli/src/commands/accept.ts`). A secret written in between refuses that write, exit 64. A failed secret write leaves the records written. After any failure but that refusal the secret stays empty, and accepting the same invitation again writes both. After the refusal the secret holds the other key beside this invitation's records, and accepting again is an acceptance over a store that holds a key, which takes a matching invitation in place and replaces the stored secret.
- An `alcove invite` or `alcove accept` writing a new configuration with the block reads the secret before anything is written, writes the configuration exclusively, then saves the key with a check-and-set naming the version that read found (`provisionConfigAndStoredKey`, `apps/cli/src/commands/provision.ts`). A failed save removes the configuration it wrote. Where that removal fails too, the configuration stays with no key in the secret, and the failure names the configuration to remove.
- `alcove config move-key` writes the key file's contents with the same check-and-set, reads the secret back, and compares the two serialized key files in constant time (`moveKeyFileToStore`, `apps/cli/src/commands/configMoveKey.ts`). It then reads the key file again and compares it the same way, and only then removes the file. A key file that loads and differs is refused as changed, with the step to delete the secret's current version. One a newer Alcove wrote changed too, and is refused with the step to run the command again with that version, which compares the two copies. One that is gone or does not load for another reason is refused with the step to keep the secret, since the version just read back may be the only good copy. Every failure before the removal leaves the key file unchanged. A failed removal leaves the key in both places, and the failure names the file to remove. Where the key file path is a symbolic link, the command resolves it once, before its second read, then removes the file it resolved to and then the link given; a link between the two in a chain is left in place. Where the file it resolved to has another hard link, the command warns that the other name still holds the shared secret, and the other name keeps it. Stated limit: the second read of the key file catches a rewrite made before the removal, but an exchange already running that saves its rotated key after the removal writes a new key file while the secret keeps the older key, so run the move while no exchange runs with that key file.
- `alcove config set --unset key_store` reads no secret. It removes the block whatever the secret holds, and the secret keeps its key.

## See also

- [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#key-file-security) - what these files protect, and the operator-facing permissions, warnings, and remediation
- [EXCHANGE_RECORD.md](EXCHANGE_RECORD.md) - the self-attested record whose two-file write relies on the cross-write crash-ordering guarantee
- [SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md) - the rotated token this write path persists
- [SFTP_CONNECTION.md](SFTP_CONNECTION.md#sftp-host-key-verification) - the browser SFTP path a saved sign-in is used on
