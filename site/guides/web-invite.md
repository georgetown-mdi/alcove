---
reader: An analyst who invites a partner to an exchange
needs: A CSV file with a header row, up to 200 MB; a partner who uses the web app, the console, or the command line app; a trusted channel such as secure email
before: "[Agree on terms](./agree-on-terms.md)"
partner: "[Accept with the web app](./web-accept.md)"
next: "[Run it on a schedule](./web-schedule.md)"
---

# Invite with the web app

Create an invitation at [psi.alcoveproject.org](https://psi.alcoveproject.org/), send it to your partner, and keep your page open while the two of you run the exchange.

## Practice with sample data

Try the whole exchange alone first, playing both parties.

### 1. Open the sample invitation

On the start page, choose **See how it works with example data**.
The invite screen opens with the sample file `alcove-sample-inviter.csv` (100 rows) loaded and the name Sample County Agency filled in.

### 2. Create it

Choose **Continue to matching & sharing**, then **Continue to review & create**.
To accept in a different browser, choose **download the partner CSV** in the side panel now: it saves `alcove-sample-partner.csv` (200 rows), and the link is gone once the invitation exists.
Choose **Create invitation**.

### 3. Accept it as your partner

Choose **Copy the link alone**, and leave this tab open: reloading it starts the practice over.

Open the invitation link in another tab of this browser, or in a different browser. Choose **Continue: consent & your file**, tick the consent box, and enter any name. Then:

- **In another tab of this browser:** choose **Use the sample partner file**.
- **In a different browser:** choose `alcove-sample-partner.csv`.

Then choose **Accept and continue** and **Start exchange**.

You should see: **Exchange complete - 41 matched records** in both tabs.

Nothing from a practice run carries over. A partner who chose the downloaded sample file is still offered **Save as a recurring exchange**: do not choose it. For the real run, create a new invitation from your own file.

## Create the invitation

On the start page, choose **Create an invitation**.

### 1. Your file

Screen: Step 1 of 3 - Your file

Enter **Your name or agency**. Your partner sees it in the invitation.
Drag your CSV onto the page, or select it to browse.
If your data is in a spreadsheet, save it as CSV first (in Excel: File, Save As, CSV), then open the saved file in a text editor and check that ID numbers and ZIP codes still have their leading zeros.
Under the chosen file, leave **How your file separates fields** at **Comma** unless your file uses tabs, pipes or semicolons.
To see how it was read, choose **Show the first rows**.
If the screen lists **Problems** saying a column "produces no" value "in any row", Alcove found no usable value in that column, so it cannot match on it. Check the column; made-up test values such as `123-45-6789` are rejected. If the column is meant to be empty, tick **May be blank** under it on the next screen.
If it says the column "holds only the last four digits" of a Social Security number, choose a file with full numbers or, on the next screen, set its type to **Last 4 of Social Security number** to match on those digits, or tick **May be blank** to match without them.
Choose **Continue to matching & sharing**.

### 2. Matching & sharing

Screen: Step 2 of 3 - Matching & sharing

**Matching method**: leave **Reveal the matched identifiers (standard)** for a list of matched records. For a count only, choose **Count only** ([A list or only a count](./agree-on-terms.md#a-list-or-only-a-count)).

**Who receives the matched results** ([Who receives the result](./agree-on-terms.md#who-receives-the-result)):

| Option | What it does | Pick it when |
| --- | --- | --- |
| **You and your partner** | Both of you get the result | Usual: both of you need the matches |
| **Only you** | Your partner gets "Results withheld by the terms" | Only you need the matches. What your partner can still learn: [What each party learns](./agree-on-terms.md#what-each-party-learns). |
| **Only your partner** | You get "Results withheld by the terms" | Only your partner needs them |

Alcove fills in each column's type and use from its name. It sends nothing by default, your ID column included.

<!--@include: ./_id-column.md#app-->

Change any other column's use only as you agreed ([What each of you sends](./agree-on-terms.md#what-each-of-you-sends)).

<!--@include: ./_tables.md#column-use-->

The choices under **Your own result file** change only your own result file, never what your partner gets. **What your result file holds beside your partner's values**:

| Option | What it does | Pick it when |
| --- | --- | --- |
| **Nothing of mine - my partner's values only** | Your result holds your ID, your partner's row number, and what your partner sends | Usual: you can join the result back to your file by ID |
| **The columns I send my partner** | Adds the columns you send | You want them beside each match |
| **Every column of my file** | Adds all your columns | You want a self-contained result file |

**Show which matching key made each match** adds a column naming that key. Leave it as you like. A count only writes no result file, so the section is not shown.

Choose **Continue to review & create**.

### 3. Matching keys, if you agreed on something other than the default

In the side panel, under **Customize**, choose **Matching keys**. The **Matching keys** screen opens.

- **Built-in rules**: **Broader matching** is the default; **Highest precision** keeps only the most precise keys. Untick any key you agreed to leave out ([What you match on](./agree-on-terms.md#what-you-match-on)). The info button beside the key list explains the key names, such as `LN` for last name.
- For a count only, the count is taken across every key left, split and fuzzy-date keys included ([A list or only a count](./agree-on-terms.md#a-list-or-only-a-count)).

Choose **Back to Review & create**.

### 4. Review & create

Screen: Step 3 of 3 - Review & create

If you agreed to name your data sharing agreement in the invitation, choose **Legal agreement** under **Customize**, tick **Attach a legal agreement**, and enter its reference as the signed agreement states it. Fill in **Stated purpose** and **Agreement valid through** if you have them, or leave them blank. Your partner sees these values before accepting and types nothing. Otherwise leave it: Review & create shows **None (optional)**.

**Invitation duration** sets how long your partner can accept:

| Option | What it does | Pick it when |
| --- | --- | --- |
| **1 hour** | The invitation expires 1 hour after you create it | Usual: you have agreed on a time with your partner |
| **6 hours**, **1 day**, **7 days**, **30 days**, **1 year** | The invitation lasts that long | You cannot agree on a time within the hour |

**How will this exchange run?**:

| Option | What it does | Pick it when |
| --- | --- | --- |
| **Live, in this browser** | Your browsers connect directly | Usual: your partner uses the web app |
| **Over SFTP, in this browser** | Runs the exchange in this tab, through your organization's SFTP relay to your SFTP server, signing in with your account's password or your private key file. **Run it in my own command-line tool instead** saves an exchange file for the command line | Your partner accepts in their own browser or with the command line app ([Your partner uses a different app](./index.md#your-partner-uses-a-different-app)) |
| **Over a shared folder, run by the command-line tool** | Saves an exchange file for the command line | You both reach one shared folder, and your partner accepts in the console or on the command line. The web app does not run a shared-folder exchange |

**Over SFTP, in this browser** has two more choices. The defaults are one shared folder, with each exchange file deleted once it is read:

| Option | What it does | Pick it when |
| --- | --- | --- |
| **Use separate folders** | Asks for two folders: **Folder your partner writes to** and **Folder you write to**. **Keep every exchange file** is then always on | Your server gives each of you a folder of your own to write to |
| **Keep every exchange file**, under **How files are handled** | Leaves the exchange's files on the server | You need a permanent record of the exchange |

The invitation states both, so your partner sets neither. An exchange file you save for the command line keeps both.

**If a firewall may block a direct connection:** with **Live, in this browser**, your two networks connect directly, and some do not allow it. A relay passes the encrypted exchange between them, and a relay on one side is often enough. Its operator learns both of your network addresses and cannot read the exchange. To use one, before you create the invitation, open **Connection settings** and turn on **Use this site's relay server**, or choose **Set a relay** to name another ([Connection settings](../../docs/WEB_APP.md#connection-settings)). The invitation names it for your partner too. Your partner can turn one on from their side instead: in the web app, the same switch; on the command line or the console, `connection.turn` in their `alcove.yaml`.

Check each line under **Exchange proposal**, then choose **Create invitation**.

> [!WARNING]
> After you create the invitation, you cannot change its terms or relays. To change them, choose **Replace this invitation** on the next screen.

### 5. Send the invitation

Screen: Your invitation is ready

Choose **Copy** beside **A message to send**. The message holds the link, when it expires, and a note that your page must stay open.
The link is several thousand characters long, so send it as text over your trusted channel, such as secure email. It holds a one-time secret: anyone who has it can take your partner's place.
To send it as a file instead, choose **Download invitation.txt** and attach the file; your partner opens it on the start page.
Some email programs rewrite links, which can break the link. If yours does, send the file instead.
Send your partner the guide for their side too: `https://alcoveproject.org/web-accept` ([Accept with the web app](./web-accept.md)).

If your partner reports a term that differs from what you agreed, choose **Replace this invitation**. The link you sent stops working, and **Review & create** opens with your choices kept. Change the term, create the new invitation, and send it.

Where the exchange uses a WebSocket relay, **Check relays** shows whether each WebSocket relay accepts the exchange from your side ([Checking the relays](../../docs/WEB_APP.md#checking-the-relays)). To change a relay, replace the invitation the same way.

> [!WARNING]
> Keep this tab open: closing it cancels the invitation. During the exchange, closing or reloading either tab stops it for both of you.

### 6. Your partner: open the link while your page waits

The page waits for your partner, 10 minutes with **Live, in this browser** and up to 1 hour with **Over SFTP, in this browser**, and shows the time it stops, as "This page waits until 10:24 AM for your partner to connect".
If your partner has not connected by then, the page shows **Your partner did not connect**. Agree on a time, then choose **Keep waiting** to listen again.
Once the invitation has expired, choose **Start over with a fresh invitation** and send the new one.
If you reload the page, it shows **Your invitation is still open**: choose **Choose file again** and pick the same file to keep waiting.
With **Over SFTP, in this browser**, enter your SFTP password or choose your private key file first; the page does not keep either. If your partner had already started, the page tells you to ask them to start again with the same invitation.

With **Over SFTP, in this browser**, if the run could not sign in, correct the username, password or key file in the alert, then choose **Try again**: the same invitation works. If the relay's address or the folder is wrong, choose **Change SFTP connection** in the alert. Your invitation then stops working, so correct the connection, create a new invitation, and send it.

The exchange starts when your partner chooses **Start exchange**.

If the page shows **Your networks did not allow a direct connection**, ask your partner to turn on a relay, then choose **Try again** and keep the page open: the same invitation works. If they cannot, choose **Start over with a fresh invitation**, turn one on as in step 4, and send the new invitation.

With **Over SFTP, in this browser**, if the page shows **A message in the folder ended this run**, your partner may have started their side again: choose **Try again** to run with the same invitation. If that run ends the same way, choose **Start over with a fresh invitation** and send the new one.

You should see: **Exchange complete** with the downloads below.

## What you get

**Exchange complete** lists a download for each file:

| File | What it holds | Share or keep |
| --- | --- | --- |
| `results.csv` (**Download result**) | One row per matched record: your ID, `partner_row` (your partner's row number for that record, counting from 0, so row 0 is the first data row, row 2 in Excel), and the columns your partner sends. With no ID column set, the first column is `your_row`, your own row number, counted the same way. | Keep private |
| `alcove-record-<time>.json` (**Download record**) | Both parties' full terms, what you disclosed, and the match count when you both get the result; no rows. For your disclosure log | Keep; share only with people who may see both parties' terms |
<!--@include: ./_tables.md#keys-app-->

Use your ID to join the result back to your file; you can ignore `partner_row`.

Two outcomes have no `results.csv`:

- **Count only**: the screen reads "Exchange complete - count only" and gives the number of records in common. If your partner computed it, the screen says the figure is your partner's word for it.
- **Results withheld by the terms**: the terms give you no result, so the screen shows no list and no count. You still get the record and its keys.

> [!NOTE]
> The files exist only in this page. Download each one before you close the tab or choose **Set up another exchange**.

Keep the record, keys, input and result together as long as your records schedule requires.

To run the same exchange again with this partner, follow [Run it on a schedule](./web-schedule.md) before you leave this screen: the save offer appears only here.

More detail: [How to check a record against your files later](../../docs/WEB_APP.md#checking-a-record-later), [How large a file the web app can match](../../docs/DEPLOYMENT.md#how-large-an-exchange-can-be), [What to do when a run fails](../../docs/WHEN_A_RUN_FAILS.md).
