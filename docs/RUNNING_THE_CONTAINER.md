---
title: "Running the Alcove Container"
---

# Running the container

This page is for system administrators and IT staff who run the Alcove image under Docker, Podman, Kubernetes or OpenShift. It answers which account the image runs as, what it mounts and reaches, how to build it on your agency's FIPS base image, and how to install it with Helm and keep its key in Vault.

Running the same image as the operator's local console is its own document (see [CONSOLE.md](CONSOLE.md)). The network links each role opens are in [Network and firewall requirements](NETWORK_REQUIREMENTS.md).

## Docker deployment

The published image runs in either of two roles depending on its first argument; there is no separate console image. It is published as `docker.io/gumdi/alcove` on Docker Hub and as `ghcr.io/georgetown-mdi/alcove` on the GitHub Container Registry, the same image under the same digest. Every command in this document names the Docker Hub copy; where Docker Hub is refused, put the ghcr.io name in its place (see [Install](../site/guides/cli-install.md#install)).

The image is the recommended default. For a Windows computer with no container engine, see [NATIVE_INSTALL.md](NATIVE_INSTALL.md) (a preview).

It publishes two variants, differing only in what serves the cryptography. The unsuffixed tags (`X.Y.Z`, `X.Y`, `latest`) are the default and the one every command in this document names. The `-fips` tags (`X.Y.Z-fips`, `X.Y-fips`, `latest-fips`) include a CMVP-validated OpenSSL FIPS provider instead, at roughly 1.8x the size and with the SFTP restrictions in [FIPS_SFTP_PROFILE.md](FIPS_SFTP_PROFILE.md); take one only under a FIPS obligation. Which artifact has which posture is in [RELEASES.md](RELEASES.md#which-image-has-which-posture), and what may be claimed of the variant is in [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md#fips-140). Everything below holds for both.

### The user the image runs as

Both roles run unprivileged in both variants. Left alone they run as the image's `node` account, **uid 1000, gid 1000**; both also run as an account you name with `--user` (below). Neither role runs as root, and the program files inside the container belong to `root`, so the running process cannot rewrite its own code. The number 1000 is the base image's default, not an Alcove requirement.

The CLI also runs as an arbitrary uid with gid 0, as OpenShift starts a container: the image's own `/work` and home directory belong to group 0 with the owner's permissions, and no file under `/app` is writable by group 0 ([Kubernetes and OpenShift](#kubernetes-and-openshift)).

A bind mount keeps its host directory's ownership inside the container, so every directory the container writes -- `/work` for the CLI, and the console's working folder (the path `JOB_DATA_ROOT` names) and its mounts at `/input`, `/rendezvous`, and `/rendezvous-out` ([CONSOLE.md](CONSOLE.md#running-the-container)) -- has to be writable by uid 1000, and every file it reads readable by it. The container engine decides which case applies:

- **Docker Desktop**, on macOS, Windows, or Linux, presents a bind mount to whichever user the container runs as, so there is nothing to do.
- **Docker Engine on Linux** passes the host directory's real ownership through. Run the container as your own account, which needs no privilege and leaves everything Alcove writes owned by you:

  ```sh
  docker run --rm --user "$(id -u):$(id -g)" -v "${PWD}:/work" docker.io/gumdi/alcove exchange input.csv
  ```

  Rootless Podman takes `--userns=keep-id:uid=1000,gid=1000` in place of `--user`.

  The alternative is to hand the working directory to uid 1000 once, before the first run. A directory created by an account that is itself uid 1000 is already owned by the container's account; otherwise:

  ```sh
  sudo chown 1000:1000 /host/work
  ```

  The `sudo` is required; without it the command answers `Operation not permitted`.

  **If you have run this image before**, earlier images ran as root, so any `alcove.yaml`, `.alcove.key`, or results file already in the directory belongs to root at mode `0600` and is unreadable to uid 1000. Hand the contents over too:

  ```sh
  sudo chown -R 1000:1000 /host/work
  ```

  A working directory or input file that no other account can read (mode `0700`, `0600`) is unreadable inside the container even when it is yours on the host.

- **A CIFS network-share volume** -- the Docker volume the Windows shared-folder scripts create over `//server/share` -- presents the whole tree as owned by the volume's `uid=` and `gid=` mount options, and root when they name nothing. The volume must pin `uid=1000,gid=1000`, which is what `Setup-AlcoveFileDrop.ps1` and its Command Prompt counterpart create it with; a volume made by hand without them mounts and then refuses every write. The share's own access control still decides what the mount credential may do.

**When the container runs as your own account,** Alcove chooses no path under the home directory; it uses the home directory only to expand a `~` you wrote yourself, which in an ephemeral home is a different directory on every run, so write those paths out in full. The signing key is kept in the folder mounted at `/run/signing`, never under the home directory (see [Mounting the signing key](#mounting-the-signing-key)).

**The console takes the same route.** Its one container-internal write outside the mounts and `/tmp` is the directory a pasted SFTP credential is written to, which the image creates under root-owned `/run` for its own account. Under `--user`, point `JOB_SFTP_CREDENTIAL_DIR` at a path that account can create:

```sh
docker run --rm -p 127.0.0.1:3000:3000 \
  --user "$(id -u):$(id -g)" \
  --env JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials \
  --env JOB_DATA_ROOT=/work \
  -v /host/work:/work \
  docker.io/gumdi/alcove:latest serve
```

The path must sit outside every folder you mounted -- the data root, the input directory, the shared folders, and the secrets directory -- or the console refuses to start. It is container-internal and goes with the container, a pasted credential in it included, unless you mount a volume at that same folder; under `--user`, give a new volume to that account once first ([CONSOLE.md](CONSOLE.md#authoring-the-sftp-connection)). The variable is required once you name an account, unless that account owns a volume mounted at `/run/alcove`. A console that cannot create the directory refuses to start, naming this variable.

**On a read-only root filesystem, set `JOB_SFTP_CREDENTIAL_DIR` too,** and give the container a `/tmp` in memory: `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --env JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials`. Without the variable the console cannot prepare its default directory and refuses to start. The console command the Windows setup scripts print has these settings.

**With Docker Desktop, leave out `--user`,** and leave out `JOB_SFTP_CREDENTIAL_DIR` unless the root filesystem is read-only. It presents your folders to whichever account the container runs as. The start command for each system is in [Start the console](../site/guides/console-start.md).

**Check a folder before the console uses it.** Run the image's own check over it, as the account the console will run as. It writes, creates, and renames small test files in the folder, as an exchange does:

```sh
docker run --rm --user "$(id -u):$(id -g)" \
  -v "/host/shared folder:/check" \
  docker.io/gumdi/alcove:latest doctor mount /check
```

Check the working folder and the shared folder this way. The input folder is only read, so it does not need to pass.

**On Windows, the setup script prints the console command.** For a shared folder, or a pair, on a mapped drive or a network path, `Setup-AlcoveFileDrop.ps1` or its Command Prompt counterpart makes the volume, checks the folder, and prints the command that starts the console with that folder and its name filled in ([Using a network file drop with Alcove on Windows](../support/windows-network-filedrop/README.md)).

**A later run needs no console.** Run `alcove exchange` on the working folder's `alcove.yaml`, with the same image, account, and folders: the setup script prints that command for its folders, and the console's scheduled-run hand-off shows it for the others, with the cron and Task Scheduler entries ([CONSOLE.md](CONSOLE.md#graduating-to-a-scheduled-run)).

**Two folders on one network share take two volumes.** The console mounts the inbound folder at `/rendezvous` and the outbound folder at `/rendezvous-out`, so each is a network-share volume of its own: one whose `device=` names the inbound folder, one whose `device=` names the outbound folder. Both volumes are made over the same share, each with the share's credential and `uid=1000,gid=1000`. The container then reaches only those two folders, not the folder that holds them. Two folders on different shares or servers take a volume each in the same way.

This one-share form is not yet measured: no run has shown two volumes over one share, each with the credential, carrying a full exchange on a Windows host. Check each folder with `alcove doctor mount` before you rely on it. The Windows setup scripts use the other form for two folders on one share: one volume of the folder that holds both, with `JOB_RENDEZVOUS_DIR` and `JOB_RENDEZVOUS_OUTBOUND_DIR` naming each folder under `/rendezvous`. The container then also reaches anything else in that folder.

**What a mis-owned mount looks like.** The failure names `EACCES` and the path it could not write. With no `--config-file` or `--key-file`, the key file and config default to `./.alcove.key` and `./alcove.yaml`, resolved against the container's working directory:

- `alcove exchange` stops at the key-file preflight, before any key exchange, with `key file parent directory . is not writable (permission denied, EACCES). Restore write access ...`.
- `alcove accept` displays and confirms the terms, then fails with `could not write the configuration and key file for this acceptance: EACCES: permission denied, open './alcove.yaml.tmp.<pid>'. Fix the permissions ...` and exit 64. The invitation is still good: fix the ownership and run `accept` again.
- An existing `alcove.yaml` the container cannot read fails at config load: `config file ./alcove.yaml could not be read (permission denied, EACCES)`. The recursive `chown` above clears it.

In all three the remedy is ownership, not mode: a `chmod` on a directory or file the container's account does not own changes nothing it can reach.

### Running the CLI

By default the image runs the headless CLI. Mount a working directory and pass CLI arguments:

```sh
docker run --rm -v "${PWD}:/work" docker.io/gumdi/alcove exchange input.csv
```

What the container needs to reach while it runs is in [Network requirements](NETWORK_REQUIREMENTS.md), and how to restrict it in [Restricting the container's outbound network access](#restricting-the-containers-outbound-network-access).

#### Giving a run more memory

The image starts the CLI with `NODE_OPTIONS=--max-old-space-size=19075`, the heap limit [FILE_SYNC_MEMORY.md](spec/FILE_SYNC_MEMORY.md#memory-a-psi-round-needs) sizes, along with the memory a run needs. Before it connects, each exchange logs the memory its matching and its input need and the memory it has, the lesser of the host's memory and the container's `--memory` limit, and warns when the need is over it. A run that then runs out of memory is killed: exit 137 under a `--memory` limit, 134 when the heap limit is reached.

- **Raise or remove `--memory`** to give the run what it needs:

  ```sh
  docker run --rm --memory 16g -v "${PWD}:/work" docker.io/gumdi/alcove exchange input.csv
  ```

- **Raise the heap limit** with your own `NODE_OPTIONS`, which the image places after its own and so takes precedence: `--env NODE_OPTIONS=--max-old-space-size=30000`. The same flag works for `serve`: the console passes it to each exchange it runs.

The details are in [CLI.md](CLI.md#memory-for-a-large-exchange).

### Running the console

Pass `serve` as the first argument to run the console server as PID 1 in place of the CLI; it takes a published port and at least one mount, and the commands for each mount layout are in [Running the container](CONSOLE.md#running-the-container). The server's variables are in [SERVER_JOB_API.md](spec/SERVER_JOB_API.md), its shutdown in [SERVER_JOB_SUBPROCESS.md](spec/SERVER_JOB_SUBPROCESS.md#job-lifetime-and-orphan-handling), and the console builds the image ships are in [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md).

### Building on your agency's FIPS base image

This build is for an agency that has approved its own FIPS base image, and for one that runs on Red Hat's software. Use it instead of the published `-fips` image, which is on Amazon Linux 2023. On Red Hat, your base is Red Hat Universal Base Image (UBI) 9 or 10, or Red Hat's minimal Node 26 image on UBI 9. The build puts a released Alcove on your base, leaves your base's FIPS module as it is, and clears the setuid and setgid bits of the files on it.

**Which bases work.** The base needs a glibc userland (not Alpine), `dnf` or `microdnf`, and its vendor's FIPS provider at `/usr/lib64/ossl-modules/fips.so`. The project's CI builds and runs it on Amazon Linux 2023 with the certified module, on Red Hat UBI 9 and 10, and on Red Hat's minimal Node 26 image on UBI 9. A base with no FIPS provider stops the build with a message saying what to install.

**The command.** From a copy of this repository, with your base image as the one required argument:

```sh
docker build --build-arg BASE_IMAGE=<your base image> -t alcove:fips support/fips-base
```

With Podman, as on a Red Hat host:

```sh
podman build --build-arg BASE_IMAGE=<your base image> -t alcove:fips support/fips-base
```

Where SELinux enforces, the command needs no extra option, as measured on AlmaLinux 9.9.

- **Name your base by digest** (`<name>@sha256:...`), so a rebuild uses the base your agency approved.
- **The Alcove release** is `docker.io/gumdi/alcove:latest-fips` unless you add `--build-arg ALCOVE_IMAGE=docker.io/gumdi/alcove:X.Y.Z-fips`. It must be later than 0.9.0-beta.2: an earlier one cannot name your base's module, and the build stops and says so. Verify the `-fips` image's signature first ([Verifying a Release](VERIFYING_A_RELEASE.md#container-image)), then build from the digest you verified: `--build-arg ALCOVE_IMAGE=docker.io/gumdi/alcove@sha256:...`. With a tag, the build can use another image than the one you verified: a build with `--pull`, with a `docker-container` builder, or on a computer that has not pulled the image reads the tag from the registry again.
- **The build uses the network**: it installs the `libatomic` package, and `openssl` in a stage it discards, from your base's package repositories where the base lacks them.

Run `alcove:fips` wherever this document names `docker.io/gumdi/alcove`. The project does not sign or scan the image you built; that is yours to do.

**What the startup line says.** Each start checks that Alcove's cryptography is served by your base's module, and names the module the build read from it:

```sh
docker run --rm alcove:fips --help
```

```
[Alcove] FIPS provider active: this container's crypto is served by Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider, module 3.0.7-cda111b5812c30d4 (probed in this container at startup)
```

A second line says whether the host is in FIPS mode. On UBI 10 the first line says "Red Hat Enterprise Linux 9", because that is the name the module in UBI 10 gives itself.

**What you can claim.** A claim rests on your base's module, its certificate, and a host in FIPS mode, which no container image can supply. Alcove names whatever module it finds and does not judge whether it is certified. To check that yourself:

1. Search NIST's list of [validated modules](https://csrc.nist.gov/projects/cryptographic-module-validation-program/validated-modules/search) for the vendor and the name on the startup line. The certificate can punctuate the name differently.
2. Open the certificate's security policy and compare its module version with the one on the startup line, all of it: two builds of one release can differ only after the dash.
3. Check that the certificate is active, and which operating environments it lists.

**On Red Hat's base images.** The module in UBI 9 is the one CMVP certificate 5573 names, a FIPS 140-3 certificate Red Hat holds. UBI 10's reports the same name and version. The certificate's tested environments are all Red Hat Enterprise Linux 9, and name no container and no ARM processor. Red Hat does not support or certify the image you build, and says its certificates do not generally apply to other vendors' products. The certificate's dates, environments, and conditions, each with its source, are in [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md#what-certificate-5573-attests).

What Alcove claims for its own `-fips` image, and where that claim stops, is in [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md#fips-140).

#### Amazon Linux 2023: put the certified module in first

The module Amazon Linux 2023 comes with is not the certified one:

| Module name | Version | Certified |
| --- | --- | --- |
| "Amazon Linux OpenSSL FIPS Provider", the default | 3.5.8 when measured on 2026-12-24 | No |
| "Amazon Linux 2023 - OpenSSL FIPS Provider" | 3.2.2-799901ad7ab41d45 | Certificate 5438 |

To use the certified one, replace the package in your base, then build Alcove on the result:

```sh
docker build --build-arg BASE_IMAGE=<your Amazon Linux 2023 image> -t al2023-certified \
  -f support/fips-base/al2023-certified.Dockerfile support/fips-base
docker build --build-arg BASE_IMAGE=al2023-certified -t alcove:fips support/fips-base
```

With a `docker-container` Buildx builder, the second command cannot see the first one's image: add `--builder default` to both, or push the first image to your registry and name it there.

#### What differs from the published `-fips` image

- **`alcove doctor probe` does not run**, because the build installs no `smbclient`.
- **No post-quantum key exchange** on a certified Amazon module or on Red Hat's: exchanges use P-256.

#### What was measured on a host in FIPS mode

On 2026-12-26, on a Red Hat Enterprise Linux 9.9 virtual machine (x86_64) in FIPS mode, with images built on UBI 9, UBI 10, and Red Hat's minimal Node 26 image on UBI 9:

- each image named "Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider", 3.0.7-cda111b5812c30d4, at startup;
- on each, two containers completed a quick exchange and an authenticated exchange over a shared folder.

Those images were built from an earlier form of the recipe, with `podman build --security-opt label=disable`. The machines certificate 5573 [names as tested](spec/CONTAINER_IMAGES.md#what-certificate-5573-attests) do not include this virtual machine. All the measurements, and what they do not cover, are in [fips-variant-image.md](notes/fips-variant-image.md#on-an-agencys-own-base-image).

### Restricting the container's outbound network access

An SFTP or shared-folder exchange gives the container at most one reason to reach the network: the SFTP connection to the server the two parties agreed on. Holding its outbound access to that endpoint is defense in depth: were the process compromised, an egress allowlist bounds what it could reach. No exchange needs it to work. A WebRTC exchange reaches several endpoints, listed in [Network requirements](NETWORK_REQUIREMENTS.md); no tested allowlist for it is documented.

`docker run` has no egress allowlist of its own, and the image runs unprivileged (see [The user the image runs as](#the-user-the-image-runs-as)), so restricting egress is host configuration. What each role needs outbound:

- **A shared-folder (filedrop) exchange needs no egress at all**, in either role. The host performs whatever network file access the mount stands for.
- **An SFTP exchange needs TCP to the server's host and port**, plus name resolution for that host unless it is named by address. This is the same in both roles: the console drives the same CLI inside the same container, and the console's "read the fingerprint from the server" probe reaches the same endpoint.
- **The console's browser traffic is inbound, not egress**, and is governed by the publish binding ([Reachable only where you publish it](CONSOLE.md#reachable-only-where-you-publish-it)).

#### No egress at all

For a shared-folder exchange on the CLI, take the network away outright:

```sh
docker run --rm --network none -v "${PWD}:/work" docker.io/gumdi/alcove exchange input.csv
```

This is the strongest option and the only portable one. It is not an option for the console, whose browser traffic has to reach the published port; a console that will only run shared-folder exchanges takes the allowlist below with no SFTP entry, which denies the same traffic outbound.

`alcove doctor probe` talks to the SMB server from inside the container (see [Checking a network shared folder](CLI.md#checking-a-network-shared-folder)). Run the checks before you take the network away, or allow tcp/445 to the file server while you run them.

#### An allowlist for an SFTP exchange

These steps are Linux-only. They assume Docker Engine on a Linux host with its default iptables integration (the daemon's `iptables` setting left on), and root on that host. The rules are host state: they govern every container on the network you create, they do not travel with the image or a Compose file, and they last until you delete them or the host reboots. Persist them with your distribution's own mechanism (`iptables-persistent`, a `firewalld` direct rule, a systemd unit) for a lasting deployment.

**Docker Desktop -- on macOS, Windows, or Linux -- and rootless Docker do not work this way.** The container's traffic is routed inside a virtual machine or a user-mode network stack these rules do not reach. There, `--network none` still restricts a shared-folder exchange, while an SFTP exchange's egress restriction has to come from the host's own firewall or the network the machine sits on.

**1. Give the container a network of its own, with a subnet you chose.**

```sh
docker network create --subnet 172.31.240.0/29 alcove-egress
```

The rules below name the subnet, so pin it rather than take one from Docker's default pool. Any private range the host does not already route elsewhere will do.

**2. Write the rules into the `DOCKER-USER` chain**, the chain Docker consults ahead of its own. Every rule is scoped to that subnet as its source, so it governs only this container's traffic.

```sh
SUBNET=172.31.240.0/29
SFTP_ADDR=203.0.113.24     # the address your SFTP server resolves to
SFTP_PORT=22               # connection.server.port; 22 when unset
RESOLVER=192.0.2.53        # the resolver you hand the container in step 3

# Replies on an already-permitted connection, matched before anything below.
sudo iptables -I DOCKER-USER 1 -s "$SUBNET" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
# The one endpoint an exchange needs.
sudo iptables -I DOCKER-USER 2 -s "$SUBNET" -p tcp -d "$SFTP_ADDR" --dport "$SFTP_PORT" -j ACCEPT
# Name resolution -- omit both if you name the server by address instead.
sudo iptables -I DOCKER-USER 3 -s "$SUBNET" -p udp -d "$RESOLVER" --dport 53 -j ACCEPT
sudo iptables -I DOCKER-USER 4 -s "$SUBNET" -p tcp -d "$RESOLVER" --dport 53 -j ACCEPT
# Everything else the container tries to reach.
sudo iptables -I DOCKER-USER 5 -s "$SUBNET" -j DROP
```

The explicit rule numbers keep the `DROP` last: `-I` inserts at the top of the chain when given no position, and `-A` would append past the chain's trailing `RETURN`, where a rule is never reached. Read the result back with `sudo iptables -L DOCKER-USER -n --line-numbers`, and verify it as below.

**3. Run the container on that network.** Nothing else about either invocation changes.

```sh
# Headless CLI
docker run --rm --network alcove-egress --dns 192.0.2.53 \
  -v "${PWD}:/work" docker.io/gumdi/alcove exchange input.csv

# Console
docker run --rm --network alcove-egress --dns 192.0.2.53 \
  -p 127.0.0.1:3000:3000 \
  --env JOB_DATA_ROOT=/work \
  -v /host/work:/work \
  docker.io/gumdi/alcove:latest serve
```

`--dns` names the resolver the container uses, so the address the rules permit is one you chose. Drop the flag along with the two resolver rules if you name the server by address.

#### Substituting your own endpoint

`SFTP_ADDR` and `SFTP_PORT` stand for the server the two parties agreed on; there is no built-in endpoint to allow.

- **Headless CLI**: `connection.server.host` and `connection.server.port` from your `alcove.yaml`, the port being 22 when unset (see [`connection.server`](EXCHANGE_REFERENCE.md#connectionserver)).
- **Console**: the host and port you enter when you author the connection (see [Authoring the SFTP connection](CONSOLE.md#authoring-the-sftp-connection)). Re-authoring against a different server means revisiting the rules.

A hostname that resolves to several addresses needs a rule per address. Confirm the set with `dig +short <host>` and re-confirm it whenever the server's operator changes anything: an address that moves out of the allowlist stops the exchange with a connection failure.

**Naming the server by address instead.** Naming the server by address takes name resolution out entirely: drop the two resolver rules and the `--dns` flag, and the allowlist is one endpoint. The server is still authenticated by its pinned `host_key_fingerprint`, which is mandatory for a console-authored connection and effectively so for a containerized CLI run, which has no terminal and fails closed (see [SFTP host-key trust](CLI.md#sftp-host-key-trust)). The cost is maintenance: an address the server's operator changes has to be changed in the configuration and in the rules.

#### Verify it rather than assuming it

An allowlist that drops name resolution, and one whose `DROP` sits above the permit rules, both look like a working one until an exchange fails. Check both directions with `doctor host-key`, which connects far enough to read the server's host key and sends no credential (see [Reading a host key with `doctor host-key`](CLI.md#reading-a-host-key-with-doctor-host-key)); it exits 0 when it reached the server and 69 when it could not.

```sh
# Permitted: the endpoint you allowed. Prints a fingerprint, exits 0.
docker run --rm --network alcove-egress --dns 192.0.2.53 \
  docker.io/gumdi/alcove doctor host-key sftp://sftp.partner.example --connect-timeout 10s

# Blocked: the same host on a port you did not allow. Exits 69.
docker run --rm --network alcove-egress --dns 192.0.2.53 \
  docker.io/gumdi/alcove doctor host-key sftp://sftp.partner.example:2222 --connect-timeout 10s

# Blocked: a host you did not allow. Run it a second time without
# `--network alcove-egress`: a probe that fails for its own reasons proves
# nothing, so it has to succeed off the restricted network to count.
docker run --rm --network alcove-egress --dns 192.0.2.53 \
  docker.io/gumdi/alcove doctor host-key sftp://some.other.host --connect-timeout 10s
```

A blocked endpoint answers nothing rather than refusing, so each blocked row takes about its `--connect-timeout` to exit.

Probing by name is also the name-resolution check. A probe that fails by name and succeeds against the address means the rules are dropping resolution: permit the resolver, or name the server by address.

Alcove's image smoke workflow (`.github/workflows/image_smoke.yaml`) runs these steps against each image it builds: the permitted endpoint read by name, the denied port and the denied host refused, each of the three reached again off the restricted network, and the by-name probe refused once the resolver rules are removed. Your own subnet, resolver, server address, and port are still yours to check.

Finally, start the console once on the restricted network and confirm it still loads at `http://127.0.0.1:3000`.

#### What the restriction does not cover

- **The host and the operator's browser are unaffected.** This bounds one container's reach, not the machine's.
- **Name resolution is a permitted channel whenever you allow a resolver.** Name the server by address and drop the resolver rules if you need that closed too.
- **Traffic the host delivers to itself is not forwarded**, so `DOCKER-USER` does not decide whether a container reaches a service on the host's own address; close that at the host's `INPUT` chain if it matters to you.
- **It is not a substitute for the controls that protect the exchange.** The partner's material is bounded by the exchange protocol (see [SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security)); who reaches the console is bounded by the publish binding (see [Reachable only where you publish it](CONSOLE.md#reachable-only-where-you-publish-it)).

### Key file permissions in containers

Automated deployment tooling -- CI runners, container entrypoints, Kubernetes init containers, and orchestration scripts -- must not leave `.alcove.key` readable by other processes or users. The permission rule and what violating it costs are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#required-permissions). In a container, the account the container runs as (see [The user the image runs as](#the-user-the-image-runs-as)) has to own the `0600` file: a key file owned by another uid is unreadable, and the exchange fails before it starts.

**Mount the file at runtime; never copy `.alcove.key` into an image layer**, which anyone with pull access to the registry can read.

- **Docker**: bind-mount the directory that holds the key file, read-write, and name the file inside it with `--key-file`: `--mount type=bind,src=/host/path/secrets,dst=/run/secrets` with `--key-file /run/secrets/.alcove.key`. Do not mount the key file on its own: the CLI saves the rotated token after each successful exchange by writing a new file beside the old one and renaming it into place, and a rename onto a file that is itself a mount point fails (`EBUSY`). On Linux the key-file pre-flight refuses such a mount before the key exchange; elsewhere the save fails after it, and both parties must re-invite where the partner had already saved ([Out-of-sync tokens](WHEN_A_RUN_FAILS.md#out-of-sync-tokens)). For the same reason do not use a read-only mount or a Docker secret. Set the directory's owner to uid 1000 and the file to mode `0600` and owner uid 1000 on the host before the container starts.
- **Kubernetes**: a `Secret` volume is mounted read-only, so the key-file pre-flight refuses a key file inside one, and a copy kept in a `Secret` is stale after the first exchange. Provision the key file once onto a persistent volume of its own and name it with `--key-file`: [Kubernetes and OpenShift](#kubernetes-and-openshift). Do not use a `ConfigMap` for the key file.
- **CI runners**: write the token with `install -m 0600 /dev/stdin .alcove.key <<< "$TOKEN"` (bash) or `printf '%s' "$TOKEN" | install -m 0600 /dev/stdin .alcove.key` (POSIX sh) rather than `echo "$TOKEN" > .alcove.key`, which may leave a world-readable file depending on the runner's umask.

**Separate read-only config from read-write secrets.** If the working directory (containing `alcove.yaml` and input data) is mounted read-only, mount a separate read-write volume for the key file and use `--key-file` to redirect the CLI. Without `--key-file` the key file is the `.alcove.key` beside the configuration, so a run whose configuration folder is read-only stops at the key-file pre-flight, before any key exchange, naming the folder it cannot write. One exception needs the config and the directory holding it writable: under `signing.mode: certificate` a first contact with a partner you have not pinned records the fingerprint into `alcove.yaml` by renaming a new file over it (see [CLI.md](CLI.md#pinning-the-partners-certificate)), so either set `signing.partner_fingerprint` before that run or mount the configuration writable for it; a run that can do neither is refused before it connects. A configuration with no `metadata` or `standardization` block is not refused, but each successful run warns that it could not save them ([The columns and cleaning a run saves](CLI.md#the-columns-and-cleaning-a-run-saves)), so put both blocks in the file before you mount it read-only ([the steps](CLI.md#adding-the-blocks-to-a-read-only-configuration)).

```sh
# Docker
# /run/secrets must be read-write; the CLI writes the rotated token after each successful exchange
docker run \
  --mount type=bind,src=/data/config,dst=/work,readonly \
  --mount type=bind,src=/data/secrets,dst=/run/secrets \
  docker.io/gumdi/alcove exchange input.csv --key-file /run/secrets/.alcove.key
```

The Kubernetes form of the same split is in [Kubernetes and OpenShift](#kubernetes-and-openshift).

`--key-file` is accepted by `exchange` (reads the token on start and writes the rotated token back to the same path after a successful exchange) and by a quick exchange (the output path when `--save` is used).

**Verify before the first exchange:**

```sh
stat -c "%a %n" .alcove.key   # Linux
stat -f "%Lp %N" .alcove.key  # macOS
```

The output must show `600`. If it does not, the CLI emits a warning on load; correct the permissions before proceeding.

The manual procedure for confirming the Windows owner-only writers still
narrow ACLs correctly is in [TESTING.md](TESTING.md#verifying-windows-owner-only-file-protections).

### Mounting the signing key

The signing key file contains a long-lived private key, P-256 and, where it signs with both, ML-DSA-87, and must stay byte-for-byte stable, because a partner pins its fingerprint; the shared secret's key file (`.alcove.key`) rotates and must be written back. Mount them differently. Its custody properties are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#custody-and-persistence).

In the image, Alcove keeps it in the folder mounted at `/run/signing` (the image sets `ALCOVE_SIGNING_DIR=/run/signing` and never creates that folder), unless `signing.identity_file` or `--identity-file` names another path. With nothing mounted there, `alcove signing fingerprint` keeps it beside the configuration, as `.alcove-signing-identity.json` in `/work`, and says once, when it creates the key, that a folder of its own is optional and how to mount one; a run that uses it names the file and does not warn. With nothing mounted and no configuration, `alcove signing fingerprint` refuses (exit 64) rather than write the key where it is lost when the container ends. See [CLI.md](CLI.md#where-the-signing-key-lives).

**Give it a mount of its own, and mount that read-only.** Only `alcove signing fingerprint`, and, where there is none, `alcove config set signing.mode=certificate` and an `alcove accept` whose offer to make it you take, write it; an exchange and an `alcove record verify` write neither the file, its directory, nor anything beside it. So it does not go in the read-write `/run/secrets` mount above. The console finds the key by the same rule. It creates one only at the default location, the folder mounted at `/run/signing` or, with nothing mounted there, its data root, and reads one it is pointed at elsewhere (see [CONSOLE.md](CONSOLE.md#where-your-signing-key-is)). Once the key is made, mount its folder read-only there too.

Provision it once, against a directory writable for that one command:

```sh
docker run --rm \
  --mount type=bind,src=/data/signing,dst=/run/signing \
  docker.io/gumdi/alcove signing fingerprint \
  --identity "Agency A, a@agency-a.gov"
```

Then mount it read-only at `/run/signing` for every exchange, beside the read-write mount the key file needs, with `signing.mode: certificate` in the mounted `alcove.yaml`. Give the exchange a writable output folder too: the image's `WORKDIR` is `/work`, which this example mounts read-only, and a run with no output folder writes its record and receipt to the working directory, where a failed write only warns, so the exchange would complete while landing neither. In the output folder each run writes its result, record, verification keys, and receipt under its own time-stamped names ([Where a run's files go](spec/EXCHANGE_RECORD.md#where-a-runs-files-go)).

```sh
docker run \
  --mount type=bind,src=/data/config,dst=/work,readonly \
  --mount type=bind,src=/data/secrets,dst=/run/secrets \
  --mount type=bind,src=/data/signing,dst=/run/signing,readonly \
  --mount type=bind,src=/data/out,dst=/run/out \
  docker.io/gumdi/alcove exchange input.csv /run/out/ \
  --key-file /run/secrets/.alcove.key
```

On Kubernetes, keep the signing key file in a Secret, but do not mount the Secret where the CLI reads it. Under the pod's `fsGroup` the kubelet adds group read to every file of a Secret volume, so a file mounted at `defaultMode: 0600` is mode `0640` in the pod, and the CLI warns that other users can read the signing private key. Copy it into a memory volume of its own, owner-only, with an init container, and mount that read-only. The init container takes the same security settings as the exchange's container ([The container's security settings](#the-containers-security-settings)). The [Helm chart](#installing-with-helm) does this for you.

```yaml
# Kubernetes: the signing key's Secret, copied owner-only into a memory volume
initContainers:
  - name: signing-identity
    image: docker.io/gumdi/alcove:X.Y.Z
    command:
      - sh
      - -c
      - umask 077 && cp -L /run/signing-secret/* /run/signing/ && chmod 600 /run/signing/*
    volumeMounts:
      - name: signing-secret
        mountPath: /run/signing-secret
        readOnly: true
      - name: signing
        mountPath: /run/signing
containers:
  - name: alcove
    volumeMounts:
      - name: signing
        mountPath: /run/signing
        readOnly: true
volumes:
  - name: signing-secret
    secret:
      secretName: alcove-signing-identity
      defaultMode: 0440
  - name: signing
    emptyDir:
      medium: Memory
      sizeLimit: 1Mi
```

**Replacing it.** `alcove signing fingerprint --force` makes a new key, with a new fingerprint each partner must trust ([what that costs](CLI.md#regenerating)), so run it as you provisioned the file, against the directory mounted writable, then mount it read-only again. The default image makes a key that also signs with ML-DSA-87; the `-fips` image makes one that signs with ECDSA P-256 alone, and refuses one with both. On Kubernetes the pod reads a copy of the Secret, so a key made there would change only the copy: make it outside the cluster and replace the Secret's content with the new file, which the next run's init container copies in.

On any platform:

- **Make the host directory durable, and back it up.** Losing the file means creating a new signing key with a new fingerprint, which every partner who pinned the old one refuses until they trust the new one on their side, from their refusal of it.
- **Never put it in a directory the partner writes into.** In a shared-folder exchange the shared folder is exactly that, and a signing key file there hands the partner the private key that signs for you with every partner. On the command line, the commands that make the key refuse to make it beside a configuration inside a folder they know by path to be shared, and in any other shared-folder exchange name the configuration's folder where the key goes in it, for you to check ([CLI.md](CLI.md#where-the-signing-key-lives)); a run only warns. The console checks its own mounts and refuses such a run (see [CONSOLE.md](CONSOLE.md#signing-a-receipt-and-noting-where-the-result-is-filed)).

### Kubernetes and OpenShift

The CLI role runs on Kubernetes as a Job: one pod conducts one exchange and exits, and its exit code is the outcome. The manifests below provision the key file once with a Job, then run the exchange on a schedule with a CronJob. The same manifests install as a Helm chart ([Installing with Helm](#installing-with-helm)). The console role is not covered.

**Run on kind, MicroShift, and OpenShift Local.** The manifests are applied on every image change to a local kind cluster under the Pod Security `restricted` profile, once as the image's own user and once as an arbitrary uid with gid 0, on each Kubernetes version below ([TESTING.md](TESTING.md#kubernetes-example-check)).

They were also run once by hand on two OpenShift builds, under `restricted-v2` with no SCC grant. On each, the SFTP and WebRTC exchanges completed the provisioning Job and a scheduled run.

- **MicroShift 4.19** (the OKD build, Kubernetes 1.32.8, CRI-O, arm64), with an image built from staging after v0.9.0-beta.1: that release does not yet have the numeric `USER` and group-0 ownership these steps rely on. The chart with `podSecurityContext.fsGroup: null` was admitted and ran. The node's kernel had no SELinux.
- **OpenShift Local 2.66.0** (OpenShift 5.0.3, Kubernetes 1.36.6, arm64), a single-node cluster on one Mac, with the partner on the same Mac, outside the cluster. The image was built from staging after v0.9.0-beta.2, and both `fsGroup: 1000` lines were deleted. The node ran SELinux in enforcing mode. The chart with `podSecurityContext.fsGroup: null` was linted and admitted by a server dry run, and was not run.

Not exercised: a managed cluster, a cluster of more than one node, OpenShift on amd64, and, on OpenShift, a `filedrop` exchange or an exchange with a released image. Confirm the key file's mode on your cluster, as below.

OpenShift's `ClusterImagePolicy` refused the signed release image ([Admitting only the released image](#admitting-only-the-released-image)).

#### Versions tested

CI tests the oldest and the newest Kubernetes minor version the Kubernetes project maintains. Each Kubernetes row gives the date the version was added to the tests. Each version has a job of its own in every Image Smoke run, so the date it last ran is in that workflow's run history.

| Platform | Version | Added | Last run |
| --- | --- | --- | --- |
| Kubernetes | 1.35.8 | 2026-12-10 | [run history](https://github.com/georgetown-mdi/alcove/actions/workflows/image_smoke.yaml) |
| Kubernetes | 1.37.0 | 2026-12-10 | [run history](https://github.com/georgetown-mdi/alcove/actions/workflows/image_smoke.yaml) |
| MicroShift (OKD) | 4.19, Kubernetes 1.32.8 | - | 2026-12-10, one run by hand, not in CI |
| OpenShift Local | 2.66.0: OpenShift 5.0.3, Kubernetes 1.36.6 | - | 2026-12-25, one run by hand, not in CI |

#### The user the pod runs as

- **Set no `runAsUser`.** The image's `USER` is numeric, `1000:1000`, so a pod with `runAsNonRoot: true` and no `runAsUser` is admitted under the `restricted` profile and runs as uid 1000. A named user would be refused at container start, since the kubelet cannot tell whether a name is root.
- **OpenShift picks the uid.** Its default `restricted-v2` SCC runs the pod as a uid from the namespace's range, with gid 0. The image's `/work` and home directory belong to group 0 with the owner's permissions, so that uid can write them. On OpenShift Local each pod ran as the first uid of its project's range, with gid 0. An explicit `runAsUser` works the same way; give it `runAsGroup: 0`.
- **`fsGroup` makes the volumes writable.** Most storage presents a new volume owned by root, and `fsGroup` hands it to that group. The example sets `fsGroup: 1000`, the image's gid. On OpenShift, delete the line: the SCC assigns one from the namespace's range, and refuses a value outside it, as `restricted-v2` refused `fsGroup: 1000` on MicroShift and on OpenShift Local. With the line deleted, the pod writes its volumes only where the storage applies the assigned `fsGroup` or creates writable directories: on a CSI driver with `fsGroupPolicy: None`, the volume stayed root-owned with mode `0755` and the pod could not write it. Set the claims' `storageClassName` to a class whose CSI driver applies `fsGroup`, as one with `fsGroupPolicy: File` did on MicroShift and on OpenShift Local.
- **`fsGroupChangePolicy: OnRootMismatch`** applies that ownership only while the volume's top directory does not already have it. With the default, `Always`, the kubelet re-applies group ownership at every pod start, and on a kind `local` volume that left `.alcove.key` at mode `0660` for the next run, which the CLI notes and the run corrects when it saves the next key ([Key file security](SECURITY_DESIGN.md#key-file-security)); under `OnRootMismatch` it stayed `0600`. A CSI driver with `fsGroupPolicy: File` gave the same two results on MicroShift and on OpenShift Local, `0660` under `Always` and `0600` under `OnRootMismatch`. Storage drivers apply `fsGroup` differently, so check yours after the second run: its log must not hold the line `/run/key/.alcove.key has permissions 0660`.

#### The container's security settings

The pods set the four settings strict cluster baselines ask for, all of which the `restricted` profile and OpenShift's `restricted-v2` SCC admit:

- **`readOnlyRootFilesystem: true`.** A `filedrop` exchange writes only to the paths it is given: the key file's volume, the results folder on the data volume, and the shared folder. It writes nothing under the image's own `/work`, which is the working directory, so every path in the pod's arguments is absolute. It writes nothing under the home directory either, which Alcove uses only to expand a `~` you wrote yourself. An `sftp` or `webrtc` exchange ran on a read-only root on MicroShift and on OpenShift Local, not in the kind check ([TESTING.md](TESTING.md#kubernetes-example-check)).
- **`/tmp` is an `emptyDir`**, the one writable path outside the volumes. `alcove doctor probe` writes the SMB credentials file it hands `smbclient`, and the small files it copies to the share, to a directory it creates under `/tmp` and removes when it finishes ([Checking a network shared folder](CLI.md#checking-a-network-shared-folder)). A `filedrop` exchange and `alcove doctor mount` write nothing there. The volume is memory-backed so the credentials file never reaches the node's disk. Whether `smbclient` itself writes anywhere else under a read-only root has not been measured.
- **`capabilities: drop: [ALL]`** and **`allowPrivilegeEscalation: false`**, on the container. The CLI needs no capability.
- **`seccompProfile: RuntimeDefault`**, on the pod.

Under Docker the same settings are `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges`; Docker applies its default seccomp profile unless told not to.

#### Provisioning the key file once

The key file rotates after every exchange, so it cannot live in a `Secret`: a copy taken before a run is stale after it. A volume re-seeded from such a copy turns a lost key volume into a failed key exchange instead of a missing file, and both parties re-invite either way ([Out-of-sync tokens](WHEN_A_RUN_FAILS.md#out-of-sync-tokens)).

Write it once instead, from the invitation your partner sent:

1. **Put the invitation in a `Secret`**, mounted read-only into the provisioning Job alone.
2. **Run the provisioning Job** while your partner runs its side. It runs [`alcove exchange --invitation`](CLI.md#provisioning-the-key-file-from-an-invitation), which writes the key file just before its first network contact and then conducts the first exchange. Applied again with the same invitation, it runs from the key already there rather than writing it again, so it cannot overwrite a rotated key; over a key from another invitation it refuses to run. Before it writes the key, it checks the invitation's terms against `alcove.yaml`. It pins the signing fingerprint your partner's invitation states only where `alcove.yaml` can be written, so with the read-only `ConfigMap` below, set the pin beforehand as that item describes. It does not detect an invitation whose secret was already used.
3. **Once it succeeds, delete the Job and the invitation `Secret`**, and create the CronJob.

If the key volume is lost, the next scheduled run stops at the missing key file (exit 64). Re-invite, put the new invitation in the `Secret`, and run the provisioning Job again.

#### Volumes

- **The key file has a volume of its own**, separate from the data. `ReadWriteOncePod` lets one pod at a time mount it; use `ReadWriteOnce` where your storage class does not offer it.
- **Keep the key volume when its claim is deleted.** Give it a storage class whose `reclaimPolicy` is `Retain`, or set the bound volume's policy after the provisioning Job: `kubectl patch pv "$(kubectl get pvc alcove-key -o jsonpath='{.spec.volumeName}')" -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'`.
- **The data volume** holds the input file, which your own process writes there, and the results folder, where each run writes its result and records owner-only under the pod's uid.
- **`alcove.yaml` comes from a `ConfigMap`**, mounted read-only: it holds no shared secret. Reference any credential in it as an [`@`-file](EXCHANGE_REFERENCE.md#file-references) and mount that from a `Secret`. A read-only configuration cannot record anything, so settle beforehand what an unattended run would otherwise write or ask ([What an unattended run refuses rather than asking](CLI.md#what-an-unattended-run-refuses-rather-than-asking)), the `metadata` and `standardization` blocks included ([the steps that add them](CLI.md#adding-the-blocks-to-a-read-only-configuration)). Under `signing.mode: certificate`, set `signing.partner_fingerprint` in it before the provisioning Job runs: the Job cannot record the fingerprint your partner's invitation states, and its refusal prints that value.
- **A shared-folder exchange** mounts the shared folder as one more volume, at the path `connection.path` names.

#### Batch behavior

- **`concurrencyPolicy: Forbid`** skips a scheduled start while the previous run is still going, as `flock` does for cron ([Schedule it](../site/guides/cli-schedule.md)). Two runs from one key file must never overlap ([Runs that overlap, and runs that wait](CLI.md#runs-that-overlap-and-runs-that-wait)).
- **`backoffLimit: 0`**: no pod is retried within a Job. Only exit 69 may be retried, and only while your partner is still running, and exit 66 from `alcove exchange` waits for the input file; every other failure repeats on a retry, and a retry after exit 73 conducts a second exchange ([Logs, and what the exit code tells the scheduler](CLI.md#logs-and-what-the-exit-code-tells-the-scheduler)). The next scheduled run is the retry. A run that stopped between the two parties' key saves does not need one: the next run heals it ([Out-of-sync tokens](WHEN_A_RUN_FAILS.md#out-of-sync-tokens)).
- **`podFailurePolicy`** marks the Job failed by rule on exit 65 and 77, which a person has to settle before the next run: by running the same command again where the message of a 77 says to, by confirming a changed SFTP host key with the server's administrator, or otherwise by a new invitation ([Exit codes](WHEN_A_RUN_FAILS.md#exit-codes)), so an alert can tell them from a failure the next run may clear. It requires `restartPolicy: Never`.
- **`activeDeadlineSeconds`** bounds the run. Set it above the time the run may wait for its partner, `--peer-timeout` plus `inactivity_timeout_ms` ([Shared options](EXCHANGE_REFERENCE.md#shared-options)) -- two hours by default on `sftp` and `filedrop` -- plus the matching time on your data, and 11 minutes where the run [starts the server](EXCHANGE_REFERENCE.md#on-demand-server-provisioning). The example's three hours fits the defaults on a small exchange. On a large one, a run on `sftp` or `filedrop` that sets no `inactivity_timeout_ms` waits longer for each of its partner's matching steps: 1 hour 50 minutes where the larger party has 1,000,000 values to match, and 8 hours at 8,388,608 ([FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#the-wait-through-a-partners-psi-step)). An `alcove init` configuration that holds the line `inactivity_timeout_ms: 3600000` sets that value and keeps the one-hour wait: remove the line to get the longer wait. Set the deadline above that wait too, or set `inactivity_timeout_ms` to end a silent partner's run sooner. A run the deadline stops ends the Job with the reason `DeadlineExceeded`; read that rather than a container exit code.
- **Logs**: every diagnostic, the outcome line included, is on `stderr`; with a results folder named, `stdout` is empty. Point your log collector at the container's `stderr` and leave out `--log-file`. Keep what it collects if you keep an account of what you disclose: no later run reads it back, so after a run that was killed, look there for whether it was about to send your data ([Exits 134 and 137](WHEN_A_RUN_FAILS.md#exits-134-and-137-the-run-was-killed)). Act on the exit code, which the pod reports as its container's `terminated.exitCode` ([Exit codes](WHEN_A_RUN_FAILS.md#exit-codes)).
- **Memory**: the CLI reads the container's memory limit and warns, before it connects, of a run that may need more ([Giving a run more memory](#giving-a-run-more-memory)), so set `resources.limits.memory` for the size of your exchange.

#### Egress

What the pod reaches outbound depends on the channel; the full tables are in [Network requirements](NETWORK_REQUIREMENTS.md).

- **`sftp`**: TCP to the SFTP server's host and port, 22 by default, and DNS unless the server is named by address.
- **`filedrop`**: nothing; the shared folder is a volume.
- **`webrtc`**: the coordination server over WSS, TCP 443; the STUN servers your configuration and the accepted invitation name, and `stun.l.google.com:19302` where neither names one (a pod on MicroShift and one on OpenShift Local reached it over UDP and got an answer); the TURN relay; and any other row of [CLI over WebRTC](NETWORK_REQUIREMENTS.md#cli-over-webrtc) your configuration names, such as a WebSocket relay or a relay registrar. An invitation from a hosted site whose build names the project relay's STUN server, `turn.alcoveproject.org` on UDP 3478, names it beside the relay, and the relay then learns the pod's public address ([PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe)).

A `NetworkPolicy` matches addresses, not names, so an allowlist for a named server is kept up to date by hand.

#### The manifests

Replace `X.Y.Z` with the release you run, and fill in the invitation and your `alcove.yaml`. The first block holds the invitation, the configuration, and the two volumes:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: alcove-invitation
type: Opaque
stringData:
  invitation: "the invitation your partner sent"
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: alcove-config
data:
  alcove.yaml: |
    # your alcove.yaml
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: alcove-key
spec:
  accessModes: [ReadWriteOncePod]
  resources:
    requests:
      storage: 1Mi
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: alcove-data
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi
```

The provisioning Job:

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: alcove-provision
spec:
  backoffLimit: 0
  activeDeadlineSeconds: 10800
  podFailurePolicy:
    rules:
      - action: FailJob
        onExitCodes:
          containerName: alcove
          operator: In
          values: [65, 77]
  template:
    spec:
      restartPolicy: Never
      securityContext:
        runAsNonRoot: true
        fsGroup: 1000 # OpenShift: delete this line
        fsGroupChangePolicy: OnRootMismatch
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: alcove
          image: docker.io/gumdi/alcove:X.Y.Z
          args:
            - exchange
            - /data/input.csv
            - /data/results
            - --config-file
            - /config/alcove.yaml
            - --key-file
            - /run/key/.alcove.key
            - --invitation
            - "@/run/invitation/invitation"
          securityContext:
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
            capabilities:
              drop: [ALL]
          volumeMounts:
            - name: config
              mountPath: /config
              readOnly: true
            - name: invitation
              mountPath: /run/invitation
              readOnly: true
            - name: key
              mountPath: /run/key
            - name: data
              mountPath: /data
            - name: tmp
              mountPath: /tmp
      volumes:
        - name: config
          configMap:
            name: alcove-config
        - name: invitation
          secret:
            secretName: alcove-invitation
            defaultMode: 0440
        - name: key
          persistentVolumeClaim:
            claimName: alcove-key
        - name: data
          persistentVolumeClaim:
            claimName: alcove-data
        - name: tmp
          emptyDir:
            medium: Memory
            sizeLimit: 16Mi
```

The scheduled exchange, the same pod without the invitation:

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: alcove-exchange
spec:
  schedule: "0 2 * * *"
  concurrencyPolicy: Forbid
  jobTemplate:
    spec:
      backoffLimit: 0
      activeDeadlineSeconds: 10800
      podFailurePolicy:
        rules:
          - action: FailJob
            onExitCodes:
              containerName: alcove
              operator: In
              values: [65, 77]
      template:
        spec:
          restartPolicy: Never
          securityContext:
            runAsNonRoot: true
            fsGroup: 1000 # OpenShift: delete this line
            fsGroupChangePolicy: OnRootMismatch
            seccompProfile:
              type: RuntimeDefault
          containers:
            - name: alcove
              image: docker.io/gumdi/alcove:X.Y.Z
              args:
                - exchange
                - /data/input.csv
                - /data/results
                - --config-file
                - /config/alcove.yaml
                - --key-file
                - /run/key/.alcove.key
              securityContext:
                readOnlyRootFilesystem: true
                allowPrivilegeEscalation: false
                capabilities:
                  drop: [ALL]
              volumeMounts:
                - name: config
                  mountPath: /config
                  readOnly: true
                - name: key
                  mountPath: /run/key
                - name: data
                  mountPath: /data
                - name: tmp
                  mountPath: /tmp
          volumes:
            - name: config
              configMap:
                name: alcove-config
            - name: key
              persistentVolumeClaim:
                claimName: alcove-key
            - name: data
              persistentVolumeClaim:
                claimName: alcove-data
            - name: tmp
              emptyDir:
                medium: Memory
                sizeLimit: 16Mi
```

#### Keeping the key in Vault

Where a cluster runs Vault or OpenBao, the shared secret can live in one of its KV version 2 secrets in place of the key volume, through the configuration's [`key_store`](EXCHANGE_REFERENCE.md#key-store) block. The CronJob then mounts no writable volume for the key: the run signs in to Vault with the pod's service account token, reads the secret before it connects, and writes each rotated secret back with check-and-set.

On the Vault side, with the Kubernetes auth method enabled and configured for your cluster as Vault's own documentation describes:

1. **A policy for the one secret.** Rotation needs `read` and `update`. Add `create` only while a provisioning Job, an `alcove invite` or `alcove accept`, or `alcove config move-key` writes the secret's first version, then remove it:

   ```hcl
   path "secret/data/alcove/agency-b" {
     capabilities = ["read", "update"]
   }
   ```

   ```sh
   vault policy write alcove-agency-b alcove-agency-b.hcl
   ```

2. **A role binding it to the job's service account**, here `alcove-runner` in the namespace `alcove`. The role is what `key_store.auth.role` names:

   ```sh
   vault write auth/kubernetes/role/alcove-agency-b \
     bound_service_account_names=alcove-runner \
     bound_service_account_namespaces=alcove \
     token_policies=alcove-agency-b token_ttl=15m
   ```

   A run can outlast `token_ttl`, since it waits for the partner before it writes the rotated secret. When Vault refuses the run's token because it has expired, the run signs in once more, reading the service account token file again, since the kubelet replaces that token before it expires, and repeats the request, so `token_ttl` can stay short. Each request signs in again at most once. A request refused again after the new sign-in fails with the step to check the Vault policy, since Vault refused a token it had just issued.

3. **The first version of the secret**, written one of three ways, each needing `create`:

   - **From an invitation.** Run the [provisioning Job](#provisioning-the-key-file-once) with the `key_store` configuration: `alcove exchange --invitation` writes the invitation's key into the secret; over a secret that already holds that invitation's key it runs from the key there rather than writing it again, and over a secret holding another key it refuses to run. An `alcove accept` that keeps that configuration writes it too: an online one that runs the exchange stores the key its exchange rotates from the invitation's, and any other, such as one offline or under `--no-run`, stores the invitation's own secret (an offline one over a `webrtc` configuration, given an input file, then runs the exchange). Neither writes a key file.
   - **With a new exchange.** `alcove invite` or `alcove accept` given the Vault flags writes a new configuration holding the `key_store` block and the key into the secret, with no key file ([Key store](EXCHANGE_REFERENCE.md#key-store)):

     ```sh
     alcove accept --vault-address https://vault.example.org:8200 \
       --vault-path alcove/agency-b --vault-role alcove-agency-b \
       "@invitation.txt" input.csv
     ```

   - **From a key file you already have.** Name the secret in the configuration with `alcove config set`, then move the key file into it with `alcove config move-key`, which removes the file only once the secret holds the same contents ([Moving a key file into Vault](CLI.md#moving-a-key-file-into-vault)). Stop running the exchange from where the key file was ([The key file on the scheduling machine](CLI.md#the-key-file-on-the-scheduling-machine)):

     ```sh
     alcove config set --config-file /config/alcove.yaml \
       key_store.backend=vault \
       key_store.address=https://vault.example.org:8200 \
       key_store.path=alcove/agency-b \
       key_store.auth.method=kubernetes key_store.auth.role=alcove-agency-b
     alcove config move-key --config-file /config/alcove.yaml \
       --key-file /key/.alcove.key
     ```

   Each of these signs in as a run does, so run it in a pod of the bound service account, such as a one-off Job with the CronJob's pod template, with the configuration and, for the move, the key file mounted writable.

4. **Check it before the first scheduled run** with [`alcove doctor key-store`](CLI.md#checking-the-vault-key-store): run a one-off Job with the CronJob's pod template, changed as the list below describes, and its `args` replaced by `["doctor", "key-store", "--config-file", "/config/alcove.yaml"]`, so it signs in as the run's service account. It reports the sign-in, the read, and whether the policy grants the write a run makes, each with what to do, and writes nothing to the secret. Asking Vault about the write needs `update` on `sys/capabilities-self`.

In the manifests above:

- **Remove the key volume** and its claim, and the `--key-file` argument; the run does not read the key file when `key_store` is set.
- **Run the pod as the bound service account**, `serviceAccountName: alcove-runner`, with its token mounted, which is the default. A token at another path is named with `key_store.auth.service_account_token`.
- **Set `concurrencyPolicy: Forbid`** as before. A second copy that runs anyway has its write refused by the check-and-set and exits 69, and the recovery is in [Out-of-sync tokens](WHEN_A_RUN_FAILS.md#out-of-sync-tokens).
- **Allow egress to Vault's address**, beside the exchange's own ([Egress](#egress)). Where the pod's environment sets `HTTPS_PROXY`, list Vault's host in `NO_PROXY` too.
- **A Vault certificate from a private CA** is trusted by mounting that CA's certificate, from a `ConfigMap`, and naming the file in the container's `NODE_EXTRA_CA_CERTS` environment variable. Without it, the run stops before it connects with `fetch failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE)`.
- **The configuration can stay read-only** for every run, as the [Volumes](#volumes) list says, once nothing is left for a run to record in it: set `connection.server.host_key_fingerprint` on `sftp`, and `signing.partner_fingerprint` under `signing.mode: certificate`, before the first scheduled run.

### Installing with Helm

The chart in `charts/alcove` renders the manifests in [Kubernetes and OpenShift](#kubernetes-and-openshift) from a values file, and everything that section says about them applies to it. With only the image and your configuration set, it renders those manifests field for field, apart from the labels it adds and the invitation Secret, which you create; a test holds the two together. The kind cluster check installs it under the same two identities ([TESTING.md](TESTING.md#kubernetes-example-check)).

Each release publishes the chart as `alcove-chart`, at the release's version, to both registries the image is on. The two are the same package under the same digest, signed on each:

- `oci://ghcr.io/georgetown-mdi/alcove-chart`
- `oci://registry-1.docker.io/gumdi/alcove-chart`, the Docker Hub repository `docker.io/gumdi/alcove-chart`

The commands below name the chart as `$CHART`, and `--version X.Y.Z` picks the release, whose image the chart runs by default:

```sh
CHART=oci://ghcr.io/georgetown-mdi/alcove-chart
helm show values "$CHART" --version X.Y.Z
```

Verify the chart's signature before you install it ([Verifying a Release](VERIFYING_A_RELEASE.md#helm-chart)). The chart is also `charts/alcove` in a checkout of the release tag; to install from there, use the checkout's path in place of `"$CHART" --version X.Y.Z`.

#### A values file

```yaml
image:
  tag: X.Y.Z
  digest: sha256:... # the digest you verified
schedule: "0 2 * * *"
timeZone: America/New_York
config:
  alcoveYaml: |
    # your alcove.yaml
signing:
  identitySecret: alcove-signing-identity
keyVolume:
  storageClassName: retained # a class whose reclaimPolicy is Retain
resources:
  limits:
    memory: 4Gi
```

| Value | Default | What it sets |
| --- | --- | --- |
| `image.repository` | `docker.io/gumdi/alcove` | The image; `ghcr.io/georgetown-mdi/alcove` is the same release. |
| `image.tag` | the chart's release | The image tag. |
| `image.digest` | none | With it set, the pods name the image as `tag@digest` ([Admitting only the released image](#admitting-only-the-released-image)). |
| `imagePullSecrets` | none | Secrets for pulling from a registry mirror. |
| `schedule` | `0 2 * * *` | When the CronJob starts a run. |
| `timeZone` | the cluster's | The time zone the schedule is read in. |
| `suspend` | `false` | `true` keeps the CronJob from starting runs. |
| `activeDeadlineSeconds` | `10800` | The bound on each run ([Batch behavior](#batch-behavior)). |
| `config.alcoveYaml` | none | The content of your `alcove.yaml`. Set this or `config.existingConfigMap`. |
| `config.existingConfigMap` | none | A ConfigMap you manage, holding `alcove.yaml`. |
| `exchange.inputFile` | `/data/input.csv` | The input file, on the data volume. |
| `exchange.resultsFolder` | `/data/results` | The results folder, on the data volume. |
| `provisioning.enabled` | `false` | `true` renders the provisioning Job in place of the CronJob. |
| `provisioning.invitationSecret` | `alcove-invitation` | The Secret holding your partner's invitation. |
| `signing.identitySecret` | none | A Secret holding the signing key file, copied owner-only by an init container into a memory volume mounted read-only at `/run/signing` ([Mounting the signing key](#mounting-the-signing-key)). |
| `keyStore.backend` | none | `vault` keeps the shared secret in Vault or OpenBao in place of the key volume ([The key in Vault](#the-key-in-vault)). |
| `keyStore.address`, `keyStore.mount`, `keyStore.path` | none, `secret`, none | The server, the KV version 2 mount, and the secret's path under it. |
| `keyStore.auth.role`, `keyStore.auth.mount` | none, `kubernetes` | The Vault role bound to the pod's service account, and where the Kubernetes auth method is mounted. |
| `keyStore.auth.serviceAccountToken` | the pod's own token | The service account token's file, as `@path`. |
| `caCertificate.configMap`, `caCertificate.key` | none | A ConfigMap you manage holding a CA's certificate, and the key it is under. Set both, and the chart mounts it and names the file in `NODE_EXTRA_CA_CERTS` ([The key in Vault](#the-key-in-vault)). |
| `serviceAccount.create` | `false` | `true` creates a service account and runs the pods as it. |
| `serviceAccount.name` | none | The account's name. With `create` left `false`, an existing account the pods run as; with neither set, the namespace's default account. |
| `keyVolume.existingClaim` | none | A claim you manage for the key file, used in place of the chart's. |
| `keyVolume.storageClassName` | the cluster's default | The key claim's storage class. |
| `keyVolume.accessModes` | `[ReadWriteOncePod]` | Use `[ReadWriteOnce]` where your storage class does not offer `ReadWriteOncePod`. |
| `keyVolume.size` | `1Mi` | The key claim's size. |
| `dataVolume.existingClaim` | none | A claim you manage for the input and results, used in place of the chart's. |
| `dataVolume.storageClassName` | the cluster's default | The data claim's storage class. |
| `dataVolume.accessModes` | `[ReadWriteOnce]` | The data claim's access modes. |
| `dataVolume.size` | `1Gi` | The data claim's size. |
| `podSecurityContext` | as in the manifests | The pod's security context. On OpenShift, set `podSecurityContext.fsGroup` to `null`. |
| `resources` | none | Requests and limits; set `limits.memory` for the size of your exchange. |
| `extraEnv` | none | Environment variables for the container that runs the CLI, each a Kubernetes env entry: a `name` and either a string `value` or a `valueFrom`. An entry takes its value from a Secret with `valueFrom.secretKeyRef`, so a secret need not sit in the values file. |
| `extraVolumes`, `extraVolumeMounts` | none | More volumes: a shared folder at the path `connection.path` names, or a Secret holding an `@`-file credential. |
| `fullnameOverride` | the release name, followed by `-alcove` unless it already contains `alcove` | The prefix of every object's name, cut to 40 characters. |

No value sets `backoffLimit`, `concurrencyPolicy`, `podFailurePolicy`, or the container's security settings. `backoffLimit` stays `0` because only exit 69 may be retried, and a retry after exit 73 conducts a second exchange ([Batch behavior](#batch-behavior)). A value the chart does not have is refused.

#### Installing, provisioning, and scheduling

Name the release `alcove`, so the objects take the names the manifests use, such as `alcove-key`.

1. **Install, suspended**: `helm install alcove "$CHART" --version X.Y.Z -f values.yaml --set suspend=true`. This creates the configuration, the two volumes, and the CronJob, which starts no run.
2. **Put your input file on the data volume** at `exchange.inputFile`. If your process already writes to a claim of its own, set `dataVolume.existingClaim` to it instead, and start at step 3.
3. **Put the invitation in a Secret**: `kubectl create secret generic alcove-invitation --from-file=invitation=./invitation.txt`. The invitation is never a value, because Helm keeps every revision's values in the namespace.
4. **Provision**, while your partner runs its side: `helm upgrade alcove "$CHART" --version X.Y.Z -f values.yaml --set provisioning.enabled=true`. This replaces the CronJob with the provisioning Job, so no scheduled run overlaps it. Watch it with `kubectl get job alcove-provision --watch`. If it fails, read its log. If the run was refused before it connected, no key file was written: fix what the log names, then run it again by upgrading once with `provisioning.enabled=false` and once more with `true`. Otherwise the key file is already written, and the Job run again with the same invitation runs from it rather than writing it again ([the CLI's rule](CLI.md#provisioning-the-key-file-from-an-invitation)): to retry without the invitation, upgrade with `provisioning.enabled=false`, which replaces the Job with the CronJob, and start one run from it with `kubectl create job --from=cronjob/alcove-exchange alcove-retry`, which runs without the invitation.
5. **Schedule**: once the Job completes, `helm upgrade alcove "$CHART" --version X.Y.Z -f values.yaml`. This removes the Job and creates the CronJob, running on schedule. Delete the Secret: `kubectl delete secret alcove-invitation`.

Later upgrades leave the key file as the last run left it.

#### The key volume

The chart never writes the key file: the provisioning Job's `alcove exchange --invitation` writes it, and every run after it rotates the token in place. The chart holds no key object, only the claim the file lives on, and that claim is annotated `helm.sh/resource-policy: keep`:

- **`helm uninstall` leaves it**, and deletes the CronJob, the configuration, and the data claim the chart created. Keep your results apart by setting `dataVolume.existingClaim`.
- **A reinstall under the same release name takes it back.** Under another name the chart creates an empty claim, and the first run stops at the missing key file (exit 64); set `keyVolume.existingClaim` to the kept claim instead.
- **The claim's volume still follows its reclaim policy** once the claim itself is deleted, so give it a storage class whose `reclaimPolicy` is `Retain`, as for the manifests ([Volumes](#volumes)).

#### The key in Vault

With `keyStore.backend: vault`, the chart writes the `keyStore` values as the [`key_store`](EXCHANGE_REFERENCE.md#key-store) block of your `alcove.yaml`, creates no key claim, and passes no `--key-file`. Set up the Vault side as [Keeping the key in Vault](#keeping-the-key-in-vault) describes, and bind the role to the service account the pods run as:

```yaml
keyStore:
  backend: vault
  address: https://vault.example.org:8200
  path: alcove/agency-b
  auth:
    role: alcove-agency-b
serviceAccount:
  create: true
  name: alcove-runner
```

- **Leave `key_store` out of `config.alcoveYaml`**: the chart refuses a configuration that already holds the block. With `config.existingConfigMap`, `keyStore` is refused. You can write `key_store` into that ConfigMap yourself, and the chart then still creates the key claim, which the run does not use.
- **No Vault token or other secret is a value.** The run signs in with the pod's service account token, which Kubernetes mounts into every pod.
- **Provisioning** is the same steps as above: the provisioning Job's `alcove exchange --invitation` writes the secret's first version, which needs the `create` capability in the Vault policy while it runs.
- **Allow egress to Vault's address**, as for the manifests, and list its host in `NO_PROXY` where `extraEnv` sets `HTTPS_PROXY`.
- **A Vault certificate from a private CA** is trusted by putting that CA's certificate in a `ConfigMap` and naming it in `caCertificate`: the chart mounts the certificate read-only and names the file in the container's `NODE_EXTRA_CA_CERTS` environment variable. Without it, the run stops before it connects with `fetch failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE)`. Create the `ConfigMap` with `kubectl create configmap vault-ca --from-file=ca.crt=./vault-ca.pem`, and set:

  ```yaml
  caCertificate:
    configMap: vault-ca
    key: ca.crt
  ```

  An `extraEnv` entry named `NODE_EXTRA_CA_CERTS` replaces the one `caCertificate` sets; the certificate is still mounted.

### Admitting only the released image

A cluster can refuse to run an Alcove image that this project's release workflow did not sign, by checking the signature when the pod is admitted, and can refuse one that has no build provenance attestation from that workflow, by checking the attestation.

The example is two [Kyverno](https://kyverno.io/) `ImageValidatingPolicy` objects, one for each check. What has been run on a cluster ([the evidence](notes/cosign-keyless-signing.md#admission)):

- **Both policies** have been run on Kubernetes 1.37 with Kyverno 1.20 against the images of releases v0.9.0-beta.2 and v0.9.0-beta.3 from Docker Hub and from ghcr.io. Each admits the release image and refuses one with neither signature nor attestation, whether it arrives in a new pod or as a change to a running pod's container or init container. An ordinary pod update and a Job running the release image were not refused. Each also refused v0.9.0-beta.3's image when the policy's identity named a branch.
- **The signature policy requires the Cosign signature itself.** It refuses an image that has only the attestation, as `cosign verify` does. It admits v0.9.0-beta.1's image from ghcr.io, which has a signature and no attestation in the registry; the attestation policy refuses that one.
- **Limit: a policy does not stop what is already running.** It checks a new pod, and an update that changes an image. With the attestation policy applied while v0.9.0-beta.1's image was running, a new pod of that image was refused, while the running pod could still be labelled and deleted, and its Job completed. This was run with the attestation policy only.
- **Limit: ephemeral containers.** Neither policy names the containers `kubectl debug` adds to a pod, and the cluster run did not test one.
- **Kyverno 1.19.** Neither policy below has been run on it. A `ClusterPolicy`, which Kyverno 1.20 no longer accepts, admitted release v0.9.0-beta.1's image on 1.19.2 only with `type: SigstoreBundle` on its `verifyImages` rule.

The release signs with Cosign 3, which stores the signature as a Sigstore bundle. Two other admission checks have refused the signed release image:

- **The Sigstore policy-controller** does not yet verify that format: version 0.13.1 refuses the image.
- **OpenShift's own `ClusterImagePolicy`**, naming the release workflow's identity, refused v0.9.0-beta.2's image from Docker Hub on OpenShift Local (OpenShift 5.0.3). The pod did not start: `SignatureValidationFailed`, `A signature was required, but no signature exists`. The same image was pulled once the policy was removed ([the evidence](notes/cosign-keyless-signing.md#admission)). The run did not establish why the policy found no signature, and it tried no image that the policy admits, so a fault in the policy as written is not ruled out.

Do not apply either check to Alcove's image. Check the signature with `cosign verify` ([Verifying a Release](VERIFYING_A_RELEASE.md#container-image)) and name the image by the digest you checked, or check at admission with the Kyverno policies below, which have not been run on OpenShift.

What the release workflow publishes for each image:

- **A signature, in the registry beside the image**, made by the release workflow at a release tag ([Verifying a Release](VERIFYING_A_RELEASE.md#container-image)). The signature policy admits a release tag and nothing else, as the published `cosign verify` command does.
- **A build provenance attestation**, of predicate type `https://slsa.dev/provenance/v1` and from the same identity, in the registry beside the signature ([Build provenance](VERIFYING_A_RELEASE.md#build-provenance)). The attestation policy checks it under the same identity.

Releases up to and including v0.9.0-beta.1 have the attestation only in GitHub's attestation store, where Kyverno does not read. The attestation policy refuses those images. To run one of them, leave that policy out, check the attestation with `gh attestation verify`, and name the image by the digest you checked, `docker.io/gumdi/alcove:X.Y.Z@sha256:...`, so the pods run that manifest.

The signature policy:

```yaml
apiVersion: policies.kyverno.io/v1beta1
kind: ImageValidatingPolicy
metadata:
  name: alcove-release-signature
spec:
  validationActions: [Deny]
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [pods]
  matchConditions:
    - name: created-or-image-changed
      expression: "request.operation == 'CREATE' || object.spec.containers.map(c, c.image) != oldObject.spec.containers.map(c, c.image) || object.spec.?initContainers.orValue([]).map(c, c.image) != oldObject.spec.?initContainers.orValue([]).map(c, c.image)"
  matchImageReferences:
    - glob: "docker.io/gumdi/alcove*"
    - glob: "index.docker.io/gumdi/alcove*"
    - glob: "ghcr.io/georgetown-mdi/alcove*"
  attestors:
    - name: cosign
      cosign:
        keyless:
          identities:
            - issuer: https://token.actions.githubusercontent.com
              subjectRegExp: '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$'
        ctlog:
          url: https://rekor.sigstore.dev
  attestations:
    - name: signature
      intoto:
        type: https://sigstore.dev/cosign/sign/v1
  validations:
    - expression: "(images.containers + images.initContainers).map(image, verifyAttestationSignatures(image, attestations.signature, [attestors.cosign])).all(e, e > 0)"
      message: the image has no verified Cosign release signature
```

The attestation policy:

```yaml
apiVersion: policies.kyverno.io/v1beta1
kind: ImageValidatingPolicy
metadata:
  name: alcove-release-attestation
spec:
  validationActions: [Deny]
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [pods]
  matchConditions:
    - name: created-or-image-changed
      expression: "request.operation == 'CREATE' || object.spec.containers.map(c, c.image) != oldObject.spec.containers.map(c, c.image) || object.spec.?initContainers.orValue([]).map(c, c.image) != oldObject.spec.?initContainers.orValue([]).map(c, c.image)"
  matchImageReferences:
    - glob: "docker.io/gumdi/alcove*"
    - glob: "index.docker.io/gumdi/alcove*"
    - glob: "ghcr.io/georgetown-mdi/alcove*"
  attestors:
    - name: cosign
      cosign:
        keyless:
          identities:
            - issuer: https://token.actions.githubusercontent.com
              subjectRegExp: '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$'
        ctlog:
          url: https://rekor.sigstore.dev
  attestations:
    - name: provenance
      intoto:
        type: https://slsa.dev/provenance/v1
  validations:
    - expression: "(images.containers + images.initContainers).map(image, verifyAttestationSignatures(image, attestations.provenance, [attestors.cosign])).all(e, e > 0)"
      message: the image has no verified release build provenance attestation
```

Kyverno checks each pod when it is created, and again when an update changes the image of a container or init container, in the namespaces it watches. The `matchConditions` entry leaves every other update unchecked. A `kubectl set image` that puts an unsigned Alcove image in a running pod is refused, and the pod keeps the image it had. Both policies check a pod's containers and its init containers: the manifests above run the image as a container, and as an init container too to copy a signing key file ([Mounting the signing key](#mounting-the-signing-key)). An image the globs do not name is admitted, alone or beside the release image in the same pod.

## See also

- [CONSOLE.md](CONSOLE.md) - running the image as the operator's local console: its mounts, environment variables, and what an operator authors in it
