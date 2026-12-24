# Using a network file drop with Alcove on Windows

Your file-drop folder lives on a network location - you open it in File
Explorer as a mapped drive (`Z:\Exchange`) or a network path
(`\\fileserver\exchange`). Pointing Docker at it does not work:

```text
docker: Error response from daemon: invalid mount config for type "bind":
bind source path does not exist
```

This is not a typo or a permissions problem. Docker does its work inside a small
Linux virtual machine it keeps hidden on your PC, and two things follow from
that:

- **It cannot see your drive letters or network paths.** Those belong to
  Windows, not to it. Docker Desktop's file-sharing settings do not help either;
  that list is only for local drives.
- **Your file server treats it as a different computer.** It cannot borrow the
  Windows sign-in that gets you into the folder, so you have to give it a
  username and password to sign in with.

The fix is to let Docker open the network folder itself and keep that connection
saved under a name. Docker calls that a **volume**. The setup script checks the
folder, creates the volume, and prints the commands for you to run. It does not
start Alcove. Run it once, before your first exchange; it takes about ten
minutes.

## Or let the launcher do all of it

If what you want is the Alcove console open in your browser, one script does
everything on this page and then starts it: it asks for the folders, works out
the server behind a network one, runs the same checks, makes the volume, and
opens `http://127.0.0.1:3000`.

Download it from an [Alcove release](https://github.com/georgetown-mdi/alcove/releases):
`Start-Alcove.ps1` on Windows, with `Setup-AlcoveFileDrop.ps1` from the same
release beside it, or `start-alcove.sh` on macOS or Linux, which you run with
`bash start-alcove.sh`. A copy taken from anywhere else refuses to run, because
only a release copy names the exact Alcove image it will run.

`start-alcove.sh` mounts each folder by the path you gave it, without following
a link. On macOS, Docker Desktop and a Podman machine reach a linked folder
whose target is inside a folder they share with the container, and refuse one
whose target is outside; when the folder check cannot start its container, the
launcher names the linked-to folder, which you share with the engine or give
instead.

`Start-Alcove.ps1` takes one folder shared with your partner, or the pair some
partners name - one they write into for you to read, and one you write into
for them. Keep a pair side by side inside one exchange folder: two folders on
one share are reached through a single connection to the folder that holds
both, so folders further apart leave it reaching everything between them.

Once an exchange works in the console, the same launcher can run it again
without the console: `Start-Alcove.ps1 -Exchange input.csv`, or
`bash start-alcove.sh --exchange input.csv`, with the same folder options you
started the console with. It checks the folders, runs the exchange once on that
file from your input folder (or your working folder if you gave none), and exits
with the exchange's code. The console's scheduled-run panel shows the line,
and a cron or Task Scheduler entry for it.

A run with `-Exchange` asks nothing, so a scheduled task can run it. A folder on
a network share is reached through the volume the console made when it started,
with the username and password you gave then, and the share is not confirmed
again. If that password changes or the volume is removed, the run stops and
says so: start the console once to set the share up again. A mapped drive such
as `Z:` has to be connected when the task runs; start the console with the
folder's network path (`\\server\share\folder`) instead to avoid that.

Each exchange gets a volume of its own, named after its working folder: a
working folder of `C:\alcove\partner-b` gives the volume
`alcove-c-alcove-partner-b-4e19d7e7`, where the last eight characters are
worked out from the folder's full path to tell folders apart. Give
`-VolumeName` when you start the console to choose the name yourself. An
exchange already set up with the volume `alcove-sync` for its share keeps that
name, so a task you scheduled for it keeps working. The console's scheduled-run
panel names the volume, and its lines pass it with `-VolumeName`.

The rest of this page is the setup script on its own, which makes the volume,
prints the commands, and stops there. That is what you want if you would rather
start Alcove yourself, or if the launcher will not run here.

## What you need

- **Docker Desktop or Podman, running.** With Docker Desktop, the whale icon
  should be still, not animating. The scripts use Podman when Docker is not
  installed or not running.
- **The file-drop folder path.** Click once in the File Explorer address bar and
  it turns into text you can copy.
- **The username and password the file server accepts for that folder.** Often
  your usual Windows sign-in, but not always, as some servers want a separate
  account for the share. If you can create a new account just for the project,
  [choosing an account](passwords.md) is five minutes well spent first - it is
  the one choice here that is awkward to undo.

## Which version to run

Try the **PowerShell script** first, listed below. If it refuses to run use the
Command Prompt one instead and stay with it from then on. They catch the same
failures, in slightly different words: the PowerShell one runs the checks that
ship inside the Alcove image, and the Command Prompt one carries its own copy of
them. Only the PowerShell one shows each command it runs, asks before it
downloads or changes anything, takes two folders in one run, and prints a
command for a scheduled run. The first command the Command Prompt one prints runs
a quick exchange, which has no shared secret: use the commands in
[Running the exchange](by-hand.md#running-the-exchange) in its place.

Where the two need different commands, this guide gives both, PowerShell first.
A single block means the command is the same in either.

Rather not run a downloaded script at all? Step through
[**setting it up by hand**](by-hand.md) instead. It is the same checks in the
same order, one command at a time with an explanation of each, and it ends in
the same place. Allow half an hour.

## Get it and run it

Open the Start menu, type `PowerShell`, or `cmd` for the Command Prompt version,
and press Enter. Do not choose **Run as administrator**: an elevated window
cannot see the drive letters you mapped as yourself.

First, make a folder for the script and download it there - its own folder
rather than loose among everything else in your user folder, so that it is easy
to find again and easy to delete when you are finished.

**PowerShell:**

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\alcove" | Out-Null
cd "$env:USERPROFILE\alcove"
Invoke-WebRequest -UseBasicParsing `
  -Uri 'https://github.com/georgetown-mdi/alcove/releases/download/v0.9.0-beta.2/Setup-AlcoveFileDrop.ps1' `
  -OutFile .\Setup-AlcoveFileDrop.ps1
```

**Command Prompt** - two files rather than one, and **both have to be in the
same folder**, which is what the folder is for: the script feeds the other one
to Docker.

```text
mkdir "%USERPROFILE%\alcove" 2>nul
cd /d "%USERPROFILE%\alcove"
set BASE=https://github.com/georgetown-mdi/alcove/releases/download/v0.9.0-beta.2
curl -fL -o cmd_Setup-AlcoveFileDrop.cmd %BASE%/cmd_Setup-AlcoveFileDrop.cmd
curl -fL -o cmd_alcove-credcheck.sh %BASE%/cmd_alcove-credcheck.sh
```

Use the command rather than saving from a browser, which saves it in a form
Windows will not run. Nothing appears on screen when the download works - that
is success, and the files land in `C:\Users\<you>\alcove`.

If a download fails with a 404 (Not Found) error, that release is still being
published. Try again shortly, or take the scripts from the previous release on
the [releases page](https://github.com/georgetown-mdi/alcove/releases).

These commands download the scripts from the Alcove 0.9.0-beta.2 release, and
the scripts run that release's Alcove image. A copy taken from anywhere else,
such as the repository's own folder, refuses to run. For a newer Alcove,
download the scripts again from the newer release on the
[releases page](https://github.com/georgetown-mdi/alcove/releases).

Then run it. The first line is only needed if you have opened a new window
since:

**PowerShell:**

```powershell
cd "$env:USERPROFILE\alcove"
powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1
```

**Command Prompt:**

```text
cd /d "%USERPROFILE%\alcove"
cmd_Setup-AlcoveFileDrop.cmd
```

It asks you for three things, in this order:

1. **The file-drop folder**, exactly as you see it in Explorer. If you and your
   partner agreed on two folders, give the PowerShell script the one your partner
   writes into first, and then the one you write into. Press Enter at the second
   question if there is one folder for both of you.
2. **Whether the server, share and folder it worked out are right.** The
   **share** is the first name after the server - in
   `\\fileserver\exchange\dropbox` it is `exchange`. If you are not sure, answer
   `Y`; a later check catches a wrong answer.
3. **A username, a domain, and a password.** If you sign in to Windows as
   something like `AGENCY\yourname`, the domain is the `AGENCY` part; if you
   just type a username, leave it blank. In PowerShell nothing appears on screen
   as you type the password, which is normal; Command Prompt cannot hide typing,
   so there it shows as you enter it.

The PowerShell script shows each command it runs on a line that starts with `>`,
with the password hidden. It stops to ask before three things, and does none of
them if you answer `n`:

- **Downloading the Alcove image**, when this PC does not have it.
- **Writing to the shared folder.** The checks write small test files and remove
  them.
- **Replacing a volume** this PC has already. If it is for the same folder,
  answer `n` to keep it as it is, or `y` if the username or password has changed.

A good run ends with a heading reading **Ready to run an exchange**, followed by
the commands to copy. Anything in red before that is a failure, and the script
says underneath what to do about it.

## When it finishes

The PowerShell script prints three steps, with your folders and volume filled
in:

1. **Make two folders on this PC**: `input`, for your input file, saved as
   `input.csv`, and `work`, for the results. They must be on this PC, not the
   file drop or another network path.
2. **Start the console.** Run the command, open `http://127.0.0.1:3000`, and
   create an invitation or accept your partner's. Only this PC can open that
   address, and your input folder is mounted read-only.
3. **Run a later exchange without the console.** This command asks nothing, so a
   scheduled task can run it, and it has no network: it reaches only the folders
   it names.

**Use an invitation, not a quick exchange.** An invitation gives you and your
partner a shared secret. A quick exchange has none, so anyone who can write to
the shared folder, such as whoever runs the file server, could take your
partner's place and learn which of your records match. Send the invitation by
encrypted email or read it out by phone, never through the shared folder.

**If your network inspects HTTPS,** run the script with `-CaFile` and the path of
your organization's root certificate file (PEM form). The console command then
mounts that file and names it in `NODE_EXTRA_CA_CERTS`. It is for connections the
console makes; the download of the image is a
[different setting](troubleshooting.md#the-image-download-fails-with-a-certificate-error).

## The volume's name

The PowerShell script gives each shared folder a volume of its own. The name
comes from the server, share and folder, so a second run finds the same one:
`\\fs-04.agency.gov\exchange\dropbox` gives
`alcove-fs-04.agency.gov-exchange-dropbox-43607301`. A volume named `alcove-sync`
that is already on this PC for the same folder is used as it is. Two folders on
one share take one volume, of the folder that holds both, so keep the pair side
by side in a folder of its own. That volume's name comes from the two folders,
not from the one that holds both, so another pair in the same place gets another
name, unless an `alcove-sync` volume for that folder is already on this PC,
which both pairs then use.

For a folder on a share, the folders under `%USERPROFILE%\alcove` for your input
and results have the volume's name. With two folders and no `-VolumeName`, they
are named from both, also when the volume is `alcove-sync`.

The Command Prompt script always uses the name `alcove-sync`, and replaces that
volume without asking. To choose the name yourself in either script, add
`-VolumeName`:

```powershell
powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1 -VolumeName alcove-partner-b
```

```text
cmd_Setup-AlcoveFileDrop.cmd -VolumeName alcove-partner-b
```

## When you are done with this partner

Remove the exchange's volume. Each script prints this command with your volume
name in it when it finishes, and the launcher prints it when the console stops.
It is the same in either shell:

```text
docker volume rm alcove-fs-04.agency.gov-exchange-dropbox-43607301
```

That does not end the exposure of the password you gave it. Having that password
changed, or the account switched off, is what does -
[choosing an account, and where its password ends up](passwords.md) says why.

## If something goes wrong

The script says what failed, what it means, and what to do about it. Follow that
first. [**Troubleshooting**](troubleshooting.md) is the longer version, with a
section for each failure, and it covers how to send the whole run to whoever is
helping you.

The launcher and the setup script both download the Alcove image the first time
they run: the image of the release they came from, from Docker Hub, or from
ghcr.io if Docker Hub cannot be reached. The PowerShell setup script asks before
it downloads. If that download stops with a
certificate error or a refusal, see
[the image download fails with a certificate error](troubleshooting.md#the-image-download-fails-with-a-certificate-error).

> **How far this has been tested.** Both versions have been run start to finish
> on Windows 11 against a real file server. The checks the Command Prompt one
> runs inside Docker were verified against that server. The PowerShell one runs
> the checks that ship inside the Alcove image, which are verified against a
> real file server on every change to them, but it has not itself been run start
> to finish in that form. Neither version has ever met a real DFS namespace, which
> is why the script asks you to confirm the server it worked out rather than
> trusting it. Corrections from a real environment are welcome, and are worth
> more here than anywhere else in this repository.
