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

## What you need

- **Docker Desktop or Podman, running.** With Docker Desktop, the whale icon
  should be still, not animating. The scripts use Podman when Docker is not
  installed or not running. With Podman,
  [switch its machine to rootful](#if-you-use-podman) first.
- **The file-drop folder path.** Click once in the File Explorer address bar and
  it turns into text you can copy.
- **The username and password the file server accepts for that folder.** Often
  your usual Windows sign-in, but not always, as some servers want a separate
  account for the share. If you can create a new account just for the project,
  [choosing an account](passwords.md) is five minutes well spent first - it is
  the one choice here that is awkward to undo.

## If you use Podman

A rootless Podman machine, which is the default, cannot mount a network share.
Podman stops with exit 126 and `mount error(1): Operation not permitted`.
Switch the machine to rootful before you run the script:

```text
podman machine stop
podman machine set --rootful
podman machine start
```

Stopping the machine stops every container in it. A rootful machine keeps its
own images and volumes, so the script may download the image again.

With Podman 6.1.4 on Windows 11 and a rootful machine, the PowerShell script
made its volume, and the console command and the later exchange command it
printed each completed an exchange over a share. The Command Prompt script has
not been run with Podman.

## Which version to run

Try the **PowerShell script** first, listed below. If it refuses to run use the
Command Prompt one instead. They do the same job: they ask the same questions,
run the same checks from inside the Alcove image, and make the same volume, so
you can change from one to the other. Three things differ in Command Prompt: it
shows your password as you type it, it cannot take a password with a double quote
in it, and it changes a folder name that has a variable's name between two
percent signs, such as `%TEMP%`, when you paste a command.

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
  -Uri 'https://github.com/georgetown-mdi/alcove/releases/download/v0.9.0-beta.3/Setup-AlcoveFileDrop.ps1' `
  -OutFile .\Setup-AlcoveFileDrop.ps1
```

**Command Prompt** - two files rather than one, and **both have to be in the
same folder**, which is what the folder is for: the script feeds the other one
to Docker.

```text
mkdir "%USERPROFILE%\alcove" 2>nul
cd /d "%USERPROFILE%\alcove"
set BASE=https://github.com/georgetown-mdi/alcove/releases/download/v0.9.0-beta.3
curl -fL -o cmd_Setup-AlcoveFileDrop.cmd %BASE%/cmd_Setup-AlcoveFileDrop.cmd
curl -fL -o cmd_alcove-credcheck.sh %BASE%/cmd_alcove-credcheck.sh
```

Use the command rather than saving from a browser, which saves it in a form
Windows will not run. Nothing appears on screen when the download works - that
is success, and the files land in `C:\Users\<you>\alcove`.

If a download fails with a 404 (Not Found) error, that release is still being
published. Try again shortly, or take the scripts from the previous release on
the [releases page](https://github.com/georgetown-mdi/alcove/releases).

These commands download the scripts from the Alcove 0.9.0-beta.3 release, and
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
   partner agreed on two folders, give the one your partner writes into first,
   and then the one you write into. Press Enter at the second question if there
   is one folder for both of you.
2. **Whether the server, share and folder it worked out are right.** The
   **share** is the first name after the server - in
   `\\fileserver\exchange\dropbox` it is `exchange`. If you are not sure, answer
   `Y`; a later check catches a wrong answer.
3. **A username, a domain, and a password.** If you sign in to Windows as
   something like `AGENCY\yourname`, the domain is the `AGENCY` part; if you
   just type a username, leave it blank. In PowerShell nothing appears on screen
   as you type the password, which is normal; Command Prompt cannot hide typing,
   so there it shows as you enter it.

The script shows each Docker or Podman command it runs on a line that starts with
`>`, with the password hidden. It stops to ask before three things, and does none of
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

The script prints three steps, with your folders and volume filled in:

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
encrypted email or another channel you trust, never through the shared folder.

**If your network inspects HTTPS,** run the script with `-CaFile` and the path of
your organization's root certificate file (PEM form). The console command then
mounts that file and names it in `NODE_EXTRA_CA_CERTS`. It is for connections the
console makes; the download of the image is a
[different setting](troubleshooting.md#the-image-download-fails-with-a-certificate-error).

## The volume's name

The setup script gives each shared folder a volume of its own. The name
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

To choose the name yourself, add `-VolumeName`:

```powershell
powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1 -VolumeName alcove-partner-b
```

```text
cmd_Setup-AlcoveFileDrop.cmd -VolumeName alcove-partner-b
```

## When you are done with this partner

Remove the exchange's volume. Each script prints this command with your volume
name in it when it finishes. It is the same in either shell:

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

The setup script downloads the Alcove image the first time it runs: the image of
the release it came from, from Docker Hub, or from ghcr.io if Docker Hub cannot
be reached. It asks before it downloads. If that download stops with a certificate error or a refusal, see
[the image download fails with a certificate error](troubleshooting.md#the-image-download-fails-with-a-certificate-error).

> **How far this has been tested.** Both versions have been run on Windows 11
> with Docker Desktop against a real file server: each made its volume, and the
> console and exchange commands it printed completed exchanges. In the latest of
> those runs, in December 2026, a program answered the scripts' questions in
> place of a person. The checks they run ship inside the Alcove image and are
> verified against a real file server on every change to them. Neither version
> has ever met a real DFS namespace, which is why the script asks you to confirm
> the server it worked out rather than trusting it. Corrections from a real
> environment are welcome, and are worth more here than anywhere else in this
> repository.
