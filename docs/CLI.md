---
title: "Alcove CLI"
---

# Alcove CLI

This document covers the CLI commands, configuration files, invitations, and recovery procedures for Alcove. The PSI protocol is in [PROTOCOL.md](spec/PROTOCOL.md), the security and authentication model in [SECURITY_DESIGN.md](SECURITY_DESIGN.md), and the supporting services in [DEPLOYMENT.md](DEPLOYMENT.md). Intended readers are IT staff and power users.

To install Alcove, use the container image, the recommended default ([Install and run](../site/guides/cli-install.md)). For a Windows computer with no container engine, see [NATIVE_INSTALL.md](NATIVE_INSTALL.md) (a preview).

Before a first SFTP exchange against a server you do not administer, work through the [SFTP server checklist](DEPLOYMENT.md#sftp-server). A server setting it covers is the usual cause of an SFTP exchange that stalls without an error naming the cause.

## Find your task

| I want to... | Run | Read |
| --- | --- | --- |
| Set up an exchange I will run again with the same partner | `alcove invite`, then `alcove exchange` | [Your first recurring exchange](#your-first-recurring-exchange) |
| Try one exchange with no setup | `alcove URL INPUT_FILE` | [Quick exchange](#quick-exchange) |
| Write a configuration to edit by hand | `alcove init` | [Initialization](#initialization) |
| Invite a partner | `alcove invite` | [Offline invitation](#offline-invitation), [Online invitation](#online-invitation) |
| Accept an invitation I was sent | `alcove accept` | [Offline acceptance](#offline-acceptance), [Online acceptance](#online-acceptance) |
| Exchange with a partner who uses the web app | `alcove invite` with the web app's address | [Inviting over WebRTC](#inviting-over-webrtc) |
| Run an exchange that is already set up | `alcove exchange` | [Recurring exchange](#recurring-exchange) |
| See each setting of a configuration, where its value comes from, and what is wrong with it | `alcove config show` | [Showing a configuration's settings](#showing-a-configurations-settings) |
| Check that a configuration's files, folders, signing key, key file, and relays can be used here before a run | `alcove check` | [Checking a configuration before a run](#checking-a-configuration-before-a-run) |
| Change one of my own settings, such as how often the shared folder is checked | `alcove config set` | [Changing your own settings](#changing-your-own-settings) |
| Run it on a schedule | cron or the Task Scheduler | [Scheduling the run](#scheduling-the-run) |
| Read an SFTP server's host key before a scheduled run | `alcove doctor host-key` | [Reading a host key](#reading-a-host-key-with-doctor-host-key) |
| Check a network folder before the first exchange over it | `alcove doctor` | [Checking a network shared folder](#checking-a-network-shared-folder) |
| Check that this host reaches a WebRTC exchange's relay | `alcove relay check` | [Checking the relay of a WebRTC exchange](#checking-the-relay-of-a-webrtc-exchange) |
| Keep an exchange's key in Vault in place of the key file | `alcove config set key_store.address=...`, then `alcove config move-key` | [Moving a key file into Vault](#moving-a-key-file-into-vault) |
| Check the Vault sign-in and policy before a scheduled run that keeps its key there | `alcove doctor key-store` | [Checking the Vault key store](#checking-the-vault-key-store) |
| Change the agreed terms with an existing partner | `alcove terms update`, then `alcove terms apply` | [Changing the terms](#changing-the-terms-of-an-established-partnership) |
| Check an exchange record or receipt | `alcove record verify` | [Verifying a receipt](#verifying-a-receipt) |
| Recover from a lost or out-of-sync key file | re-invite | [Recovery](#recovery) |
| Find out how large an exchange can be | | [How large an exchange can be](DEPLOYMENT.md#how-large-an-exchange-can-be) |
| Understand an exit code | | [Exit codes](#exit-codes) |
| Run a command named in 0.9.0-beta.1 or 0.9.0-beta.2 | the new name | [Moved commands](#moved-commands) |

## Moved commands

These commands had another name in 0.9.0-beta.1, 0.9.0-beta.2, or both. An old name runs nothing: it exits 64 and prints the new one. A partner who runs one of those releases still uses that release's name.

| 0.9.0-beta.1 | 0.9.0-beta.2 | This version |
| --- | --- | --- |
| `alcove update` | `alcove terms update` | `alcove terms update` |
| `alcove apply` | `alcove terms apply` | `alcove terms apply` |
| `alcove fingerprint` | `alcove identity fingerprint` | `alcove signing fingerprint` |
| `alcove verify-receipt` | `alcove receipt verify` | `alcove record verify` |
| `alcove enroll-relay` | `alcove relay enroll` | `alcove relay enroll` |
| `alcove doctor relay` | `alcove relay check` | `alcove relay check` |
| `alcove probe-host-key` | `alcove doctor host-key` | `alcove doctor host-key` |

## Your first recurring exchange

Two parties, Agency A and Agency B, set up an exchange once and then run it on a schedule. Agency A invites; Agency B accepts. Each party needs an input CSV, and both need a place to exchange files: a directory on an SFTP server both can reach, or a folder both have mounted (a network share or a shared folder).

The commands below use an installed `alcove`. With the container image, run each one as `docker run -it --rm -v "${PWD}:/work" docker.io/gumdi/alcove:latest` followed by the same arguments (see [Running the CLI](RUNNING_THE_CONTAINER.md#running-the-cli)).

### 1. Each party: make a directory for this partner

Make one directory for this exchange and put your input file in it, then run every command below from that directory. It will hold the configuration (`alcove.yaml`), the key file (`.alcove.key`), the results, and each run's exchange record. Keep it between runs: the key file changes after every exchange.

### 2. Agency A: create the invitation

```sh
alcove invite --identity "Agency A" input.csv
```

This reads the column names in `input.csv`, chooses the linkage keys and data cleaning from them, writes `alcove.yaml` and `.alcove.key`, and prints an invitation. Send it to Agency B over a channel you trust, such as encrypted email.

The invitation expires one hour after it is created. If Agency B cannot accept and run the first exchange within the hour, pass `--expires-in`, for example `--expires-in 2d`.

### 3. Agency B: accept it

Save the invitation Agency A sent in a file, `invitation.txt`, then run:

```sh
alcove accept --identity "Agency B" "@invitation.txt" input.csv
```

Alcove shows what the exchange will disclose -- the columns each party sends, who receives the result -- and asks you to confirm. Read it before answering. On yes, it writes `alcove.yaml` and `.alcove.key`; on no, it writes nothing. Giving `input.csv` checks that your file has the columns the agreed terms need.

### 4. Each party: fill in the connection

Both configurations have a placeholder `connection` block. Replace it with the block for your channel, from [Connection blocks by channel](EXCHANGE_REFERENCE.md#connection-blocks-by-channel). For a shared folder:

```yaml
connection:
  channel: filedrop
  path: /mnt/share/exchanges/agency-a-agency-b
```

In the container, mount the folder at `/rendezvous` and write `path: /rendezvous`.

For an SFTP server, give the host, the directory, the username, and the credential as an `@`-file reference so the password or key stays out of the file. Before the first exchange over a network folder, `alcove doctor` checks that it behaves as an exchange needs ([Checking a network shared folder](#checking-a-network-shared-folder)).

### 5. Both parties: run the first exchange by hand

```sh
alcove exchange input.csv ./
```

Both parties run this at about the same time; each waits up to one hour for the other. Agency A must run it before the invitation expires.

- **On SFTP**, the first run shows the server's host-key fingerprint and asks you to confirm it. Check it against the fingerprint your server administrator gives you; on yes, Alcove records it in `alcove.yaml` for later runs ([SFTP host-key trust](#sftp-host-key-trust)).
- **What success looks like.** The command exits with code 0 (`echo $?` prints `0`; in PowerShell, `echo $LASTEXITCODE` does), and the directory holds the run's matched records as `alcove-results-<time>.csv` beside its exchange record `alcove-record-<time>.json` and verification keys, all named with the same time stamp. The `./` names the folder the run writes its files in, so each run adds files rather than overwriting the last ([The result file](#the-result-file)).
- **What failure looks like.** The command prints the error and the next step, and exits with a code other than 0; [Exit codes](#exit-codes) says what to do with each.

The first run also rotates the shared secret in `.alcove.key`. After that, neither party re-invites unless a key file is lost or the two fall out of step ([Recovery](#recovery)).

### 6. Each party: schedule it

Agree on a time with your partner, then hand the same command to your scheduler. A daily run at 02:00 under cron:

```text
0 2 * * * cd /srv/alcove/agency-b && /usr/local/bin/alcove exchange input.csv ./ --log-file /srv/alcove/agency-b/exchange.log
```

A scheduled run has no terminal to ask at, so settle everything it would ask first: on SFTP, pin the host key, as the first run by hand does or with [`alcove doctor host-key`](#reading-a-host-key-with-doctor-host-key). [Scheduling the run](#scheduling-the-run) covers the container form, mailing the owner on failure, the working directory, and the key file's expiry.

## Configuration

Exchange details are stored in two files: a configuration file and an authentication key file. The defaults are `./alcove.yaml` and the `.alcove.key` beside the configuration file, `./.alcove.key` for the default configuration, or an `alcove.key` there where there is no `.alcove.key` ([The working directory](#the-working-directory)), and `--config-file` and `--key-file` override them on every command that takes them; they are not listed again below. A command that reads the key file refuses a missing one with an error naming the full path tried and `--key-file`; `invite`, `accept` and a quick exchange's `--save` create it. When these files are first created, the application prints a notice naming both and warns that the key file is private: add it to `.gitignore`. For Docker deployments, mount one directory per exchange partner; the application does not check this layout. A configuration and key file written by a build from before the product was renamed Alcove keep the earlier product's name, which no command looks for; rename them to `alcove.yaml` and `.alcove.key` by hand.

The shared secret and its expiry are stored in the key file, never in the configuration, and the application rotates them; they are not user-editable. Permissions, backup and handling of the key file: [Key file security](SECURITY_DESIGN.md#key-file-security).

Where the key file path is a symbolic link, each rotation writes the file the link names, which stays owner-only, and the link stays as it is; a link that names no file is refused before the exchange starts. A key file that has another name through a hard link is replaced at the path you named, and the run warns before it starts that the other name keeps the previous secret. The construction: [CREDENTIAL_STORAGE.md](spec/CREDENTIAL_STORAGE.md#rewriting-a-secret-file).

Command line arguments take precedence over values in the configuration file, so a scripted run can override one parameter without editing the stored configuration. To change one of your own settings for every run, use [`alcove config set`](#changing-your-own-settings).

**Credentials.** Credential and opaque string fields take `@`-file references: a value beginning with `@` is read from the file at that path, on the command line and in the configuration file (for example `--server-private-key=@/run/secrets/id_rsa`). Use one for every credential, so it stays out of process listings and shell history. Which fields take a reference, and what a leading `@` means in every other field: [File references](EXCHANGE_REFERENCE.md#file-references).

- **A credential typed as a value** -- in `--server-password`, `--server-private-key`, `--server-private-key-passphrase`, `--server-provision-bearer`, or `--server-provision-password`, or as the password in a URL -- draws a warning as soon as the arguments are read, before anything is contacted, naming the `@path` form that command takes. `alcove init`, which has no credential flag, names the configuration-file form instead.
- **What a saved configuration holds.** A command that writes a configuration -- a quick exchange run with `--save`, or `invite`/`accept` -- records the `@path` reference, not the resolved secret. A literal credential is saved as-is, with a warning naming the field and the `@path` form; move the value into a file before you commit or share the configuration. A URL password that begins with `@` cannot be saved, since it would read as a reference: `init`, `invite`, `accept`, and a `--save` run refuse it before connecting, and you pass `--server-password @path` instead.
- **Permissions.** A configuration a command creates is owner-only (mode `0600`; on Windows, an access list granting only your account). A command that edits an existing `alcove.yaml` -- `config set`, `accept` or `invite` reusing one, or `exchange` recording a pin -- keeps its permissions and never widens them (on Windows it makes the file owner-only), and where `alcove.yaml` is a link it writes the file the link names and leaves the link in place ([how](spec/CREDENTIAL_STORAGE.md#rewriting-the-configuration-in-place)). A file it cannot write, or one in a folder it cannot write, is left unchanged, and the command stops naming it.
- **Paths in a reference.** A relative reference written in the configuration file, such as `@secrets/pw`, resolves against the folder holding that file, whatever directory the command runs in. One given on the command line resolves against the working directory. A command that saves it decides whether the file lies inside the configuration's folder by where the file is, links followed, not by the text. A file inside is saved relative to the folder: as typed when the command runs in that folder, and otherwise in your own words below the folder, whether you gave it relative, absolute or with `~/`, with a link name or `..` you typed kept. A path typed in the folder that goes up out of it and back in by the folder's name, such as `@../cfg/pw` in `cfg`, is kept, and the command warns that it will not be found once the folder is renamed or mounted under another name. A file outside is saved as an absolute path, and the command warns, whichever folder it runs in: a relative path joined to the working directory with any `..` kept, an absolute or `~/`-relative one such as `@~/.ssh/id_rsa` as typed. Where a reference cannot be read, the error names the setting or flag, the reference as written, and the absolute path it tried, for example `cannot read the @-file reference @../shared/pw (/home/op/configs/../shared/pw) in connection.server.password`. Which paths follow which rule: [The working directory](#the-working-directory).
- **When it is read.** A saved `@path` is resolved when the configuration loads, before any network activity. A file that has been moved, deleted, made unreadable, or emptied fails the load with a usage error naming the reference, and no connection is attempted.

Written with `@path` references, the configuration holds no secret and can be committed to version control. That protects its author, not whoever runs it: never run `alcove exchange` against a configuration from an untrusted source. The run reads every `@path` it names from your disk with your privileges, and for an SFTP exchange sends the resolved `server.password` to the configured `server.host`. An invitation holds no credential, so only a substituted configuration file reaches this. Threat model: [Configuration-file trust boundary](SECURITY_DESIGN.md#configuration-file-trust-boundary).

`alcove exchange` writes no credential. It edits an existing `alcove.yaml` only to record a pin, neither of them secret: the SFTP host key ([SFTP host-key trust](#sftp-host-key-trust)) and the partner's signing certificate fingerprint ([Pinning the partner's certificate](#pinning-the-partners-certificate)).

A command that edits an existing `alcove.yaml` in place -- recording a pin, filling `linkage_terms.payload.receive` on a first run, writing the address of a server `invite` created, applying a terms update, changing your own settings with `alcove config set` -- keeps every line it does not change exactly as written, spacing and comments included. The lines it adds or changes are written in the YAML writer's own style (`{ a: 1 }`, one space before a `#` comment), indented to match the lines around them. The exceptions:

- A comment on the line of a key whose list or mapping is replaced is dropped with it, along with the comments inside it. A comment on the line of a single value that changes is kept.
- Removing a setting can also remove the comments above it, those a blank line separates from it included. Removing the first setting of a block, such as `connection.options` or `connection.server`, where a blank line follows it, in a file indented by four spaces, writes the whole file with standard (two-space) indentation, comments kept.
- A command writes nothing where the value it changes or a mapping on that value's key path has a YAML anchor (`&name`), is an alias (`*name`), or holds a merge key (`<<`), or where a list or mapping it replaces defines an anchor that a line outside it uses, and names the line: `alcove config set` asks you to edit that line by hand, and the other commands to remove the anchor, alias, or merge key on that line so each value is written out in full, then run again. `alcove exchange`, and `alcove accept` online keeping an existing configuration, check every value they may record during the exchange before they connect, so such a file stops the run before your partner is contacted. The one exception is a change to your partner's linkage terms that the run would ask you to accept: it is checked when the change arrives, and the run stops before asking you and before any linkage data moves. `alcove invite` keeping an existing configuration checks the values it records before it makes an invitation, and an offline `alcove accept` keeping one checks them before it writes any.
- A line the writer lays out together with the change is rewritten with it: all of a flow collection written across several lines when the change falls inside it, or a comment the writer moves off its key's line when the change is right below.
- An edit inside a flow mapping (`{ ... }`) writes that mapping out again, so a value in it written with an escape (`"\x2D"`) may come back spelled differently (`"-"`), while it loads the same.
- The whole file is rewritten in the writer's style where the change cannot be placed within the file's own layout -- for example inside a sequence entry written with extra space after its dash -- or where the file is too large for the line comparison, a working cap set in the code and raised on request.

Every command removes surrounding whitespace from the `--key-file` value, including the carriage return a path read from a Windows-style text file ends in; a value that is only whitespace is refused.

**Identity.** `--identity IDENTITY` supplies this party's label in the linkage terms: what your partner sees as your name in each exchange's log and record, and, for an inviter, in the invitation.

| Command | Where the label comes from |
| --- | --- |
| [`alcove invite`](#offline-invitation), [`alcove accept`](#offline-acceptance) writing a new configuration | `--identity`, required; refused (exit 64) without it. `accept` asks for it at a terminal. |
| `alcove invite` from an existing configuration, or `alcove accept` [keeping one](#existing-files) | That file's `linkage_terms.identity`. A typed `--identity` does not replace it, and the command says so; an `alcove accept` that runs no exchange uses it to check the configuration's signing key. A file holding none, a blank one, or the placeholder is refused, naming the field. |
| [`alcove exchange`](#recurring-exchange) | The configuration's `linkage_terms.identity`; `--identity` replaces it for that one run. With neither, the run is unnamed. |
| [Quick exchange](#quick-exchange) | `--identity` if given; otherwise the run is unnamed. |
| [`alcove init`](#initialization) | `--identity`; otherwise asked at a terminal; otherwise a placeholder. |

- **When a command asks.** Only `init` and `accept` ask, and only with a terminal on standard input and no `--identity`; the answer goes into the configuration the command writes. With no terminal (a pipe, a container started without `-t`, a CI job), `init` writes the placeholder and `accept` refuses (exit 64). Nothing is asked where a command writes no configuration. `invite`, `exchange`, and the quick exchange never ask.
- **A blank label is refused.** An empty or blank flag value -- what `--identity "$ORG"` sends when `ORG` is unset -- is a usage error (exit 64) on every command; for an unnamed run, leave the flag out. Where a label is required, a blank `linkage_terms.identity` is a usage error (exit 64) too. A flag value is trimmed before it is sent; a label read from a configuration is sent as its own bytes, whitespace included.
- **What absence means.** Alcove substitutes no label of its own. The terms and the exchange record omit the field, and every surface that shows a party name shows `(no name given)`. A run with `signing.mode: certificate` needs a label on both sides: this party's absence is refused before the exchange starts (exit 64), and the partner's at terms agreement, before this party sends any linkage key or payload ([Pinning the partner's certificate](#pinning-the-partners-certificate)).
- **The placeholder.** `alcove init` writes a placeholder into `linkage_terms.identity` when it gets no label. That exact value, matched whole ignoring surrounding whitespace, is refused wherever a label is read, as an absent one is, and as an `--identity` value it exits 64 before anything is sent.
- **The example.** The refusals show `--identity "YOUR NAME, YOUR ORGANIZATION"`. That exact value, as an `--identity` value or an answer to `accept`'s question, exits 64, so a copied remedy never becomes your name.
- **Signing.** A certificate authorizes an exact identity string, and `alcove signing fingerprint` binds the name as you type it. So a signing key bound to a padded value, or to accented letters your system types in another Unicode form, diverges from a flag value the other commands trim and put in the usual form (NFC), and an exchange that signs under it is refused before it runs ([Signing key and the agreed terms](#signing-key-and-the-agreed-terms)).

**Paths.** A leading `~` (or `~/`) in a local path is expanded to the current user's home directory; `~user` is not resolved. A `..` after it is left for the system to resolve, on the command line as in `alcove.yaml`, so `~/lnk/../id.json` names one file wherever it is written. Which paths are expanded:

- The path inside an `@`-file reference, wherever one is resolved.
- `--config-file` and `--key-file`, on every command; surrounding whitespace is removed, and a value left empty is a usage error (exit 64).
- On `alcove exchange`, the input and output paths and `signing.identity_file`.
- On `alcove signing fingerprint`, `--identity-file`; on `alcove record verify`, `RECORD`, `--keys`, `--signed-record`, `--identity-file`, and `signing.identity_file`.
- Not the quick exchange's positionals, and no positional path on `alcove invite` or `alcove accept`: there a `~/` path is taken literally and creates a directory named `~`, so pass an absolute path.

Arguments after a `--` separator are always positional, so a path beginning with `-` is given as `alcove exchange [options] -- -input.csv ./results`. An argument past the last positional a command takes is a usage error (exit 64) that shows the command's usage.

**Connection URLs.** Alcove percent-decodes the host, path, username, and password of a URL into the stored connection fields, so a reserved or non-ASCII character is percent-encoded in the URL and stored decoded: `sftp://user@host/my%20drop` targets the directory `my drop`. A malformed percent-escape (such as a lone `%`) is a usage error (exit 64), with the credential redacted from the message. The path of an `sftp://` or `ssh://` URL names the server directory:

- A path names an absolute directory: `sftp://host/srv/drop` is `/srv/drop`.
- A path under `/~/` names a directory relative to the login directory: `sftp://host/~/drop` is `drop`. Write `%7E` for a first directory literally named `~` (`sftp://host/%7E/drop` is `/~/drop`).
- No path, `/`, or `/~` uses the login directory itself.
- Each path segment is decoded on its own, and a segment holding an encoded slash (`%2F`) is refused (exit 64): separate directories with `/`.

The host must be a server name or an IP address, an IPv6 literal written in brackets (`sftp://[2001:db8::1]/drop`); a port must be 1 to 65535. A URL holding a query or fragment is refused (exit 64), so a `?` or `#` in a directory name is written `%3F` or `%23`.

**Reading the CSV from standard input.** An `INPUT_FILE` given as `-` is read from standard input, for example `cat data.csv | alcove exchange - results/`, on `alcove exchange`, the quick exchange form, `alcove invite`, `alcove init`, and `alcove record verify` (its `INPUT_FILE` only; `RESULT_FILE` must be a path). Only an input reads `-` as standard input: an option given a bare `-`, as in `--key-file -`, gets an empty value; write `--key-file=-` to pass the dash itself.

- **`alcove accept`** takes `-` only with `--consent-to-terms`, which frees standard input from the confirmation prompt; otherwise a `-` input is refused with guidance to give a file path.
- **`alcove init`** with a `-` input cannot prompt, so when a configuration already exists at the output path it fails closed rather than overwrite.
- **At an interactive terminal**, `-` with nothing piped in is reported as an error rather than left waiting.

**On/off flags.** A flag that turns something on or off, such as `--retain-files`, takes a value after an equals sign: `yes`, `true`, or `1` for on and `no`, `false`, or `0` for off, in any letter case. The flag alone is on, and its `--no-` form alone is off, so `--retain-files=no` and `--no-retain-files` are the same. `--verbose` cannot be turned off: leave it out for normal logging.

- **Any other value is refused**, an empty one included (exit 64), before anything is read, written, or connected to. `--retain-files="$KEEP"` with `KEEP` unset is therefore an error.
- **One of those words, `on`, or `off` after a space is refused too**, as in `--retain-files off`: write `--retain-files=no`. To name a file or folder called `off`, write `./off`.

**Durations and timeouts.** A duration on the command line is a positive integer and a required one-character unit: `s`, `m`, `h`, or `d` (`45s`, `30m`, `2h`, `1d`). A bare number such as `30` is refused, naming the suffixed form to use. This applies to every duration option, including `--expires-in`, `--accept-timeout`, `--connection-timeout`, `--peer-timeout`, and `--inactivity-timeout`. The defaults of `--connection-timeout`, `--peer-timeout`, and `--inactivity-timeout`, and the configuration fields behind them, are in [Shared options](EXCHANGE_REFERENCE.md#shared-options).

- **Ceiling.** `--connection-timeout`, `--peer-timeout`, `--inactivity-timeout`, `--ignore-files-older-than`, `--accept-timeout`, and `doctor host-key`'s `--connect-timeout` take at most `2147483s` (about 24 days), the longest wait a timer can hold; a larger value is a usage error naming the flag and the maximum, before any connection, token, or file write. `--expires-in` has its own one-year ceiling.
- **`--polling-frequency`** sets how often the `sftp` and `filedrop` channels poll the shared folder, overriding `poll_interval_ms` (default `5s` on `sftp`, `250ms` on `filedrop`). It also accepts a millisecond unit (`100ms`), which no other duration option does. Every wait for the partner's next file costs up to one interval, so the interval adds up across a run: on a small exchange each linking key takes six to ten intervals ([FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#poll-interval-and-step-pace)). The `sftp` default stays within SFTP servers' anti-flood limits: lower it only where you control the server. The `filedrop` default is shorter because a shared folder has no server to flood. On `sftp` a value below `1s` draws an information line, not a refusal, since it can trip a server's anti-flood protection; on `filedrop` no value draws one. A value above `2147483647ms` (about 24 days) is a usage error, and `poll_interval_ms` has the same maximum.
- **Where the connection flags apply.** `--polling-frequency` and the other connection-tuning flags take effect on the commands that open a live connection: the quick exchange, `alcove exchange`, and the online `invite`/`accept`. On an offline `invite`/`accept` they are reported as ignored; set the field under `connection.options` in the written configuration. The exceptions are `--peer-timeout` and `--inactivity-timeout`, which an [acceptance that runs the exchange itself](#accepting-and-running-a-webrtc-exchange) applies.
- **`--inactivity-timeout`** sets how long a partner that has arrived may send nothing before the exchange fails, overriding `inactivity_timeout_ms` for this run. On `sftp` and `filedrop` it also bounds each single operation on the server or folder. It defaults to one hour. On `sftp` and `filedrop`, a run that sets no value waits longer during matching on a large exchange, for a time set from both parties' record counts; a value given here is used as is ([Shared options](EXCHANGE_REFERENCE.md#shared-options)). On `webrtc`, during matching each sign from the partner that it is still working restarts it, and two minutes with nothing from the partner ends the run, whatever this value is ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)). The project's WebSocket relay closes a pairing idle for about 2 hours 26 minutes ([WEBSOCKET_RELAY.md](spec/WEBSOCKET_RELAY.md#quotas)), so a longer value there waits no longer. A command that writes a configuration records it there.
- **`--ignore-files-older-than`** applies with `--retain-files`, on `sftp` and `filedrop`: a run ignores an unanswered file an earlier attempt left, yours or your partner's, once it is older than the duration, so the run can start. One of yours whose name this run's `peer_id` could write is never ignored. It overrides [`ignore_files_older_than_ms`](EXCHANGE_REFERENCE.md#directory-exclusivity). Unset, it is this side's peer timeout, or on an online `alcove invite` its wait, at most 15 minutes, except that a first `alcove accept` meets your partner's youngest unanswered file at any age and ignores the others. It also takes `infinite`, which never ignores one; `0s` is refused.

### What the CSV read refuses

An `INPUT_FILE` is checked as it is read, before any credential, terms, or data are sent:

- **A row that cannot be parsed** -- an unterminated quote, or a row whose field count differs from the header -- stops the command with a usage error (exit 64) naming the data row and the reason. Such a file would otherwise reach your partner as a smaller dataset than you meant to send.
- **A CSV with no data rows** -- an empty file, or a header with nothing under it -- stops the same way. Otherwise an unattended run would exchange nothing, rotate the shared secret, and exit 0.
- **A spreadsheet file** -- one that starts as an Excel, OpenDocument, or Numbers file does, whatever its name -- stops the same way. A zip file starts as some of these do, so the message says "a spreadsheet or a zip file" and what to do with each.

Nothing is disclosed, no configuration or key file is written, and the shared secret does not rotate. Correct the file and run the command again.

The row check applies to `alcove exchange`, the quick exchange form, `alcove invite`, `alcove accept`, and the files `alcove record verify` reads. The empty-dataset check applies to the exchange commands only, since a result CSV with no rows is what a zero-match exchange writes. `alcove init` applies neither of the first two: it reads only the header and a sample of one column. The spreadsheet check applies to every command that reads a CSV.

### The field delimiter

`--csv-delimiter` sets the field delimiter of the CSV a command reads and of the result file it writes. The default is a comma. The configuration field is [`csv_delimiter`](EXCHANGE_REFERENCE.md#csv_delimiter); the flag replaces it for one run.

- **Accepted values.** One character -- a tab, or a printable ASCII character other than the double quote -- or `detect`. Anything else is a usage error (exit 64) before anything is sent. Write a tab as `tab` or `\t`: `alcove exchange --csv-delimiter tab data.tsv results.tsv`.
- **The result follows it.** A run that reads pipes writes pipes. A run that names `detect`, or nothing, writes commas. A field holding the delimiter, a double quote, or a line break is quoted.
- **It is local.** The delimiter is not part of the linkage terms, the invitation, or the exchange record, and the two parties need not use the same one.
- **Where it applies.** `alcove exchange`, the quick exchange form, `alcove invite`, `alcove accept`, `alcove init`, and `alcove record verify`. Other commands report it as an unknown option.
- **Where it is recorded.** `alcove init`, a quick exchange run with `--save`, and the configurations `invite`/`accept` write record it as `csv_delimiter`. A flag is never written into a configuration Alcove only read; where that configuration governs later runs, a flag naming a different delimiter is reported, and later runs use the file's value. A run given no flag uses its configuration's `csv_delimiter`: for `alcove invite` and `alcove accept` the one at the config path, for `alcove exchange` the one it runs from, and for `alcove record verify` the one passed as `--config-file`, so pass the exchange's configuration there to re-read its files by the delimiter they were written with.
- **`detect`** takes the delimiter from the file, among the comma, tab, pipe, semicolon, and the ASCII record and unit separators; a file separated by anything else is read with commas.

A file read with the wrong delimiter parses as a single column, and is refused before anything is sent. Where the header holds a `;` or a `|`, the refusal names that separator and the setting to give it; otherwise it names the delimiter and the `detect` choice.

### A column with no values

A command that runs an exchange stops before it connects when a column it matches on has no value in any row of the input file, because the column was exported empty or its values are in a form the cleaning steps do not read. Nothing is sent, your partner is not contacted, no configuration or key file is written or changed, and the command exits 64 naming each column. What counts as blank, and what the check does not see: [Columns that may be blank](EXCHANGE_REFERENCE.md#columns-that-may-be-blank).

A Social Security number column that holds only the last four digits, such as `8924` or `***-**-8924`, stops the command the same way, since the keys that need the full number would find nothing. The message says that the column holds only the last four digits, and shows none of them. To match on the last four digits alone, name the column `ssn4` in the file before you create the invitation. In a quick exchange, both parties name theirs `ssn4`.

Correct the input file and run again. Where the column may be blank, or you want to match without the full number, say so:

- **With a configuration**, as on every `alcove exchange`, add the column to `allowed_blank_columns` in the file: `alcove config set 'allowed_blank_columns=[phone]'`. The list you give replaces the one in the file.
- **With no configuration yet**, on a quick exchange, `alcove invite` or `alcove accept`, add `--allow-blank-column=COLUMN`, once for each column. A name the input file does not have is a usage error (exit 64). A configuration the command writes keeps the names in `allowed_blank_columns`, so later runs do not stop. Over a configuration the command keeps, the flag has no effect, and a warning says to set `allowed_blank_columns` there.

An `alcove invite` or `alcove accept` that runs no exchange does not check for a blank column; the first `alcove exchange` does.

Alcove does not tell your partner about this setting. Your partner's software may be able to tell that the column had no values.

## Initialization

```sh
alcove init [--channel sftp|filedrop] [URL] [INPUT_FILE]
```

This writes a commented configuration template with defaults pre-filled and exits: no exchange, no invitation, no key file, and no network activity on any path. Fields the template leaves out are in [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md). Given an input file, `init` infers the column metadata, linkage fields, and data standardizing transformations from it. Edit the file by hand before the first exchange.

```sh
# A connection block that needs only the SFTP credential added
alcove init sftp://alice@sftp.example.org/exchanges/drop input.csv
```

- **Identity.** `--identity` pre-fills `linkage_terms.identity`. Without it, `init` asks at a terminal; with no terminal, or a blank answer, it writes the placeholder, which is refused wherever a label is read until you replace it ([Configuration](#configuration)).
- **Connection from a URL.** An `sftp://` or `ssh://` URL sets the host, port, username, and the server directory as `path` (no directory leaves `path` out, for the login directory); a `file://` URL sets a `filedrop` block's `path`. Add the credential as an `@path` under `connection.server`. A password in the URL is written as typed, with a warning naming the `@path` form. A URL with no username leaves the username placeholder.
- **Connection without a URL.** `--channel sftp` (the default) writes the host, `username`, and `path` as `REPLACE_WITH_...` placeholders, and `--channel filedrop` the shared folder `path`. A `ws://` or `wss://` URL and `--channel webrtc` are refused (exit 64): a `webrtc` block is written by [`alcove invite`](#inviting-over-webrtc) or by accepting an invitation, and the template ends with a commented `webrtc` example.
- **Placeholders are refused.** `alcove exchange` refuses a configuration still holding any `REPLACE_WITH_...` value (exit 64) before it connects, naming the field, for example `connection.server.host`. `--server-username` or `--identity` stands in for its field for one run. An `alcove accept` that would run the exchange from a [kept configuration](#taking-a-new-invitation-into-a-kept-configuration) refuses a placeholder too, before it asks you to confirm and writing nothing. An offline `alcove invite` or `alcove accept` that writes an `sftp` connection writes the same username placeholder.
- **Nothing is sent by default.** The inferred `metadata` sends no column, your ID column included: it reads `role: identifier` and `is_payload: false`. Set `is_payload: true` on a column's entry to send it for matched records.
- **Columns not declared.** Input columns the inference does not recognize are left out of `metadata`, so a run from the configuration does not send them (a [quick exchange](#quick-exchange) on the same file does). The template lists each after the `metadata` block as a commented entry; uncomment it to send that column for matched records. The comment also says how to make one of them the record identifier.
- **The console.** The [console](CONSOLE.md) is an alternative to hand-editing: it produces a filled-in `alcove.yaml`, the `alcove exchange` command, and scheduler examples for one exchange, with machine-specific paths left as placeholders.
- **Exit behavior.** On success the command prints a notice naming the file and exits 0; an unreadable or malformed `INPUT_FILE` exits 64.

If a file already exists at the output path, `init` asks before overwriting; declining leaves it untouched. With no terminal to ask at (a non-interactive run, or a `-` input that has claimed standard input), it fails closed with a usage error: delete the file or pass `--config-file`. The identity question comes after that decision, and a `-` input means neither question is asked.

## Quick exchange

```sh
alcove [--identity IDENTITY] [--save] [--linkage-strategy STRATEGY] [--deduplicate] [--consent-to-terms] [--csv-delimiter DELIM] [--allow-blank-column COLUMN]... [--sweep-exchange-files [--force-retain-sweep]] URL INPUT_FILE [OUTPUT_FOLDER]
```

Both parties run this command against the same server. Each party's linkage terms, metadata, and data standardizing transformations are inferred from its own input file; if the inferred terms disagree, the exchange fails with an error. By default no configuration files are written. Security rests on the transport and file system controls rather than a pre-shared secret: over SFTP or a shared folder, the server or share administrator is trusted.

- **It sends every column that is neither a linkage key nor an id column.** For each matched record, each party sends every input column that is not a linkage key or an id column (`id`, `identifier`, a name on the [id-name list](spec/DEFAULT_STANDARDIZATION.md#names-outside-the-tables), such as `MRN`, `ClientID`, `CaseID`, `StudentID`, or `PersonalID`, a name ending in `_id`, such as `case_id` or `Member ID`, or a name ending in `number` or `_no`, such as `case_number` or `Record No`, or in `No` after a lowercase letter, such as `RecordNo`). A name in the [inference table](EXCHANGE_REFERENCE.md#input-metadata) keeps its type first, so `ssn_number` and `StreetNo` are linkage keys, not id columns. Id columns are held back; the first indexes your result, passing over a record number such as `case_number` when an id column of another kind follows it. A column is a linkage key when its header is one Alcove recognizes, such as `first_name`, `date_of_birth`, `ssn`, `phone`, `email`, or `zip` ([inference table](EXCHANGE_REFERENCE.md#input-metadata)); headers are compared ignoring case and any punctuation at either end, with each run of whitespace, `_`, `-`, and `.` inside read as one `_` and each `#` read as `number`, except that a `#` before an SSN name or a name on the id-name list, as in `#ssn` or `#CaseID`, is left out. Recognized columns are never sent: a built-in key matches on them, or they are held back. A column with the name of another identifier or a ZIP code behind a `#`, such as `#phone`, `#RECORDNO`, or `#zip`, and one named `#address` or `#street_address`, are held back too, and not matched on ([which names](spec/DEFAULT_STANDARDIZATION.md#names-outside-the-tables)). A linkage column under a name the table does not list, such as `Mailing Zip` or `Given`, is sent like any other column, so check the [display](#what-the-run-shows-before-it-starts) the run prints before it connects. To keep such a column back, rename it to a recognized name. To choose the columns sent, write a configuration with [`alcove init URL INPUT_FILE`](#initialization), edit its `metadata`, and run [`alcove exchange`](#recurring-exchange).
- **A phone, email, street number, ZIP, state, or county column in only one file stops it.** The built-in rules build keys over those columns, and the two parties' keys must match. The exchange stops at the terms, before any data is sent, and the party whose file has the column sees its header named. Remove it from that file, or set the exchange up with an invitation ([`alcove invite`](#offline-invitation), then [`alcove accept`](#offline-acceptance)). Renaming the header to one Alcove does not recognize sends the column to your partner instead.
- **It always uses the keys marked less certain.** Where your file has first name, last name, and date of birth columns, the run uses the built-in keys that match on those alone, marked `(less certain)` ([Rules marked less certain](EXCHANGE_REFERENCE.md#rules-marked-less-certain)). To leave them out, write a configuration with `alcove init`, delete them from `linkage_keys`, and set the exchange up with an invitation.
- **It takes a minute or more.** Each step waits up to one poll interval (`--polling-frequency`; by default 5 seconds on `sftp`, 250 milliseconds on `filedrop`) for the partner's next file.

`--linkage-strategy STRATEGY` chooses `cascade` or `single-pass` as for [`alcove invite`](#offline-invitation). Here each party infers its own terms, so both must pass the same value; a mismatch aborts the exchange. An unknown value is a usage error before any connection.

`--deduplicate` lets several of this party's records match one of the partner's ([`linkage_terms.deduplicate`](EXCHANGE_REFERENCE.md#linkage_termsdeduplicate)). It is off by default and is each party's own: the two values need not agree, and the pair decides the exchange's cardinality at the terms exchange. Setting it widens what the partner discloses. Both parties setting it gives a many-to-many match, under either linkage strategy. With `--save` the value is written into the saved configuration.

`--consent-to-terms` consents in advance to receiving the payload columns your partner's terms declare it sends you, so a run at a terminal does not stop to ask ([Your partner's first payload columns](#your-partners-first-payload-columns)). Use it when your partner's side is slow to answer, for example behind a file-sync service that delays each file by an hour, so your run does not wait on the question. The run takes the columns, continues, and writes one line naming them (on a `--save` run, once the exchange completes; a run that fails before then writes none). Review what your partner is expected to send before using the flag. The flag does not affect [SFTP host-key trust](#sftp-host-key-trust): an unpinned server's key is still confirmed at a terminal before the run connects; pin it with `--server-host-key-fingerprint` to skip that. Only the quick exchange takes the flag; `alcove exchange` does not.

The URL scheme determines the transport channel:

| Scheme | Channel | Description |
|--------|---------|-------------|
| `sftp://` or `ssh://` | `sftp` | SFTP server; SSH credentials required |
| `ws://` or `wss://` | `webrtc` | WebRTC via a PeerJS coordination server (not available in a quick exchange -- see below) |
| `file://` | `filedrop` | Locally-mounted shared folder (e.g. NFS or SMB share) |

On Windows, a folder on a drive is `file:///C:/share/drop`, and the network folder `\\server\share\drop` is `file://server/share/drop`; a URL naming a server and no share is refused (exit 64). On Linux and macOS, a URL naming a server is refused (exit 64): write three slashes, as in `file:///mnt/share/drop`.

A `ws://` or `wss://` URL is refused here (exit 64). WebRTC parties meet at signaling ids derived from a shared secret, which a quick exchange does not have. Run [`alcove invite --identity NAME wss://SERVER INPUT_FILE`](#inviting-over-webrtc) instead; your partner runs [`alcove accept`](#accepting-and-running-a-webrtc-exchange). An `http://` or `https://` address is refused as an unsupported URL scheme (exit 64), with a pointer to `alcove invite` with the web app's address.

For SFTP, SSH credentials must be supplied in the URL or as command-line arguments. Embedding credentials in the URL is not recommended as URLs may appear in shell history and process listings; use the `@path` convention instead - see [Configuration](#configuration).

```sh
# SFTP example
alcove --identity "Jane Doe, County Services" sftp://user@sftp.example.org/exchanges/drop input.csv ./results

# Shared folder example, running unnamed (network-mounted folder)
alcove file:///mnt/sftp-share/drop input.csv ./results
```

Before it contacts the server, the run states what it will send and match on, whatever `--log-level` is set ([What the run shows before it starts](#what-the-run-shows-before-it-starts)), followed by a warning that, with no shared secret, anyone who administers the server or shared folder can read the columns you send and could stand in for your partner. A run refused for a usage error shows neither.

Without `--save`, the run ends by explaining how to set up a recurring exchange with `alcove invite` and `alcove accept`. With `--save`, the intent is advertised to the partner in-band at the start, with the outcomes in [Bootstrapping a shared secret](SECURITY_DESIGN.md#bootstrapping-a-shared-secret). The configuration and key file are saved after the exchange completes and its result is written, so a save that cannot reach disk is a lost local write (exit 73, and a `warning` on the event stream), not a failed exchange ([Exit 73](#exit-73-the-exchange-completed-a-local-write-did-not)). `--config-file` and `--key-file` set the paths it saves to.

Configuration or key files already present are ignored, with a warning to use `alcove exchange` if you meant to use them. With `--save` and no path argument, a file at the default path is an error instead; delete it or name another destination.

## Invitations

Subsequent commands agree to exchanges through invitations. An invitation is a base64url-encoded, unpadded representation of the information needed to agree on an exchange. In particular it contains:
- Linkage terms
- Invitation authentication token (short-lived; rotated to a persistent secret on acceptance)
- Optionally, a credential-free connection endpoint (see below)
- A 4-byte hash of the above, used to check for transcription errors

An invitation MAY include a connection endpoint: a public locator that tells the acceptor where to rendezvous (a PeerJS signaling URL, an SFTP host and port, or a shared folder) so the parties need not arrange that detail over a separate channel. A WebRTC endpoint may also name the inviter's relay by its TURN and STUN urls, which the acceptance shows before you consent and writes as [`invitation_relay`](EXCHANGE_REFERENCE.md#connectioninvitation_relay). The endpoint is the locator only and never includes credentials -- no password, private key, key file, PeerJS API key, or relay credential. Each party still supplies the credential portion of its own `connection` block independently. When an invitation omits the endpoint, both parties configure their `connection` block entirely on their own.

Because an invitation holds the shared authentication token -- and, in the web flow, the rendezvous derived from it -- treat it as confidential and forward it only over a trusted, out-of-band channel (see [SECURITY_DESIGN.md](SECURITY_DESIGN.md)).

Wherever a command reads an invitation, as an argument or an `@`-file, it also takes a web app accept link, `https://app.example.org/accept#<invitation>`, alone or among other text, such as a saved email or the message the web app offers to send, with or without a query before its `#`. Put the link on its own line, with a blank line after any text that follows it. A bare invitation code is given with nothing else around it. What is read and what is refused: [INVITATION_TOKEN.md](spec/INVITATION_TOKEN.md#reading-an-invitation-from-text).

Invitations beginning with `-` may be misinterpreted as option flags by argument parsers. On `invite`, `accept`, and `init`, a single-`-`-leading token is kept as a positional and validated against the invitation (or file) schema, while a `--`-prefixed token -- which a positional never is -- is rejected as an unrecognized option (exit 64), so a `-`-leading invitation is identified unambiguously and a mistyped flag is still caught.

### Settings no exchange can use

`alcove accept` refuses an invitation holding a setting no exchange can use (exit 64), before it asks you anything and writing nothing: an SFTP or coordination server address that is not a server name or IP address alone, a TURN or STUN url with a port that cannot be dialed, or a linkage key step that Alcove cannot run or that gives every record no value or the same one. The message names the setting. Ask your partner for a new invitation. `alcove exchange --invitation` refuses the same ones before it saves the key.

The same commands refuse, in the same way, an invitation whose server address, coordination server path, shared folder, or TURN or STUN url holds a control, text-direction, or zero-width character, such as a line break in a folder's name ([the characters](spec/INVITATION_TOKEN.md#characters-an-endpoint-may-not-hold)). The message says that the invitation cannot be used and names the setting that holds the character. If the real folder has such a character in its name, agree the folder with your partner outside the invitation, and each write it in your own configuration.

`alcove invite` refuses to make an invitation of either kind, naming the setting for you to correct ([the full rule](spec/INVITATION_TOKEN.md#accepting)).

An exchange you already run may have a linkage key step with a setting Alcove ignores. It keeps running, but `alcove invite` makes no new invitation for it and names the setting. Delete it from `linkage_terms` in your `alcove.yaml`, along with a `params:` line left empty, then invite again. A partner who has an `alcove.yaml` for this exchange deletes it there too. If your partner invites before you have deleted yours, `alcove accept` says to delete it.

## Offline invitation

Invite and accept can run without any server connection, when the two parties are not available at the same time or prefer not to use a coordination server.

```sh
alcove invite --identity IDENTITY [--expires-in DURATION] [--linkage-strategy STRATEGY] [--allow-blank-column COLUMN]... [INPUT_FILE]
```

This generates a shared secret, saves it with an `expires` field to the key file, prints an invitation (see [Invitations](#invitations)) and instructions for its use, and exits. Forward the invitation over a trusted out-of-band channel.

**Lifetime.** The invitation expires one hour after the shared secret is generated. `--expires-in DURATION` overrides that, up to `365d`; a zero, negative, malformed, or longer value is refused before any invitation is generated. Use the shortest window your coordination allows: a leaked, unaccepted invitation is usable for its whole lifetime. The command states the expiry in local time, with the UTC instant and the time left beside it, and names `--expires-in` when it was not given.

**Linkage strategy.** `--linkage-strategy STRATEGY` is `cascade` (the default) or `single-pass`; any other value is a usage error before anything is generated. `cascade` runs one dependent PSI round per key, so the round-trip count grows with the number of keys; `single-pass` runs every key in one exchange, a constant round-trip count, for a high-latency channel (`filedrop` or `sftp`). Both produce the same matched result. `single-pass` discloses the sender's full per-key value structure to the receiver, which then observes matches on less precise keys that `cascade` would have filtered out. Selecting it prints a note to that effect, the partner sees the same note at consent, and both parties must agree on the strategy or the exchange aborts ([`linkage_terms.linkage_strategy`](EXCHANGE_REFERENCE.md#linkage_termslinkage_strategy)). When the terms come from an existing configuration, the flag has no effect; set `linkage_strategy` there.

**Where the terms come from.** An invitation needs an existing configuration file or an `INPUT_FILE` to infer terms from. With both, the configuration supplies the terms and the input is checked against them on the verdict `alcove exchange` enforces, so an invitation is created only when every agreed linkage key can contribute:

- A key is unsatisfiable when the input's columns cannot be standardized into a linkage field it references.
- A key is dead when its own cleaning can never produce a value, for example a `parse_date` whose input format omits a required component. The remedy is a corrected configuration, not a different input.

The refusal names the keys, the linkage fields they cost, and the configuration the terms came from.

A configuration whose own terms every run refuses, because the legal agreement has expired or neither party expects a result, makes no invitation: `alcove invite` exits 64 before it contacts a `key_store` and writes nothing, and its message names the setting to correct. Agree on the correction with your partner, then invite them again.

**What the terms disclose.** Before it creates an invitation from a configuration, the command prints what those terms disclose, the same disclosures your partner's `alcove accept` shows for them: the PSI algorithm, with the count-only sentence for `psi-c` terms, the linkage strategy with its note, duplicate matching where the terms turn it on for your records, and each linkage key with its missing-field condition line.

**Identity.** Terms inferred from an `INPUT_FILE` require `--identity`. Terms from a configuration use its `linkage_terms.identity`, and an `--identity` given there is reported as having no effect. A configuration holding no identity is refused.

**Your signing fingerprint.** When the configuration has `signing.mode: certificate`, the invitation states the fingerprint of your signing key -- the file `signing.identity_file` names, else the one `alcove signing fingerprint` keeps for you ([Where the signing key lives](#where-the-signing-key-lives)) -- and the command names the file. A partner who accepts it with `alcove accept` pins it as their `signing.partner_fingerprint`, so their signed exchanges accept only that key from you ([Pinning the partner's certificate](#pinning-the-partners-certificate)); a partner accepting in the web app pins your certificate at the first signed exchange instead. The key is loaded as `alcove exchange` loads it: a file that is missing, malformed or unreadable, or bound to a name other than `linkage_terms.identity`, is refused (exit 64) before the invitation is created, and a missing one with the `alcove signing fingerprint` command that creates it on a line of its own. If you replace the key later (`alcove signing fingerprint --force`), your partner's next run refuses the new certificate and shows them both fingerprints: check the new one with them, and they trust it on their side. An invitation stating a fingerprint is format version 3, which Alcove 0.9.0-beta.1 and earlier refuse, telling your partner to update. With no `signing` block, or `mode: none`, the invitation states no fingerprint, and your partner pins your certificate at the first signed exchange.

**Your partner's pin.** The command leaves `signing.partner_fingerprint` as it is, so your next signed exchange holds your partner to the same certificate. If your partner has changed signing keys, that exchange stops before any of your data is sent and shows both fingerprints, with the command that trusts the new one ([Pinning the partner's certificate](#pinning-the-partners-certificate)).

**A `webrtc` configuration.** When the configuration's connection is `webrtc`, the invitation names its coordination server and relay as its [connection endpoint](#invitations), as an [online invitation over WebRTC](#inviting-over-webrtc) does: the `url` of each `turn` entry that sets no `username` or `credential`, and the `stun` list ([`invitation_relay`](EXCHANGE_REFERENCE.md#connectioninvitation_relay)). That block must be valid. A partner who accepts it with an `INPUT_FILE` runs the exchange at once ([Accepting and running a WebRTC exchange](#accepting-and-running-a-webrtc-exchange)), so run `alcove exchange` at the same time, or have them accept with [`--no-run`](#accepting-without-running) and agree on when both of you run it. An invitation requesting a column their configuration does not send stops their acceptance until they declare it, so agree on the time either way.

**An `sftp` or `filedrop` configuration.** Once the fields the invitation names hold no `REPLACE_WITH_...` placeholder, the invitation names the connection as its [connection endpoint](#invitations), and never a username or credential. Those fields are the host, port, and `path` or `inbound_path`/`outbound_path` pair of an `sftp` block, and the `path` or pair of a `filedrop` block. A placeholder username or credential does not stop it. A placeholder in one of those fields names no endpoint, so your partner fills in their whole connection block.

- **`sftp`** names the host, the port, and the `path`, or the `inbound_path`/`outbound_path` pair, as an [online invitation](#online-invitation) does.
- **The SFTP relay.** The block's [`sftp_relay`](EXCHANGE_REFERENCE.md#connectionsftp_relay), or **`--sftp-relay=URL`** in its place for this invitation alone, also names the SFTP relay in front of that server, for a partner who accepts in the web app: a browser cannot open a connection to an SFTP server itself, so it reaches the server through that relay ([WEB_APP.md](WEB_APP.md#accepting-an-invitation)). The flag does not change the block's `sftp_relay`. The URL is the relay's `wss://` address, in canonical form, with no user name, query or fragment; any other is refused before an invitation is generated ([INVITATION_TOKEN.md](spec/INVITATION_TOKEN.md#the-sftp-relay-url)). It makes a version 2 invitation, which Alcove 0.9.0-beta.1 and later read and 0.1.0 refuses. Your partner's own relay setting, where they set one, replaces it. The command line does not dial it: a command line acceptance connects to the server directly. A browser partner runs one shared directory or an `inbound_path`/`outbound_path` pair, with `retain_files` on or off as the invitation declares, on a server named by a plain address. The invitation does not state `lockless_rendezvous`, so leave it off unless `retain_files` is on. On an invitation that names no SFTP server, the flag is reported ignored.
- **`filedrop`** names each folder by the last part of its path, never the whole path: `path: /mnt/shares/agency-exchange` is named `agency-exchange`. The path is where your machine mounts the folder, and your partner's differs. `--folder-name=NAME` gives the folder (on a split pair, the inbound folder) the name your partner knows it by, and `--outbound-folder-name=NAME` names the outbound folder. Each takes one folder name, with no `/` or `\`. Your partner's acceptance writes the name as their `path` (or their swapped pair), and they replace it with where they mount the folder.
- **The block must be valid.** An `inbound_path`/`outbound_path` pair without `retain_files: true` is refused, as `alcove exchange` would refuse it, and so is a split `filedrop` pair whose two folders would get the same name: name them apart with the two flags.
- **Retain mode is declared** when `connection.options.retain_files` is `true`, so your partner sees it before consenting ([FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#retain-mode-declaration-on-the-token)).

On any other offline invitation, `--folder-name` and `--outbound-folder-name` are reported ignored, as is `--outbound-folder-name` on a single `path`. An [online invitation](#online-invitation) over a `file://` URL takes them too.

Given only an `INPUT_FILE`, the command writes the inferred linkage terms, metadata, and data standardizations to a configuration file, and tells you to fill in its connection block before exchanging. An input whose columns support no linkage key (none of the field types the built-in rules match on, such as name, date of birth, or SSN) stops the command (exit 64) before the token is created or any file is written, as on the [online path](#online-invitation).

### Abandoning a pending offline invitation

To withdraw a pending offline invitation before its `expires`, delete the key file it wrote (`.alcove.key` beside the configuration, or the `--key-file` path). The key exchange completes only while the inviting party holds the pending secret, so the invitation you forwarded can no longer authenticate a handshake. Delete only the key file and leave `alcove.yaml` in place. The `invite` command prints this reminder, naming the key file. An invitation you leave alone lapses at its `expires`. Recovering a lost or compromised key is a different procedure ([Recovery](#recovery)).

## Offline acceptance

```sh
alcove accept [--identity IDENTITY] [--identity-file PATH] [--include-matching-key] [--allow-blank-column COLUMN]... [--sweep-exchange-files [--force-retain-sweep]] INVITATION [INPUT_FILE] [OUTPUT_FOLDER]
```

`INVITATION` is the invitation itself or an `@path` reference to a file holding one. The command decodes it, displays what acceptance discloses, and asks you to confirm. On yes, it writes the configuration and key files (with the exceptions below) and, unless the acceptance runs the exchange itself, tells you to fill in your connection parameters; on no, it writes nothing. Anything to settle with the partner, such as unacceptable terms or an expired invitation, is settled out of band.

`--identity` names this party in the terms the acceptance records. Without it, at a terminal, `accept` asks for the label after the invitation decodes and before the terms are displayed.

- **Where nothing can answer** -- no terminal, or [`--consent-to-terms`](#accepting-without-the-prompt) -- an acceptance with no label is refused (exit 64). With no terminal, neither flag, and no configuration to keep, the first refusal names both `--identity` and `--consent-to-terms`, including where the `--identity` given is the placeholder or the refusals' example, which the refusal names as not a name.
- **A kept configuration.** An acceptance that keeps an [existing configuration](#existing-files) asks nothing and proceeds under that file's `linkage_terms.identity`. Where the acceptance [runs the exchange from it](#taking-a-new-invitation-into-a-kept-configuration), a `--identity` given there applies to that run, as it does on `alcove exchange`. Anywhere else it changes nothing in the file, and a notice naming both labels says that it has no effect or, where an acceptance that runs no exchange checked the configuration's signing key against it, that it is used only for that check; the notice is shown with the terms display on the terminal that asks, at any `--log-level`, and an unattended run at `error` or `silent` reports it nowhere. A kept configuration holding no label, or the placeholder, is refused (exit 64).

`OUTPUT_FOLDER` is the folder for the result and record of an acceptance that runs its own exchange ([Accepting and running a WebRTC exchange](#accepting-and-running-a-webrtc-exchange)); without it the result goes to standard output ([The result file](#the-result-file)). An acceptance that writes only a configuration and key file reports the argument unused.

An argument past the last positional is a usage error (exit 64) on this form and the [online](#online-acceptance) one. The two read the third position differently -- `OUTPUT_FOLDER` here, `INPUT_FILE` there -- so an extra argument is reported with the form's usage.

**Your side of the connection.** The connection block is seeded from the invitation's endpoint, which says where to connect and nothing of your own side. On a new configuration, flags fill your side in:

- **An SFTP invitation.** `--server-username`, `--server-password`, `--server-private-key`, `--server-private-key-passphrase`, `--server-keyboard-interactive`, and `--server-host-key-fingerprint` are written into `connection.server` as given. A credential given as an `@path` reference is written as that reference, and its file is not read; a fingerprint given as one is read, and the fingerprint is written. Repeat `--server-host-key-fingerprint` to pin several keys. Without `--server-username` the block holds a placeholder username to replace.
- **A shared-folder invitation.** `--folder-path` replaces the folder the invitation names with the absolute path of your copy of it. Where the invitation names a folder for each direction, `--folder-path` is the one you read from and `--outbound-path` the one you write to, and both are required. A path that is not absolute, or flags that do not match the invitation's folders, are refused (exit 64) before the acceptance asks anything, and nothing is written.
- **Anywhere else** -- a WebRTC invitation, a [kept configuration](#existing-files), or the other channel's flags -- the flags are reported as having no effect. A kept configuration that the acceptance runs the exchange from takes them as `alcove exchange` does ([Taking a new invitation into a kept configuration](#taking-a-new-invitation-into-a-kept-configuration)).

**An SFTP invitation's relay.** Where an invitation names the SFTP relay a browser reaches its server through ([`--sftp-relay`](#offline-invitation)), the configuration an acceptance writes keeps it as [`sftp_relay`](EXCHANGE_REFERENCE.md#connectionsftp_relay), so the web app fills it in when you import the two files there. The [online](#online-acceptance) form keeps it only where your URL names the invitation's server and port, since the relay reaches that server alone. A kept configuration is not changed, and the command line does not dial the relay.

**Retain mode.** Where the invitation states that your partner keeps the exchange files, or names a folder for each direction, the configuration either form writes sets `retain_files`, `lockless_rendezvous`, and `timestamp_in_filename` to `true`, as [`--retain-files`](#configuration) does, on an SFTP or shared-folder connection. Both parties must run the same mode, and a run in the other one stops at its start. A `--no-retain-files`, `--no-lockless-rendezvous`, or `--no-timestamp-in-filename` you pass then has no effect, and one warning names each. A kept configuration the invitation is [taken into](#taking-a-new-invitation-into-a-kept-configuration) has the three set to `true` the same way; one kept with no key stored beside it is not changed.

The offline form's own `--retain-files` changes nothing: the invitation decides the mode, and one line says which. Where the invitation keeps its files, the three settings are already on. Where it does not, the configuration is written without them, since both parties must run the same mode: ask your partner for an invitation that keeps its files. Where a configuration is kept, its own `connection.options` govern, and `alcove config set` changes them. On a WebRTC invitation, the line says there are no exchange files to keep.

**The invitation's expiry.** A fresh offline acceptance writes a key file without the invitation's `expires`, so your first `alcove exchange` is not refused at load for an invitation that has lapsed. Your partner's key file holds the expiry and its run is refused, so yours waits out `--peer-timeout` and ends with a failure that your partner did not arrive, not an expiry message. Run the first exchange before the invitation's `expires`; after it, ask your partner for a new invitation.

### When an acceptance runs the exchange

The rule is the same on every channel and on both forms: an acceptance runs the exchange when it has everything a run needs, which is an `INPUT_FILE` and a connection. The connection is the WebRTC coordination server the invitation names on this form, or your own URL on the [online](#online-acceptance) form. Otherwise it writes the configuration and key file and stops. The first six points and the last apply on every channel:

- **The configuration is the same whether it runs or stops.** Given an `INPUT_FILE`, it holds the `metadata` and `standardization` blocks inferred from the file. Each column under `columns the inviting party requests from you` is listed in `metadata`: a column inference leaves out is listed with `role: payload` and `is_payload: false`, which does not send it, and one inference lists stays as inferred. The next point is the exception: it lists every column and writes no `standardization` block.
- **A column type only you can set stops an acceptance that would run.** Where the terms match on a `common_id` and that type is all your `INPUT_FILE` lacks, the acceptance writes its files, says so, and exits 0: set the type in the configuration it wrote, then run `alcove exchange`. The same holds where they declare several common IDs, or your file has several such columns, and you have to say which column holds which ID ([Declaring a column's type](#declaring-a-columns-type)).
- **`--no-run` writes the files and stops without connecting** ([Accepting without running](#accepting-without-running)).
- **A requested column the configuration does not send stops an acceptance that would run.** Your partner's run refuses an exchange that does not send the columns it requests. Inference sends no column, your `id` column included, so an inferred configuration sends none of them; a kept configuration's sent columns count as sent, and when every requested column is sent the acceptance runs. Otherwise it writes its files, names each requested column the configuration does not send, and exits 0: set `is_payload: true` on each one you agreed to send, then run `alcove exchange`. Where a kept configuration has no `metadata` block, the message gives the step that starts from the block [`alcove init`](#initialization) writes. Your partner's run also refuses a column it does not request, so where a kept configuration sends any, the acceptance names those in the same message, to set to `is_payload: false`.
- **A partner that signs, where you do not, stops an acceptance that would run.** An invitation that states its inviter's signing fingerprint comes from an inviter that signs receipts, and a party that signs refuses a partner that presents no certificate ([Pinning the partner's certificate](#pinning-the-partners-certificate)). So where the configuration the acceptance writes or keeps does not have `signing.mode: certificate` and no signing key of yours is found ([Signing at acceptance](#signing-at-acceptance)), both parties' first run would be refused.
  - **What the acceptance does.** The confirmation's `signing.mode` line says your partner signs receipts and the exchange is refused until you sign too, and states the fingerprint accepting pins. The acceptance then writes its files, with the pin, names the configuration, and exits 0 without running.
  - **What it prints.** The commands that sign, one per line, with `--config-file` and `--key-file` where yours are not the defaults: `alcove config set signing.mode=certificate`, which makes your signing key and turns signed receipts on, and `alcove exchange INPUT_FILE`. Where the configuration names a `signing.identity_file`, the key is made at that path. Where the acceptance [did not offer the key](#signing-at-acceptance) because it could not be written, or you answered no to a question with a line about a shared folder, the first command also sets `signing.identity_file=PATH`, with `PATH` another place for the key, in place of any path the configuration names.
  - **When it does not stop.** An acceptance that finds your signing key, makes it when you [take its offer](#signing-at-acceptance), or is given [`--identity-file`](#signing-at-acceptance), signs from the start, and does not stop.
  - **Where else it applies.** It stops the same way under `--consent-to-terms`, and for a take into a [kept configuration](#taking-a-new-invitation-into-a-kept-configuration), which keeps its other changes. An acceptance that would not run anyway prints the line and the step without a stop.
  - **An empty key store.** On the [online](#online-acceptance) form, where the kept configuration names a [`key_store`](EXCHANGE_REFERENCE.md#key-store) holding no key yet, the acceptance saves the invitation's secret in that store as it stops, and writes no key file; the `alcove exchange` it prints runs from there. Where the invitation also requests columns that configuration does not send, the acceptance names both steps.
- **Terms every run refuses stop an acceptance that would run.** Where the invitation leaves neither party expecting a result, or its legal agreement has expired, the acceptance is refused (exit 64) before the terms are shown, with nothing written and your partner not contacted: ask your partner to correct the terms and send a new invitation. An acceptance that would not run, `--no-run` included, writes its files and warns with the reason, over a kept configuration too. Every `alcove exchange` is then [refused](#recurring-exchange) until your partner corrects the terms with [`alcove terms update`](#changing-the-terms-of-an-established-partnership) and you apply the update, or you take a new invitation.
- **A kept configuration decides by its own `metadata`.** An acceptance that keeps an [existing configuration](#existing-files) declaring a `metadata` block lists that block's sent columns under `columns you will send`, on both forms, and names the requested columns it does not send and any it sends beside them. On the [online](#online-acceptance) form it runs on that block and its `standardization`, so it runs when that block sends every requested column, and otherwise stops the same way, naming that file. Where that configuration declares a `standardization` and no `metadata`, the acceptance matches on the columns the `standardization` names and infers the metadata from your input file.
- **The flags only a run uses.** `--include-matching-key` (and its `--no-` form), `--sweep-exchange-files`, and `--force-retain-sweep` apply to any run the acceptance makes, checked and applied as `alcove exchange` checks and applies them ([Naming the key each match was made on](#naming-the-key-each-match-was-made-on), [Sweeping a stale exchange directory](#sweeping-a-stale-exchange-directory)). An acceptance that runs no exchange reports each one it is given as having no effect.

### Enforced, or your partner's word

Every fact the display states includes the basis it rests on, so the two are never told apart by omission:

- `(enforced)` -- Alcove holds the fact itself. Either it is true of the run, or the exchange aborts rather than proceed without it.
- `(your partner's word)` -- the fact is what your partner declared. Alcove shows it faithfully but neither verifies nor enforces it, and a partner that does not honor it is not stopped by this tool.

A fact that needs more than the marker has its explanation on the line below it, in the same wording the web consent screen uses for the same fact.

### What the display shows, in order

The display is an indented outline, one entry per line. It leads with what this party itself discloses, before the terms the invitation proposes.

Two kinds of acceptance add lines above the outline:

- **One that runs the exchange itself** ([Accepting and running a WebRTC exchange](#accepting-and-running-a-webrtc-exchange)) names the coordination server it will dial, host and port, and states that confirming connects to it immediately and runs the exchange from your input file; declining writes nothing and connects to nothing.
- **One that takes its exchange directories from the invitation's endpoint** names the inbound directory (where you read your partner's files) and the outbound directory (where you write yours), which your partner chose, and what confirming does with them. On an [online acceptance](#online-acceptance) the run uses them and your configuration keeps them; `--outbound-path` uses your own instead, and `--keep-url-folder` your URL's folder. On an offline acceptance the written configuration records them, and editing its connection block before you run uses your own; on a shared-folder invitation, so do `--folder-path` and `--outbound-path`. An offline acceptance that keeps an existing configuration writes no connection and names none.

Under `--consent-to-terms` the same lines state what the recorded consent authorizes, in the log at the default `info` level.

The entries, in order:

- **`columns you will send`** (`enforced`) -- the columns this party sends to your partner for matched records, one per line, derived from your input by the same rule that decides what Alcove transmits. It reads `(none)` when your file discloses no columns, when the invitation gives the inviting party no result (the payload step then transmits nothing), or when the algorithm is `psi-c`, which moves no payload. On an offline acceptance given no input file, the set is not yet known, and the line says your input file decides it when the exchange runs. A later run whose input sends a different set reaches your partner as a [change to your terms](#when-your-partners-terms-change) before any data moves.
- **`inviting party`** (`your partner's word`) -- the name your partner chose, unverified; `(no name given)` when the terms hold none.
- **`PSI algorithm`** (`enforced`) -- `psi` reveals the shared identifiers of matched records to whoever receives the result; `psi-c` reveals only their count. Both parties must end up on the same algorithm. Beneath `psi-c` one line says that Alcove shows only how many records you have in common, never which ones. What software could work out beyond that is in [Count-only exchanges](SECURITY_DESIGN.md#count-only-exchanges).
- **`exchange files`** (`enforced` on the mode agreement, `your partner's word` on the retention) -- shown when your partner declared retain mode, or the invitation gives each side its own drop and pickup directory, which runs only in retain mode. The files are then kept at the rendezvous location as a permanent transcript. A run whose two parties configured different modes aborts; what happens to the transcript afterwards rests on your agreement, which the explanation line states. An invitation declaring delete mode, or nothing, prints no line.
- **`linkage strategy`** (`enforced`) -- `cascade` or `single-pass`, with the single-pass disclosure note when it applies.
- **`you will receive the result`** (`enforced`) -- a `no` means you are sent no result and any result sent to you is rejected.
- **`the inviting party will receive the result`** (`enforced`) -- a `yes` is a disclosure the run makes; a `no` means your partner is sent none of your columns and saves no result.
- **`what your partner learns about its own records`** (`enforced`) -- shown when your partner does not receive the result of a `psi` exchange. Where the run returns your partner's half of the matched-pair table, your partner learns which of its own records are in your data. Its software is also sent your row number for each of those records, and does not save it. A `single-pass` run whose invitation declares no column for your partner to send withholds even that. Not shown for `psi-c`.
- **`duplicate matches`** (`enforced`) -- whether more than one of your partner's records may match a single one of yours.
- **`matched on`** (`enforced`) -- the fields the linkage keys match on. A field only a [key's missing-field condition](EXCHANGE_REFERENCE.md#keys-that-run-only-where-a-field-is-missing) reads is listed as `date of birth (only whether it is present)`. A common ID is shown with the name your partner gave it, in quotes, and where you give an `INPUT_FILE`, then the column of your file it is [matched on](spec/DEFAULT_STANDARDIZATION.md#common_id), as in `common ID "member number" (Medicaid ID)`.
- **`allowed-character patterns`** (`your partner's word`) -- shown once when any field declares a class other than the built-in one for its type: each is a partner-supplied regular expression Alcove has not verified, shown in full under its field.
- **`personal data used`** (`enforced`) -- the categories of personal data the keys are computed over. Under each, **`declared data standards`** (`your partner's word`) lists the standards your partner commits that category to; Alcove does not apply them as filters.
- **`linkage keys`** (`enforced`) -- each key: the fields it matches on and how broadly, the elements it combines, the declared field behind each, every value transform with its parameters, any approximate-match setting, and any swap. A key built only from first name, last name, and date of birth ends its `matches on:` line with `(less certain)`, and a line under the keys says how to leave such keys out: ask your partner for an invitation without them, or on [`alcove terms apply`](#applying-an-update), do not apply the update ([Rules marked less certain](EXCHANGE_REFERENCE.md#rules-marked-less-certain)). Where the keys are exactly the built-in "highest precision" or "broader matching" keys, in their order, and the fields those keys read are the built-in fields, the display says so.
- **`columns you will receive`** (`enforced`, then the column count) -- the columns your partner's terms say it sends, or `(none)`. Absent where the invitation declares nothing (your first exchange then takes the columns your partner's run states: [Your partner's first payload columns](#your-partners-first-payload-columns)) and where you receive no result. Accepting records the set as `linkage_terms.payload.receive`, and every exchange compares it with the columns your partner's run states, before any key or payload moves: a difference stops the run, or at a terminal is shown as a [terms change](#when-your-partners-terms-change). When the payload arrives, your side checks the column names again: if they differ from the agreed set, the run ends with a protocol error and writes no result. What those columns hold is still your partner's word.
- **`columns the inviting party requests from you`** (`your partner's word`, then the column count) -- a request, not what you send; an acceptance given an `INPUT_FILE` lists each of them in the configuration it writes, not sent, and stops rather than runs while one is not sent ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)). `(none)` means your partner's run refuses an exchange in which yours states any column. Absent when the invitation makes no request.
- **`legal agreement`** (`your partner's word`) -- the reference, the stated purpose, and the valid-through date. The reference and the date are byte-compared against your own copy before data moves; the text is your partner's.
- **`expires`** (`enforced`) -- the instant past which the invitation is refused, when the token holds one.

Every matching rule is shown here: under `psi`, what is matched decides which identifiers are disclosed. Four kinds of note qualify a rule where it stands:

- **Declared, and refused.** An exchange whose agreed linkage strategy cannot match several candidates per record refuses a term that expands one value into several -- an approximate-match setting -- rather than running a narrower match. The note states the refusal and what to ask your partner for. Both strategies built today, and the count-only algorithm, match such terms.
- **Applied, and it discloses more.** The `duplicate matches` line states what the grouping discloses, by who receives the result. Where you receive it, you learn, for each of your matched records, how many of your partner's records group onto it and which rows they are. Where your partner alone receives it, it reads that grouping about its own records, and Alcove shows you none of it, although the matching rounds do send it to your machine.
- **Applied to your partner's side, not yours.** Accepting turns duplicate matching on for the inviting party alone; your own records are not grouped, but more of them can match, each disclosing its membership and any payload columns you send. Your own side stays `false` unless you accept with `--deduplicate`, which writes `true` into the configuration the acceptance writes; a [kept configuration](#existing-files) keeps its own value, and a flag that differs from it is reported as having no effect. Where your side is `true`, by the flag or a kept configuration, the note does not say your records are not grouped: it says grouping them is your own setting, and a line before the question says several of your records may match a single one of your partner's. Both `true` is a many-to-many match, which runs under `linkage_strategy: cascade` ([`linkage_terms.deduplicate`](EXCHANGE_REFERENCE.md#linkage_termsdeduplicate)).
- **Not recognized.** A value transform this version does not recognize is marked as unrecognized.

### The decision facts, repeated at the prompt

The outline runs past a terminal screen, so the facts heading it -- the columns you will send, the inviting party with its unverified-name note, the PSI algorithm with any note on it, the count-only line under `psi-c`, and the `exchange files` line without its explanation -- are printed again, unchanged, immediately before the prompt, followed by any adopted directory lines, the line saying your partner signs where you do not ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)), and any [replaced signing fingerprint](#existing-files). The linkage strategy is not repeated. Past roughly nineteen disclosed columns (an estimate) the repetition itself scrolls off a standard terminal, so read the outline before answering. Under `--consent-to-terms` the block is printed under a heading that does not ask.

### Where the display is shown

Wherever acceptance stops to ask, the terms are shown on the terminal it asks on, whatever `--log-file` and `--log-level` are set to, in the same plain rendering at every level. A `--log-file` also records them, at `info` level, so a level above `info` records nothing in the file; where the log already goes to that terminal there is no second copy. The `--identity` notice over a kept configuration follows the same rule, at `warn` in the log.

Declining prints `invitation declined; no files were written` on the same terminal at every level. Accepting and declining both exit 0. Standard input closing before you answer writes nothing and exits 64, naming `--consent-to-terms`.

Without `--consent-to-terms`, `accept` asks only where standard input is a terminal; from a pipe, a redirect, or a scheduled job it exits 64 before showing the terms, naming the flag. At a terminal the terms go to standard error with the question. Alcove does not verify that the terminal took the whole display: if standard error stops accepting output partway, the remaining lines are dropped and the question is still asked.

### Accepting without the prompt

`--consent-to-terms` records your consent to this invitation's terms in advance and skips the interactive confirmation, so `accept` can run unattended or in a script -- where there is no terminal, `accept` otherwise exits 64 before showing the terms. It bypasses the one human checkpoint before the configuration and linkage key are written from the partner-supplied invitation, so review the terms before using it.

- **Running the exchange itself.** Where the acceptance [runs the exchange itself](#accepting-and-running-a-webrtc-exchange), that same checkpoint is the last one before it connects to the coordination server the invitation names and transmits, so the flag authorizes connecting and running unattended as well as writing the files.
- **The identity question.** It also silences the identity question, for the same reason and by the same rule: the flag is what frees standard input, so nothing may read it there, and an acceptance given no `--identity` is refused rather than asked.
- **Default behavior and logging.** It is off by default: without it, `accept` displays the terms and stops to ask you to confirm them. Since nothing asks, there is nothing to show alongside a question: the terms stay diagnostic output on the routing you chose, so `--log-file` captures them for the unattended run's record and `--log-level silent` drops them.
- **Standard input.** It also frees standard input for a `-` `INPUT_FILE` (see the `-` standard-input note under [Configuration](#configuration)).

### Existing files

If `--config-file` is not used and a configuration file already exists at the default path, its linkage terms are compared against the invitation's, and any disagreement fails acceptance, showing which values differ: resolve it and retry with the same invitation, or pass another configuration path. The comparison is byte-exact, on the predicate the exchange applies, so text differing only in its Unicode normalization form differs; for the payload it is stricter than the exchange, and column order alone conflicts. A difference only in a payload column description is not a conflict. Neither is a column list only one side states in these two cases: a configuration with no `payload.send` against an invitation asking for exactly the columns your `metadata` sends, or an invitation stating no columns to send against a `payload.receive` that is an empty list. In the second, if your partner's run then sends a column, the exchange stops at the terms exchange, before any data moves. A `payload.send` that lists other columns than your `metadata` sends is not compared where your `metadata` sends every column the invitation asks for: what the `metadata` sends is, so an invitation asking for exactly those columns is accepted, and one asking for fewer is refused. An invitation that gives your partner no result is compared with `payload.send` as written. A first run fills in a `payload.receive` that was not set, so a new invitation from an exchange you already run can differ from your configuration this way. Acceptance also fails where the configuration sets `linkage_terms.deduplicate: true` and the invitation gives you no result, since those terms cannot group your records.

The configuration's [`linkage_terms.output`](EXCHANGE_REFERENCE.md#linkage_termsoutput) is also checked, because where it does not match the invitation's, every later `alcove exchange` from the file would be refused: `expects_output` must be `true` exactly where your partner shares the result, and `share_with_partner` exactly where your partner expects it. An acceptance that would run the exchange is refused (exit 64), with nothing written; one that only writes files writes them and warns. Either message names each setting to change, with the file's value and the one required. Change it in the file before you run `alcove exchange`, or pass another configuration path.

An invitation that leaves neither party expecting a result, or whose legal agreement has expired, is handled as with no configuration kept ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)). No edit to the file helps: your partner corrects the terms.

A reused configuration keeps its connection block and linkage terms, its `linkage_terms.identity` included. An acceptance itself never changes those terms; a partnership changes them with [`alcove terms update` and `alcove terms apply`](#changing-the-terms-of-an-established-partnership). The run an acceptance makes can write one list into them: where the file states no `linkage_terms.payload.receive`, the run fills it with the columns your partner sends, as a first `alcove exchange` does ([Your partner's first payload columns](#your-partners-first-payload-columns)). A list the file states is left as it is. The acceptance refreshes these records:

- **Your partner's signing fingerprint**, where the invitation states one ([Your partner's signing fingerprint](#your-partners-signing-fingerprint)), replaces `signing.partner_fingerprint`; the rest of the `signing` block is unchanged. An online acceptance writes it once you confirm and before it connects, so a run that stops early still leaves the pin in place; if the configuration cannot be written, the acceptance stops there (exit 64) with nothing sent. An invitation stating none leaves the pin as it is. Where the configuration pins a different fingerprint, the last lines before the question name both, the one on file and the one in the invitation, so you can decline a change you did not expect; under `--consent-to-terms` they are logged with the terms.
- **[`expected_partner_deduplicate`](EXCHANGE_REFERENCE.md#expected_partner_deduplicate)** is set to the `deduplicate` the invitation states for your partner. An acceptance that [takes the invitation into a stored key](#taking-a-new-invitation-into-a-kept-configuration) refuses one stating a value other than the one recorded, so there it changes only a configuration that records none.
- **[`connection.invitation_relay`](EXCHANGE_REFERENCE.md#connectioninvitation_relay)** is set to the relay the invitation names, or removed when it names none, and the line reporting the reused configuration says which. Your own `turn`, `stun`, and other connection keys are unchanged. Where the relay names a registrar, the review says a run registers there only when your side sets up its own connection on this relay ([the stated limit](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator)). Where the configuration sets [`allowed_relays`](EXCHANGE_REFERENCE.md#connectionallowed_relays), the review marks each TURN url `kept by connection.allowed_relays` or `left out by connection.allowed_relays`.

A key file with no configuration beside it is never reused. If `--key-file` is not used and one already exists at the default path, acceptance fails, telling you to move or remove it, or to pass a different path.

#### Taking a new invitation into a kept configuration

Where a key is already stored beside the kept configuration -- the key file at the key path, or the secret its [`key_store`](EXCHANGE_REFERENCE.md#key-store) names -- `alcove accept` takes a new invitation into the two in place. This is how you take a fresh invitation from your partner for an exchange you already run, such as a re-invite from the web app; you remove no file by hand.

The confirmation is your consent to the take. The last lines before the question name the configuration and the key, when the new secret expires, each record the take writes, each record the run that follows it writes (Running the exchange, below), and each server, folder, or relay the invitation names differently. Decline, and nothing is written. Under [`--consent-to-terms`](#accepting-without-the-prompt) nothing asks: the take is made with no question, and these lines go to the log at the default `info` level. A program that consents for you reads what the take would write beforehand from [`--review-only`](#reviewing-an-invitation-without-accepting-it) given the same `--config-file` and `--key-file`.

- **What changes.** The key holds the invitation's secret in place of its own. The new secret expires at the invitation's `expires`, or sooner where [`authentication.token_max_age_days`](EXCHANGE_REFERENCE.md#authenticationtoken_max_age_days) is set: then at most that many days after the acceptance. Run the first `alcove exchange` before then; it replaces the secret as every run does. The records above are refreshed, and `expected_partner_deduplicate` is written where the configuration has none. Where the invitation states that your partner keeps the exchange files, or names a folder for each direction, `retain_files`, `lockless_rendezvous`, and `timestamp_in_filename` are set to `true` under `connection.options` where the configuration does not already set them, since both parties must run the same [retain mode](#offline-acceptance); the confirmation names each. Nothing else in the configuration changes.
- **A different server, folder, or relay.** Where the invitation names an SFTP server, folder, or SFTP relay, or a WebRTC coordination server, other than the configuration's, the confirmation names each, and the configuration keeps its own. If your partner moved, change the configuration yourself. A shared-folder invitation's folders are not compared, since the configuration names your own paths.
- **What it refuses** (exit 64), writing nothing:
  - an invitation holding the secret the key holds, or one the key held before and has since replaced, as far back as the key's [rotation history](spec/EXCHANGE_FILE.md#the-previous-secret-and-the-rotation-history) goes: an invitation already taken, or one sent again;
  - an invitation whose terms differ from the configuration's, or that a run from the configuration would meet as a change of terms; the message names each difference. Where the only ones are in `linkage_terms.output`, alone or with `expected_partner_deduplicate`, it also says how to change the file instead, and a take that only writes files is made, with a warning, where the only ones are in `linkage_terms.output`. The columns you send are the ones your `metadata` sends, whatever `linkage_terms.payload.send` lists: an invitation asking for fewer is refused, and the message says what to change in the file. One exception: where the invitation asks for exactly the columns `linkage_terms.payload.send` lists and `metadata` does not send one of them, the take is made, and the acceptance [names the column and stops before any run](#when-an-acceptance-runs-the-exchange). Where the configuration has no `metadata` and you give no `INPUT_FILE`, it cannot name the column, and the next `alcove exchange` is refused until `metadata` sends it;
  - an invitation naming a connection on another channel than the configuration's;
  - a key file, or a key in Vault, that cannot be read;
  - where the configuration signs, a [signing key](#signing-at-acceptance) for a name other than the one `--identity` gives, or, without that flag, its `linkage_terms.identity`, or one that cannot be read. Where `--identity-file` takes effect, the key it names is the one checked, not the one it replaces. Where your runs all take their name from `alcove exchange --identity NAME`, give `alcove accept` the same `--identity`: one that runs no exchange uses it only for this check, and the file keeps its own name. Without `--identity`, edit `linkage_terms.identity` in `alcove.yaml` by hand to the name the key is for, since `alcove config set` does not change it, then accept again; the name is what [your partner sees](#configuration), and they have [nothing to match it to](EXCHANGE_REFERENCE.md#linkage_termsidentity).

  To set up a refused invitation as a new exchange, check with your partner that they sent it, then accept it again with `--config-file` and `--key-file` naming new paths.
- **Written together.** A take that fails leaves the configuration and the key unchanged; where restoring the configuration fails too, a warning names it. Where the key changed after the acceptance read it, because a run from this configuration replaced it, nothing is written: accept again once no run is going.
- **Running the exchange.** An acceptance that runs the exchange -- the [online](#online-acceptance) form, or a WebRTC configuration given an `INPUT_FILE` -- takes the invitation, then runs the exchange from the configuration and key it wrote, as `alcove exchange` does. The first line before the question says so, and the question asks to replace your stored shared secret and run the exchange now. Where the exchange then fails, the files are already written: the error names the configuration and the key, and you run the exchange again with `alcove exchange` and your input file, not `alcove accept`. Any other take writes and stops; run `alcove exchange` once it finishes. The run:
  - **Uses the configuration's own connection block**, its `host_key_fingerprint`, `server.provision`, and `connection.options` included, with the retain mode the take writes. Where the online form's URL names another channel, port, or account than the configuration, each difference is reported before the terms are shown, and the run keeps the configuration's connection.
  - **Takes `alcove exchange`'s flags.** Each connection flag, in its positive and `--no-` forms, `--identity`, `--outbound-path` on the online form, and [the flags only a run uses](#when-an-acceptance-runs-the-exchange) apply to the run as they do to `alcove exchange`, for this run only: none is written into the configuration. A flag the configuration's channel does not use is reported with `alcove exchange`'s line for that channel, once. A take that stops reports each of these flags as having no effect, except an `--identity` it checked the configuration's signing key against, which it reports as used only for that check.
  - **Is stated before the question.** What `alcove exchange` prints before it connects -- what the exchange sends and matches on, retain mode, and writing without renaming -- is printed before the question and not again after it. The last lines also name each record the first run writes into the configuration: `signing.partner_fingerprint`, where the configuration signs, pins no fingerprint, and the invitation states none, and `linkage_terms.payload.receive`, where the configuration holds no list and the run fills it with the columns your partner sends ([Your partner's first payload columns](#your-partners-first-payload-columns)). A WebRTC configuration with no key to take names the same records under a line naming the configuration.
  - **Checks host-key trust before the take.** Over an SFTP configuration pinning no host key, a run with no terminal is refused before anything is written, as `alcove exchange` refuses it before it connects ([SFTP host-key trust](#sftp-host-key-trust)), so the configuration and key stay as they were. Pass `--server-host-key-fingerprint` to the same `alcove accept`.
  - **Checks the rest of what the run needs before the take.** With the configuration and key unchanged, it refuses what `alcove exchange` would refuse before connecting: a signing key that is missing or is for another name than the run's, which is `--identity` where given; a value the first run writes that the configuration cannot take, because the file is not writable or reaches it through a YAML anchor; a WebRTC connection with no `role`; and, once you have answered the question, an output folder it cannot use. That last check [creates a missing folder](#the-result-file), so an acceptance refused after it can leave an empty one. An input over the matching protocol's size limit is refused only by the run, after the take.

### Your partner's signing fingerprint

An invitation your partner made with `alcove invite` from a configuration that signs states their signing fingerprint. Accepting it, offline or [online](#online-acceptance), records it as `signing.partner_fingerprint` in the configuration and prints the value and the file. Whether or not you sign, the fingerprint is stated before the question whether to accept. Where your signing key is found, or you have the acceptance make it, the configuration signs with it ([Signing at acceptance](#signing-at-acceptance)). Otherwise a new configuration gets `signing.mode: none` beside it, and your partner refuses an exchange with a party that does not sign, so the acceptance writes its files and stops before the run, as [below](#when-an-acceptance-runs-the-exchange), printing the commands that sign ([From a quick exchange to signed receipts](#from-a-quick-exchange-to-signed-receipts)). The pin is then already in place, and a signed exchange refuses any other certificate from your partner ([Pinning the partner's certificate](#pinning-the-partners-certificate)). An invitation from the web app states no fingerprint, and your first signed exchange pins your partner's certificate then.

### Signing at acceptance

This applies where the invitation states your partner's signing fingerprint and the configuration the acceptance writes or keeps does not sign yet.

- **Where your signing key is found**, the acceptance signs with it: the file a kept configuration's `signing.identity_file` names, else the one `alcove signing fingerprint` keeps for you ([Where the signing key lives](#where-the-signing-key-lives)). The configuration gets `signing.mode: certificate` and no path, a line before the terms names the file and your fingerprint, and the acceptance runs the exchange signed. A file the configuration names that is missing is never replaced by the default one.
- **Where no signing key is found**, an acceptance at a terminal asks, before it shows the terms, whether to turn signed receipts on, and yes makes the key there once you accept the invitation. If that place has a different path by then, such as where a link was moved to point elsewhere, the acceptance is refused (exit 64), names both places, and makes no key and writes nothing. Run it again to be asked about the new place. A folder unmounted while the question waits, whose path stays the same, is not noticed: the key is then made at that path on the disk beneath. If you have a signing key anywhere else, copy it there and answer yes to use it: a partner who trusts your first key refuses a second.
- **Where the key could not be written there** (beside your configuration in the shared folder, under `/run/signing` with nothing mounted, or at a symbolic link that names no file), the acceptance at a terminal does not ask. It says why and what to do instead, and goes on as one that makes no key. The shared folders it compares are the ones your kept configuration, the URL, [`--folder-path`](#offline-acceptance), and `--outbound-path` name, and the invitation's own.
- **Where the key would go beside your configuration in any other `filedrop` exchange**, the acceptance asks, and adds a line naming the folder the key goes in. Alcove cannot recognize a shared folder that you reach at a path none of those name, such as the folder a container mounts it at. Answer no if the folder in the line is the one you share with your partner, and keep the configuration outside it.
- **Where the key would go in the shared folder at another place** (the path a kept configuration's `signing.identity_file` names, or your signing folder), the acceptance asks, and adds a line saying that your partner could read the key there and sign as you. To make the key elsewhere, answer no, then set `signing.identity_file` to a path outside the folder.
- **If you answer no, or pass `--consent-to-terms`**, the acceptance makes no key: it stops before the run and prints the `alcove config set signing.mode=certificate` command that does ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)). After a no to a question that had either of those added lines about a shared folder, the command also sets `signing.identity_file=PATH`, with `PATH` another place for the key.

`--identity-file PATH` names another signing key file, not your name, which is `--identity`. It works offline and online:

- **Where the invitation states your partner's signing fingerprint**, the configuration the acceptance writes or keeps gets `signing.mode: certificate` and `signing.identity_file`, as `alcove config set signing.identity_file=PATH signing.mode=certificate` writes them ([Changing your own settings](#changing-your-own-settings)), and the acceptance runs the exchange signed. A line before the terms names the file and your fingerprint, and a take into a kept configuration lists the change.
- **Where the invitation states no fingerprint**, the flag has no effect: a line says so and names the `alcove config set` command to sign later, and the acceptance goes on unsigned, unless the configuration it keeps already signs.
- **Where a kept configuration names another `signing.identity_file`**, the configuration keeps it, a warning says the flag has no effect and prints, on a line of its own with the paths quoted for a shell, the `alcove config set signing.identity_file=PATH` command that names the flag's file in that configuration once the acceptance finishes ([Changing your own settings](#changing-your-own-settings)). Where the acceptance would run the exchange signed with the file the configuration names, the warning also says that your partner pins that key on this run, so after you switch they refuse your signed exchanges until they check the new fingerprint with you and trust it with `alcove config set signing.partner_fingerprint=FINGERPRINT`. Where that configuration does not already sign, the acceptance stops before the run with the commands that sign with the file it names. Where it already signs, the run signs with the file it names.

Where the flag takes effect, that is where the invitation states your partner's signing fingerprint and no kept configuration names another signing key file, the file is checked before anything is written, as [`alcove invite`](#offline-invitation) checks it: a malformed or unreadable file, or one bound to a name other than yours, is refused with exit code 64. Over a kept configuration, your name for this check is [the one its own key is checked against](#taking-a-new-invitation-into-a-kept-configuration). A missing file is refused the same way, and the refusal prints the `alcove signing fingerprint --identity-file` command that creates it on a line of its own. Where the flag has no effect, the file is not read.

An [online](#online-acceptance) acceptance over a kept configuration with `signing.mode: certificate`, where `--identity-file` is not given or has no effect, runs signed with the file that configuration's `signing.identity_file` names, read from the configuration's folder as `alcove exchange` reads it, or, where it names none, with your signing key at the default location. That file is checked the same way before anything is written, and a refusal names `signing.identity_file` and the configuration, or the default location, in place of the flag.

Where that configuration signs and the invitation states no fingerprint, the invitation cannot say whether your partner signs ([Limits](spec/SIGNED_RECEIPT.md#limits)):

- **Before the run**, with or without `--identity-file`, a line says so, and that the exchange stops before any of your data is sent if your partner does not sign. It adds that you can check with your partner, or set `signing.mode` to `none` to run without a receipt.
- **If your partner does not sign**, the run is refused at the terms exchange, before you send any linkage key or payload row. Your stored key already holds the new secret, so the invitation is used up. Once your partner signs, or you set `signing.mode` to `none`, run `alcove exchange`. If your partner starts over, for example after a web app exchange that was not saved or an online `alcove invite`, they send you a new invitation, which `alcove accept` takes into the kept configuration.
- **Your partner's run** stops too, and names both ways forward: sign receipts, or ask you to stop signing. A run that kept nothing names only the second, to ask you to stop signing receipts and then set the exchange up again, because an online invitation carries no signing setup for you; it then says to delete the key file it saved and start again from a new invitation.

### Checking your input against the terms

If `INPUT_FILE` is provided, its columns are checked against the invitation's terms before you are asked to confirm. Acceptance stops unless the input can satisfy **every** linkage key the terms declare; there is no partial acceptance. The error names what is short and writes no files. The remedy is a fresh invitation over terms both files can satisfy, agreed on out of band. Three shapes stop it:

- **The input cannot produce a key's fields** -- the columns are absent, or have a type the terms' cleaning cannot bind. The error names the first column that is missing, then the other fields and how many keys the terms lose; supply a CSV covering them, or agree on new terms. A `common_id` field with no [column name that gives that type](spec/DEFAULT_STANDARDIZATION.md#type-inference-from-column-names) is not refused on a first acceptance where setting the type on one of your columns satisfies every key: the acceptance writes its files, and you [set the type](#declaring-a-columns-type) there. Several `common_id` fields are not refused where your file has a column left for each, which you name there.
- **A key's own cleaning can never produce a value** -- a `parse_date` whose `input_format` omits a component, or a `substring` whose window reads nothing from a value of any length. The key is named even though its columns are present; the fix is a corrected invitation.
- **The terms declare no linkage key at all.**

A column that is there but has no value in any row, or holds only the last four digits of a Social Security number the keys need in full, does not stop an acceptance that runs no exchange. It stops one that does, before it connects ([A column with no values](#a-column-with-no-values)).

**Your configuration sends columns the invitation will not accept.** Where the inviting party is entitled to the result but accepts no payload column, while the `metadata` of a configuration you already have sends some, the acceptance stops with a usage error (exit 64) before the terms are displayed, writing nothing, and names them. Set them not to transmit in that configuration (`is_payload: false`, or the `ignored` role), or ask for an invitation that accepts them. An invitation that gives the inviting party no result is not this case: nothing is sent to it.

### Declaring a column's type

A `common_id` column whose name does not give it that type is typed, with `role: linkage`, in a [`metadata`](EXCHANGE_REFERENCE.md#input-metadata) block of the exchange's configuration, which then lists every column the exchange uses.

- **A first `alcove accept` given an input file.** The acceptance writes the configuration and key file and does not run the exchange. Its `metadata` block lists every column of your file, none of them sent. Set `type: common_id` and `role: linkage` on the column to match on, then run `alcove exchange` with your input file. The configuration has no `standardization` block, so that run cleans each column by its type.
- **A first acceptance where the type does not say which column a field reads.** That is so where the terms declare several `common_id` fields, or your file has several `common_id` columns: Alcove does not guess which column holds which ID. The acceptance writes the same files, does not run the exchange, and names each such field the keys match on. The configuration then also has a `standardization` block, with an entry for each field the keys match on. For each `common_id` field, whose name is the entry's `output`, replace `REPLACE_WITH_YOUR_COLUMN` in its `input` with the name of your column, and in the `metadata` block set `type: common_id` and `role: linkage` on that column. `alcove exchange` refuses the configuration until every one is set.
- **A first acceptance your file cannot satisfy.** Where setting the type would not be enough, because your file lacks something else or has no column left to type, or a key's own cleaning drops every record, the acceptance is refused and writes nothing: fix the file, or ask your partner for a new invitation, then accept again.
- **A configuration is already there.** The command is refused until that configuration's `metadata` block sets the type. Set it, adding the block where there is none, and run the command again. Where the type does not say which column a `common_id` field reads, the refusal names each such field: give it an entry in the `standardization` block, with the field's name as `output`, its column as `input`, and its `steps` ([the default ones](spec/DEFAULT_STANDARDIZATION.md#common_id)). A `standardization` block lists every field the keys match on, since it replaces the cleaning Alcove would otherwise infer for all of them.

### Accepting and running a WebRTC exchange

An invitation whose [connection endpoint](#invitations) names a WebRTC coordination server holds everything an exchange needs -- the coordination server, the shared secret, and the agreed terms -- and the accepting side takes the `acceptor` role. Given an `INPUT_FILE`, acceptance accepts and runs the exchange in one invocation, writing the same configuration, key file, audit record, and result that `alcove accept` followed by `alcove exchange` writes. The partner of an [online WebRTC invitation](#inviting-over-webrtc) meets the inviter this way while the inviter's command waits.

The terms are confirmed, or consented to in advance with [`--consent-to-terms`](#accepting-without-the-prompt), before anything is written or dialed; a decline writes nothing and opens no connection. The display and the question both [name the coordination server](#what-the-display-shows-in-order) the run will dial.

The endpoint passes the same checks as a connection you author yourself. A host or path that could move the signaling socket elsewhere, or an address that does not parse as a WebSocket URL, is a usage error (exit 64) before the terms are displayed; the remedy is a new invitation from your partner.

`--peer-timeout` bounds how long this run waits for the partner to arrive; a partner who never arrives ends the command with exit 69 ([Exit codes](#exit-codes)) instead of after the ten-minute default. It does not bound the data channel opening, which has a fixed ceiling, or the partner's silence on the open channel, held to [`inactivity_timeout_ms`](EXCHANGE_REFERENCE.md#shared-options). Unless `--inactivity-timeout` sets it, that wait is one hour, which each sign from the partner that it is still working restarts during matching, and two minutes with nothing from the partner ends the run whatever the value is. Each value is recorded in the written configuration, as `connection.options.peer_timeout_ms` and `connection.options.inactivity_timeout_ms`, so every later `alcove exchange` from it waits the same until the field is edited.

Seven cases keep the two-command shape, and each is reported:

- **`--no-run`.** Acceptance writes the configuration and key file and stops ([Accepting without running](#accepting-without-running)).
- **A column type only you can set.** Acceptance writes the configuration and key file, names the type, and stops until you set it, or until you say which column each common ID field reads ([Declaring a column's type](#declaring-a-columns-type)).
- **A requested column the configuration does not send.** Acceptance writes the configuration and key file, names each such column, and stops ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)).
- **A partner that signs where you do not.** Acceptance writes the configuration and key file, says your partner signs receipts, and stops until you sign too ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)).
- **No `INPUT_FILE`.** Acceptance writes the configuration and key file; run `alcove exchange` with your input afterward.
- **An invitation holding no WebRTC endpoint.** An `sftp` or `filedrop` endpoint, or none, leaves a connection block whose credentials you supply, in the file or with [the flags for your side](#offline-acceptance).
- **A reused configuration it cannot run from.** The configuration at the path governs its own exchange. Where it is a `webrtc` configuration and the acceptance stores the key that configuration reads, acceptance runs the exchange from it ([Taking a new invitation into a kept configuration](#taking-a-new-invitation-into-a-kept-configuration)). That includes a configuration whose [`key_store`](EXCHANGE_REFERENCE.md#key-store) secret holds no key yet: the acceptance saves the invitation's secret there, then runs. A configuration on another channel gets its key and stops.

Where the kept configuration names a `key_store`, each of these saves the invitation's secret in that secret, not a key file ([Key store](EXCHANGE_REFERENCE.md#key-store)).

In these, `--peer-timeout`, `--inactivity-timeout`, and the other connection-options overrides except `--retain-files` are reported as having no effect; put them under `connection.options` in the file. `--retain-files` is reported on its own line (see Retain mode above), and [the flags only a run uses](#when-an-acceptance-runs-the-exchange) are reported as having no effect. Both parties then run `alcove exchange` at their convenience.

### Accepting without running

`--no-run` makes an acceptance that would run the exchange write its configuration and key file and stop instead, so you can review the columns you send before the exchange. It contacts no server, coordination server, relay, or relay registrar. Over a kept configuration naming a [`key_store`](EXCHANGE_REFERENCE.md#key-store), it does sign in to Vault and read the secret: where it holds a key, the acceptance [takes the invitation into it](#taking-a-new-invitation-into-a-kept-configuration), and where it holds none, the acceptance saves the invitation's secret there. Either way it writes no key file. It applies on every channel and on both forms: on this form the connection block is seeded from the invitation's WebRTC endpoint, and on the [online](#online-acceptance) form it is the one your URL and connection flags build.

- **What the configuration holds.** The connection block, the `metadata` and `standardization` blocks Alcove infers from `INPUT_FILE`, and each requested column listed, not sent ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)). Where a column type only you can set is missing, it instead lists every column of your file and holds no `standardization` block ([Declaring a column's type](#declaring-a-columns-type)). Edit the `metadata` block before the agreed time: set `is_payload: true` on each requested column you agreed to send. Your ID column is not sent unless you set `is_payload: true` on it too.
- **What the display shows.** `columns you will send` lists the columns the written `metadata` block sends, which is none; the requested columns are under `columns the inviting party requests from you`. A run whose send set differs from what your partner requested reaches your partner as a [change to your terms](#when-your-partners-terms-change).
- **A requested column your file lacks.** Any acceptance given an `INPUT_FILE` stops with a usage error (exit 64) naming it, before the terms are displayed, and writes nothing. Add the column to your file, or ask your partner for an invitation that does not request it.
- **Where it has no effect.** On an acceptance that runs no exchange anyway -- no `INPUT_FILE`, an `sftp` or `filedrop` endpoint on this form, or a reused configuration this form cannot run from -- the flag is reported as having no effect.
- **Your partner's side.** Both of you then run `alcove exchange` at the agreed time, before the invitation's `expires`. An [offline invitation](#offline-invitation) leaves your partner a configuration and key file to run from. An [online invitation](#online-invitation) waits for you until it expires, or for a shorter `--accept-timeout`, so run `alcove exchange` within that wait; your partner's configuration is saved when you meet it.

### Reviewing an invitation without accepting it

```sh
alcove accept --review-only INVITATION
```

`--review-only` checks the invitation as `accept` does before its prompt and prints its terms as one JSON line on stdout, then stops. It asks nothing, writes no file but a `--log-file` you name, and connects to nothing but a key store a kept configuration names, so it runs with no terminal. It is for a program that shows the terms itself, such as a supervisor of the CLI.

- **What it checks.** That the text holds one invitation link or code, the invitation's checksum, its schema, its expiry, whether it holds [a setting no exchange can use, or a server address, folder, or url with a control, text-direction, or zero-width character](#settings-no-exchange-can-use), and whether its terms describe an exchange that can run. Checks on what you supply -- your input file and your identity -- are not run. [Terms every run refuses](#when-an-acceptance-runs-the-exchange) are not refused here: the line states the reason, and each `linkage_terms.output` setting of a kept configuration to change.
- **Over a kept configuration.** Where a configuration is at `--config-file`, it runs the checks `accept` runs over that configuration and the key at `--key-file` or in its `key_store` ([Taking a new invitation into a kept configuration](#taking-a-new-invitation-into-a-kept-configuration)). The line then also states what accepting would write: whether the secret is replaced or stored for the first time and when it expires, the partner signing fingerprint replaced or written, the records and retain-mode settings written, and the settings the configuration keeps over the invitation's. It also states the configuration's own `allowed_relays`, with each relay the invitation names marked, the relays a WebRTC run uses and which side names each, the columns its `metadata` sends, and its signing settings, which govern every run. Given `--identity-file`, it checks and states that key as the acceptance would take it ([Signing at acceptance](#signing-at-acceptance)); with no configuration there, the flag is not read. It compares the signing key with the name `--identity` gives, or, without that flag, with the configuration's `linkage_terms.identity`, as an acceptance that runs no exchange does. It writes neither file.
- **What it prints.** For an invitation it accepts, the inviting party's terms, its connection endpoint, and its expiry, each string as the invitation states it, and whether the invitation was read from a link made on the demo site. The line is printable ASCII: any other character is written as a JSON `\u` escape. The shared secret is never printed.
- **A refusal.** It exits 64, prints a line naming the reason on stdout, and reports the refusal on stderr as `accept` does. Neither holds any other text of the file, so a file chosen by mistake is not printed.
- **What it refuses.** Any argument besides `INVITATION`, a URL in its place, and `--consent-to-terms` are usage errors (exit 64).

For example:

```json
{"version":2,"status":"refused","reason":"checksumMismatch"}
```

The line's fields, its version, and the refusal reasons: [CLI_STDOUT_LINES.md](spec/CLI_STDOUT_LINES.md#the-invitation-review-line).

## Online invitation

```sh
alcove invite --identity IDENTITY [--accept-timeout=DURATION] [--expires-in DURATION] [--linkage-strategy STRATEGY] [--allow-blank-column COLUMN]... [--turn URL]... [--stun URL]... [--sftp-relay URL] URL INPUT_FILE [OUTPUT_FOLDER]
```

Like the [offline invitation](#offline-invitation), this prints an invitation and instructions to forward over a secure out-of-band channel. The instructions include an `alcove accept` template for the shared server (over WebRTC the partner types no server: [Inviting over WebRTC](#inviting-over-webrtc)); a `file://` folder appears as `file://<YOUR PATH TO THE SHARED FOLDER>`, and a split pair as `--outbound-path=<YOUR PATH TO THE FOLDER YOU WRITE TO> --retain-files file://<YOUR PATH TO THE FOLDER YOU READ FROM>`, with the two folders' names on a line of their own after the command, since the inviter chose those names and the pasted command carries none of them. The template names the invitation by the file the partner saves it in, `"@<INVITATION FILE>"`, which keeps it out of their shell history. The template shows a file name and not the invitation because the invitation encodes the setup shared secret and is printed on stdout, while the template is a diagnostic on stderr or the `--log-file`. The invitation embeds a [credential-free connection endpoint](#invitations) from this connection -- for an `sftp://` server, the host, port, and path, or the `inbound_path`/`outbound_path` pair; for a `file://` folder, its name, as below -- so the acceptor supplies only its own credentials. The command then connects to the server and waits for the partner; over WebRTC it connects first and prints the invitation once the coordination server has answered. With [`--server-provision`](#starting-the-server-on-demand) it starts the server first and prints the invitation once the server is up, so a partner who accepts at once can connect. That wait counts against the invitation's lifetime.

**A `file://` folder is named, never located.** The invitation names the folder by the last part of its path, as the [offline invitation](#offline-invitation) does: `file:///mnt/shares/agency-exchange` is named `agency-exchange`, and the command states the name it used. With `--outbound-path`, it names both folders of the pair the same way. `--folder-name=NAME` gives the folder (on a split pair, the URL's folder) another name, and `--outbound-folder-name=NAME` the `--outbound-path` folder. A folder with no name of its own, the filesystem root, needs `--folder-name`, and a pair whose two folders would get the same name needs the two flags. On an `sftp://`, `ssh://`, or WebRTC invitation both flags are reported ignored, as is `--outbound-folder-name` without `--outbound-path`.

**A partner who accepts in a browser.** On an `sftp://` or `ssh://` invitation, `--sftp-relay=URL` names the SFTP relay a browser partner reaches the server through, as on the [offline invitation](#offline-invitation), and the configuration the command saves keeps it as [`sftp_relay`](EXCHANGE_REFERENCE.md#connectionsftp_relay); on any other it is reported ignored.

### Inviting over WebRTC

An invitation over the [`webrtc` channel](#webrtc-exchanges) names the PeerJS coordination server the two parties meet through. The command takes it in one of two forms:

- **The web app's address**, the one you send a partner who uses the browser:

  ```sh
  alcove invite --identity "Agency A" https://app.example.org/ input.csv
  ```

  The command reads the coordination server the app publishes at `/alcove.json` on the address's origin (the hosted build writes that file from its own setting) and dials that server. The address names only the app: one with a path other than `/` (a pasted `/accept` link, for example), a user, a query, or a fragment is a usage error (exit 64) naming both forms, before the invitation is created.

  An app that publishes no usable `/alcove.json` is refused before the invitation is created: a usage error (exit 64) when the app answers without one, a transport failure (exit 69) when it cannot be reached. The message names the address and the two forms that work instead, the coordination server's own `wss://` URL or `channel: webrtc` in `alcove.yaml`. What the file holds and what the command accepts: [WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#the-published-coordination-server).

  Since a partner invited this way may use the browser, stdout holds the app's accept link, `https://app.example.org/accept#<invitation>`, in place of the bare invitation. Both partners take the whole link: a browser user opens it, and a command-line user saves it in the file the template below names. The output adds one line: some email programs rewrite links, and a file holding the link is not rewritten.
- **The coordination server itself**, as a `ws://` or `wss://` URL such as `wss://peers.example.org/psi`, for a coordination server no web app publishes. Stdout holds the bare invitation; a command-line partner passes it to `alcove accept`, and a browser partner pastes it under "Have an invitation? Paste it here" on the web app's start page.

Either way the invitation holds the resolved host, port, and path as its connection endpoint, and the configuration saved at acceptance holds the same `server` block, so a later [offline invitation](#offline-invitation) from that configuration names the same server.

- **The invitation is printed once the coordination server answers.** A server that does not accept the registration fails the run (exit 69) with no invitation shown.
- **The partner needs no URL, and no second command.** The printed template is `alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> "@<INVITATION FILE>" <INPUT_FILE>`, run while this command waits, after the partner saves the invitation in that file. Accepting writes the connection block (coordination server and `role`) from the endpoint and dials it in the same invocation ([Accepting and running a WebRTC exchange](#accepting-and-running-a-webrtc-exchange)). The invitation holds no `role`: each command stamps its own end, `inviter` here and `acceptor` there.
- **The URL names the location and nothing else.** A `ws://`/`wss://` URL holding a user, password, query, or fragment, a host or path that could move the signaling socket elsewhere (an `@`, `?`, `#`, `\`, or space, however written), or a port that is not dialable is a usage error (exit 64) before the invitation is created. For a coordination server that needs an API key, author `channel: webrtc` with `server.key` in `alcove.yaml` and use [`alcove exchange`](#webrtc-exchanges).
- **The endpoint always names the path.** A bare-host URL such as `wss://peers.example.org` invites on the root path, and the invitation states it, so the partner's client does not fall back to a different default.
- **A plaintext (`ws://`) coordination server cannot be conveyed.** An endpoint has no `secure` field, so a partner seeded from one dials `wss://`. The command warns, naming the `secure: false` the partner adds by hand, and proceeds.
- **`--turn URL` and `--stun URL` name this party's relay.** Each takes a url in the grammar of [`connection.turn`](EXCHANGE_REFERENCE.md#connectionturn)'s `url` and [`connection.stun`](EXCHANGE_REFERENCE.md#connectionstun). To name several, separate them with commas, as in `--stun stun:a.example.org:3478,b.example.org`, where a url that names no scheme takes the first url's, or repeat the flag; each url is saved as its own entry. The invitation names them for a partner with no relay of its own ([`invitation_relay`](EXCHANGE_REFERENCE.md#connectioninvitation_relay)), and the configuration saved at acceptance holds them as url-only `turn` entries and a `stun` list, so each run derives the TURN credential from the shared secret ([TURN](#turn)). A url holding a user, or a query parameter other than `transport`, is a usage error (exit 64) naming which url of which flag, never its text. A `--stun` list replaces the built-in default STUN server. On an `sftp://`, `ssh://`, or `file://` URL, and on an offline invitation, both flags are reported ignored.
- **The file-sync flags do not apply.** `--retain-files`, `--lockless-rendezvous`, `--polling-frequency`, `--connection-per-poll`, `--peer-id`, `--timestamp-in-filename`, `--ignore-files-older-than`, and `--write-without-renaming` are reported ignored, and `--outbound-path` is a usage error.
- **No `--server-*` flag applies except `--server-provision`** ([Starting the server on demand](#starting-the-server-on-demand)). The others, credentials included, are reported ignored and nothing typed at them is sent, saved, or put in the invitation. A coordination server that needs a key takes it from `server.key` in `alcove.yaml`; `server.username` is accepted by the schema and unused on this channel.

The command waits for the partner until the invitation expires, by default one hour after it is created. The command creates it once any server it [starts](#starting-the-server-on-demand) is up. Two options change that, each a duration:

- **`--accept-timeout` alone** sets both the wait and the expiry the partner is shown.
- **`--expires-in` alone** sets both too, up to `365d`. The wait itself is at most about 24 days, the longest a timer can hold: under a later expiry the command states both times, and the invitation can be accepted only while it waits.
- **Both together** each hold as given: the partner is shown the `--expires-in` expiry, but can accept only during the `--accept-timeout` wait, so the command states both. An `--accept-timeout` longer than `--expires-in` draws a notice that the wait ends when the invitation expires.

A partner who does not arrive in that time ends the command with exit 69, and the message says whether the invitation had expired.

Once the partner has accepted, its silence is bounded by [`inactivity_timeout_ms`](EXCHANGE_REFERENCE.md#shared-options) (one hour by default, and longer during matching on a large `sftp` or `filedrop` exchange), which `--inactivity-timeout` sets for this run and records in the saved configuration for the runs that follow.

The wait for the partner is not saved, so a later `alcove exchange` waits for its partner on its channel's default: the one-hour [`peer_timeout_ms`](EXCHANGE_REFERENCE.md#shared-options) on `sftp` and `filedrop`, and the transport's ten minutes on `webrtc`. `--peer-timeout` sets that later wait instead: it does not bound this invitation's wait, which the command reports, and it is recorded as `connection.options.peer_timeout_ms`. Once the configuration is written, the command reports which of the two it holds.

`--linkage-strategy STRATEGY` works as in the [offline invitation](#offline-invitation).

The command exits when the invitation expires, when the connection times out, when the user cancels, or when a shorter `--accept-timeout` is reached. The invitation can then no longer be accepted, since the inviter has stopped waiting, but the secret is not destroyed, so treat a leaked invitation as a compromise ([Compromise response](SECURITY_DESIGN.md#compromise-response)).

On acceptance the two parties run the key exchange, and a fresh shared secret is generated and exchanged. The exchange then runs inside the application-layer encryption on every channel ([CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md#which-channels-request-it)). Both sides save the key file at the terms exchange that follows the handshake, once the terms are agreed on, and the configuration once that terms exchange and the checks on the agreed terms have passed, before the data exchange, so a later failure is retried with `alcove exchange` without re-inviting ([Recurring exchange](#recurring-exchange)). The result is written in `OUTPUT_FOLDER`, or to `stdout` ([The result file](#the-result-file)).

A run that stops between those two saves, including one that one of those checks refuses, states the step for what it left, as does a run whose configuration step failed. It does so on a failure or an interrupt, beneath the error or when it is interrupted:

- **No configuration on disk.** Delete the key file, then start again from a new invitation: `alcove invite` and `alcove accept` refuse an existing key file. With the key in a Vault secret, change `--vault-path` to a secret that holds no key and that your Vault policy covers, or have the secret's current version deleted in Vault. Where the policy covers only this secret, the accepting side needs neither: run `alcove accept` on a new invitation with `--no-run` and without the Vault flags, set [`key_store`](EXCHANGE_REFERENCE.md#key-store) with `alcove config set`, run the same `alcove accept` again, delete the `.alcove.key` that is left, then run `alcove exchange`, while your partner's command still waits if they invited online ([Accepting without running](#accepting-without-running)).
- **A file appeared at the configuration path** after the command's first check, so the run did not overwrite it. Move that file elsewhere, then recreate the configuration at that path to match your connection and linkage settings and run `alcove exchange`. Where the failure says that you and your partner now hold different secrets, do not run `alcove exchange`: delete the key file, or take the same step for a Vault secret as above, and move that file elsewhere before you start again. Once the exchange has completed, the step is the one below.
- **A configuration `alcove accept` kept** ([Existing files](#existing-files)). Run `alcove exchange` again. The kept configuration may still record the `deduplicate` an earlier invitation declared, so if your partner's differs, that exchange stops at the terms exchange before the secret changes and prints an `alcove terms apply` command that takes the new value on ([Recurring exchange](#recurring-exchange)); run it, then `alcove exchange` again. If it fails to authenticate or never meets your partner, ask your partner for a new invitation and accept it with `alcove accept`, which [takes it into the kept configuration and key file](#taking-a-new-invitation-into-a-kept-configuration).

Once the exchange has completed, a run that then fails (exit 73, or a result that cannot be built from your partner's payload) or is interrupted never says to retry it, to delete the key file, or to start again. With no configuration on disk, keep the key file, do not re-invite, and recreate the configuration to match your connection and linkage settings before you run `alcove exchange` again. With a configuration written or kept, a later run uses `alcove exchange`. With a file that appeared at the configuration path, keep the key file, do not re-invite, move that file elsewhere, and recreate the configuration at that path to match your connection and linkage settings before you run `alcove exchange` again; the summary of a run that completes says the same. A result that cannot be built from your partner's payload (exit 76) also says that your partner's data could not be used, so there is no result, and to contact your partner before running again, since a new run sends your records again.

A failure that states its own next step keeps it, and the line beneath it adds only the key file's part. A run that stops before it saves its key file, while its partner may have saved the next secret, has no key file to retry with, kept configuration or not, and states the step to start again from a new invitation. It says that the partner may have saved the next secret beneath a failure that states its own step too, except where this side's own key save failed, whose message says it.

Two of those checks run on one side only: the acceptor's check of its partner's `deduplicate` against the invitation, and the question about a partner's first payload columns, on the side that receives them. So a run that wrote or kept its configuration and then ends because its partner stopped the exchange cannot tell whether its partner has a configuration, and it states both steps. If your partner's run says to start again from a new invitation, the inviter deletes its key file (or, with the key in a Vault secret, sets `key_store.path` to a secret that holds no key and that its Vault policy covers, or has the current version deleted in Vault) and runs `alcove invite` without a URL, which makes a new invitation from the configuration it saved ([Offline invitation](#offline-invitation)), and the acceptor accepts that invitation with `alcove accept`, which keeps its configuration and replaces the secret in its key file ([Taking a new invitation into a kept configuration](#taking-a-new-invitation-into-a-kept-configuration)). Otherwise, retry with `alcove exchange`.

The online path does not read terms from an existing configuration. A configuration file at the configuration path, or a key file at the key path, is a conflict, and the command aborts before any token is created or connection opened; move or remove it, or pass `--config-file` or `--key-file`. The linkage keys, metadata, and cleaning are inferred from the input file, and that configuration is saved only if the partner accepts. An input whose columns support no linkage key (none of the field types the built-in rules match on, such as name, date of birth, or SSN) stops the command (exit 64) before the token is created.

## Online acceptance

```sh
alcove accept [--identity IDENTITY] [--identity-file PATH] [--include-matching-key] [--allow-blank-column COLUMN]... [--sweep-exchange-files [--force-retain-sweep]] URL INVITATION INPUT_FILE [OUTPUT_FOLDER]
```

This works like [offline acceptance](#offline-acceptance), but it connects and runs the exchange, under the same rule: it has an `INPUT_FILE` and its connection is your URL. It shows the same terms outline, and the question states that accepting runs the exchange now.

- **`--consent-to-terms`** skips the confirmation as in offline acceptance, and lets `INPUT_FILE` be `-`. It does not affect [SFTP host-key trust](#sftp-host-key-trust), which has its own non-interactive setup.
- **The satisfiability check.** The input must satisfy every key the invitation's terms declare, checked before any connection ([Checking your input against the terms](#checking-your-input-against-the-terms)).
- **Saving once the terms are agreed on.** The new keys are saved on both sides at the terms exchange that follows the handshake, and the configuration once that terms exchange and the checks on the agreed terms have passed, before the data exchange, so a later failure is retried with `alcove exchange` without re-inviting.
- **Stopping instead.** Under [`--no-run`](#accepting-without-running), when a column type only you can set is missing, or when the configuration does not send a column the invitation requests or does not sign where your partner does ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)), it writes the configuration, with the connection your URL and flags build, and a key file holding the invitation's secret, then stops without connecting. The question then asks to write the configuration, and no host key is pinned until the first `alcove exchange`.
- **A kept configuration that signs** signs the run with the signing key file it names, or your signing key where it names none, checked before anything is written ([Signing at acceptance](#signing-at-acceptance)).
- **A kept configuration's own settings** apply to the run as they do to `alcove exchange`:
  - [`connection.options`](EXCHANGE_REFERENCE.md#shared-options), where your URL is on the configuration's channel. A flag overrides the file for this run.
  - `connection.server.host_key_fingerprint`, `connection.server.provision` (a block with [`mode: create`](EXCHANGE_REFERENCE.md#configurations-with-mode-create) calls nothing), and `connection.provider_options`, where no key is stored beside the configuration yet and your URL and flags name the configuration's SFTP server, the same host and port ([SFTP host-key trust](#sftp-host-key-trust), [Starting the server on demand](#starting-the-server-on-demand)). `--server-host-key-fingerprint` and `--server-provision` override the file for this run. Where the file pins a host key and the flag gives another, the command says so, and that the file is unchanged and later runs check its key, and prints the `alcove config set` command that puts the flag's key in the file.
  - [`include_own_columns`](EXCHANGE_REFERENCE.md#include_own_columns), [`include_matching_key`](EXCHANGE_REFERENCE.md#include_matching_key), and [`retention_disposition`](EXCHANGE_REFERENCE.md#retention_disposition). `--include-matching-key` and `--no-include-matching-key` override the file for this run.
  - [`linkage_terms.deduplicate`](EXCHANGE_REFERENCE.md#linkage_termsdeduplicate). `--deduplicate` does not override it.
  - [`authentication.token_max_age_days`](EXCHANGE_REFERENCE.md#authenticationtoken_max_age_days), which sets when the key this run saves expires.
- **A kept configuration's connection settings a first acceptance does not use.** Where no key is stored beside the configuration yet, your URL and flags give these instead, and a later `alcove exchange` uses the file's. With a key stored, the run [uses the configuration's own connection block](#taking-a-new-invitation-into-a-kept-configuration).
  - The sign-in settings: `username`, `password`, `private_key`, `private_key_passphrase`, and `keyboard_interactive` under `connection.server`.
  - The server and folders: `host`, `port`, `path`, `inbound_path`, and `outbound_path`, under `connection.server` or, for a shared folder, `connection`.
  - Where your URL names another port: `host_key_fingerprint`, `provision`, and `provider_options` too.
  - Where your URL is on another channel: the whole `connection` block.

  No run, `alcove exchange` included, uses `connection.sftp_relay`; `alcove invite` does.

**Whose folders the run uses.** Your URL names the folder. When the invitation's endpoint names a split inbound/outbound directory pair and you pass no `--outbound-path`, the pair replaces the path in your URL only where your URL names the place the pair is in. The pair then gives the mirrored roles -- where the inviter writes, you read -- and the terms display names both directories. The host, port, and credentials still come from your own URL and flags, never from the endpoint.

- **An `sftp://` URL naming the invitation's server**, the same host and port, takes the pair of an `sftp` invitation. The two are folders on that server and are not checked.
- **A `file://` URL** takes the pair of a shared-folder invitation only where both are absolute paths inside the folder your URL names, and, off Windows, neither holds a `..`. A pair of folder names, as `alcove invite` names them, is not taken, and neither is an `sftp` invitation's pair of server paths.
- **Anywhere else** -- an `sftp://` URL naming another server, a pair of the other channel, or one that a `file://` URL does not take under the rule above -- the acceptance is refused (exit 64) before anything is written, since one folder for both directions cannot meet a partner who reads from one folder and writes to another. The message names the folder the invitation has you read from and the one it has you write to, as the invitation writes them, and gives the arguments that set separate folders: your URL naming your path to the first, and `--retain-files --outbound-path=<YOUR PATH TO THE SECOND>`.
- **Your own folders.** An explicit `--outbound-path` overrides the endpoint's pair: the URL's path is your inbound, the flag your outbound, with `--retain-files`, as in `alcove accept --outbound-path=/data/to-partner --retain-files file:///data/from-partner INVITATION INPUT_FILE`. Against an invitation naming one folder, `--outbound-path` is refused (exit 64) unless the invitation states that its exchange files are kept: your pair runs only in retain mode, and a first run whose two sides' retain modes differ stops at its start.
- **Your URL's folder for both.** `--keep-url-folder` uses the folder your URL names for both directions wherever the invitation names a pair, in the retain mode the pair requires, and one information line says so, naming both of the invitation's folders and the arguments that set separate folders. It does nothing on a non-split invitation, whose connection is the URL's anyway. With `--outbound-path` it is a usage error (exit 64), and on an offline acceptance it is reported ignored.
- **A pair taken on a `file://` URL** is checked before the terms are shown:
  - An acceptance that runs the exchange stops before anything is written or sent when either folder is missing or names something other than a folder: exit 64 when either names something other than a folder, else 66. The message names both folders and the steps: run again with your own folders, or, where a folder is missing, mount the shared folder at that path and run again.
  - Under `--no-run`, which contacts nothing, the same message is a warning and the acceptance goes on, with steps for before `alcove exchange` in place of running the accept again: mount the shared folder at the path the message names, or edit the configuration's connection block to name your own folders. A path that names something other than a folder gets only the edit. `alcove exchange` checks the folders when it runs.
  - A folder written as a network path, starting with `//` or `\\`, or one whose check outlasts the connect deadline (`--connection-timeout`), is checked when the run starts, after you have agreed to the terms, with the run's own message.
- **A non-split invitation** leaves the connection as the URL builds it, so a single `filedrop` folder is the one your URL names.

If `--config-file` is not used and a configuration file already exists at the default path, its linkage terms are compared as in [Existing files](#existing-files), and its connection block against the connection target -- the URL, any `--server-*` or `--outbound-path` override, and any directories adopted from the endpoint. An acceptance that [takes the invitation into the configuration and its key](#taking-a-new-invitation-into-a-kept-configuration) compares the URL alone, since its flags apply to the run on the saved connection:

- **A different rendezvous location** -- host or path -- fails acceptance without notifying the inviter, showing which values differ. Delete the file or pass `--config-file`, then retry with the same URL and invitation. On Windows, folder paths that differ only in letter case are the same location.
- **A different way of reaching the same drop** -- channel (for example a `file://` configuration accepted against an `sftp://` URL), port, or credentials -- is used for this exchange, with a notice that the saved connection settings are unchanged. Where the channel or port differs, a saved host-key pin is for another server and is not used ([SFTP host-key trust](#sftp-host-key-trust)). An acceptance that takes the invitation reports the same differences but runs on the saved connection instead, with its connection flags applied for that run.
- **A field absent from the URL**, with no override, is never a conflict.

A pre-existing key file with no configuration beside it is refused as in [Existing files](#existing-files), before any connection is opened. Beside a kept configuration, and over a kept configuration whose `key_store` secret holds a key, the acceptance [takes the invitation into them](#taking-a-new-invitation-into-a-kept-configuration), then runs the exchange from the two. Where it stops instead, for `--no-run`, a requested column the configuration does not send, or a partner that signs where it does not, it takes the invitation and stops. Over a kept configuration whose `key_store` secret holds no key yet, the run saves its key there, and an acceptance that stops for any of those three saves the invitation's secret there and writes no key file.

## Showing a configuration's settings

```sh
alcove config show [--config-file FILE] [--json]
```

`alcove config show` prints each setting of an `alcove.yaml`, with its value and where the value comes from. It reads the file as `alcove exchange` reads it, except for a server that has no address yet (below), but reads no key file and no `@path` reference, and writes nothing, so it runs where the credentials are not present. For example, the start and end of the listing for the file `alcove init` writes:

```text
Settings in config file ./alcove.yaml:
  format_version: 1
  connection.channel: "sftp"
  connection.server.host: "REPLACE_WITH_SFTP_HOST"
    Problem: This is still a REPLACE_WITH_... placeholder. Replace it with this exchange's value.
  connection.server.port: 22
  ...
  linkage_terms.linkage_keys[40].condition.missing_field: "date_of_birth"
  connection.server.password: absent
  connection.server.private_key: absent
  connection.server.private_key_passphrase: absent
  connection.options.peer_id: (not set)
  ...
```

- **Each setting** is on a line of its own as `key: value`, the key spelled as in the file, with `[N]` for the entry at index `N` of a list. A name that holds a colon is cut after its first one, since what follows can be a credential typed with no space after the colon, so two names cut to the same text are both listed under it. The value is the one a run uses, the configuration as parsed, so `csv_delimiter: tab` shows the tab as `"\t"`. Text, a list, and a block are shown as JSON.
- **Where the value comes from** follows the value where it is not the file's own: `(default)` where the file does not state it and the configuration supplies a value, and `(recorded from your partner's invitation)` for the settings an acceptance records from it, `expected_partner_deduplicate` and the relay under `connection.invitation_relay`. A setting the file does not state and the configuration supplies no value for is shown as `(not set)`; a run may still apply a default of its own, which [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md) states.
- **A credential** is shown as `present (value not shown)` or `absent`, never its value: the server's password, private key and passphrase, the `server.provision` credentials, a WebRTC coordination server's `server.key`, a TURN credential or API token, the connection's `provider_options`, and the shared secret.
- **A problem** is printed under its setting as a `Problem:` line saying what is wrong and what to do: a `REPLACE_WITH_...` placeholder, a credential of the SFTP server's sign-in, or of its `provision` call, written as typed rather than as an `@path` reference, the shared secret or its expiry written in the file where a run reads them from the key file or the key store, and a setting a run with the file's other settings does not read.
- **Where the file is missing**, cannot be read, or is not a valid configuration, the command exits 64 and its message names the file and the cause, as for `alcove exchange`. Nothing is printed on stdout.

To change a setting, use [`alcove config set`](#changing-your-own-settings) or edit the file.

### Output for a program

With `--json`, stdout holds one JSON line in place of the listing, for a program that runs the command, such as the [console](CONSOLE.md). It lists each setting with its key, its source (`file`, `default`, or `invitation`), its value or, for a credential, `present` or `absent`, and its problems. For example:

```json
{"version":1,"settings":[{"key":"connection.channel","source":"file","value":"sftp"},{"key":"connection.server.host","source":"file","value":"REPLACE_WITH_SFTP_HOST","problems":["placeholder"]},{"key":"connection.server.password","source":"default","secret":"absent"}]}
```

The line's fields and its version: [CLI_STDOUT_LINES.md](spec/CLI_STDOUT_LINES.md#the-configuration-settings-line).

## Checking a configuration before a run

```sh
alcove check [--config-file FILE] [--key-file FILE] [--relay] [--json]
```

`alcove check` checks, without running an exchange, that a run of an `alcove.yaml` can use the files and folders it names on this machine, as the process running it sees them: inside the container when it runs there. It checks:

- **The shared folder** of a `filedrop` connection, or its inbound and outbound folders: each is there, is a folder, and can be read and written. On Windows, write access to a folder is not checked, since only writing would show it, and every report says so.
- **Each file a setting names** that a run reads: each `@path` reference, such as `connection.server.private_key: "@./id_ed25519"`, the signing key file where `signing.mode` is `certificate`, and the Vault service account token (the pod's default file, `/var/run/secrets/kubernetes.io/serviceaccount/token`, where the `key_store` block writes none). Each is there, is a file, and can be read. A relative path is resolved against the folder holding the configuration, as a run resolves it.
- **The signing key**, where `signing.mode` is `certificate`: it loads as a run loads it before it connects, from `signing.identity_file` or, where that is not set, from the [default location](#where-the-signing-key-lives). A file that is there and does not load is reported with why: it is not a signing key file, a newer or an older version of Alcove wrote it, its ML-DSA-87 key cannot sign on this system, or its certificate is bound to a name other than `linkage_terms.identity`.
- **The key file**, at `--key-file` or `.alcove.key` beside the configuration, or the `alcove.key` there where there is no `.alcove.key`, where the configuration sets no `key_store`: it is there, is a file, and can be read, and it is read as a run reads it, so a file that does not hold a key, or holds a shared secret that has expired, is reported. A key that expires soon is not reported. A key a run uses is also checked for where a run saves it back: a key file that is a mount point of its own, as one mounted into a container alone is, and, except on Windows, a folder holding it that this process cannot write in are reported. A problem with the key file is reported at `key_store`, which the configuration does not set.
- **What a run refuses in the configuration itself**: a `webrtc` connection with no `connection.role`, a setting whose value no run can use, such as an SFTP `host` written as a url or a misspelled cleaning step ([the list](spec/EXCHANGE_FILE.md#settings-no-run-can-use)), and terms every run refuses, because the legal agreement has expired or neither party expects a result.
- **The relays, with `--relay`**: each relay a WebRTC run uses is asked as [`alcove relay check`](#checking-the-relay-of-a-webrtc-exchange) asks it, and one that does not answer, or refuses what a run presents, is reported with the setting that names it. It reads the key file, at `--key-file` or beside the configuration, or the `key_store`, as a run reads it, signing in to Vault for a `key_store` after a line on stderr naming Vault. Then, before it contacts them, it names on stderr the provider it asks for a TURN credential, the relays, and the registrar. A configuration that is not WebRTC has no relay: nothing is contacted, and a line on stderr says so. Where the key file has a problem, it is reported and no relay is asked, and the same holds for a setting no run can use. A WebRTC configuration `alcove relay check` refuses is reported beside the problems already found, at `connection`, with the reason; where nothing else is wrong, it is refused here too, exit 64. A refusal the configuration alone decides comes before the sign-in to Vault. A WebSocket relay listed with no `connection.role` is the exception: the missing role is already reported, so no relay is asked and a line on stderr says so.

Without `--relay` it contacts no host, reads no credential file's contents, and writes nothing; the signing key file, the key file, and a note beside the key file are the files it reads. A credential file is opened, to check that it can be read, and closed. For example, in the container, for a configuration whose shared folder is not mounted and whose signing key file is missing:

```text
Checked config file alcove.yaml: 2 problems found.
  connection.path: There is no folder at /mnt/exchange.
    To fix, mount the folder at /mnt/exchange, or mount it at /rendezvous and set connection.path to /rendezvous in the config file.
  signing.identity_file: There is no file at /work/identity.json.
    To fix, set signing.identity_file in the config file.
    If you have no signing key yet, run alcove signing fingerprint --config-file=alcove.yaml
```

With `--relay`, for a WebRTC configuration whose own TURN relay nothing on this host reaches and whose WebSocket relay answers:

```text
Checked config file alcove.yaml: 1 problem found.
  connection.turn[0]: Nothing on this host reached the relay at turn:relay.example.org:3478?transport=tcp.
    To fix, give this host outbound access to relay.example.org on TCP port 3478: have that port opened in this network's firewall or proxy, or run from a network that allows it. If this host already has that access, check that the url names the relay's address and port.
The relay at wss://relay.example.org/relay answered.
For more on each relay, run alcove relay check.
Signed receipts are off. With them on, your signing key, a private key, signs a receipt of each exchange. They are optional, but a partner who signs refuses a run that does not. To turn them on, and make your signing key if you have none, run alcove config set signing.mode=certificate
```

The report names each relay that answered and took what a run presents. It ends by naming each `common_id` column of the `metadata` block, with `role: linkage`, that no linkage key reads, and says to add a key in `linkage_terms.linkage_keys` to match on it, and then, where your partner has already accepted the terms, to run `alcove terms update` ([Changing the terms](#changing-the-terms-of-an-established-partnership)). That is not a problem and does not change the exit code. Neither is a note an earlier run left beside the key file, which the report names with the time that run was about to send your data ([Exits 134 and 137](#exits-134-and-137-the-run-was-killed)). Nor is [a setting a run does not use](spec/EXCHANGE_FILE.md#settings-a-run-does-not-use), which the report names in the words the run warns with. The `--json` line holds the problems and the last two of these.

- **Each problem** names the setting, what is wrong at the path or relay checked, and what to do: change the setting, mount the folder, give the user the process runs as permission to read the file or to read and write in the folder, give the account that runs the exchange its own sign-in to a Windows share, run a command, ask your partner, run a newer version of Alcove, open outbound access to a host and port, make a new shared secret with your partner through an invitation, correct this device's clock, run the check again later, check the network path to a relay, ask a relay's operator, or trust the certificate authority of a network that intercepts TLS. A missing file whose folder is not there either is remedied by mounting that folder. In the container image, a shared folder missing from a path outside the [fixed mount points](CONSOLE.md#running-the-container) is remedied by mounting it at that path, or at `/rendezvous` (`/rendezvous-out` for the outbound folder of a pair) with the setting changed to match. A key file that holds an expired shared secret is remedied by a new invitation: one of you runs `alcove invite` and the other `alcove accept` with that invitation. So is one that is not a file or does not hold a key, where your key file is not elsewhere; where it is, name it with `--key-file`. One missing from a folder that is there is remedied the same way, with a third choice: where your partner sent you an invitation, `alcove exchange --invitation` with it saves the key. A key file a newer version of Alcove wrote is remedied by running that version. A key file that is a mount point of its own is remedied by mounting the folder that holds it instead and naming the file inside it with `--key-file`. A folder holding the key file that this process cannot write in is remedied by giving the user the process runs as permission to write in it, or, where the system did not refuse access, by mounting it writable, for example without `:ro`. A signing key missing from its default location is remedied by `alcove signing fingerprint`, which makes one; one in a format this version cannot use, or whose key cannot sign here, by that command with `--force` and `--identity` followed by the value of `linkage_terms.identity`, which replaces it with a new fingerprint your partner must trust again; one a newer version of Alcove wrote, by running that version. Where `linkage_terms.identity` states no name, the replacing command has `--force` alone and keeps the name the old file states; where the file states none either, or nothing is at the default location, the remedy says in words to run the command with `--identity` followed by your name, organization, and contact. A line under each remedy that replaces the key says that `--force` makes a new key, and that partners who saved the old fingerprint must trust the new one. A missing `connection.role` is remedied by setting it to `inviter` or `acceptor`. Terms every run refuses are remedied by agreeing a correction with your partner, which one of you makes and sends with `alcove terms update` and the other applies with `alcove terms apply`; where the report also calls for a new invitation, set the exchange up from that instead. A problem at a relay is remedied by the step `alcove relay check` names for the same answer: most often opening outbound access to the relay, enrolling the exchange's relay key with [`alcove relay enroll`](#registering-the-relay-key-at-your-relay), after setting `connection.relay_registrar` where the configuration names none, or, at a relay your partner's invitation names, asking your partner. Which remedy each answer gets is in the [remedies table](spec/CLI_STDOUT_LINES.md#remedies).
- **A failed enrollment comes first.** With `--relay`, where a run enrolls at the registrar your partner's invitation names and the enrollment fails, the problem is reported before the relays, at `connection.invitation_relay.registrar`: one this host made no connection to is remedied by opening outbound access to the registrar's host and port, any other by asking your partner.
- **The exit code** is 0 where there is no problem and 78 where there is one ([Exit codes](#exit-codes)).
- **Where the file is missing**, cannot be read, or is not a valid configuration, the command exits 64 and its message names the file and the cause, as for `alcove exchange`. So does a file path written in a form this system cannot open, such as a Windows drive path in a container.

The report also says whether [signed receipts](#turning-on-signed-receipts) are on and where the signing key is. This is no problem, does not change the exit code, and is not in the `--json` line:

- **Where `signing.mode` is `certificate` and the key loads**, it names the signing key file and how that place was chosen: `named by signing.identity_file`, `in your signing folder`, or `beside your configuration` ([Where the signing key lives](#where-the-signing-key-lives)).
- **Where the key is missing or does not load**, the problem says so in place of that line. For a key missing from the path `signing.identity_file` names, the report also gives the `alcove signing fingerprint` command that makes one there, for an operator who has no signing key yet.
- **Where the configuration does not sign**, it says that signed receipts are off, that with them on your signing key, a private key, signs a receipt of each exchange, and that they are optional, but a partner who signs refuses a run that does not. Where a file is already where a signing run would look for the key, it says that you already have a signing key file, and names it; the report does not check that the file loads. The line ends with the `alcove config set signing.mode=certificate` command, which turns signed receipts on and makes your signing key if you have none.

`alcove relay check` prints more about each relay -- what each answer means, the enrollment at the registrar, and the TURN urls a run does not contact; to check a network folder's mount in depth, use [`alcove doctor`](#checking-a-network-shared-folder).

### Output for a program

With `--json`, stdout holds one JSON line in place of the report, with the same exit code. Each problem has its setting, its cause, and its remedy, each a `kind` with the values that kind names. For example:

```json
{"version":1,"problems":[{"setting":"connection.path","cause":{"kind":"folderMissing","path":"/mnt/exchange"},"remedy":{"kind":"mountFolder","folder":"/mnt/exchange"}}]}
```

The line's fields, each cause and remedy, and its version: [CLI_STDOUT_LINES.md](spec/CLI_STDOUT_LINES.md#the-configuration-check-line).

## Changing your own settings

```sh
alcove config set [--config-file FILE] NAME=VALUE [NAME=VALUE ...] [--unset NAME ...]
```

`alcove config set` changes settings in an existing `alcove.yaml`, in place, for every run after. For example, to check the shared folder every 30 seconds and keep a retention note:

```sh
alcove config set connection.options.poll_interval_ms=30000 \
  retention_disposition="Records office, kept 7 years"
```

- **`NAME`** is the setting as `alcove.yaml` holds it, with a dot between levels. [`alcove config show`](#showing-a-configurations-settings) prints the names, and [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md) describes each setting. A value for a setting the file's channel does not take is refused. Where the same command sets `connection.channel`, the new channel is the one checked. A value [no run can use](spec/EXCHANGE_FILE.md#settings-no-run-can-use) is refused. One the file already holds in another setting does not stop the change, which warns of it, so several can be corrected one at a time. A `standardization` step or output, or an entry of `connection.turn`, is corrected by hand. `--unset` removes a setting on any channel.
- **`VALUE`** is what the file would hold, so a wait is in milliseconds and a yes-or-no setting is `true` or `false`.
- **A list** is given whole, in brackets and quoted for the shell: `"connection.allowed_relays=[relay.example.org, relay.example.org:443]"`. `[]` writes an empty list.
- **A credential** is given as the file that holds it, `connection.server.password=@sftp-password`, and one given as itself is refused.
- **`--unset NAME`** removes a setting, or a whole block such as `key_store`, so its default applies. Removals are made before the values are set, so one command can replace a block. A setting this command does not change, such as `connection.server.known_hosts`, is refused with where to edit it, whether or not the file states it.

Five settings do more than write a value:

- **`signing.mode=certificate`** turns signed receipts on, and makes your signing key first if there is none ([Turning on signed receipts](#turning-on-signed-receipts)).
- **`connection.options.retain_files=true`** also sets `lockless_rendezvous: true` and `timestamp_in_filename: true`, which it needs, unless the same command states them.
- **`signing.identity_file`** in place of one the file already names must hold a signing key that loads. The command warns, naming both fingerprints, where the new key is not the old one: a partner who pinned the old one refuses your signed exchanges until they check the new fingerprint with you and trust it, or accept a new invitation from you. It also warns where the key was made for another name than `linkage_terms.identity`. Removing the setting goes back to the [default location](#where-the-signing-key-lives), with the same warning where the key there is another one.
- **`signing.partner_fingerprint`** is the signing key you accept from your partner. Check the new fingerprint with them before you set it ([Pinning the partner's certificate](#pinning-the-partners-certificate)).
- **The [`key_store`](EXCHANGE_REFERENCE.md#key-store) block** says where the shared secret is kept, and setting it moves no key: use [`alcove config move-key`](#moving-a-key-file-into-vault). Where the change points the block at another secret, or removes it, the command warns that the shared secret is still in the old one.

### Turning on signed receipts

`alcove config set signing.mode=certificate` is the one step that turns signed receipts on:

- **The key.** Where there is no signing key at the place the configuration resolves to ([Where the signing key lives](#where-the-signing-key-lives)), the command makes one there, readable by your account alone, as [`alcove signing fingerprint`](#signing-key-fingerprint) does. It makes one also where the file already states `signing.mode: certificate` and the key is missing.
- **A key already there** is the one that signs. The command never replaces it, and warns where it was made for another name than `linkage_terms.identity`. Where the configuration states no `linkage_terms.identity`, it warns that a run is refused unless you pass `--identity`.
- **What it prints**, on stderr: where the key is, its fingerprint, and a reminder to send your partner the fingerprint, so they can check it. Where it makes the key beside the configuration of a `filedrop` exchange, a line also names that folder, so you can check that it is not the one you share ([Where the signing key lives](#where-the-signing-key-lives)).
- **What it refuses** (exit 64), leaving `alcove.yaml` unchanged: a file at that place that cannot be read as a signing key; where a key has to be made, a configuration with no `linkage_terms.identity`, the name the key is made for; and a place `alcove signing fingerprint` refuses to write a key to, such as a shared folder in the image with nothing mounted at `/run/signing`.

The key is made once every other setting in the command has passed its checks, and before `alcove.yaml` is written. If that write fails, the command says where the key is, and the next try uses it.

### What it refuses

Each of these is refused (exit 64), and nothing is written:

- **The terms**: anything under `linkage_terms`, `metadata`, or `standardization`, and `expected_partner_deduplicate`. Edit them in `alcove.yaml`, then run `alcove terms update` ([Changing the terms](#changing-the-terms-of-an-established-partnership)).
- **The shared secret** and its expiry, which are kept in the key file or the `key_store` secret, and the `authentication` block named whole. `authentication.token_max_age_days` can be set and removed.
- **`connection.server.key`**, the coordination server's key, and **the relay lists**, `connection.turn` and the `stun` and `turn` lists of `connection.invitation_relay`, which can only be removed whole. Edit them in `alcove.yaml`.
- **`connection.server.provision.mode=create`**, a mode [whose endpoint nothing calls](EXCHANGE_REFERENCE.md#configurations-with-mode-create).
- **A misspelled name**, and a value the file would not load with. The refusal of a name repeats only the part of it that is a setting, such as `connection.server`.
- **A setting given twice** as `NAME=VALUE`.

### How it writes

- The command reads no key file and resolves no `@path` reference, so it runs where the credentials are not present.
- It refuses a file that does not load as `alcove exchange` loads it, such as one with an unknown key or a value of the wrong type, even where the change would correct that: correct it in the file. It loads the edited file again before writing it. If one setting is refused, none is written.
- It edits the file in place as the other commands do ([Configuration](#configuration)): every line it does not change keeps its bytes and comments, and the file keeps its permissions.
- Where the file already states every value given, `alcove.yaml` is not changed.
- A shared secret or an expiry under `authentication`, which [no run uses](spec/EXCHANGE_FILE.md#settings-a-run-does-not-use), stays in the file. The command warns of it and does not show the value.
- Where `alcove.yaml` is a link, the command writes the file the link names, and the link stays in place.
- It lists each setting it changed on stderr, or in the `--log-file`, with the value before and after. A credential, and a block that can hold one, is listed with no value. Nothing goes to stdout.

### Moving a key file into Vault

```sh
alcove config move-key [--config-file FILE] [--key-file FILE]
```

`alcove config move-key` moves an exchange's key file into the Vault or OpenBao secret its configuration's [`key_store`](EXCHANGE_REFERENCE.md#key-store) block names, for an exchange that already runs from a key file. Name the secret first, then move the key, while no run of the exchange is in progress, in the pod a run uses and as its service account ([Keeping the key in Vault](RUNNING_THE_CONTAINER.md#keeping-the-key-in-vault)):

```sh
alcove config set key_store.backend=vault \
  key_store.address=https://vault.example.org:8200 \
  key_store.path=alcove/agency-b \
  key_store.auth.method=kubernetes key_store.auth.role=alcove-agency-b
alcove config move-key
```

- It removes the key file only once the secret holds the same contents; the order of its steps is in [Vault key store](spec/CREDENTIAL_STORAGE.md#vault-key-store).
- A secret already holding the same contents is not written again, and the key file is removed.
- Where the key file path is a symbolic link, it removes the file the link names, then the link. Where that file has another hard link, it warns that the other name still holds the shared secret; remove the other name yourself.
- Each failure leaves the key file where it was and says what happened and what to do: a secret holding another key (exit 64), a secret whose key cannot be read (exit 64), a key a newer Alcove wrote (exit 64), a key stored by another command between the read and the write (exit 64), a write Vault refused or could not take, a read back that does not match, and a key file that changed meanwhile. Where the secret's key cannot be read, the message says to store the key file's contents in the secret and run the command again; where a newer Alcove wrote it, to run the command again with that version. Where the key file is gone or can no longer be read once its key is in the secret (exit 64), the message says to keep the key in Vault, which may be the only good copy, and to remove the key file only after an exchange has completed; where a newer Alcove rewrote the key file meanwhile (exit 64), it says to run the command again with that version. No message shows the key.
- A configuration with no `key_store` block, and a missing key file, are refused (exit 64) before Vault is contacted.
- Until the move succeeds, runs read the empty secret and stop. To run from the key file meanwhile, remove the block with `alcove config set --unset key_store`.

There is no move back from Vault to a key file.

`alcove invite` and `alcove accept` write a new exchange's key straight into Vault, with no key file, when given the Vault flags ([Key store](EXCHANGE_REFERENCE.md#key-store)).

## Changing the terms of an established partnership

```sh
alcove terms update [--config-file FILE] [--key-file FILE] [--json]
alcove terms apply [--config-file FILE] [--key-file FILE] [--consent-to-terms | --dry-run] UPDATE
```

Once a partnership is set up with `alcove invite` and `alcove accept`, either party can change its linkage terms or the columns it discloses without re-inviting: no new shared secret, and no change to either party's connection block. One party edits its own configuration and runs `alcove terms update`; the other runs `alcove terms apply` on the file it saves. A partner who runs Alcove 0.9.0-beta.1 makes and applies an update with `alcove update` and `alcove apply` ([Moved commands](#moved-commands)).

### Making an update

1. **Edit your configuration.** Change `linkage_terms`, or the `metadata` that decides which of your columns are disclosed, in the `alcove.yaml` you exchange with this partner.
2. **Run `alcove terms update`.** It reads that configuration and the key file beside it, prints a terms update to stdout, and saves it to a new file beside the configuration. The update holds your linkage terms and the names of the columns you disclose, authenticated under the shared secret in your key file. It holds no secret, no credential, and no connection details.
3. **Send the file, or the update, to your partner.** Any channel that delivers it unchanged will do: an altered update is refused when it is applied. On the command line your partner runs `alcove terms apply "@<file>"`, or `alcove apply "@<file>"` on Alcove 0.9.0-beta.1; in the console they choose the file in the folder that holds their `alcove.yaml`; in the web app they open the file, or paste the update, on their exchange's page.

The file is named `terms-update-` and the UTC time the update was made, to the second, for example `terms-update-20261210T090503Z.txt`. It holds the update and a line break, and only its owner can read it. It is written only where nothing is at that name, so a second update made in the same second overwrites nothing: that update is still printed, and a warning on stderr says it was not saved to a file. Any other failure to write the file is warned about the same way.

Before the update is printed, the command:

- runs the linkage terms check an [offline invitation](#offline-invitation) made from the same configuration runs. An expired legal agreement, or an `output` that gives neither party the result, does not stop the update as it stops an invitation: the update is made, and a warning on stderr says that every exchange under its terms would be refused and names the setting to correct
- makes `linkage_terms.payload.send` name the columns your `metadata` discloses, as an offline invitation does, so the update states the columns you send:
  - where your configuration leaves `payload.send` unset, it is written, and a warning on stderr says so
  - where `payload.send` names other columns, it is replaced, and a warning on stderr says so; to send other columns, change `is_payload` or `role` in your `metadata` and run `alcove terms update` again
  - where it already names those columns, the file is not changed

In each case stdout holds only the update. With `--json`, stdout holds one JSON line instead, for a program that runs the command, such as the [console](CONSOLE.md#changing-the-terms-with-your-partner): the update and the name of the file it was saved to, for example:

```json
{"version":1,"update":"eyJ...Q.bWF...w","updateFile":"terms-update-20261210T090503Z.txt"}
```

`updateFile` is left out where the update was not saved to a file. The line's fields and its version: [CLI_STDOUT_LINES.md](spec/CLI_STDOUT_LINES.md#the-terms-update-line).

It refuses (exit 64) when there is no configuration or key file at the paths, when the configuration has no `linkage_terms.identity`, or when the shared secret in the key file has expired. An expired secret cannot authenticate an update; re-establish the partnership as in [Out-of-sync tokens](#out-of-sync-tokens) instead. Because making the update writes `linkage_terms.payload.send` where it is unset or names other columns, the command also refuses, naming the line, where that write meets a YAML anchor, alias, or merge key ([Configuration](#configuration)), and neither prints nor saves an update.

Until your partner applies the update, an exchange between you meets the difference as a [change to your terms](#when-your-partners-terms-change): your partner's run asks at a terminal and refuses unattended. Where every exchange under your terms would be refused, no exchange runs until the terms are corrected.

### Applying an update

`UPDATE` is the update string, or an `@path` to a file holding it. Before showing anything, `alcove terms apply` refuses an update, naming the check, changing nothing, and exiting 64, on any of these:

- **Expiry.** The shared secret in your key file has expired (checked before the update is decoded). Re-establish the partnership as in [Out-of-sync tokens](#out-of-sync-tokens).
- **Partnership.** The update was made under a different shared secret: for another partnership, or before an exchange between you replaced the secret. Ask your partner to make the update again with `alcove terms update`, or `alcove update` on Alcove 0.9.0-beta.1. Where an exchange that met your partner's changed terms already wrote them beside the configuration ([When your partner's terms change](#when-your-partners-terms-change)), the refusal also names that file and the `alcove terms apply` command for it.
- **MAC.** The content was changed after the update was made.
- **Own update.** The update was made from your own configuration.

Where every exchange under the terms an update leaves you with would be refused, because the legal agreement has expired or neither party expects a result, `terms apply` warns on stderr, naming the setting to correct, before it asks and under `--dry-run`. The update can still be applied.

An update that passes is a consent event, shown as an [offline acceptance](#offline-acceptance) shows an invitation:

1. **What differs.** The columns your partner sends that your terms do not list, the columns your partner does not send you, the columns your partner asks for that you do not send, the columns you send that its terms do not list, your partner's `deduplicate`, and each other term that differs. A change an exchange does not hold your partner to -- the columns you send where the update states none your partner receives, the columns you receive where your configuration lists none -- is shown on its own lines, before and after. A term that changes but that none of these shows is named on a line of its own, `other terms that change: <names>`; its new value is in the terms shown next.
2. **The terms.** The outline an acceptance shows, with your partner as the inviting party.
3. **The question.** Declining leaves the configuration as it was. Confirming and declining both exit 0. Standard input closing before you answer changes nothing and exits 64.

An update is applied without being shown, exiting 0, only when it changes nothing in `linkage_terms` but the `date` or a payload column `description`, and states the `deduplicate` already recorded for your partner in `expected_partner_deduplicate`.

`--consent-to-terms` records your consent in advance and skips the question, so `terms apply` can run unattended; with no terminal and without it, `terms apply` exits 64 before it shows the terms, naming the flag, and changes nothing. The checks above still run. The change and the terms are then diagnostic output, as for [an acceptance without the prompt](#accepting-without-the-prompt). The [console](CONSOLE.md#when-your-partners-terms-change) runs `alcove terms apply` this way when you choose Apply, after `--dry-run` has shown you what the update changes.

#### Checking an update without applying it

`--dry-run` runs every check above, prints what the update would change, and exits 0. It asks nothing and writes nothing: not the configuration, not the key file. An update the checks refuse is refused as without the flag, with the same exit status, and nothing is printed on stdout. It runs with no terminal, since it asks nothing, and lists an update `apply` would apply without asking too. With `--consent-to-terms` it exits 64.

It prints one JSON line on stdout, for example:

```json
{"version":1,"received":{"added":["county"],"removed":[]},"otherTerms":[],"stated":["your partner's deduplicate: recorded as false"]}
```

It holds the change step 1 lists, a part that does not change left out, and the lines step 1 shows after those parts. Every string is printable ASCII, a column name escaped as the terminal shows it. The line's fields and its version: [CLI_STDOUT_LINES.md](spec/CLI_STDOUT_LINES.md#the-apply-dry-run-line).

Confirming rewrites the configuration in one write. `linkage_terms` becomes the update's terms under your own identity, with the output direction mirrored as an acceptance mirrors it. Your own `deduplicate` is kept, the columns you receive become the ones the update says your partner sends, and `expected_partner_deduplicate` takes the `deduplicate` the update states for your partner. The connection block and every other key keep their values and order, unchanged lines are kept as [Configuration](#configuration) describes, and the key file is not touched. Your next `alcove exchange` runs on the new terms.

After applying an update whose terms every run refuses, the command does not say what your next `alcove exchange` runs on.

## Recurring exchange

```sh
alcove exchange [--invitation INVITATION] [--include-matching-key] [--sweep-exchange-files [--force-retain-sweep]] INPUT_FILE [OUTPUT_FOLDER]
```

The application loads configuration and key files and conducts the exchange without further coordination. The shared secret is rotated at the terms exchange that follows each successful authentication handshake, before the data exchange begins; if the data exchange subsequently fails, both parties already hold the rotated token and can retry without re-inviting. If `OUTPUT_FOLDER` is given, the results of the exchange are written in that folder; otherwise, they are written to `stdout` ([The result file](#the-result-file)).

A configuration whose own terms every run refuses, because the legal agreement has expired or neither party expects a result, ends the command (exit 64) before it contacts anything, a `key_store` included, and names the setting to correct. Agree on the correction with your partner: one of you changes it and runs [`alcove terms update`](#changing-the-terms-of-an-established-partnership), and the other applies the update.

All three channels -- `sftp`, `filedrop`, and `webrtc` -- run here. For shared-folder exchanges, the configuration uses `channel: filedrop` and `path` in place of `channel: sftp` and `server`:

```yaml
connection:
  channel: filedrop
  path: /mnt/sftp-share/exchanges/agency-a-agency-b
```

Topics this command shares with the rest of the CLI have a section apiece below: [Signing key and the agreed terms](#signing-key-and-the-agreed-terms), [SFTP host-key trust](#sftp-host-key-trust), [Reading a host key with `doctor host-key`](#reading-a-host-key-with-doctor-host-key), and [Scheduling the run](#scheduling-the-run) -- the last of these the recurring production arrangement this command exists for.

### Provisioning the key file from an invitation

`--invitation INVITATION` provisions the key file from an invitation (the one `alcove accept` takes) and then runs the exchange. It serves a party whose configuration holds no secret -- one composed in the web application and downloaded ([EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md)) -- and a re-invited party re-provisioning without `accept` ([Recovery](#recovery)).

`@path` is supported: `--invitation "@invitation.txt"` keeps the invitation out of shell history. The invitation's checksum and schema are checked before anything is written, and its expiry before a key is written from it. The key file is written once every check the CLI makes before connecting has passed, just before the first network contact, and the run then says where it saved the key:

- **Refused before then**, the run leaves no key file; fix what it names and run the same command again.
- **Failed after then** -- the server wake call, the host-key check, or the connection, including an SFTP private key the connection cannot read -- the key file is written; run the same command again, with or without `--invitation`.
- **A key file already holding the key this invitation provided**, whether or not it records the invitation, or a [`key_store`](EXCHANGE_REFERENCE.md#key-store) secret holding it, is used as it is: the run says it uses the key already saved, writes no key from the invitation, and runs as it would without `--invitation`. For a key that records its invitation, this holds after any number of exchanges have replaced the key, so a scheduled command that keeps `--invitation` keeps working, and the invitation's expiry no longer applies. Once the first run has succeeded the command no longer needs the invitation, so it can be dropped and its copy deleted ([Provisioning the key file once](RUNNING_THE_CONTAINER.md#provisioning-the-key-file-once)).
- **Any other key** at the path or in the secret is an error, not an overwrite. The message says whether that key came from a different invitation or records no invitation and holds another secret, as a key saved by an Alcove before this one does not. It names `alcove accept`, which [takes a new invitation into the key file or the secret](#taking-a-new-invitation-into-a-kept-configuration) in place, and running without `--invitation`, which uses the key already there. An entry at the key path that is not a key file the run can read, such as a link to a missing file, is refused with a message to fix it or, if no exchange has run with the invitation yet, to move it aside. A key file in a newer format is refused with the key file's own remedy, to use the Alcove version that wrote it, and one the account cannot read (a permission error) with a message to make it readable by that account, never to remove it.

The run that writes the key also checks the invitation against the configuration before it connects. A run from a key already saved checks neither:

- **The terms.** The invitation's terms are compared with `linkage_terms` as the run compares your partner's, so the columns you send are the ones your `metadata` sends, whatever `linkage_terms.payload.send` lists. Terms the exchange would refuse end the run (exit 64), naming each difference, with nothing written. The run reads the terms from your side of the invitation: the side a `webrtc` configuration's `connection.role` states, or, for a configuration stating none, such as an `sftp` or `filedrop` one, the side the signing fingerprint the invitation states shows. Where neither shows a side, the run takes terms that match from either side, and the exchange still refuses terms that differ from your partner's.
- **Your partner's signing fingerprint.** Where the invitation states your partner's fingerprint, the run pins it in `signing.partner_fingerprint` as `alcove accept` does ([Your partner's signing fingerprint](#your-partners-signing-fingerprint)), writing it just before the key, and says so. A pin on file that equals it is left as it is. A different pin ends the run (exit 64), naming both; take the invitation with `alcove accept`, which replaces the pin, or trust the new fingerprint with `alcove config set signing.partner_fingerprint=FINGERPRINT`. Under `signing.mode: certificate`, a configuration that cannot be written ends the run, stating the fingerprint and the `alcove config set` command that sets it in a writable copy. Under any other mode the run records no pin, says so with the `alcove config set` command that records it, and goes on. On the inviting side the run pins nothing, and an invitation stating your own fingerprint pins nothing on either side.
- **Not checked: a used secret.** The run does not detect an invitation whose secret an earlier exchange already used, as `alcove accept` does for a kept configuration: it writes a key only where none is saved, so it has no earlier key to compare with.

The run shows no terms and asks nothing.

A key file that records its invitation states `version` 2, which Alcove 0.9.0-beta.1 and earlier refuse; going back to such a version needs a new invitation.

Every `alcove exchange` run checks the `INPUT_FILE`'s columns against the configuration's linkage terms before anything is sent, as `accept` does. Unless the CSV can satisfy every key, the run exits 64 naming the unsatisfied fields and the keys they cost; a key whose own cleaning drops every record is named the same way, and its fix is the terms. The check honors explicit metadata and column standardization in the configuration. A lasting drift needs new terms agreed on with your partner. A run also stops where a column it matches on is there but holds no values ([A column with no values](#a-column-with-no-values)).

### What the run shows before it starts

An exchange prints what it will disclose before any credential, terms, or data are sent: [`alcove exchange`](#recurring-exchange), whichever command wrote its configuration, and a [quick exchange](#quick-exchange). The lines:

- the columns you send your partner for matched records, resolved from your input as the exchange transmits them;
- which of you receives the result;
- what a partner entitled to no result still learns about its own records, and where the exchange withholds even that;
- the PSI algorithm and the linkage strategy, each with what it discloses; under `psi-c`, the count-only line an acceptance shows beneath the algorithm ([What the display shows, in order](#what-the-display-shows-in-order));
- whether several of your records may match one of your partner's, and what that grouping tells your partner;
- the fields matched on, each with its column in parentheses where the names differ (`date of birth (dob)`, or `date of birth (dob; only whether it is present)` for a missing-field condition), and the linkage keys. A key built only from first name, last name, and date of birth is marked `(less certain)`, with how to leave such keys out: on `alcove exchange`, delete them from `linkage_keys`, run [`alcove terms update`](#changing-the-terms-of-an-established-partnership), and have your partner apply it; a quick exchange always uses them ([Rules marked less certain](EXCHANGE_REFERENCE.md#rules-marked-less-certain));
- the input columns neither sent nor matched on, as held back, in input order;
- on `alcove exchange`, each input column the configuration lists under `linkage_terms.payload.send` that the run does not send, such as one your partner asked for whose `metadata` entry still has `is_payload: false`, with the edit that sends it. Where the configuration has no `metadata` block, that edit starts from the block [`alcove init`](#initialization) writes from your input file, since a block turns inference off for every column it does not list. The run goes on without it, and your partner's run may stop over it;
- on a quick exchange, the record identifier: the first column whose name reads as an identifier (such as `id`, `client_id`, or `Client ID`), a record number such as `case_number` only when no id column of another kind follows it, a common ID such as `Medicaid ID` only when it is the file's one id column, or, where there is none, a `your_row` column numbering your rows from 0 ([The result file](#the-result-file));
- on a quick exchange, the rules selected, `broader matching` ([Choosing the built-in rules](EXCHANGE_REFERENCE.md#choosing-the-built-in-rules));
- last, on an `sftp` or `filedrop` run with [`--write-without-renaming`](#a-server-that-does-not-allow-renames) on, a line saying so.

It asks and refuses nothing. The lines print on standard error, terminal or not, at every `--log-level`. `--log-file` keeps a copy at `warn`; `error` and `silent` record none of it. A `--log-file` that is standard error gets no second copy.

An unattended run -- no terminal on stdin, or an `INPUT_FILE` of `-` -- whose `--log-file` already holds the same display writes it to the log file alone, so a scheduler that mails standard error mails the display only when it changes. How far back the run looks: [CLI_EVENTS.md](spec/CLI_EVENTS.md#disclosure-digest).

On a quick exchange the display is the only statement of what is sent, since nothing was written down: every column Alcove does not recognize as a linkage key or an id column is sent, except one with the name of an identifier or a ZIP code behind a `#`, such as `#phone` or `#zip`, and `#address` and `#street_address`. To change that, author a configuration ([`alcove init`](#initialization)) and run [`alcove exchange`](#recurring-exchange).

### Your partner's first payload columns

A configuration with no `linkage_terms.payload.receive` takes the columns your partner's terms declare it sends on the first run, and records them as `payload.receive` ([Leaving `payload.receive` unset](EXCHANGE_REFERENCE.md#leaving-payloadreceive-unset)). This holds for `alcove exchange`, the online `alcove invite` and `alcove accept`, and a quick exchange run with `--save`. A quick exchange without `--save` records nothing, but asks the same question at a terminal unless it is given `--consent-to-terms`.

- **At a terminal**, the run shows those columns and asks whether to take them. Yes records them and the run continues. No ends the run (exit 64) before any of your linkage keys or payload is sent, and records nothing; your partner's run ends with a partner refusal (exit 76). Running again asks again.
- **Unattended** -- no terminal on stdin, an `INPUT_FILE` of `-`, a quick exchange given `--consent-to-terms`, `alcove accept --consent-to-terms`, or a run the [console](CONSOLE.md) drives -- the run takes the columns without asking and writes one line naming each column and the configuration it wrote them to, or saying it wrote them to none. The line is written at every `--log-level`, `silent` included, to stderr or the `--log-file`, without a timestamp prefix. With `--event-stream` the run also emits a `warning` event whose `source` is `payloadReceiveTaken` ([CLI_EVENTS.md](spec/CLI_EVENTS.md#payload-columns-taken-without-asking)).

Nothing is asked where your partner declares no column, or where you already hold a list. A later difference from a list is a terms change.

### When your partner's terms change

A partner that changed its terms since your last exchange -- most often by adding or dropping a payload column -- just runs. Your run meets the change at the terms exchange, before any linkage key or payload moves, and shows how the terms differ: the columns your partner sends that your terms do not list, the columns your partner does not send you, the columns your partner asks for that you do not send and the columns you send that its terms do not list (your partner decides on these last two, shown for your information), and each other term that differs. Where your configuration holds no `expected_partner_deduplicate` and your partner's `deduplicate` is on, a line says so. Neither run knows which of you changed its terms, so neither says. What counts as a change, and which party decides which part: [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#when-your-partners-terms-change).

- **At a terminal**, the run asks whether to accept your partner's terms. Yes writes them into the configuration through the write [`alcove terms apply`](#applying-an-update) makes -- `linkage_terms` and the records that follow from them, except that `expected_partner_deduplicate` is left as it was -- and the same run continues under them. No ends the run before any key moves (exit 64), and the configuration is not changed. Terms your configuration would not load under are refused before you are asked (exit 64), naming the setting they would make invalid.
- **Unattended** -- no terminal on stdin, or an `INPUT_FILE` of `-` -- the run refuses (exit 64) before any key or payload moves. It writes your partner's terms beside the configuration as a terms update, `alcove.proposed-terms` beside `alcove.yaml` (named after the configuration file), and its error names the command that applies it:

  ```sh
  alcove terms apply "@alcove.proposed-terms"
  ```

  with `--config-file` and `--key-file` added where you run from other paths. `alcove terms apply` shows the change and asks, as for any [terms update](#applying-an-update); once it is applied, run the exchange again. This step replaces the generic advice to retry ([CLI_EVENTS.md](spec/CLI_EVENTS.md#a-partner-terms-change-the-run-did-not-take-on)).
- **A change the run cannot continue under** -- to the linkage fields, keys, algorithm, strategy, or output direction, which your input was prepared under, or to your partner's `deduplicate`, which widens what your records disclose -- is refused (exit 64) and written as a proposal whether or not a terminal is attached. `alcove terms apply` shows a changed `deduplicate` among the changes it asks about.

**On a first run**, before any exchange from this invitation has completed, where your partner does not send a column your terms ask for, the question and the error both give the two ways on: ask your partner to send it and both run again, or accept your partner's terms and go on without it. Where other terms differ too and the run could not continue under them, the error gives only the step for the whole change.

Your partner's run ends with a partner refusal (exit 76) when you decline or your run is unattended; it is not asked anything. Both runs name the terms that differ and end on the same plan: one of you applies the other's terms, or you both agree on new ones, then you both run the exchange again. Where the refusal is over columns you asked for that its configuration lists and does not send, its error names them and the edit that sends them. To settle a change ahead of the next scheduled run instead, the party that made it sends an [`alcove terms update`](#changing-the-terms-of-an-established-partnership).

While you decide at the prompt, your partner's run waits within its own inactivity bound, so answer promptly or settle the change through `alcove terms update` and `alcove terms apply`.

### WebRTC exchanges

A `webrtc` connection reaches the partner directly over a peer-to-peer data channel, using a PeerJS coordination server only to introduce the two parties. It is the channel the web application uses, so a CLI party and a browser party can exchange with each other.

```yaml
connection:
  channel: webrtc
  server:
    host: peers.example.org
  role: inviter
  stun:
    - stun:stun.example.org:3478
```

- **`role` is required** and the two parties must differ: one `inviter`, one `acceptor`. Each registers with the coordination server under the id its role derives from the shared secret and dials the id the other's derives, so neither needs the other's address. `alcove invite` and `alcove accept` stamp it; a configuration missing it is a usage error (exit 64) before anything is dialed, and one where both parties set the same value is refused at the coordination server ([A connection the coordination server still holds](#a-connection-the-coordination-server-still-holds)).
- **`server.secure` defaults to `true`** (a `wss:` socket). Set `secure: false` only for a coordination server you reach without a network in between, such as one on the same machine. The port defaults to 443 or 80 to match, the path to `/`, and the API key to `peerjs`. A connection that resolves to a plain `ws:` socket logs a line at info level on every run and proceeds, naming what plaintext signaling discloses -- the derived rendezvous ids, both parties' session descriptions, and the candidate addresses they gather -- and how to reconcile it. That disclosure is rendezvous metadata, never exchange content: the two parties authenticate each other over the data channel, which is encrypted end to end either way.
- **Where the connection comes from.** Accepting an invitation seeds the whole block -- coordination server and `role` both -- from the invitation itself, so `alcove accept` writes a ready configuration and, given an input file, [runs the exchange on it in the same invocation](#accepting-and-running-a-webrtc-exchange). That holds for an invitation created by the web application and for one created by [`alcove invite` over a `ws://`/`wss://` URL](#inviting-over-webrtc). Otherwise author it by hand: a `ws://` or `wss://` URL is refused (exit 64) on `alcove accept` and on the [quick exchange](#quick-exchange), which take their end of the rendezvous from an invitation they were given, not from a URL.

Nothing about the exchange itself changes: the same authentication handshake, the same linkage, the same result file and exchange record, and the same application-layer encryption the file-based channels apply, which both parties request on every WebRTC exchange -- the coordination server sees that a session exists, never its content.

#### A connection the coordination server still holds

The coordination server takes one connection for each side of an exchange. When a computer or its network drops without closing its connection, the server keeps that connection for a short time, and refuses a run started in that time. The run says so once, as a warning, and tries again for up to 2 minutes, so a scheduled run started just after an outage goes on by itself. Ctrl-C stops the wait.

Two other causes look the same to the server:

- **Another run of this exchange is going on this side.** Stop one of the two. If the other run finishes and saves a new shared secret while this one waits, this run stops and changes nothing; run it again.
- **Your partner set the same `connection.role`.** Change `connection.role` on one side.

A run still refused after 2 minutes exits 64, naming these causes.

A [WebSocket relay](EXCHANGE_REFERENCE.md#connectionwebsocket_relay) holds a dropped connection in the same way, and can connect a run to it in place of the live partner. A run that gets no answer there for 30 seconds connects to the relay again, and goes on doing so for as long as it waits for a partner. One case does not go on by itself: if the dropped side had already offered to start the exchange at the relay before its connection dropped, the run it is connected to fails in the key exchange after about 30 seconds. Run it again, or let the next scheduled run do so.

#### STUN, and what it discloses

Finding a path between two parties behind NAT needs a STUN server, which tells each party how it appears from the outside. Which one a run asks depends on the urls it lists, the connection's own `stun` and `turn` and those its [`invitation_relay`](EXCHANGE_REFERENCE.md#connectioninvitation_relay) names:

- **A STUN url listed.** The run asks the first STUN url it lists.
- **No STUN url, and a TURN url over UDP.** The run asks its relay: the first TURN url it lists, where that url is a `turn:` url whose `transport` is unset or `udp`, serves as its STUN server at the same host and port (3478 where the url names none). This host's public address goes to that relay, which learns it anyway when the run allocates a relay there.
- **Otherwise, a built-in default (`stun:stun.l.google.com:19302`) is used, and the run warns** on every run, naming what the default discloses and how to avoid it. That includes a run whose TURN url is a `turns:` url or sets `transport=tcp`, such as `turns:relay.example.org:443?transport=tcp`: the CLI learns its public address over UDP only.

That disclosure is connection metadata -- this host's public address, and the fact of a session -- never exchange content. Set `stun` to your own server to avoid it.

A `stun` list replaces the built-in default rather than adding to it, so a list you set is the list actually used. An **empty** list is not "no STUN": to the ICE layer an empty list and an absent one both mean "use the default". To gather host candidates only -- for two parties on the same network, or a VPN -- give a single unreachable entry, for example `stun:127.0.0.1:3478`. That is the supported no-STUN idiom; it costs about five seconds of gathering while the unreachable entry times out, and it works only where a direct path exists. Each entry must name a host: a bare `stun:`, which an empty environment substitution can leave behind, is a usage error (exit 64). The same host requirement applies to a `turn` entry's `url`.

You may list several STUN servers, one per entry or several in one entry separated by commas; a `turn` entry's `url` may list several the same way, each keeping the entry's credential. A run reads such an entry as separate urls. When one of them is not a valid url, an empty one after a trailing comma included, the command refuses to load the file and names the setting and which url, never its text; correct or remove that url in the file ([A relay entry listing several urls](spec/EXCHANGE_FILE.md#a-relay-entry-listing-several-urls)).

What a STUN server's operator observes: [What supporting services can observe](../PRIVACY.md#what-supporting-services-can-observe).

#### TURN

`turn` entries configure a relay for the case where no direct path can be found. The url grammar and credential fields are in [`connection.turn`](EXCHANGE_REFERENCE.md#connectionturn).

```yaml
connection:
  channel: webrtc
  server:
    host: peers.example.org
  role: acceptor
  turn:
    - url: turns:relay.example.org:443?transport=tcp
      username: alcove
      credential: "@/run/secrets/turn"
```

**An entry with only a `url` gets a credential derived each run** from the shared secret in the key file, for a relay that accepts derived credentials, as the relay an invitation names does:

```yaml
  turn:
    - url: turns:relay.example.org:443?transport=tcp
```

- The credential differs each run, since the secret rotates, and nothing derived from it is written to the configuration or the key file.
- It is valid for one hour, and the run states when it expires. Each ten-minute connection attempt while waiting for the partner derives a fresh one, so a `peer_timeout_ms` longer than an hour still reaches the relay. Once the partner connects it is not renewed. Its expiry stops a new relay allocation and does not end one already open, so a relayed exchange is not cut when the credential expires while the relay keeps the allocation.
- A run with no shared secret refuses the entry, naming its url, before anything is dialed.
- An invitation's relay is listed after these entries ([`invitation_relay`](EXCHANGE_REFERENCE.md#connectioninvitation_relay)). Which relay a run allocates on, and when it enrolls at the invitation's registrar: [the stated limit](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator).

**An entry naming Cloudflare gets a credential minted from your Cloudflare account each run**, in place of one you mint by hand:

```yaml
  turn:
    - provider: cloudflare
      key_id: "0123456789abcdef0123456789abcdef"
      api_token: "@/run/secrets/cloudflare-turn-token"
```

- Put the TURN key's API token in a file readable only by you and name it with `@`. A token written in the configuration works, with a warning to move it into a file. A token holding a space, a line break or a non-ASCII character is refused before Cloudflare is asked: copy it from the Cloudflare dashboard again.
- A run mints only for the TURN entry it uses: the first one [`allowed_relays`](#using-only-the-relays-you-choose) keeps, where an entry naming Cloudflare counts as `turn.cloudflare.com`. An entry naming Cloudflare after another kept entry, or after a first one naming Cloudflare, is not minted.
- The run uses Cloudflare's `turns:` urls on `turn.cloudflare.com`, port 443 first, with a credential valid for one hour, and states when it expires. A connection attempt that would outlast it gets a new one.
- Cloudflare learns this machine's network address from the request, as it does from the relay.
- If Cloudflare refuses, the run stops before anything is dialed and names the HTTP status: 401 or 403, check the token and `key_id`; 404, check `key_id`.
- An invitation you create leaves the entry out, since your partner cannot mint under your account.
- A run against Cloudflare's live API is not yet recorded for this form. The fields and limits: [`connection.turn`](EXCHANGE_REFERENCE.md#connectionturn).

**A relayed exchange has been verified against the project's standing relay:** a CLI party with UDP blocked outright completed an authenticated exchange whose data-channel traffic the relay transported, over TURN-over-TLS on 443. werift verifies the TURN server's certificate, so a relay presenting a certificate the CLI host does not trust yields no relay candidate and no relayed path. Verify relayed connectivity in your own environment before depending on it.

**A relay is a fallback.** A run gathers host, server-reflexive, and relay candidates, and ICE settles on whichever pair works first, which on a network where a direct path exists is a direct one. The relay carries the exchange where no direct path works.

**Refused before anything is dialed** (usage error, exit 64):

- A `url` that names no host.
- A `transport` other than unset, lowercase `tcp`, or `udp` on a `turn:` url -- for example `TCP`, `quic`, an empty value, or `udp` on a `turns:` url -- which the ICE layer would otherwise drop silently.
- A key the connection block does not define, such as `allowed_relay` for `allowed_relays`, or a `server` key written beside `server` rather than under it.

#### Using only the relays you choose

[`allowed_relays`](EXCHANGE_REFERENCE.md#connectionallowed_relays) limits the TURN and WebSocket relays your side uses, among your own entries and an invitation's, and each run states the relay urls it keeps and the ones it leaves out.

#### Registering the relay key at your relay

A relay that holds one key per exchange, like the [reference relay](../infra/relay/README.md#per-exchange-keys), accepts only credentials derived from the key it holds, and that key changes each time the shared secret rotates. When your own relay runs the reference registrar, name it in [`connection.relay_registrar`](EXCHANGE_REFERENCE.md#connectionrelay_registrar) and every run keeps it current:

```yaml
connection:
  turn:
    - url: turns:relay.example.org:443?transport=tcp
  relay_registrar:
    url: https://registrar.example.org
    exchange_id: q3-linkage-7f2c
```

**This device needs outbound access to the registrar's host on the url's port.** The machine that runs `alcove relay enroll` and every machine that runs the exchange must be able to open an outbound TCP connection to it. A url that names no port, as above, is port 443, the port TURNS uses: a reference relay that sets a name for its registrar answers there under that name, so a network that allows only 443 out both relays and registers; the project's own relay host runs the registrar at `https://registrar.alcoveproject.org`, with enrollment without a token on ([infra/relay/README.md, The registrar](../infra/relay/README.md#the-registrar)). A url that names another port, such as the reference registrar's own 8443, needs that port open as well. When the registration fails, the failure names the registrar's host and port and what to check, and the exit codes are those below.

**Enroll the exchange once, with the relay-owner token.** Run `alcove relay enroll` from the working directory, with the same `--config-file` and `--key-file` your runs use. It checks the configuration and key file, then asks for the relay-owner token on the terminal, without showing it as you type; with no terminal, it reads the token from the first line of standard input (`printf '%s\n' "$TOKEN" | alcove relay enroll`). It sends the token in the one enrollment request and writes it nowhere -- not to the configuration, the key file, or the log -- and states the registration's lapse. Enroll after `alcove invite` or `alcove accept` and before the first scheduled run. An exchange id the registrar already holds with another key is refused; if the id is this exchange's, run the command again with `--replace-relay-key`, which registers this exchange's current key in place of the one held. A refused token exits 77.

**Each run renews it without the token.** Each run registers the key derived from the rotated secret after the run, signed with the key it replaces, and states when the registration lapses: after [`token_max_age_days`](EXCHANGE_REFERENCE.md#authenticationtoken_max_age_days) days, or never where that is unset. A run registers whether or not it also lists the relay your partner's invitation named. A run never asks for the token and never sends it.

**When a registration does not go through.** The key the registrar holds is replaced only by a request signed with that key, and a run keeps the key it signs with in memory only, until it exits. The rotated secret is kept whatever the registrar answers, and the key file records the registration as unconfirmed:

- **The run that rotated** retries a registrar that does not answer, on the schedule in [RELAY_CREDENTIALS.md, Registering the rotated relay key](spec/RELAY_CREDENTIALS.md#registering-the-rotated-relay-key) (its Retries item). A registration still not confirmed after a completed exchange exits 73: the exchange must not be re-run, and the error names the registrar and the next step.
- **The next run** confirms the registration before it contacts your partner. When the registrar already holds the current key -- the registration landed and its answer was lost -- the run goes ahead. When the registrar does not answer, the run exits 69 with the shared secret unchanged; run it again later.
- **When the registrar holds a key no run has any more** -- a registration that never landed, or a run stopped between its rotation and its registration -- the next run exits 77 before it contacts your partner, naming the registrar and the exchange id. Run `alcove relay enroll --replace-relay-key` with the relay-owner token, then run the exchange again. Your partner does nothing: the shared secret is unchanged.

#### A WebSocket relay of your own

A WebSocket relay carries an exchange over one `wss://` connection from each party, for a network whose inspection stops WebRTC and TURN; when a run uses one and how it is admitted are in [COMMUNICATION.md](COMMUNICATION.md#websocket-relay). Name yours in [`connection.websocket_relay`](EXCHANGE_REFERENCE.md#connectionwebsocket_relay):

```yaml
connection:
  turn:
    - url: turns:relay.example.org:443?transport=tcp
  relay_registrar:
    url: https://registrar.example.org
    exchange_id: q3-linkage-7f2c
  websocket_relay: wss://wsrelay.example.org/relay
```

- **A run falls back to it.** A run dials the relay as it starts waiting for your partner, and moves the exchange onto it only when no WebRTC path opens or your partner's side already moved there; it logs which path carried the exchange. An invitation's WebSocket relay is dialed the same way.
- **Your invitations name it** where [`allowed_relays`](EXCHANGE_REFERENCE.md#connectionallowed_relays) keeps it, with the `relay_registrar` `exchange_id` beside it where that is set.
- **The relay needs the exchange's key.** Enroll the exchange at the registrar of the relay's host as [above](#registering-the-relay-key-at-your-relay). A run with no shared secret is refused before it dials (exit 64).
- **A WebSocket relay set alone is enrolled by its owner.** A `relay_registrar` needs a `turn` entry beside it that sets no `username` or `credential`, and is otherwise refused (exit 64). With `websocket_relay` and no such entry, name no registrar.

What the relay's operator sees: [What supporting services can observe](../PRIVACY.md#what-supporting-services-can-observe).

#### When a WebRTC exchange does not connect

When you and your partner are both online and no connection opens between you, the run says so and exits 69. A relay usually gets round this. The side that accepted the invitation turns one on first, so that both of you try again on the same invitation:

- **If you accepted,** [configure a relay](#turn) and run `alcove exchange` when your partner starts again. If they send a new invitation, accept it in the same folder instead: [your configuration keeps its relay](#taking-a-new-invitation-into-a-kept-configuration).
- **If you invited,** ask your partner to turn one on: **Use this site's relay server** in the web app, or `connection.turn` on the command line. Then run `alcove exchange` again when they try again. If they cannot, configure a relay of your own; they need no new invitation.
- **If you ran an online `alcove invite`,** its secret was in memory only and its invitation ended with the run. Run it again, send the new invitation, and ask your partner to turn on a relay when they accept it, or name one of your own with [`--turn`](#inviting-over-webrtc).

A run that already had a relay asks you to test it first with [`alcove relay check`](#checking-the-relay-of-a-webrtc-exchange).

Beneath that, the failure names what ICE found, so the failures that look alike from the outside can be told apart:

- **No relay candidate was gathered, and no `turn` entry or invitation relay is configured.** A relay that is not configured cannot be gathered, so this is what a direct-only connection reports when no direct path was found. Arrange a direct path between the two parties -- the same network, or a VPN -- or [configure a relay](#turn).
- **No relay candidate was gathered from a configured `turn` entry or invitation relay.** Nothing on this host could reach the one relay the run tries, its first `turn` entry or else the invitation's first TURN url -- the network blocked it, or the credentials were wrong. A `turns:` relay may also have presented a certificate this host does not trust. Fix the relay, or arrange a direct path; waiting longer changes nothing.
- **A relay candidate was gathered and no candidate pair succeeded.** Both sides had addresses to try and none of the pairs worked. This is a path problem between the two parties, so the partner's side is where to look next.
- **Any of these, with relays left out by [`allowed_relays`](#using-only-the-relays-you-choose).** The failure also names the TURN and WebSocket relay urls the setting left out and the remedy: add a host both sides can reach to `allowed_relays`, or remove the setting.

The failure states whether a relay candidate was gathered, how many remote candidates the partner sent, and how many pairs were tried. A report of no relay candidate is the first case or the second according to your own `turn` configuration and the `invitation_relay` beside it; in the second, the failure's first sentence says this side's relay did not connect you. A completed exchange reports the candidate pair it settled on at `--log-level debug`, which is what tells you whether a run that worked went direct or through the relay.

To learn whether this host reaches the relay a run allocates on before the run that needs it, run [`alcove relay check`](#checking-the-relay-of-a-webrtc-exchange).

**Behind an explicit HTTP proxy, set `HTTPS_PROXY`** to the proxy's address, such as `http://proxy.example:8080`:

- **What goes through it.** Every HTTP, HTTPS and WebSocket connection `alcove` makes: the coordination server, a relay registrar, a WebSocket relay, a web app's `/alcove.json`, a TURN provider, a provisioning endpoint, and Vault. An `http://` or `ws://` address uses `HTTP_PROXY`, which an `https://` or `wss://` one also uses where `HTTPS_PROXY` is unset. Each variable is read in lower case first, then in upper case. Windows ignores the case, and messages there name each in upper case. SFTP does not use the proxy, since SSH is not HTTP, and neither do TURN connections and shared folders.
- **`NO_PROXY`** lists, separated by commas, the hosts to reach directly, such as an internal Vault: `NO_PROXY=vault.internal,.agency.example`. An entry covers its own name and every host under it, with or without a dot in front: `agency.example` and `.agency.example` each cover `agency.example` and `vault.agency.example`. This machine's own `localhost`, `127.0.0.1` and `::1` are reached directly without being listed, and so is a name ending in `.localhost`; list any other `127.x.x.x` address you use. A range of addresses, such as `10.0.0.0/8`, matches nothing: list each host.
- **One line names the proxy**, by host and port and never with its user name or password, at the first connection through it. It is logged at `info`, so a scheduled run's `--log-file` has it at the default `--log-level`. A command that makes no such connection prints none.
- **A connection that fails through the proxy** names the proxy and `NO_PROXY` beneath the failure. The exit code is the failure's own.
- **A value that is not a proxy's address** is not used, and a warning says so without repeating the value. It must be an `http://` or `https://` address; a SOCKS proxy is not supported. Percent-encode a `/`, `?`, `#` or `%` in the proxy's user name or password. Where `NODE_USE_ENV_PROXY=1` or Node's `--use-env-proxy` option is set, Node reads the variables before `alcove` starts, and a value it cannot read, such as one with no `http://`, ends the run there with Node's own error, which can show the value, password included. `alcove` needs neither one, so remove it.
- **`NODE_USE_ENV_PROXY=0`** turns the proxy off for a run whose machine sets these variables, `--use-env-proxy` or not.

Which path a WebRTC exchange takes behind a proxy, and what the relay needs, are in [NETWORK_REQUIREMENTS.md](NETWORK_REQUIREMENTS.md#behind-an-http-proxy-or-with-only-tcp-443-out).

**A failure against the coordination server names a certificate problem when that is what it was.** A `wss://` socket that fails before the server confirms the registration is checked once more against the same endpoint, and a certificate that does not verify on this host is reported as such rather than as a generic connection failure. That failure ends the run at once and exits 77, including on a registration partway through the wait for the partner, since every later dial meets the same certificate. A socket that drops later already completed that handshake, so its failure is reported at once and names no certificate. On a network that intercepts TLS, set the `NODE_EXTRA_CA_CERTS` environment variable to the path of the file holding that network's certificate authority; in a container, mount the file read-only and use its path there. By default Alcove does not read the trust store of the computer or of the container engine.

**A connection that went through a proxy is told no certificate was checked.** The check dials the coordination server itself and never through a proxy, so where a failed `wss://` connection went through one, no certificate verdict is reported: the failure states that, and names the same remedy, since an intercepting proxy is the likely cause there too. A coordination server listed in `NO_PROXY` is reached directly, and its certificate is checked as above.

### Naming the key each match was made on

`--include-matching-key`, or [`include_matching_key: true`](EXCHANGE_REFERENCE.md#include_matching_key) in the configuration, adds a last column, `matched_on_key`, to the result file, holding the `name` of the linkage key each pair matched on. `alcove accept` takes the flag for a run it makes ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)).

- **It is local to your run.** Nothing extra is sent, and your partner's result, the agreed terms, and the exchange record are unchanged.
- **It requires `cascade`, `psi`, and a result for you.** Under `single-pass`, `psi-c`, or your own `expects_output: false`, the flag is refused (exit 64) before your partner is contacted, and the configuration key when the configuration is read.
- **It names the key, not the value** that matched through `split_on`, `swap`, or `generate_fuzzy_comparisons`. A [key that runs only where a field is missing](EXCHANGE_REFERENCE.md#keys-that-run-only-where-a-field-is-missing) is named with whose record had no valid date of birth.
- **The flag wins over the configuration.** `--include-matching-key` turns the column on for one run and `--no-include-matching-key` turns it off, whatever a valid `include_matching_key` says; a scheduled run that always wants the column sets the key instead.
- **Its name is fixed.** A partner payload column or one of your own named `matched_on_key` is renamed; only an identifier column of that name moves the key column to `own_matched_on_key`.

### Sweeping a stale exchange directory

A crashed or mismatched prior run can leave protocol files in an `sftp`/`filedrop` directory that stall the next rendezvous. `--sweep-exchange-files` deletes every protocol file in the directory before the rendezvous -- this party's and the peer's hellos, acks, locks, joining sentinels, and messages -- and starts a fresh exchange. Foreign (non-protocol) files are never touched. It is accepted by `alcove exchange`, the quick exchange form, and `alcove accept` for a run it makes ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)), is CLI-only, and is never persisted to `alcove.yaml`. Confirm that no other session is using the directory before passing it: a sweep during a live exchange destroys that exchange's state. A `--retain-files` run reusing a folder needs no sweep: it ignores an earlier exchange's files and keeps them ([Directory exclusivity](EXCHANGE_REFERENCE.md#directory-exclusivity)).

`--force-retain-sweep` is DANGEROUS and exists only to escalate a sweep the guard refuses. A directory that is, or whose peer is, in retain mode holds an audit transcript, so `--sweep-exchange-files` alone refuses there; `--force-retain-sweep` permits the deletion, and **the prior transcript is permanently lost**. `--sweep-exchange-files` alone also stops at a partner hello it cannot read because the file is too large or is not a valid hello. `--force-retain-sweep` deletes that hello with the rest, since retain mode cannot be ruled out, and the line it logs names the file, its size and why it could not be read. It requires `--sweep-exchange-files` and is rejected on its own. Use it only when discarding the transcript is the intent.

### A server that does not allow renames

An `sftp` or `filedrop` exchange writes each file under a temporary name and renames it. Against a server that refuses renames, the run fails at its first write, quoting the server's answer and naming `--write-without-renaming` as a possible cause; the same answer can mean a missing file or a permissions problem.

`--write-without-renaming` (or `write_without_renaming: true` under `connection.options`) writes every file directly under its final name. Use it only where the shared folder never passes a partly written file to your partner: Alcove cannot check that, and states it in a notice before it connects (a `warning` event with `source` `writeWithoutRenaming` on the [event stream](spec/CLI_EVENTS.md#warning-sources)); the pre-run display says so too. Your partner does not need the option. Limits: [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#setting-write_without_renaming).

## The result file

An exchange writes its matched records to a file in the `OUTPUT_FOLDER` it was given, or to `stdout` when it was given none, on `alcove exchange`, the quick exchange form, an online `alcove invite`, and an [acceptance that runs its own exchange](#accepting-and-running-a-webrtc-exchange). Its columns, left to right:

- **Your own matched record** -- the identifier value of the record that matched, under the name of your identifier column.
- **`partner_row`** -- your partner's row number for that match, counting from 0, on every run.
- **The partner's payload columns**, then any of your own columns [`include_own_columns`](EXCHANGE_REFERENCE.md#include_own_columns) selects. A name already taken is written as `their_<name>` or `own_<name>`, then numbered.
- **`matched_on_key`**, last, with [`--include-matching-key`](#naming-the-key-each-match-was-made-on).
- **With no identifier column**, the first column is `your_row`, your own row number for that match, counting from 0. A common ID column, such as `Medicaid ID`, is your identifier column when it is your file's only ID column and no key matches on it ([Input metadata](EXCHANGE_REFERENCE.md#input-metadata)).
- **One row per matched pair**: one per matched record under `one-to-one`, more under a deduplicating cardinality.

A result on `stdout` that is a terminal shows letters, names, and backslashes as sent, and each control character, line break, or text-direction control in a header or cell as a code in angle brackets: a line break as `<0a>`, a tab as `<09>`. When any cell changed, one line on `stderr` says how many, at every `--log-level` and with a `--log-file`. Pipe the result or redirect it, or name an `OUTPUT_FOLDER`, to get the exact bytes; those runs print no such line. The characters shown as codes: [DISPLAY_ESCAPE.md](spec/DISPLAY_ESCAPE.md#result-cells-on-a-terminal).

Header derivation, column order, and row count: [PROTOCOL.md](spec/PROTOCOL.md#output).

**`OUTPUT_FOLDER` is the folder for every file the run writes:** the result as `alcove-results-<time>.csv`, and beside it the exchange record `alcove-record-<time>.json`, its verification keys and agreed-terms file, and a signed run's receipt `alcove-receipt-<time>.json`, all with the same time stamp. Each run adds files rather than replacing the last run's. No setting moves the receipt. Anything that reads the output folder -- a sync service, a network share, a downstream job -- receives the record files too, so name a folder only this machine's user reads, or pass `--no-record`.

- **A missing folder is created**, parents included, before your partner is contacted.
- **A path that names a file**, or a folder Alcove cannot create or write in, is refused with exit 64 before anything is sent. Change the argument to a folder, for example `./`.
- **Without `OUTPUT_FOLDER`** the result goes to `stdout`, and the record, its keys and terms file, and the receipt go to the working directory.
- **A folder or file inside the shared folder is warned about.** On `filedrop`, an output folder (or, without one, the working directory), a key file, a signing key file, or a log file (`--log-file`) inside `path`, `inbound_path`, or `outbound_path` draws a warning before the exchange starts: anyone who can read the shared folder, your partner included, can read those files. For a signing key file it also says how to replace the key, or, where another key is the one you sign with, to move the file or remove it. A run of a configuration checks for a signing key file whether or not it signs: the one `signing.identity_file` names, the one in your signing folder, and the one beside the configuration. The run continues. Under `--event-stream` each warning is also a `warning` event with `source: "runFilesInSharedFolder"` ([CLI_EVENTS.md](spec/CLI_EVENTS.md#warning-sources)).

A scheduler line naming the folder needs no command substitution and no `%` escaping, under cron, launchd, and Windows Task Scheduler alike ([EXCHANGE_RECORD.md, Where a run's files go](spec/EXCHANGE_RECORD.md#where-a-runs-files-go)).

**Values survive the round trip.** Every header and value is written as an RFC 4180 field: one holding the [field delimiter](#the-field-delimiter), a double quote, CR, or LF is quoted with embedded quotes doubled. A payload cell holding commas, or a whole JSON document, reads back byte-identical, which is what lets `alcove record verify` reproduce what the exchange committed to. The exception: a committed null and a committed empty string are both written as an empty cell and read back as an empty string ([Verifying a receipt](#verifying-a-receipt)).

**One CSV line may not exceed 8 MiB.** A data row or header line past that is refused, naming the limit, in your input on every command and in the result file `alcove record verify` re-supplies ([PARSED_INPUT_BOUNDS.md](spec/PARSED_INPUT_BOUNDS.md#csv-read-single-line-byte-ceiling)).

## Signing key and the agreed terms

A first-time setup, step by step, is in [From a quick exchange to signed receipts](#from-a-quick-exchange-to-signed-receipts). This section and the ones it points at are the reference behind each step.

Under `signing.mode: certificate` the run loads this party's signing key from the path `signing.identity_file` names, else from the default location ([Where the signing key lives](#where-the-signing-key-lives)), before any credential, terms, or data are sent, and names the file it signs with on a line of its own, for example `signing with /home/me/.config/alcove/alcove-signing-identity.json (in your signing folder)`. No signing key at that path is refused (exit 64) before the run reaches the server, with the `alcove signing fingerprint` command that creates it on a line of its own; or run `signing.mode: none` unsigned.

A partner verifies a receipt against the identity in the agreed terms, so the identity bound into your certificate must equal the run's `linkage_terms.identity`, or the `--identity` that replaces it for the run. A mismatch is refused where the key is loaded (exit 64), naming both values, before anything is sent. Reconcile them by editing `linkage_terms.identity` to the bound value, or with the [`alcove signing fingerprint --force --identity`](#signing-key-fingerprint) command the refusal prints on a line of its own, which makes a new key for the terms identity in the place of the one the run loaded. A new key changes the fingerprint your partner has pinned and needs a coordinated re-pin. Where `--identity` gave the name, give it the bound one instead, or leave it out where the key is for `linkage_terms.identity`. The exchange also checks the binding at terms agreement: a diverging run ends there, before any linkage key or payload crosses, and ends the partner's run promptly too.

### Pinning the partner's certificate

Both parties present their signing certificate during the authenticated setup step that opens the exchange, before the first linkage key or payload row crosses. What your side does with it depends on whether `signing.partner_fingerprint` is set.

- **It is set.** The presented certificate must match it. A different certificate ends the run there, with no result and no receipt, none of your linkage keys or payload sent, and the configuration unchanged. The match reads the certificate's body alone: one that matches the pin but fails its own signature, or names a party other than the one under which your partner agreed on the terms, is refused at the receipt swap, after the linkage keys and payload have crossed. A different certificate is first held to the checks in the sub-bullet below; where it passes them, the refusal states both fingerprints, the pinned one and the presented one. Before you change the pin, ask your partner for their fingerprint and check it against the presented one. If they changed signing keys and the presented fingerprint is theirs, trust it with the command the refusal prints, `alcove config set signing.partner_fingerprint=PRESENTED` (with the run's `--config-file`), and run the exchange again. If they did not, ask them to sign with the key whose fingerprint is pinned. Note the old fingerprint before you replace it: a receipt your partner signed with the old key verifies only with it. Accepting a new invitation from your partner that states their fingerprint also replaces the pin ([Your partner's signing fingerprint](#your-partners-signing-fingerprint)). An `alcove invite` of your own leaves the pin as it is, and no run, a scheduled one included, replaces it.
  - **A different certificate that fails a check.** It must pass the same two checks as a first certificate: one that fails its own signature, or names a party other than the one under which your partner agreed on the terms, is refused for that, and the refusal offers no trust step. Ask your partner to fix their signing key.
- **It is not set.** The run pins the presented fingerprint, records it in the configuration file passed to `alcove exchange`, and prints the value and the file; the line also rides the [machine-readable event stream](#machine-readable-event-stream) as `partnerCertificatePinned`. It pins only a certificate that verifies under its own key and names the party under which your partner agreed on the terms; anything else ends the run with nothing pinned and none of your linkage keys or payload sent. The write renames a new file over the configuration, or over the file a link names where it is a link, so that file and the directory holding it must be writable: on a read-only configuration mount, or with a read-only file, the run exits 64 before it connects, telling you to set `signing.partner_fingerprint` yourself or mount the configuration writable for the first run ([RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#key-file-permissions-in-containers)).

You can also set `signing.partner_fingerprint` yourself before the first run. Nothing is asked interactively, so a scheduled exchange pins and reports without a terminal. Trust model: [Pinned self-signed trust model](SECURITY_DESIGN.md#pinned-self-signed-trust-model).

Two other outcomes end the run at the same point, with none of your linkage keys or payload sent and exit 76 (partner refusal): a partner that presents no certificate (it is not signing receipts), and a certificate this build cannot read. Both name what to ask the partner for.

An unnamed party is refused too. With no `linkage_terms.identity` and no `--identity`, a `certificate`-mode exchange exits 64 before anything is sent; name this party, or run `signing.mode: none`. A partner whose terms name no party stops the run at terms agreement, before you send any linkage key or payload, with no result, record, or receipt, and exit 76.

A run that cannot verify ML-DSA-87, as the `-fips` image's validated module is not known to, checks a certificate that carries an ML-DSA-87 key by its ECDSA self-signature alone. When it pins such a certificate at first contact, the line says the ML-DSA-87 signature was not checked, and the event holds `mlDsa87SelfSignature` ([CLI_EVENTS.md](spec/CLI_EVENTS.md#a-pin-whose-ml-dsa-87-self-signature-was-not-checked)). A later run's setup step compares fingerprints only, so it does not check that signature either. The line names the check that sends no data: `alcove record verify` from the standard image, on this run's receipt, or on the first receipt from that partner where the run wrote none. A signature that does not verify fails there.

### Signing without an exchange record

`--no-record` suppresses the exchange record, not the receipt. A signed receipt without its run's record can never verify above `INCOMPLETE` on any verifier ([Pairing the receipt to one run](#pairing-the-receipt-to-one-run)), and the record cannot be reconstructed afterward. The run warns before anything is sent, on the operator log and the [event stream](#machine-readable-event-stream), naming both ways out (keep the record, or drop the signing block), and then proceeds.

### When the receipt swap fails

The signature swap is the last step of an exchange, so a run that fails there -- a fingerprint that does not match the pin, a partner that re-keyed, a connection that drops mid-swap -- has already sent and received its data. The same holds for a partner that sends payload columns to a run whose terms receive none (a count-only exchange, or one where you receive no result), which is refused after both payloads have crossed.

Such a run writes its **exchange record and verification keys**, to the usual path, and no receipt; the record states that no receipt accompanies it. The run still fails with its own exit code. `--no-record` suppresses that record too.

## Starting the server on demand

A server kept down between exchanges is started through an HTTPS endpoint before the run's first connection to it, stated as [`connection.server.provision`](EXCHANGE_REFERENCE.md#on-demand-server-provisioning) in a configuration, or, on a run that builds its connection from a URL or an invitation, with `--server-provision URL` and its credential, `--server-provision-bearer TOKEN` or `--server-provision-username NAME` with `--server-provision-password PASSWORD`, each as an `@path`. The run waits up to 11 minutes for the server to be up ([what the service must answer](EXCHANGE_REFERENCE.md#on-demand-server-provisioning)).

- **`--server-provision URL`** is an `https://` URL with a host and, optionally, a port and path. A URL with a user, query, or fragment, or with a host the URL parser would rewrite, is a usage error (exit 64).
- **The credential is read first.** The command reads the `@path` file before it does anything else, so a missing or empty file, or a credential that cannot be sent (a bearer token holding a space, a line break or a character outside ASCII, or a username holding a colon), is a usage error (exit 64) before an invitation is printed. The configuration it writes records the reference, not the secret. `alcove accept` checks a credential a kept `alcove.yaml` already states later: before it asks for your consent, but after any question about signed receipts.
- **Where the flags apply.** On the `sftp` and `webrtc` channels; a `file://` URL refuses them, and an offline `invite` or `accept` reports them ignored. On `alcove exchange`, and on an [online `alcove accept`](#online-acceptance) that uses a kept configuration's block, `--server-provision` replaces the block for that run. The call and its exit codes: [How `alcove exchange` calls the endpoint](EXCHANGE_REFERENCE.md#how-alcove-exchange-calls-the-endpoint).

## SFTP host-key trust

Every command that opens an SFTP connection -- `alcove exchange`, an online `alcove invite`/`accept`, and a quick exchange -- verifies the server's SSH host key before sending any credential, so a man-in-the-middle or a substituted server is detected rather than trusted. You can pin the key out-of-band by setting `connection.server.host_key_fingerprint` to the server's OpenSSH SHA256 fingerprint (the value `ssh-keygen -lf` prints; `@path` is supported). If you cannot obtain it out-of-band, the first interactive run establishes it on first use, the way `ssh` does:

- The first time you connect to an unpinned SFTP server from an interactive terminal, the command shows the presented host key's fingerprint and asks you to confirm. The fingerprint line goes to the terminal with the question at every `--log-level` and with a `--log-file` (which also gets a copy at `warn`, unless the file is stderr itself). On confirmation it records the fingerprint and connects; every later run then verifies it silently. Verify the fingerprint against the server's published value if you can before confirming. Reading the key takes a single connection attempt, bounded by `--connection-timeout` (`connection.options.server_connect_timeout_ms`), and is not re-dialed: if it fails, the command stops before prompting and sends no credential, so run it again, raising the timeout if the server is slow to answer.
- Where the command writes a configuration -- `exchange` (into the existing `alcove.yaml`, preserving your comments), the online `invite`/`accept`, and a quick exchange run with `--save` -- the pin is saved there; a quick exchange run without `--save` trusts the key for that one exchange only (like `ssh` to a host you do not add to `known_hosts`).
- An online `accept` over a [kept configuration](#existing-files) that names the server you connect to, the same host and port, verifies the pin that file holds, or saves the confirmed one there where it holds none. Where the file names another server, the run does not use its pin: it trusts the confirmed key for that one exchange only and does not save it in the file.
- A run with no terminal -- an automated or scheduled run, or one piping its input CSV through stdin -- does not prompt and does not silently accept: it fails closed with an error telling you to run once interactively to pin the key, or to set `host_key_fingerprint` yourself. So pin the key (out-of-band or via one interactive run) before scheduling unattended exchanges.
- If the server legitimately rotates its host key, a later run fails with a mismatch error rather than silently trusting the new key. Verify the new fingerprint out-of-band, then re-pin: set `host_key_fingerprint` to the new value, or remove it from `alcove.yaml` and run once interactively to confirm and re-pin (the same as removing a changed host from `~/.ssh/known_hosts`).

A configuration whose `connection.server` states a `provision` endpoint without [`mode: create`](EXCHANGE_REFERENCE.md#configurations-with-mode-create), or a run given `--server-provision`, has the run wake the server through it before this step, so the probe reaches a server that is up ([On-demand server provisioning](EXCHANGE_REFERENCE.md#on-demand-server-provisioning)).

The command-line spelling of the same pin is `--server-host-key-fingerprint` (accepted by every command above): it sets `host_key_fingerprint` for that run, overriding any value in the configuration, and given more than once it pins each value, as a `host_key_fingerprint` list does, so a supervised or scripted run that already knows the fingerprint connects with no prompt while a server presenting a different key still fails closed with a mismatch error.

## Reading a host key with `doctor host-key`

```sh
alcove doctor host-key SFTP_URL [--json] [--connect-timeout <duration>]
```

`doctor host-key` reads and prints the host-key fingerprint an SFTP server presents, without authenticating: it connects only far enough to observe the key, then refuses before any credential is sent (the `ssh-keyscan` analogue). Use it to obtain a fingerprint to pin -- compare the printed value against the one the server's operator published, then set it as `host_key_fingerprint` (or pass `--server-host-key-fingerprint`). It establishes no trust on its own: it reads the key over the same network the exchange will use, so a value it prints is a candidate to verify out-of-band, not a vouched-for key.

`SFTP_URL` is an `sftp://host[:port]` address; you supply no username, path, or credential, and none is sent to the server (the probe refuses before authenticating). A non-sftp scheme is a usage error. `--connect-timeout` bounds the single dial (e.g. `10s`), enforced as the SSH ready timeout: the probe dials once and is not re-dialed, so a host that accepts the connection and then answers nothing costs that value and no more. A dial that fails before the peer identifies itself as SSH adds one further bounded diagnosis read of at most two seconds or the connect budget, whichever is smaller. This is what distinguishes it from the exchange's [`--connection-timeout`](#configuration), which bounds each attempt of a dial that is retried; re-run the probe rather than waiting on a retry it does not make. By default the command prints a human-readable summary; `--json` instead prints one line of machine-readable JSON -- `{"fingerprint":"SHA256:...","key_type":"..."}` -- on stdout for a script to consume. A transport failure (unreachable, refused, or timed out) exits 69; a usage error exits 64. On the exit-69 path `--json` may print a diagnosis line instead (see the section below). The console's "read the fingerprint from the server" affordance runs this command for the operator.

### When something other than an SSH server answers the port

An SSH server announces itself before anything else, so a connection that ends before that announcement is reported by what answered, not as an unreachable host:

- **Non-SSH data** -- a web page, TLS, or anything else -- is reported as such, with a short excerpt of what it sent. Most often a proxy or gateway is intercepting the port.
- **A connection closed with nothing sent** is reported separately. Most often a firewall or IP allowlist stands in front of the server; a connection throttle reads the same way.
- **A refusal from the SSH server.** A server that sends only `Not allowed at this time` is refusing connections from your address for a short time, usually after failed sign-ins. Wait a few minutes, then run again.

The verdict rests on the peer's first bytes within a short read budget, so an SSH server that sends a long or late banner before its announcement is reported the same way; the message names that bound.

Under `--json`, the verdict also arrives on stdout as one line before the exit-69 failure: `{"diagnosis":"non_ssh","shape":"http"|"tls-alert"|"unrecognized","excerpt":"..."}`, `{"diagnosis":"closed_unanswered"}`, or `{"diagnosis":"connections_refused"}`. A failure with no verdict prints no line. The `excerpt` is escaped to printable ASCII in the emitted line only: `JSON.parse` returns the peer's original bytes, so escape the parsed value at your own display. Private-key material is redacted from the excerpt on both routes ([Console and log hygiene](SECURITY_DESIGN.md#console-and-log-hygiene)); the byte bound and escape form are in [SFTP_CONNECTION.md](spec/SFTP_CONNECTION.md#sftp-host-key-verification).

This covers every SFTP connection Alcove makes: `doctor host-key`, the first-use host-key prompt, and an `exchange` run's connection, including a reconnection in connection-per-poll mode. The check runs once per run; a later reconnection answered the same way is reported as a plain connection failure.

## Scheduling the run

`alcove exchange` conducts one exchange and exits. Repeating it on a cadence is the host scheduler's job -- cron on Linux and macOS, the Task Scheduler on Windows: Alcove schedules nothing itself and leaves no process running between runs. Every scheduled run is a fresh process that reads the configuration and key file, exchanges, rotates the shared secret, writes its result, and exits.

A daily run at 02:00, from the directory holding this exchange's files:

```text
0 2 * * * cd /srv/alcove/agency-b && /usr/local/bin/alcove exchange input.csv ./ --log-file /srv/alcove/agency-b/exchange.log
```

The container form mounts that directory at the image's working directory (`/work`) and so needs no `cd` (see [Running the CLI](RUNNING_THE_CONTAINER.md#running-the-cli)):

```text
0 2 * * * /usr/bin/docker run --rm -v /srv/alcove/agency-b:/work docker.io/gumdi/alcove exchange input.csv ./ --log-file exchange.log
```

To be told when a run fails, let cron mail what the job prints, and have the job print one line when the exit code is not 0:

```text
MAILTO=alcove-owner@example.org
0 2 * * * cd /srv/alcove/agency-b && /usr/local/bin/alcove exchange input.csv ./ --log-file /srv/alcove/agency-b/exchange.log || echo "alcove exchange failed with exit code $?; see /srv/alcove/agency-b/exchange.log"
```

With `--log-file`, a run that succeeds prints nothing, except the [display of what it sends](#what-the-run-shows-before-it-starts) on the first run and whenever that display changes. A run that fails prints its error and the next step on stderr -- the error-level lines, which `--log-file` also records -- and the `echo` adds the exit code, so the mail states what failed, what to do, and the code, whose action [Exit codes](#exit-codes) lists. To mail the `echo` line alone, add `2>/dev/null` before the `||`; the error stays in the log file, and so does a changed display, which is then mailed to nobody. Cron mails only where the host can deliver mail; where it cannot, put a command that alerts you in place of the `echo`.

Both lines name the program by absolute path. A scheduled job runs under the scheduler's environment rather than your shell's, so a bare `alcove` or `docker` may not resolve there -- under cron's minimal `PATH`, or a Task Scheduler service account's -- and the job then fails without ever reaching Alcove. Give the full path, or put the program on the scheduling account's `PATH`.

For the container form, the mounted directory must be readable and writable by the account inside the container, which is a question of host-side ownership rather than of mode: see [The user the image runs as](RUNNING_THE_CONTAINER.md#the-user-the-image-runs-as), and [Key file permissions in containers](RUNNING_THE_CONTAINER.md#key-file-permissions-in-containers) for mounting the key file (including the read-only-configuration, read-write-secret split).

### The working directory

The configuration file defaults to `./alcove.yaml` -- a relative path, resolved against the working directory of the process that reads it. A scheduled job does not inherit the directory you edited the schedule in; the scheduler decides what it starts in. Make it explicit: `cd` into the exchange's directory first, as the lines above do, or pass an absolute `--config-file` path.

The key file defaults to the `.alcove.key` beside the configuration file: in the folder `--config-file` names, or the working directory where it is not given. With `--config-file /srv/alcove/agency-b/alcove.yaml`, every command reads and writes `/srv/alcove/agency-b/.alcove.key`, whatever directory it runs in. Where that folder holds no `.alcove.key`, a command uses an `alcove.key` there, the name the web app's download has, and saves the next secret to that same file, owner-only. Where both are there, it uses `.alcove.key`, and warns, naming the two, where they differ. It tries no other name and no other folder. `alcove invite` and `alcove accept` refuse an `alcove.key` there as they refuse a `.alcove.key`, since a new `.alcove.key` would be used in its place. The exception is `alcove accept` with a configuration kept beside the key file, which [replaces the secret in that file](#taking-a-new-invitation-into-a-kept-configuration). A configuration that names a `key_store` keeps its key there and reads no key file. To keep the key file elsewhere, pass `--key-file`.

Every other relative path given on the command line resolves against the working directory: `--key-file`, the `INPUT_FILE` and `OUTPUT_FOLDER` positionals, `--log-file`, `--identity-file`, and an `@path` flag value.

A relative path written in the configuration file resolves against the folder holding that file instead: `signing.identity_file`, `key_store.auth.service_account_token`, and every `@path` reference, such as `connection.server.private_key` (see [Configuration](#configuration)). A shared folder (`path`, `inbound_path`, `outbound_path`) must be written absolute. A command that writes a path you gave it into the configuration -- `config set`, a `--save` run, `invite`, `accept` -- saves it so it names the same file from the configuration's folder, relative to that folder where the file lies inside it. Whether the file lies inside is decided by where the file is, links followed, not by the text.

A path in one of those settings that cannot name its file on this system is refused (exit 64), by `alcove exchange` as it loads the configuration, before it connects to the server or your partner and before it writes anything (a configuration with a `key_store` signs in to the store first). On Linux and macOS, and so in a container, that is a path beginning with a Windows drive, such as `C:\data\pw`, `C:/data/pw` or `C:pw`; write `./C:pw` for a file of that name beside the configuration. On Windows, it is a drive-relative path such as `C:pw`, which names a file from the current folder of that drive, or a root-relative path such as `\data\pw`, which names a file from the root of the current drive. The error names the setting, the path as written, and the configuration's folder. On Linux and macOS, a command that saves a path to a file in the configuration's folder writes `./` in front of a name like `C:pw`, so the next run reads that file: `C:pw` typed in that folder, or `cfg/C:pw` typed outside it, is saved as `./C:pw`. A Windows drive path such as `C:\data\pw`, typed on Linux or macOS in the configuration's folder, is refused, naming the flag and the path as given, before anything is written: it is most likely a path on another machine. A root-relative `\data\pw` on Windows is refused the same way.

Where the file lies outside the configuration's folder, the path is saved as an absolute path -- a relative path joined to the working directory, an absolute or `~/` path as typed -- and the command warns, naming the setting and the saved path, whichever folder it runs in. Such a path is not found once the configuration is used on another machine or mounted in a container. To keep the configuration portable, move the file into the configuration's folder.

On Windows a command Alcove prints for you to copy has each path in double quotes, where Command Prompt still replaces `%NAME%`, PowerShell still expands `$NAME` and a backtick, and Windows PowerShell 5.1 drops a double quote inside a name: run a command whose path holds `%` in PowerShell, and put a path holding `$` or a backtick in single quotes there.

Alcove joins a relative path to its folder as text and leaves each `..` for the system to resolve as it opens the file, so `../shared/pw` in `/home/op/configs/alcove.yaml` is the path `/home/op/configs/../shared/pw`. Where a link comes before the `..`, the system follows the link first, as it does for any path you type. An error about such a file names the setting, the path as written, and the joined path tried.

A folder you name is read the same way when Alcove uses a file inside it, such as a result or exchange record in `OUTPUT_FOLDER`, a message in a shared folder, or the signing key beside a configuration. With `out` a link, `out/..` is the folder above the one `out` leads to, and the shared-folder warnings and the paths Alcove prints refer to that folder. Windows applies the `..` to the text first.

A command that saves a path you gave with a `..` keeps the `..`:

- A file inside the configuration's folder is saved relative to it: as typed when the command runs in that folder, and otherwise as the part of your path below the folder (`../cfg/a/b/../c` for a configuration in `../cfg` is saved as `a/b/../c`). Either way, a path whose first name would read as a Windows drive is saved with `./` in front, such as `./C:id.json` for a file named `C:id.json`, typed as `C:id.json` or from outside the folder.
- A path typed in the configuration's folder that goes up out of it and back in, such as `../cfg/id.json` typed in `cfg`, is saved as typed, and the command warns, naming the setting and the saved path: the path names the folder by its name, so it is not found once the folder is renamed or mounted under another name, as in a container. To keep the configuration portable, give the path from the folder with no `..`, such as `id.json`.
- A file outside the folder is saved as the working directory and the path joined as text, so the system resolves it as it would have from where you typed it. This holds in the configuration's folder too: `../shared/pw` typed in `/home/op/configs` is saved as `/home/op/configs/../shared/pw`, with the warning.
- Whether a file lies inside the folder is decided by where the system finds it, not by the text. Where a link leads out of the folder, the file is outside it, and so is a path the system cannot open, such as one with a `..` after a folder that is not there.

Earlier releases resolved those paths against the working directory. Where a relative path in the configuration names a file from the working directory and a different file, or none, from the configuration's folder, the command reads the path from the configuration's folder and warns once, before it writes anything. The warning names the setting, the path as written, the file the command reads, and the file earlier releases read. If you meant the working directory's file, write its path in that setting. A path that names one file from both, through a link or the same folder, draws no warning, and neither does a setting the command does not read, such as `signing.identity_file` under `alcove relay check`.

Earlier releases also read and wrote the default key file in the working directory. Where `--config-file` names a configuration in another folder, no `--key-file` is given, and the working directory holds a `.alcove.key` that is not the key file beside the configuration, the command uses the one beside the configuration and warns once, naming both. If you meant the working directory's key file, name it with `--key-file`. Where the configuration's folder holds no key file and the working directory does, a command that reads the key file says so before it refuses, naming the working directory's file.

One directory per exchange partner is the intended layout, and it is what makes the single `cd` enough.

That directory has to be writable by the scheduling account, not merely readable: each successful run rewrites `.alcove.key` with the rotated secret, and an SFTP run may edit `alcove.yaml` to record a host-key pin. The run verifies up front that the key file can be written, before any key exchange, so a mis-owned directory stops the run rather than desynchronizing the two parties' tokens.

Give the results an `OUTPUT_FOLDER` (`./` above) rather than redirecting `stdout`: Alcove creates the result file owner-only, while a shell `>` redirect leaves it at the scheduling account's umask (see [Key file security](SECURITY_DESIGN.md#key-file-security)). Each run's result, exchange record, verification keys, and receipt accumulate in that folder under that run's time stamp ([The result file](#the-result-file)); rotating and archiving what accumulates is an operator responsibility.

### The key file on the scheduling machine

`.alcove.key` authenticates every run of this exchange. On the scheduling machine it belongs to the account the scheduler runs the job as, readable by nobody else: mode `0600` on Unix, an owner-only ACL on Windows. The CLI writes it that way. `alcove exchange` notes an over-permissive file on load, as information, and corrects it when it saves the next key. A run that fails before that save warns that the file is still over-permissive, so a job at `--log-level warn` sees the warning and not the note; `error` and `silent` show neither. Other commands warn on load. Required permissions and corrections: [Key file security](SECURITY_DESIGN.md#key-file-security).

A scheduled job with no writable volume, such as a Kubernetes CronJob, can keep the token in Vault or OpenBao instead, through the configuration's [`key_store`](EXCHANGE_REFERENCE.md#key-store) block ([Keeping the key in Vault](RUNNING_THE_CONTAINER.md#keeping-the-key-in-vault)). `alcove exchange`, `alcove terms update`, `alcove terms apply`, `alcove relay check` and `alcove relay enroll` then read the token from Vault and not the key file, and an `alcove accept` that keeps such a configuration saves the invitation's token there, on every form ([Key store](EXCHANGE_REFERENCE.md#key-store)). `alcove invite` and `alcove accept` given the Vault flags write a new exchange's configuration with the block and its token into Vault, and an existing exchange's key file moves there with [`alcove config move-key`](#moving-a-key-file-into-vault). [`alcove doctor key-store`](#checking-the-vault-key-store) checks the Vault sign-in, read, and write permission before the first scheduled run.

From the time an exchange moves onto a scheduling machine -- from another host, or from the [console](CONSOLE.md)'s hand-off -- exactly one machine may run it. Move the key file over an encrypted transfer, take it as it stands after the last run on the old machine, and stop running the exchange there. The secret rotates on each run whose terms are agreed on, so a second copy still running holds a secret the partner has replaced; its next key exchange fails, and both parties must re-invite ([Out-of-sync tokens](#out-of-sync-tokens)).

### Cadence and the token's expiry

A key file may hold an `expires`, and that instant bounds the schedule. `alcove exchange` checks it at load time, before opening any connection: an expired token aborts the run with a usage error (exit 64), and the recovery is for both parties to re-invite ([Key lifecycle](#key-lifecycle)). Two mechanisms write it:

- **An invitation's setup lifetime** -- one hour by default, up to a year with `--expires-in`. The inviting party's key file holds it, written by `alcove invite` or by [`alcove exchange --invitation`](#provisioning-the-key-file-from-an-invitation). The accepting party's holds it only where `alcove accept` [took the invitation into a kept configuration](#taking-a-new-invitation-into-a-kept-configuration). The first exchange has to happen inside that window, so run it once by hand before handing it to a schedule.
- **The inactivity limit.** With [`authentication.token_max_age_days`](EXCHANGE_REFERENCE.md#authenticationtoken_max_age_days) set, each successful exchange stamps `expires` that many days past the rotation. The interval between *successful* runs has to fit inside it: a monthly cadence under `token_max_age_days: 30` expires the secret the first time a run fails or is missed, and a weekly run under a 30-day limit tolerates three consecutive failures.

The "expiring soon" warning (within `token_max_age_days / 3` days of expiry) is suppressed by any run that refreshes the token, so on a schedule it appears only when runs have stopped completing. Route it somewhere a person reads.

Keep the scheduling host's clock synchronized: expiry is evaluated against local time on each side, and a lagging clock can expire a token between the key exchange's round trips, leaving the parties out of sync ([Out-of-sync tokens](#out-of-sync-tokens)). Each party sets its policy independently, so a partner whose secret expired appears from this side as a silent peer. Policy: [Shared secret rotation and inactivity limit](SECURITY_DESIGN.md#shared-secret-rotation-and-inactivity-limit).

### What an unattended run refuses rather than asking

A scheduled run has no terminal, and Alcove never reads that as consent: a question it cannot ask becomes a refusal (exit 64) that fails the job, before any credential, terms, or data are sent. Settle each before the first scheduled run:

| Case | Unattended behavior | Settle it by |
| --- | --- | --- |
| An unpinned SFTP host key | Fails closed rather than trusting the presented key ([SFTP host-key trust](#sftp-host-key-trust)) | Pinning `connection.server.host_key_fingerprint` from a fingerprint verified out of band, read with [`alcove doctor host-key`](#reading-a-host-key-with-doctor-host-key), or confirmed in one interactive run |
| `alcove accept` without `--consent-to-terms` | Exits 64 before showing the terms ([Where the display is shown](#where-the-display-is-shown)) | Reviewing the terms, then passing [`--consent-to-terms`](#accepting-without-the-prompt) |
| `alcove accept` writing a new configuration, with no `--identity` | Exits 64 rather than asking ([Offline acceptance](#offline-acceptance)) | Passing `--identity` |
| `alcove terms apply` without `--consent-to-terms` | Exits 64 and changes nothing ([Applying an update](#applying-an-update)) | Reviewing the update, then passing `--consent-to-terms` |
| `alcove init` over an existing file | Fails closed rather than overwriting ([Initialization](#initialization)) | Deleting the file, or passing `--config-file` |
| Your partner's terms differ from yours | Exits 64 and writes `alcove.proposed-terms` beside the configuration ([When your partner's terms change](#when-your-partners-terms-change)) | Running the `alcove terms apply` command the error names, or having the partner send a terms update ahead of the run (`alcove terms update`, or `alcove update` on Alcove 0.9.0-beta.1) |

Two cases proceed unattended where an attended run would ask or tell a person:

- **Your partner's first payload columns** are taken without asking, and one line records them ([Your partner's first payload columns](#your-partners-first-payload-columns)).
- **The default STUN server.** On `webrtc`, a run that lists no STUN url and no TURN url over UDP uses the built-in default and warns ([STUN, and what it discloses](#stun-and-what-it-discloses)), and on a schedule that warning goes only to a log. Decide the disclosure when you set the schedule up: accept it, or set `stun` to a server of your own.

### Runs that overlap, and runs that wait

Both parties have to be running at once for an exchange to happen, on every channel: each side waits at the rendezvous only for its own budget -- `--peer-timeout`, or the transport's default where the field is unset -- and then gives up. Agree on the cadence and the window with your partner, with a margin for a late start on either side.

Two runs of the same exchange must not overlap: they share one key file, whose secret each rotates, and on `sftp` and `filedrop` one shared folder, which has to be dedicated to a single active exchange between exactly two parties ([Directory exclusivity](EXCHANGE_REFERENCE.md#directory-exclusivity)). A scheduler starts the next run on time whether or not the previous one has finished, so set an interval longer than the run's own waiting budget -- `--peer-timeout` defaults to one hour on `sftp` and `filedrop`, and a partner that never appears waits it out, and add 11 minutes where the run [starts the server](EXCHANGE_REFERENCE.md#on-demand-server-provisioning) -- or serialize the job with a lock so the scheduler skips a start while a run is still going. An outer timeout in the job line is a worthwhile safety check either way.

On `sftp` and `filedrop`, set a stable [`peer_id`](EXCHANGE_REFERENCE.md#connectionoptions) for a scheduled exchange: a protocol file a killed run leaves behind then becomes an immediate start-up refusal naming that file. It requires `timestamp_in_filename: true`, and a stable id makes this party's runs linkable to each other in the partner's logs. Neither party's id may fit the other's `peer_id` pattern, which usually comes from both setting the same `peer_id`. Each party then takes the other's hello for its own leftover, and the start-up refusal or peer timeout says so: give one side a `peer_id` with different text ([Fields in `peer_id`](EXCHANGE_REFERENCE.md#fields-in-peer_id)). If the partner's file transfer refuses a file name it has passed before, put [fields](EXCHANGE_REFERENCE.md#fields-in-peer_id) such as `%Y%m%d-%H%M%S` in `peer_id` or `--peer-id`, which Alcove fills in for each run; a crontab line writes each `%` as `\%`. Scheduled runs with `--retain-files` that reuse one folder need such fields: each run ignores the earlier runs' files by name, and a run that writes a name an earlier one used stops ([Directory exclusivity](EXCHANGE_REFERENCE.md#directory-exclusivity)).

On `webrtc`, a longer `--peer-timeout` is made of fresh connection attempts of about ten minutes, each a new registration with the coordination server, so a partner who starts at any point in it is met ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#connection-attempts)). The budget is checked as each attempt starts, so a partner whose offer arrives up to 30 s past its end can still be met. A partner that appears and then goes quiet is held to [`inactivity_timeout_ms`](EXCHANGE_REFERENCE.md#shared-options) instead: unless the configuration or `--inactivity-timeout` sets it, a wait of one hour that each sign from the partner that it is still working restarts during matching, and two minutes with nothing from the partner ends the run whatever the value is ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)). Teardown after a successful exchange inherits neither budget and is bounded separately.

A rendezvous that finds a partner hello already in the folder and never gets an answer behind it fails well inside the timeout, naming the file: the shape a run killed outright leaves. Recovery: [Directory exclusivity](EXCHANGE_REFERENCE.md#directory-exclusivity).

### Logs, and what the exit code tells the scheduler

Diagnostics go to `stderr` and the result to `stdout`, so capture what you need. `--log-file PATH` appends timestamped lines to a file Alcove creates owner-only, whose parent directory must already exist ([Logging](#logging)); its error-level lines also go to `stderr`, which is what the [cron recipe above](#scheduling-the-run) mails. `--log-level error` or `silent` discards the notices a schedule depends on, including the over-permissive key-file warning and the expiring-soon advisory; `silent` also discards the notice of a transport that did not finish closing, which reaches no other channel. A supervising process can read structured events on file descriptor 3 with [`--event-stream`](#machine-readable-event-stream).

A supervisor acts on the [exit code](#exit-codes) alone, not on the log text; each code names one action, in that table's last column. Only 69 is retried, a small fixed number of times before the failure goes to a person; 66 from `alcove exchange` waits for the input file. Every other failure code repeats on a retry, and re-running a 73 conducts a second exchange.

#### How long a run waits before it exits

Every file the run writes to a path (the result, the exchange record, the receipt) is written and waited for with no time limit. Two waits are bounded, and after them the process returns within three seconds:

- **The transport closing**, at a per-channel ceiling, after the run has reported its outcome. A close that reaches the ceiling costs only the wait: Alcove states on stderr, at error level, how long it waited and what was still open, and the exit code stays the exchange's own. On a shared-folder or SFTP exchange that deletes its protocol files, it also tells you to check the exchange directory for any the abandoned close left there.
- **A result sent to `stdout`.** Alcove waits for the reader to take the last line, and gives up only after 60 seconds with none of the result leaving the process, so a slow reader is never cut off, only a stopped one.

The notice after an abandoned close says which of the run's files -- the result, the exchange record, the receipt, and a setup run's configuration -- are on disk. A configuration an [online invitation](#online-invitation) or [acceptance](#online-acceptance) lost earlier is reported where it happened, by its own warning and exit 73.

A reader that stopped, or one that closes the pipe before the last line (`| head -1` on a result past the pipe's buffer), ends the run with exit 73: the result partly delivered, the record and receipt written, and anything the run would have saved after the result (a `--save` configuration and key file) unwritten and named as skipped. Do not re-run it.

If something inside the process still holds it after the three seconds, Alcove names the kinds of resource still open on stderr and exits with the status the run already reached; report that line as a fault. After a run that reported encrypting or matching made no progress, the step that stopped is what holds it, and Alcove exits without that line.

### Windows Task Scheduler

The same rules apply under the Task Scheduler, with the account the task runs as in place of the cron account: it must own `.alcove.key` under an owner-only ACL, own the working directory, and reach the program -- by its full path, or by having it on that account's `PATH`. The equivalent of the daily cron line above, run in Command Prompt, which assumes Alcove is on the task account's `PATH` (name it by full path there otherwise):

```cmd
schtasks /Create /TN "alcove exchange" /SC DAILY /ST 02:00 /TR "cmd /c set NoDefaultCurrentDirectoryInExePath=1&& cd /d C:\alcove\agency-b && alcove exchange input.csv ./"
```

`set NoDefaultCurrentDirectoryInExePath=1` has `cmd` look for `alcove` on the `PATH` only, not in the folder it changes to. Leave no space before the `&&` that follows it.

For a folder or arguments holding a `'`, or a task that needs a start date, register the task from PowerShell with `Register-ScheduledTask` instead, as the web app's [command-line export](MANAGED_EXCHANGE.md#exporting-to-the-command-line) does: `schtasks` stores a `'` in `/TR` as `"`, and reads a `/SD` date in the machine's own date format ([why](spec/MANAGED_EXCHANGE_SCHEDULE.md#the-command-line-exports-scheduled-lines)).

An exchange folder that lives on a Windows network location -- a mapped drive, a UNC path, or a DFS namespace -- is not bind-mountable into the container by its drive letter: the container reaches it through a CIFS volume instead, which the Windows shared-folder setup script provisions with the ownership the image needs (see [The user the image runs as](RUNNING_THE_CONTAINER.md#the-user-the-image-runs-as)).

The command the setup script prints for a later run is several lines, which a `cmd /c` line cannot hold, so save it in a file and schedule that file.

`Setup-AlcoveFileDrop.ps1` prints PowerShell. Save it in a file such as `C:\alcove\run-exchange.ps1`, add `exit $LASTEXITCODE` as its last line so that the task reports the exchange's exit code, and create the task from Command Prompt:

```cmd
schtasks /Create /TN "alcove exchange" /SC DAILY /ST 02:00 /TR "powershell -NoProfile -ExecutionPolicy Bypass -File C:\alcove\run-exchange.ps1"
```

If the task cannot find `docker`, make the first line of the saved file one that adds the folder holding `docker.exe` to the `PATH`; for Docker Desktop, `$env:PATH += ';C:\Program Files\Docker\Docker\resources\bin'`.

`cmd_Setup-AlcoveFileDrop.cmd` prints Command Prompt lines. Save them in a file such as `C:\alcove\run-exchange.cmd`, writing each `%` in a folder name as `%%`. If a folder name has a non-ASCII character, such as an accented letter, save the file as UTF-8 and make `chcp 65001 >nul` its first line. A batch file ends with the exit code of its last command, so it needs no added line.

```cmd
schtasks /Create /TN "alcove exchange" /SC DAILY /ST 02:00 /TR "C:\alcove\run-exchange.cmd"
```

Docker has to be running when the task starts, and Docker Desktop runs only while its user is signed in. On Windows 11 the PowerShell form completed an exchange when the task was started with `schtasks /Run` while its account was signed in. The Command Prompt form has not been run on Windows.

## Checking a network shared folder

```sh
alcove doctor probe
alcove doctor mount DIRECTORY
```

`doctor` checks a shared folder before an exchange is attempted, in the two places the answer can differ:

- **`doctor probe`** asks the SMB server directly over TCP, with nothing mounted: whether the name resolves from inside the container, whether port 445 is reachable, whether the credentials are accepted, whether the share and the folder open, and whether a file can be created, renamed, and deleted there.
- **`doctor mount`** checks an already-mounted directory as the kernel presents it -- the operations Alcove's rendezvous is built on, which a share can refuse after passing every network check.

On [Windows without a container](NATIVE_INSTALL.md#check-a-network-shared-folder), run `doctor mount` alone, on the folder's network path: the probe needs `smbclient`, which the image includes.

In the image, run both: the probe leaves a marker file and the mount check looks for it, which establishes that both point at the same directory. A wrong server, share, or subfolder (a DFS path is the usual cause) is caught there. A subfolder that is a DFS link fails the probe itself, before anything is written to the share.

Neither mode changes anything on the share beyond its own working files. The probe removes every file it creates except the marker, and sweeps any `alcove-probe` working file already present; the mount check consumes the marker and removes the rest. On a share that refuses deletes, or a connection that dies mid-run, an `alcove-probe-*.tmp*` file can remain until the next run ([cleanup limits](spec/CLI_DOCTOR.md#cleanup-limits)).

Stopping a probe with `Ctrl-C` or `SIGTERM` makes it clean up first, which takes up to 8 seconds. Give a supervisor at least that between stop and kill: `docker stop`'s default 10 seconds is enough, and a lower Kubernetes `terminationGracePeriodSeconds` or kill timeout is not. A probe killed sooner leaves its credentials file in an `alcove-doctor-*` directory under `/tmp`, which `docker run --rm` discards with the container.

### Inputs

`doctor probe` takes its connection details from the environment, not from flags, so the password never becomes an argv value that any process listing on the machine can read:

| Variable | Meaning |
| -------- | ------- |
| `SMB_SERVER` | Server name or address (required) |
| `SMB_SHARE` | Share name -- the first path component only (required) |
| `SMB_USER` | Account username (required) |
| `SMB_PATH` | Subdirectory under the share the exchange runs in; omit to run the checks against the share root itself |
| `SMB_DOMAIN` | Account domain, for a domain account |
| `SMB_PASS` | Account password |
| `SMB_DIALECT` | `SMB3`, `SMB2`, or `NT1` to pin a dialect; omit to negotiate |
| `SMB_MARKER` | Filename of the marker to leave for `doctor mount`; omit to skip it |
| `SMB_TOKEN` | Per-run value written into the marker; omit to skip the cross-check |

`doctor mount` takes the mounted directory as its argument and reads `SMB_MARKER` and `SMB_TOKEN` for the cross-check; without them it runs its other checks and reports the cross-check as skipped. A missing required variable, or one whose value could change what a command means (a path separator in the server or share name, a line break in a credential, a marker or token that is not a plain identifier), is a usage error and exits 64 with no verdict printed -- the checks never ran.

### Output

Each check prints a line on stderr -- `OK:`, `WARN:`, `FAIL:`, or `SKIP:` -- with `MEANING:` and `ACTION:` lines under anything that needs one, then a summary line. The lines are plain, with no timestamp, level, or command name, so they can be passed on as written; `--log-file` captures them, and `--log-level` governs them (`silent` prints none, leaving the exit code). A `WARN:` does not stop an exchange; it names something worth knowing, such as a share that works only with `--lockless-rendezvous` or one nearly out of space. Change what the `ACTION:` lines name and run the command again. After a failure, every later check prints `SKIP:`, with the shared reason printed once.

`--json` prints the verdict as one line of JSON on stdout instead of the check lines. Either way the exit code states the verdict ([Exit codes](#exit-codes)). Every field, the schema version, the vocabularies, each mode's check list, and the exit-code mapping: [docs/spec/CLI_DOCTOR.md](spec/CLI_DOCTOR.md).

## Checking the relay of a WebRTC exchange

```sh
alcove relay check
```

`relay check` tests whether this host reaches the relays a [WebRTC exchange](#webrtc-exchanges) uses -- the TURN relay a run allocates on, and each WebSocket relay a run dials -- so a network that blocks one is found at setup. Run it after `alcove invite` or `alcove accept` has written the configuration and key file; it takes the same `--config-file` and `--key-file` a run takes, and sends each relay what a run sends it: the TURN relay the credential derived from the exchange's shared secret, or the entry's own `username` and `credential`; a WebSocket relay the proof a run makes from that secret.

- **It reads the configuration first.** It checks only the settings it uses -- the connection, its relays and their `@path` references -- and not the signing key file, the SFTP credentials, or the `server.provision` credentials. A reference it uses and cannot read is refused (exit 64) before it signs in to a [`key_store`](EXCHANGE_REFERENCE.md#key-store), and `alcove relay enroll` reads the configuration the same way. Each refusal below is refused (exit 64) before the sign-in too, and where `relay check` does sign in, it first prints a line on stderr naming Vault.
- **It runs only when you name it.** `alcove doctor probe` and `alcove doctor mount` contact no relay. These are refused, exit 64, with nothing contacted: a configuration whose channel is not `webrtc`; one with no relay (no `turn` entry, no `websocket_relay`, and no turn or websocket url in [`invitation_relay`](EXCHANGE_REFERENCE.md#connectioninvitation_relay)); one whose every relay url [`allowed_relays`](#using-only-the-relays-you-choose) leaves out; and one that lists a WebSocket relay and sets no `role`, since the proof names your side's role.
- **It contacts no host a run does not contact.** A run allocates on the first TURN url it lists ([RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator)), so the check asks that TURN relay alone. A run dials every WebSocket relay it lists, so the check asks each of them. It enrolls at the registrar your partner's invitation names only where a run would ([RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)). It does not contact later TURN urls, your own [`relay_registrar`](EXCHANGE_REFERENCE.md#connectionrelay_registrar), or any coordination server.
- **It mints first where a run would.** For a `turn` entry naming Cloudflare that a run mints, it first prints that it asks Cloudflare for a credential and that Cloudflare learns this device's network address, then mints one as a run does and checks the relay Cloudflare's answer names. Each refusal above comes before that request; an entry naming Cloudflare counts as a relay on `turn.cloudflare.com`. A refused mint stops the check with the run's message, and so does an `allowed_relays` that leaves out every url Cloudflare's answer names, which states that only Cloudflare was contacted.
- **It names the hosts first.** It prints the hosts it will contact -- the first TURN url with its transport and source, each WebSocket relay and its source, and the registrar where a run would enroll -- noting that whoever runs each learns this device's network address, then each configured host it will not contact, with the reason. This statement goes to stderr or the `--log-file` at every `--log-level`, with or without `--json`.
- **It enrolls first where a run would.** It enrolls the exchange's relay key at the invitation's registrar with no token, as a run does just before it connects, and prints `OK:` with the lapse the registrar states, or `FAIL:` with the registrar's answer and the action to run the check again and, if it keeps failing, ask your partner whether the registrar is up; where no connection was made to the registrar, the action names its host and port to open outbound access to. A run goes on without the enrollment, but the invitation's relay refuses the run's credential until either of you enrolls the exchange there. A failed enrollment does not stop the check: the relay is still asked, and where it then gives no address, its line names the failed enrollment as the likely cause. A registrar a run would not enroll at prints `SKIP:`.
- **The first TURN url alone is asked.** The check gathers relay candidates for that url alone, under one time limit, and prints `OK:` when the relay gave an address, or `FAIL:` with `no relay candidate gathered`, what it means, and what to do. Each later url prints `SKIP:`, which does not block the result; to check one, list it first under [`turn`](#turn). A later url from Cloudflare's answer to an entry naming Cloudflare prints no `ACTION:`: the entry names no url to reorder.
- **A `turn:` url is asked over UDP, then TCP**, as a run does, so its `OK:` does not show that UDP gets through. `?transport=tcp` is asked over TCP alone, and a `turns:` url over TLS.
- **A `FAIL:` says why where the relay's answer does.** A relay that refused the credential, and one this host did not reach, each print what that means and what to do. A TURN relay that refused the credential prints that it did, rather than the time limit. A relay not reached prints `not reached (error 701)` as soon as the gathering ends on it, rather than waiting out the time limit; a TURN relay this host did not reach, and a WebSocket relay to which no connection was made, name the host and port to open outbound access to and, if this host already has that access, say to check the url of your own relay, or to ask your partner whether a relay their invitation names is up. A WebSocket relay your partner's invitation names whose host name did not resolve, whose connection opened and then closed, or that gave no answer within the time limit, says to ask your partner whether it is up and its url is right. On a `turns:` url, a relay certificate this host does not trust prints the same line as a relay not reached; on a network that intercepts TLS, set the `NODE_EXTRA_CA_CERTS` environment variable to the path of its certificate authority's file (in a container, mount the file read-only and use its path there). Any other failure says its reason is not reported, with the remedy in [When a WebRTC exchange does not connect](#when-a-webrtc-exchange-does-not-connect). A relay that takes enrolled keys refuses a derived credential until the exchange's relay key is enrolled: at the relay your partner's invitation named, the check's own enrollment does that where the invitation names a registrar; at your own relay, [`alcove relay enroll`](#registering-the-relay-key-at-your-relay) does.
- **Each WebSocket relay is asked whether it admits the run.** The check opens two connections to the relay through the client a run uses, each presenting the proof a run presents, and closes both once the relay answers. It does not wait for your partner, so it shows that the relay accepts this exchange, not that the exchange would pass through it. Its line is `OK:` where the relay admitted the proof, or `FAIL:` with one of four answers: not admitted, with what the relay's refusal means and what to do; its TLS certificate did not verify, which on a network that intercepts TLS means Alcove does not trust that network's certificate authority (set `NODE_EXTRA_CA_CERTS` to its file's path); not reached; or not an Alcove WebSocket relay. Where your partner is already waiting at the relay, the check takes their place in the pairing for a moment, and their run dials the relay again.

The output and exit codes are those of the other checks ([Output](#output)): a `FAIL:` exits 78, a failed enrollment included, and a `SKIP:` alone exits 0. A check that exits 78 prints its lines at `--log-level=warn` and `error` too. `--json` gives each WebSocket relay's answer and refusal code on its own check, and each `FAIL:` its remedy in the form [`alcove check --relay --json`](#checking-a-configuration-before-a-run) gives it. The `--json` fields: [docs/spec/CLI_DOCTOR.md](spec/CLI_DOCTOR.md#the-relay-check).

## Checking the Vault key store

```sh
alcove doctor key-store --config-file alcove.yaml
```

`doctor key-store` checks the Vault or OpenBao secret a configuration's [`key_store`](EXCHANGE_REFERENCE.md#key-store) block names, so a wrong role, secret, or policy is found at setup rather than by a scheduled run. Run it in the pod a run uses, as the same service account ([Keeping the key in Vault](RUNNING_THE_CONTAINER.md#keeping-the-key-in-vault)). It prints one line per check:

- **Sign-in.** It signs in to Vault with the pod's service account token, as a run does. A refused sign-in, a Vault this host does not reach, and a Vault certificate this host does not trust each print `FAIL:` with what to do, and the two checks below print `SKIP:`.
- **Read.** It reads the secret, as a run does before it connects. A policy that does not allow the read, a secret with no key in it, a secret with no `key_file` field, a `key_file` field that is not JSON (as when the `@` of `key_file=@PATH` was left out), a key that Alcove cannot read, and a key a newer version of Alcove wrote each print `FAIL:` with what to do.
- **Write permission.** It asks Vault, through `sys/capabilities-self`, whether this run's token may write the secret, and writes nothing. Where the secret holds a key, the run's write is the `update` each rotation makes; where it holds none, it is the `create` that stores the first key. A policy that does not grant it prints `FAIL:` naming the capability and the path to grant it on. Where Vault refuses to answer, the line prints `FAIL:` saying the permission is not known, and the role's policies need `update` on `sys/capabilities-self`.

The check writes nothing to the secret. A configuration with no `key_store` block is refused, exit 64, with nothing contacted.

The output and exit codes are those of the other checks ([Output](#output)): a `FAIL:` exits 78. Vault's own error text appears on the `FAIL:` line and not in `--json`. The `--json` fields: [docs/spec/CLI_DOCTOR.md](spec/CLI_DOCTOR.md#the-key-store-check).

## Signing key fingerprint

```sh
alcove signing fingerprint [--identity-file PATH] [--identity STRING] [--config-file PATH] [--force] [--json]
```

Print the fingerprint of this party's signing key, making the key on first use: the long-lived key behind a signed receipt, which a partner pins once ([Receipt signing keys](SECURITY_DESIGN.md#receipt-signing-keys)). An invitation you create states it ([Offline invitation](#offline-invitation)).

Creation is announced on stderr, with what the key signs with. Where the Node running the command signs with ML-DSA-87, as in the default image, a new key signs with ECDSA P-256 and ML-DSA-87. Where it cannot, as in the `-fips` image, it signs with ECDSA P-256 alone. The identity string bound into the certificate comes from `--identity`, or from `linkage_terms.identity` in the configuration; once a key exists, `--identity` is ignored without `--force`. A label containing a control character, one of the nine Unicode text-direction formatting characters, an unpaired UTF-16 surrogate, or a PEM or OpenSSH private-key block, or longer than the linkage terms allow, is refused. The direction marks `U+200E`, `U+200F`, and `U+061C` are admitted.

### Where the signing key lives

Your signing key is the private key that signs a receipt of each exchange, so someone else can check later what you and your partner agreed. It is optional: an exchange that does not sign still writes its own record. A partner who signs refuses a partner who does not.

`alcove signing fingerprint`, `alcove invite`, `alcove accept`, `alcove exchange`, and `alcove record verify` find it in the same place, the first of these:

1. **`--identity-file`**, on the commands that take it.
2. **`signing.identity_file`** in the configuration, relative to the configuration's folder.
3. **Your signing folder**: `~/.config/alcove/alcove-signing-identity.json` on Linux and macOS (`$XDG_CONFIG_HOME/alcove` where that is set), `%LOCALAPPDATA%\alcove\alcove-signing-identity.json` on Windows, and in the container image the folder mounted at `/run/signing`. The command that makes your signing key creates the folder on your own machine, readable by your account alone; the image never creates `/run/signing`.
4. **Beside your configuration**, as `.alcove-signing-identity.json`: in the image with nothing mounted at `/run/signing`, and wherever no signing key is in your signing folder and one is here. In the image with nothing mounted, `alcove signing fingerprint` says once, when it creates the key, that a folder of its own at `/run/signing` is optional and that you can mount one and move the file into it, renamed to `alcove-signing-identity.json`; a run there names the file on a line of its own (`signing with` for a signing run, `checking this party's certificate against` for `alcove record verify`) and does not warn. Elsewhere each run that uses it warns that it is beside your configuration and not in your signing folder.

Three commands make a signing key: `alcove signing fingerprint`, and, where there is none, `alcove config set signing.mode=certificate` ([Turning on signed receipts](#turning-on-signed-receipts)) and `alcove accept` when you take its offer at a terminal ([Signing at acceptance](#signing-at-acceptance)). The refusals below are the same for all three; where one applies to the key `alcove accept` would make, it makes no offer and says why.

A file `--identity-file` or `signing.identity_file` names that is missing is refused, or created there by a command that makes the key, and never replaced by the default one. In the image, with nothing mounted at `/run/signing` and no configuration, `alcove signing fingerprint` refuses (exit 64) and writes nothing, since the container's own folders are lost when it ends. Where the file beside your configuration is inside a folder your `filedrop` connection shares, your partner could read its private key, so `alcove signing fingerprint` refuses (exit 64) to create or regenerate a key there and writes nothing: keep it in your signing folder (in the image, mount a folder at `/run/signing`), or name a path outside the shared folder with `signing.identity_file` or `--identity-file`. Only the paths your configuration names are compared, so a shared folder you reach at another path is not recognized. In any other `filedrop` exchange, a command that makes the key beside your configuration therefore names that folder on stderr. If it is the folder you share with your partner, delete that key and make another outside the folder. A path you name is written where it names, inside the shared folder included, except in the image with nothing mounted at `/run/signing`: a path you name under `/run/signing` there is refused (exit 64, nothing written, no key made) because the file would be lost when the container is removed, so mount a folder at `/run/signing` or name a path in a mounted folder. Where your signing folder and the configuration's folder each hold a different key, each run warns, naming both.

```sh
alcove signing fingerprint --identity "Agency A, a@agency-a.gov"
```

```yaml
signing:
  mode: certificate
```

In the image, give the signing key a mounted folder of its own at `/run/signing`, separate from the key file's, which must be writable for the shared secret's rotation. Only those three commands write the key, so the directory needs to be writable only for the creating run, and for a regeneration, and can be mounted read-only after ([Mounting the signing key](RUNNING_THE_CONTAINER.md#mounting-the-signing-key)). Keep it on durable storage: losing the file means a new key with a new fingerprint, which every partner who pinned the old one refuses until they trust the new one on their side, from their refusal of it. Never put it in a directory your partner syncs into. A `~`-relative path is expanded. If you already hold a signing key file, name it, or move it into your signing folder, rather than creating a second, which every partner would have to pin again. Custody requirements: [Custody and persistence](SECURITY_DESIGN.md#custody-and-persistence).

### The identity bound into the certificate

Bind the identity that matches `linkage_terms.identity` in your configuration: a partner verifies a receipt against the identity in the agreed terms, so a certificate bound to any other string signs receipts the partner rejects. Binding a divergent one warns and proceeds, since this command sends nothing, and so does every later invocation while the two differ; the fingerprint on stdout is unaffected. Reconcile them before you share the fingerprint. [`alcove exchange`](#signing-key-and-the-agreed-terms) refuses to run under a divergent pair.

### Regenerating

`--force` regenerates the signing key: a new key with a new fingerprint. It is the way to give a key that signs with ECDSA P-256 alone, which stays accepted, an ML-DSA-87 key as well: run it where the runtime signs with ML-DSA-87, as the default image does.

A new key costs you and your partners this:

- **One run with each partner who pinned the old key.** It stops on both sides, and shows your partner both fingerprints. Their run, which refuses the new key, sends none of their linkage keys or payload. Yours may already have sent your linkage keys in encrypted form, from which your partner cannot recover the values; it sends no payload. Once they have checked the new one with you, they trust it on their side (on the command line, `alcove config set signing.partner_fingerprint=FINGERPRINT`), and the exchange runs again. A scheduled run that meets the new key first is lost, so tell each partner before you replace the key. A one-off exchange in the web app needs a new invitation.
- **Your old receipts then verify only with the old fingerprint.** The command states it in its warning on stderr, which `--log-level error` and `silent` hide. Keep a note of it, and tell your partners to note it too ([Receipts signed with an earlier key](#receipts-signed-with-an-earlier-key)).

`--force` is also the only way out of a key bound to a label the linkage terms refuse; bind an admitted label with `--force --identity`. This version reads signing key files in the `alcove-signing-identity/v1` and `alcove-signing-identity/v2` formats, and writes v2. It reads a v1 file as it is, and only `--force` rewrites it. A signing key file a newer or an older version of Alcove wrote in a different format is refused (exit 64) by `signing fingerprint`, `exchange`, and `record verify --identity-file`, saying which, and naming the format found and the ones this version reads. A v2 file with an ML-DSA-87 key is refused (exit 64) where the runtime cannot sign with ML-DSA-87, naming the same replacement command as for an older file. For a newer file, the remedy is to run the newer version of Alcove that wrote it. For an older file, it is the command that replaces it, printed on a line of its own with the path quoted for a shell so that it pastes back unchanged: `alcove signing fingerprint --identity-file=PATH --force --identity=NAME`, with `NAME` the identity the agreed terms name (`linkage_terms.identity`). `record verify` finding it only through the configuration's `signing.identity_file` warns that the file could not be read and goes on without it.

`--force` over a file this version cannot load replaces it. The new key is bound to `--identity`, else to the name the file's certificate states where it can be read, is not blank or the placeholder, and the linkage terms could hold it, else to `linkage_terms.identity`. Before the file is replaced, a warning names it, says why it did not load, and says that `--force` makes a new key, and that partners who saved the old fingerprint must trust the new one. It also states the old fingerprint, where the file's certificate can be read and its signature verifies. A runtime that cannot verify ML-DSA-87, as the `-fips` image's validated module is not known to, checks a certificate that carries an ML-DSA-87 key by its ECDSA self-signature alone. Where no name is available, the command refuses (exit 64) without saying a replacement is under way and without writing a file, for example:

```text
Cannot replace the signing key at /home/me/.config/alcove/alcove-signing-identity.json: a newer version of Alcove wrote it, and it states no name this command can use. Nothing was changed. Run again with --force --identity "Name, Organization, contact".
```

### Output for a program

With `--json`, stdout holds one JSON line in place of the fingerprint alone, for a program that runs the command, such as the [console](CONSOLE.md#signing-a-receipt-and-noting-where-the-result-is-filed). It states the fingerprint and the name the key is bound to. For example:

```json
{"version":1,"fingerprint":"ODk...Q","boundIdentity":"Agency A"}
```

The line's fields and its version: [CLI_STDOUT_LINES.md](spec/CLI_STDOUT_LINES.md#the-fingerprint-line).

## Verifying a receipt

```sh
alcove record verify RECORD [INPUT_FILE] [RESULT_FILE]
```

Read a stored exchange artifact and report what holds up. It is read-only: it never modifies or re-signs an artifact. An exchange produces two, and this command verifies either or both:

- The **exchange record** (`alcove-record-<time>.json`), self-attested and unsigned. Verifying it is an internal-consistency check: it says nothing about the partner.
- The **signed receipt** (`alcove-receipt-<time>.json`), written when the exchange ran with `signing.mode: certificate`. This is the evidence that your partner agreed to the same terms: both parties' certificates, and their signatures over the agreed-terms hash and the run identifier. Beside these it holds a copy of the partner's linkage terms that no signature covers and verification re-derives the agreed-terms hash from. It does not show which data or how many records were sent, or when the exchange ran ([What a receipt proves to a third party](spec/SIGNED_RECEIPT.md#what-a-receipt-proves-to-a-third-party)).

`RECORD` may be either file; the command tells them apart by their format `version`. To check both artifacts of one exchange, name the exchange record as `RECORD` and pass the signed receipt to `--signed-record`, which also pairs the receipt to that run ([Pairing the receipt to one run](#pairing-the-receipt-to-one-run)). The verification keys are read from the record path with a `.keys.json` suffix, or from `--keys`; both parties' agreed terms from the `.terms.json` file the exchange wrote beside the record. An unrecognized `version` on any of these is rejected (exit 64).

**Re-supplied data.** The record holds salted commitments, not matched data, so pass the `INPUT_FILE` you contributed and the `RESULT_FILE` you kept, and the command opens every commitment: the sent payload, the received payload, and the pairing. Only **unmodified** files reproduce; a result re-sorted or re-exported in a spreadsheet does not. A duplicate identifier value is reported as a note. A received cell your partner committed as null reads back as an empty string and reports a received-payload mismatch; a note then names that as a possible cause, and the verdict stays a mismatch.

**Result size.** When the record's pairing opens against your result, the command recounts it against the record's stated size; a disagreement is a definite failure on its own line. Where no pairing stands behind the figure (no result supplied, nothing to open, or a count-only exchange), the size is reported as not checked; a record that states no size gets no line.

**Agreed-terms hash.** With both parties' linkage terms, the command re-derives the agreed-terms hash. Every exchange writes both parties' terms to `alcove-record-<time>.terms.json` (owner-only), so `alcove record verify RECORD INPUT_FILE RESULT_FILE` checks it with no other file. Either party's terms file works: if yours is missing, save your partner's copy beside the record, under your record's name with `.terms.json` in place of `.json`, and it gives the same verdict as yours. Your half comes from `--config-file` when you give one, and your partner's from the copy in your signed receipt, named by `--signed-record`; the terms file supplies each half they do not. Your partner's copy of the receipt works too, but it holds your terms rather than theirs, so with `--config-file` it also needs either party's terms file. Without both halves, the hash is reported as not checked, naming what would supply them: either party's terms file, or, if the exchange signed a receipt, your own copy of it with `--config-file`. A terms file that is unreadable, invalid, or larger than 1 MiB is reported on stderr and supplies nothing. Where the configuration or the receipt supplies a half, the terms file's copy of it is compared with that half, and a copy that differs gets an `agreed-terms file` line naming the file and the source it differs from, and fails the record's verdict (exit 65). The command reads the terms file only beside a record, never for a signed receipt verified alone. The web application's Verify page runs the same check on a record and the terms file, and also compares the terms file with a signed receipt loaded without a record.

- **Payload columns.** The hash covers the payload columns your exchange stated, read from the configuration's `metadata`, else from the re-supplied `INPUT_FILE` header, else from a `payload.send` as written. With none of those, the command warns that the hash will not match; re-supply the input or add the metadata block.
- **The configuration.** `--config-file` is never auto-loaded. A named file that is missing is a usage error; one that defines no `linkage_terms` is accepted for its `signing` fields, with a note.

With neither `INPUT_FILE` nor `RESULT_FILE` -- the third-party-auditor case -- the command checks the record's structure and version and reports each commitment as not opened.

**The verdict.** Each commitment, and the size line, **opened and matches**, was **not opened**, or **does not match**, rolling up to `VERIFIED` (everything checked and passed), `INCOMPLETE` (nothing failed, but some checks could not run), or `VERIFICATION FAILED`. The command exits 0 only on `VERIFIED`; a definite failure exits 65 (`EX_DATAERR`) and `INCOMPLETE` 66 (`EX_NOINPUT`). A failed opening reads "Either the exchange record was altered, or one of the files it was checked with is not from this exchange", since the two cannot be told apart. Where only the result size is at fault, the headline says the record's figure disagrees with the pairing it commits to. Without a signed receipt, the output says it checked no partner signature.

**A result file from another run.** When the failures fit a result a later run overwrote, the headline says so first (`VERIFICATION FAILED: the result file is not from this exchange record's run. Most often, a later run overwrote it.`), still exit 65. Supply the files from this record's run, which its `OUTPUT_FOLDER` keeps under the record's stamp ([The result file](#the-result-file)); if those are the files you gave, the record was altered. Exact conditions: [EXCHANGE_RECORD.md, Re-supplied files from another run](spec/EXCHANGE_RECORD.md#re-supplied-files-from-another-run).

### Verifying the signed receipt

For a signed receipt the command reports, per party: the **receipt signature** against the certificate the record holds, the **certificate identity binding** (its self-signature), what **anchors the certificate** outside the record, and the **asserted identity** against the identities of this exchange. Beside those it reports the **agreed-terms hash** and the **receipt-record pairing**. The **run identifier** is printed but not recomputed, since that needs the session key only the two parties held. The verdict rolls up the same way, prefixed `SIGNED RECEIPT`, with the same exit codes; a run verifying both artifacts exits with the worse verdict's code.

Each party's lines also state what it **signs with**: ECDSA P-256 alone, or ECDSA P-256 and ML-DSA-87. A party signing with both has each of its two checks cover both of its signatures. Where the Node running the command cannot verify ML-DSA-87, as the validated module of the `-fips` image is not known to, the ML-DSA-87 signatures are reported as **not checked**: the verdict stays `INCOMPLETE` (exit 66), and a line names where to check them ([SIGNED_RECEIPT.md, Verification in each case](spec/SIGNED_RECEIPT.md#verification-in-each-case)).

The partner's fingerprint comes from `--partner-fingerprint`, or from `signing.partner_fingerprint` in the `--config-file` (the flag wins), so an auditor given a fingerprint out of band needs no configuration. A config named for that key need define nothing else, and a `--config-file` path that does not exist is a usage error. A value that is not a fingerprint (an unpadded base64url SHA-256 digest, 43 characters) is a usage error. A fingerprint matching **neither** certificate is a failure.

#### Pairing the receipt to one run

Receipts of recurring exchanges between the same parties under the same terms hold the same agreed-terms hash and the same certificates, so both artifacts of a run hold a shared **run identifier**, compared when you name the exchange record. The pairing line reports:

- **from the same run** -- the same run identifier.
- **`DOES NOT MATCH`** -- different run identifiers: artifacts of two runs. A failure (exit 65), on its own line; a note points at the time stamp a run's record and receipt share.
- **no run identifier in the record** -- the record is of an exchange that produced no signed receipt. A failure.
- **not checked** -- no exchange record was named. The verdict stays `INCOMPLETE` (exit 66), even with both certificates anchored and the terms hash checked; name the record as `RECORD` and pass the receipt to `--signed-record`.

A receipt from a run with `--no-record` is always the **not checked** case, on any verifier ([Signing without an exchange record](#signing-without-an-exchange-record)). An artifact written before Alcove included the run identifier is refused on its format `version` (exit 64), naming the version this build recognizes.

#### A verified verdict needs both certificates anchored

`SIGNED RECEIPT VERIFIED` is reached only when something outside the record anchors **each** of its two certificates, and the pairing ran and passed. It names what anchored each, for example: `something outside the receipt anchors each certificate: the initiator's by your own signing key, and the responder's by a fingerprint you supplied`. Two sources anchor a certificate:

- **Your own signing key**, from `--identity-file`, else `signing.identity_file` in `--config-file`, else your signing folder or beside `--config-file` ([Where the signing key lives](#where-the-signing-key-lives)); the command computes the fingerprint itself. With none of them, your certificate is left unanchored and the verdict is `INCOMPLETE` (exit 66). Only the public half of the file is read, its certificate, and nothing is written, so a read-only mount works. A file named with `--identity-file` that matches neither certificate fails the run; one from the config is reported instead.
- **A fingerprint you supply.** Repeat `--partner-fingerprint` to give both signers' fingerprints, as a verifier who was party to no exchange does; a third value is refused. Each value anchors at most one certificate, and your own fingerprint given beside your key anchors only one.

An unanchored certificate is still checked against itself and the identities you supplied, which whoever assembled the record could satisfy with a certificate of their own. So anchoring one certificate says that party signed and nothing about the other: the command reports `INCOMPLETE` (exit 66), naming it (`Nothing you supplied confirms who holds the initiator's certificate`) and what would anchor it. With nothing anchoring either, it reports `nothing you supplied confirms whose certificates these are`, also `INCOMPLETE`. Pass your partner's fingerprint with `--partner-fingerprint`, or a `--config-file` that sets `signing.partner_fingerprint`. Trust model: [Pinned self-signed trust model](SECURITY_DESIGN.md#pinned-self-signed-trust-model).

#### Receipts signed with an earlier key

A receipt names the key that signed it, so one signed before you or your partner replaced a key verifies with the old fingerprint and fails with the new one.

- **Your partner replaced their key.** Pass their old fingerprint with `--partner-fingerprint`, which wins over the new one in your configuration.
- **You replaced yours.** Leave out `--identity-file`, and pass your old fingerprint and your partner's, each with `--partner-fingerprint`.

Take the old fingerprint from your own notes or from your partner. One read out of the receipt you are checking confirms nothing.

## From a quick exchange to signed receipts

A quick exchange run with `--save` leaves an `alcove.yaml` and a `.alcove.key` that [`alcove exchange`](#recurring-exchange) runs from. The saved configuration holds no `signing` block, so every run writes an unsigned [exchange record](spec/EXCHANGE_RECORD.md) and no receipt. These steps turn that partnership into one that produces signed receipts.

- **Both parties do it.** A partner still running unsigned presents no certificate, and your run stops at the setup step with exit 76, before you send any linkage key or payload. Their run may already have sent their linkage keys in encrypted form, from which you cannot recover the values. Agree on the change before either side makes it.
- **`alcove exchange` is what signs.** The receipt is bound to the session key the authenticated key exchange produces, which the quick exchange form does not have.

### Name this party

A receipt is signed under the name in the agreed terms. A quick exchange given `--identity` saved it into `linkage_terms.identity`; one that ran unnamed saved none. Set it, and tell your partner the value:

```yaml
linkage_terms:
  identity: "Agency A, a@agency-a.gov"
```

### Turn signed receipts on

```sh
alcove config set signing.mode=certificate
```

This makes your signing key if you have none, and prints where it is and its fingerprint ([Turning on signed receipts](#turning-on-signed-receipts)). Send your partner the fingerprint, so they can check it.

- **The key is made for the name from the step above.** A key you already have must be for that name too; otherwise the exchange is refused before it runs ([Signing key and the agreed terms](#signing-key-and-the-agreed-terms)).
- **One key serves every partner**, so keep it where your other credentials live. It is in your signing folder ([Where the signing key lives](#where-the-signing-key-lives)); `signing.identity_file` names another file. A second key has a second fingerprint for every partner to trust.
- **In the image, its folder is writable for this run only**; mount it read-only afterward ([Mounting the signing key](RUNNING_THE_CONTAINER.md#mounting-the-signing-key)).

A run that finds no key there is refused before it reaches the server (exit 64). If you lost the signing key file a partner pinned, they must trust your new fingerprint on their side, from their refusal of it. Leave `signing.partner_fingerprint` out of yours: accepting an invitation that states your partner's fingerprint writes it, and otherwise the first contact records it ([What the setup step authenticates](#what-the-setup-step-authenticates)).

### Run the first signed exchange

```sh
alcove exchange input.csv ./
```

With no `signing.partner_fingerprint` on file, your side pins the certificate it is presented, records the fingerprint in the `alcove.yaml` the command was given, and states the value and the file; the line also rides the [event stream](#machine-readable-event-stream) as `partnerCertificatePinned`. Nothing is asked interactively. Recording the pin needs the configuration file and its directory writable; on a read-only mount the run exits 64 before it connects ([Pinning the partner's certificate](#pinning-the-partners-certificate)).

#### What the setup step authenticates

The pin is authenticated by the channel the shared secret travelled: after a `--save` bootstrap, the SFTP server or shared folder's access controls; after `alcove invite` and `alcove accept`, the channel the invitation went over ([Pinned self-signed trust model](SECURITY_DESIGN.md#pinned-self-signed-trust-model)).

An invitation that states your partner's fingerprint pins it before the first run instead: `alcove accept` writes it into `signing.partner_fingerprint`, and the first exchange holds the presented certificate to it ([Your partner's signing fingerprint](#your-partners-signing-fingerprint)).

### Every run after it

A later exchange verifies the presented certificate against the pin and prints nothing on a match; it writes the exchange record, its verification keys, and the signed receipt. A different certificate ends the run before you send any linkage key or payload row, leaving `signing.partner_fingerprint` unchanged. A partner who made a new signing key, or moved between the command line and the web app without keeping its signing key file, is the usual cause. The refusal states both fingerprints. Check with your partner first: if they changed signing keys and the presented fingerprint is theirs, trust it with `alcove config set signing.partner_fingerprint=PRESENTED` and run again; if they did not, ask them to sign with the key whose fingerprint is pinned. Your own new invitation does not replace the pin.

A partner who presents no certificate also ends the run before you send any linkage key or payload. Ask them to sign: `signing.mode: certificate` on the command line, or **Sign a receipt** turned on under **Signed receipt** in the web app.

When your partner's run refuses your certificate, your run may already have sent your linkage keys in encrypted form, from which your partner cannot recover the values. It sends no payload. It reports which refusal it was, exits 76, and states the fix: turn signed receipts on with `alcove config set signing.mode=certificate` where they sign and you do not, or, where they pinned another fingerprint, point `signing.identity_file` at the key they pinned. If you changed signing keys, their run stopped too and shows them your new fingerprint: check it with them (the `alcove signing fingerprint` command in the message prints it), and once they trust it on their side, run again.

### Check a receipt

Keep the input file and the result file (`alcove-results-<time>.csv` with the record's stamp): verification re-supplies them.

```sh
alcove record verify alcove-record-<time>.json input.csv alcove-results-<time>.csv \
  --signed-record alcove-receipt-<time>.json \
  --config-file alcove.yaml
```

- **`--config-file` anchors both certificates**: yours from its `signing.identity_file` or your signing folder, your partner's from its `signing.partner_fingerprint`.
- **Naming the record as `RECORD` and the receipt as `--signed-record`** pairs the receipt to this run.
- **The agreed-terms hash** uses your terms from `--config-file` and your partner's from the receipt. For a receipt holding none, or your partner's copy of the receipt, which holds your terms, your partner's come from the terms file beside the record; without that file, the hash is not checked and the verdict is `INCOMPLETE` (exit 66).

Every line of the verdict: [Verifying a receipt](#verifying-a-receipt).

## Recovery

### Key lifecycle

A key file passes through four stages:

1. **Creation** - `alcove invite` or `alcove accept` writes a fresh `.alcove.key`, owner-only, with the invitation's short-lived secret ([CREDENTIAL_STORAGE.md](spec/CREDENTIAL_STORAGE.md)).
2. **Rotation** - `alcove exchange` replaces the token at the terms exchange that follows each successful authentication handshake, before the data exchange. If the write fails, the error is immediate and states whether running the same command again can recover or both parties must re-invite ([Out-of-sync tokens](#out-of-sync-tokens)).
3. **Loss** - both parties re-invite. A backup may be restored instead if it was made after the last exchange both parties completed, whose date the partner can confirm out of band; if in doubt, re-invite.
4. **Compromise** - follow [Compromise response](SECURITY_DESIGN.md#compromise-response).

With [`authentication.token_max_age_days`](EXCHANGE_REFERENCE.md#authenticationtoken_max_age_days) set, each rotated token is stamped with an expiry that many days out; without it, rotated tokens do not expire. Any token holding an `expires`, an invitation's secret included, is checked at load: an expired one aborts the run, naming the time and directing both parties to re-invite. A stamped `expires` is honored even after the field is removed. The expiring-soon warning and its effect on a schedule: [Cadence and the token's expiry](#cadence-and-the-tokens-expiry).

### Out-of-sync tokens

The two parties save the rotated token one after the other. The first to save also keeps the token the run started with, and removes it once its partner's next message shows the partner saved the new token too ([The previous secret](spec/SHARED_SECRET_ROTATION.md#the-previous-secret)). So a run that stops between the two saves leaves the first party ahead, and the next run heals it:

- **The first save fails.** Its partner has not changed its token: that run exits 69 and states the key file it could not write, and the next run after that is fixed normally succeeds. A write that fails only when the directory is flushed after the rename has already put the new token in that key file, beside the one it replaces, and the next run heals it as below.
- **The second save fails, or the run stops between the two saves.** The run whose save failed exits 69 and says to fix the key file and run again. When the partner reports that its save failed, the first party's run says so, says that this side kept the token the run used, and exits 69 too. Over WebRTC, an inviter whose save fails exits 77 and says to re-invite as below, since a one-off browser exchange keeps no token from before and the inviter cannot tell such an acceptor from one that keeps it; the exception is a run whose acceptor used the token it kept from an earlier stopped run, which shows it keeps one. An online `alcove invite` or `alcove accept` run exits 77 on every channel, since its responder keeps no key file after a failed save. A crash, a lost connection, or a power loss between the two saves leaves the same state.
- **Both saves succeed, and removing the token from before fails.** The run finishes, its results included, and warns that the token from before is still in the key file ([`previousSecretKept`](spec/CLI_EVENTS.md#warning-sources)); an earlier line on the terminal gives the cause. A later run replaces it. Where the key file could no longer be read, the next run is refused until it can be, and the warning states what to do first.
- **The next run heals it.** After a cut between the two saves, the next run with the same partner completes under the token the run started with, saves a new token on both sides, and exits 0. Both sides report the heal with a warning on the terminal and on the event stream ([`rotationHeal`](spec/CLI_EVENTS.md#warning-sources)), which asks you to check whether the exchange also runs from another copy if no run of yours stopped partway. Over WebRTC the first party to save is always the acceptor, and its next run looks for its partner under both tokens, so the two meet ([WebRTC rendezvous peer-id derivation](spec/KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation)). A WebSocket relay that holds the relay key of only one side's token cannot pair the two in this state ([A one-sided allocation](spec/WEBSOCKET_RELAY.md#a-one-sided-allocation)); where the run has no other path, it reports that your partner did not arrive, and both re-invite as below.

A configuration with a [`key_store`](EXCHANGE_REFERENCE.md#key-store) keeps the token in a Vault secret in place of the key file, and each case above reads the same with that secret in place of the key file. Its writes are check-and-set, so a write refused because another copy of this exchange changed the secret first is a failed save as above, exit 69, and the message says another copy may be running: stop that copy, then run again. A removal refused for the same reason does not fail the run, and its warning says the same: stop the other copy. A new invitation goes into the secret with `alcove accept`, which replaces the key in place; the run's Vault policy grants no delete, and none is needed.

Clock skew does not split the two: a token that expires during the run is refused before either party saves, and once the first has saved, the second saves whatever its own clock reads ([The rotation at the terms exchange](spec/SHARED_SECRET_ROTATION.md#the-rotation-at-the-terms-exchange)).

Some states the next run cannot heal, and those need a new invitation:

- **An older copy of the key file**, such as one restored from a backup or copied from another machine. Over SFTP or a shared folder, when the copy is within the rotation history the key file keeps ([the previous secret and the rotation history](spec/EXCHANGE_FILE.md#the-previous-secret-and-the-rotation-history)), the run from it exits 65 and says it is an older copy: run from your newest copy, or re-invite. Its partner's run exits 77 and says the other side connected with an older copy, no more than a stated number of rotations behind. An older copy than that gets the plain authentication failure. Over WebRTC the two do not meet, and the no-show names an older key file among its causes.
- **A damaged key file**, refused before the run connects (exit 64). It may still hold the only copy of the current token, so repair it if you can, and do not put an older copy in its place. If you cannot, move it aside, then re-invite.
- **A token that expired**, refused before the run connects.
- **A save lost to a crash or power loss after the partner relied on it.** The next key exchange fails, exit 77, which a supervisor does not retry ([Exit codes](#exit-codes)).

The error for a failed key-exchange authentication, an expired token, or a partner that ended the exchange says how to re-invite. The connection information is already shared, so recovery re-establishes only the shared secret, through the [offline invitation](#offline-invitation) pair:

1. **The inviting party removes its key file** (`.alcove.key`, or the `--key-file` path). The offline `invite` used below refuses to overwrite an existing one with a usage error (exit 64), so the out-of-sync token has to go before it will run.
2. **The inviting party runs `alcove invite`** -- the offline form, with no URL. Its pre-existing `alcove.yaml` supplies the linkage terms; the command writes a fresh key file and prints a new invitation to forward out-of-band. It leaves `signing.partner_fingerprint` in that configuration as it is.
3. **The partner runs `alcove accept INVITATION [INPUT_FILE]`**, which reuses their own `alcove.yaml` the same way and [takes the invitation's secret into their key file](#taking-a-new-invitation-into-a-kept-configuration), or writes one where they have none.
4. **Both parties run `alcove exchange`** before the invitation's `expires`, as for any [recurring exchange](#recurring-exchange).

Each side's configuration is reused, and only the secret is replaced. `--identity` renames neither side: each command runs under the label its configuration holds, and a flag is reported as having no effect or, where `alcove accept` checked the configuration's signing key against it, as used only for that check.

The [online invitation](#online-invitation) is not a recovery route: it refuses the existing configuration that recovery keeps.

A party that holds its configuration but no key file can instead re-provision with [`alcove exchange --invitation`](#provisioning-the-key-file-from-an-invitation), which replaces its step 3 and its run in step 4. Over a key file still in place that holds the key from another invitation, or that records no invitation and holds another secret, `--invitation` is refused, and the message names `alcove accept`, which takes the invitation into that key file as in step 3. Over the key this invitation provided, it runs from that key without writing it again.

#### A key exchange that stopped partway

Before its key exchange starts, `alcove exchange` records in the key file that a rotation is in flight; saving the rotated token, or a key exchange that fails authentication, removes the record. A run stopped between the two -- killed, out of power, or losing its connection -- leaves it, and the next run notes that an earlier key exchange began at the time it names and did not finish, so your partner may hold a token this key file does not. The next run usually completes it. If it fails authentication or never meets your partner, re-invite as above. An authentication failure with no stopped run is unexplained: confirm with your partner over a channel you trust before re-inviting. The note stops once a key exchange completes.

### Token loss

If a key file is lost, restore a backup only if it was made after the last exchange you completed; ask your partner when that was. Without one, reset as in [Out-of-sync tokens](#out-of-sync-tokens).

### Token compromise

Follow [Compromise response](SECURITY_DESIGN.md#compromise-response).

## Memory for a large exchange

Every exchange-running command (the quick exchange, `alcove exchange`, the online `alcove invite`, and an `alcove accept` that runs the exchange) logs one line before it contacts the server or your partner, stating the heap limits the matching and the input reading run under, the memory matching your input and holding it need, and the memory of the machine and the container. It is at `debug` when the run has enough and at `info` when it does not:

```text
memory: the PSI engine runs in a worker thread under a heap limit of 5.51 GB, and this process's main thread, which reads the input, under 4.40 GB; matching this run's 1,000,000 records needs about 0.67 GB and holding them as its input about 0.32 GB, with host memory 25.42 GB and no container memory limit
```

The run needs the two together: about 1.0 GB for an input of 1,000,000 records, and about 5.9 GB for 10,000,000. These figures are for four short columns a record; a wider input can need more memory than this, with no warning. What it has is the lesser of the machine's memory and the container's memory limit, and the matching alone is also held to the PSI engine's heap limit. How the need is computed: [FILE_SYNC_MEMORY.md](spec/FILE_SYNC_MEMORY.md#memory-a-psi-round-needs).

**When the run may need more than it has**, it warns before any network contact, naming both and what to change, and goes on. The warning is on `stderr` and, with `--event-stream`, under `memoryShortfall`. A run that does run out can end with exit 134 or 137. To avoid that:

- **Give the run more memory.** In a container, raise `docker run --memory` or remove it ([Giving a run more memory](RUNNING_THE_CONTAINER.md#giving-a-run-more-memory)).
- **Split the input** and run one exchange per file.

The run can warn again once your partner's record count is known, and in a single-pass exchange once it has gathered your distinct values, if either needs more than it has already told you.

**A message from your partner that needs more memory than is available when it arrives stops the run** (exit 64). Run it on a machine with more memory.

- **Over WebRTC, a message sent in parts that must be joined is checked at its first part**, and stops the run there only when its size alone is more than the run can hold.
- **Your partner is told** once the exchange is under way. If their run ends on a closed connection instead, tell them why.

How the need is computed: [FILE_SYNC_MEMORY.md](spec/FILE_SYNC_MEMORY.md#memory-an-inbound-frame-takes) and [TRANSPORT_BOUNDS.md](spec/TRANSPORT_BOUNDS.md#a-message-too-large-to-join).

**The [Windows install without a container](NATIVE_INSTALL.md)** starts `alcove` under the container image's heap limit.

**An `alcove` you run with your own Node.js** runs its main thread, which reads your input and does the run's bookkeeping, under the heap limit `node` starts with -- at Node's default, about 14 million records of a four-column input. Set the container image's larger limit for a large input:

```sh
NODE_OPTIONS=--max-old-space-size=19075 alcove exchange input.csv ./results
```

- **An input the heap limit cannot hold is refused** before the run connects (exit 64), stating the record count, the least heap it needs, the limit, and the `NODE_OPTIONS` line to set. At Node's default that is an input of more than about 550 million records ([FILE_SYNC_MEMORY.md](spec/FILE_SYNC_MEMORY.md#the-least-an-input-takes)).
- **Input from stdin or a pipe is checked once it has been read**, so a refusal comes only after the whole input has been read.
- **A heap option you give is kept**, and the memory line states it.
- **The figure assumes four columns a record**; an exchange that sends or receives many payload columns can run out of heap with no warning.

## Logging

Every command that produces diagnostic output - `init`, `invite`, `accept`, `exchange`, the quick exchange form, `signing fingerprint`, `relay`, `doctor`, and `record verify` - accepts `--log-level` and `--log-file`.

**Streams.** A command's result goes to `stdout`; every diagnostic, `info` and `debug` included, and the interactive prompts go to `stderr`. So `alcove accept --identity IDENTITY URL INVITATION 2>/dev/null > matched.csv` writes only the matched-records CSV to `matched.csv`. The result on `stdout` is an exchange's CSV (when no `OUTPUT_FOLDER` is given), the invitation token `invite` prints, the fingerprint value `signing fingerprint` prints, and the verdict `record verify` prints.

**`--log-level <level>`** is `silent`, `error`, `warn`, `info` (the default), `debug`, or `trace`, matched without regard to case; any other value exits 64, naming it, and so does an empty one. It governs every diagnostic once logging is set up, including the low-level lines from data cleaning and file handling. Two lines are outside it and never reach a `--log-file`: a usage error in the command line itself, and the last-resort line for an uncaught error (exit 1).

- **The outcome line.** A completed exchange ends with one line, without a timestamp prefix, at every level but `silent`, stating how many records matched, the absolute paths of the result and the exchange record, and whether the shared secret rotated, for example `exchange complete: 1,204 records matched, result written to /data/matched/alcove-results-2026-10-03T14-02-11-512Z.csv; exchange record written to /data/alcove-record-2026-10-03T14-02-11-512Z.json; shared secret rotated and saved to /data/.alcove.key`. A run in which nothing matched warns before it and still exits 0. A run a signal stops writes no outcome line. With `--event-stream`, the `result` event has the same count and path ([CLI_EVENTS.md](spec/CLI_EVENTS.md#result)).
- **The key-exchange line.** Once the key exchange completes, a run logs one line at `info` naming the suite the two parties negotiated, and whether it is post-quantum: `Key exchange: P-256 ECDH with ML-KEM-1024 (post-quantum)`, or `Key exchange: P-256 ECDH (not post-quantum)` where either party's runtime lacks ML-KEM-1024 or runs the FIPS variant. A suite-3 run is not an error. The `result` event names the same suite by its number, as [KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#suite-4-p-256-ecdh-with-ml-kem-1024) numbers them.
- **What it does not suppress.** The terms `accept` shows when it asks, the line recording the answer, and the SFTP host-key fingerprint shown with the [first-use trust](#sftp-host-key-trust) question reach the terminal at every level, since they go with a question. The line recording [your partner's first payload columns](#your-partners-first-payload-columns) is written at every level too.
- **The SSH handshake trace.** `--log-level trace` adds the SSH stack's diagnostics for an `sftp` connection under the context name `ssh`: the server's identification string, the algorithms each side offered and the ones negotiated, and the packet flow, roughly what `ssh -vvv` reports. It continues at one line per SSH packet, so give such a run a `--log-file`. The server's text is escaped before it reaches a terminal or file ([Console and log hygiene](SECURITY_DESIGN.md#console-and-log-hygiene)).

**`--log-file <path>`** appends log output to `<path>` instead of the terminal. Error-level lines -- a failed run's error and its next step -- also go to `stderr`, so a scheduler that reports `stderr` reports the failure; no other level does. `--log-file /dev/stderr` writes each line once. Each line has an ISO-8601 timestamp, so successive runs stay distinguishable. The parent directory must exist; a missing one is a usage error (exit 64) before any exchange work.

- **File permissions.** A log file Alcove creates is owner-only (mode `0600`; on Windows, an access list granting only your account), since at `debug`/`trace` it can record partner identity, linkage keys, and data categories. An existing file's permissions are left as they are.
- **macOS extended ACLs.** On a regular file named by its own path, Alcove clears any extended ACL before the first line. A terminal or pipe is written without that step, as is a `/dev/stdin`, `/dev/stdout`, `/dev/stderr`, or `/dev/fd/N` path that is the file `stderr` already goes to; any other such path to a regular file is refused ([the exceptions](spec/CREDENTIAL_STORAGE.md#macos-extended-acl-strip)). A file whose ACL cannot be cleared is refused (exit 64) before any exchange work. Inspect one with `ls -le <file>` and clear it with `chmod -N <file>`.
- **What is captured.** `--log-level` still applies, so `--log-level silent --log-file run.log` writes nothing. `alcove doctor`'s check lines are captured as their plain rendering. A multi-line diagnostic keeps its line breaks, with the timestamp on its first line. Results on `stdout` are not log output.
- **A file that stops taking lines.** When a write fails partway -- a full disk, a mount that went away -- the first failure is reported on `stderr` and the rest counted. Before the outcome, `stderr` gets a line stating how many lines the file is missing, and with `--event-stream` a `warning` event whose `source` is `logFileLoss` ([CLI_EVENTS.md](spec/CLI_EVENTS.md#warning-sources)). The exit code is the run's own.

Waiting budgets for unattended runs, `--peer-timeout` and `--inactivity-timeout`: [Runs that overlap, and runs that wait](#runs-that-overlap-and-runs-that-wait).

### Progress while a long run works

On a large dataset one matching operation can run for minutes with nothing sent or received. Three things report on it:

- **One line per completed operation**, on every run: an operation that takes at least a second logs a line when it finishes, stating the values it covered, how long it took, and the rate. It is an ordinary log line, so it follows `--log-file` and `--log-level`.
- **One live line** while an operation runs, naming the step and about how long that step has left, for example `Step 1 of 2, about 2 h 10 min left`, or `Key 2 of 3, step 1 of 2, about 40 min left` where the run matches on several linkage keys in turn. The time covers that step only, and is worked out from the run's own progress reports: until there are enough the line says `working`. If they stop, the line says `still working` in place of a time once the next one is a few minutes overdue. The count before the first step reads `Counting the values to send`. On a terminal too narrow for the whole line, its first words are left out. It is shown only when stderr is a terminal, no `--log-file` is given, `TERM` is not `dumb`, and the run is at the default `--log-level info` without `-v`. To turn it off -- for a screen reader, or a terminal that prints the cursor escapes -- give `--log-file` or set `TERM=dumb`.
- **While you wait for your partner**, the same live line shows, on a WebRTC run, how far your partner's current calculation has got, for example `Waiting for your partner: their current calculation is 40% done`, or `Waiting for your partner: their current calculation has started` when the figure is 0. The figure moves in uneven steps, starts again for each calculation, and is not shown while your partner sends data. On an SFTP or shared-folder run your partner sends no progress, so the line says only `Waiting for your partner`. It appears under the same conditions as the line above and is never logged.

Under `psi-c`, a completion line's figure is the values the round masks, not the matches.

Before the exchange itself starts, on a WebRTC run, the live line says `Reached your partner. Trying to connect to them` once your partner is online and until the connection to them opens or the attempt ends.
If the run then fails to connect, your partner was there, and the network between you is what to look at.
It appears under the same conditions as the live line above and is never logged.
A partner met only at a WebSocket relay, and an SFTP or shared-folder run, show nothing here.

### When the faster matching engine does not load

Alcove has two matching engines, a faster one and a slower one that runs everywhere. They give the same result, and your partner can use either.

When the faster engine is there for your system and does not load, the run uses the slower one and says so once, in a line that starts `Matching will be slower in this run` and ends with the reason the system gave. What to do depends on the reason:

- **On Windows without a container**, see [If matching is slow](NATIVE_INSTALL.md#if-matching-is-slow).
- **In a container image you built on another base**, a reason that names `GLIBC` means that the base's C library is older than the engine needs. Build on a newer base.
- **Anywhere else**, install Alcove or pull its image again. If the line comes back, [report it](https://github.com/georgetown-mdi/alcove/issues) with the reason.

On a system the faster engine is not made for, the run uses the slower one and does not say so. `--log-level debug` logs which engine a run uses, as `PSI crypto backend: native` for the faster one and `wasm` for the slower one.

### Machine-readable event stream

`--event-stream` emits newline-delimited JSON on **file descriptor 3**, one event per line, for a supervising process that needs structured progress and outcome rather than log lines. It is available on every exchange-running command -- the quick exchange, `alcove exchange`, the online `alcove invite`/`accept`, and an [acceptance that runs the exchange itself](#accepting-and-running-a-webrtc-exchange) -- and is off by default. An `accept` that runs no exchange, on either form, writes nothing to fd 3 ([When an acceptance runs the exchange](#when-an-acceptance-runs-the-exchange)); one that would run it and finds, before reading the input file, that the run needs more memory than it has writes the `error` event. A refusal for the main thread's heap limit alone writes nothing.

The events: a stage list up front; a stage event at each protocol step and a stage-end event with its duration; on a WebRTC run, a partner-progress event with the partner's progress through its current crypto operation while this party waits for it; an own-progress event with the step this party is on and about how long it has left, as the [live line](#progress-while-a-long-run-works) states them, sent with or without a terminal; a `warning` event per non-fatal warning, with a machine-readable `source` ([values](spec/CLI_EVENTS.md#warning-sources)); a metrics event (records processed, transport retries, reconnections); and exactly one terminal event, the last line:

- **`result`** on success: whether a result file was written, the count on a count-only run, the `deduplicate` values and resolved cardinality, and the key-exchange suite the run used.
- **`error`** on failure, with a category (`exchange`, `output`, `security`, `config`) and `exitCode`. Which exit code each `security` failure takes: [The security marker](spec/CLI_EVENTS.md#the-security-marker); what each code calls for: [Exit codes](#exit-codes). Which refusals come before the fd-3 check: [CLI_EVENTS.md](spec/CLI_EVENTS.md#file-descriptor). Every failure after the fd-3 check emits an `error` event, a refusal before the exchange starts included (a configuration that cannot be read, an unpinned SFTP host, a failed wake call). A signal exit and a crash outside every handler emit no terminal event, so a supervisor that reads none falls back to the exit status.

A run interrupted by a signal exits 130/143 with no terminal event, except a signal during the transport close after the outcome was reported. Nothing the close raises reaches the stream.

`stdout` and `stderr` are unchanged by the flag. Wire fd 3 to a pipe when you spawn Alcove (in Node, `stdio: ["inherit", "pipe", "pipe", "pipe"]`), or from a shell write it to a file with `3>events.ndjson`. With fd 3 not wired, the command exits 64 before any exchange work, naming that redirect. Framing, schema version, every field, and the category rules: [docs/spec/CLI_EVENTS.md](spec/CLI_EVENTS.md).

## Exit codes

Every `alcove` command exits with one of the following codes. The failure classes 64, 65, 66, 69, 70, 73, 76, and 77 follow the BSD `sysexits` convention. The last column names the one action each code calls for, so a supervisor such as cron needs nothing from `--event-stream` to choose.

| Code | Name | Meaning | What to do |
| ---- | ---- | ------- | ---------- |
| `0` | success | The command completed; for an exchange, any result was written. A warning on `stderr` may name housekeeping that did not finish, such as protocol files left in the exchange directory or a `--log-file` that stopped taking lines. | Nothing. Read any warning at your convenience. |
| `64` | `EX_USAGE` | Invalid caller input or configuration: a bad flag or positional, an unrecognized or repeated option, a missing, unreadable, or malformed config or key file, an unsupported channel, a shared folder path that names something other than a folder (`ENOTDIR`), including a folder an online `alcove accept` takes from the invitation ([Online acceptance](#online-acceptance)), an `OUTPUT_FOLDER` that names a file or cannot be created or written in, or fd 3 not wired for `--event-stream`. Also: a key file path the rotated key cannot be saved to; an offline `invite` or `accept` whose files cannot be written; an invitation expiry not in the future; linkage terms past the maximum invitation length; an installed SFTP library missing what the connection's deadlines depend on; an input column the run matches on with no value in any row ([A column with no values](#a-column-with-no-values)); an input the heap limit cannot hold, or a partner's message larger than the memory available ([Memory for a large exchange](#memory-for-a-large-exchange)); and a [server provisioning endpoint](EXCHANGE_REFERENCE.md#on-demand-server-provisioning) that refused its credential, redirected, or refused the request. Also a mid-run refusal whose remedy is a settings, directory, or terms change, including a partner terms change the run did not take on (see below). | Fix what the message names; do not retry unchanged. On a key file in a directory on a network mount, check the mount first: an `EIO` the up-front key-file check meets is reported as 64. |
| `65` | `EX_DATAERR` | From `alcove record verify`: a definite verification failure -- a commitment, signature, certificate binding, identity, terms hash, or pairing check did not match ([Verifying a receipt](#verifying-a-receipt)). From `alcove exchange`: the key file is an older copy than your partner's, such as one restored from a backup, which the partner showed in the key exchange; nothing was sent ([Out-of-sync tokens](#out-of-sync-tokens)). | From `alcove record verify`, alert: the receipt did not verify. From `alcove exchange`, do not retry: run from your newest copy of the key file, or re-invite. |
| `66` | `EX_NOINPUT` | A CSV file the command reads does not exist, or is a link whose target does not exist (`alcove init` exits 64 instead), such as a scheduled run's input that has not landed yet; or a shared folder that does not exist (`ENOENT`), refused at once, including a folder an online `alcove accept` takes from the invitation ([Online acceptance](#online-acceptance)). Nothing is sent. An input the command cannot check, such as one under a directory it cannot search, exits 69 instead. From `alcove record verify`: the verdict is incomplete, because an input a check needs was not supplied or could not be read; a run that also found a definite failure exits 65. | From `alcove exchange`, retry once the input lands, then alert if it stays missing; from `alcove accept`, run again with your own folders, or mount the shared folder at the path the message names; from `alcove record verify`, supply what the report names as not checked. |
| `69` | `EX_UNAVAILABLE` | A transport or availability failure: the exchange server, peer, or shared storage was unreachable, rejected an operation, or went silent, or the partner never arrived. Also a run whose encrypting or matching made no progress on this machine for 10 minutes; on Windows such a run ends with exit code 1 instead, with the same message on screen. Also, past the key exchange, a partner's messages that arrived faster than this side read them, over the bound on messages not yet read ([The inbound queue](spec/TRANSPORT_BOUNDS.md#webrtc-data-channel-inbound-bound)): a run on a less busy machine can complete. Also a server provisioning endpoint that could not be reached, answered that it cannot start the server (`500`, for example), or did not say within 11 minutes that the server is up, and an SFTP server it started whose port did not answer within those 11 minutes. A condition that does not clear reports 69 on every attempt ([Exit 69 on a shared-folder path](#exit-69-on-a-shared-folder-path)). From `alcove doctor`: something the checks depend on was unavailable, so nothing was established. Also a rotated secret either side could not save: before either party saved it, or after the first party saved it and kept the one the run used, which the next run heals. In an online `alcove invite` or `alcove accept` run, and for a WebRTC inviter that cannot tell whether its acceptor kept the one the run used, that second case still exits 77 ([Out-of-sync tokens](#out-of-sync-tokens)). | Retry up to a small fixed cap, then alert. A retry does not fix a password or key the SFTP server refused, or a folder that is not on it: do what the message says first. |
| `70` | `EX_SOFTWARE` | An internal fault in Alcove: a check on its own state failed. Nothing in your configuration or data is at fault, and a retry reaches the same refusal while conducting another exchange. | Report it with the message; do not retry. |
| `73` | `EX_CANTCREAT` | The exchange completed and a local write did not: the result file, an audit artifact, the configuration and consent records an online `invite`/`accept` writes, or the configuration and key a quick exchange with `--save` writes. Also a completed exchange whose rotated relay key your relay's registrar did not register. The data was exchanged. | Do not re-run; fix the local write the message names. |
| `76` | `EX_PROTOCOL` | The partner or the agreed terms refused the run: incompatible terms, an incompatible Alcove version, a malformed or unconsented frame or payload, or a signing certificate that is absent, unreadable, or not the pinned one. Also a partner whose run failed, whose own error states the cause, or was stopped by its operator, and a completed exchange whose result table could not be built from the partner's payload, after which a new run sends your records again. Also a partner whose messages arrived during the key exchange faster than this side read them, over the bound on messages not yet read, which no partner following the handshake sends; [The inbound queue](spec/TRANSPORT_BOUNDS.md#webrtc-data-channel-inbound-bound) names the two such cases that exit 69 or 77 instead. Also, on a WebRTC exchange, a partner that opened a data channel that can lose or reorder messages, which this side refuses before anything is sent. A refusal before the key exchange authenticated the partner -- an unreadable file-sync envelope version byte, an out-of-bounds WebRTC frame during the key exchange, a partner data channel that can lose or reorder messages, or a version hello sharing no version with this build ([KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange), The version hello, "A limit.") -- may come from the storage or network in between; check them when the partner reports no failure. | Do not retry; contact the partner. |
| `77` | `EX_NOPERM` | Authentication failed: the key exchange rejected the shared secret or the peer, or showed that the partner runs from an older copy of the key file, the SFTP server presented a host key other than the pinned one, at the first connection or later in the run, or the WebRTC coordination server's TLS certificate did not verify on this host. Also, in an online `alcove invite` or `alcove accept` run, the rotated secret could not be saved after the partner saved it or the partner could not save the one this side saved, and on a WebRTC inviter, the rotated secret could not be saved after an acceptor that may keep no earlier secret saved it. Also a relay registrar refusing the relay-owner token `alcove relay enroll` sent, or refusing to confirm the relay key an earlier run rotated to. | Do not retry, unless the message says to run the same command again: over SFTP, a message in the exchange folder ended the run before the two sides had verified each other, as can happen when a partner who invited you from the web app starts again ([Clearing an interrupted run](spec/FILE_SYNC_RUN.md#clearing-an-interrupted-run)). Otherwise, re-invite for the shared secret ([Out-of-sync tokens](#out-of-sync-tokens)); for the host key, confirm the new one with the server's administrator before you pin it, with no new invitation ([SFTP host-key trust](#sftp-host-key-trust)); trust the certificate authority the error names for the coordination server; run `alcove relay enroll --replace-relay-key` for the registrar ([Registering the relay key at your relay](#registering-the-relay-key-at-your-relay)). Treat an unexpected one as a possible security event. |
| `78` | `EX_CONFIG` | `alcove doctor`, `alcove check`, and `alcove relay check` only: the checks ran and found something to change before an exchange will work ([Checking a network shared folder](#checking-a-network-shared-folder), [Checking a configuration before a run](#checking-a-configuration-before-a-run)). | Fix what the checks found, then run them again. |
| `130` | interrupted (SIGINT) | Interrupted by `SIGINT` (Ctrl-C), 128 + 2. Before the exchange installs its signal handlers, and in a command that runs no exchange, the signal ends the process itself: a shell reports 130, a supervisor reading the wait status sees the signal. During the PSI crypto, an interrupt first finishes the current step (at most one encryption chunk, or the current match response piece). A second signal exits at once with this code, except on Windows, where it can end with exit code 1 ([details](spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon)). On `filedrop` and `sftp`, an interrupt also removes this run's files from the exchange folder; if that is still running after 2 seconds, a notice says it can take up to 3 minutes on a folder or server that does not respond. A second Ctrl-C then exits 130 at once and can leave those files, which [`--sweep-exchange-files`](#sweeping-a-stale-exchange-directory) removes on the next run. There, a run with a shared secret that is stopped after that secret is checked and before its exchange completes also tells your partner's run, which ends with exit 76 in place of waiting; this takes at most 3 seconds, or up to 10 where the run had already failed and was telling your partner so, and a second Ctrl-C ends it too. After stopping a quick exchange, tell your partner, whose run waits. | After an exchange, your data may already have been sent. Look for this run's `alcove-record-<time>.json`, or the note a stopped run leaves ([The run was killed](#exits-134-and-137-the-run-was-killed)); finding neither does not mean that nothing was sent. To run again, agree on a time with your partner. |
| `143` | terminated (SIGTERM) | Terminated by `SIGTERM`, 128 + 15. Outside the exchange's handlers, and in what the partner's run is told, as for 130. | Find out what stopped the run, then as for `130`. |
| `134` | aborted (SIGABRT) | Not set by Alcove: aborted by `SIGABRT`, as when Node.js runs out of memory. No result or exchange record is known to be on disk. A run stopped once it was about to send your data leaves a note that data may have gone out ([details](#exits-134-and-137-the-run-was-killed)). | Alert, and look for the note. |
| `137` | killed (SIGKILL) | Not set by Alcove: killed by `SIGKILL`, as when a memory limit or `docker kill` ends it. No result or exchange record is known to be on disk. A run stopped once it was about to send your data leaves a note that data may have gone out ([details](#exits-134-and-137-the-run-was-killed)). | Alert, and look for the note. |
| `1` | unexpected error | A last-resort code for an error that escaped every command handler. On Windows, also a run ended while a step of its encrypting or matching was still running, in place of the 69, 130, or 143 it has elsewhere. | Alert. On Windows, as for `130` where you stopped the run; as for 69 where its message says that it made no progress. |

A failure wrapped as a transport failure keeps its own class (64, 66, 70, 76, or 77); any other failure at the command boundary takes its own exit code or 69. 78 is set only by `alcove doctor`, `alcove check`, and `alcove relay check`; 130 and 143 by the exchange's signal handlers; 134 and 137 by the platform.

### Exit 64 mid-run: a refusal the next attempt repeats

Most 64s are caught before anything is dialed. A run that has already started reaches 64 too, when the refusal is decided by what was supplied, so the next attempt ends at the same place. **Do not retry a mid-run 64 unchanged.** The conditions:

- **The connection settings.** An SFTP exchange that uses up the reconnections `max_reconnect_attempts` allows. A WebRTC coordination-server address that could move the socket off the configured server, a peer id the server still reports as already registered after the run has retried it ([A connection the coordination server still holds](#a-connection-the-coordination-server-still-holds)), or a `key` the server rejects. A `retain_files` or `lockless_rendezvous` value the two parties disagree on.
- **The shared folder's state**, on `sftp` and `filedrop`. More than one hello, lock, or message file where one is expected; a peer hello left from an earlier run; a malformed control or message file; or two peer ids where one is a prefix-extension of the other. The directory must be dedicated to a single exchange between exactly two parties.
- **A channel bound the peer or server crossed.** A frame above the maximum frame size, a directory listing past its entry-count or filename-length bound, or a server-driven operation that made no progress within its liveness bound. The message names the next step.
- **Your partner's terms and yours differ, and this run did not take theirs on.** Apply the proposal the error names with `alcove terms apply`, or have your partner apply yours, then both run again; the terminal event's category is `config` ([When your partner's terms change](#when-your-partners-terms-change)).
- **The agreed terms name something this build cannot run**: a key element transform naming a standardization function this build does not recognize, or an algorithm other than `psi` or `psi-c`. Agree on terms this build can run, or move both parties to a version that includes them.
- **A row cannot be passed through the agreed terms**: a key element value above the per-value ceiling, or a row whose key strings cross the per-row bound with no declared fan-out producer. The message names the element, step, and row; bind the element to a shorter column, or shorten the field in your own standardization. Under single-pass, also a record contributing more candidates to one key than allowed, rows expanding past the width the terms account for, or datasets crossing the single-pass size ceiling.
- **A guard on Alcove's own use of the connection fired**, a fault in Alcove or its packaging: a session key of the wrong length, a value with no JSON representation handed to a send, a send or receive on a closed connection, or an installed WebRTC or SFTP dependency missing what the transport's close or deadlines depend on. A first dial that expires before that SFTP check runs fails with exit 69 instead, with a warning that the connection is left to the operating system. Report one with the message it printed.

### Exit 69 on a shared-folder path

A `file://` directory that exists but cannot be read or written exits 69: a refused permission on a network mount can still be settling, so the connect retries within [`max_reconnect_attempts`](EXCHANGE_REFERENCE.md#connectionoptions) and then reports the path, what named it, the reason, and the fix. Where access was refused (`EACCES`, `EPERM`), the fix is to give the account running Alcove read and write access to the folder; on a read-only mount (`EROFS`), it is to mount the folder writable; for a network path on Windows that fails with `UNKNOWN`, a code that stands for any Windows error with no name in Node.js, it is to check that the account has [its own sign-in to the share](NATIVE_INSTALL.md#check-a-network-shared-folder); for any other reason, it is to mount the folder so the process can reach it. Nothing is sent and nothing local is written. A permission that stays wrong reports 69 on every attempt, so the supervisor's retry cap is what stops the loop.

The message names what set the folder: the setting (`connection.path`, or `connection.inbound_path` or `connection.outbound_path` for a split pair), `--outbound-path`, or the `file://` URL. An `alcove accept` run that takes its folders from the invitation names the folder by its path alone; one from its kept configuration names it as `alcove exchange` does.

Two conditions on the path are refused on the first attempt, naming the path with the OS error code:

- **Nothing at the path (`ENOENT`)** exits 66: a typo, or a share not mounted yet. The message names the path and tells you to create or mount the folder, or correct what set it. Run again once the folder is in place, and alert if it stays missing.
- **The path names something other than a folder (`ENOTDIR`)** exits 64. The message tells you to correct what set it.

### Exits 134 and 137: the run was killed

A run that is killed, or loses power, writes no exchange record, even where it had already sent your data. Just before it starts sending, a run saves a short note, and removes it once its exchange record is saved, so a note left behind means that data may have gone out that no record shows. A run that completes but cannot save its record (exit 73) leaves the note too. The note names the time that run was about to send and the partner.

- **Where it is.** Beside the key file, as `.alcove.key.unfinished-run.txt` for a key file named `.alcove.key`. A quick exchange, or a run whose `key_store` keeps the key, leaves it in `OUTPUT_FOLDER`, or in the working directory without one, as `alcove-unfinished-run-<id>.txt`.
- **What to do.** Check that the run is not still going. If you keep an account of what you disclose, add that run to it. Then run the exchange again, unless that run ended with exit code 73 ([Exit 73](#exit-73-the-exchange-completed-a-local-write-did-not)).
- **What reports it.** The next run warns of it once and goes on, on the terminal and as an [`unfinishedRun`](spec/CLI_EVENTS.md#warning-sources) event, and [`alcove check`](#checking-a-configuration-before-a-run) names one beside the key file, as does the console when you open the configuration there. You need not delete it.

A run with `--no-record` leaves no note. What the note holds: [EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md#a-run-that-is-killed).

### Exit 73: the exchange completed, a local write did not

**Do not re-run a 73.** The data was exchanged; a repeat conducts a second exchange, re-sending this party's records, and does not perform the lost write. The conditions:

- **The result file could not be written.** The message names the folder. Fix it (a full disk, an unwritable directory, a revoked mount) before the next run, which is a fresh exchange. This run's results were not kept, so getting them takes a new exchange, which sends your data again: agree on it with your partner. A result streamed to stdout is lost past the hand-off (a truncated redirect on a full disk) without detection, and exits 0.
- **An audit artifact could not be written** -- the exchange record and its verification keys, or the signed receipt. Fix what blocked the write; the next exchange records normally.
- **An online `alcove invite` or `alcove accept` could not write its configuration.** The rotated key is on disk, so recreate the configuration rather than re-inviting. Where a file appeared at the configuration path, move it elsewhere first ([Online invitation](#online-invitation)).
- **A quick exchange with `--save` could not write the configuration or key file.** The result is written. Fix what blocked the write, or point `--config-file`/`--key-file` elsewhere, and set up the recurring exchange with `alcove invite`. The report names what became of each file; move or remove a configuration it left on disk, or `alcove invite` refuses to overwrite it.
- **An online `alcove accept` could not refresh a consent record, or an online `alcove invite` could not record the payload columns it observed.** The configuration stands, and the next run holds your partner to the older record, or to none.
- **Your relay's registrar did not register the rotated relay key.** The next run confirms the registration before it contacts your partner ([Registering the relay key at your relay](#registering-the-relay-key-at-your-relay)).
- **The result was not delivered**, so what the run saves after it -- a `--save` configuration and key file, or the payload columns an online `invite` records -- was skipped and is named beside the lost result. Your partner may have saved a recurring exchange this side did not: confirm with them before setting one up.

What failed is named on stderr and, with `--event-stream`, on fd 3: a lost result is the terminal `error` event with `category: "output"`, the persistence it skipped a `warning` before it, and every other condition a `warning` beside a terminal `result` ([Terminal-event guarantees](spec/CLI_EVENTS.md#terminal-event-guarantees)).

Cap automatic retries at a small fixed number of attempts -- three, say -- and then page an operator. Each attempt re-runs the exchange protocol against the same set from the start, and repeated exchanges against the same set are outside what the protocol's privacy guarantee is scoped to ([Threat model](SECURITY_DESIGN.md#threat-model)). 64, 65, 70, 73, 76, and 77 are outside that budget. For all but 77, no attempt after the first ends differently ([The internal-fault code](spec/CLI_EVENTS.md#the-internal-fault-code)). A 77 is worth another run only where its message says to run the same command again, which the exit code does not show, so a person decides.

**Other usage errors (exit 64).** For `alcove exchange`, a missing, malformed, or unreadable configuration or key file, including a malformed stored token. An unsupported channel or URL scheme: a `ws://` URL where none is accepted (the quick exchange and acceptance paths) or holding more than the server's location, an `http://` or `https://` address to `alcove invite` naming more than the web app's own address, a `webrtc` connection with no `role` or an undialable coordination-server address, an unknown scheme, or a malformed `file://` authority. An invalid connection option, such as a negative, fractional, non-numeric, or above-ceiling `--max-reconnect-attempts`, a `--server-port` outside `0..65535`, a reserved `peer_id`, or a `retain_files`/`lockless_rendezvous` contradiction. Failures during the exchange itself exit 69 unless they fall in another class above.

A single-value option given more than once -- `alcove invite --accept-timeout 60s --accept-timeout 120s`, or a repeated `--log-level`, `--log-file`, `--server-port`, `--peer-timeout`, or `--linkage-strategy` -- exits 64 (`--<flag> may be given only once`). Count flags (`-v`/`--verbose`) and boolean flags with their `--no-` forms may repeat.

An unrecognized option -- `--server-user` for `--server-username`, say -- exits 64 before any connection or file write, naming the closest option, and is reported ahead of a missing positional. On `invite`, `accept`, `init`, and `terms apply`, which take a positional that may begin with `-`, only a `--`-prefixed unknown token is rejected.

Running `alcove` with no arguments prints the common tasks and exits 64. A first argument that is a single word, names no existing file, and is not a command (`alcove exchnage in.csv`) exits 64, naming the closest command, rather than being taken for a quick exchange URL.

## See also

- [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md) - exchange specification format consumed by the CLI
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md) - authentication model underlying the invitation and recurring exchange flow
- [COMMUNICATION.md](COMMUNICATION.md) - communication channels (WebRTC, SFTP, filedrop) and supporting services
- [DEPLOYMENT.md](DEPLOYMENT.md) - operating the supporting services used by the CLI
- [DESIGN.md](DESIGN.md) - overview of the user journey and command table
