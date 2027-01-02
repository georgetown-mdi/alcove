---
reader: A console user who creates the invitation
needs: The console running ([Start the console](./console-start.md)), your CSV file in your working folder, the terms you agreed on, and the SFTP server, shared folder or coordination server you agreed on
before: "[Agree on terms](./agree-on-terms.md)"
partner: "[Accept in the console](./console-accept.md), [Accept an invitation](./cli-accept.md) on the command line, or [Accept with the web app](./web-accept.md)"
next: "[Move it to a schedule](./console-schedule.md)"
---

# Invite from the console

Create the invitation, send it to your partner, and run the first exchange together.

To practice first, write the sample files as [Practice with sample data](./console-start.md#practice-with-sample-data) shows and choose `alcove-sample-inviter.csv` in step 2.

## Create and run the invitation

### 1. Create an invitation

On the start page, under **Start a private data exchange**, choose **Create an invitation**.

### 2. Your file

Screen: Step 1 of 3 - Your file

Enter **Your name or agency**. Your partner sees it in the terms.
Under **Choose a file from your folder**, choose **Select** beside your CSV file and check its columns under **Selected file**. Under them, leave **How your file separates fields** at **Comma** unless your file uses tabs, pipes or semicolons. **Show the first rows** shows how the file was read. To use a different file, choose **Choose another file**. If your data is in a spreadsheet, save it as CSV first (in Excel: File, Save As, CSV), then open the saved file in a text editor and check that ID numbers and ZIP codes still have their leading zeros.
Choose **Continue to matching & sharing**.

### 3. Matching & sharing

Screen: Step 2 of 3 - Matching & sharing

Set the two choices at the top:

| Option | What it does | Pick it when |
| --- | --- | --- |
| **Matching method**: **Reveal the matched identifiers (standard)** | Matches records and writes a result file | Usual |
| **Reveal only the count (psi-c)** | Reports only how many records you have in common | You agreed on a count only ([A list or only a count](./agree-on-terms.md#a-list-or-only-a-count)) |
| **Who receives the matched results**: **You and your partner** | Both of you get the result | Usual ([Who receives the result](./agree-on-terms.md#who-receives-the-result)) |
| **Only you** or **Only your partner** | One of you gets it. The other still contributes records and sees **Results withheld by the terms** ([What each party learns](./agree-on-terms.md#what-each-party-learns)) | You agreed on one side only |

If the screen says a column "produces no" value "in any row", Alcove found no usable value in it, so it cannot match on it. Go back and choose a corrected file or, if the column is meant to be empty, tick **May be blank** under it.
If it says the column "holds only the last four digits" of a Social Security number, set its type to **Last 4 of Social Security number** to match on those digits, go back and choose a file with full numbers, or tick **May be blank** to match without them.
Alcove fills in each column's type and use from its name. It sends nothing by default, your ID column included.

<!--@include: ./_id-column.md#app-->

Change **How it is used** only as you agreed ([What each of you sends](./agree-on-terms.md#what-each-of-you-sends)):

<!--@include: ./_tables.md#column-use-->

Under **Your own result file**, leave **Nothing of mine - my partner's values only** unless you want more of your own columns in your result file. Nothing in that section changes what your partner sees.
Choose **Continue to review & create**.

### 4. Review & create

Screen: Step 3 of 3 - Review & create

| Option | What it does | Pick it when |
| --- | --- | --- |
| **Invitation duration**: **1 hour** | Your partner must accept within 1 hour | Usual: your partner is ready to accept now |
| **Invitation duration**: **6 hours**, **1 day**, **7 days**, **30 days** or **1 year** | Gives your partner longer to accept | Your partner accepts later |

If you agreed on a count only, other built-in rules, or a different strategy, choose **Change** beside **Matching keys** under **Exchange proposal**. That opens **Matching keys**, with **Built-in rules** (default **Broader matching**) and **Linkage strategy** (default **Cascade**). A count only runs every key you leave in, split and fuzzy-date keys included. Choose **Back to Review & create** when done. What each one means: [Agree on terms](./agree-on-terms.md#where-each-decision-is-set).

Under **How will this exchange run?**, choose your channel:

::: tabs channel

== SFTP

Choose **Over SFTP, run here**, then **Add connection**, and fill in your own account on the server:

- **SFTP server address**: the host only, such as `sftp.example.org`. For a port other than 22, choose **Advanced** and fill in **Port**.
- **Username**: your account on the server.
- **Folder**: the one on the server both of you use, such as `/exchanges/state-county`.
- **Server fingerprint**: ask whoever runs the server. It starts with `SHA256:`. Or choose **Read fingerprint from server**, compare what it shows with theirs, and choose **Use this fingerprint**.
- **How Alcove signs in**: **Password** or **Private key**. Choose **Choose credential file**, then **Use this file** beside your password or key file.

Choose **Save connection**. The card shows **READY TO TRY**.
The invitation holds the server and folder, never your credentials. Your partner signs in with their own account.

== Shared folder

Choose **Over a shared folder, run here**. It uses the shared folder you added when you started the console ([Your working folder](./console-start.md#your-working-folder)). Your partner uses the same folder from their side.

== WebRTC

Choose **Over WebRTC, run here**, then **Use the Alcove web app's server**. It fills in `https://psi.alcoveproject.org`: your partner can accept in the web app there, and the server sees both of your network addresses, not your data.
To use another coordination server, type its `wss://` address under **Coordination server or web app address** and choose **Set address and relay**.

**If a firewall may block a direct connection:** your two networks connect directly, and some do not allow it. A relay passes the encrypted exchange between them, and a relay on one side is often enough. Its operator learns both of your network addresses and cannot read the exchange. To use one, choose **Set a relay** here and enter its address before you create the invitation, which then names it for your partner too ([Running a WebRTC exchange](../../docs/CONSOLE.md#running-a-webrtc-exchange)). Your partner can turn one on from their side instead: in the web app, **Use this site's relay server** under **Connection settings**; on the command line, `connection.turn`.

:::

Check each line under **Exchange proposal**, then choose **Create invitation**. After that, to change the terms, choose **Replace this invitation** on the next screen.

### 5. Send the invitation

Screen: Your invitation is ready - Share this invitation

Under **Invitation as text**, choose **Show full invitation**, then **Copy**. Send it to your partner over a channel you trust, such as secure email.
Send the text, or choose **Download invitation.txt** and send that file. A link on this screen that starts `http://127.0.0.1` opens only on your computer.

| Your partner uses | Send them |
| --- | --- |
| The console | The invitation text or file, and [Accept in the console](./console-accept.md) |
| The command line | The invitation text or file, and [Accept an invitation](./cli-accept.md). For SFTP or a shared folder, also the file from **Download instructions for your partner** (`alcove-accept-instructions-<date>.txt`) |
| The web app (WebRTC, or SFTP in one directory) | The invitation text or file, and [Accept with the web app](./web-accept.md) |

> [!WARNING]
> The invitation holds a one-time secret: anyone who has it can take your partner's place. Send it only over a channel you trust. The instructions file holds no secret.

To change the terms before your partner connects, choose **Replace this invitation**. The invitation you sent stops working, and **Review & create** opens with your choices kept. Move `alcove.yaml` and `.alcove.key` out of your working folder before you create the new one.

### 6. Both of you: run the exchange

Your console starts waiting as soon as you choose **Create invitation**. It waits 1 hour over SFTP or a shared folder, 10 minutes over WebRTC, so agree on the time.
Keep the console running. You can leave the page: the run keeps going, and the start page brings you back to it.
The status panel shows **Getting ready**, then **Waiting for your partner**, over WebRTC **Reached your partner. Trying to connect to them** once your partner is reached, **Checking settings match**, then **Matching records (key 1 of 30)** and on through each key.

You should see: **Exchange complete - 41 matched records**, with **Download result** below it. 41 is the count for the sample files.
If the terms give you no result, you see **Exchange complete** and **Results withheld by the terms**, with no list and no count.
Once the exchange is done, the last step along the top, **Schedule it**, is the current one. Under **Run this exchange on a schedule**, the result screen fills in this exchange's settings and the commands that run it from a scheduler. To move the exchange to a schedule, follow [Move it to a schedule](./console-schedule.md).

If your partner does not start within the wait, the screen shows **Your partner did not arrive** with **Try again**. Once the invitation has expired, create a new one.

If the screen shows **Your networks did not allow a direct connection**, ask your partner to turn on a relay, then choose **Try again**. If they cannot, set `connection.turn` in your working folder's `alcove.yaml`, then choose **Create an invitation** on the start page and **Open configuration in my folder**. They need no new invitation.

## What you get

The result screen offers the downloads. Except for `alcove.yaml` and `.alcove.key`, which are in your working folder itself, the same files are in this run's folder inside your working folder, named by the run's id, such as `0770d1b1-eeb2-4882-9cfe-4073136b871d`:

| File | What it holds | Share or keep |
| --- | --- | --- |
| `alcove-results-<time>.csv` (**Download result**) | One row per matched record: your record ID, your partner's row number, and any columns your partner sends | Keep private |
| `alcove-record-<time>.json` (**Download record**) | Both parties' full terms, what you disclosed, and the match count when you both get the result; no rows. For your disclosure log | Keep; share only with people who may see both parties' terms |
<!--@include: ./_tables.md#keys-app-->
| `alcove.yaml` | The configuration the console wrote for this run | Keep; not secret |
| `.alcove.key` | The shared secret your next run needs; it changes at every run | Keep private |

Your next run needs `alcove.yaml` and `.alcove.key`.

> [!WARNING]
> **Set up another exchange** and **Discard** delete this run's folder, with its results. Copy out what you need first. `alcove.yaml` and `.alcove.key` stay in your working folder. Restarting the console cancels a running exchange and forgets it ([Stop or restart the console](./console-start.md#stop-or-restart-the-console)).

If you run the SFTP server yourself, set it up as [If you run the SFTP server](./cli-invite.md#if-you-run-the-sftp-server) shows.

More detail: [Every file a run writes](../../docs/CONSOLE.md#where-a-runs-files-land), [What the instructions file tells your partner](../../docs/CONSOLE.md#sending-the-partner-an-accept-kit), [What to do when a run fails](../../docs/WHEN_A_RUN_FAILS.md).
