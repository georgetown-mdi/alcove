---
reader: An analyst who was sent an invitation to an exchange in the web app
needs: The invitation link from your partner; a CSV file with a header row, up to 200 MB; a time to run it that you and your partner agree on
before: "[Agree on terms](./agree-on-terms.md)"
partner: "[Invite with the web app](./web-invite.md)"
next: "[Run it on a schedule](./web-schedule.md)"
---

# Accept with the web app

Review your partner's invitation at [psi.alcoveproject.org](https://psi.alcoveproject.org/), consent, and run the exchange from your browser.

## Before you open the link

- **Ask your partner for a web app invitation.** The web app accepts an invitation your partner created with **Live, in this browser** or **Over SFTP, in this browser**, or a WebRTC or SFTP invitation from the console or the command line ([If your partner uses the console or the web app](./cli-invite.md#if-your-partner-uses-the-console-or-the-web-app)). The web app does not run a shared-folder exchange, and refuses an invitation that names no server ([If the link does not open](#if-the-link-does-not-open)). Which app accepts what: [Your partner uses a different app](./index.md#your-partner-uses-a-different-app).
- For an SFTP invitation, have ready your username on your partner's server with its password or your private key file, and the `wss://` address of your organization's SFTP relay unless the invitation names one. Have the server's fingerprint too if its administrator gave you one; it starts `SHA256:`.
- **Agree on a time.** Your partner must be ready while you accept and run. Over WebRTC their page waits 10 minutes, and they can choose **Keep waiting** to listen again. Over SFTP your run waits up to 1 hour, or until the invitation expires if that is sooner.
- **Know what you agreed on.** Check each term against [Agree on terms](./agree-on-terms.md) as you go.

To practice first with sample data, follow [Practice with sample data](./web-invite.md#practice-with-sample-data): you play both parties.

## Accept the invitation

### 1. Open the link

Open the link your partner sent.
If your partner sent the invitation as text rather than a link, or the link arrived in pieces, paste it under **Have an invitation?** on the start page and choose **Review invitation**.
If your partner sent a file, such as `invitation.txt`, choose **Open an invitation file** under the paste field instead and pick the file.

### 2. Review the terms

Screen: Step 1 of 3 - Invitation from (your partner's name)

Alcove does not verify the name shown: your partner typed it. If the invitation names a legal agreement, check it against the one you signed.
Read each section against what you agreed on:

- **What you disclose**: the columns that leave your file, for matched records only.
- **Matching method**: a list of matched records, or "Alcove shows only how many records you have in common, never which ones." for a count only ([A list or only a count](./agree-on-terms.md#a-list-or-only-a-count)).
- **Result sharing**: "You will receive the matched result" and "Your partner (the inviter) will receive the result", each Yes or No ([Who receives the result](./agree-on-terms.md#who-receives-the-result)).
- **Matching strategies**: the fields you match on. If the screen says some keys are marked less certain, open **Matching strategies** to see which ([What you match on](./agree-on-terms.md#what-you-match-on)).

Open **Other details** and leave **Let several of my records match one of my partner's** unticked unless you agreed otherwise. **Other details** also lists the personal data used, any allowed-character rules your partner set, and notes on fields with several values per record: ask your partner about anything you did not agree on.
If the screen says your partner signs receipts, you must sign too, or the exchange is refused. If this browser has a signing key, the screen shows its name and fingerprint, and there is nothing to tick. If not, tick **Turn on signed receipts**. If you have a signing key from another computer or browser, choose **Load a signing key from a file** and pick it. Where there was nothing to tick, that button is under **Signed receipt** on the **Confirm your columns** screen.

**If a firewall may block a direct connection:** except over SFTP, your two networks connect directly, and some do not allow it. A relay passes the encrypted exchange between them, and a relay on one side is often enough. Its operator learns both of your network addresses and cannot read the exchange. If the invitation names one, your browser uses it. Otherwise open **Connection settings**, below the terms, and turn on **Use this site's relay server**, or choose **Set a relay** to name another ([Connection settings](../../docs/WEB_APP.md#connection-settings)). You can also turn the site's on after a try that did not connect (step 5). Your partner can turn one on from their side instead: in the web app, the same switch on a new invitation; on the command line or the console, `connection.turn` in their `alcove.yaml`.

If anything differs from what you agreed on, stop and ask your partner for a new invitation. Otherwise choose **Continue: consent & your file**.

### 3. Consent & your file

Screen: Step 2 of 3 - Consent & your file

Tick **I have reviewed the terms my partner proposed and I consent to this exchange**.
Enter **Your name or agency**. Your partner sees it.
Drag your CSV onto the page, or select it to browse. If your data is in a spreadsheet, save it as CSV first (in Excel: File, Save As, CSV), then open the saved file in a text editor and check that ID numbers and ZIP codes still have their leading zeros. Under the chosen file, leave **How your file separates fields** at **Comma** unless your file uses tabs, pipes or semicolons.
To see how it was read, choose **Show the first rows**.
Choose **Accept and continue**.

### 4. Confirm your columns

Screen: Step 3 of 3 - Confirm your columns

Check that the screen says every key can match, such as "All 30 keys can match".
If the screen says a column "produces no" value "in any row", Alcove found no usable value in it, so **Start exchange** waits. Go back and choose a corrected file or, if the column is meant to be empty, tick **May be blank** under it.
If it says the column "holds only the last four digits" of a Social Security number, the keys that need the full number would find nothing. Go back and choose a file with full numbers, or tick **May be blank** to match without them.
Alcove fills in each column's type and use from its name. It sends nothing by default, your ID column included.

<!--@include: ./_id-column.md#app-->

Change any other column's use only as you agreed:

<!--@include: ./_tables.md#column-use-->

A use ending "sent to your partner" sends that column for matched records. If your partner receives no result, the screen says nothing is sent, whatever you choose.

For an SFTP invitation, this step also shows **Connect to your partner's SFTP server**, with the server and its directory, or the folder each of you writes to, as the invitation names them:

- Where the invitation names no SFTP relay, choose **Set SFTP relay** and enter your relay's `wss://` address. Where it names one, the page shows it, and **Use my own** replaces it with yours. Yours is used for this exchange only, and must lead to your partner's server.
- Enter your **Username**. Under **Sign in with**, enter your **SFTP password**, or choose **Private key file** and then your file, with its passphrase if it has one. Alcove saves it only if you save the exchange as a recurring one afterwards, and you can choose then not to keep it.
- Enter the **Server fingerprint** if you have one. Left blank, the run shows the fingerprint the server presents and asks whether to trust it, so check it against the one from the server's administrator.

### 5. Start the exchange

Choose **Start exchange**. The status panel shows **Connecting to your partner**, over WebRTC **Reached your partner. Trying to connect to them** once your partner is reached, then **Checking settings match**, then **Matching records** with a count of keys.

> [!WARNING]
> Keep this tab open until the exchange completes: closing or reloading either tab stops it for both of you.

Over WebRTC, if your partner's side is not waiting, the screen shows **Your partner did not connect**. Ask your partner to open their invitation page or start their command again, then choose **Keep waiting**. If they no longer have that page, or their `alcove invite` command was waiting for you and has stopped, ask them for a new invitation.

If the screen shows **Your networks did not allow a direct connection**, turn on **Use this site's relay server** in the alert, ask your partner to start their side again, then choose **Try again**. The run uses the same invitation, name and file, so you do not enter them again. If your partner sends a new invitation, accept that one instead and turn the relay on there.

If the screen shows **Your partner asked for a column you do not send**, choose **Back to your columns**, set that column to be sent to your partner, ask your partner to start their side again, and start the exchange. If your partner made the invitation in the web app for a single exchange, that invitation cannot run again: ask for a new one, accept it, and set the column there.

On SFTP, if the screen shows **A message in the folder ended this run**, your partner may have started their side again: choose **Try again** to run with the same invitation. If that run ends the same way, ask your partner for a new invitation.

On SFTP, after a declined server fingerprint or a lost connection the page could not restore, the alert asks for your password or key file again beside **Try again**. After a refused password or key file, the alert also shows your username, which you can correct there. After a refused password or key file, or a changed server fingerprint, the alert's **Change SFTP connection** goes back to **Confirm your columns**, where you set the connection. The invitation stays valid until it expires.

On SFTP, if the screen shows **Could not reach the SFTP relay** and the relay is the one your partner's invitation names, ask your partner whether its address is right and whether it is running, then choose **Try again**. To use an SFTP relay of your own, choose **Back to your columns**.

On SFTP, if the connection to the server drops, the page connects again by itself. If it cannot and the exchange ends, choose **Try again**; after a reload, start the exchange again. If your partner had already started, their run is ended, and the page tells you to ask them to start again. If they send you a new invitation, start again with that one.

You should see: **Exchange complete** with the downloads below.

## What you get

**Exchange complete** lists a download for each file:

| File | What it holds | Share or keep |
| --- | --- | --- |
| `results.csv` (**Download result**) | One row per matched record: your ID, `partner_row` (your partner's row number for that record, counting from 0, so row 0 is the first data row, row 2 in Excel), and the columns your partner sends. With no ID column set, the first column is `your_row`, your own row number, counted the same way. | Keep private |
| `alcove-record-<time>.json` (**Download record**) | Both parties' full terms, what you disclosed, and the match count when you both get the result; no rows. For your disclosure log | Keep; share only with people who may see both parties' terms |
<!--@include: ./_tables.md#keys-app-->

Two outcomes have no `results.csv`:

- **Count only**: the screen reads "Exchange complete - count only" and gives the number of records in common. If your partner computed it, the screen says the figure is your partner's word for it.
- **Results withheld by the terms**: the terms give you no result, so the screen shows no list and no count. You still get the record and its keys.

> [!NOTE]
> The files exist only in this page. Download each one before you close the tab or choose **Set up another exchange**.

To run the same exchange again with this partner, follow [Run it on a schedule](./web-schedule.md) before you leave this screen: the save offer appears only here.

More detail: [How to check a record against your files later](../../docs/WEB_APP.md#checking-a-record-later), [What to do when a run fails](../../docs/WHEN_A_RUN_FAILS.md).

## If the link does not open

**Cannot accept this invitation** comes with one of these:

| The screen says | What to do |
| --- | --- |
| "This link looks incomplete or changed in transit." | Copy the whole link from your partner's message again and paste it under **Have an invitation?**, or ask your partner to send it again. |
| "This invitation has expired. Ask your partner to send a new one." | Ask your partner for a new invitation. |
| "This invitation is for a shared-folder exchange, which the web app does not run. Accept it in the Alcove console or on the command line, or ask your partner for a live (WebRTC) or SFTP invitation." | Start [the console](./console-start.md) and [accept there](./console-accept.md), or [install the command line app](./cli-install.md) and [accept there](./cli-accept.md). Or ask for a **Live, in this browser** or **Over SFTP, in this browser** invitation, or a WebRTC or SFTP one from the console or the command line. |
| "This invitation does not include a connection endpoint this build can accept, so it cannot be run here." | Your partner made it on the command line without naming the server. Ask for one that names it ([If your partner uses the console or the web app](./cli-invite.md#if-your-partner-uses-the-console-or-the-web-app)), or invite them yourself ([Invite with the web app](./web-invite.md)). |
| "This invitation holds a setting no exchange can use: the SFTP server's address. Ask your partner for a new invitation." | The invitation does not name its SFTP server by a plain address. Ask your partner for one that names it as, for example, `sftp.example.org`. |
