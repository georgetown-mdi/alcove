---
reader: An IT engineer or IT contact whose organization was sent an invitation
needs: "[Alcove installed](./cli-install.md), the invitation file from your partner, and your input CSV"
partner: "[Invite a partner](./cli-invite.md)"
next: "[Schedule it](./cli-schedule.md)"
---

# Accept an invitation

Read your partner's terms, accept them, connect, and run the first exchange together.

## Before you start

Ask your partner for:

- **The invitation, as a file**. `alcove accept` takes one made by `alcove invite`, by the console, or a web app link of the form `https://.../accept#...`.
- **When you both run** the first exchange.
- **On SFTP:** the server's host name and port, your account on it, the exchange directory, and the server's fingerprint, which starts `SHA256:`.

Have ready:

- Alcove installed: [Install and run](./cli-install.md). On a work laptop, installing Docker Desktop needs administrator rights, and Docker's terms may require a paid subscription for your organization: check with your IT department before the agreed date.
- Your input file.

## Accept and run

### 1. Make a folder for this partner

Make one folder for this exchange, and put your input file (`input.csv`) and the invitation file in it, renamed to `invitation.txt`. Run every command below from that folder. If your data is in a spreadsheet, save it as CSV first (in Excel: File, Save As, CSV), then open the saved file in a text editor and check that ID numbers and ZIP codes still have their leading zeros.

> [!WARNING]
> Keep this folder between runs, and run the exchange from one machine only. The key file `.alcove.key` changes after every run; if it is lost or a stale copy runs, both of you must start over with a new invitation.

### 2. Read the terms and accept

Run this with `-it`, since it asks you a question:

```sh
alcove accept --identity "Riverside County CoC" @invitation.txt input.csv
```

With the image, on Windows: `docker run -it --rm -v "${PWD}:/work" docker.io/gumdi/alcove:latest accept --identity "Riverside County CoC" "@invitation.txt" input.csv`. The quotes around `@invitation.txt` stop PowerShell reading `@` as its own syntax.

`--identity` is the name your partner sees for you. If your partner signs receipts and you have no signing key, Alcove first asks whether to turn signed receipts on: answer `y` to make your key when you accept. If you have a signing key anywhere else, first copy it to the path Alcove names, then answer `y`, and that key is used. Alcove does not ask where that path is beside a configuration in the shared folder: it says so and what to do instead. If it names the folder the key goes in and that is the folder you share with your partner, answer `n`. Alcove prints the terms, about 340 to 380 lines with the built-in keys, then asks:

```text
Accept this invitation and write configuration? [y/N]
```

Just above the question it repeats three lines: `columns you will send`, `inviting party` and `PSI algorithm`. Scroll up for the rest before you answer:

| Line | What to check |
| --- | --- |
| `columns you will send` | What you send for matched records. `(none) - only matched records` sends nothing beyond the match. |
| `you will receive the result` | `yes` or `no`, as agreed. |
| `the inviting party will receive the result` | `yes` or `no`, as agreed. |
| `PSI algorithm` | `psi` for a list of matched records; `Count only (psi-c)` for only a count. |
| `columns you will receive` | The columns your partner says it sends you. |
| `columns the inviting party requests from you` | Columns your partner asks for. You send them only once you declare them in step 3. |
| `linkage keys` | Each key. A key marked `(less certain)` matches on a name and date of birth alone. |
| `expires` | The time, in UTC, by which you must accept and run the first exchange. |

The `inviting party` name is your partner's own word; Alcove has not verified it.

| Option | What it does | Pick it when |
| --- | --- | --- |
| **y** | Writes `alcove.yaml` and `.alcove.key`. | The terms match what you agreed on. |
| **N** | Prints `invitation declined; no files were written`. | Anything differs. Ask your partner for a new invitation: the terms cannot be changed here. |

You should see: `wrote config to ./alcove.yaml` and `wrote key file to ./.alcove.key`.

> [!NOTE]
> On a WebRTC invitation from [Invite a partner](./cli-invite.md), add `--no-run`:
>
> ```sh
> alcove accept --no-run --identity "Riverside County CoC" @invitation.txt input.csv
> ```
>
> Accepting then writes `alcove.yaml` and `.alcove.key` and stops, as on SFTP, so you can set your columns in step 3. It stops the same way without the flag, and says why, when `alcove.yaml` does not send a column the invitation requests, or when you must set the type of a common ID column. Otherwise, without `--no-run`, the terms open with `This acceptance runs the exchange itself`, the question reads `Accept this invitation and run the exchange now, through <server>?`, and answering `y` runs the exchange at once, with no chance to change the columns you send. Accept that way only at the agreed time, while your partner runs.

### 3. Set your ID column, and the columns your partner asked for

<!--@include: ./_id-column.md#cli-->
If your ID column has an entry in the `metadata` block, edit it to match the one below. If it has none, because Alcove did not recognize it, add this at the end of the block, with your column's name.

```yaml
  - name: Client_Number
    type: identifier
    role: identifier
    is_payload: false
```

**Columns your partner asked for.** Accepting wrote an entry in the `metadata` block for each column under `columns the inviting party requests from you`, and printed the names of those it does not send. An entry with `is_payload: false` is not sent. For each one you agreed to send, change it to `is_payload: true`:

```yaml
  - name: Case_Manager_Phone
    type: other
    role: payload
    is_payload: true
```

If your file has no column of that name, accepting stops instead and names it: add the column to your file, or ask your partner for a new invitation. A column not listed in `metadata`, or listed with `is_payload: false`, is not sent.

**A common ID.** If the invitation matches on a `common_id` and accepting finds no column of that type in your file, it writes the files, says so, and stops without running the exchange. In the `metadata` block, set `type: common_id` and `role: linkage` on the column with the ID number you and your partner both have. Then go on to step 4, and run the exchange in step 5.

A column you do not use, such as `Program`, prints a warning at every run. To stop the warning, give it an entry with `type: other`, `role: ignored` and `is_payload: false`.

### 4. Fill in the connection

Accepting wrote the `connection:` block at the top of `alcove.yaml` with what the invitation names. Fill in the rest, and replace anything that still reads `REPLACE_WITH_...`:

::: tabs channel

== SFTP

Put your account's password in a file named `passwd` in this folder. In Notepad, choose **All files** when saving, or it names the file `passwd.txt`. The invitation gives the server and the directory. Add your username, the password line and the fingerprint your partner sent, so that the block reads:

```yaml
connection:
  channel: sftp
  server:
    host: sftp.example.org
    port: 22
    path: /exchanges/plan-coc
    username: riverside
    password: "@passwd"
    host_key_fingerprint: SHA256:...
```

If your partner's server or directory has another address for your account, change it here. For an SSH key, write `private_key: "@id_ed25519"` in place of `password`.

== Shared folder

The invitation gives only your partner's name for the folder. Set the path to your own:

```sh
alcove config set connection.path=/rendezvous
```

If the invitation names two folders, accepting prints one command that sets both paths.

The path is read inside the container, where the shared folder goes at `/rendezvous`: add `-v /mnt/share/exchanges/plan-coc:/rendezvous` before the image name on every command, with your own folder before the colon (on Windows, `-v "D:\shares\plan-coc:/rendezvous"`).

== WebRTC

Nothing to fill in: accepting wrote the connection.

**If a firewall may block a direct connection:** your two networks connect directly on WebRTC, and some do not allow it. A relay passes the encrypted exchange between them, and a relay on one side is often enough. Its operator learns both of your network addresses and cannot read the exchange. If your partner's invitation names one, your run uses it. To use one of your own, add it to the `connection:` block:

```yaml
  turn:
    - url: turns:relay.example.org:443?transport=tcp
```

Which relays work and what each needs: [TURN](../../docs/CLI.md#turn).

:::

### 5. Both of you: run the first exchange

On WebRTC, if accepting in step 2 ran the exchange, the first exchange is done: skip this step.

At the agreed time, while your partner runs the same command:

```sh
alcove exchange input.csv ./
```

On SFTP with no `host_key_fingerprint` in `alcove.yaml`, the run shows the server's fingerprint and asks `Trust this host key for sftp.example.org? [y/N]`. Answer `y` only if it matches the one your partner sent; Alcove then saves it.

You should see: `exchange complete: 10 records matched, result written to` the results file, with your own count, and the command exits 0. If the terms give you no result, you see `exchange complete: no result file for you under the agreed terms; exchange record written to ...` instead, also with exit 0.

- **Your partner never arrives:** after 1 hour (10 minutes on WebRTC) the run exits 69 and says your partner did not arrive. The key file is unchanged; run again.
- **No direct connection (WebRTC):** the run exits 69 and says you were both online but your networks blocked a direct connection. Add `turn` as in step 4, then run `alcove exchange` when your partner starts again. If they send a new invitation, accept it in the same folder instead: your `alcove.yaml` keeps its relay. If you cannot use a relay, ask your partner to turn one on.
- **A column your partner asked for is not sent:** the run exits 76 and names it. If you agreed to send it, set `is_payload: true` on it as in step 3. If not, ask your partner to go on without it. Either way, ask your partner to start their side again, and run again. If your partner made the invitation in the web app for a single exchange, that invitation cannot run again: ask for a new one and accept it in the same folder.
- **The server refuses your password or key:** the run stops at the first refusal and exits 69 with `The SFTP server refused the password for user` (or `the key`) and your username. Fix the credential; running again unchanged does not help. If it closes the connection during the sign-in instead, the run says so and stops too: check the credential before you run again.
- **The folder is not on the server:** the run exits 69 with `The folder ... does not exist on the SFTP server.` Ask your partner or the server's administrator which folder to use and correct the path; running again unchanged does not help.
- **The run is interrupted, on either side:** if this run's results file is already there, the exchange had completed: do not run it again. A run you stop with Ctrl-C during the exchange stops your partner's run too, unless it stops before the two runs have verified each other, or cannot write to the exchange folder. If your partner had started, it then warns that their run may not know: tell them to stop it. After a crash or a lost connection, tell your partner, and stop the run that is left with Ctrl-C: it can wait up to 1 hour. Then both run again with the same key files. If a run then stops and names a file left in the exchange folder, both stop again, then run one side, once, with `--sweep-exchange-files` before the other starts: `alcove exchange --sweep-exchange-files input.csv ./`. That clears the files. The other then runs as usual.
- **Any other failure** prints the error and the next step, and exits with a code from [Exit codes](./cli-schedule.md#exit-codes). More on each: [When a run fails](../../docs/WHEN_A_RUN_FAILS.md).

More detail: [Everything the terms display can show](../../docs/CLI.md#what-the-display-shows-in-order), [Every connection setting by channel](../../docs/EXCHANGE_REFERENCE.md#connection-blocks-by-channel).

## What you get

| File | What it holds | Share or keep |
| --- | --- | --- |
| `alcove.yaml` | The terms you accepted, and your connection. | Keep; not secret if credentials are `@` file references |
| `.alcove.key` | The shared secret. It changes after every run. | Keep private |
| `alcove-results-<time>.csv` | Your matched records: your ID, `partner_row` (your partner's row number for that record, counting from 0), then the columns your partner sends. | Keep private |
| `alcove-record-<time>.json` | The exchange record of this run, with both parties' full terms and no rows. | Keep; share only with people who may see both parties' terms |
<!--@include: ./_tables.md#keys-cli-->

If the terms give you no result, or only a count, no results CSV is written, and your record holds no match count unless both of you receive the result. All files: [Install and run](./cli-install.md#what-you-get).
