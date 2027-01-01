---
reader: Both partners, after a first exchange in the web app
needs: The completion screen of an exchange that was not a practice run; a desktop computer with Chrome or Edge for runs with nobody present
before: "[Invite with the web app](./web-invite.md)"
---

# Run it on a schedule

Save an exchange in your browser and have the installed Alcove app run it with your partner at agreed windows, such as once a quarter, with no new invitation.

The computer that runs it must be:

- A desktop computer with Chrome or Edge, using the same browser profile as when you saved the exchange, in an ordinary window, not Incognito or Guest.
- Running Alcove installed from the browser as an app (step 6), with this exchange saved in it, during each window.
- Awake and online for the whole window.

If this computer is off or asleep in the window, that period's run is missed ([When a run is missed](./web-schedule.md#when-a-run-is-missed)).

## Set it up

### 1. Each of you: save the exchange

On the **Exchange complete** screen, under **Save as a recurring exchange**:

- Enter a **Label**, such as "Quarterly match". Your partner never sees it; it names your results and backup files.
- Leave **Shared secret expires after inactivity** unticked ([The shared secret's inactivity limit](./web-schedule.md#the-shared-secrets-inactivity-limit)).
- Over SFTP, leave **Keep my SFTP sign-in for later runs** ticked: a scheduled run cannot ask you for it. Anyone who can open this browser profile, or copy its files, can then use it.
- Add a **Retention note** if your records schedule needs one. It is never sent to your partner.

Choose **Save as a recurring exchange**. Do not save a practice run, even where this is offered.

You should see: "Saved as a recurring exchange."

From then on, the start page opens on **Recurring exchanges**. Choose **Open exchange** beside the label to open the exchange's page.

### 2. Both of you: agree on the schedule

Agree on four values over your usual channel: the date and time of the first window, how many days apart windows open, and how many hours each stays open.
A window is counted in days from the first one, not by the calendar:

| Cadence | **A window opens every (days)** |
| --- | --- |
| Weekly | `7` |
| Every four weeks | `28` |
| Quarterly | `91` |
| Twice a year | `182` |

Make the window hours long, not minutes: it absorbs the difference between your two computers' clocks. A window of `8` hours covers a working day.

### 3. You: enter the schedule and choose the folder

One of you, usually the inviter, does this first. On the exchange's page, under **Local settings**, tick **Run this exchange on an agreed schedule** and fill in:

| Field | What to enter | Quarterly example |
| --- | --- | --- |
| **First agreed run window (date)** | The first window's date, on your own calendar | January 4, 2027 |
| **Time the window opens** | On your own clock | 9:00 AM |
| **A window opens every (days)** | 1 to 366 | `91` |
| **Each window stays open (hours)** | 1 to 12 | `8` |

Check the line under the fields, such as "The first window opens January 4, 2027 at 9:00 AM PST."
Under **Folder**, choose **Choose folder**. Pick a folder only you can read, used for nothing else: Alcove can read and write every file in it.
Choose **Save settings**.

You should see: a **Run schedule** section with "Next run window" and "A run window opens every 91 days and stays open 8 hours."

### 4. You: send the schedule

Under **Copy this schedule for your partner**, choose **Copy** and send the text to your partner. It holds no secret and no invitation, and it states the next window in UTC.

### 5. Your partner: fill in from the schedule

On their exchange's page, under **Local settings**, your partner ticks **Run this exchange on an agreed schedule**.
They paste the text into **Your partner's schedule** and choose **Fill in from this schedule**, which converts the window to their own clock.
Under **Folder**, they choose **Choose folder**, then **Save settings**.

You should see: on both pages, the same **Next run window**, each on its own clock.

### 6. Each of you: keep it running

Once the schedule is saved, **Keep it running** appears on the exchange's page.
Choose **Install Alcove**. If there is no button, use the browser's own command, which the page names: in Chrome or Edge, the install icon at the end of the address bar; in Edge, also the menu > More tools > Apps > Install Alcove.
Open this exchange in the installed app. Turn on start at sign-in in the installed app's settings (in Chrome, the app's menu > App info > Settings > "Start app when you sign in"; in Edge, the app's menu > App settings > "Auto-start on device login"), or open the app before each window.
Choose **Check readiness for next window**.
To be told when a run finishes, needs you, or does not happen, choose **Notify me between visits** at the end of the list there, and allow notifications when the browser asks.

> [!NOTE]
> Firefox and Safari cannot hold a folder for a site. In them, a window passes with no run unless you open the exchange and run it yourself, choosing the file each time.
> In Safari on a Mac, File > Add to Dock adds an app that keeps its own storage and starts without this exchange: to use the exchange there, import its backup (step 7) in that app.

### 7. Each of you: back up the exchange

Under **Back up this exchange.**, choose **Download a backup**. The file is `alcove-backup-<label>-<date and time>.json`.

> [!WARNING]
> The backup holds the exchange's shared secret in plain text, and the accounting of what you disclosed: your partner's name, and the categories, counts, and dates. Keep it where only you can read it, and never send it over an unencrypted channel.

The browser can lose a saved exchange, for example when someone clears the site's data. To bring it back, choose **Import a file** on **Recurring exchanges** and choose the backup.
After a run you start yourself, the page may offer **Download updated backup**. Choose it: the run changed the shared secret, so the earlier backup is out of date.

## Each period

### 1. Each of you: put the new file in the folder

Before each window, save the period's data in the folder as `input.csv`, replacing the last period's file. Every run reads `input.csv` and leaves it in place. If your data is in a spreadsheet, save it as CSV first (in Excel: File, Save As, CSV), then open the saved file in a text editor and check that ID numbers and ZIP codes still have their leading zeros.

### 2. Both of you: leave the app running through the window

During the window, each app runs the exchange with no one present.

You should see: the run listed under **Run history** on the exchange's page.

## What you get

Each scheduled run that succeeds writes into the folder:

| File | What it holds | Share or keep |
| --- | --- | --- |
| `alcove-results-<label>-<date and time>.csv` | This run's matched records. Each run writes a new file, so earlier results stay. | Keep private |
| `alcove-record-<time>.json` | The exchange record of this run, with both parties' full terms and no rows. | Keep; share only with people who may see both parties' terms |
<!--@include: ./_tables.md#keys-cli-->
| `alcove-backup-<label>-<date and time>.json` | The exchange, its new shared secret, and its accounting of disclosures, unless that is too large for the file. It replaces the backup the previous run wrote. | Keep private |
| `input.csv` | Your data for the period, read and left in place | Keep private |

A run you start yourself writes the results, the record, and its keys, and offers **Download updated backup**: choose it. A run that stopped after it sent your data writes only the record and its keys.

To [check a record later](../../docs/WEB_APP.md#checking-a-record-later), you also need that run's `input.csv`: keep a copy elsewhere before you replace it.

The first run may show **The exchange reported a warning** about which columns your partner sends. It records that list, and later runs refuse a different one. Nothing to do if the list is what you agreed on.

If the folder could not be written, the exchange's page says "Results ready to download" and keeps the results in this browser, unencrypted, with the run's record and its keys. If the folder took the results but not both the record and its keys, this browser keeps those two files the same way, and the page offers them. Download them there, and keep the keys private. After 30 days they are no longer offered, and your next visit to the page deletes them, as does a later run that leaves results of its own. **Clear what is kept here** removes them at once, as does removing the exchange.

## Run it by hand instead

### 1. Each of you: run it together each period

If you cannot install the app or keep the computer on, run each period by hand. You need not tick **Run this exchange on an agreed schedule**.
Once, at the top of the exchange's page, under "Choose this exchange's folder.", choose **Choose folder**. **Run exchange** stays greyed out until a folder is chosen.
Each period, agree on a time with your partner, put the new `input.csv` in the folder, and each of you choose **Run exchange** on the exchange's page.

You should see: **Exchange complete** with the number of matched records, the downloads, and lines naming the results file and saying the run's record was written to the folder you chose.

## Move it to the command line and back

If your organization can run installed software, the [command line app](./cli-install.md) can run this exchange from a server's scheduler, with no browser open. Your partner changes nothing and needs no new invitation.

> [!WARNING]
> Run the exchange in one place only. Every run changes the shared secret, so the copy that did not run stops working.

### 1. You: download the two files

On the exchange's page, open **Run this from the command line** and choose **Download `alcove.yaml` and `alcove.key`**.
Save both into a new folder that only you can read, on the machine that will run the exchange. Add any other file the panel names, such as a signing key or an SFTP private key. `alcove.key` holds the shared secret in plain text.
On SFTP, if `alcove.yaml` holds `REPLACE_WITH_SSH_PRIVATE_KEY`, put a private key file the SFTP account accepts in the folder and replace that line with `private_key: "@id_ed25519"`, using your file's name. Alcove refuses to run until you do.

### 2. Both of you: run it once

Put `input.csv` in the folder. At a time you agree on, run the command the panel shows while your partner runs the exchange as usual.

You should see: `exchange complete`, with your count of matched records.

### 3. You: move the schedule

Copy the schedule lines from the panel first: they hold the agreed times only while the schedule is on here. Set them up as [Schedule it](./cli-schedule.md) shows.
Then, under **Local settings**, untick **Run this exchange on an agreed schedule** and choose **Save settings**.

### 4. To come back

Stop the schedule on the command line. On **Recurring exchanges**, choose **Import a file** and choose `alcove.yaml` and `alcove.key` together, from the folder the command line used.
If Alcove says "These files may belong to an exchange you already have", choose **Replace** with your exchange's label: it keeps the label and the run history. Then enter the schedule again ([step 3](#3-you-enter-the-schedule-and-choose-the-folder)).
An exchange first set up on the command line comes in the same way, with its `.alcove.key`, unless it uses a shared folder.

More detail: [What the two files hold](../../docs/MANAGED_EXCHANGE.md#exporting-to-the-command-line), [What an import keeps](../../docs/MANAGED_EXCHANGE.md#bringing-a-command-line-configuration-back).

## When the input file is missing

"There was no input.csv in this exchange's folder" means the window opened before the file was there. Nothing left your computer.
While the window is open, save the file in the folder as `input.csv`: the app looks for it about once a minute and starts the run once the file has stopped changing. Allow a few minutes before the window closes.
After the window closes, wait for the next one, or agree on a time with your partner and each choose **Run exchange** on the exchange's page.

## When a column is blank

"The run stopped before connecting" with a column's name means that column has no usable value in any row of `input.csv`, or holds only the last four digits of a Social Security number; the message says which. Nothing left your computer, and the app does not try again in that window.
If the file is wrong, save a corrected `input.csv` in the folder. If the column is meant to be that way, tick **May be blank** for it under **Local settings** on the exchange's page and choose **Save settings**.
Then wait for the next window, or agree on a time with your partner and each choose **Run exchange** on the exchange's page.

## When a run is missed

"Your partner did not arrive" means nothing was exchanged and none of your records left your computer. "This app was not running during the window" means the same, and that the cause was on your side: this computer was off or asleep, or the app was closed ([Keep it running](./web-schedule.md#6-each-of-you-keep-it-running)). In both cases the app tries again at the next window, and no sooner: for a quarterly exchange, that is 91 days later.

To run before then, agree on a time with your partner and each choose **Run exchange** on the exchange's page, once a folder is chosen.
If misses repeat, compare the two schedules line by line, using the UTC time in **Copy this schedule for your partner**, and check this device's clock.
Over SFTP, also check that both of you use the same folder on the server and that each side can still sign in to it.
Over WebRTC (**Live, in this browser**), if your partner was running in the window and misses continue, choose **Re-invite with the same terms**: the exchange keeps its terms and gets a new shared secret. Your partner opens the new invitation in the browser that holds their copy of the exchange and chooses **Use it for this exchange**: their exchange takes the new secret and keeps its schedule and folder ([Recovery: fast re-invite](../../docs/MANAGED_EXCHANGE.md#recovery-fast-re-invite)).
Before the invitation expires an hour after you created it, agree on a time with your partner and each choose **Run exchange**. A run left to the next window is refused, and you would re-invite again.

More detail: [How retries and repeated misses work](../../docs/MANAGED_EXCHANGE.md#retry-and-repeated-misses).

## The shared secret's inactivity limit

**Shared secret expires after inactivity** is off by default, and the page says "The shared secret does not expire."
Ticked, it starts at 90 days and the page says "This exchange must run within 90 days, or its shared secret expires and you re-invite your partner." The count restarts at each successful run.
For a quarterly exchange, leave it off. If your policy needs a limit, set **Days of inactivity** above two intervals, such as `200` for a 91-day cadence, so one missed window does not expire it.

More detail: [How a saved exchange survives the browser clearing its storage](../../docs/MANAGED_EXCHANGE.md#surviving-storage-eviction), [Moving the exchange to another computer](../../docs/MANAGED_EXCHANGE.md#moving-the-exchange-to-another-device), [What to do when a run fails](../../docs/WHEN_A_RUN_FAILS.md).
