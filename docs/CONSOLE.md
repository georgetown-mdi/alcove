---
title: "Alcove Console"
---

# The Alcove console

The console is a graphical front end to the `alcove` command-line tool, run on the operator's own machine: in the container image, the recommended default, or in the [Windows install without a container](NATIVE_INSTALL.md). One process serves a browser interface on the host's loopback address, and a job API behind it drives the same CLI as a subprocess: an operator authors an exchange, starts it, watches it run, and downloads its result without writing a configuration file or assembling command-line arguments. It runs SFTP, shared-folder (`filedrop`) and WebRTC exchanges, each by starting the CLI; the exchange never runs in the browser tab. Intended readers are the IT staff or analysts who conduct an exchange from a single machine.

It is a prototyping tool: author one exchange, run it with test data and then real data, then move the recurring version to the plain CLI on a schedule (see [Graduating to a scheduled run](#graduating-to-a-scheduled-run)). It holds one exchange at a time, over folders that hold that exchange's configuration, secret, input, and results. It has no authentication of its own, so it must be published only on the host's loopback address (see [Reachable only where you publish it](#reachable-only-where-you-publish-it)); the trust invariant is in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#single-party-console-trust-boundary). Where an operator's own layout or credential handling costs them something, the console warns beside the control rather than refusing to run.

This document does not cover the CLI's own commands and configuration files (see [CLI.md](CLI.md)), the field-level meaning of an exchange setting (see [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md)), or the deployment of the services an exchange runs over (see [DEPLOYMENT.md](DEPLOYMENT.md)).

## The image and the console build

The published image, `docker.io/gumdi/alcove` on Docker Hub and `ghcr.io/georgetown-mdi/alcove` on the GitHub Container Registry, is the console: it is built with `VITE_DEPLOYMENT_PROFILE=console`, so its web assets and its server-side job driver are the console halves, and the `-fips` variant is built the same way. You do not build web assets, set the profile, or build an image yourself. The hosted web deployment (`apps/web`, not this image) never runs an exchange server-side: a shared-folder or SFTP exchange there only saves an exchange file for the command-line tool.

## Running the container

Pass `serve` as the first argument to run the console instead of the headless CLI (see [Running the CLI](DEPLOYMENT.md#running-the-cli)). Publish port 3000 to the host loopback. Run it in the foreground and stop it with Ctrl-C when the exchange is done; results stay in the mounted directory.

`serve` starts one Node process that serves the web page and the job API on the same port. It listens on `PORT`, 3000 by default, at the address `HOST` names; the image sets `HOST=0.0.0.0` so that the published port reaches it, and outside a container the server binds `127.0.0.1` unless `HOST` says otherwise. On Ctrl-C it stops a running exchange, waits for its CLI to exit, and then exits. The variables, including the shutdown timeout, are in [SERVER_JOB_API.md](spec/SERVER_JOB_API.md#environment-variables).

The console's optional folders have fixed paths inside the container. Mount a folder at its path and the console uses it; leave a folder unmounted and the console does without it, or falls back as the table says. The working folder has no fixed path: `JOB_DATA_ROOT` names where you mounted it, and the commands below use `/work`.

| Folder | Mount it at | When |
| ------ | ----------- | ---- |
| Your working folder | Any path you choose, such as `/work`, named by `--env JOB_DATA_ROOT=/work` | Always: setting `JOB_DATA_ROOT` turns the job API on. Holds the configuration, the secret, each run's files, and your results. |
| Your input folder | `/input`, read-only (`:ro`) | Optional. Without it the console lists your input out of the working folder. |
| The shared folder, or the inbound one of a pair | `/rendezvous` | A shared-folder exchange. Without it the exchange runs over the working folder. |
| The outbound shared folder of a pair | `/rendezvous-out` | A pair of two folders only; it needs `/rendezvous` beside it. |
| Your signing key folder | `/run/signing` | Optional. Your signing key is made and read there. Without it, the key is in your working folder. Once the key is made you can mount the folder read-only. |

A configuration you run as written names these container paths: `connection.path: /rendezvous`, or `inbound_path: /rendezvous` and `outbound_path: /rendezvous-out`. A path outside the mounts is not translated; `alcove check` reports that the folder is missing and names the mount point to use.

For a shared-folder exchange, mount your working folder and the shared folder separately:

```sh
docker run --rm -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work -v "/host/work:/work" --env JOB_RENDEZVOUS_NAME=agency-a-agency-b -v "/host/agency-a-agency-b:/rendezvous" docker.io/gumdi/alcove:latest serve
```

The operator drops their input CSVs into `/host/work`; `/host/agency-a-agency-b` is the folder their sync tool shares with the partner.

For an SFTP exchange, which syncs no folder with the partner, leave out the shared-folder flags: `JOB_RENDEZVOUS_NAME` and the second `-v`. A shared-folder exchange still runs on the single mount, out of `JOB_DATA_ROOT`, but then whoever syncs that folder gets your input, configuration, and results; the console warns where you choose the transport, with the flags to add to your `docker run` command just before the image name, and when the run starts (see [The input folder](#the-input-folder)).

Inputs can have a mount of their own, which can be read-only. In a Mac or Linux terminal only, where a `\` ends each line, run:

```sh
docker run --rm \
  -p 127.0.0.1:3000:3000 \
  --env JOB_DATA_ROOT=/work \
  --env JOB_RENDEZVOUS_NAME=agency-a-agency-b \
  -v "/host/jobs:/work" \
  -v "/host/input:/input:ro" \
  -v "/host/agency-a-agency-b:/rendezvous" \
  docker.io/gumdi/alcove:latest serve
```

A partner-shared mailbox of two folders (see [Split inbound and outbound shared folders](#split-inbound-and-outbound-shared-folders)) mounts and names both. In a Mac or Linux terminal only, where a `\` ends each line, run:

```sh
docker run --rm \
  -p 127.0.0.1:3000:3000 \
  --env JOB_DATA_ROOT=/work \
  --env JOB_RENDEZVOUS_NAME=agency-b-to-agency-a \
  --env JOB_RENDEZVOUS_OUTBOUND_NAME=agency-a-to-agency-b \
  -v "/host/jobs:/work" \
  -v "/host/input:/input:ro" \
  -v "/host/from-agency-b:/rendezvous" \
  -v "/host/to-agency-b:/rendezvous-out" \
  docker.io/gumdi/alcove:latest serve
```

The two folders of a pair can be on one network share; see [The user the image runs as](DEPLOYMENT.md#the-user-the-image-runs-as), which gives the form and states that it is not yet measured.

On a network that intercepts TLS, a WebRTC exchange fails until the console trusts that network's certificate authority. Mount the certificate authority's file read-only and name it in `NODE_EXTRA_CA_CERTS`, by adding these flags to any of the commands above, just before the image name:

```sh
-v /path/to/ca.pem:/etc/alcove/ca.pem:ro --env NODE_EXTRA_CA_CERTS=/etc/alcove/ca.pem
```

Each exchange the console runs gets `NODE_EXTRA_CA_CERTS` and `NODE_OPTIONS` from the container, as the CLI does ([Giving a run more memory](DEPLOYMENT.md#giving-a-run-more-memory)). It also gets `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, each in lower case too, and `NODE_USE_ENV_PROXY`.

Behind an HTTP proxy, add `--env HTTPS_PROXY=http://proxy.example:8080` in the same place. The exchanges the console runs then use the proxy, and so does the console when it reads the coordination server a web app publishes. A run's page names the proxy by host and port; its password is never shown. What goes through the proxy, and how to keep a host off it, are in [CLI.md](CLI.md#when-a-webrtc-exchange-does-not-connect).

`JOB_CLI_BINARY` is pre-set in the image. In the container, setting `JOB_DATA_ROOT` turns the job API on; unset, `serve` runs the web UI only. The account the container runs as, and the ownership each mount needs, are in [The user the image runs as](DEPLOYMENT.md#the-user-the-image-runs-as).

## Running it without a container

The container is the recommended default. To install Alcove on Windows without one, and for what that gives up, see [NATIVE_INSTALL.md](NATIVE_INSTALL.md).

On a native Windows install, run `alcove serve` in the folder you want to work in, or open **Alcove console** from the Start menu:

- **The folder.** From the Start menu, and from a terminal in your home folder, at a drive's root, or in Windows' own folder or Alcove's install folder, the console works in the folder you used last. The first time, that is `Alcove` in your home folder, which it makes. The window names the folder. When the one you used last is not there, as on a drive that is not connected, the console works in `Alcove` in your home folder for that start; the window and the start page say so, and the next start looks for your folder again. `JOB_DATA_ROOT`, where you set it, is used instead.
- **Changing the folder.** On the start page, choose **Change folder**. Choose **Browse** to pick the folder in Windows' own dialog, or paste its full path, then choose **Use this folder**. The console moves to that folder at the same address, and later starts use it. An exchange still running is stopped, as when you stop the console, and nothing in either folder is moved or deleted.
- **The port.** Where port 3000 is in use the console takes a free one, unless you set `PORT`. Your browser opens at its address, which the window also shows.
- **A second start.** On a folder with a running console it opens that console. On another folder it starts a second one.
- **A start that fails.** A window that opened for the console, as from the Start menu, stays open until you press Enter, so you can read why.

Your home folder itself cannot be the working folder, because Alcove keeps its own credential folder inside it. Pick or make a folder for the exchange.

## Reachable only where you publish it

The API has no authentication and no token, so it must be reachable only from the operator's own machine. Inside the container the server listens on every interface; what can reach it is decided by how you publish the container's port and by the host firewall.

| Publish binding | Who can reach the API |
| --------------- | --------------------- |
| `-p 127.0.0.1:3000:3000` (the supported default) | The operator's own machine only, on Linux, macOS, and Windows, Docker Desktop included |
| `-p 3000:3000`, without the `127.0.0.1:` prefix | Every interface of the host |
| A reverse proxy in front of the loopback port | Everyone the proxy admits |

The last two are the operator's explicit choice, not a supported console default.

On a native Windows install the server listens on `127.0.0.1` unless you set `HOST`. On a shared Remote Desktop or virtual-desktop host, other signed-in users can reach it there, so run it only on a computer you alone use.

The app also requires the request's `Host` header to name a loopback address (`127.0.0.1`, `localhost`, or `::1`) and refuses any other with `403`, which blocks DNS rebinding of the loopback API from a browser. A reverse-proxy or LAN-name front works only once its hostname is listed in `JOB_ALLOWED_HOSTS` (see [Turning the job API on](#turning-the-job-api-on)).

## Turning the job API on

The job API is **off by default**: it serves no endpoint and spawns no CLI until a data root is set. On a native Windows install, `alcove serve` sets one at each start where you have not (see [Running it without a container](#running-it-without-a-container)). The app refuses to serve the job routes in a hosted build even with `JOB_DATA_ROOT` set, so only the `console` build profile, which the published image has, can expose it. The variables:

- `JOB_DATA_ROOT` -- the directory under which each job's working files are created. Set it to turn the API on. The input and shared folders fall back to it where nothing is mounted at their fixed paths, so one mounted directory with only this set runs a full console.
- `JOB_INPUT_DIR` -- the folder the console lists and profiles for this party's input CSVs; the CLI reads the selected file in place (see [The input folder](#the-input-folder)). Unset, the console uses `/input` where a folder is mounted there, else `JOB_DATA_ROOT`.
- `JOB_RENDEZVOUS_DIR` -- the mounted shared folder a shared-folder (`filedrop`) exchange runs over. Unset, the console uses `/rendezvous` where a folder is mounted there, else `JOB_DATA_ROOT`; a separate mount is recommended. On a console that also has an outbound folder, this is the **inbound** folder, the one your partner writes into, and it needs a mount of its own.
- `JOB_RENDEZVOUS_OUTBOUND_DIR` -- optional; the **outbound** folder this party writes into, for a split pair (see [Split inbound and outbound shared folders](#split-inbound-and-outbound-shared-folders)). Unset, the console uses `/rendezvous-out` where a folder is mounted there; it has no other fallback. With no folder mounted at `/rendezvous` beside it, the console names the missing mount and offers no shared-folder exchange.
- `JOB_RENDEZVOUS_NAME` -- optional; the name of the shared folder as you and your partner know it, which a shared-folder invitation gives as its advisory locator and the accept kit prints. Unset, the console takes the mount point's last segment, so set it, as the examples above do, because the fixed `/rendezvous` is named for the container's layout, not for your folder. A value that is not a plain folder name leaves the console with no name: the invitation still holds a locator, and the accept kit prints no folder name.
- `JOB_RENDEZVOUS_OUTBOUND_NAME` -- the same, for the outbound folder. The two names must differ, so set it when the two mounts' last segments coincide (`/mnt/in/alcove` and `/mnt/out/alcove`); until they differ the console offers no shared-folder exchange, naming this variable.
- `ALCOVE_SIGNING_DIR` -- the folder your signing key is made and read in. The image sets it to `/run/signing`, so mount your folder there and leave the variable alone. On a native Windows install it is unset, and the key is in `%LOCALAPPDATA%\alcove`. The console finds the key by the command line's rule ([Where the signing key lives](CLI.md#where-the-signing-key-lives)).
- `JOB_SECRETS_DIR` -- optional; a directory, mounted read-only, that the console browses for a connection's credential files (a password file, or an SSH private key and the file holding its passphrase) and for the file holding your signing key. It has no fallback. Unset, the credential picker browses your mounted folder, with a warning, and the signing key's picker offers no folder. The console writes nothing into this mount, with one exception: a signing key file removed between the console's presence check and its read is created again at that path, which a read-only mount prevents.
- `JOB_SFTP_CREDENTIAL_DIR` -- the container-internal directory a pasted credential is written to. Leave it unset under the image's own account; set it when you run the container with `--user` or `--read-only` ([The user the image runs as](DEPLOYMENT.md#the-user-the-image-runs-as)). The console command the Windows setup scripts print sets it. On a native Windows install, leave it unset: the console writes a pasted credential under `%LOCALAPPDATA%\alcove\sftp-credentials`. How long one is kept, and how a container keeps one after it is removed: [Authoring the SFTP connection](#authoring-the-sftp-connection).
- `JOB_IMAGE_REGISTRY` -- optional; the registry the image was downloaded from, `docker.io` or `ghcr.io`, which the commands the console shows for a scheduled run name, so they pull from a registry this machine reaches. The console command the Windows setup scripts print sets it. Unset, or any other value, the console names `docker.io`, and a value it does not read draws a startup warning naming the variable.
- `JOB_IMAGE_DIGEST` -- optional; the digest of the image the console runs, `sha256:` followed by 64 lowercase hex digits, reported at `GET /api/jobs/image`. The console command the Windows setup scripts print sets it. Unset, or any other value, the console reports no digest.
- `JOB_ALLOWED_HOSTS` -- optional; a comma-separated list of extra `Host` header hostnames the API accepts beyond `127.0.0.1`, `localhost`, and `::1`. Set it only to front the console behind a reverse proxy or reach it by a LAN name, listing the hostname the browser sends (the port is ignored). It does not widen reach on its own: the publish binding and the host firewall still decide who can connect.

The resolution rules are normative in [SERVER_JOB_API.md](spec/SERVER_JOB_API.md).

### The input folder

The console lists this party's input CSVs out of `JOB_INPUT_DIR`, or `/input` where a folder is mounted there, or `JOB_DATA_ROOT` when neither is. It profiles the file you select -- its columns, a bounded per-column sample of values for the cleaning step, and per-field coverage -- and the CLI reads that same file in place. No copy is made.

- **The input step calls a separate input folder "your input folder"** and your working folder "your folder".
- **The listing is non-recursive.** Mount the directory that holds the CSVs, not a parent. Dot-prefixed files and subdirectories (the per-job working directories) are not shown, nor are `alcove.yaml` and its saved copy, the exported signing certificate, a shared-folder exchange's files, and the credential and signing key files your configuration points at.
- **Nothing is written to the input directory** unless you ask for the sample files. Mount it read-only (`-v /host/input:/input:ro`) to state that at the mount; the container's account must still be able to read the inputs.
- **Sample files.** **Add sample files to my folder**, under the file list, and **See how it works with example data** on the landing page write `alcove-sample-inviter.csv` and `alcove-sample-partner.csv`, two CSVs of synthetic records. Choose the inviter file to practice; to run both sides, create a WebRTC invitation with the web app's coordination server ([Running a WebRTC exchange](#running-a-webrtc-exchange)) and accept it in the public web app with the partner file. A file already at either name is left as it is. On a read-only mount the console offers them as a download instead.
- **Show the first rows**, on **Confirm this file** and on the quick exchange's **Confirm and start**, shows the file's first five rows under its column headers. It is closed until you open it, so records are not on a shared screen unless you choose.
- **The field separator.** "How your file separates fields" offers the comma, other common separators, and a detect option. The console profiles the file by that choice and states it as [`csv_delimiter`](EXCHANGE_REFERENCE.md#csv_delimiter) in the configuration it composes, or as `--csv-delimiter` for a quick exchange. Changing it re-profiles the file and asks you to confirm the columns again.

A shared-folder exchange runs over `JOB_RENDEZVOUS_DIR`, or `/rendezvous` where a folder is mounted there, or `JOB_DATA_ROOT` when neither is. The sync runs both ways, so on the single-folder layout your input, configuration, and results go to your partner. Give the shared folder a dedicated mount, separate from and not nested with the working directory. The console warns, and still runs, in these cases:

- Where you choose the shared-folder transport on a single-folder console. When creating an invitation it also names the folder as the invitation will give it, which on that layout is the container's mount point.
- At job start, once per shared folder that is the working folder, naming the mount to give it (`/rendezvous`), and a narrower warning for a shared folder nested inside the working folder.
- At job start, when the shared folder holds an earlier exchange's files, naming them. An exchange refuses to start on such files, which a retain-mode run leaves after finishing normally. Turn on "Clear leftover exchange files before starting" ([Diagnosing a run that misbehaves](#diagnosing-a-run-that-misbehaves)) or delete them on the host. Files that are not an exchange's -- inputs, configuration, results -- raise no warning; the exchange's filename grammar decides which files count. Nor does your partner's one hello file, which the exchange starts on: when you accept, the inviting party's run is already waiting in the folder.

Every console surface that watches a run shows these warnings. The console escapes each warning and caps its displayed length, so a long one, usually relayed from the CLI, can be shown abbreviated. A line the CLI logs at information level, not as a warning, shows in a separate information box beside the warnings and does not count toward them: the terms date mismatch, the pinned partner certificate, the resolved matching and its size advisory, the input columns the metadata does not declare, writing without renaming, and a relay registrar that did not enroll the exchange.

### A column name the console cannot record

The console bounds the length of every declared column name. A header past
that bound stops the exchange from starting and the cleaning coverage check
from running over a step that reads that column. Each names the column by its
position, shows the name, and states the bound; the fix is the header row. The
bound is in
[PARSED_INPUT_BOUNDS.md](spec/PARSED_INPUT_BOUNDS.md#application-layer-parsed-input-bounds).

### Split inbound and outbound shared folders

Some deployments bridge two folders: this party reads its partner's files out of an **inbound** folder and writes its own into an **outbound** one. Mount the inbound folder at `/rendezvous` and the outbound folder at `/rendezvous-out` (or set `JOB_RENDEZVOUS_DIR` and `JOB_RENDEZVOUS_OUTBOUND_DIR` to other container paths), and every shared-folder exchange uses that pair, composing the CLI's `inbound_path`/`outbound_path` ([FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#split-inboundoutbound-directories)).

- **The outbound folder needs an inbound mount of its own.** With none at `/rendezvous`, the console offers no shared-folder exchange and names the missing mount. `JOB_DATA_ROOT` never stands in for the inbound folder.
- **It requires retain mode.** The console holds an exchange you create until you choose to keep every exchange file, and the CLI refuses the pair without `--retain-files`. An invitation over an `alcove.yaml` already in your working folder takes retain mode from that file, as `alcove exchange` does. An accept turns it on and shows it on and locked. An earlier exchange's files in either folder are ignored, as long as each run writes new file names ([Directory exclusivity](EXCHANGE_REFERENCE.md#directory-exclusivity)).
- **The two folders must differ, and neither may sit inside the other.** The console offers no shared-folder exchange until they do, naming the mounts.
- **Each folder needs a name, and the names must differ** (`JOB_RENDEZVOUS_OUTBOUND_NAME`).
- **Your partner runs the mirror image.** The accept kit gives them the two-folder commands and sends a partner on a Windows network drive to the [Windows setup script](../support/windows-network-filedrop/README.md).

Both folders are partner-synced: keep them out of the working directory, and keep credential files out of both. The job-start checks run over each folder and name which one a notice is about.

## Opening a configuration from your folder

If you already run this exchange with `alcove` on the command line, choose **Open configuration in my folder** on the first step. The console reads the `alcove.yaml` in your working folder (`JOB_DATA_ROOT`); nothing is uploaded from your browser. A container path is shown only where a problem or a warning names one of the files or folders the configuration uses.

- **The run continues the exchange your configuration set up.** It uses the `.alcove.key` beside `alcove.yaml`, as `alcove exchange` does, so no invitation is made, neither by `alcove invite` nor in your browser, and your partner runs their side as usual. The secret rotates once the terms are agreed on and is written back to that file; it never reaches your browser.
- **The console checks the file when you open it.** It runs [`alcove check`](CLI.md#checking-a-configuration-before-a-run) in your working folder, and shows each problem with what to do about it, on the first step and again above **Start exchange**: a shared folder or credential file that is not there, an expired shared secret, a signing key that does not load. The steps fill in without waiting for the check, and it runs again each time you open or save the file. It changes no file and contacts no host, so it asks no relay whether it answers.
  - Of these problems, only a `.alcove.key` that is missing or that Alcove cannot read withholds **Start exchange**. The others are warnings.
  - It also shows the [note of an earlier run](CLI.md#exits-134-and-137-the-run-was-killed) that may have sent your data with no exchange record saved, where one is beside `.alcove.key`. This is for your own account of what you disclose, and you can start the exchange.
  - A missing signing key is made or chosen under **Receipts and record keeping** on the review step.
  - Where the check could not run, the console says so and withholds nothing.
  - With no readable `.alcove.key` beside it, the console says which problem it is. Put the key file back and open the configuration again, or, if the key file is somewhere else, run the configuration with `alcove` on the command line there. If it is lost, start again with `alcove invite`.
- **Every step starts filled in**: your name where you have not typed one, connection, matching terms with your column roles and cleaning steps, file handling, connection tuning, field delimiter, receipts, retention note, and the inactivity limit. A setting the file omits keeps the console's default. Opening the file replaces the matching terms, column roles, and cleaning steps already on the steps, so a column role you set before opening it, or one an earlier version of the file stated, does not stay.
  - Your partner holds the terms your file states. If you change them here, the review step warns you, and where your `.alcove.key` is usable it offers **Save and make a terms update**: the console saves the terms on the steps to `alcove.yaml`, then makes a terms update from them for you to send to your partner ([Changing the terms with your partner](#changing-the-terms-with-your-partner)). If the save does not go through, the warning shows why and no update is made; once it does, the warning clears. Changing your own name draws no warning and leaves your file's terms as they are: **Start exchange** writes the new name into `alcove.yaml` and nothing else of the terms. No invitation duration is offered.
  - The linkage keys are your file's, so Matching keys does not offer the precision choice. It offers **Use built-in rules** instead, which replaces them with the ones a new invitation starts with; where those differ from your file's, the review step then warns as for any other change ([Choosing the matching keys](WEB_APP.md#choosing-the-matching-keys)).
- **An SFTP run signs in with the credential your file names.** No credential value leaves the console's server. The run reads a relative `@path` from the folder holding `alcove.yaml`, your working folder, as `alcove exchange` does. Where a credential file your file names is inside your working folder, which also holds each run's files, or your file writes a credential inline, the console warns and the run still uses it; to keep it apart, put it in a file in a folder of its own, mount that folder read-only as the secrets folder, and choose the file there with **Edit connection** on the review step.
  - Where a credential line names a file the console wrote, such as your signing key or the exchange's key file, the console warns that the run sends that file's contents to the SFTP server as your credential. Choose **Edit connection** on the review step, or edit that line in `alcove.yaml`, to name the file holding your own SFTP credential.
  - Where a credential line names a file the console cannot read -- one outside every folder you mounted, one without read permission, or an empty file -- the review step asks for that credential, and only that one, under the SFTP server. Choose its file in a mounted folder, type its path, or paste it, and choose **Use for this run**. **Start exchange** waits until each one asked for is chosen. The run and its retries use it in place of the file's line, which stays as it is; a pasted value is kept as for [the authored connection](#authoring-the-sftp-connection). Opening or closing the configuration, or restarting the console, drops it, and so does a save that writes or removes the line it stands in for. To stop being asked, mount the folder holding the file, or choose **Edit connection** and choose a file the console can read, which the save names in `alcove.yaml`. A scheduled run of the file on the command line reads the line as written.
  - The credential belongs to the SFTP server `alcove.yaml` names when you choose it: its host, port, and username. If the file names another server by the time you start a run, the console does not start it. Its title says the SFTP server in alcove.yaml has changed, and its message says your credential was not used and names the new server. The failure offers **Open alcove.yaml again** and no retry. Opening the file again drops the credential, with a pasted one's file, and asks for the one the new server needs.
- **A setting the console has no control for is kept unchanged** and named beside the load -- each side's disclosure commitments, prior consent, what it receives, and how it matches. Edit those with `alcove` on the command line.
- **Save changes to alcove.yaml** on the review step keeps your own settings in an SFTP or shared-folder file, so the next run, here or on the command line, uses them. The console writes each setting you changed into the file, checked as [`alcove config set`](CLI.md#changing-your-own-settings) checks it: connection tuning, file handling, field delimiter, receipt mode, retention note, the inactivity limit, and the own-column and matched-key choices. A setting you cleared is removed, so its default applies.
  - The console edits the file in place, as `alcove config set` does. It writes no terms: where the review step warns that the terms on the steps differ from your file's, the warning stays after a save and, where your `.alcove.key` is usable, offers **Save and make a terms update**, which saves them. Of the connection it writes only what you change of an SFTP file's with **Edit connection** (below), a credential as its file's path and never its value; change a shared folder by hand. It writes a signing key file's path only into an SFTP or shared-folder file signing with a certificate and naming none, as a `webrtc` file's save does (below).
  - The save waits while a field on the steps shows a problem. It is refused, and nothing is written, while an exchange or a terms apply is running or an invitation is being created, and when `alcove.yaml` changed since you opened or last saved it, or the console restarted; **Open alcove.yaml again** reloads it.
  - A value `alcove config set` would refuse is refused here with the reason, and the file is unchanged.
  - Where the terms on the steps are not your file's, the save leaves the own-column and matched-key choices out and says so.
  - Where the console cannot open the file it wrote, the save is reported as written with the reason the file did not open; fix the file, then choose **Open alcove.yaml again**.
- **The inactivity limit is applied as the command line applies it.** A file stating `authentication.token_max_age_days` opens with **shared secret expires after inactivity** on and **Days of inactivity** set; a run after that many days without a successful run is refused, naming the re-invitation to make.
- **The channel is your file's.** The review step offers only your file's channel, since a run over another would use the `.alcove.key` of the exchange your file set up. The other choices stay disabled until you choose **Close this configuration** and set up a new exchange.
- **A file the console cannot open is refused whole**, naming the settings as your file spells them. Where the file may come from a newer version of Alcove, the refusal says so.
- **Every configuration you open runs in place**, as `alcove exchange` runs it. The review step chooses the file's channel and shows the coordination server or SFTP server a `webrtc` or SFTP file names. To change an SFTP server, choose **Edit connection** there; to change a coordination server, edit `connection.server` and open the configuration again. **Start exchange** first saves any change on the steps into `alcove.yaml`, then runs it with the `.alcove.key` beside it, so the secret rotates in that file and your partner's fingerprint is recorded in `alcove.yaml`. Discarding the run never removes either file.
  - An SFTP run connects to the server the file names and signs in with the credential it names, whatever connection the console holds; its `provision` block runs as on the command line. The connection tuning and file handling cards stay editable, and the save writes them.
  - **Edit connection** opens the form of [the authored connection](#authoring-the-sftp-connection), filled in from the file: address, port, username, folders, host-key fingerprint, and sign-in method. The credential and key passphrase the file names are kept unless you choose others, and are not shown. The form needs a username and a fingerprint, so fill in either one your file leaves out. **Use this connection** keeps the change on the page, and **Undo connection changes** drops it. **Save changes to alcove.yaml**, **Start exchange**, and **Save and make a terms update** write it to the file with your other changes, and only the settings you changed. The connection the console holds for new invitations does not change.
    - Choosing a credential replaces the one the file names and removes its key passphrase, so choose the new key's passphrase too if it has one. A key passphrase chosen alone replaces only the passphrase. The file gets the path of each one's file, never its value. The review step stops asking for a credential your unsaved change replaces.
    - Separate folders turn on **Keep every exchange file**, under **How files are handled**, and lock it on; the save writes both. Going back to one folder restores your own choice.
    - A pasted credential is written where [the authored connection's](#authoring-the-sftp-connection) is, and `alcove.yaml` names that file. It is kept as long as that one is, and a later run uses it where it can read that file. A container takes the file with it unless the credential folder is on a volume of its own, so for a file you will keep running there, choose a credential file or keep that folder on a volume ([Authoring the SFTP connection](#authoring-the-sftp-connection)).
    - Where the review step asked you for a credential, changing the host, port, or username drops the one you chose for the run. **Start exchange** then saves your changes, does not start the run, and asks for the credential again.
  - A shared-folder run reads and writes the folder the file names in `connection.path`, or the two it names in `connection.inbound_path` and `connection.outbound_path`, as written, whether or not this console mounts a shared folder of its own; the console's own shared-folder mounts are not used. The path is read inside the container, so name the fixed mount points in the file (`connection.path: /rendezvous`, or `inbound_path: /rendezvous` and `outbound_path: /rendezvous-out`). A path outside the mounts is not translated; `alcove check` reports the folder as missing and names the mount point to use. Where it is missing or cannot be read, `alcove exchange` refuses the run in its own words, which name the folder. The checks before the run, the warning about a signing key in a shared folder among them, read the folders the file names. Opening the file and following the run show a folder only in a problem the check found with it or a warning the run raises about it. Where a folder the file names is your working folder or contains it, the review step warns before **Start exchange** that whoever syncs it gets your input, configuration, and results; the run still starts. The connection tuning and file handling cards stay editable, and the save writes them but never the folders.
  - A `webrtc` run contacts what the file names: its coordination server, STUN and TURN servers, its relay registrar where `connection.relay_registrar` names one, and, before each exchange, the endpoint of a `connection.server.provision` block that does not state `mode: create`.
  - It relays through its `connection.turn` entries and then `connection.invitation_relay`, each where `connection.allowed_relays` keeps it. The review step shows these but does not edit them. A file naming a registrar adds the step of running `alcove relay enroll` before the first run ([Registering the relay key at your relay](CLI.md#registering-the-relay-key-at-your-relay)); url-only `turn` entries with no registrar mean the relay's owner registers the key.
  - **Start exchange** is withheld where the signed receipt is on and the file names a signing key the console cannot use, or one other than the key you set the receipts card to, and once the check has found no usable `.alcove.key`. If you start before the check has found that, the console saves any changed settings to `alcove.yaml`, then refuses to run the exchange. **Save changes to alcove.yaml** is offered for a file with no usable `.alcove.key`: it writes your own settings and no terms, so the terms on the steps do not reach the file, and the console says so after the save when you changed them. To change the terms, edit `alcove.yaml`, or fix the key file as the console's notice says, open the configuration again, and choose **Save and make a terms update** after changing them.
  - The save is refused, and nothing runs, when `alcove.yaml` changed since you opened or last saved it, or the console restarted; **Open alcove.yaml again** reloads it. The run does not start if the file is gone, unreadable, or now names another channel.
  - The save edits the file as [`alcove config set`](CLI.md#changing-your-own-settings) does on the command line, with your terms, column roles, and cleaning steps, and each of your own settings you changed. It changes only what differs and keeps your comments, the rest of the file, any part of `connection` you did not change included, and the file's permissions, while a save that changes nothing leaves the file as it was; no copy of the old file is kept. An edit the command line would refuse is refused here, with the reason, and nothing is written. What it would warn of, such as a signing key made for another name, is shown on the review step, or with the run where starting the exchange made the save. Of the connection, opening the file shows the browser only a `webrtc` file's coordination server and relay urls, or an SFTP file's server address, directories, username, host-key fingerprint, and sign-in method, and none of a shared-folder file's folders. A save never writes your partner's pin.
  - Turning the signed receipt off writes `signing.mode: none` and keeps the rest of the signing block. Saving a signed file naming no signing key file, as starting its run does, writes the console's container path, which a run outside the container must change. A file naming the hand-off's placeholder identity gets the same path in its place, as `alcove config set` replaces a signing key file ([Changing your own settings](CLI.md#changing-your-own-settings)); where no key is at that path yet, the save is refused and asks you to create or show your fingerprint first.
- **Close it to author from scratch.** **Close this configuration** drops everything it filled in. The field delimiter of a chosen file stays.
- **An exchange whose invitation is created, or whose run has started, takes no configuration.**

The terms, column roles, and cleaning steps are reapplied to whichever input file you pick. Where the file lacks a column the configuration describes, or the configuration names two record identifiers, the columns step holds what your columns support and the notice names the setting. A second notice names each matching key your file cannot supply, judged as `alcove exchange` judges it, one over a Common ID whose column nothing states included: you can still start the run, but it stops before it connects to your partner. A column your configuration's roles do not name is kept back, as on the command line. The request and what it discloses: [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md#loading-a-configuration-from-the-mount).

Your file's terms are used until you change them here:

- While you leave the terms, column roles, and cleaning steps as your file states them, the review step and the **This exchange** panel show your file's terms and keys, and the matching and sharing step names the columns your file sends. Beyond naming the matching keys your input file cannot supply, the console does not check whether the terms can match it: `alcove exchange` checks that when the run starts, and the console shows its answer.
- Once you change one of them on the steps, the console shows your changed terms and checks them as it does for a new invitation, before **Start exchange** or **Save and make a terms update** saves them. Setting a change back undoes it, unless the notice names a setting the steps could not hold: the start then saves what the steps show, and the review step warns you where your partner holds other terms. To return to your file's terms, choose **Close this configuration** and open it again before you start.
- If opening the configuration again fails, the console shows the terms on the steps and checks them before it creates an invitation.

### Changing the terms with your partner

Edit the terms, or the `metadata` that decides which columns you disclose, in `alcove.yaml`, then open it again. The review step of an opened configuration offers **Make a terms update** while the terms on the steps are your file's and the `.alcove.key` beside it is usable. The console runs [`alcove terms update`](CLI.md#making-an-update) on the `alcove.yaml` and `.alcove.key` in your folder. The command saves the update to a file beside them, named `terms-update-` and the time it was made (UTC), and the console shows the file's name and the update for copying. Send the file, or all of the text, to your partner, unchanged; they apply it with `alcove terms apply "@<file>"`, on their console's review step, or on their exchange's page in the web app.

- The file holds the update, and only its owner can read it. Where the command could not save it, for example because the folder is read-only or another update was made in the same second, the review step says so, shows the command's warning saying why, and still shows the update for copying.

- `alcove terms update` writes the columns you disclose into `linkage_terms.payload.send` where your file leaves it unset, and where it names other columns, replaces them with the columns you disclose. Either way the console shows the command's warning beside the update, then opens the file again, and the steps keep their terms.
- A refusal is shown in the command's own words, with the file unchanged. Fix what it names, open `alcove.yaml` again, and make the update again.
- No update is made while an exchange or a terms apply is running, while the console is saving to `alcove.yaml` or creating an invitation, or when `alcove.yaml` changed since you opened it or the console restarted; **Open alcove.yaml again** reloads it.
- The offer is withdrawn while the terms on the steps differ from your file's: the update states your file's terms, not the steps'. The warning offers **Save and make a terms update** in its place. Where your input file could not supply all of your file's terms, the review step says beside the action that the update uses the terms in `alcove.yaml`.

The update holds your terms and the names of the columns you disclose, and no secret, credential, or connection detail. The endpoint contract is in [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md#making-a-terms-update).

### When your partner's terms change

The console runs `alcove` with no terminal, so a run whose partner changed its terms stops before any linkage key or payload moves, and the run screen shows the change. What is shown, and why the run stops: [CLI.md](CLI.md#when-your-partners-terms-change).

- **For a run of a configuration you opened**, **Apply to alcove.yaml** runs `alcove terms apply --consent-to-terms` on the kept terms, against the `alcove.yaml` and `.alcove.key` in your folder; choosing Apply is your consent ([Applying an update](CLI.md#applying-an-update)). The command line writes the file and its exit code tells the console whether it applied. A warning it prints while applying is shown under the result. **Review updated terms** then reopens the configuration at the review step.
  - Apply is refused, and nothing is written, when `alcove.yaml` changed after you opened it (for `webrtc`, after the run started), or when the run used terms you changed on these pages, or when your partner's proposed terms changed after the run stopped. Apply from the command line, or start over.
  - **Start over** leaves `alcove.yaml` as it was; the next run stops the same way until your partner returns to the agreed terms.
- **For any other run** there is no file to apply the change to: agree on the terms with your partner and start over.
- **A terms update your partner sent you** (made with `alcove terms update`, `alcove update` on Alcove 0.9.0-beta.1, or on their exchange's page in the web app) is applied on the review step of the configuration you opened, where **Make a terms update** is offered. Save the file your partner sent in the folder that holds `alcove.yaml` and choose it there, or paste the update as you received it, whitespace and line breaks included.
  - The review step lists the files at the top of that folder, leaving out folders, dot-prefixed files, and the console's own files; save the file there, then refresh. A link is listed only where it leads to a file at the top of that folder that would be listed itself. A file the console cannot read is still listed, and choosing it says so: check its permissions, or paste the update instead. The console reads a chosen file once, when it checks it, and checks and applies the text it read. Choosing a file empties the paste field, and typing in the field unchooses the file. A file removed after you chose it, or one larger than an update can be, is named as such and nothing is applied.
  - The console runs [`alcove terms apply --dry-run`](CLI.md#checking-an-update-without-applying-it) on it against the `alcove.yaml` and `.alcove.key` in your folder, and lists what the update changes in `alcove.yaml`, as a run stopped by a terms change lists it. Where the command line warns of the update, for example that every exchange under its terms would be refused, the warning is shown below the list; you can still apply. Nothing is written.
  - **Apply to alcove.yaml** is offered only once that list is shown, for the file chosen or the text in the field and the configuration you have open. Choosing another file, choosing the same file again, refreshing the list of files, editing the text, closing the configuration, opening it again, saving settings that change it, or making a terms update clears the list until the console has checked the update again.
  - Choosing Apply runs `alcove terms apply --consent-to-terms` on the text the console checked, so choosing it is your consent to the changes listed. Just before applying, the console checks the update again against `alcove.yaml` as it is then, and applies it only when the list is the same. When it differs, nothing is applied: the review step shows the new list in its place and says the update was checked again; review it, then choose Apply again. A file changed after it was checked is not read again: choose it again to check what it now holds. Once it applies, the console opens the configuration again: review the new terms on the steps and any warning the command line printed, then start the exchange.
  - A refused update changes nothing, and the review step shows the command line's reason, such as an update altered in transit or made for another partnership, in place of the list. Once you have fixed what it names, choose **Check update again**.
  - Nothing is checked or applied while an exchange is running: try once it ends. Nothing is checked while the console is applying an update or otherwise writing `alcove.yaml`. When `alcove.yaml` changed after you opened it, open it again, then apply.

The endpoint contracts are in [SERVER_JOB_SUBPROCESS.md](spec/SERVER_JOB_SUBPROCESS.md#applying-a-partners-terms-change) and [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md#previewing-a-pasted-terms-update) and [the apply that follows](spec/SERVER_JOB_CONFIGURATION.md#applying-a-pasted-terms-update).

## Quick exchange: no invitation

The lobby's "Skip the invitation" card opens a quick exchange, for when both parties agreed on a server or shared folder out of band. Each operator picks their own input file, confirms the linkage terms and sent columns the CLI infers from it, affirms the trust model below, and the console runs the CLI's [quick exchange](CLI.md#quick-exchange) command. Columns sent are every column whose name Alcove does not recognize as a linkage key or an id column ([inference table](EXCHANGE_REFERENCE.md#input-metadata)); header case, edge whitespace, and `-`, `.` or whitespace between words do not matter, so `First Name` counts as `first_name`, but `Given Name` or `E-mail` is sent. To choose the columns sent, use an invitation instead.

- **Linkage strategy:** `cascade` (default) or `single-pass`, which both parties must choose alike; passed to the hand-off as `--linkage-strategy`.
- **Duplicate matches** ([`deduplicate`](EXCHANGE_REFERENCE.md#linkage_termsdeduplicate)): yours alone, off by default; passed as `--deduplicate`. The step names a combination that could not run (both sides under single-pass).
- **It always uses the keys marked less certain** where your file has first name, last name, and date of birth; the preview marks them `(less certain)` ([Rules marked less certain](EXCHANGE_REFERENCE.md#rules-marked-less-certain)). To leave them out, use an invitation.
- **SFTP and shared-folder channels only.**
- **Trust rests entirely on the transport.** There is no shared secret and no application-layer encryption, so the SSH connection or the shared folder's access controls protect the exchange ([Bootstrapping a shared secret](SECURITY_DESIGN.md#bootstrapping-a-shared-secret)).
- **Each party still writes its own self-attested exchange record.**

The confirm step names your record identifier: the first column whose name Alcove treats as an identifier (such as `id`, `client_id`, or `Client ID`), a record number such as `case_number` only when no id column of another kind follows it, and a common ID such as `Medicaid ID` only when it is the file's one id column. With none, the result's first column is `your_row`, numbering rows from 0 ([The result file](CLI.md#the-result-file)). The intent: [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md#the-zero-setup-intent). The argv: [SERVER_JOB_SUBPROCESS.md](spec/SERVER_JOB_SUBPROCESS.md#zero-setup-invocation).

## Authoring the SFTP connection

There is no deploy-time provisioner. One SFTP connection is effective at a time, authored in the console: host, username, folder, the required host-key fingerprint, and a credential.

- **Credential.** **Choose credential file** browses `JOB_SECRETS_DIR`, or your mounted folder when no secrets directory is mounted. A typed reference is a path inside the container, such as `@/secrets/sftp-password.txt`. A file reference is resolved only by the CLI child at exchange time and never passes through the web server.
  - A credential file inside `JOB_DATA_ROOT` is allowed with a non-blocking warning, since that folder is written during the exchange and could be synced. To isolate it, mount its folder read-only as the secrets directory (`-v <that folder>:/secrets:ro --env JOB_SECRETS_DIR=/secrets`).
  - A pasted value crosses the loopback API and is written to a file in the console's own owner-only folder, never the data root or the shared folder.
  - **It is kept while an `alcove.yaml` names it.** Restarting the console, stopping it, or its ending abruptly leaves the file, and so does starting it on another working folder. Beside the file the console keeps the path of the `alcove.yaml` that names it. Any other pasted value is deleted when its connection is cleared or replaced, or when the console stops or next starts: one no `alcove.yaml` came to name, one you replaced, and one whose `alcove.yaml` names another credential.
  - **Where the console cannot tell, it keeps the file.** If you delete the `alcove.yaml`, move it, or leave it unreadable, the credential stays. To have the console delete a credential you are done with, choose another credential for that `alcove.yaml` first, or delete the file yourself.
  - **Move an exchange by copying its folder, then open the console on the copy once** before you delete or change the first. A copy counts only once a console has opened on it after the copy was made.
  - **In a container the file goes with the container**, unless the credential folder is on a volume of its own. The page says so where you paste. For an exchange you will run again, choose a credential file in a mounted folder. To keep pasted credentials instead, mount a named volume that your container's account can write at `/run/alcove`, or at the folder `JOB_SFTP_CREDENTIAL_DIR` names, and give the scheduled run's container the same volume at the same path. A volume serves one running console at a time, or one console deletes a credential you pasted into the other and have not saved yet; the scheduled run's container can share it, because it deletes nothing.

    A container run with `--user` needs a new volume given to that account first, or the console does not start. The console commands that use `--user` set `JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials` ([The user the image runs as](DEPLOYMENT.md#the-user-the-image-runs-as)), so for a volume named `alcove-credentials` at that folder, run this once:

    ```sh
    docker run --rm --user 0 --entrypoint chown -v alcove-credentials:/tmp/alcove-sftp-credentials docker.io/gumdi/alcove:latest -R "$(id -u):$(id -g)" /tmp/alcove-sftp-credentials
    ```

    Then start the console with the same `-v alcove-credentials:/tmp/alcove-sftp-credentials`. Only where `JOB_SFTP_CREDENTIAL_DIR` is not set, put `/run/alcove` in place of `/tmp/alcove-sftp-credentials` in both commands.
- **Sign-in method.** A private key takes an optional passphrase, under **Key passphrase**. It is chosen, typed as a reference, or pasted as the credential is, and everything above about a credential's file or pasted value holds for it. A password takes an optional toggle to answer the server's login prompts with it (`--server-keyboard-interactive`). A companion set against the other method is refused at the form.
- **Separate folders.** A server with distinct drop and pickup folders takes **Use separate folders**, the console's form of `--outbound-path`: **Folder your partner writes to** and **Folder you write to**, both required, which must differ. They need retain mode, so **Keep every exchange file** is on and cannot be turned off while the connection has both. Going back to one folder brings back your own choice.
- **Host-key fingerprint.** Required, and entered as the value itself; the console never asks you to trust a key during a run. **Read fingerprint from server** fills the field from the key the server presents, without sending a credential. It reads the key over the same network the exchange uses, so compare it with the value the server's operator published before you use it. A quick exchange, which has no shared secret, also asks you to confirm that you checked the fingerprint against a source other than this connection. To stage a rotation, list the old and new fingerprints together. Trust behavior: [SFTP host-key trust](CLI.md#sftp-host-key-trust).
- **Quick exchange limits.** A folder that is `/` or has a `.` or `..` part is refused, since the `sftp://` URL cannot state it; a saved connection with such a folder cannot run a quick exchange until edited.

The connection is held in memory until you clear it, open an SFTP invitation on the accept screen, or restart the console. The next invitation, the next acceptance, and the next quick exchange reuse it. A run of an invitation the console created or accepted, and each retry, uses the connection its `alcove.yaml` names. If you change the connection after accepting an invitation, the next try writes the change into an `alcove.yaml` that the acceptance wrote. An `alcove.yaml` that was already in your working folder keeps its own connection, so change its connection in the file ([Accepting an SFTP or shared-folder invitation](#accepting-an-sftp-or-shared-folder-invitation)). An invitation you created keeps the connection it was created with, and clearing the console's connection changes neither. Opening an SFTP invitation clears it, with any pasted credential, once the invitation is reviewed and reaches the review step; an invitation refused leaves it.

The container needs network egress and DNS to the server's host and port; how to confine it to that endpoint is in [Restricting the container's outbound network access](DEPLOYMENT.md#restricting-the-containers-outbound-network-access). The request and validation rules: [SERVER_JOB_CONNECTIONS.md](spec/SERVER_JOB_CONNECTIONS.md#authoring-the-sftp-connection).

## Running a WebRTC exchange

Choose **over WebRTC, run here** on the review step to have the console's `alcove` connect to your partner, who accepts in the web app or with `alcove accept`. Set the coordination server beside that choice:

- **The address starts empty.** Type a coordination server's `wss://` address, or a web app's `https://` address, from which the console reads `/alcove.json` as `alcove invite` does.
- **Use the Alcove web app's server** fills in `https://psi.alcoveproject.org`: your partner accepts there, and both computers contact its coordination server. What it observes: [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe).
- **A web app's address gives a link to share**; a coordination server's own address gives the invitation as text only. Neither links to this console.
- **A `ws://` address is allowed**, for a server on this machine; the card notes that it is not encrypted. The invitation does not record the scheme, so your partner's side connects over `wss://`.
- **A server on this computer or local network is named as such**, since a partner elsewhere cannot reach it.

**A relay is set beside the coordination server.** Opening `/relay` starts a new invitation. **Set a relay** opens fields for TURN servers, a WebSocket relay, and a relay registrar with its exchange id; **Done** closes them, and the line then names the relay with **Change** and **Remove**. With no relay, the run connects directly, and a network that blocks direct connections on either side stops it.

- **TURN:** one `turn:` or `turns:` url per line, such as `turns:relay.example.org:443?transport=tcp` ([`connection.turn`](EXCHANGE_REFERENCE.md#connectionturn)). A url with a user, password, or query parameter other than `transport` is refused; each run presents a credential derived from the shared secret. The run's `alcove.yaml` lists each as a url-only `connection.turn` entry, and the invitation names them for your partner.
- **Registrar:** for a relay running the reference registrar ([infra/relay/README.md](../infra/relay/README.md#the-registrar)), set its `https://` address and an exchange id; the run's `alcove.yaml` names them as [`connection.relay_registrar`](EXCHANGE_REFERENCE.md#connectionrelay_registrar), and each run registers its rotated key. The review step states the enrollment: after **Create invitation** writes `alcove.yaml` and `.alcove.key`, and before your partner connects, run `alcove relay enroll` in that folder with the relay-owner token ([Registering the relay key at your relay](CLI.md#registering-the-relay-key-at-your-relay)). With no registrar, the relay's owner registers the key.
- **WebSocket relay:** one `wss://` url, such as `wss://relay.example.org/relay` ([`connection.websocket_relay`](EXCHANGE_REFERENCE.md#connectionwebsocket_relay)), with or without TURN urls. The run dials it as it starts and moves onto it only when no other connection opens ([A WebSocket relay of your own](CLI.md#a-websocket-relay-of-your-own)). It needs the exchange's key enrolled too; a registrar needs a TURN url beside it, so a WebSocket relay set alone is enrolled by its owner.
- Only invitations you create use this relay.

The container needs outbound access to the coordination server, to a STUN server (the command line's default unless set), to each relay and registrar set, and to your partner's computer; the full list is in [Network requirements](DEPLOYMENT.md#network-requirements).

The address and relay are held in memory, without credentials, until you clear them or restart. **Create invitation** rereads them; if they changed since the page showed them, no invitation is created. A run uses the server and relay its invitation's `alcove.yaml` names. Contract: [SERVER_JOB_CONNECTIONS.md](spec/SERVER_JOB_CONNECTIONS.md#the-coordination-server).

**Create invitation** runs `alcove invite` over an `alcove.yaml` naming that server and relay ([Creating an invitation](#creating-an-invitation)).

- **Accepting a WebRTC invitation writes the files when the run starts.** They stay when you discard the run.
- **An open SFTP or shared-folder configuration withholds this choice**; an open `webrtc` configuration selects it ([Opening a configuration from your folder](#opening-a-configuration-from-your-folder)).

## Creating an invitation

**Create invitation**, on the review step, creates the invitation with `alcove invite`, as you would on the command line, for an SFTP, shared-folder, or WebRTC exchange, then runs the exchange in this console with `alcove exchange`. The console writes your settings as `alcove.yaml` in your working folder, then runs `alcove invite` over that file and your input file, for the lifetime the review step sets. `alcove invite` writes `.alcove.key` beside it, readable only by the console's account, and prints the invitation the console shows you. With a signed receipt chosen, the invitation states your signing key's fingerprint, which your partner pins when they accept. Starting the run then runs `alcove exchange` on those two files. Until your partner connects, `.alcove.key` holds the invitation's shared secret; once they connect, the exchange replaces it and records your partner's fingerprint in `alcove.yaml`, so the same folder runs again with `alcove exchange` ([Graduating to a scheduled run](#graduating-to-a-scheduled-run)).

Every setting on the review steps reaches `alcove invite` through `alcove.yaml`, and the invitation names what `alcove invite` names for that file ([Offline invitation](CLI.md#offline-invitation)):

- **SFTP:** the connection you authored, with its username and credential reference; the invitation names its host, port, and directory, never the username or credential.
- **Shared folder:** the mounted shared folder, or the inbound and outbound pair. The invitation names each folder as your partner knows it (`JOB_RENDEZVOUS_NAME`, or the mount point's last segment), never the container's paths.
- **WebRTC:** the coordination server and relay ([Running a WebRTC exchange](#running-a-webrtc-exchange)).

What `alcove invite` does with the files:

- **When `alcove invite` refuses, no invitation is created.** The console removes the `alcove.yaml` it wrote, never a file that was already in the folder, and shows what `alcove invite` said. Any option that message names is one the console sets from the review steps, so check the terms, the columns, and your input file, then choose **Create invitation** again. Over an `alcove.yaml` that was already there, follow the message instead: the settings are that file's. If the console could not remove a file it wrote, it names that file; remove it before you choose **Create invitation** again.
- **The invitation is also offered as a file.** **Download invitation.txt**, beside the invitation's text or link, saves it through your browser as `invitation.txt`, the file `alcove accept "@invitation.txt"` reads and your partner's console or web app can open. The file holds the invitation's one-time secret: send it only to your partner, and delete it once it is sent.
- **The invitation expires as it does on the command line.** `.alcove.key` records when the invitation expires, and a run or a retry after that time is refused. Move `alcove.yaml` and `.alcove.key` out of the working folder, then create a new invitation to continue.
- **Files already in your working folder are used as `alcove invite` uses them.** The console runs `alcove invite` on the folder as it is, and the command writes into the files what it writes on the command line:
  - An `alcove.yaml` already there is not replaced, so the invitation takes that file's terms and settings, not those of the review steps, and the console says so beside the invitation. The terms and transport shown beside the invitation, and the accept kit for your partner, are the ones the invitation states; how long the run waits for your partner is set by that file. `alcove invite` writes the invitation's secret beside it in `.alcove.key`, or saves it in the `key_store` the file names and writes no `.alcove.key`, and records in `alcove.yaml` what it records on the command line, such as the columns you send. What it wrote stays when a run then does not start, and when you discard the run.
  - The terms are the file's, so the matching and sharing step shows them read-only, before you create the invitation and after, with **Continue to review & create**, in place of the controls that edit them, and offers no cleaning, matching-key, or agreement settings. A problem those settings would raise is not listed and does not hold **Create invitation**. The first step does not check whether your input can be matched; `alcove invite` does when you choose **Create invitation**.
  - Before you create the invitation, the review step shows that file's connection and settings in place of the choice of how the exchange runs, the SFTP connection and coordination server, and the file handling, connection tuning, diagnostics, and receipt cards, with the line "This invitation uses the terms, connection, and settings in the alcove.yaml in your working folder, not the ones on these steps." A setting the command finds a problem with, such as a placeholder still in the file, has that problem under it, in the words `alcove config show` prints. The console reads them by running [`alcove config show --json`](CLI.md#showing-a-configurations-settings) on the file when the step opens. Where the command refuses the file, its reason is shown in their place: fix `alcove.yaml`, then open the step again. **Create invitation** runs the command again, and where it refuses the file, no invitation is created and nothing is written. The invitation is created over the file even with no connection or coordination server set up in the console. A problem the step shows holds **Create invitation**, and so does a shared-folder file on a console with no shared folder mounted, which the run would refuse: the step says so beside the action, and no invitation is created. Start the console again with the shared folder mounted at `/rendezvous` ([Running the container](#running-the-container)), then create the invitation. Until the console has reported its shared folder, the step says it is checking it and holds **Create invitation**. A console with separate inbound and outbound folders runs the file on the file's own retain mode.
  - The exchange runs here on the file's `connection.channel`, as `alcove config show` lists it, not on a channel chosen on the steps. A WebRTC invitation made over the file is shown as text only, with no link: the file names its coordination server by address, or names none, and neither names a web app to open a link in, so `alcove invite` prints that invitation as text too.
  - **Create invitation** runs `alcove invite` over the working folder as it is when you click, so an edit to `alcove.yaml` is what the invitation uses. The step reads the folder again when you return to this page from another window, and keeps what it showed where that read gets no answer. An `alcove.yaml` the console wrote for an invitation you made on this page is its own, not one already there: the steps keep their own settings beside it.
  - A `.alcove.key` already there makes `alcove invite` refuse, and the console shows its reason. This includes the files of an invitation the console created earlier: your partner can still use that invitation.
  - To run the exchange set up there, choose **Open configuration in my folder** on the first step of a new exchange. To start a new exchange instead, move the files out of the folder. Keep the `.alcove.key` you move: the exchange it belongs to cannot run without it.
- **Trying again continues the folder's exchange.** **Keep waiting** and **Try again** run over the files of the invitation the console created, only while `alcove.yaml` is as this invitation's last run left it and `.alcove.key` is either as that run left it or still holds the original secret. A file you swap in while a run is in progress cannot be told apart, and a retry runs over it. If both files are gone from the folder, the run is refused: create a fresh invitation and send your partner the new one.
- **A working folder the console cannot write** stops the invitation before it is created.
- **After a restart, trying again is refused**, since the console's record of the invitation was in memory. Run the folder with `alcove exchange`, or move the files out before you create a new invitation.
- **Discarding a run leaves the invitation's files in the folder**, with its shared secret in `.alcove.key`, so you can still run it with `alcove exchange`. A new invitation is refused by `alcove invite` until you move them out.

A WebRTC exchange offers no file-handling settings and no check interval.

### Checking the relay

The console can run `alcove relay check` ([Checking the relay of a WebRTC exchange](CLI.md#checking-the-relay-of-a-webrtc-exchange)) over the `alcove.yaml` and `.alcove.key` in your working folder, to learn whether the TURN relay a run uses gives this container a relay address, and whether each WebSocket relay a run dials admits it. It is offered:

- **Before a run**, under an open `webrtc` configuration that lists a TURN server.
- **After an attempt that failed or that your partner did not join**, beside **Try again** and **Keep waiting**.

It is never offered while a run is in progress, and the console refuses to start one while an exchange is running over those files or another check is running.

- **Nothing is contacted until you start the check.** **Check relays** first lists the hosts the check contacts, and the relays the configuration names that it does not contact and why. **Start check** runs it. If `alcove.yaml` changed since the hosts were shown, the console contacts nothing and says so: review the hosts, then start the check again.
- **The result is in the command line's words**: each check with what it found, what that means, and what to do. Where the relay's registrar refused the key, the console omits the registrar's own answer; run `alcove relay check` in the working folder to see it.
- **The WebSocket relay is checked too**, where the configuration names one, and its answer is shown beside the TURN relay's. A configuration whose only relay is a WebSocket relay is offered the check after a failed attempt, not before a run, since the offer before a run follows the configuration's TURN servers.
- **A relay that does not answer is reported after 30 seconds.** A check still running after 45 seconds is stopped, and the console says so.

Contract: [SERVER_JOB_CONNECTIONS.md](spec/SERVER_JOB_CONNECTIONS.md#checking-the-relay).

### Accepting a WebRTC invitation

A WebRTC invitation from the web app or from `alcove invite` is accepted on the console as `alcove accept` accepts it; the console's `alcove` runs the exchange.

- **The invitation names the coordination server**, shown under **How this console connects**. The console connects over `wss://`, unless it already holds that same `ws://` address as a test server, which it then shows as not encrypted. Where an `alcove.yaml` in your working folder names a different coordination server, the exchange runs through that one, and the page warns you and names both servers.
- **The invitation's relay is used as `alcove accept` uses it**: its TURN and STUN servers, with a derived credential, and enrollment at its registrar before connecting when the run uses that relay ([the stated limit](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator)). Where an `alcove.yaml` in your working folder names a relay of its own, the run chooses between that one and the invitation's as `alcove exchange` does, and the page says which it uses. With no relay named, the run connects directly, and where a network blocks that connection, the exchange can connect only through a relay your partner's computer uses.
- **Allowed relays** appear where the invitation names a TURN server or WebSocket relay: **Set Allowed relays** takes one relay host per line, with a port where needed ([`connection.allowed_relays`](EXCHANGE_REFERENCE.md#connectionallowed_relays)). They start unset for every invitation, including after a reload. While set, the terms mark each of the invitation's relays kept or left out; **Continue** takes the list, and a retry over this invitation's files writes it into their `alcove.yaml`, removing `allowed_relays` when the field is empty. Where the invitation was taken into an `alcove.yaml` already in your folder, no run or retry writes the list into that file. Where the list cannot be written, the exchange does not start and the alert shows its reason.
- **Starting the exchange sets the console to the invitation's server**, replacing your own coordination server and relay. Invitations you create afterwards use that server but not the invitation's relay, and offer no link until you set a web app's address again.
- **Starting the exchange runs `alcove accept --consent-to-terms --no-run`** in your working folder, as you would on the command line, with your name as `--identity`, your file's delimiter as `--csv-delimiter`, and `--deduplicate` where several of your records may match one of your partner's. It checks the invitation against your file and writes `alcove.yaml` (with `role: acceptor` and the relay as `invitation_relay`) and `.alcove.key`. Until it finishes, the page asks you to stay on it, since the exchange cannot yet be found again from the recovery panel.
- **Files already in your working folder are used as `alcove accept` uses them** ([Existing files](CLI.md#existing-files) and [Taking a new invitation into a kept configuration](CLI.md#taking-a-new-invitation-into-a-kept-configuration)). The console runs `alcove accept` on the folder as it is, and accepting changes the files you kept:
  - With an `alcove.yaml` there, the console checks the invitation with `alcove accept --review-only` over that file and the key beside it, and the accept page shows what `alcove accept` reports accepting would change before you consent: where a key is stored beside the file, the invitation's secret replaces it, and a partner fingerprint the invitation states replaces the one on file or is written as the first. The records the command refreshes, such as the relay and the retain mode, are written into `alcove.yaml`. The page also shows the file's own columns sent, allowed relays, and signing, which govern the run, and its `linkage_terms.identity` and `linkage_terms.deduplicate`, read-only, as [`alcove config show --json`](CLI.md#showing-a-configurations-settings) lists them, and offers none of the review steps' name, duplicate matching, columns, cleaning, receipt, or Allowed relays, since the file keeps its own. A file the command cannot take the invitation into, for example one whose terms differ, is refused at that check. The check runs when the console reads the invitation and, where an `alcove.yaml` was there then, each time the accept page opens or is reloaded and after **Turn on signed receipts** has made your signing key. An `alcove.yaml` you add after the console read the invitation is not checked, one you change or remove while the page is open is not checked until you reload it, and accepting takes the invitation into the folder as it is when you consent. The identity and deduplicate shown are read when the review and consent steps open and when you return to the tab, so an edit made after the last read is not shown until the next one.
  - Starting the exchange then runs `alcove accept` with the same files, without `--identity` or `--deduplicate`: the file's `linkage_terms` names you and sets duplicate matching. The file keeps its own connection and settings, and the console writes none of yours into it. The exchange runs over that file: it signs a receipt where that file signs one, and the scheduled-run hand-off describes it. Once the exchange starts, the console says beside it that the invitation was taken into the files already in your folder.
  - Where the `alcove.yaml` names a `key_store`, `alcove accept` saves the invitation's secret there and writes no `.alcove.key`.
  - With only a `.alcove.key` there, `alcove accept` refuses.
  - What `alcove accept` wrote into your files stays when the exchange then does not start, and when you discard the run, as on the command line: you consented to it as the accept page showed it. On a refusal, the alert shows its reason and says what to do with the files.
- **The console then writes your other choices into that `alcove.yaml`**, as `alcove config set` would on the command line ([Changing a setting](CLI.md#changing-your-own-settings)): your columns and cleaning, the result columns, the receipt and signing, the key's maximum age, the connection tuning, the Allowed relays, and `secure: false` for a `ws://` server. The exchange then runs over the two files, and the run shows what writing them warned of.
- **When `alcove accept` refuses**, the alert shows the reason. **Back to your columns** returns to your columns and file. Where the reason is the invitation, such as an expired one, ask your partner for a new invitation, then choose **Start over with a fresh invitation** to accept it.
- **Once the invitation is accepted, its files stay in your working folder**, as they do on the command line. The console removes neither when the exchange does not start, when it fails, or when you discard it. What a stopped `alcove accept` had already written stays too. To be rid of the files, delete them from the folder.
- **Trying again runs `alcove exchange` over those files** and does not accept a second time. If you go back and change your columns or settings first, the console writes the change into `alcove.yaml` before the run; a setting you clear goes back to what `alcove accept` wrote. A corrected SFTP connection is written the same way: only what you changed in the server, sign-in, directories, or host-key fingerprint. A partner fingerprint already saved there is kept.
- **When your choices cannot be written into the file**, the alert shows the reason and the exchange does not start. Choose **Back to your columns**, change them, and start the exchange again.
- **When the console's coordination server is not the one the files name**, for example after a change in another tab, the exchange does not start and your choices are not written. The console checks this before every run over the files, a retry included.

The consent and columns steps are those of an SFTP or shared-folder invitation, without the file-handling settings, the check interval, or the leftover-file sweep.

## Opening an invitation file

The start page takes an invitation as a file as well as pasted. Save the file your partner sent, such as the `invitation.txt` that `alcove invite > invitation.txt` writes, at the top of your working folder, then choose it under **Or choose the invitation file your partner sent**.

- **The list** holds the files at the top of your working folder, leaving out folders, dot-prefixed names and the console's own files. Refresh it after saving the file.
- **Choosing a file** has the console read it once and check it with `alcove accept --review-only` ([Reviewing an invitation without accepting it](CLI.md#reviewing-an-invitation-without-accepting-it)), then hand the page only the command's review of it. The console keeps the text the command reviewed, unread, until the invitation is accepted. A file holding the invitation, as **Download invitation.txt** writes it, is read, wrapped across lines or not, and so is a saved message with the invitation link among other text, such as the message the web app offers to send. Text after the link on the same line, or on the line right after it with no blank line between them, runs into the link and is refused as a cut-off link. A file with two different links is refused too. In either case, copy just the link and paste it instead. No other text of the file reaches the page. The accept page shows that review, and `alcove accept` decodes the kept text when the exchange starts. A file that is not an invitation, one whose code is not a whole invitation, one the console cannot read, or one too large to hold an invitation is refused with what to do, and its text stays in the console. An invitation the command refuses, such as an expired one or one made by a newer Alcove, is refused with the command's reason. Contract: [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md#reading-an-invitation-file).
- **A pasted invitation** is checked the same way: **Review invitation** runs `alcove accept --review-only` on the text you pasted, and the page opens the invitation only where the command takes it. The field cannot be edited while the command runs. Contract: [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md#reviewing-a-pasted-invitation).
- **The accept page** shows the invitation as the command reviewed it, decoding nothing itself: opened from the start page, it shows the review the start page had, and the command runs again only where an `alcove.yaml` is in your folder, so the page shows that file as it is now; opened from an invitation link, the console runs `alcove accept --review-only` on the invitation in the link. The page shows the terms, expiry and connection the command states. Where the command states that every exchange would be refused, because the legal agreement has expired, neither party expects a result, or an `alcove.yaml` in your folder does not agree on who gets it, the page warns with the reason and the settings to change before you consent. You can still accept, but the exchange stops with that reason until the terms are corrected. An invitation the command refuses is shown with the command's reason instead. The console keeps a reviewed invitation until its exchange starts or the console restarts. After either, `alcove accept` refuses the same invitation while its files are in your working folder, so choose **Open configuration in my folder** to run them ([Opening a configuration from your folder](#opening-a-configuration-from-your-folder)). If its files are not there, open the invitation again from the start page.

## Accepting an SFTP or shared-folder invitation

An SFTP or shared-folder invitation is accepted on the console as `alcove accept` accepts it, then the console's `alcove` runs the exchange. The console composes neither file.

- **Starting the exchange runs `alcove accept --consent-to-terms --no-run`** in your working folder, with your name as `--identity`, your file's delimiter as `--csv-delimiter`, and `--deduplicate` where chosen, as for a WebRTC invitation, and with your side of the connection as a URL and flags. It checks the invitation against your file and writes `alcove.yaml` and `.alcove.key`. Files already in your working folder are used as for a WebRTC invitation ([Accepting a WebRTC invitation](#accepting-a-webrtc-invitation)): an `alcove.yaml` there keeps its own connection, whatever this console holds, and the accept page offers no file-handling settings for it.
- **Your side of the connection is the one this console holds**, given as the URL and flags of an online acceptance on the command line ([Online acceptance](CLI.md#online-acceptance)); `--no-run` means nothing is contacted yet. On SFTP the URL names the server and directory of the connection you set up, and the flags give its username, credential reference, and host-key fingerprints. On a shared folder the URL names the folder mounted on this console, or for an inbound and outbound pair the inbound folder, with the outbound one as `--outbound-path` and `--retain-files`.
- **The connection written is the one this console holds.** Its server and folders are yours, whatever the invitation names: one folder of yours is passed with `--keep-url-folder`, so it serves both directions, and a pair of yours is written as your pair ([Online acceptance](CLI.md#online-acceptance)). From the invitation, the written connection takes only the file-handling settings it requires and, where it names your SFTP server, its SFTP relay as `sftp_relay`, which the CLI does not use.
- **The accept screen takes an invitation over its own channel.** An SFTP invitation runs on an SFTP connection you set up. A shared-folder invitation runs on the shared folders mounted on this console.
- **The SFTP connection form starts from the invitation, and you can change every field in it.** The server, port, and directory start as the invitation names them; where it names separate inbound and outbound directories, they start from your side, so you read from the directory your partner writes to. The server address starts trimmed, and blank unless every character in it is printable ASCII. A directory starts blank where it has a control character, a line or paragraph separator, an invisible formatting character such as a zero-width space, a lone surrogate, a character that shows as nothing, such as a variation selector, or whitespace at its start or end, so the field shows what the form saves; the form says when it left a field blank, and you type it yourself. A letter that only looks like another, or a symbol drawn as a blank, is not caught, so check the server and directories with your partner. The exchange uses what you save, and nothing is replaced afterwards.
- **Where your folders cannot meet your partner's, the screen warns** and changes nothing. Separate folders of yours against an invitation naming one stop the exchange at `alcove accept` unless the invitation keeps its exchange files ([Online acceptance](CLI.md#online-acceptance)), and the warning says so.
  - On SFTP, when you use one directory and the invitation names two, or two against its one. The warning has a button that puts the invitation's directories back into the form; you still save it yourself. Where one of those directories starts blank, the warning asks you to type it instead.
  - On a shared folder, when the console has one folder and the invitation names two, or two against its one. It names the mount to add, the variable to unset, or the invitation to ask for.
- **The accept screen turns away a shared-folder invitation on a console with no shared folder mounted.**
- **An SFTP directory of `/`, or one with a `.` or `..` segment, cannot be accepted on the console**: it has no `sftp://` form, so the exchange stops before `alcove accept` runs, and nothing is left in your folder. Ask your partner for an invitation that names another directory, or accept this one with the command line's offline form ([Offline acceptance](CLI.md#offline-acceptance)).
- **The console then writes your other choices into that `alcove.yaml`**: your columns and cleaning, the result columns, the receipt and signing, the key's maximum age, the file-handling settings, the check interval, and the connection tuning. The exchange then runs over the two files.
- **A refusal, a retry, and a discard work as for a WebRTC invitation** ([Accepting a WebRTC invitation](#accepting-a-webrtc-invitation)): once the invitation is accepted its files stay, and trying again writes your changes into `alcove.yaml` and runs over them.
- **A retry uses the SFTP connection in that `alcove.yaml`**, not one you set on the console since. The run warns you where the two differ. To use another connection, edit it in the file, then choose **Open configuration in my folder**.
- **A pasted SFTP credential is kept while these files name it**, as for an invitation the console created ([Authoring the SFTP connection](#authoring-the-sftp-connection)).

A retry runs over these files while they are as the last run, or the console's last change, left them. The scheduled-run hand-off is these files ([Graduating to a scheduled run](#graduating-to-a-scheduled-run)). Contract: [SERVER_JOB_SUBPROCESS.md](spec/SERVER_JOB_SUBPROCESS.md#accept-invocation).

## Choosing how the exchange handles its files

Every flow that runs an SFTP or shared-folder exchange offers "How files are handled", collapsed by default. It holds the CLI's file-handling settings:

- **Keep every exchange file** (retain mode, `--retain-files`) leaves the exchange's files as a permanent transcript in the shared folder -- on SFTP the remote directory, on a shared folder the folder your partner also holds. Nothing removes it afterwards. It also turns on timestamped filenames and **Lockless rendezvous**, which it requires. Over separate folders on SFTP, and on any accept over separate folders, it is on and cannot be turned off: the console passes `--retain-files`, since the CLI takes a separate outbound folder only in retain mode.
- **Timestamped filenames** and **Lockless rendezvous** (acknowledgement files instead of a lock file) can each be set alone, for a sync tool that cannot create a file exclusively or pass a deletion on promptly.
- **A name for this side** labels every file this party writes; the two sides must differ, and it needs timestamped filenames.
- **Write files without renaming them** (`--write-without-renaming`) is for a server that does not allow renames; it is safe only where the folder never passes a partly written file to your partner ([Setting `write_without_renaming`](EXCHANGE_REFERENCE.md#setting-write_without_renaming)). Your partner need not set it.

Retain mode and lockless rendezvous must match on both sides; a mismatch stops the exchange when the two sides meet. The console states this when you turn retain mode on and blocks a combination the exchange would reject. With retain mode on, a later exchange can reuse the shared folder: the run ignores the files an earlier one kept, as long as each run writes new file names. A fixed name for this side repeats the same names, so leave it blank or give `peer_id` date and time fields in a configuration file, such as `site-%Y%m%d%H%M%S`. Without retain mode, an exchange starts from a folder holding no exchange files, or clears them first with the sweep below. The settings: [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#sftp-and-shared-folder-options).

## Tuning the connection

"Connection tuning", also collapsed, holds the CLI's connection settings. A blank field takes the default its placeholder shows; the defaults are in [Shared options](EXCHANGE_REFERENCE.md#shared-options) and [SFTP and shared-folder options](EXCHANGE_REFERENCE.md#sftp-and-shared-folder-options).

- **How often to check for your partner's files** -- the poll interval. Not offered for WebRTC.
- **How long to wait for your partner** and **how long to wait for each connection attempt** -- the peer and connect timeouts. The connect timeout is per attempt. Neither may exceed about 24 days.
- **How many times to retry a failed connection** -- the reconnect budget.
- **Ignore files older than**, and **Never ignore** -- applies when exchange files are kept: an unanswered file an earlier attempt left, yours or your partner's, is ignored once it is older than this, so a run can start. **Never ignore** turns that off. Blank takes this side's partner wait; it may not exceed about 24 days. Not offered for WebRTC. See [Directory exclusivity](EXCHANGE_REFERENCE.md#directory-exclusivity).
- **Open a new connection for each check** -- SFTP only; for a server that limits how long a connection may stay open. It is this side's choice alone.

Checking more than once a second, and a new connection per check at an interval under a minute, each draw a notice, not a block. These settings pass into the scheduled-run hand-off. Flags: [CLI.md](CLI.md).

## Diagnosing a run that misbehaves

"Diagnostics and recovery", collapsed, applies to the next run only:

- **Record a detailed log of this run** runs the CLI at its most detailed log level and offers the log as a download beside the run's results or failure, and on the reconnect panel. The log can name your partner, the linkage keys, and the columns; treat it like the results. Discarding the run removes it.
- **Clear leftover exchange files before starting** is `--sweep-exchange-files`: before the run meets your partner, the CLI deletes the exchange's own leftovers -- hellos, locks, acknowledgements, messages -- and nothing else. The console asks you to confirm no other session is using the folder. A run that reports its transport close did not finish says so beside its result, and the next run needs this sweep.

A directory holding a **retain-mode transcript** refuses the sweep. The console says so before you start and names the command-line escalation, `--sweep-exchange-files --force-retain-sweep`, which deletes the transcript permanently; it offers no one-click version. The CLI's reason appears in a detailed log.

## Signing a receipt, and noting where the result is filed

"Receipts and record keeping", collapsed, holds two audit settings. Every exchange already writes an unsigned record of what it did. Custody of the signing key is described in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#custody-and-persistence), and its container mounts in [Mounting the signing key](DEPLOYMENT.md#mounting-the-signing-key).

- **What this exchange produces.** "No receipt", or a **signed receipt** (`signing.mode: certificate`): both parties sign the same statement of the agreed terms, so a third party given both signing fingerprints can check later that both agreed to them. It does not show which records were sent, how many, or when. Choosing the signed receipt makes your signing key if there is none, in the [default place](#where-your-signing-key-is), and shows its fingerprint: send it to your partner, so they can check that the key is yours.
  - Where the exchange has no name for you yet, the card says so and makes nothing: fill in **your name**, then choose **Create or show my fingerprint**.
  - Until the console has reported on your shared folder, choosing the signed receipt makes nothing; the key is made once the report shows nothing against it. If that report cannot be read, choose **Create or show my fingerprint**.
  - Where the shared folder is or contains the folder your key would be made in, the card warns you and makes nothing. For a shared-folder exchange the console makes no key there at all, and says where to put it instead ([A signing key in a shared folder](#a-signing-key-in-a-shared-folder)).
  - A shared folder you mounted, or named in `JOB_RENDEZVOUS_DIR`, is checked for every exchange, SFTP and WebRTC included. For one of those, **Create or show my fingerprint** makes the key there anyway.
  - Where the console reports a problem with your two shared folders, it cannot check whether they hold your key's folder. Unless it can tell that your key goes elsewhere, the card warns you and makes nothing until you fix the problem or choose **Create or show my fingerprint**.
  - If you set no shared folder, the console uses your working folder as the shared folder, and the card warns you for a shared-folder exchange only, where your key would be in it.
  - The folders a shared-folder `alcove.yaml` you opened names are checked too.
  - An `alcove.yaml` you open with signed receipts already on makes nothing by itself. Neither does choosing the signed receipt for one that names a signing key file of its own.
- **Accepting an invitation from a partner who signs receipts.** The review step says that the exchange is refused unless you sign them too. If your signing key is at its default place, the step shows the file, its name, and its fingerprint, and you go on with nothing to tick; it warns you where that folder is, or may be, shared with your partner. If there is no key there, tick **Turn on signed receipts** to go on: the last step then opens these settings with the signed receipt chosen, and makes your key by the rules above. If you have a signing key anywhere else, use it, because a partner who trusts your first key refuses a second. If you do not want to sign, stop at the review step: the invitation is not used, so you can accept it later.
  - With an `alcove.yaml` already in your working folder that does not sign, the step shows the key accepting turns signing on with, as `alcove accept` finds it. If there is none, **Turn on signed receipts** is a button. It makes your key for the name that file states and shows its fingerprint, and accepting then turns signing on in the file.
  - Where the console can tell that your key's folder is shared with your partner, the step says so beside the button: a partner who can read the key can sign as you. For a shared-folder exchange it also says that the console makes no key there, and where to put it instead.
  - Otherwise, where the file exchanges over a shared folder, or your key's folder may be shared with your partner, the step says beside the button to check the folder first.
  - Where the file names a signing key file, where its name cannot be read, or until the console has reported on your shared folder, the page shows the `alcove config set signing.mode=certificate` command instead of the button. Run it, then open the invitation again.
- **The receipt** is written as `alcove-receipt-<time>.json` with the run's files and offered as a download beside the result, beside a failure (the receipt is written before the result, so it can survive a failed write), and on the reconnect panel. A run that produced none says so. Discarding the run removes it.
- **Where your signing key is kept** (`signing.identity_file`): the default, the file your opened `alcove.yaml` names, or a file you pick in the secrets directory ([Where your signing key is](#where-your-signing-key-is)). Changing the location clears the fingerprint shown.
- **Your fingerprint** shows the key's fingerprint. Its button runs the `alcove signing fingerprint` that choosing the signed receipt ran, so it shows the same value again, or tries again after a failure.
- **Upgrade your signing key** appears under your fingerprint for a key that does not sign with ML-DSA-87, made by an earlier version of Alcove or in the `-fips` image, where `alcove signing fingerprint` in the console reports that it can add that. It does not appear where it cannot.
  - At the default location, **Upgrade my signing key** runs [`alcove signing fingerprint --upgrade`](CLI.md#upgrading-to-ml-dsa-87). A shared-folder exchange does not run it for a key in a folder that exchange shares. The card then shows the replaced fingerprint and the new one, says that a partner who pinned the replaced one accepts the new one on its next exchange with you, and tells you to delete every other copy of the replaced signing key file.
  - At any other location, the card shows the command to run for your system instead, naming the file, with its folder mounted writable for that run, since the console reads that location rather than writing it.
- **Your partner's fingerprint** is shown, not entered: it comes from the invitation you accept, the `alcove.yaml` you open, or your partner's first exchange.
  - The card and the closed section state where the fingerprint came from (the invitation you accepted or the `alcove.yaml` you opened), or that there is none yet.
  - Accepting an invitation that states your partner's fingerprint pins it in `alcove.yaml`, and a save of your settings keeps it.
  - With nothing pinned, the run pins the certificate your partner presents and reports its fingerprint.
  - A pin adopted at first contact is saved to `alcove.yaml` in your working folder by a WebRTC exchange, an acceptance, a run of an invitation created here, and a run of an `alcove.yaml` you opened.
  - Once pinned, any other certificate, or none, is refused before a linkage key or payload row is sent; the run screen names the check that stopped it. For a changed certificate that passes its self-signature and name checks, the run screen shows both fingerprints, the pinned one and the presented one. Before you change the pin, ask your partner for their fingerprint and check it against the presented one. If they made a new key and the presented fingerprint is theirs, choose **Trust presented fingerprint**: the console writes that fingerprint into the `alcove.yaml` in your working folder, as `alcove config set` would, and **Try again** runs the exchange with the new pin. If they did not, keep the pin and ask them to sign with the key whose fingerprint is pinned. Where they presented the certificate they replaced, the run screen says so and asks them to sign with their current one first. A certificate that fails either check is refused for that check instead: the run screen says the pin on file is unchanged and asks your partner to fix their signing key, with no fingerprints and no **Trust presented fingerprint** control. A partner in the web app signs with **Sign a receipt** turned on under **Signed receipt**.
  - The key is bound to the name it was created under. If this exchange names you differently, the run is refused; the console names both and the fixes: set **your name** to the bound name, or create a new key with `alcove signing fingerprint --force --identity` (the card shows the command under **About your signing key**), which gives a new fingerprint every partner who pinned the old one refuses until they check it with you and trust it on their side. Where the difference is surrounding space or Unicode form, only the second fix applies.
- **Also write out my public certificate** saves the public half to your working folder for an auditor. With your fingerprint shown, tick it, then choose **Write out my certificate**.
- **A retention note** (`retention_disposition`) says where the result is filed and how long it is kept. It is saved with your records and never sent to your partner.

Apart from the upgrade, the console offers no way to replace the key; `alcove signing fingerprint --force` at the command line does, with the re-pinning above. Keys and receipt format: [SECURITY_DESIGN.md](SECURITY_DESIGN.md#receipt-signing-keys); configuration keys: [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#signing).

### Where your signing key is

The console uses the key `alcove` would use in your working folder, and the card names the file. The first of these applies:

1. **The file your `alcove.yaml` names** in `signing.identity_file`. The console signs with it where it is in your signing folder (2 below) or the secrets directory; in your working folder, only where it is `.alcove-signing-identity.json`. If the card is set to another key, choose **Use the key alcove.yaml names**. For any other file, run the exchange at the command line or turn the signed receipt off.
2. **Your signing folder**, as `alcove-signing-identity.json`: the folder mounted at `/run/signing` in the container, or `%LOCALAPPDATA%\alcove` on a native Windows install, one key for your Windows account whichever folder you work in.
3. **Your working folder**, as `.alcove-signing-identity.json`: in the container with nothing mounted at `/run/signing`, and wherever your signing folder holds no key and your working folder does.

What follows from that:

- **The console makes a key only at the default place**, 2 or 3 above. A file your `alcove.yaml` names elsewhere, or one you pick, is read, never written, except for a file removed between the presence check and the read, which a read-only mount prevents.
- **Where both folders hold a key and the two differ**, the card names the one that signs and says to move the other out of your working folder if you do not use it.
- **To make a key at `/run/signing`, mount the folder writable once.** A read-only folder with no key in it gives an error and makes nothing.
- **To move a key from your working folder to `/run/signing`**, move the file into that folder, renamed to `alcove-signing-identity.json`, and change or remove `signing.identity_file` in an `alcove.yaml` that names the old place. A new key instead would have a new fingerprint.
- **To keep a key somewhere else**, pick a file in the secrets directory. You pick rather than type. The card shows the command that makes one there. On a native Windows install there is nothing to mount: make a separate folder and start the console again with `JOB_SECRETS_DIR` set to it.
- **Each command the card shows for the key** (to print why a request failed, make a new key, upgrade it, or export its certificate) names the file in use, and in the container form mounts its folder. On a native Windows install it is one PowerShell line for the installed `alcove`, run from your working folder, except for a picked file, whose command runs the image.

Treat the folder your key is in as you treat the results: readable only by you, not on shared storage.

### A signing key in a shared folder

A partner who can read your signing key can sign as you, with every partner. A folder you share is copied to your partner by your sync tool whether or not an exchange runs, so the console does three things.

- **It makes no key in a folder a shared-folder exchange shares**, and does not upgrade one there. It says where to put the key instead:
  - In the container, mount a folder of its own, one your partner does not sync, at `/run/signing`, and start the console again.
  - On a native Windows install, start the console again with `ALCOVE_SIGNING_DIR` set to such a folder. This is needed only where the shared folder holds `%LOCALAPPDATA%\alcove`; otherwise a new key goes there by itself.
- **While a shared-folder exchange is open on the console, it makes and upgrades no key in that exchange's folders**, whichever exchange you are setting up. Wait for the open one to finish and discard it, then make the key.
- **It warns before you start a shared-folder exchange whose folder holds a key of yours**, above the button that starts it, whether or not the exchange signs. You can start anyway. Move the key file, and any other signing key of yours, out of the shared folder. Your partner may already have a copy, so if you sign with that key, or a copy of it, replace it:
  1. Move every copy of the key away, such as one in your signing folder, or the console goes on using it.
  2. Give the new key a folder of its own, as above.
  3. Make a new key. If your `alcove.yaml` names the old one in `signing.identity_file`, name the new file there.
  4. Send each partner its new fingerprint. Each must trust it on their side before the next signed exchange with you.

If you sign with another key, no new key is needed: move the file out of the shared folder, and ask any partner who trusts its fingerprint to trust the other key's instead.

For the key you sign with, moving it is enough only where it was never in a folder your partner syncs.

What the check reads:

- The console's own shared folders, for an exchange you set up here; the folders the file names, for an `alcove.yaml` you opened; and both, for an invitation created or accepted over an `alcove.yaml` you kept in your folder.
- The key files the console knows: the one in your working folder, the one in your signing folder, and the one you picked. A file a kept `alcove.yaml` names somewhere else is not among them; `alcove exchange` warns of that one once the run starts.
- The mount paths, their resolved real paths, and folder identity. One folder mounted twice under two names, a copy of the key under another name, or a folder the console cannot read is not seen. A separate mount is what removes the risk.

## Graduating to a scheduled run

Once an exchange works, move the recurring version to the plain CLI on a schedule. The console shows a scheduled-run hand-off: the portable `alcove.yaml` (or the quick exchange command), the command that runs it, cron and Task Scheduler lines, and caveats. Machine-specific paths are placeholders to set on the scheduling machine. What the scheduling machine needs -- working directory, key file custody and permissions, the cadence its expiry bounds, and what an unattended run refuses -- is in [Scheduling the run](CLI.md#scheduling-the-run). There, a relative path in `alcove.yaml` is read from the folder holding it, whatever directory the job starts in, and a run whose starting directory holds a different file at that path warns and reads the one beside `alcove.yaml` ([The working directory](CLI.md#the-working-directory)).

- **A WebRTC exchange, a run of a configuration you opened, and a run of an invitation the console created or accepted, hands you its working folder files.** Copy the `alcove.yaml` and `.alcove.key` as they stand after your last run, and set the paths there that name the console's own files: the SFTP credential file, and `signing.identity_file` if it signs. On the computer of a native install, an installed `alcove` run by your account reads the console's files where they are. The Docker commands mount the shared folder at `/rendezvous`, or a pair at `/rendezvous` and `/rendezvous-out`, so set `connection.path`, or the pair, to those where the file names other paths. Then schedule `alcove exchange` on them.
- **To schedule it on the console's own computer, do not copy `alcove.yaml` or `.alcove.key`.** Use your working folder as the exchange folder in the commands. Replace the input file with current data before each run.
- **On Windows, a shared folder on a mapped drive or a network path is reached through a volume.** Docker cannot open either one.
  - If you set the folder up on this computer with the [Windows setup script](../support/windows-network-filedrop/README.md), schedule the exchange command it printed ([Windows Task Scheduler](CLI.md#windows-task-scheduler)), and leave `alcove.yaml` as it is: the command mounts your folders and the volume where that file names them. It reads the input file saved as `input.csv` in your input folder.
  - Otherwise, download `Setup-AlcoveFileDrop.ps1`, only from the [Alcove release page](https://github.com/georgetown-mdi/alcove/releases), and make a volume with it. For a pair, run it once for each folder, pressing Enter when it asks for the folder you write into, so that each folder has its own volume. Two volumes on one share [have not been run in a full exchange](DEPLOYMENT.md#the-user-the-image-runs-as). In each Windows command, put `type=volume,src=VOLUME` in place of the `type=bind,src=` and the folder that follows it, with the name of that folder's volume as `VOLUME`.
  - If the share's password changes, run the script again and answer `y` when it asks to replace the volume.
- **The commands run the published image.** Each runs `docker run --rm` over the folder at `/work`, mounts the shared folder at `/rendezvous` (a pair at `/rendezvous` and `/rendezvous-out`) from a placeholder you replace, on Linux and macOS mounts each other path the configuration names (credential file, signing key file) at the same path with `--mount type=bind,src=PATH,dst=PATH`, reads the input by name, appends to `exchange.log`, and ends on `./` as the output folder, so each run writes `alcove-results-<time>.csv`, `alcove-record-<time>.json`, and its receipt without overwriting the last ([The result file](CLI.md#the-result-file)). The Linux and macOS command and cron line add `--user "$(id -u):$(id -g)"`, so the container writes as your own account, and name `/usr/bin/docker`; the command is shown for Windows too, in PowerShell and without `--user`; the same two for rootless Podman take `--userns=keep-id:uid=1000,gid=1000` in place of `--user` and follow them, with a note that a rootless Podman job started by cron needs lingering enabled for its account on Linux (`sudo loginctl enable-linger "$USER"`). A cron line for an installed `alcove` is shown too; it has no mount points, so name the shared folder's real path in the configuration it runs. The Windows command and the Task Scheduler line are PowerShell commands, and mount the shared folder from `C:\path\to\your\shared-directory` (a pair from `C:\path\to\your\inbound-directory` and `C:\path\to\your\outbound-directory`), which must be on a local drive ([Windows Task Scheduler](CLI.md#windows-task-scheduler)); they do not mount a credential or signing key file, and the caveats name each one to mount.
- **Paths the console will not mount.** A bound path holding a comma or double quote, at or under `/work`, the filesystem root, or not written plainly (`.` or `..`, a repeated or trailing slash) drops the Docker commands, leaving the installed-`alcove` ones; the panel names the path. A path holding a line break, control character, or text-direction character drops every command.
- **Other steps run the same image**, except, on a native Windows install, the commands for your signing key ([Signing a receipt](#signing-a-receipt-and-noting-where-the-result-is-filed)). Where the console tells you to run `alcove terms apply` (with `-it`) or `alcove signing fingerprint`, it shows the command for each system: `docker run --rm --user "$(id -u):$(id -g)"` over `/path/to/your/working-folder` for Linux and macOS, so the container writes as your own account (if you started the console with `docker run` and no `--user`, leave out `--user` here too, so the command writes files as the console does); a PowerShell form for Windows over `C:\path\to\your\working-folder`, without `--user`; and the rootless Podman form, which takes `--userns=keep-id:uid=1000,gid=1000` in place of `--user`. A secrets folder the command names is mounted at `/path/to/your/secrets-folder` inside the container, from `C:\path\to\your\secrets-folder` on Windows.
- **Everything you authored transfers**, including file handling, tuning, receipt and retention settings, and quick exchange's strategy and duplicate-matches choice. The file is written by the same writer `alcove` uses.
- **It is ready when the run starts**, collapsed while it runs. An invitation you run here ends on it: the steps along the top end on **Schedule it**, the current step once the run is done.
- **It never shows the shared secret, or a container path other than the fixed mount points.** It points at the on-disk `.alcove.key` to copy, and at the signing key file to copy rather than recreate, since a new key has a new fingerprint. It says where the console keeps the default key once the console has answered.
- **Its caveats name each path** taken from your configuration to check on the scheduling machine. For a pasted credential where the configuration names a path, it says to save the credential at that path. On a native install, where `alcove.yaml` names the file the console keeps the credential in, it says instead that an installed `alcove` reads that file when your account runs it on this computer. In a container whose credential folder is on a volume of its own, it says that a scheduled run reads that file only in a container with the same volume at the same path.
- **It warns about a signing setting Alcove would refuse**: a configuration whose `signing.mode: certificate` lacks the party name or `signing.identity_file` would fail unattended. Set them, or set `signing.mode` to `none`.

Contract: [SERVER_JOB_HANDOFF.md](spec/SERVER_JOB_HANDOFF.md#the-recurring-run-hand-off); command-line reference: [CLI.md](CLI.md#recurring-exchange).

## Sending the partner an accept kit

An SFTP or shared-folder exchange puts the partner on the command line, so the console offers a second artifact when it creates the invitation: a printable, plaintext instruction sheet to send with the invitation. It assumes the partner has Docker -- Desktop or Engine -- or can get it, and takes them to the point of accepting: the channel, the rendezvous the invitation names, where to get Cosign and a `cosign verify` command that checks the image's signature before it runs, the `docker run ... accept` and `exchange` commands, and, on a shared folder, sending a partner whose folder is a Windows network drive or DFS path to the Windows setup script (Docker cannot see a drive letter).

- An exchange created with retain mode on puts the setting on the exchange command, with a line saying both sides must use it; on the network-drive route it points the partner at the console's file-handling control. What retain mode leaves behind is stated by the terms accepting displays.
- Lockless rendezvous without retain mode is handled the same two ways, since the partner's side must match it.
- It does not restate the linkage terms: accepting displays them and asks the partner to confirm.
- The sheet contains no secret and no invitation token -- the partner saves their own copy of the invitation in the file the accept command names -- so it can travel any way, including on paper.

Its contents and invariants are in [SERVER_JOB_HANDOFF.md](spec/SERVER_JOB_HANDOFF.md#the-partner-accept-kit).

## Watching a long run

While your side works through a long matching step, the run screen shows a line under the current stage with the step and about how long it has left, for example `Step 1 of 2, about 2 h 10 min left`.
These are the words of the command line's own [live line](CLI.md#progress-while-a-long-run-works).

- The line appears once there is enough progress to work out a time, and covers that step only.
- While your side waits for your partner on a WebRTC run, a line beginning `Waiting for your partner` shows how far their current calculation has got. The two lines are never shown together.

## Where a run's files land

Each run gets a folder of its own in your working folder (`JOB_DATA_ROOT`), named by the run's id -- the id the run screen's discard confirm names. The console runs `alcove exchange` with that folder as its output folder, so the files are named as the command line names them, `<time>` being the time of the run's exchange record:

- `alcove-results-<time>.csv` -- the matched result. The download is saved under the same name.
- `alcove-record-<time>.json` and `alcove-record-<time>.keys.json` -- the exchange record and its verification keys, for a run that disclosed, with `alcove-record-<time>.terms.json` holding both parties' agreed terms for `alcove record verify`. The run's screen offers the agreed terms as a download beside the record and keys when the run wrote them.
- `alcove-receipt-<time>.json` -- the signed receipt, for a run that asked for one.
- `run.log` -- the diagnostic log, for a run that recorded one.
- `input.csv` -- your input, when you supplied it inline rather than from the input directory.

No shared secret lands in a run's folder. A run of an invitation the console created or accepted, a run of an opened configuration, and a WebRTC run use the `.alcove.key` in your working folder ([Creating an invitation](#creating-an-invitation)), which discarding leaves alone; a quick exchange has none.

Discarding a run deletes its folder. When the console can read the folder, the confirm lists which of these files it holds, so you can copy out what you need. When that check gets no answer, check the folder yourself before discarding.

## Verifying an exchange record

**Verify an exchange record**, linked from the start page, runs `alcove record verify` in your working folder, as you would on the command line ([Verifying a receipt](CLI.md#verifying-a-receipt)). Your browser reads none of the files and checks nothing itself.

- **Choose each file from your working folder** (`JOB_DATA_ROOT`), and your input from it or from your input folder. The exchange record or signed receipt is in its run's folder ([Where a run's files land](#where-a-runs-files-land)). A file the CLI reads from a flag has the flag beside its label, for example "Your signing key (--identity-file)". The other files are optional:
  - The verification keys are read from beside the record when you choose none, and the agreed-terms file is always read from there.
  - Your input and your result, chosen together, open the commitments.
  - A signed receipt beside an exchange record, your `alcove.yaml`, and your signing key check the signatures. Choose your `alcove.yaml` when your key is in the secrets folder: the CLI reads it from the path the file names.
- **Choose your input from either folder.** On a console with a separate input folder (mounted at `/input`), your input has a second button, "Choose from input folder", offering the files [the input step](#the-input-folder) lists there. The CLI reads the file you choose where it is, so nothing is copied. Without a separate input folder, your input is chosen from the working folder like the other files.
- **The two fingerprints** check a signed receipt: **Your fingerprint** and **Your partner's fingerprint**, or one party's in each box if you are neither party. Each one you enter is passed as a `--partner-fingerprint`. Get each from its owner, not from the receipt or the report you are checking.
  - With **Your fingerprint** empty, the CLI checks your side with your signing key, where it finds one.
  - With both empty, the CLI takes your partner's from the `alcove.yaml` you choose. Enter either one, and the CLI does not use the partner's fingerprint in that file.
- **The field delimiter**, offered once you choose your input, starts on "As the configuration you choose sets it (comma if none)", which passes no `--csv-delimiter`, so the CLI takes the `csv_delimiter` of the configuration you chose in "Your configuration", or the comma. Any other choice is passed as `--csv-delimiter` and overrides it.
- **The page shows the verdict and the CLI's report**: verified, verification failed, or some checks could not run, with each line the CLI printed and anything it warned. Where the CLI gives no verdict, for example for a file that is not an exchange record, the page shows its message. Check the files you chose, then verify again.
- **One check runs at a time.** It runs beside an exchange, since it writes nothing.

The public web app's verify page checks the files in the browser tab instead. Contract: [SERVER_JOB_API.md](spec/SERVER_JOB_API.md#verifying-an-exchange-record).

## Restarting cancels and forgets the exchange

Job state is memory-only, so restarting the server, or changing its folder on a native Windows install, cancels an exchange still running -- rerun it; the protocol cannot resume mid-run -- and forgets it. Its folder stays on disk. Nothing is deleted without you choosing it:

- Reopening the console from the browser that started the exchange shows the folder left behind, by name, with **Keep folder** and **Discard folder**.
- **Keep folder** leaves it for you to copy files out of, and the console stops offering it.
- **Discard folder** deletes it, after a confirm listing what it holds. If the console cannot delete it, it says so.
- A folder holding nothing but `alcove.yaml` is not offered.
- A folder no browser offers stays until you remove it by hand.
- After a change of folder, an exchange's folder stays in the working folder it ran in, and the console does not offer it again. Remove it by hand when you no longer need it.

Within one server lifetime, reloading or reopening the console from the same browser finds an exchange still running and picks it back up. Leaving the page does not stop the exchange; only discarding it does.

The endpoint contract and the gate and startup rules are in [SERVER_JOB_API.md](spec/SERVER_JOB_API.md); the request schema is in [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md); the recurring-run hand-off, the accept kit, the console's image report, and the signing key are in [SERVER_JOB_HANDOFF.md](spec/SERVER_JOB_HANDOFF.md); the SFTP connection, the coordination server, their checks, and the secrets mount are in [SERVER_JOB_CONNECTIONS.md](spec/SERVER_JOB_CONNECTIONS.md); the working-directory layout and file permissions are in [SERVER_JOB_SUBPROCESS.md](spec/SERVER_JOB_SUBPROCESS.md).

## What the console does without the CLI

The console runs `alcove` to create an invitation, accept one, run an exchange, verify a record, check an opened `alcove.yaml`, save your changes into it, and make a terms update from it. These steps are its own, each for the reason given:

- **Writing `alcove.yaml` from your settings.** On the command line you write this file by hand, or `alcove init` writes it. The console writes it from the steps, and `alcove invite` reads it ([Creating an invitation](#creating-an-invitation)).
- **Reading an opened configuration to fill in the steps.** The console reads the configuration itself, and runs `alcove config show --json` ([Showing a configuration's settings](CLI.md#showing-a-configurations-settings)) only to show the settings of an `alcove.yaml` already in your working folder when you create or accept an invitation over it.
- **Finding a web app's coordination server from its address** (`/alcove.json`). `alcove invite` does this only when it contacts the server, and the console runs it offline, so the address is read before `alcove.yaml` is written.
- **The accept link.** Offline, `alcove invite` prints the invitation alone; the console puts the web app's address in front of it.
- **Profiling your input and its cleaning coverage.** These help you set up the terms; `alcove invite` and `alcove accept` check your input against the terms again.
- **Checking the terms while you edit them.** The checks `alcove invite` runs decide.
- **The partner accept kit** ([Sending the partner an accept kit](#sending-the-partner-an-accept-kit)). `alcove invite` prints only a command template.
- **The scheduled-run hand-off** ([Graduating to a scheduled run](#graduating-to-a-scheduled-run)). No `alcove` command writes these instructions.
- **The shared-folder checks before a run**: the folder report, an earlier exchange's files, and a signing key in the shared folder. They warn before the run starts; `alcove exchange` refuses leftover files only once it runs.
- **Authoring the SFTP connection, saving a pasted credential, and writing the sample input files.** On the command line you write the connection block and the credential file by hand, and the samples have no command-line form.

## See also

- [CLI.md](CLI.md) - the command-line tool the console drives, and the reference for a run that has graduated to a schedule
- [DEPLOYMENT.md](DEPLOYMENT.md) - the container image, the account it runs as, network requirements, and restricting the container's outbound network access
- [NATIVE_INSTALL.md](NATIVE_INSTALL.md) - installing Alcove on Windows without a container
- [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md) - the field-level meaning of every setting the console composes into a configuration
- [SERVER_JOB_API.md](spec/SERVER_JOB_API.md) - the endpoint contract and the gate and startup rules behind the console
- [SERVER_JOB_HANDOFF.md](spec/SERVER_JOB_HANDOFF.md) - the recurring-run hand-off, the accept kit, the console's image report, and the signing key behind the console
- [SERVER_JOB_CONNECTIONS.md](spec/SERVER_JOB_CONNECTIONS.md) - the SFTP connection, the coordination server, their checks, and the secrets mount behind the console
- [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md) - the request schema, the composed configuration, and loading and saving the mounted one behind the console
- [SERVER_JOB_SUBPROCESS.md](spec/SERVER_JOB_SUBPROCESS.md) - the working-directory layout, the CLI subprocess invocations, the event relay, and the job lifetime behind the console
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md#single-party-console-trust-boundary) - the single-party trust invariant the console rests on
