---
reader: An IT engineer whose organization creates the invitation
needs: "[Alcove installed](./cli-install.md), your input CSV, the terms you agreed on, and an SFTP directory, shared folder or WebRTC"
before: "[Agree on terms](./agree-on-terms.md)"
partner: "[Accept an invitation](./cli-accept.md)"
next: "[Schedule it](./cli-schedule.md)"
---

# Invite a partner

Write the agreed terms into a configuration, create the invitation from it, and run the first exchange with your partner.

## Set up and invite

### 1. Make a folder for this partner

Make one folder for this exchange, put your input file in it as `input.csv`, and run every command below from that folder. It will hold the configuration (`alcove.yaml`), the key file (`.alcove.key`) and each run's results. If your data is in a spreadsheet, save it as CSV first (in Excel: File, Save As, CSV), then open the saved file in a text editor and check that ID numbers and ZIP codes still have their leading zeros.

> [!WARNING]
> Keep this folder between runs, and run the exchange from one machine only. The key file changes after every run; if it is lost or a stale copy runs, both of you must start over with a new invitation.

### 2. Write the configuration

`alcove init` writes `alcove.yaml` from your file's columns and fills the connection block from the address you give it.

::: tabs channel

== SFTP

If you run the server, set it up first: [If you run the SFTP server](#if-you-run-the-sftp-server).

```sh
alcove init --identity "Northside Health Plan" sftp://alcove@sftp.example.org/exchanges/plan-coc input.csv
```

For a port other than 22, put it after the host: `sftp://alcove@sftp.example.org:2222/exchanges/plan-coc`.

Then put the account's password in a file named `passwd` in this folder, and add this line under `connection.server` in `alcove.yaml`:

```yaml
    password: "@passwd"
```

For an SSH key, write `private_key: "@id_ed25519"` instead, with the key file in this folder.

== Shared folder

```sh
alcove init --identity "Northside Health Plan" file:///rendezvous input.csv
```

The path is read inside the container, where the shared folder goes at `/rendezvous`: add `-v /mnt/share/exchanges/plan-coc:/rendezvous` before the image name on every command, with your own folder before the colon (on Windows, `-v "D:\shares\plan-coc:/rendezvous"`).

In step 4, add `--folder-name plan-coc` to `alcove invite`, with your folder's name. Without it, the invitation calls the folder `rendezvous`.

== WebRTC

```sh
alcove init --identity "Northside Health Plan" input.csv
```

Then replace the whole `connection:` block at the top of `alcove.yaml` with this one, which names the coordination server of the hosted web app. `signal.alcoveproject.org` is the coordination server of the web app at `psi.alcoveproject.org`.

```yaml
connection:
  channel: webrtc
  server:
    host: signal.alcoveproject.org
    path: /api/
  role: inviter
```

**If a firewall may block a direct connection:** your two networks connect directly on WebRTC, and some do not allow it. A relay passes the encrypted exchange between them, and a relay on one side is often enough. Its operator learns both of your network addresses and cannot read the exchange. To use one, add it to the `connection:` block before you create the invitation, which then names it for your partner too:

```yaml
  turn:
    - url: turns:relay.example.org:443?transport=tcp
```

Which relays work and what each needs: [TURN](../../docs/CLI.md#turn). Your partner can turn one on from their side instead, and you can add yours after a run that did not connect (step 6).

:::

You should see: `wrote a configuration template to ./alcove.yaml`.

### 3. Set the terms in alcove.yaml

Make each edit you agreed on. What each one means: [Agree on terms](./agree-on-terms.md).

**Columns you send** ([What each of you sends](./agree-on-terms.md#what-each-of-you-sends)). Columns `alcove init` did not recognize are listed, commented out, at the end of the `metadata` block. Remove the `#` marks from each one you agreed to send:

```yaml
  - name: Renewal.Date
    type: other
    role: payload
    is_payload: true
```

A column with `is_payload: false`, or not listed, is not sent.

<!--@include: ./_id-column.md#cli-->
A name Alcove does not recognize is listed commented out at the end of `metadata` with `is_payload: true`. Do not just remove the `#` marks from its listed entry: that entry sends it. Write its entry as below in place of the listed one, with your column's name.

```yaml
  - name: Client_Number
    type: identifier
    role: identifier
    is_payload: false
```

**Columns you ask your partner for.** Optional. Under `linkage_terms`, add the columns your partner agreed to send, and your partner sees them as a request when accepting; if `linkage_terms` already has a `payload:` line, add `receive:` under it. Without the request, the first exchange records whichever columns your partner sends, and later runs refuse a different list. For example:

```yaml
  payload:
    receive:
      - name: Case_Manager_Phone
```

**Keys** ([What you match on](./agree-on-terms.md#what-you-match-on)). `linkage_terms.linkage_keys` holds the broader matching keys your file supports. To leave out the three less certain keys, delete the entries named `LN + FN + DOB`, `swap(LN, FN) + DOB` and `split(LN) + FN + DOB`, each with every line under it. The comment above `linkage_keys` that begins "To run the highest-precision rules only" names the further keys to delete.

**Who receives the result** ([Who receives the result](./agree-on-terms.md#who-receives-the-result)). Set `linkage_terms.output`:

| Option | What it does | Pick it when |
| --- | --- | --- |
| **`expects_output: true`, `share_with_partner: true`** | Both of you get a results file. | Usual: both of you act on the matches. |
| **`expects_output: true`, `share_with_partner: false`** | Only you get one. You send no columns. | Only you need the list. Your partner sees no list, and no count outside a debug log ([A list or only a count](./agree-on-terms.md#a-list-or-only-a-count)). |
| **`expects_output: false`, `share_with_partner: true`** | Only your partner gets one. Your partner sends no columns, so leave out `payload.receive`. | Only your partner needs the list. |

**A list or only a count** ([A list or only a count](./agree-on-terms.md#a-list-or-only-a-count)). For a count, set `algorithm: psi-c`, set every column to `is_payload: false`, and add no `payload.receive`.

### 4. Create the invitation

`alcove invite` takes its terms from `alcove.yaml` and prints the invitation. Run it without `-it`, so only the invitation goes into the file:

::: tabs platform

== Linux

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/work docker.io/gumdi/alcove:latest invite --expires-in 2d input.csv > invitation.txt
```

== Windows

```powershell
docker run --rm -v "${PWD}:/work" docker.io/gumdi/alcove:latest invite --expires-in 2d input.csv | Set-Content -Encoding ascii invitation.txt
```

Do not use `>` here: Windows PowerShell's `>` writes a file that `alcove accept` refuses.

== macOS

```sh
docker run --rm -v "$PWD":/work docker.io/gumdi/alcove:latest invite --expires-in 2d input.csv > invitation.txt
```

== Podman

```sh
podman run --rm --userns=keep-id:uid=1000,gid=1000 -v "$PWD":/work docker.io/gumdi/alcove:latest invite --expires-in 2d input.csv > invitation.txt
```

:::

The invitation lasts 1 hour without `--expires-in`. Give it time for your partner to accept and for the first exchange: `2d` is 2 days, and `365d` is the longest.

You should see: `derived the invitation's linkage terms from ./alcove.yaml`, then the expiry in your local time. `.alcove.key` is now in the folder.

The terms are fixed once the invitation exists. To change them, delete `.alcove.key`, which also withdraws the invitation, edit `alcove.yaml`, and run `alcove invite` again.

### 5. Send your partner the invitation

Send:

- **`invitation.txt`**, as an attachment over encrypted email or your secure file transfer. It is several thousand characters long, so it cannot be read aloud. It holds a one-time secret: anyone who has it can take your partner's place.
- **The page to follow:** [Accept an invitation](./cli-accept.md) for a partner on the command line. For the console or the web app, see [If your partner uses the console or the web app](#if-your-partner-uses-the-console-or-the-web-app).
- **On SFTP:** the server's host name and port, their account, the directory, and the server's fingerprint (below, [If you run the SFTP server](#if-you-run-the-sftp-server)).
- **When you both run** the first exchange, before the invitation expires.

### 6. Both of you: run the first exchange

Your partner accepts first and, on SFTP or a shared folder, fills in the connection in their `alcove.yaml` with what you sent in step 5 ([Fill in the connection](./cli-accept.md#4-fill-in-the-connection)). Then, at the agreed time:

::: tabs channel

== SFTP

```sh
alcove exchange input.csv ./
```

The first run shows the server's fingerprint and asks `Trust this host key for sftp.example.org? [y/N]`. Check it against the one from your server's administrator before answering `y`; Alcove saves it in `alcove.yaml`. To skip the question, add `host_key_fingerprint: SHA256:...` under `connection.server` first.

== Shared folder

```sh
alcove exchange input.csv ./
```

== WebRTC

```sh
alcove exchange input.csv ./
```

Your partner's `alcove exchange` runs it if they accepted with `--no-run`, as [Accept an invitation](./cli-accept.md) has them do, or if you requested a column their configuration does not send; otherwise their `alcove accept` runs the exchange as soon as they answer yes. Start yours at the agreed time, within 10 minutes of theirs.

:::

You should see: `exchange complete: 10 records matched, result written to` the results file, with your own count, and the command exits 0. If the terms give you no result, you see `exchange complete: no result file for you under the agreed terms; exchange record written to ...` instead, also with exit 0.

- **Your partner never arrives:** after 1 hour (10 minutes on WebRTC) the run exits 69 and says your partner did not arrive. The key file is unchanged; run again.
- **No direct connection (WebRTC):** the run exits 69 and says you were both online but your networks blocked a direct connection. Ask your partner to turn on a relay: in the web app, **Use this site's relay server**, shown beside **Try again**; on the command line or the console, `turn` in their `alcove.yaml`. Then both of you run again with the same key files. If they cannot, add `turn` on your side as in step 2; they need no new invitation.
- **Your partner does not send a column you asked for:** at a terminal the run asks whether to go on without it. Answer `N` to stop, ask your partner to send it, then both run again. With no terminal, the run exits 64 and prints the `alcove terms apply` command that goes on without it.
- **The server refuses your password or key:** the run stops at the first refusal and exits 69 with `The SFTP server refused the password for user` (or `the key`) and your username. Fix the credential; running again unchanged does not help. If it closes the connection during the sign-in instead, the run says so and stops too: check the credential before you run again.
- **The folder is not on the server:** the run exits 69 with `The folder ... does not exist on the SFTP server.` Ask your partner or the server's administrator which folder to use and correct the path; running again unchanged does not help.
- **The run is interrupted, on either side:** if this run's results file is already there, the exchange had completed: do not run it again. A run you stop with Ctrl-C during the exchange stops your partner's run too, unless it stops before the two runs have verified each other, or cannot write to the exchange folder. If your partner had started, it then warns that their run may not know: tell them to stop it. After a crash or a lost connection, tell your partner, and stop the run that is left with Ctrl-C: it can wait up to 1 hour. Then both run again with the same key files. If a run then stops and names a file left in the exchange folder, both stop again, then one of you runs first with `--sweep-exchange-files` added, which clears the leftover files: `alcove exchange --sweep-exchange-files input.csv ./`. The other then runs the usual command.
- **Any other failure** prints the error and the next step, and exits with a code from [Exit codes](./cli-schedule.md#exit-codes). More on each: [When a run fails](../../docs/WHEN_A_RUN_FAILS.md).

## Practice, then go live

Practice first with the two sample files, which hold made-up records: you use [fake_data_1.csv](../../test_data/fake_data_1.csv) and your partner uses [fake_data_2.csv](../../test_data/fake_data_2.csv). Each of you saves your file as `input.csv`. Run steps 1 to 6 with them.

You should see: `10 records matched`, for both of you.

For the real exchange, start again in a new folder, so the practice run's key file and results stay apart from the real ones.

### 1. Write the configuration again

Make a new folder. Put your real `input.csv` in it, with any password or key file, and run steps 2 and 3 there: the configuration comes from your file's columns.

### 2. Invite again

From the new folder, run step 4 and send the new invitation as in step 5. On SFTP or a shared folder, check the directory is empty before the real run: a file from another exchange stops it.

### 3. Your partner: accept in a new folder

Your partner follows [Accept an invitation](./cli-accept.md) again, in a new folder with their real file.

## If your partner uses the console or the web app

The console and the web app run an invitation only if it names where the exchange happens. An invitation from step 4 names it whenever `alcove.yaml` has a complete connection block, which the address in step 2 fills in for SFTP or a shared folder. A block still holding `REPLACE_WITH_...` in its server or folder fields names nothing, and the app refuses the invitation: fill it in, or have your partner invite you ([Invite from the console](./console-invite.md)).

| Channel | Your partner uses the web app | Your partner uses the console |
| --- | --- | --- |
| WebRTC | Steps 1 to 6, WebRTC tab | Steps 1 to 6, WebRTC tab |
| SFTP | Steps 1 to 6, SFTP tab. The web app runs one exchange directory or two separate ones, on a server named by a plain address, through an SFTP relay | Steps 1 to 6, SFTP tab |
| Shared folder | Not possible: the web app does not run a shared folder | Steps 1 to 6, Shared folder tab |

On SFTP, if the default terms are what you agreed on, one command, below, invites your partner and runs the exchange.

Send the invitation text with [Accept with the web app](./web-accept.md) or [Accept in the console](./console-accept.md). In the web app, your partner pastes it under **Have an invitation? Paste it here**.

### 1. Invite with the server's address on the command

This one command prints the invitation, waits for your partner to accept, and runs the exchange. It takes its terms from your file's columns, not from `alcove.yaml`: broader matching, both of you receive the result, a list of matched records, and each column's use as Alcove infers it from its name. No column is sent to your partner, your ID column included. Run it in a new folder holding only `input.csv` and `passwd`: it stops if `alcove.yaml` or `.alcove.key` is there.

::: tabs platform

== Linux

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/work docker.io/gumdi/alcove:latest invite --identity "Northside Health Plan" --expires-in 2h --server-password @passwd --server-host-key-fingerprint SHA256:... sftp://alcove@sftp.example.org/exchanges/plan-coc input.csv ./ > invitation.txt
```

== Windows

Not tested on Windows. Let your partner invite from the console instead.

== macOS

```sh
docker run --rm -v "$PWD":/work docker.io/gumdi/alcove:latest invite --identity "Northside Health Plan" --expires-in 2h --server-password @passwd --server-host-key-fingerprint SHA256:... sftp://alcove@sftp.example.org/exchanges/plan-coc input.csv ./ > invitation.txt
```

== Podman

```sh
podman run --rm --userns=keep-id:uid=1000,gid=1000 -v "$PWD":/work docker.io/gumdi/alcove:latest invite --identity "Northside Health Plan" --expires-in 2h --server-password @passwd --server-host-key-fingerprint SHA256:... sftp://alcove@sftp.example.org/exchanges/plan-coc input.csv ./ > invitation.txt
```

:::

`--expires-in` is how long your partner has to accept, and how long the command waits for them (1 hour without it). The fingerprint is the server's, from [Read the fingerprint](#3-read-the-fingerprint). Leave the command running and send `invitation.txt`: it already holds the whole invitation.

You should see: `exchange complete: 10 records matched, result written to` the results file, and the command exits 0. It saves `alcove.yaml`, with the password as `"@passwd"` and the fingerprint pinned, and `.alcove.key`, so later runs use `alcove exchange input.csv ./` from this folder.

## If you run the SFTP server

Set these up before you send the invitation.

### 1. Make the accounts

Make an account on the server for your partner, and one for you.

### 2. Make the directory

Make one directory both accounts can read and write, used by this exchange only. A file from another exchange in it stops the run.

### 3. Read the fingerprint

```sh
alcove doctor host-key sftp://sftp.example.org
```

It prints `sftp.example.org presented a ... host key with fingerprint SHA256:...`. Confirm it against the server itself, then send it to your partner and put it in your own `host_key_fingerprint`.

More detail: [How host-key pinning works](../../docs/CLI.md#sftp-host-key-trust), [Every connection setting by channel](../../docs/EXCHANGE_REFERENCE.md#connection-blocks-by-channel).

## What you get

| File | What it holds | Share or keep |
| --- | --- | --- |
| `invitation.txt` | The invitation, with its one-time secret. | Send to your partner only |
| `alcove.yaml` | The terms and connection. | Keep; not secret if credentials are `@` file references |
| `.alcove.key` | The shared secret. It changes after every run. | Keep private |
| `alcove-results-<time>.csv` | Your matched records: your ID, `partner_row` (your partner's row number for that record, counting from 0), then the columns your partner sends. | Keep private |
| `alcove-record-<time>.json` | The exchange record of this run. | Keep; not secret |
<!--@include: ./_tables.md#keys-cli-->
| `alcove-record-<time>.terms.json` | Both parties' agreed terms. | Keep; not secret |

A count-only run writes no results CSV. All files: [Install and run](./cli-install.md#what-you-get).
