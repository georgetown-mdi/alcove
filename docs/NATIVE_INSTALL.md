---
title: "Installing Alcove on Windows Without a Container"
---

# Installing Alcove on Windows without a container

This page installs the `alcove` command and the console on a Windows computer that has no container engine.
The container image is the recommended default: if you can run it, follow [Install and run](../site/guides/cli-install.md) instead.

Intended readers are data analysts and IT staff.
The commands themselves are in [CLI.md](CLI.md), and the console's screens are in [CONSOLE.md](CONSOLE.md).

## What is available today

No release includes the Windows installer yet.
Until one does, use the container image, or the [web app](WEB_APP.md), which needs no install.

- **It is a preview.** The installer is not signed, so Windows will warn you when you install it.
- **It is for x64 computers**, those with an Intel or AMD processor.
- **It is tested on GitHub's Windows machines**, with command line exchanges over SFTP, a shared folder on the same machine, and WebRTC, an exchange between the console and the command line, an install by an account that is not an administrator, and an upgrade over an earlier version.
- **Not tested yet:** a Windows desktop, Windows on ARM, and an exchange through a network folder.

## What you give up

The project does not audit this install, because it does not have the resources to do more.
A security team that wants to harden Alcove should start from the container image ([DEPLOYMENT.md](DEPLOYMENT.md#docker-deployment)).

| | Container image | This install |
| --- | --- | --- |
| Files Alcove can reach | The folders you mount | Every file your Windows account can reach |
| Network | [Can be cut off or limited](DEPLOYMENT.md#restricting-the-containers-outbound-network-access) | Whatever your computer allows |
| Alcove's program files | The running program cannot change them | Your account can change them, unless Alcove is installed [for every user](#for-every-user) |
| FIPS | The `-fips` image embeds a [validated module](COMPLIANCE.md#fips-140) | No validated module |
| The matching engine's compiled code | [Compared with a rebuild from source](spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon) | Not compared; its build provenance is checked |

**Run the console only on a computer that you alone use.**
It does not ask who is connecting.
On a shared Remote Desktop or virtual-desktop host, other signed-in users can reach your console while it runs, and your files through it.
There, use the command line.

## Install

### For your account

1. Get `alcove-windows-x64.msi` ([What is available today](#what-is-available-today)).
2. Double-click it, or run this in PowerShell from the folder that holds it:

   ```powershell
   msiexec /i alcove-windows-x64.msi
   ```

3. Open a new PowerShell window. One that was already open does not find `alcove`.
4. Run `alcove --version`. It prints the version.

This installs Alcove in `%LOCALAPPDATA%\Programs\Alcove`, puts `alcove` on your `PATH`, and adds **Alcove console** to the Start menu.

### For every user

In a PowerShell window opened as administrator, run:

```powershell
msiexec /i alcove-windows-x64.msi ALLUSERS=1
```

This installs Alcove in `%ProgramFiles%\Alcove`.

To install with no window, as a deployment tool does, add `/qn` to either command.

## Start the console

1. Open **Alcove console** from the Start menu. Your browser opens at the console.
2. Keep the console's own window open while you work.
3. To stop the console, press Ctrl+C in that window.

The first start works in a folder named `Alcove` in your home folder.
To use another folder, choose **Change folder** on the console's start page.
More: [Running it without a container](CONSOLE.md#running-it-without-a-container).

## Use the command line

1. Make a folder for each partner, and put your input file in it.
2. Open PowerShell in that folder.
3. Type each command as the guides write it, starting with `alcove`. Leave out any `docker run` part:

   ```powershell
   alcove exchange input.csv ./
   ```

In PowerShell, put quotes around a file name that starts with `@`, as in `"@invitation.txt"`.
Where a guide saves an invitation with `>`, use `| Set-Content -Encoding ascii invitation.txt` instead: Windows PowerShell's `>` writes a file that `alcove accept` refuses.

In `alcove.yaml`, write the real path of a shared folder, not a container path such as `/rendezvous`.

To set up a first exchange, follow [Your first recurring exchange](CLI.md#your-first-recurring-exchange).

## Where your files are

| What | Where |
| --- | --- |
| Configuration, shared secret (`.alcove.key`), input, and results | Your working folder, one for each partner |
| Your signing key, if you sign receipts | `%LOCALAPPDATA%\alcove`, one key for your Windows account |
| An SFTP password or key pasted into the console | `%LOCALAPPDATA%\alcove\sftp-credentials` |

- **Keep the working folder on your own drive.** Do not use a folder that syncs, such as OneDrive, or one your partner can read.
- **The signing key's place differs from the container's**, where it is the folder mounted at `/run/signing` or, with none, the working folder. A key already in your working folder, `.alcove-signing-identity.json`, is used there while `%LOCALAPPDATA%\alcove` has none.

## Run it on a schedule

1. Run the exchange once by hand.
2. Create the task with the command in [Windows Task Scheduler](CLI.md#windows-task-scheduler). The commands the console shows for a Windows schedule run the container image, so do not use them here.
3. Have the task run as the Windows account that set up the exchange. Your keys are readable by that account only.

## Check a network shared folder

Before a first exchange through a network folder, run this with the folder's own path:

```powershell
alcove doctor mount "\\server\share\folder"
```

`alcove doctor probe` needs a program that only the container image includes, so it does not finish here.
What the checks mean: [Checking a network shared folder](CLI.md#checking-a-network-shared-folder).

### When the file server cannot be reached

`alcove doctor probe` cannot resolve the server's name, or cannot reach the server on port 445.

1. Open the folder in File Explorer by its network path, such as `\\server\share\folder`.
2. If it opens, run `alcove doctor mount` on that path, as above.
3. If it does not open, check the server's name, and connect to your agency's VPN if the server needs it.
4. If it still does not open, ask your IT department whether this computer may reach the server on TCP port 445.

## Update or remove Alcove

- **Update:** install the newer version the same way, for your account or for every user, as before. Alcove does not update itself.
- **Remove:** uninstall Alcove from Windows' list of installed apps.

Removing Alcove leaves your working folders and `%LOCALAPPDATA%\alcove`.
Keep that folder if you will sign receipts again: a new signing key has a new fingerprint, which your partners must check and trust.
Its `sftp-credentials` folder can hold an SFTP password or key you pasted into the console, and uninstalling does not delete it.
If you will not run an exchange whose `alcove.yaml` names a file there again, delete `%LOCALAPPDATA%\alcove\sftp-credentials`.

## See also

- [CLI.md](CLI.md) - every command, scheduling, recovery, and exit codes
- [CONSOLE.md](CONSOLE.md) - the console's screens and settings
- [DEPLOYMENT.md](DEPLOYMENT.md) - the container image, and the network links each kind of exchange opens
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md#single-party-console-trust-boundary) - who can reach the console, and what it trusts
