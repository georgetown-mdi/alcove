---
reader: A console user who was sent an invitation
needs: The console running ([Start the console](./console-start.md)), the invitation as text, your CSV file in your working folder, and for SFTP your own account on your partner's server with its password or key file
before: "[Agree on terms](./agree-on-terms.md)"
partner: "[Invite from the console](./console-invite.md), [Invite a partner](./cli-invite.md) on the command line, or [Invite with the web app](./web-invite.md)"
next: "[Move it to a schedule](./console-schedule.md)"
---

# Accept in the console

Review your partner's invitation, connect, and run the exchange from the console on your own machine.

## Before you start

**Ask your partner for an invitation the console accepts.** The console runs the exchange itself, so the invitation must name the SFTP server, shared folder or coordination server.

| Your partner uses | Ask them for |
| --- | --- |
| The console | Any invitation, sent as text |
| The command line | An invitation made as [If your partner uses the console or the web app](./cli-invite.md#if-your-partner-uses-the-console-or-the-web-app) shows, on any channel, from an `alcove.yaml` that names the server or folder. If it does not, invite them yourself from [Invite from the console](./console-invite.md), using an account they make for you. |
| The web app | An invitation made with **Live, in this browser** or **Over SFTP, in this browser**, sent as the link or the message |

A command line invitation made while `alcove.yaml` names no server or folder, such as `alcove invite --identity "State agency" input.csv`, stops with "This invitation does not include a connection endpoint this build can accept, so it cannot be run here."

**Agree on a time.** Both of you run at once. Your console waits 1 hour over SFTP or a shared folder, 10 minutes over WebRTC.

**For SFTP, have ready:** your username on your partner's server, your password or private key file, and the server's fingerprint from whoever runs the server. It starts with `SHA256:`.

**For a shared folder,** start the console with the shared folder added ([Your working folder](./console-start.md#your-working-folder)).

**To practice first.** The accept screens offer no sample file. On the start page, choose **See how it works with example data**: it writes `alcove-sample-inviter.csv` and `alcove-sample-partner.csv` into your working folder and opens the invite screen. Nothing is created until you choose **Create invitation**.
Go back to `http://127.0.0.1:3000` and accept your partner's practice invitation with `alcove-sample-partner.csv`. Your partner invites from `alcove-sample-inviter.csv`; if they are not on the console, send it to them.
For the real run, your partner sends a new invitation: see [Then go live](./console-start.md#then-go-live).

## Accept and run

### 1. Paste the invitation

On the start page, paste the invitation text under **Have an invitation? Paste it here** and choose **Review invitation**.
If your partner sent a file, such as `invitation.txt`, save it in your working folder instead, choose **Refresh** under **Or choose the invitation file your partner sent**, then choose **Use** beside the file.

### 2. Review the terms

Screen: Step 1 of 3 - Invitation from (your partner's name)

Alcove does not verify the name shown: your partner typed it.
Read each section against what you agreed on:

- **What you disclose**: confirmed in step 4, from your own file.
- **Matching method**: a list of matched records, or a count only ([A list or only a count](./agree-on-terms.md#a-list-or-only-a-count)).
- **Result sharing**: "You will receive the matched result" and "Your partner (the inviter) will receive the result", each Yes or No ([Who receives the result](./agree-on-terms.md#who-receives-the-result)).
- **Matching strategies**: the fields you match on. Keys marked less certain are listed there ([What you match on](./agree-on-terms.md#what-you-match-on)).
- **How it runs**, in the panel beside the steps, such as "SFTP (command-line tool)": the console runs the command line tool for you, so this is expected. For WebRTC, **How this console connects** names your partner's coordination server, or the one the `alcove.yaml` in your working folder names, if that is another.

If the screen says your partner signs receipts, you must sign too, or the exchange is refused. If the console finds your signing key, the screen shows its fingerprint, and there is nothing to tick. If not, choose **Turn on signed receipts**. If you have a signing key somewhere else, follow what the screen says about using it.
If anything differs from what you agreed on, stop and ask your partner for a new invitation. Otherwise choose **Continue: consent & your file**.

### 3. Consent & your file

Screen: Step 2 of 3 - Consent & your file

Tick **I have reviewed the terms my partner proposed and I consent to this exchange**.
Enter **Your name or agency**. Your partner sees it.
Under **Choose a file from your folder**, choose **Select** beside your CSV file and check its columns under **Selected file**. Under them, leave **How your file separates fields** at **Comma** unless your file uses tabs, pipes or semicolons. **Show the first rows** shows how the file was read. To use a different file, choose **Choose another file**. If your data is in a spreadsheet, save it as CSV first (in Excel: File, Save As, CSV), then open the saved file in a text editor and check that ID numbers and ZIP codes still have their leading zeros.
For a shared folder, the screen names the folder under **Confirm the shared folder**: check with your partner that you both use it.
Choose **Accept and continue**.

### 4. Confirm your columns

Screen: Step 3 of 3 - Confirm your columns

Check that the screen says every key can match, such as "All 30 keys can match".
If the screen says a column "produces no" value "in any row", Alcove found no usable value in it, so **Start exchange** waits. Go back and choose a corrected file or, if the column is meant to be empty, tick **May be blank** under it.
If it says the column "holds only the last four digits" of a Social Security number, the keys that need the full number would find nothing. Go back and choose a file with full numbers, or tick **May be blank** to match without them.
Alcove fills in each column's type and use from its name. It sends nothing by default, your ID column included.

<!--@include: ./_id-column.md#app-->

Change **How it is used** only as you agreed ([What each of you sends](./agree-on-terms.md#what-each-of-you-sends)):

<!--@include: ./_tables.md#column-use-->

### 5. Connect

::: tabs channel

== SFTP

Under **Connect to your partner's SFTP server**, the screen reads "Your partner named this server:" with its address and directory. Choose **Set up connection**.
The address and **Folder** start as the invitation names them. Change one only if it differs for your account. Fill in your own sign-in:

- **Username**: your account on the server.
- **Server fingerprint**: the value from whoever runs the server. Or choose **Read fingerprint from server**, compare what it shows with theirs, and choose **Use this fingerprint** only if they match.
- **How Alcove signs in**: **Password** or **Private key**. Choose **Choose credential file**, then **Use this file** beside your password or key file.

Choose **Save connection**.

You should see: **READY TO TRY** and "Signs in to" with the server's address. A warning appears if the credential file is in your working folder; it does not stop the run.

== Shared folder

Nothing to set: the console uses the shared folder it was started with.

== WebRTC

Nothing to set. The console writes `alcove.yaml` and `.alcove.key` to your working folder when the exchange starts. If either file is already there from another exchange, move it elsewhere first, and keep it. Accepting over an `alcove.yaml` keeps that file's settings and replaces the key stored beside it. A `.alcove.key` with no `alcove.yaml` beside it is refused.

**If a firewall may block a direct connection:** your two networks connect directly, and some do not allow it. A relay passes the encrypted exchange between them, and a relay on one side is often enough. Its operator learns both of your network addresses and cannot read the exchange. The easier side is your partner's, before they send the invitation: in the web app, **Use this site's relay server** under **Connection settings**; in the console, **Set a relay**; on the command line, `connection.turn`. Your run uses the relay the invitation names. A relay on your side is set after the first try (step 6).

:::

### 6. Both of you: start the exchange

Check that your partner's side is running, or will start within your console's wait. If your partner invited with the server's address on the command, their command is already waiting: start as soon as you accept.
Choose **Start exchange**.
The status panel shows **Getting ready**, then **Connecting to your partner**, over WebRTC **Reached your partner. Trying to connect to them** once your partner is reached, **Checking settings match**, then **Matching records (key 1 of 30)** and on through each key. You can leave the page: the run keeps going, and the start page brings you back to it.

You should see: **Exchange complete - 41 matched records**, with **Download result** below it. 41 is the count for the sample files.
If the terms give you no result, you see **Exchange complete** and **Results withheld by the terms**, with no list and no count.

If your partner does not start within the wait, the screen shows **Your partner did not arrive** with **Try again**.

If the screen shows **Your networks did not allow a direct connection**, turn on a relay on your side first. Set `connection.turn` in the `alcove.yaml` the console wrote in your working folder ([TURN](../../docs/CLI.md#turn)), then choose **Create an invitation** on the start page and **Open configuration in my folder**. Start when your partner does. If they send a new invitation, accept it instead; it uses the same relay.

## What you get

The result screen offers the downloads. Except for `alcove.yaml` and `.alcove.key`, which are in your working folder itself, the same files are in this run's folder inside your working folder, named by the run's id, such as `aea282aa-f2d3-40fc-b3de-e84c74ceb416`:

| File | What it holds | Share or keep |
| --- | --- | --- |
| `alcove-results-<time>.csv` (**Download result**) | One row per matched record: your record ID, your partner's row number, and any columns your partner sends | Keep private |
| `alcove-record-<time>.json` (**Download record**) | Both parties' full terms, what you disclosed, and the match count when you both get the result; no rows. For your disclosure log | Keep; share only with people who may see both parties' terms |
<!--@include: ./_tables.md#keys-app-->
| `alcove.yaml` | The configuration the console wrote for this run | Keep; not secret |
| `.alcove.key` | The shared secret your next run needs; it changes at every run | Keep private |

Your next run needs `alcove.yaml` and `.alcove.key`.

> [!WARNING]
> **Set up another exchange** and **Discard** delete this run's folder, with its results. Copy out what you need first. `alcove.yaml` and `.alcove.key` stay in your working folder.

## If the console refuses the invitation

**Cannot accept this invitation** comes with one of these:

| The screen says | What to do |
| --- | --- |
| "This invitation does not include a connection endpoint this build can accept, so it cannot be run here." | Your partner made it on the command line from an `alcove.yaml` that names no server or folder. Ask for one as **Before you start** shows, or invite them yourself. |
| "This invitation has expired. Ask your partner to send a new one." | Ask your partner for a new invitation. |

More detail: [How the console accepts a WebRTC invitation](../../docs/CONSOLE.md#accepting-a-webrtc-invitation), [How the console holds your SFTP sign-in](../../docs/CONSOLE.md#authoring-the-sftp-connection), [What to do when a run fails](../../docs/WHEN_A_RUN_FAILS.md).
