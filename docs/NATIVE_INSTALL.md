---
title: "Installing Alcove on Windows Without a Container"
---

# Installing Alcove on Windows without a container

This page installs the `alcove` command and the console on a Windows computer that has no container engine.
The container image is the recommended default: if you can run it, follow [Install and run](../site/guides/cli-install.md) instead.

Intended readers are data analysts and IT staff.
The commands themselves are in [CLI.md](CLI.md), and the console's screens are in [CONSOLE.md](CONSOLE.md).

## What is available today

A release's notes, on the [releases page](https://github.com/georgetown-mdi/alcove/releases), say whether it has the Windows installer.
The first release with it is 0.9.0-beta.3.
If the release you want has none, use the container image, or the [web app](WEB_APP.md), which needs no install.

- **It is a preview.** The installer is not signed, so Windows stops it until you choose to run it ([For your account](#for-your-account)).
- **It is for x64 computers**, those with an Intel or AMD processor.
- **It is tested on GitHub's Windows machines**, with command line exchanges over SFTP, a shared folder on the same machine, and WebRTC, an exchange between the console and the command line, an install by an account that is not an administrator, and an upgrade over an earlier version.
- **It is tested on a Windows 11 desktop**, installed for every user, with small test files: command line exchanges through a shared folder on the same computer, by hand and as a scheduled task; through a network folder, by hand and as a scheduled task; and over WebRTC with a partner on another computer, directly and through a relay. Exchanges through the console also completed, including through a network folder. Those through a network folder were started by requests to the console, not from its screens.
- **SFTP to a server on another computer completed**, with a small test file and a test SFTP server on the same local network. It took 1 minute when [checking for files](CLI.md#changing-your-own-settings) every 200 milliseconds, and 16 minutes with the default of every 5 seconds. Check more often only if you control the server. A distant server takes longer, because each linkage key needs many round trips.
- **Not tested yet:** Windows on ARM.

If a firewall limits what this computer can reach, send your network team [Network and firewall requirements](NETWORK_REQUIREMENTS.md).

## What you give up

The project does not audit this install, because it does not have the resources to do more.
A security team that wants to harden Alcove should start from the container image ([RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#docker-deployment)).

| | Container image | This install |
| --- | --- | --- |
| Files Alcove can reach | The folders you mount | Every file your Windows account can reach |
| Network | [Can be cut off or limited](RUNNING_THE_CONTAINER.md#restricting-the-containers-outbound-network-access) | Whatever your computer allows; [firewall rules](#limit-what-alcove-can-reach-with-the-firewall) can limit it to an SFTP server |
| Alcove's program files | The running program cannot change them | Your account can change them, unless Alcove is installed [for every user](#for-every-user) |
| FIPS | The `-fips` image embeds a [validated module](COMPLIANCE_CRYPTOGRAPHY.md#fips-140) | No validated module |
| The matching engine's compiled code | [Compared with a rebuild from source](spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon) | Not compared; its build provenance is checked |

**Run the console only on a computer that you alone use.**
It does not ask who is connecting.
On a shared Remote Desktop or virtual-desktop host, other signed-in users can reach your console while it runs, and your files through it.
There, use the command line.

## Install

### Check the installer

The installer is not signed, so check that the file is the one the project's release built.
With the [GitHub CLI](https://cli.github.com/), signed in to a GitHub account with `gh auth login`, run this in PowerShell from the folder that holds the file, with your release's version in place of `X.Y.Z`:

```powershell
gh attestation verify alcove-windows-x64.msi --repo georgetown-mdi/alcove --signer-workflow georgetown-mdi/alcove/.github/workflows/release.yaml --source-ref refs/tags/vX.Y.Z
```

If it fails, do not install the file.

Without the GitHub CLI, compare the file's SHA-256 with the one in the release's notes.
Capital and small letters count as the same:

```powershell
Get-FileHash alcove-windows-x64.msi
```

What each check shows: [VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md#windows-installer).

`alcove.exe` and the matching engine's file, `node.napi.node`, hold code of Microsoft's, whose terms limit how they are passed on.
If you package Alcove for others or give them the installer, first read the Microsoft entry in `app\NOTICE`, in the folder where Alcove is installed.

### For your account

1. Download `alcove-windows-x64.msi` from the release ([What is available today](#what-is-available-today)) and [check it](#check-the-installer).
2. Double-click it, or run this in PowerShell from the folder that holds it:

   ```powershell
   msiexec /i alcove-windows-x64.msi
   ```

   If Windows shows **Windows protected your PC**, choose **More info**, then **Run anyway**. If your computer does not offer **Run anyway**, ask your IT department.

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

### If matching is slow

When Windows does not load Alcove's fast matching engine, exchanges still complete, but with a slower one.
The output of the exchange then has a line that starts with this and ends with the reason:

```text
Matching will be slower in this run
```

If the reason is `An Application Control policy has blocked this file.`, see [If your computer restricts which programs run](#if-your-computer-restricts-which-programs-run).

### If your computer restricts which programs run

Show this to whoever manages the restriction:

- **AppLocker's default rules** allow `alcove.exe` and `node.exe` when Alcove is installed [for every user](#for-every-user), and refuse them in a user's own folder. They do not cover the matching engine's file, `node.napi.node`.
- **Windows' example App Control policy**, `DefaultWindows`, would block all three files. It was tried in audit mode, which reports and does not block.
- **A policy that blocks only `node.napi.node`** leaves exchanges working, with slower matching. The reason in [that line](#if-matching-is-slow) is then `An Application Control policy has blocked this file.`

## Start the console

1. Open **Alcove console** from the Start menu. Your browser opens at the console.
2. Keep the console's own window open while you work.
3. To stop the console, press Ctrl+C in that window. A console started with no window, as by a script, has nowhere to press it, so start it from the Start menu or a PowerShell window.

The first start works in a folder named `Alcove` in your home folder.
To use another folder, choose **Change folder** on the console's start page.
More: [Running it without a container](CONSOLE.md#running-it-without-a-container).

### Use a shared folder

For an exchange through a shared folder, start the console with that folder set.
Otherwise it uses your working folder as the shared folder, and whoever syncs that folder gets your input, configuration, and results.

1. Stop the console if it is running. A console that is already running does not take the setting.
2. Open PowerShell in your working folder and run this with the shared folder's own path. Use a folder outside your working folder:

   ```powershell
   $env:JOB_RENDEZVOUS_DIR = "C:\Shared\agency-a-agency-b"
   alcove serve
   ```

If your partner writes into one folder and you write into another, set `JOB_RENDEZVOUS_DIR` to the folder your partner writes into, and set `$env:JOB_RENDEZVOUS_OUTBOUND_DIR` to yours before `alcove serve`.

The settings last until you close that PowerShell window, and a console you open from the Start menu does not have them.

### Use an SFTP key or password file

Keep the file in a folder of its own, outside your working folder and any folder you share with your partner.
Alcove writes exchange files and results into the working folder, so a credential there can be shared with them.

1. Make the folder, such as `C:\Secrets`, and put the key or password file in it. A key's passphrase goes in a file of its own.
2. Stop the console if it is running.
3. Open PowerShell in your working folder and run this with that folder's own path:

   ```powershell
   $env:JOB_SECRETS_DIR = "C:\Secrets"
   alcove serve
   ```

4. In the connection form, select **Choose credential file** and pick the file.

The setting lasts until you close that PowerShell window, and a console you open from the Start menu does not have it.
Without the setting, you can type the file's path under **File reference** instead, as in `@C:\Secrets\sftp-password.txt`.
A scheduled run reads the file from the same place, so leave it there.

### If the working folder's drive disconnects

A console that is running does not notice by itself: a start page that is already open keeps the list of files it had.
Choose **Refresh** there, or reload the page, and it shows **Could not read your working folder**.

1. Reconnect the drive, and check that the folder opens in File Explorer.
2. Choose **Refresh**.
3. If the console was started while the drive was away, choose **Change folder**, then **Use this folder**. The folder you used last is already filled in.

If the file server does not answer, the console can take about 40 seconds to start.

## Use the command line

1. Make a folder for each partner, and put your input file in it.
2. Open PowerShell in that folder.
3. Type each command as the guides write it, starting with `alcove`. Leave out any `docker run` part:

   ```powershell
   alcove exchange input.csv ./
   ```

In PowerShell, put quotes around a file name that starts with `@`, as in `"@invitation.txt"`.
Where a guide saves an invitation link with `>`, use `| Set-Content -Encoding ascii link.txt` instead: Windows PowerShell's `>` writes a file that `alcove accept` refuses.

In `alcove.yaml`, write the real path of a shared folder, not a container path such as `/rendezvous`.

The first time you run a WebRTC exchange, Windows Firewall can ask whether to allow **Node.js JavaScript Runtime**, the program that makes Alcove's connections, on public and private networks.
A test exchange with both parties on one computer completed without an answer. What the answer changes for an exchange with another computer was not tested: ask your IT department what to choose.

To set up a first exchange, follow [Invite a partner](../site/guides/cli-invite.md) or [Accept an invitation](../site/guides/cli-accept.md).

## Where your files are

| What | Where |
| --- | --- |
| Configuration, shared secret (`.alcove.key`), input, and results | Your working folder, one for each partner |
| Your signing key, if you sign receipts | `%LOCALAPPDATA%\alcove`, one key for your Windows account |
| An SFTP password or key file of your own | A folder you choose ([Use an SFTP key or password file](#use-an-sftp-key-or-password-file)) |
| An SFTP password or key pasted into the console | `%LOCALAPPDATA%\alcove\sftp-credentials` |

- **Keep the working folder on your own drive.** Do not use a folder that syncs, such as OneDrive, or one your partner can read.
- **The signing key's place differs from the container's**, where it is the folder mounted at `/run/signing` or, with none, the working folder. A key already in your working folder, `.alcove-signing-identity.json`, is used there while `%LOCALAPPDATA%\alcove` has none.

## Run it on a schedule

1. Run the exchange once by hand.
2. Create the task. If you ran the exchange in the console, paste the line its last step, **Run this exchange on a schedule**, shows. It names your working folder already. Otherwise use the command in [Windows Task Scheduler](CLI.md#windows-task-scheduler). If the exchange uses a network folder, `alcove.yaml` must name it by its network path, such as `\\server\share\folder`, not a mapped drive's letter: the task does not have your mapped drives.
3. Have the task run as the Windows account that set up the exchange. Your keys are readable by that account only.
4. That command makes a task that runs only while the account is signed in. To have it run at other times too, open the task's properties in Task Scheduler, choose **Run whether user is logged on or not**, and type the account's password when Windows asks. An account that is not an administrator then also needs [the right to log on as a batch job](#if-the-task-never-starts).
5. At a time agreed with your partner, run the task once in Task Scheduler and check that its **Last Run Time** is the time you ran it and its **Last Run Result** is `0x0`, which is success.

### If the task never starts

If the account was signed out at the scheduled time, check the setting in step 4 above.

Without the right to log on as a batch job, a task with that setting does not start and Windows shows no error.
The task stays **Ready**. Its **Last Run Result** is `0x41303` if it has never run. If it has, the result and the **Last Run Time** are still those of the last run.

An administrator gives the account the right:

1. Open **Local Security Policy** (`secpol.msc`).
2. Go to **Local Policies**, then **User Rights Assignment**.
3. Open **Log on as a batch job** and add the account.

If your agency sets this by group policy, ask your IT department to add the account there.

## Limit what Alcove can reach with the firewall

The firewall rules below were tested with TCP and UDP over IPv4, with a server on the same network.
Windows also refused what Alcove sent over IPv6, but no IPv6 server was available to try.

This step is optional, and needs an administrator.
Three Windows Defender Firewall rules keep Alcove's `node.exe`, the program that makes its connections, from reaching any other address or port than your SFTP server's.
Other programs on the computer are not limited.

A rule that only allows the server limits nothing: Windows allows outbound connections by default.
So these rules block everything else.

In a PowerShell window opened as administrator, put your SFTP server's IPv4 address and port in the first two lines, and run:

```powershell
$server = "203.0.113.24"   # the SFTP server's IPv4 address
$port = 22                 # its port
$node = "$env:ProgramFiles\Alcove\node\node.exe"

function Step-Address([string]$address, [int]$step) {
  $b = [Net.IPAddress]::Parse($address).GetAddressBytes(); [Array]::Reverse($b)
  $b = [BitConverter]::GetBytes([uint32]([BitConverter]::ToUInt32($b, 0) + $step)); [Array]::Reverse($b)
  ([Net.IPAddress]$b).ToString()
}
$others = "0.0.0.0-$(Step-Address $server -1)", "$(Step-Address $server 1)-255.255.255.255", "::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"

New-NetFirewallRule -DisplayName "Alcove: no other address" -Direction Outbound -Program $node -Action Block -RemoteAddress $others
New-NetFirewallRule -DisplayName "Alcove: no other port" -Direction Outbound -Program $node -Action Block -Protocol TCP -RemoteAddress $server -RemotePort "0-$($port - 1)", "$($port + 1)-65535"
New-NetFirewallRule -DisplayName "Alcove: no UDP" -Direction Outbound -Program $node -Action Block -Protocol UDP -RemoteAddress $server
```

The commands are for Alcove installed [for every user](#for-every-user).
If it is installed for your account, set `$node` to the full path of `node\node.exe` in `%LOCALAPPDATA%\Programs\Alcove`.
Write that path out: in an administrator's window, `%LOCALAPPDATA%` can belong to another account.

Then run a test exchange.
To undo the rules, run this as administrator:

```powershell
Remove-NetFirewallRule -DisplayName "Alcove: *"
```

What the rules do not cover:

- **A server whose address can change.** They are for one server with a fixed IPv4 address, not for a server with several addresses or a server name whose address changes.
- **A network folder.** Windows itself talks to the file server, so these rules do not limit it.
- **A WebRTC exchange.** It has to reach other addresses, which these rules block.

They were tried with a command line exchange, an install for every user, one SFTP server, and Windows' default of allowing outbound connections.
For the container image, see [Restricting the container's outbound network access](RUNNING_THE_CONTAINER.md#restricting-the-containers-outbound-network-access).

## Check a network shared folder

Before a first exchange through a network folder, run this with the folder's own path:

```powershell
alcove doctor mount "\\server\share\folder"
```

Run it as the account that will run the exchange.
That account needs its own sign-in to the share: yours does not count for a separate account that runs a scheduled task.
Without one, the check says that the folder `could not be read (unknown error, UNKNOWN)`, even though the folder opens for you in File Explorer.
Ask whoever runs the file server to give the account a sign-in.
Windows errors with other causes show as `UNKNOWN` too, so if the account has a sign-in, check the path, and that this computer can reach the file server.

`alcove doctor probe` needs a program that only the container image includes, so it does not finish here.
What the checks mean: [Checking a network shared folder](CLI.md#checking-a-network-shared-folder).

### When the file server cannot be reached

`alcove doctor probe` cannot resolve the server's name, or cannot reach the server on port 445.

1. Open the folder in File Explorer by its network path, such as `\\server\share\folder`.
2. If it opens, run `alcove doctor mount` on that path, as above.
3. If it does not open, check the server's name, and connect to your agency's VPN if the server needs it.
4. If it still does not open, ask your IT department whether this computer may reach the server on TCP port 445.

## Update or remove Alcove

- **Update:** download the newer version, [check it](#check-the-installer), and install it the same way, for your account or for every user, as before. Alcove does not update itself.
- **Remove:** stop every running console first, because uninstalling does not stop it. To stop one that has no window, end `alcove.exe` on the **Details** tab of Task Manager, as an administrator if another account runs it. Then uninstall Alcove from Windows' list of installed apps.

Removing Alcove leaves your working folders and `%LOCALAPPDATA%\alcove`.
Keep that folder if you will sign receipts again: a new signing key has a new fingerprint, which your partners must check and trust.
Its `sftp-credentials` folder can hold an SFTP password or key you pasted into the console, and uninstalling does not delete it.
If you will not run an exchange whose `alcove.yaml` names a file there again, delete `%LOCALAPPDATA%\alcove\sftp-credentials`.

## See also

- [CLI.md](CLI.md) - every command, and scheduling
- [WHEN_A_RUN_FAILS.md](WHEN_A_RUN_FAILS.md) - exit codes and recovery
- [CONSOLE.md](CONSOLE.md) - the console's screens and settings
- [RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md) - the container image
- [NETWORK_REQUIREMENTS.md](NETWORK_REQUIREMENTS.md) - the network links each kind of exchange opens
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md#single-party-console-trust-boundary) - who can reach the console, and what it trusts
