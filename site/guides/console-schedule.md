---
reader: A console user whose exchange worked and who wants it to run on a schedule
needs: A finished console run whose result screen is still open, and the cadence and time you agreed on with your partner
before: "[Invite from the console](./console-invite.md) or [Accept in the console](./console-accept.md)"
partner: "[Schedule it](./cli-schedule.md) on the command line, or [Run it on a schedule](./web-schedule.md) in the web app"
next: "[Schedule it](./cli-schedule.md) on the command line, for cadences, failure signals and exit codes"
---

# Move it to a schedule

Copy the exchange from the console to the command line, and have cron or the Windows Task Scheduler run it at the time you agreed on with your partner.

## The scheduling machine

From now on, only this machine runs the exchange. It can be the same computer as the console. At the agreed time, it must:

- be on and awake, with Docker running;
- run the job as an account that owns the exchange folder and `.alcove.key`;
- reach the SFTP server, shared folder or coordination server;
- run at the same time as your partner's side, since both of you run at once.

On Windows with Docker Desktop: a task that runs while no one is signed in has not been tested. Keep the task's account signed in, Docker Desktop running and the computer awake at the scheduled time, or schedule on a server instead. If you cannot, run the command under **Run the exchange** by hand at the agreed time each period.

With the native install for Windows, on the console's own computer, skip the steps below, which are for the container image. Schedule your working folder as it is, without copying `alcove.yaml` or `.alcove.key` and with no path to change, and replace the input file there with current data before each run. The console's last step, **Run this exchange on a schedule**, shows the line that creates the task, and [Run it on a schedule](../../docs/NATIVE_INSTALL.md#run-it-on-a-schedule) says how to check it. On another Windows computer with the native install, copy the files as step 2 says, write that computer's own paths in `alcove.yaml` rather than container paths such as `/rendezvous`, and create the task as that page says, without the Docker commands below.

Stop running this exchange in the console once you schedule it: the secret in `.alcove.key` changes at every run, so a second copy falls out of step with your partner.

## Copy it from the console

### 1. Open the schedule panel

On the result screen, find **Run this exchange on a schedule**. While the run is going it is a collapsed section, **Run this on a schedule**.
It fills in this exchange's settings, and shows paths on the scheduling machine as placeholders such as `/path/to/your/exchange-folder`.

> [!WARNING]
> Do this before you choose **Set up another exchange** or **Discard**: both close this panel and delete the run's folder, with its results.

### 2. Make the exchange folder

If the scheduling machine is the console's own computer, use your working folder as the exchange folder, and do not copy `alcove.yaml` or `.alcove.key`. Otherwise, make one folder on the scheduling machine for this exchange, such as `C:\alcove\state-county` or `/srv/alcove/state-county`. Then put these in the exchange folder:

- **The configuration and the shared secret.** For a new folder, copy `alcove.yaml` and `.alcove.key` from your working folder, as they stand after your last run here, and make `.alcove.key` readable only by you.
- **Your input file**, under the name the panel gives in **Put your input file in that folder as**. Replace it with current data before each run. Whatever produces your extract must save it there before the scheduled time; Alcove does not fetch it. A run with no input file exits 66 (`0x42` in Task Scheduler). If your data is in a spreadsheet, save it as CSV first (in Excel: File, Save As, CSV), then open the saved file in a text editor and check that ID numbers and ZIP codes still have their leading zeros.

### 3. Set the paths under Before you schedule it

**Before you schedule it** lists each path to set on the scheduling machine.
For SFTP, `alcove.yaml` names the password or key file where the console read it: change the `password:` (or `private_key:`) line to name the file on the scheduling machine.
The host key is already pinned, so scheduled runs connect without a prompt.

Then set the paths for your platform:

::: tabs platform

== Windows

The Windows commands do not mount a password or key file. For a password file at `C:\alcove\secrets\sftp-password.txt`, set `password: "@/secrets/sftp-password.txt"` in `alcove.yaml`, and add this before the image name in the **Windows (in PowerShell)** command:

```text
--mount "type=bind,src=C:\alcove\secrets\sftp-password.txt,dst=/secrets/sftp-password.txt,readonly"
```

In the Windows Task Scheduler command, add it before the image name with each quotation mark doubled:

```text
--mount ""type=bind,src=C:\alcove\secrets\sftp-password.txt,dst=/secrets/sftp-password.txt,readonly""
```

For WebRTC, add no mount.

For a shared folder, replace `C:\path\to\your\shared-directory` in each Windows command with the folder's path, such as `D:\shares\state-county`, and leave `/rendezvous` as written. If `connection.path` in `alcove.yaml` names another path, set it to `/rendezvous`. Docker cannot mount a mapped drive or a network path: for a folder on one, follow [Using a network file drop with Alcove on Windows](../../support/windows-network-filedrop/README.md) to make a volume. Then, in each Windows command, replace `type=bind,src=C:\path\to\your\shared-directory` with `type=volume,src=alcove-sync`, using your volume's name in place of `alcove-sync`.

== macOS

Replace `/path/to/your/credential-file` in each Docker command with the real path, such as `/Users/you/alcove-secrets/sftp-password.txt`, and name the same path in `alcove.yaml`, after `@`. The commands mount it at that same path. Set any other file path the same way.

For a shared folder, replace `/path/to/your/shared-directory` in each Docker command with the folder's path, and leave `/rendezvous` as written. If `connection.path` in `alcove.yaml` names another path, set it to `/rendezvous`.

== Linux

Replace `/path/to/your/credential-file` in each Docker command with the real path, such as `/home/you/alcove-secrets/sftp-password.txt`, and name the same path in `alcove.yaml`, after `@`. The commands mount it at that same path. Set any other file path the same way.

For a shared folder, replace `/path/to/your/shared-directory` in each Docker command with the folder's path, and leave `/rendezvous` as written. If `connection.path` in `alcove.yaml` names another path, set it to `/rendezvous`.

:::

With separate inbound and outbound folders, the commands name `inbound-directory` and `outbound-directory` in place of `shared-directory`: replace each with that folder's path, and leave `/rendezvous` and `/rendezvous-out` as written. In `alcove.yaml`, set `connection.inbound_path` to `/rendezvous` and `connection.outbound_path` to `/rendezvous-out`.

Replace `/path/to/your/exchange-folder` in each command with your exchange folder.

Each command names the Docker Hub image. If you started the console from the GitHub Container Registry copy (see [Start the console](./console-start.md)), put `ghcr.io/georgetown-mdi/alcove:latest` in place of `docker.io/gumdi/alcove:latest` in each command.

### 4. Both of you: run it once by hand

At a time agreed on with your partner, run the exchange once from a terminal on the scheduling machine.

::: tabs platform

== Windows

The panel shows the **Run the exchange** command for Windows too, labeled **Windows (in PowerShell)**. Run it with your exchange folder and the credential mount from step 3, keeping the panel's arguments after the image name:

```powershell
docker run --rm --mount "type=bind,src=C:\alcove\state-county,dst=/work" --mount "type=bind,src=C:\alcove\secrets\sftp-password.txt,dst=/secrets/sftp-password.txt,readonly" docker.io/gumdi/alcove:latest exchange --log-file=exchange.log alcove-sample-partner.csv ./
```

Use your input file's name from the panel in place of `alcove-sample-partner.csv`. For WebRTC, leave out the second `--mount`. For a shared folder, the second `--mount` is the one the panel's command holds, with the folder you set in step 3: `--mount "type=bind,src=D:\shares\state-county,dst=/rendezvous"`.

== macOS

Run the **Linux/macOS** command under **Run the exchange**, with the paths you set in step 3.

== Linux

Run the **Linux/macOS** command under **Run the exchange**, with the paths you set in step 3. It runs Alcove as your own account, so it can write your folder. With rootless Podman, run the Podman command printed after the schedule lines instead.

:::

You should see: a new `alcove-results-<time>.csv` in the exchange folder, and the run's log in `exchange.log`.

### 5. Schedule it at your cadence

Under **Schedule it (set the time you agreed on with your partner)**, the panel gives two Docker lines, both daily at 2am:

- **cron (Linux/macOS), daily at 2am, running Alcove from its Docker image**
- **Windows Task Scheduler (in PowerShell), daily at 2am, running Alcove from its Docker image**

It offers no other cadence. For weekly, monthly or quarterly, replace the cron `0 2 * * *` with the row for your cadence in [Cadences](./cli-schedule.md#cadences). Your partner uses the same row and time.
In the Task Scheduler command, for weekly on Mondays replace `-Daily` with `-Weekly -DaysOfWeek Monday`. It has no monthly option: for monthly or quarterly, write a `schtasks` line instead, as [Schedule it](./cli-schedule.md#1-write-the-schedule-line) shows.
Add the cron line with `crontab -e`, or run the Task Scheduler command once in PowerShell.
On Linux and macOS, the cron line names `/usr/bin/docker`. A scheduled job does not use your shell's PATH, so check where Docker is with `command -v docker` and correct the line if it differs. With rootless Podman, use the Podman cron line printed after the schedule lines, and check `command -v podman` the same way. On Linux, also enable lingering once for your account, with `sudo loginctl enable-linger "$USER"`; without it, a rootless Podman job started by cron stops before the exchange runs.

The configuration the console writes sets no inactivity limit on the secret, so a missed run does not end the exchange.

## What you get

Each scheduled run writes its files into the exchange folder, under that run's time:

| File | What it holds | Share or keep |
| --- | --- | --- |
| `alcove-results-<time>.csv` | That run's matched records | Keep private |
| `alcove-record-<time>.json` | What that run disclosed, for your disclosure log | Keep; not secret |
<!--@include: ./_tables.md#keys-cli-->
| `alcove-record-<time>.terms.json` | Both parties' agreed terms | Keep; not secret |
| `exchange.log` | Every run's log, added to each time | Keep private |
| `.alcove.key` | The shared secret, replaced at every run | Keep private |

A run does not overwrite the last one's files.
On Windows, check the task's **Last Run Result** in Task Scheduler after each run: `0x0` is success, `0x42` means the input file was missing, `0x45` that the server or your partner was not reached. All codes: [Exit codes](./cli-schedule.md#exit-codes).
For failure alerts, see [Schedule it](./cli-schedule.md) on the command line.

More detail: [What the scheduling machine needs](../../docs/CLI.md#scheduling-the-run), [Moving the key file to another machine](../../docs/CLI.md#the-key-file-on-the-scheduling-machine), [What to do when a run fails](../../docs/WHEN_A_RUN_FAILS.md).
