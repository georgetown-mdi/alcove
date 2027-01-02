---
reader: Anyone running one exchange from a screen on their own computer, inviting or invited
needs: Docker Desktop (or Docker Engine on Linux, or Podman), and a folder for this exchange holding your CSV file
partner: "[Choose a guide](./index.md#your-partner-uses-a-different-app), for which app your partner can use"
next: "[Invite from the console](./console-invite.md) or [Accept in the console](./console-accept.md)"
---

# Start the console

Set up and run one exchange from a screen on your own machine, first with test data, then with real data, then move it to the command line on a schedule.

## Start it

### 1. Make a working folder

Make a new folder for this one exchange, such as `C:\Users\you\Documents\alcove-state` or `~/alcove-state`, and put your CSV file in it.
This is your working folder: the console reads your file there and writes each run's results there.
It sees nothing outside this folder.
If your data is in a spreadsheet, save it as CSV first (in Excel: File, Save As, CSV), then open the saved file in a text editor and check that ID numbers and ZIP codes still have their leading zeros.

### 2. Run the start command in that folder

::: tabs platform

== Windows

Start Docker Desktop.
Open PowerShell from the Start menu, go to your folder, and run the command as one line:

```powershell
cd C:\Users\you\Documents\alcove-state
docker run --rm -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work -v "${PWD}:/work" docker.io/gumdi/alcove:latest serve
```

Use PowerShell, not Command Prompt.

If this computer cannot run Docker, the console also has a [native install for Windows](../../docs/NATIVE_INSTALL.md); its installer is a preview. It [gives up the container's confinement](../../docs/NATIVE_INSTALL.md#what-you-give-up) and is not audited, so the container image is the recommended default.

== macOS

Start Docker Desktop. Open Terminal, go to your folder, and run:

```sh
cd ~/alcove-state
docker run --rm -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work -v "${PWD}:/work" docker.io/gumdi/alcove:latest serve
```

== Linux

Open a terminal, go to your folder, and run:

```sh
cd ~/alcove-state
docker run --rm -p 127.0.0.1:3000:3000 --user "$(id -u):$(id -g)" --env JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials --env JOB_DATA_ROOT=/work -v "${PWD}:/work" docker.io/gumdi/alcove:latest serve
```

`--user` runs the console as your own account, so it can write into your folder.

== Podman

Rootless Podman needs the console's user mapped to yours. Go to your folder and run:

```sh
cd ~/alcove-state
podman run --rm --userns=keep-id:uid=1000,gid=1000 -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work -v "${PWD}:/work" docker.io/gumdi/alcove:latest serve
```

Without `--userns`, the console cannot write into your folder and says "The console could not write the sample files into your folder, which may be mounted read-only."

:::

The first start downloads the image from Docker Hub. If that download is refused, put `ghcr.io/georgetown-mdi/alcove:latest` in place of `docker.io/gumdi/alcove:latest` in the command, and add `--env JOB_IMAGE_REGISTRY=ghcr.io` before the image name so the scheduled-run commands the console shows pull from the same registry: it is the same image on the GitHub Container Registry.

You should see: a line ending `Listening on http://0.0.0.0:3000`. That is the address inside the container; you open the one in the next step.

If a firewall limits what this computer can reach, send your network team [Network and firewall requirements](../../docs/NETWORK_REQUIREMENTS.md).

### 3. Open the console

In a browser on the same computer, open `http://127.0.0.1:3000`.

You should see: **Start a private data exchange**, with **Create an invitation** and **Have an invitation? Paste it here**.

> [!WARNING]
> The console has no login. Keep the port published on `127.0.0.1` only, as the command does: publishing it wider exposes the console, and your files, to everyone who can reach that address.

## Your working folder

Keep in it only this exchange's files:

- **Your CSV file.** The console lists the files directly in the folder, not in subfolders.
- **Each run's folder.** The console makes one per run, named by the run's id, such as `aea282aa-f2d3-40fc-b3de-e84c74ceb416`.
- **The exchange's `alcove.yaml` and `.alcove.key`**, written straight into the working folder. A quick exchange has neither.
- **An SFTP password or key file**, if you keep it here. The console accepts it and warns you, since it writes results into the same folder.

To keep the credential file apart, put it in a folder of its own and add these two options before the image name in the start command. Then choose the file from that folder when you set up the connection.

```text
-v "C:\Users\you\Documents\alcove-secrets:/secrets:ro" --env JOB_SECRETS_DIR=/secrets
```

On macOS or Linux, write the folder as `/path/to/alcove-secrets`.

What else to add depends on how you and your partner exchange:

::: tabs channel

== SFTP

Nothing. The start command above is enough. The console needs to reach the SFTP server's address and port from this computer.

== Shared folder

Add the folder your sync tool shares with your partner as a second folder, with the name you both know it by. Put these options before the image name:

```text
--env JOB_RENDEZVOUS_NAME=state-county -v "C:\path\to\shared-folder:/rendezvous"
```

On macOS or Linux, write the folder as `/path/to/shared-folder`.
Without them, the console uses your working folder as the shared folder, and whoever syncs it gets your input, configuration and results.

== WebRTC

Nothing. The console needs to reach the coordination server, such as the Alcove web app's at `https://psi.alcoveproject.org`.

:::

## Practice with sample data

On the start page, choose **See how it works with example data**.
It writes two files of made-up records into your working folder, then opens the invite screen:

| File | Records | Who uses it |
| --- | --- | --- |
| `alcove-sample-inviter.csv` | 100 | The party who invites |
| `alcove-sample-partner.csv` | 200 | The party who accepts |

A partner on the console chooses the same link in their own console; it writes both files each time.
A partner on the command line or in the web app has no sample link: send them the file they need from your working folder. The records are made up.
If you are accepting, go back to `http://127.0.0.1:3000` after it opens the invite screen, and paste the invitation there.
The invite screen also offers **Add sample files to my folder**, which writes the same two files. The accept screens offer no sample link.

Then follow [Invite from the console](./console-invite.md) or [Accept in the console](./console-accept.md) with these files.
Over SFTP, even this small practice can take 20 minutes or more: [How long a run takes](./cli-install.md#how-long-a-run-takes).

**To practice alone,** be both parties. Invite from the console with `alcove-sample-inviter.csv`, and choose **Over WebRTC, run here** as the channel. Then open the web app, `https://psi.alcoveproject.org`, in another browser window, [accept the invitation](./web-accept.md) there with `alcove-sample-partner.csv`, and start both sides.

You should see: **Exchange complete - 41 matched records**, on both sides.

## Then go live

After the practice run:

### 1. Each of you: clear the practice run

On its result screen, choose **Set up another exchange** and confirm. That deletes the practice run's folder.

### 2. Each of you: put your real CSV in the working folder

Keep the same folder and start command.

### 3. Each of you: move alcove.yaml and .alcove.key out of the working folder

While they are there, the console cannot create a new invitation, and accepting one keeps the practice settings. A quick exchange has neither file.

### 4. Create a new invitation from the real file

Whoever invites creates it; the other accepts it as before.
You cannot change the practice invitation to use the real file.

## Exchange once with no invitation

A quick exchange suits a single run with a partner who already shares an SFTP server or a folder with you. It saves no `alcove.yaml` and no `.alcove.key`.

> [!WARNING]
> A quick exchange sends every column whose name Alcove does not recognize as a matching or ID column. Whoever administers the server or folder can read the columns sent, and could stand in for your partner. To choose the columns, or to run again on a schedule, [create an invitation](./console-invite.md) instead.

### 1. Both of you: choose your file and the server

On the start page, choose **Start** under **Skip the invitation**. Choose **Select** beside your CSV file, then **Continue to the agreed server**.
Choose **An SFTP server** and **Add connection**, filled in [as for an invitation](./console-invite.md), or **A shared folder on this console**, [added when you started the console](#your-working-folder). Then choose **Continue to confirm and start**.

### 2. Both of you: check the columns and start

Check the list under **Columns sent to your partner**. Tick the box that says you trust the server, and choose **Start exchange** at the time you agreed on.

You should see: **Exchange complete**, with your count of matched records.

## Stop or restart the console

To stop the console, press Ctrl-C in the window where you started it.

> [!WARNING]
> Stopping the console stops an exchange that is running, and the restarted console forgets it. Run it again with your partner.

An invitation your partner has not used yet still works after a restart, until it expires. Choose **Create an invitation**, then **Open configuration in my folder**, and go on to **Start exchange**. Do not create a new invitation.

Each run's folder stays in your working folder.
When you start the console again and open it in the same browser, it shows **Files from an exchange before a restart**, naming the folder, with **Keep folder** and **Discard folder**.
**Keep folder** leaves it for you to copy files out; **Discard folder** deletes it.

An exchange's `alcove.yaml` and `.alcove.key` stay in your working folder; a quick exchange has neither. Move both out before you start a new exchange.
An SFTP connection you set up is forgotten when the console stops; set it up again.

More detail: [What the console keeps after a restart](../../docs/CONSOLE.md#restarting-cancels-and-forgets-the-exchange), [Every setting the console takes at start](../../docs/CONSOLE.md#turning-the-job-api-on), [What to do when a run fails](../../docs/WHEN_A_RUN_FAILS.md).

## Use a shared folder on a network drive

Keep your working folder on this computer. Only the shared folder can be on a network drive.

::: tabs platform

== Windows

Docker cannot mount a mapped drive (`Z:\Exchange`) or a network path (`\\fileserver\exchange`).
Follow [Using a network file drop with Alcove on Windows](../../support/windows-network-filedrop/README.md) instead of the steps above. Its setup script checks the folder, connects Docker to it, and prints the command that starts the console. Run that command, then open `http://127.0.0.1:3000`.

== macOS

Connect to the folder in Finder first. Then add it as a [shared folder](#your-working-folder), with its path under `/Volumes`.

== Linux

Mount the folder first. Then add it as a [shared folder](#your-working-folder), with the path you mounted it at.

:::

More detail: [Check a folder before the console uses it](../../docs/RUNNING_THE_CONTAINER.md#the-user-the-image-runs-as).
