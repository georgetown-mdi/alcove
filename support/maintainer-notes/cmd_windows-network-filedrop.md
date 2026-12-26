# Maintainer notes: the Command Prompt file-drop setup on Windows

Notes on `cmd_Setup-AlcoveFileDrop.cmd` and its container-side script in
[`support/windows-network-filedrop`](../windows-network-filedrop/README.md).
They live outside that folder for the same reason the PowerShell notes do: the
guide is handed to an operator as a unit, and what is here -- what is
unverified, what was tried and failed -- is addressed to whoever maintains it
next.

The PowerShell notes are [`windows-network-filedrop.md`](windows-network-filedrop.md).
Read them first. Everything they say about the problem, about DFS, and about
what Docker does with the password applies here unchanged; this file covers
only what is different because the script is a batch file.

## Why there is a second script

`Setup-AlcoveFileDrop.ps1` cannot run where Windows PowerShell is absent or
blocked. The guide already had a section for the blocked case, but its advice
was to do the work by hand using PowerShell commands, which is no help on a
machine where PowerShell is the obstacle. The Command Prompt script closes
that: it does the same four parts against the same container checks, using
nothing but `cmd`, `net use`, `fsutil`, `findstr`, `where`, and the container
engine.

This script has no operator-facing page of its own. All three pages serve both
scripts, giving both forms of a command wherever the two shells need different
ones, and
[the setup page](../windows-network-filedrop/README.md#which-version-to-run)
carries the choice between them plus the three things this script does
differently: it echoes the password as it is typed, it refuses a double quote
in it, and it changes a folder name that has a variable's name between two
percent signs when a command is pasted. The reasoning for folding its page back
in is in
[the PowerShell notes](windows-network-filedrop.md).

## What is here

- `cmd_Setup-AlcoveFileDrop.cmd` -- the operator-facing script. Same four
  parts, same exit codes, and where it cites a section of the troubleshooting or
  passwords page it uses the same name the PowerShell version does. It cites
  fewer of them: the PowerShell script reaches some conditions this one does
  not.
- `cmd_alcove-credcheck.sh` -- inspects the password, mints the run token, and
  names the volumes. `cmd` has no SHA-256, no lower-casing and no UTF-8 file
  output of its own, so a name made in batch could differ from the PowerShell
  script's; the container gets the folder's location intact through the
  environment. `volume-names.txt` holds names both are tested against.

The checks themselves are the image's: the script runs `alcove doctor probe`
and `alcove doctor mount` at the folder's own mount point (`/rendezvous`, or
`/rendezvous-out` for the second of two volumes), prints what they print, and
branches on the exit code as the PowerShell script does. Its own copies of both,
`cmd_alcove-probe.sh` and `cmd_alcove-volcheck.sh`, were removed; the record
below of what was measured through them is kept as history.

The shell script is a separate file rather than text embedded in the batch file.
Embedding it would mean escaping every `%`, `>`, `&`, `|` and `^` in it, and
each of those escapes is a defect waiting to happen -- see the hazards below,
three of which were found in this script's own guidance text.

## State

**This script has not run on Windows by hand since it was rewritten to show and
ask, take a pair of folders, and print the console and exchange commands.** Its
tests in `cmd_Setup-AlcoveFileDrop.Tests.ps1` run it against stand-in engines in
CI, which mount nothing. The 26 December 2026 pass ran it with a program typing
its answers: it made its volume, and the console line it printed completed an
exchange. A pair of folders, the replacement of a volume and, on that pass, the
exchange line were not run. What follows is the record of earlier forms, from
which the password handling, the drive lookups and the mount options are carried
over.

**The `uid=1000,gid=1000` mount options this script creates the volume with
were measured against a native Windows server on 17 September 2026**, by this
script's own volume check as well as the PowerShell routes; the reasoning and
that measurement are recorded once, under "The CIFS volume pins
`uid=1000,gid=1000`" in [`windows-network-filedrop.md`](windows-network-filedrop.md).
The measurement on this side is `alcove doctor mount`, which runs inside the
image and so writes as the unprivileged account the mapping is for.

On the 3 November 2026 pass, `doctor mount` over the volume this script created
on a folder of the mapped share reported the mount readable, the mount and the
network checks agreeing on the folder, a file written and renamed into place, a
second exclusive create refused, and a rename onto an existing file, then "ALL
CHECKS PASSED". The pass's record shows neither the volume's mount options nor
the account the checks ran as, and the image was built from staging rather than
published, so it shows the volume taking those operations, not the mapping
itself.

The most recent pass is written up under "Verification pass on staging, 26
December 2026" in [`windows-network-filedrop.md`](windows-network-filedrop.md).
The one under "Verification pass on staging, 3 November 2026" there ran this
script end to end from a folder on a mapped drive, its engine messages under
Docker Desktop and Podman, and an interrupted check, and states what it does not
cover. A 4 November pass followed it and ran the DFS-link stop against a Windows
namespace through the PowerShell setup script only, so this script's own run of
that stop is unmeasured. The 17 September and 30 July 2026 passes are written up
beside it; the 30 July one records that the rewritten closing block emits no
redirection character. What follows here is the older, script-specific record.

**Verified end to end against a real Samba server**, driven from `cmd.exe` on
Windows 11 with Docker Desktop 28.3.2, against a Samba 4.21.9 container on the
Docker bridge. The share password used throughout was `Pa!ss&w%rd^1`, chosen
because it contains every character the measurements below identify as
dangerous in `cmd`.

Covered: a full pass ending in a mounted CIFS volume, from `-Server`/`-Share`
/`-SubPath` and from `-DropPath`; the same against the share root, with no
subfolder; `-Dialect SMB3`, confirmed to reach the volume as `vers=3.1.1`; the
confirmation prompt, both accepted and declined; a wrong password reported as
`NT_STATUS_LOGON_FAILURE`; an empty password, one containing a comma, and one
containing a double quote, each refused before anything was created; a mapped
drive letter resolved to its UNC root; a local path, an absent drive letter,
and a UNC naming a server but no share, each classified correctly; a subfolder
several levels deep folded to forward slashes; an existing CIFS volume replaced
on a second run; a volume of the same name that this script did not make, left
alone with its contents intact; and the usage text and an unrecognised option.

The password stored in the volume metadata was read back and compared: it
arrives as `Pa!ss&w%rd^1`, unaltered.

`cmd_alcove-volcheck.sh` was verified directly over a real CIFS mount, in all
three marker states -- absent, matching the run token, and holding a different
token -- along with `WRITE_OK`, `EXCL_OK` and `RENAME_OK`. The script's routing
of `MARKER_OK` was exercised by the full runs. Its routing of `MARKER_MISSING`
was not: forcing it needs the volume and the probe to disagree about which
directory they reached, which is the DFS case, and the DFS case cannot be
mocked here. The PowerShell notes reach the same limit by the same route.

**Most of that pass no longer covers the code it was run against.**
`cmd_alcove-probe.sh` was replaced wholesale afterwards (see
"The probe is a second copy" below), and the probe is what produced most of the
"Covered:" list -- the full pass to a mounted volume, the
`NT_STATUS_LOGON_FAILURE` report, and the `-Dialect SMB3` confirmation all run
through it. Treat those as unverified against the current file. What the swap
does not touch, and what therefore still stands, is everything measured on the
Windows side of the batch file: the password handling, the path classification,
the volume replacement, and the usage text.

**The first of those has since been re-run against the replaced files**, from
`cmd.exe` on the same rig and the same `Pa!ss&w%rd^1`: the script invoked with
no options, answering its prompts with a UNC path, `Y` to the confirmation, a
username and a blank domain. It ran the current probe through all six steps,
created the volume, and got agreement from the current volume check. So the
swap works from Windows, and the `MARKER_OK` routing and the `mkdir`
exclusive-create test have now met a real share rather than only a reading of
busybox. That restores one line of the list and no more: it was a single pass
with everything working, and nothing was made to fail, so the
`NT_STATUS_LOGON_FAILURE` report and the `-Dialect SMB3` confirmation are still
unverified against the current probe.

Running the two scripts against the same share and reading the transcripts
against each other is what found the one divergence between them. The volume
check emits `EXCL_OK`, and the PowerShell script turns it into "Exclusive
create and rename behave the way Alcove needs"; the port had all three of the
warning branches and no positive one, so a share that was entirely fine said
nothing about it. The port now carries that branch, gated on the rename result
the same way. This is the failure mode the guide's "reports the same failures"
claim invites -- the failures were ported carefully and the confirmation was
not -- and it is only visible by running both, which is worth doing whenever
one of them changes.

Two volume-check results are invalidated outright. The `EXCL_OK` was not
evidence of anything: the test was `set -C`, which busybox ash answers from a
`stat` without issuing a create, so it returned `EXCL_OK` whatever the share
would have done. It is now `mkdir`, measured under `strace` in `alpine:3.22` to
issue `mkdirat` and take `EEXIST` from the filesystem rather than from the
shell. And the mismatching-token state now leaves the marker where it is instead
of removing it, matching the PowerShell copy, so what that state does after
reporting has changed.

That last change costs the old self-healing behaviour: a marker left by an
aborted earlier run used to be deleted, so the next run saw `MARKER_MISSING`.
It now persists, and every later run reports the mismatch instead. Both scripts
say so in that message and tell the operator to delete the file and re-run to
distinguish a stale marker from a live one. Gating the removal on age would
restore self-healing without touching a concurrent operator's marker; it was not
done, because it adds a staleness heuristic to the one check whose whole job is
to be unambiguous.

Still unverified: the Windows-containers branch, which needs Docker Desktop
switched to Windows containers to reach; the localised-Windows behaviour
discussed under `net use` and `fsutil` below; and DFS, which the PowerShell
notes explain at length and which nothing here changes.

## What cmd does to a password, measured

These were established by driving `docker volume create` from a batch file with
each password in turn and reading the value back with `docker volume inspect`.
They are the reason the script is shaped the way it is, and none of them is
safe to reason about instead of measuring.

With delayed expansion **disabled** and the mount option passed as one quoted
argument, every one of these round-trips intact: `!`, `&`, `|`, `>`, `%`, `^`,
`;`, `(`, `)`, `~`, a backtick, `=`, `$`, a backslash, and a space.

Two characters do not:

- **A double quote breaks the argument.** It ends the quoted option early,
  Docker reads the remainder as separate words, and creates an *anonymous*
  volume -- a stray with a hex name -- instead of the one asked for. The run
  then fails looking for a volume that was never created. The script refuses a
  password containing a double quote for this reason, alongside the comma the
  PowerShell script already refused.
- **An exclamation mark disappears under delayed expansion.** With
  `enabledelayedexpansion`, `Pa!ss` reaches Docker as `Pass`. Nothing is
  printed and nothing fails; the mount is simply attempted with the wrong
  password and reports as a logon failure. This is why delayed expansion is
  enabled only where a drive letter is read or something is printed, which
  leaves a folder's `&` or `%` as it is, and never where a password is used.

A third result decided where the password is inspected. **Expanding a variable
holding `&`, `|` or `>` into any parsed line breaks the batch file**: `if not
"%PW%"=="%PW: =%"` aborts with `& was unexpected at this time` rather than
reporting anything. `cmd` re-parses whatever an expansion produces, so `cmd`
cannot examine a password at all. That is what `cmd_alcove-credcheck.sh` is
for: the value reaches the container through the environment, which is never
re-parsed, and the shell inspects it there.

The same reasoning covers how the password reaches the checks. `set /p` stores
what is typed literally -- it is only expansion that is dangerous -- so the
script reads it straight into `SMB_PASS` and passes it with `docker run --env
SMB_PASS`, naming the variable without a value. It is never on a command line
until the volume is created, which matches what the PowerShell script does.

One consequence for anyone scripting a test: **a `%` in a batch file literal is
eaten**. `set "SMB_PASS=Pa!ss&w%rd^1"` stores `Pa!ss&wrd^1`, which presents as
a wrong password. It has to be written `%%` in a file, or read at run time.
This bit the first verification harness written for this script.

**At the command line the rule is different, and the difference matters to the
guide.** Typed at a prompt rather than read from a batch file, a lone `%` is
passed through untouched, and so is a pair naming a variable that does not
exist: `one%two` and `pa%NOSUCHVAR%ss` both reach Docker intact, measured by
creating a volume and reading the stored options back. Only a pair around the
name of a real environment variable expands, and that one is silent --
`pa%USERNAME%ss` was stored as the account name with `pa` and `ss` around it.
This is why "Doing it by hand" now warns about two `%`, not one: the earlier
wording sent anyone with an ordinary `%` in their password away from a route
that works. The script is immune either way, since `set /p` never parses what
it reads and the single expansion at volume-create time is not rescanned --
confirmed by a full run authenticating with `pa%USERNAME%ss` and storing it
verbatim.

## Hazards in cmd that this script had to be shaped around

Each of these was a real defect in this script before it was a note here.

**A batch file must have CRLF line endings.** With LF alone, `cmd` stops at the
first `goto` with `The system cannot find the batch label specified`. This is
the mirror image of the fault the PowerShell pass found, where `sh` choked on
carriage returns. Both now hold: `.gitattributes` marks the `.cmd` file `-text`
so it is stored and served with CRLF -- which matters because the runbook tells
operators to download the raw file, and a raw download serves the stored blob,
not a converted checkout -- and the shell scripts are stored LF and are also
fed through `tr -d '\r'` at run time, so a copy that picks up CRLF some other
way still runs.

**A redirection character in printed text redirects.** Text containing `>` or
`<` survives being passed to a subroutine as a quoted argument, but the `echo`
that prints it there re-parses the line: the text vanishes into a file and the
run ends with `'1' is not recognized as an internal or external command`. A
caret escape written inside the quoted argument does not help, because the
escape is consumed before the echo sees it. Two lines of guidance text hit this
and were reworded; the one place that genuinely needs to print a redirection
does so with a direct `echo(` at the top level, where the escape is read.

**`echo` with an empty argument prints `ECHO is off.`** Every blank line in the
guidance came out that way. All the printing subroutines now open with `echo(`.

**A doubled quote inside a quoted argument stays doubled.** `%~1` strips only
the outer pair, so `""Synced folders""` printed as-is. The prose uses single
quotes for quoted phrases now.

**`call` parses its arguments a second time.** A `%` in one is dropped or
expanded and a `^` in quotes is doubled, so a folder named `100% done` does not
survive being an argument to a subroutine. An engine command is therefore set in
`WORDS` before `call :engine`, and `:value` takes the name of the variable to
print.

**A substring of an undefined variable can end the script.** `cmd` expands a
whole line before it runs any of it. Where `NAME` is not defined, `%NAME:~2%`
does not become empty: `cmd` drops `%NAME:`, leaves `~2`, and pairs the next `%`
with whatever follows. A line such as `if defined NAME if "%NAME:~2%"=="" ...`
then does not parse, and the script ends with exit 255 and only `cmd`'s own
message on standard error. The `if defined` is on the same line, so it is too
late. A `goto` past the line is what protects it. In CI this ended the runs with
one folder, and the runs with no subfolder. The same goes for `%NAME:a=b%`.

**A double quote in an answer unbalances the line that reads it.** `"%ANSWER%"`
with a `"` in it can hide the `==` inside quotes, which ends the script the same
way. The folder, yes-or-no, username, and domain answers have theirs removed as
soon as they are read. The password keeps its own, and is refused for it.

**`%errorlevel%` on an `&`-joined line reads 0.** It expands when the line is
parsed, before the command has run. In a batch file with one command per line
it is correct -- measured at 2 and 0 against a failing and a succeeding
container. Nothing in the script joins commands with `&` except flag
assignments, which set no exit code.

**`for /f` reads a file in the window's code page.** Docker writes UTF-8, so
under code page 437 a volume made for a folder with accented letters was
reported as made for another share. `:look_up_volume` sets code page 65001 with
`chcp` for the one read and puts the window's own back. The number comes from
the text after the colon in `chcp`'s answer, whose words are translated. Where
that is not a number the page is left alone, and a folder with accented letters
is misread. Docker's other output is printed in the window's code page, so an
accented name in it can still display wrongly.
Each `chcp` call takes `<nul`: sharing the script's standard input is the likely
cause of an answer redirected into the script being lost after this lookup.

## Two lookups that have no PowerShell equivalent here

`Resolve-MappedDrive` in the PowerShell script has three independent methods
and falls back between them. `cmd` has one: `net use H:`, whose output looks
like

```text
Local name        H:
Remote name       \\127.0.0.1@8080\Exchange
Resource type     Disk
```

The script finds the UNC by looking for the token beginning `\\`, not by
matching the words `Remote name`, which are translated on a localised Windows.
It was verified against a real drive mapping, served over WebDAV -- Windows
holds port 445 for its own file sharing, so a container cannot serve SMB to the
host, which is the same obstacle the PowerShell notes record. SMB-specific
mapping behaviour is therefore still untested, as it is there.

`Get-DriveKind` becomes `fsutil fsinfo drivetype`, which works without
elevation and returns `Fixed Drive`, `Remote/Network Drive` or `No such Root
Directory` for the three cases the script distinguishes. Its exit code is 0 in
all three, so the string has to be read -- and that string is localised. On a
non-English Windows the script will fall through to its last message, which
tells the operator the drive is not there. That is wrong but not harmful, and
fixing it properly means a lookup that does not exist in `cmd`.

## Decisions worth not relitigating

**The probe is the image's, not a copy.** This script once carried its own port
of the container checks, `cmd_alcove-probe.sh`, and a volume check beside it.
The PowerShell notes record that a second, hand-maintained copy of the container
diagnostic drifted once -- it read `SMB_VERS` where the script exported
`SMB_DIALECT` -- and the port drifted the same way: it was cut before the
probe's fixes landed, so it shipped a copy that read an empty status scrape as
success, swept a name it never created, and printed the server's share list into
output the guide asks operators to send onward. Both copies were removed when
the checks moved into the image as `alcove doctor`, which both Windows scripts
run. Do not reintroduce a copy.

**The password is visible as it is typed.** `cmd` has no equivalent of
`Read-Host -AsSecureString`, and `set /p` echoes. No reliable way to suppress
the echo in plain `cmd` was found that does not depend on something else being
installed. The script warns before prompting and suggests `cls` afterwards.
Given the operator is the machine's own user, this is a warn-and-guide case
rather than a reason to refuse.

**The engine is chosen once, as the PowerShell setup script chooses it.**
docker first, podman second, each counting only when it answers the same
version question that script asks it; every later call and every printed
command line goes through `%ENGINE%`, and messages name `%ENGINE_LABEL%`.
`where` takes the place of `Get-Command` to tell an engine that is not installed
from one that does not answer, which is what picks the screen a run with
neither ends on. The two engines are reached without `call`, so each must be a
program: a `docker.cmd` or `podman.cmd` on the PATH would take over the run
and never return to it. `cmd_Setup-AlcoveFileDrop.Tests.ps1` drives the choice
against compiled stand-ins in the CI test job. Against Podman 6.1.4, the 3
November 2026 pass (`windows-network-filedrop.md`) ran it as far as the engine
choice: with the Podman machine running it printed "Podman is running." both
with docker off the PATH and with Docker Desktop stopped, where docker did not
answer; with the machine stopped it printed "Podman is installed but is not
answering." and exited 1. No container ran under Podman on that pass.

**The password is not masked out of Docker's error text; the line is dropped.**
The PowerShell script does a string substitution to mask it. `cmd` cannot
substitute inside a variable that may itself hold the characters `cmd` parses,
which is the whole difficulty above. So `:show_safely` prints every line of
Docker's output except those containing `password=`, and says that a line was
withheld. It loses some diagnostic detail in exchange for not printing the
password.

## If you pick this up

Everything needed to re-run the verification is a Samba container on the Docker
bridge and, for the drive-letter half, Apache with `mod_dav` published on any
port with `net use H: \\127.0.0.1@8080\Exchange`. The PowerShell notes describe
both rigs in more detail, including the `force user` trap that makes every
write return `ACCESS_DENIED` and reads exactly like a genuine permissions
finding.

Driving this script unattended is easier than driving the PowerShell one: it
needs no `Read-Host` shim. `set /p` reads standard input, so the answers can be
supplied from a file, one line per prompt, redirected into the script. With
`-Server`, `-Share`, `-Username` and `-Domain` given on the command line the
only line needed is the password.
