---
reader: An IT engineer at either party, comfortable with a shell and a container engine
needs: Docker Desktop, Docker Engine or Podman, and your input CSV
next: "[Invite a partner](./cli-invite.md) or [Accept an invitation](./cli-accept.md)"
---

# Install and run

Install the Alcove image, learn the one command form every page uses, and know how long a run takes and what it leaves behind.

## Install

Choose the tab for the machine that will run the exchange; for a schedule, that is the scheduling machine. On Windows with Podman, follow the Podman tab; it was tested on Linux only.

::: tabs platform

== Linux

Install Docker Engine, then pull the image:

```sh
docker pull docker.io/gumdi/alcove:latest
```

Docker Engine needs `--user "$(id -u):$(id -g)"` on every run, which the command form below includes: it runs the container as your own account, so it can write your folder.

== Windows

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and start it. On a work laptop, installing Docker Desktop needs administrator rights, and Docker's terms may require a paid subscription for your organization: check with your IT department before the agreed date. Docker Desktop needs the Windows Subsystem for Linux, and asks to install it the first time it starts.

If this computer cannot run Docker, there is a [native install for Windows](../../docs/NATIVE_INSTALL.md); its installer is a preview. Alcove installed that way [can reach every file your account can](../../docs/NATIVE_INSTALL.md#what-you-give-up) and is not audited, so the container image is the recommended default.

Open PowerShell and pull the image:

```powershell
docker pull docker.io/gumdi/alcove:latest
```

== macOS

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and start it. Open Terminal and pull the image:

```sh
docker pull docker.io/gumdi/alcove:latest
```

== Podman

Pull the image:

```sh
podman pull docker.io/gumdi/alcove:latest
```

Rootless Podman needs `--userns=keep-id:uid=1000,gid=1000` on every run, which the command form below includes. Without it, the first write fails with exit 64 and `EACCES: permission denied, open './alcove.yaml.tmp.1'`.

This form was tested with rootless Podman 4.9.3 on Linux. Podman on Windows or macOS has not been tested.

:::

The image is published to two registries with the same images, tags, and digests: Docker Hub, as `docker.io/gumdi/alcove`, and the GitHub Container Registry, as `ghcr.io/georgetown-mdi/alcove`. The two are equally secure. Start with Docker Hub, as these pages do. If a pull from Docker Hub is refused, pull `ghcr.io/georgetown-mdi/alcove:latest` instead and put that name in place of `docker.io/gumdi/alcove:latest` in each command: a network can block one registry and allow the other, and Docker Hub limits how often one network downloads from it.

If a firewall limits what this computer can reach, send your network team [Network and firewall requirements](../../docs/NETWORK_REQUIREMENTS.md).

More detail: [Which account the image runs as, and what each engine needs](../../docs/RUNNING_THE_CONTAINER.md#the-user-the-image-runs-as).

### Check the image

These steps show that the image on this computer is the one a named release published, and that Alcove's release workflow signed it. They need [Cosign](https://github.com/sigstore/cosign/releases) 2.6.3 or later. Repeat them each time you pull.

1. Print the digests of the image you pulled. With Podman, write `podman` in place of `docker`:

   ```sh
   docker inspect --format '{{json .RepoDigests}}' docker.io/gumdi/alcove:latest
   ```

   The command prints a list. Each digest in it is `sha256:` and 64 characters.

2. Find the release's digest. On the [releases page](https://github.com/georgetown-mdi/alcove/releases), open the release that `latest` names. Until Alcove's first final release, that is the newest one whose name begins with "Alcove v", such as "Alcove v0.9.0-beta.3". After that, it is the one marked "Latest".

   In the release's notes, under the heading that begins "Container images", find the line that begins with the version alone, such as `0.9.0-beta.3`. The digest on that line must be in the list from step 1.

   If it is not, you may have pulled the image before that release. Look for a digest from your list on the same line of the earlier releases' notes.

3. Check the signature. Put the digest from the release notes in place of `sha256:...`:

   ```sh
   cosign verify \
     --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
     --certificate-oidc-issuer https://token.actions.githubusercontent.com \
     docker.io/gumdi/alcove@sha256:...
   ```

   In PowerShell, put the command on one line, without the `\` marks. For an image from the GitHub Container Registry, write `ghcr.io/georgetown-mdi/alcove@sha256:...` on the last line.

   The signature is good when the command prints `The cosign claims were validated`.

If no release's notes have a digest from your list, do not run the image yet. A new release's image is out before its notes are, so pull the image again the next day and repeat the steps.

If the signature check fails, do not run the image. Check that `cosign version` shows 2.6.3 or later, pull the image again, and repeat the steps.

If the result is the same, report it as the [security policy](../../SECURITY.md) describes.

What each argument pins, and how to check an image without internet access: [Verifying a Release](../../docs/VERIFYING_A_RELEASE.md#container-image).

## The command form

These pages write each command as `alcove ...`. Run it from the folder that holds this exchange's files, with this in place of `alcove`:

::: tabs platform

== Linux

```sh
docker run -it --rm --user "$(id -u):$(id -g)" -v "$PWD":/work docker.io/gumdi/alcove:latest
```

For example, `alcove exchange input.csv ./` becomes:

```sh
docker run -it --rm --user "$(id -u):$(id -g)" -v "$PWD":/work docker.io/gumdi/alcove:latest exchange input.csv ./
```

== Windows

```powershell
docker run -it --rm -v "${PWD}:/work" docker.io/gumdi/alcove:latest
```

For example, `alcove exchange input.csv ./` becomes:

```powershell
docker run -it --rm -v "${PWD}:/work" docker.io/gumdi/alcove:latest exchange input.csv ./
```

== macOS

```sh
docker run -it --rm -v "$PWD":/work docker.io/gumdi/alcove:latest
```

For example, `alcove exchange input.csv ./` becomes:

```sh
docker run -it --rm -v "$PWD":/work docker.io/gumdi/alcove:latest exchange input.csv ./
```

== Podman

```sh
podman run -it --rm --userns=keep-id:uid=1000,gid=1000 -v "$PWD":/work docker.io/gumdi/alcove:latest
```

For example, `alcove exchange input.csv ./` becomes:

```sh
podman run -it --rm --userns=keep-id:uid=1000,gid=1000 -v "$PWD":/work docker.io/gumdi/alcove:latest exchange input.csv ./
```

:::

The container reads and writes only that folder, so keep your input file, any password file and the results in it. An SSH key in `~/.ssh` is outside it too: copy the key into the folder.

Check three things before you run a command:

- **A password in an `sftp://` address.** Your shell can change a special character in it, such as `!`. Put the whole address in single quotes, as in `'sftp://user:passw!rd@example.org/psi'`. Better, keep the password in a file and pass `--server-password=@passwd`: it then stays out of the command and your shell history, and needs no quoting.
- **A Windows path that ends in `\`.** Docker can misread where the path ends. Leave the last `\` off; the path still names the folder.
- **A folder on a network location.** Docker cannot mount a mapped drive (`Z:\exchange`) or a network path (`\\fileserver\exchange`), and `${PWD}` taken there is a path Docker cannot use. Work from a folder on a local drive, or follow [Using a network file drop with Alcove on Windows](../../support/windows-network-filedrop/README.md).

`-it` gives the command a terminal, which `alcove accept` and a first SFTP run need to ask you a question. Leave `-it` out in two places:

- **When you save the output to a file**, as `alcove invite https://... > link.txt` does. With `-it`, the log lines land in the file too.
- **In a schedule.** A scheduled job has no terminal.

You should see, for `alcove --version`: a version number, such as `0.9.0-beta.3`.

## How long a run takes

Both of you run at the same time. Each side waits up to 1 hour for the other over SFTP or a shared folder, and 10 minutes over WebRTC.

Once you are both running, two things set the run's length:

- **Waiting.** On SFTP and a shared folder, each linkage key passes about 9 messages, and each one waits for your partner's next check: every 250 milliseconds on a shared folder and every 5 seconds on SFTP by default. The number of keys and the interval set this part. WebRTC has no check interval.
- **Computing.** This grows with the record count: about 2 seconds in all for 20 records a side, and about 1 minute for 5,000 against 150,000, or about 2 seconds a key.

Measured with 25 linkage keys, both parties on one machine, and a test SFTP server on that machine:

| Channel and check interval | 20 records a side | 5,000 against 150,000 |
| --- | --- | --- |
| Shared folder, 250 milliseconds (default) | about 1 minute | 1.6 to 1.7 minutes |
| SFTP, 1 second | about 4.5 minutes | about 3.6 minutes |
| SFTP, 5 seconds (default) | about 21 minutes | about 13 minutes |

At 5 seconds, waiting is over 90% of a run even at the larger size. On a shared folder, computing is most of a large run. The 5-second rows come from one run each, and a repeat can differ by minutes, because the two sides' checks drift in and out of step. More keys make every row longer.

The 5-second SFTP default is a cautious setting for servers that limit or block rapid requests, not the fastest an exchange can go. On a server that allows it, a shorter interval shortens the run several-fold: both of you add `--polling-frequency 1s` to `alcove exchange`. Use a server you control or know the limits of, because a shorter interval can trip a server's limit on rapid requests.

Set any outer timeout, such as a scheduler's, above the wait for your partner plus the run length for your channel, interval and number of keys. For 25 keys over SFTP at the 5-second default, that is more than 1 hour and 21 minutes, with room for a run that takes some minutes longer.

## What you get

Every run writes into the folder you name as its output (`./` on these pages). Each file name carries the run's time stamp.

| File | What it holds | Share or keep |
| --- | --- | --- |
| `alcove-results-<time>.csv` | One row per matched record: your ID column, `partner_row` (your partner's row number for that record, counting from 0), then the columns your partner sends. With no ID column, the first column is `your_row`, your own row number. | Keep private |
| `alcove-record-<time>.json` | The exchange record: both parties' full terms, both names, the method, the columns sent and received, your record count, and the match count when the terms give both of you the result. You wrote it; your partner did not sign it. | Keep; share only with people who may see both parties' terms |
<!--@include: ./_tables.md#keys-cli-->
| `alcove-receipt-<time>.json` | A receipt signed by both of you, with a copy of your partner's terms. Written only when the exchange is set up to sign (`signing.mode: certificate`). | Keep; share only with people who may see your partner's terms |
| `alcove.yaml` | This exchange's configuration. | Keep; not secret if credentials are `@` file references |
| `.alcove.key` | The shared secret. It changes after every run. | Keep private |

A count-only exchange writes no results file: the run prints `exchange complete: N records in common, no result file (count only)`, or, where only your partner computed the count, `exchange complete: your partner reported N records in common ...`. The record holds the count. A party the terms give no result gets no results file: the run prints `exchange complete: no result file for you under the agreed terms`.

> [!WARNING]
> Keep `.alcove.key` on one machine. A stale or second copy that runs desynchronizes the secret, and both of you must start over with a new invitation.

More detail: [What the result file holds](../../docs/CLI.md#the-result-file), [Setting up signed receipts](../../docs/CLI.md#from-a-quick-exchange-to-signed-receipts), [What to do when a run fails](../../docs/WHEN_A_RUN_FAILS.md).
