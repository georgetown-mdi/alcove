---
title: "Recurring Web Exchanges"
---

# Running a recurring exchange in the web app

This guide is for the person who keeps a partnership running from the web app:
an analyst or program staff member who has run one exchange with a partner (see
[WEB_APP.md](WEB_APP.md)) and wants to run it again on an agreed schedule, in
the browser, without a new invitation each time. It covers saving the exchange,
installing the app so runs happen with nobody present, the schedule, what each
run does, moving the exchange to another device or to the command line, what to
do when a run fails, the accounting of disclosures, backups, and removing the
exchange.

If your organization has IT staff who can run installed software, run the
exchange from the command line under your system's scheduler instead: see
[Scheduling the run](CLI.md#scheduling-the-run). The stored record is specified
in [MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md), the threat
model for what the browser keeps is in
[SECURITY_DESIGN.md](SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges),
and the design decisions are in
[managed-exchange-design.md](notes/managed-exchange-design.md).

## Saving an exchange as recurring

Choose **Save as a recurring exchange** on the exchange screen once an exchange
completes (see [Running it again](WEB_APP.md#running-it-again)). The saved
exchange keeps, in this browser only:

- the agreed terms and where the two of you connect;
- the shared secret, which changes after every run;
- the schedule you enter, the run history, and the [accounting of
  disclosures](#the-accounting-of-disclosures);
- the password or private key an exchange over SFTP signs in with, if you save
  it (see [An exchange run over SFTP](#an-exchange-run-over-sftp));
- the API token of a [Cloudflare TURN key](#a-cloudflare-turn-key), if you
  enter one;
- a pointer to its working folder, never a copy of your input file;
- the results, the signed receipt, and the exchange record with its
  verification keys of a scheduled run, where that folder did not take them (see
  [Where a scheduled run's results go](#where-a-scheduled-runs-results-go)).

Nothing is kept on a server. [Removing the
exchange](#removing-a-managed-exchange) erases all of it.

An exchange you gave no label is listed as "(unnamed exchange)" until it has run
in this browser. After that, the list and the exchange's page show the name your
partner gave in the last run here, marked as not verified. The name is only
shown: it does not become the label, and file names, notifications and the
question before a removal do not use it. To give the exchange a label, choose
**Name this exchange** in the list, which opens its page at the **Label** field,
then save the settings.

### The exchange's page

What needs you comes first on the page, below what it says of the last run:

1. **The shared secret has expired.** The page says so when you open it, in place
   of **Run exchange** and the choice of a folder or file. If you sent the
   invitation, it offers **Create a fresh invitation**. If you accepted it, it
   says what to ask your partner for. A secret that expires while the page is
   open is reported when you press **Run exchange**. Where a failed run has not
   been explained, the page first asks you to [confirm with your
   partner](#telling-a-desync-from-an-attack). Until you answer, it only says
   that the secret has expired; after either answer it offers that step.
2. **Files from your runs.** The files that [a scheduled run kept in this
   browser](#where-a-scheduled-runs-results-go), then those that only this window
   holds.

Your list of recurring exchanges also says when results or other files from a
run are kept on the exchange's page, whether or not you downloaded them.

**Run exchange**, the run schedule, the run history, and what else earlier runs
left come next. The settings below them stay closed until you
choose their title, which shows their state beside it: **Configuration**,
**Change terms**, **Connection settings**, **Local settings**, and **Accounting
of disclosures**. So does the schedule's form, under **Set up a schedule** or
**Change the schedule** in the **Run schedule** section. A warning about a
closed section shows outside it or opens it, and a failure that names a section
opens it.

### When a column name stops the save

The stored record bounds the length of every column name the exchange declares,
including one it never sends, refuses a name holding an invisible control or
text-direction character, and refuses a name a second column already uses
([PARSED_INPUT_BOUNDS.md](spec/PARSED_INPUT_BOUNDS.md#application-layer-parsed-input-bounds)).
The save names the column's position in the file, shows the name, and states the
rule it broke: fix the header row. The one-off exchange that just completed is
unaffected.

### Connection settings

A saved exchange has its own **Connection settings**, on its page. They hold
the coordination server its re-invites name, its TURN, STUN and WebSocket relay
urls, and, on a site that offers its own relay switched off, the **Use this
site's relay server** switch. Its runs use these. An exchange saved from a
run in this browser starts with the Connection settings that run used
([WEB_APP.md](WEB_APP.md#connection-settings)). **Check relays**, below
them, checks the relays its runs list with the settings as last saved
([WEB_APP.md](WEB_APP.md#checking-the-relays)). An exchange over SFTP has other
settings there ([Changing the SFTP server or
relay](#changing-the-sftp-server-or-relay)).

#### A Cloudflare TURN key

The Connection settings can also name a **Cloudflare TURN key**: its key id
and its API token, from your Cloudflare account. Each run then gets a TURN
server and a credential for that run from Cloudflare before it connects,
as the command line does for a `provider: cloudflare` entry under
[`connection.turn`](EXCHANGE_REFERENCE.md#connectionturn). The run's notice
states when that credential expires. A run waiting more than an hour for
your partner holds an expired credential, and Check relays does not
check Cloudflare's relay.

This browser keeps the API token for this exchange alone, apart from the
exchange's other settings, and the page never shows it again. Anyone who can
open this browser profile, or copy its files, can read it, and with it get
relay credentials billed to your account, so make a TURN key for this browser
alone: deleting that key in Cloudflare stops a lost token from working and
leaves your other keys alone. A backup, a command-line export and an invitation never
hold the token. Saving a one-off exchange that used a TURN key saves its
token too, unless you left the finished screen before saving. An exchange saved
after leaving that screen, restored from a backup or imported from the command
line keeps the key id but not the token, so its first run stops and asks you to
enter the token under Connection settings. No token is needed where the
exchange's Allowed relays leave out `turn.cloudflare.com`, since its runs then
do not use the key. When a run stops on the key, the exchange's page and the
recurring exchanges list say why and what to check: no token saved in this
browser, or Cloudflare refusing the key with HTTP 401 or 403 (a wrong token or
key id) or 404 (a key id that names no key on your account, mistyped or
deleted). The command-line export reads the token from
`cloudflare-api-token.txt` in the folder it runs in, which you create.

### The relays a saved exchange may use

A saved exchange keeps its own **Allowed relays**, under Local settings on its
page. Its runs connect through and enroll at only the relays an entry names, and
a re-invite names only those relays. A run still registers each new key at its
own relay's registrar whatever the list keeps. Your partner's side can still
connect through a relay the list leaves out, and the list covers relay servers
only: the STUN servers a run lists are still contacted. With no list set, its
runs use every relay they list. The entry form and the matching are those of
[`connection.allowed_relays`](EXCHANGE_REFERENCE.md#connectionallowed_relays),
and the controls those of [Allowed relays](WEB_APP.md#allowed-relays).

The list starts from the Allowed relays set on the review of the invitation you
accepted or created. A backup holds it, the command-line export writes it as
`connection.allowed_relays`, and an imported configuration keeps it as written.
An import that replaces or completes a saved exchange and sets no list keeps
the saved one.
An empty list allows no relay server, so the runs connect without one, and the
page says so. **Remove**, then saving, deletes the list, so the runs use every
relay they list.

### The receipt setting

A saved exchange that runs in this browser, over WebRTC or SFTP, has its own
**Signed receipt** setting, on its page. It starts from how the run you saved
it from signed, and offers the choices of the invite and accept screens: turn on
**Sign a receipt**, which makes your signing key if this browser has none, and
chooses the key under your party name if there is exactly one; choose, make, or
load another; or turn it off.
**Save receipt setting** applies the change to later runs, scheduled ones
included. The console does not show it.

- **Your name is fixed.** The agreed terms state your party name, so a
  signing key made for another name is refused, and the setting says a different
  name needs a new key.
- **Turning it on.** Your partner has to sign receipts for this exchange too,
  or each run stops. The first signed run takes the certificate your partner
  presents and checks every later run against it. Where the exchange already
  holds your partner's fingerprint, from before signing was turned off, runs
  check against that one instead. If your partner has changed browsers or
  signing key since, the next run stops and shows both fingerprints:
  check the new one with your partner, then trust it there.
- **Turning it off.** Each run stops until your partner turns off receipts for
  this exchange too. The exchange keeps the fingerprint it holds for your
  partner, so turning signing back on checks the same certificate. A
  re-invite keeps it too.
- **Choosing another key.** Your partner's runs check the key this
  exchange signed with before, and refuse another. A key is chosen on each
  saved exchange, so change every one that signs with the key you are
  replacing. The next run with each partner stops on both sides until that
  partner trusts the new key, so a scheduled run that comes first is lost: agree
  on the change before it. Note the old key's fingerprint, under **Signing
  keys**, before you delete it: receipts it signed verify only with that
  fingerprint. After saving:
  - **You invited:** re-invite your partner, so their runs take the new one.
    In the web app they open the invitation, or, over SFTP, can paste it on
    their saved exchange's page, and confirm the change of fingerprint shown
    there. On the command line, `alcove accept` names both fingerprints, asks,
    and writes the new one as `signing.partner_fingerprint` ([CLI.md](CLI.md#taking-a-new-invitation-into-a-kept-configuration)).
    Over SFTP the re-invite names the server, folder, and relay the exchange
    already has.
  - **You accepted:** your partner's next run stops and shows them the new
    fingerprint: ask them to check it with you and trust it. On the command
    line, the message prints the `alcove config set
    signing.partner_fingerprint=...` command that trusts it.
- **A signing key that is not in this browser.** The setting names its
  fingerprint and says to load it from its file or choose another; its runs
  stop before connecting until you do (see [An exchange that signs
  receipts](#an-exchange-that-signs-receipts)).

### An exchange run over SFTP

An exchange you ran over SFTP in this browser, as inviter or acceptor, can be
saved as recurring once it completes. An `alcove.yaml` on SFTP imported with
its `.alcove.key`, and a backup of an SFTP exchange, become one too (see
[Bringing a command-line configuration
back](#bringing-a-command-line-configuration-back)). Its runs, scheduled ones
included, connect to the SFTP server through the exchange's SFTP relay: the
one the completed run used, or the one you gave at the import. They sign in
with your own private key file or password: the one the completed run signed in
with, where you kept it as you saved the exchange, or one you give under **SFTP
sign-in** on the exchange's page.

- **Saving it is your choice, on at first.** Untick **Keep my SFTP sign-in for
  later runs** as you save the exchange, or **Save in this browser for later
  runs** on its page, and nothing of it is kept: each run you start asks for it.
  A scheduled run has nobody to ask, so it needs one saved.
- **When it is saved.** As you save the exchange, what the completed run signed
  in with. On the exchange's page, with the box ticked, once the SFTP server
  accepts it in the run you start, even if that run fails later. One the server
  refuses is not saved and does not take the place of the one you have. **Save
  sign-in** saves it at once, without a run. The page then says that it has not
  been tried yet: run the exchange once to try it.
- **What is saved.** Of a private key file, the key alone, in a form the browser
  does not let any page export; the file and its passphrase are not saved. A
  password is saved as it is. Anyone who can open this browser profile, or copy
  its files, can sign in with a saved key or read a saved password; a private
  key file is safer.
- **Changing it.** **Replace** takes another key file or password, and
  **Forget** removes the one saved. Removing the exchange removes it too, and so
  does saving another username under **Connection settings**, or an import that
  changes the server, its port, the username or the SFTP relay. An import that changes only the server's fingerprint keeps it, and where the
  files pin a new one, the question before the import says so. If the server,
  its port, the username, or the relay is changed after you type a password or
  open a key file, on this page or in another tab, what you gave is not used,
  and the page says so. Give it again. If you did not make the change, remove
  the exchange and import your own backup.
- **It stays in this browser.** A backup and an export never hold it. An
  imported exchange asks for it. An imported `alcove.yaml` that names its own
  credential keeps that for the command line, and this browser does not read it.
- **An exchange with a key Alcove made.** An earlier version made a key in the
  browser for each SFTP exchange. An exchange that has one still signs in with
  it, on its schedule too, until you choose **Forget** or another sign-in takes
  its place. Either deletes that key for good, since nobody has a copy, so
  **Forget** and **Save sign-in** ask you first. A run does not ask: it saves
  the new sign-in only once the server accepts it.
- **A sign-in that fails.** The run stops, and nothing is sent to your partner.
  The exchange's page, the list, the run history and the notification say so.
  Check the key or password. If it is wrong or this keeps happening, replace it
  under **SFTP sign-in**, or ask the server's administrator whether the account
  still accepts it. Where the page says only that the connection ended, run it
  again first. Repeated failed sign-ins can lock the account, so while the app stays open a schedule
  signs in once in its window where the server refused it or closed the
  connection, and at most twice in a row where the connection ended some other
  way. Restarting the app, changing the schedule during the window, or a second
  app window can add an attempt, and a run you start yourself is never held back
  (see [the
  limits](spec/MANAGED_EXCHANGE_SCHEDULE.md#a-sign-in-that-failed)).
- **Nothing saved, or a key this browser cannot use.** With nothing saved, a
  scheduled run stops without trying to sign in. With a saved key this browser
  cannot use, every run stops, one you start too. Give your key file or
  password under **SFTP sign-in**, and save it.
- **The server's fingerprint.** The exchange keeps the server fingerprint the
  completed run checked, and every run checks the server against it. If it holds
  none, a run you start on the exchange's page asks you to check the one the
  server presents, as the exchange screen did, and saves it if you trust it.
  Scheduled runs are held until one is
  saved, and connect to nothing. A window that passes meanwhile is not counted
  as missed, whenever you trust the fingerprint.
- **A connection that drops during a run.** The run connects again and the
  exchange goes on, whether you or the schedule started it. It checks the
  server's fingerprint again, and signs in with the key or password the run started
  with. Where the server stays out of reach, the run ends with a failed
  connection.
- **A server that ends every connection after a set time.** At the third drop
  of a run, by default, the run starts to sign in again for each look at the
  folder, and looks less often. It goes on however often the server ends the
  connection, but can take longer, and its page says so. Where one step, such
  as sending a large file, takes longer than the server allows, the run ends
  and says that the server keeps ending the connection: ask whoever runs the
  server whether that limit can be raised. Where that step was renaming a
  written message into place or, with
  [`write_without_renaming`](EXCHANGE_REFERENCE.md#setting-write_without_renaming),
  sending a message, the run says instead that a message may or may not have
  reached your partner: remove this exchange's files from the exchange folder
  on the server, then both of you start the exchange again.
- **A server that refuses for a short time.** A server can refuse the relay's
  connections for a short time, usually after failed sign-ins. A run you start
  on the exchange's page says so, and waits and connects again a few times
  unless you choose **Stop trying**; a scheduled run ends, and its schedule
  tries again inside the window.
- **Who goes first.** Each run takes its part in the key exchange from the
  exchange's directories, as a one-off run does, whichever of you invited.
- **The exchange files.** Every run uses the directory, or the two separate
  ones, that the exchange was saved or imported with, and keeps the exchange
  files on the server where the first run did, until you
  [change the folders](#changing-the-sftp-server-or-relay). Kept files are never
  deleted by a run, so they add up; each run leaves the earlier ones alone.
- **A run cut short while it waited.** With two separate directories, a run
  whose tab closed before your partner arrived leaves a file in the directory
  you write to. A run started before that file is old enough to be ignored,
  usually 1 hour, stops with an alert naming the file and that age. Try again
  once the file is that old. It can also be your partner's current file, where
  they use one folder and you use two, so check with them, and delete it on the
  server only if no other run is using this folder.
- **A name both sides use.** An imported `alcove.yaml` keeps its
  [`peer_id`](EXCHANGE_REFERENCE.md#fields-in-peer_id), this side's name in the
  exchange files. If your partner's is the same, a run cannot meet them. A run
  that starts after your partner's run has started says so, a scheduled one at
  your next visit; one that starts first can end as a plain no-show. If your partner keeps not
  arriving at agreed times, compare the two names. Your partner changes theirs;
  this app does not edit it.

Such an exchange does not do everything a WebRTC one does. Each of these is a
current limit, and its page says what to do instead:

- **Only the partner who invited can re-invite, and only on the same terms.**
  The re-invite names the exchange's SFTP server, folder, and relay, never your
  key or password or the server's fingerprint. The partner's saved exchange takes the
  fresh invitation in place ([Recovery: fast
  re-invite](#recovery-fast-re-invite)). An invitation does not state
  `lockless_rendezvous` on its own, so where the exchange sets it without
  `retain_files`, a partner that accepts afresh in the web app stops at the
  first contact with the message that the two handle the exchange files
  differently, and has to set it in the command-line tool's configuration and
  run the exchange there.
- **No Allowed relays on its page.** Its runs use its one SFTP relay.

Its backup and its export to the command line carry the SFTP relay; the
export writes it as `connection.sftp_relay`, which Alcove keeps and does not
dial. The export holds nothing of what this browser signs in with, so an
exchange saved from a run here exports with `private_key:
REPLACE_WITH_SSH_PRIVATE_KEY`, which Alcove refuses until you write `@` and
the path of a key file the account accepts there. An imported `alcove.yaml`
exports with the credential it named.

#### Changing the SFTP server or relay

When the SFTP server or its relay moves, change it under **Connection settings**
on the exchange's page: the relay's url, the server's address and port, the
folder or the two folders, and the username. Each can be changed alone. Your
partner is not told: tell them to change their own copy. A relay leads to one
server, so a new server needs a relay that leads to it: ask whoever runs the
relay whether its url changes too. A run already under way goes on with the
settings it started with.

- **Another server or port** removes the fingerprint saved for the old one. The
  page then reads the new server's fingerprint, without signing in, and asks
  whether to trust it. Ask the server's administrator for the fingerprint, and
  trust the one shown only if the two match. If you do not trust it, or leave the question,
  choose **Check the server's fingerprint** when you are ready. While a run you
  started on the page is under way, the page does not ask: check it once the run
  has ended. Until you trust one, scheduled runs are held, and nothing you sign in
  with is sent to the server.
- **Another relay, folder or username** keeps the server's fingerprint.
- **Your saved key file or password** stays, except when you change the
  username: it belongs to the old account, so it is removed from this browser.
  Give the new account's under **SFTP sign-in**: a scheduled run needs it saved
  there. A key that an earlier version of Alcove made in the browser cannot be
  recovered then.
- **One folder or two.** Choose **Use separate folders** to go from one shared
  folder to two, or **Use one folder** to go back, then save. The folders must
  already exist on the server. The save also sets how the exchange files are
  handled: with separate folders, each run keeps its files on the server; with
  one folder, a run deletes them as it goes, even if the exchange kept its files
  before.
  - **Choosing the other again before you save** brings back what the fields
    held, unless you have typed in the first folder field since, or the fields
    have taken folders saved in another tab.
  - **Going back to one folder**, the **Folder** field starts empty. Enter an
    empty folder that you can both use. Either of the two folders can hold files
    of earlier runs, and a run stops if it finds any: to use one of them again,
    agree with your partner that nobody needs those files there, and have them
    moved away first.
  - **A fixed `peer_id`**, which an imported exchange can hold, gets the date and
    time of each run when you go to separate folders: `site` becomes
    `site-%Y%m%d%H%M%S`. Without them the second run would stop, because its
    files would have the names of the first run's. Going back to one folder
    leaves it so.

Your partner has to change from one folder to two, or back, as well. Until you
have both done it, a run fails
([what each of you then sees](WHEN_A_RUN_FAILS.md#one-side-on-one-folder-the-other-on-two)).
The folder you write to is the one they read from, and the folder they write to
is the one you read from. If their account
sees the same folders under other paths, they use those. After the save, the page
shows these steps with your folders filled in, to copy and send:

- **In the web app**, on the exchange's page under **Connection settings**, they
  choose **Use separate folders** or **Use one folder**, enter the folders, and
  choose **Save connection settings**.
- **In the console**, they open the exchange's `alcove.yaml` and, on the review
  step, choose **Edit connection**.
  - For two folders, they choose **Use separate folders**, enter both, and choose
    **Use this connection**. Under **How files are handled**, they set
    **Timestamped filenames** and **Lockless rendezvous** to **Automatic** if either
    is **Off**, then choose **Save changes to alcove.yaml**.
  - For one folder, they choose **Use one folder**, enter it, and choose **Use
    this connection**. Under **How files are handled**, they turn off **Keep every
    exchange file** and set **Lockless rendezvous** to **Automatic**, then choose
    **Save changes to alcove.yaml**.
- **On the command line**, they run
  [`alcove config set`](CLI.md#changing-your-own-settings) in the folder that
  holds `alcove.yaml`. For two folders, which also turns on `retain_files`,
  `lockless_rendezvous`, and `timestamp_in_filename`:

  ```sh
  alcove config set --unset connection.server.path \
    connection.server.inbound_path=/folder/they/read \
    connection.server.outbound_path=/folder/they/write \
    connection.options.retain_files=true
  ```

  For one folder:

  ```sh
  alcove config set --unset connection.server.inbound_path \
    --unset connection.server.outbound_path \
    --unset connection.options.retain_files \
    --unset connection.options.lockless_rendezvous \
    connection.server.path=/shared/folder
  ```

The command in those steps quotes a folder that holds a space, or another
character a shell reads, and the steps then say to run it in PowerShell on
Windows. They give no command where a folder holds an apostrophe or a double
quote, holds a space and ends in a backslash, or holds a character that cannot be
seen, which the steps show as a code that starts with a backslash. They name the settings to change in `alcove.yaml` instead,
and for two folders that includes `lockless_rendezvous` and
`timestamp_in_filename`, which a file edited by hand must state. Your partner
enters the character itself where a code stands.

For two folders, a partner in the console or on the command line whose
`alcove.yaml` sets a `peer_id` with no date and time fields also
[adds them](EXCHANGE_REFERENCE.md#fields-in-peer_id) in the file, as in
`site-%Y%m%d%H%M%S`. Without them, the second run stops.

#### When the SFTP server's fingerprint changes

Each run checks the server by the fingerprint saved with the exchange. Where the
server at the same address presents another one, the run stops before it signs
in, and no run offers to accept the new one. The list of exchanges and the
notification of a scheduled run say so and send you to the exchange's page, which
names the server and shows both fingerprints. Nothing was sent, unless the run
met the new fingerprint as it connected again after its connection dropped: it
may have sent data by then, and the page says so. The schedule stays on, and the window is not counted as one
your partner missed.

1. Ask the server's administrator for its current fingerprint.
2. On the exchange's page, choose **Check the server's fingerprint** under
   **Connection settings**. The page reads the server's fingerprint, without
   signing in, and shows it beside the saved one.
3. If the new one is the administrator's, choose **Use the new fingerprint**. It
   takes the place of the saved one. Your sign-in, schedule and partnership
   stay, and you can run the exchange again.
4. If it is not, choose **Keep the saved fingerprint**. The SFTP relay may lead
   to another server: ask whoever runs the relay.

If the server presents the saved fingerprint again, the page says so, and you can
run the exchange.

Nothing is replaced if the server, its port, the relay or the saved fingerprint
was changed in another tab while the page asked.

A server that presents several fingerprints in turn, as several machines behind
one address can, needs all of them listed, and the page keeps only the one you
chose last. This page does not edit the list. Export the exchange for the command
line, list them under `host_key_fingerprint` in the `alcove.yaml`, remove the
exchange here, and import the `alcove.yaml` and `alcove.key` together, as for
[a setting this app does not edit](#when-a-setting-holds-the-runs).

## How a scheduled run happens

A run with nobody present needs the app installed and running on Chromium (see
[Installing the app](#installing-the-app)). At each agreed window the app reads
`input.csv` from the exchange's working folder and runs the exchange. Where that
is not available, a run needs you:

- **In an ordinary Chromium tab**, you start each run, with one action that
  reads from the working folder.
- **In Safari or Firefox**, which cannot hold a folder, you start each run and
  choose the input file for it.

The exchange's page says which of these applies. In the installed app, a
schedule says the app meets its windows itself. In an ordinary tab, the same
schedule says the tab never runs it on its own and names installing as the way
to get that. An exchange with no working folder in this browser says so in
either, since nothing can read the input with nobody present.

**An unattended run takes two parties.** Both parties' apps must be awake in the
same window, so you agree on the schedule with your partner, the way you agreed on the
terms (see [The schedule and its run
windows](#the-schedule-and-its-run-windows)). A partner who does not arrive in a
window is retried at the next one (see [A missed window is neither desync nor
attack](#a-missed-window-is-neither-desync-nor-attack)).

### Incognito and Guest windows on Chrome 153 through 155

**Do not create or open a recurring exchange in an Incognito or Guest window on
Chrome 153 through 155.** Use an ordinary window. On those versions, opening a
saved exchange in one of those windows stops the browser, closing every window
open in it, other sites' windows included ([crbug
562119515](https://issues.chromium.org/issues/562119515)). The application
cannot detect it or warn you first.

- **Measured crashing**: 153.0.8010.52, 154.0.8037.9, and 155.0.8059.2.
- **Measured fixed**: 155.0.8059.12 and 156.0.8064.0. No Chrome 154 build later
  than 154.0.8037.9 has been measured.
- **Ordinary windows and the installed app are unaffected** on every version
  measured.

## Installing the app

The hosted application is installable: it ships a complete web manifest and an
app-shell service worker, so a supporting browser offers to install it as an app
of its own. An unattended run needs the installed app for three things:

- **A window that keeps running.** The exchange runs in the app's own window,
  not in the service worker (WebRTC is unavailable there).
- **Launch at sign-in**, where the browser offers it, so the app is running
  without anyone opening it.
- **A lasting folder permission.** The browser keeps an installed app's
  permission to the working folder across restarts rather than asking again.

### Enabling launch at sign-in

Chromium-based desktop browsers have a per-app "start at sign-in" setting for an
installed app, reached from the installed app's own menu a few levels in; it is
the browser's setting, not the application's, so Alcove cannot turn it on and
does not ask to.

- **Chrome**: the app's menu > **App info** > **Settings**, which opens
  Chrome's settings page for the app, then **Start app when you sign in**.
- **Edge**: the app's menu > **App settings**, then **Auto-start on device
  login**. Edge also offers it in the notice it shows just after installing.

A browser that does not offer it cannot be made to: there, you open the app
before each window or start each run yourself (see [How a scheduled run
happens](#how-a-scheduled-run-happens)).

### Setting it up from an exchange's page

A scheduled exchange's page has a **Keep it running** section:

- **Install.** Where the browser has offered to install the app, the section
  shows an **Install Alcove** button that opens the browser's own install
  prompt. Only Chromium-based browsers make that offer to a page; elsewhere the
  section gives the install steps of the browser it is open in. In the installed
  app it shows neither. On every other page the browser's own install offer (on a
  phone, a banner) shows as the browser decides. The button appears only when
  the offer arrives while the scheduled exchange's page is open; otherwise, or if
  the browser refuses the prompt, the section gives the browser's steps instead.
  Edge may show no button at all, even after a reload, while its address bar
  shows an install icon.
- **The browser's install steps**, where no button shows:
  - **Chrome and Edge**: the install icon at the end of the address bar. In
    Edge, also the menu > **More tools** > **Apps** > **Install Alcove**.
  - **Safari on a Mac**: **File** > **Add to Dock**. The app it adds does not
    have the exchanges saved in Safari: download the exchange's backup in
    Safari and import it in the app. An SFTP exchange there asks for your
    private key file or password again ([An exchange run over
    SFTP](#an-exchange-run-over-sftp)). The section says so beside its install
    sentence.
  - **Any other browser**, a phone's or a tablet's included: no install step,
    since scheduled runs need desktop Chrome or Edge. The section says how to
    move the exchange there, by the same backup.
- **The checklist** of what else a run with nobody present needs: start at
  sign-in or the app opened before each window, the computer awake and online
  during the window, the same browser profile in an ordinary window, for an
  exchange over SFTP a saved key or password, and the exchange's folder holding
  `input.csv`. The section marks the items the page can see (sign-in saved,
  folder chosen).
- **Check readiness for next window** reports whether this page is the
  installed app, whether the folder can be read without a prompt and holds
  `input.csv`, and whether this browser can connect to the coordination server
  the exchange saved, the one its runs use. Where a run would refuse that
  address, it says so and contacts no server.
  Where that server does not answer, the check asks this app's own server for
  one small file. If that request also fails, it reports this device offline
  ([What works with no network](#what-works-with-no-network)).
  An exchange that runs over SFTP reaches no coordination server, so its check
  has no such line; it shows one only when this device is offline.
  It starts no run, does not contact the partner or test the relay, and changes
  nothing the next window depends on.

### What works with no network

The service worker caches the app shell and the build's static assets, so with
no connection the app still opens, lists the recurring exchanges, and shows each
one's page. Running or starting an exchange does not work offline, and each
control that would open a live run says so. A run needs the network for its
whole length, to reach your partner's browser, an agreed server, or a shared
folder, while your partner runs their side at the same time. The quick path's
entries stay open, since reading an invitation and writing an exchange file for
the command line reach no partner.

Safari keeps reporting a network with the Wi-Fi off, so an exchange's page also
asks this app's own server for one small file, sending no data:
when **Run exchange** is pressed, regularly while the page is visible, and
at once when the page comes back into view or the window regains focus. When
that request fails, **Run exchange** is held with the offline reason, and the
pressed run does not start.
The next request that gets through releases the hold. The file and the
interval: [The offline reading on an exchange's
page](spec/MANAGED_EXCHANGE_SCHEDULE.md#the-offline-reading-on-an-exchanges-page).

Every screen is cached each time the app loads with a connection, so all of them
open offline afterwards. A screen whose code is still missing says so: open it
once online.

The worker caches the app document and its build assets only. No exchange
traffic passes through it, and no exchange work happens in it.

### How a new version reaches an installed app

- Whenever the network is reachable, the app document comes from the network, so
  an online launch runs the version currently deployed.
- A new version installs in the background and takes over at the next launch.
  When one is ready while the app is open, the app offers a reload. During a run
  the browser asks you to confirm the reload, and declining keeps the run and
  leaves the offer standing.
- An installed app running its schedule looks for a new version once an hour,
  and reloads onto a waiting one just before a scheduled run starts, so that
  run uses it, never between the retries of one run. If the new version does
  not take over within a few seconds, the run goes ahead on the current one,
  and the app reloads before a later run. It waits while any window is
  running an exchange or has an unsent invitation or acceptance open, and
  while its own window shows
  something a reload would lose, such as a finished run's downloads or an
  unsaved change. The rule and how long an app can run an older version:
  [MANAGED_EXCHANGE_SCHEDULE.md](spec/MANAGED_EXCHANGE_SCHEDULE.md#applying-a-waiting-app-version-between-windows).
- After a build that may have run a harmful script, the project can deploy a
  service worker that does not wait: it clears the app's cached code and
  reloads every open page once, which interrupts a running exchange. Each page
  opens where it was first loaded, so you may have to find your place or open
  an invitation link again. Your saved exchanges stay. The app then does not
  open offline until the normal one is back.
- While a new version waits, the update notice says what is holding it back
  (a running exchange, an open invitation or file, results on screen, or an
  unsaved change) and how to clear each. You do not have to answer it: the
  app still updates before the next scheduled run nothing holds back. After
  the app updates itself, it says so once. When a scheduled run goes ahead on
  the older version because something held the update back, the exchange's
  run history says so and names what held it.
- An update replaces the app's cached code, not the browser's storage: the
  recurring exchanges, their secrets, and the accounting stay. A new version
  reads what an earlier one stored, and saves it in its own format the next
  time the exchange changes. If it cannot convert a saved exchange, it says so
  and changes nothing; the recovery is [a fast
  re-invite](#recovery-fast-re-invite).

## The schedule and its run windows

Both parties' apps must be awake at the same time, and neither can reach a
server to learn when the other is ready. The schedule is a recurrence and a
window width both parties agree on once, out of band; each app then runs against
its own clock.

### Where the schedule is agreed on, and where it lives

The two operators agree on a cadence and a window over their trusted channel,
as they agreed on the terms, and each enters it under **Run schedule** on the
exchange's page: the date and time of the first window on their own clock, how
often a window opens, and how long it stays open. Scheduling is off until
someone enters one, and turning it off returns the exchange to attended runs
only. The schedule stays in this browser: it is not part of the invitation or
the exchange file, nothing about it is sent to a server or to your partner, and
changing it is not a change of terms.

A cadence or window mistyped on one side produces windows that never overlap,
which shows as missed windows on both sides. To avoid that, the Run schedule
section offers the schedule as plain text to send your partner. It holds no
secret and states the next window in UTC, so the two copies can be compared line
by line. A partner using this app pastes it under **Set up a schedule** or **Change
the schedule**, which fills the date and time on their own clock, the repeat, and the
window length; text that is not a schedule is refused.

### When a window opens and closes

The recurrence is an anchor instant plus a whole-day interval, and each window
stays open for the agreed width. Both parties store the same anchor and
interval, so both compute the same window opens ([the schedule
object](spec/MANAGED_EXCHANGE_SCHEDULE.md#the-schedule-object)).

At its window open, each installed app waits for the partner across the window,
in repeated bounded waits: over WebRTC at the coordination server, under a
rendezvous id derived from the current secret, and over SFTP in the exchange
folder. If the handshake completes, the run continues (see [The second
run](#the-second-run-end-to-end)). If the window passes with no completed
handshake, the window is recorded as **missed** and the app moves on to the next
window. If a window passes while this app is not running, the app records the
miss when it next starts, and says that it was not running rather than that your
partner did not arrive. Both add to the count of consecutive misses, but what
the app says once they repeat depends on which they were (see [Retry and repeated
misses](#retry-and-repeated-misses)).

While the exchange's page or the recurring exchanges list is open, it shows each
new outcome as it is recorded, and again when you return to the window. An edit
you have not saved stays as it is.

Set a window of hours, not minutes. The two machines never exchange a clock
reading, so the width is what absorbs clock skew and a machine that woke or
launched late ([the
bound](spec/MANAGED_EXCHANGE_SCHEDULE.md#clock-skew-and-the-window-width)). A
missed window has no security meaning (see [A missed window is neither desync
nor attack](#a-missed-window-is-neither-desync-nor-attack)).

### Retry and repeated misses

A missed window is retried at the next agreed window, and nothing sooner: there
is no off-schedule retry, backoff, or immediate re-attempt. Whichever party was
present records the miss, and both meet again at the next window.

A single miss needs no action. A pattern of misses means the partnership is no
longer meeting: the partner stopped running the exchange, the two schedules
differ, or a machine's clock is wrong. The record counts consecutive misses
since the last success ([the schedule
object](spec/MANAGED_EXCHANGE_SCHEDULE.md#the-schedule-object)). Once the count
reaches the escalation threshold, the exchange's page, the recurring exchanges
list, and the between-visit notification show a coordination prompt. It says
either that this app was not running and how to keep it running, or that the two
schedules most likely differ and how to compare them, or, where neither is
clear, how many runs were missed and what to check ([the
rules](spec/MANAGED_EXCHANGE_RUNS.md#what-repeated-misses-say)). Each miss before
that gets its own notification (see [The between-visit
notification](#the-between-visit-notification)).

Repeated misses do not pause the schedule, and neither does a run whose
[partner data could not be
used](#partner-data-that-does-not-follow-the-protocol). Three things stop the attempts:
turning the schedule off under **Run schedule**; removing the exchange (see
[Removing a managed exchange](#removing-a-managed-exchange)); and answering
"No, or I'm not sure" at a failure check, which turns the schedule off (see
[Telling a desync from an attack](#telling-a-desync-from-an-attack)).

### Where a scheduled run's results go

A scheduled run writes the same results file an attended run produces, with
nobody there to download it, to one of two places:

- **The exchange's working folder**, beside the input. The run tries this first.
- **This browser**, whenever the folder cannot be written. The exchange's page
  offers the file at your next visit.

**The folder is granted while you are there**, on the exchange's page. At run
time the app only checks that the grant still stands; it never asks. A grant the
browser will not honour with nobody present, a revoked grant, or a failed write
lands the results in the browser instead, and the next visit says which
happened.

**Use a folder for nothing else.** While the grant stands, the site can read and
write everything in that folder (see
[SECURITY_DESIGN.md](SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)).
The app reads only `input.csv` there and lists nothing (see [The input file each
run](#the-input-file-each-run)). Removing the exchange drops the grant.

Results kept in the browser:

- **Are stored unencrypted.** The file holds the matched identifiers and the
  payload values the partner disclosed, readable by any script running on the
  site and by anyone who can read the machine's disk
  ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#results-of-a-scheduled-run-at-rest)).
- **Stay at least 30 days from the run**, and are removed the next time the app
  reads or writes the store: opening your list of recurring exchanges or the
  exchange's page, or a later run that keeps results. There is no timer, so an exchange nobody opens and that never
  runs again keeps them past 30 days.
- **Are removed at once** by removing the exchange, or by the page's clear
  control, which removes the kept results, any kept record files, and
  the notes about where results went without removing the exchange, files
  already in a folder, or the accounting of disclosures. It also drops the files
  this window holds of [runs you started](#where-a-scheduled-runs-results-go).
  Downloading them does not remove them.
- **Are at most 200 MiB**, the same cap as the input file. A larger result is not
  kept at all, and the next visit states its size and what to do about the
  working folder, which takes a result of any size: choose one, grant it again,
  or check that it exists and has room.

A run whose results were not kept still stands: it rotated the secret and filed
its disclosure, and the next visit shows the state beside the run's date.

Once an exchange has run, the app projects the largest result a further run on
the same terms could produce, the two parties' declared record counts
multiplied, and notes in the **Run schedule** section when that is above what
this browser keeps and the exchange has a folder, because a run with nobody
present lands its result in this browser only when it cannot write to that
folder. That is the most the terms allow, not what the next run will match: a
run that matches fewer records may leave a result that fits ([the
arithmetic](spec/MANAGED_EXCHANGE_RUNS.md#the-parked-results-of-a-scheduled-run)).

Each run writes its own results file, named by the exchange's label and the
run's date and time, so a later run never overwrites an earlier one. A
count-only run, or one whose terms give this party no output, writes no results
file.

**The run's record goes in the folder too**, for a scheduled run and for one you
start: the exchange record and its verification keys, as
`alcove-record-<time>.json` and `alcove-record-<time>.keys.json`, the names the
command line app uses. The record holds both parties' full terms, column names
and matching rules included, and no rows. The results file and the receipt have
the same time in their names. With that run's
input and results, the [Verify page](WEB_APP.md#checking-a-record-later) or
`alcove record verify` checks the record
([CLI.md](CLI.md#verifying-a-receipt)).

- **A run that stopped after sending** leaves its record there as well. The
  record says the run did not finish.
- **Protect the keys like results.** They are written beside the record, as the
  command line app writes them. With the record and your input, they can show
  which rows matched, even where the folder holds no results. Send an auditor
  the record without the keys.
- **Alcove never removes or replaces a record in the folder**, and `input.csv`
  is yours to replace: keep each run's input if you want to check its record
  later.
- **Where the folder does not take both files**, the run's results and its
  entry in the [accounting of disclosures](#the-accounting-of-disclosures) are
  kept as usual, and the exchange's page says so at your next visit. A run you
  start says so when it ends, and its page offers the files.
  A folder that already holds a file under either name takes neither.
- **Where this browser keeps the two files.** Where the folder did not take both
  files of a completed scheduled run, this browser keeps both, whether the results
  are in the folder or here. The exchange's page says where the results are and
  offers each of the two files to download under **Files from your runs**, for the
  same 30 days and under the same clear control as kept results. They are in no backup. Protect the keys here
  too: with your input, they can show which rows matched. The keys are written to
  the folder first, so a folder that refused only the record holds a copy of them
  too.
- **When the keys are lost.** Where the keys did not reach the folder, a scheduled
  run loses them unless this browser keeps them: it keeps none where the run left
  no results file or failed, where the folder did not take the results and they
  were too large to keep here, or where this browser had no room. A run you
  started offers them to download until you close or reload its window, also
  where it stopped after sending. Without the keys, the run's record cannot be
  checked against its files.
- **An app or browser closed while the files are being written** can leave the
  keys alone in the folder, and nothing on the exchange's page says so.

**A signed receipt goes with the results.** A scheduled run of an exchange that
signs receipts writes its signed receipt to the folder, named like its results,
or keeps it in this browser when the folder cannot take it. The receipt and the
results are written separately, so one can land in the folder while the other
is kept here; the exchange's page says where each went. A run with no results
file keeps its receipt the same way, and so does a run whose results this
browser would not store. The exchange's page offers a kept receipt for
download, and the clear control removes it with the results. A kept receipt
holds no row of your data. A run you start writes its receipt to the folder
under the same name, and never keeps it in this browser.

An attended re-run also writes its results, its signed receipt, and its record
into the working folder, beside the downloads its completion screen offers.
The screen gives the name the results file has in the folder, and names another
file only where the folder did not take it. Where the browser asks again for
folder access, the re-run asks for edit access before it reads its input, and declining
stops the run before it connects. Where the folder does not take a file, the
completion screen says so and still offers the download.

**Leaving the page does not stop a run you started.** It goes on while you use
other pages of the app, until you close or reload the window. Your list of
recurring exchanges says "Running now." for it, and the exchange's page shows
how far it is, or how it ended.

- **A question the run asks shows on whichever page is open**, such as whether to
  accept your partner's changed terms, and names the exchange. Opening another
  page, or clicking outside the question, does not answer it. Two questions are
  asked one after the other.
- **Stop this run** takes the place of **Run exchange** on the exchange's page
  while the run goes on, and ends it. While the run still
  waits for your partner, which the page says, nothing was sent, and nothing is
  recorded. Stopped at the question about your partner's changed terms, it sent
  no linkage key or payload, and your partner may have your terms and record
  count. Once it is exchanging data, your partner's run ends too, and some of
  your columns may have been sent: check the [accounting of
  disclosures](#the-accounting-of-disclosures).

**If you leave the page of a run you started**, the files that are not in the
folder stay in the window that ran the exchange until you close or reload it.
They are its results, its signed receipt, and its record with the
verification keys, where the folder did not take them or the exchange has no
folder. A run that stopped after it sent leaves its record and keys the same way.
The exchange's page offers them under **Files from your runs**, and you can run
the exchange again meanwhile: each run keeps its own files. A file stays there
once you have downloaded it.

- **The browser asks before you close or reload the window** while a run is under
  way, and after that only while one of these files is not downloaded. The
  update notice's Reload asks the same way.
- **This browser stores none of these files**, so once the window is gone, so is
  a file you did not download. What is stored is a note that names the files, for
  your next visit. It goes when you have downloaded them all. It is missing where
  this browser had no room to store it, or where the page says that something
  stored for the exchange cannot be read.
- **The clear control and removing the exchange** drop these files and the note.
  The clear control keeps a file that is still being written to the folder, and
  offers and notes it as usual if the folder then does not take it. Removing the
  exchange drops those files too. Neither can reach files held in another window:
  those go when that window is closed or reloaded.

### The between-visit notification

Between visits, the installed app reports through the operating system's own
notifications, shown from the same app that runs the exchanges. A notification
reports the same state the app shows at your next visit, only sooner. One
fires for each of these:

- **A scheduled run finished.** It gives the exchange's label and nothing else.
  The number of matched records is on the exchange's page. A run you start
  yourself is not notified.
- **A scheduled run finished and the backup is now stale.** Sent in place of the
  one above where the run could not write the backup into the working folder
  (see [The backup a scheduled run writes](#the-backup-a-scheduled-run-writes)).
- **A window has no input file.** Sent once in a window, while it is still open.
  The run starts once the file is in the folder (see [The input file each
  run](#the-input-file-each-run)).
- **A window was missed.** Sent once at its window. It says that your partner did
  not arrive, that this app was not running, or, where it can say neither, only
  that a scheduled run window was missed, and names the next window. It then
  says that both of you can choose **Run exchange** to run sooner, or, where
  the exchange still holds a failure that another run may not clear, to open the
  app. An app that wakes after
  several windows have passed reports them once ([catch-up on
  wake](spec/MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake)). Once consecutive
  misses reach the escalation threshold, it becomes the coordination prompt, and
  further misses are not notified unless their cause changes, and the steps with
  it. Where a run made
  after the missed window failed and needs you, the notification is that
  failure's instead.
- **A window was missed, probably from a desync.** Over WebRTC, after a key
  exchange that never saved its rotated secret, or a restore from a backup, it
  names the cause and the re-invite, once (see [A missed window is neither
  desync nor attack](#a-missed-window-is-neither-desync-nor-attack)).
- **A window passed while a setting held the runs.** Sent once, however many
  windows pass, it names the setting and the step (see [When a setting holds the
  runs](#when-a-setting-holds-the-runs)).
- **A run failed and needs you.** The title says what comes next, and the text
  says what happened and the step. At your next visit, the recurring exchanges
  list names the cause.

A failed run's title is one of these:

- **You need to do something before the next run.** The input file could not be
  read, lacks columns this exchange needs, or has a blank column it matches on
  (see [The input file each run](#the-input-file-each-run)), or is
  [too large to send](#an-input-too-large-to-send); this browser does not hold
  the exchange's signing key (see [An exchange that signs
  receipts](#an-exchange-that-signs-receipts)); this browser has no API token
  for the exchange's TURN key, or Cloudflare refused the token or key id
  (see [A Cloudflare TURN key](#a-cloudflare-turn-key)); your partner's
  terms and yours differ (see [When your partner's terms
  change](#when-your-partners-terms-change)); or, over SFTP, a message may not
  have reached your partner, so you remove this exchange's files from the
  folder on the server and both start again, or this browser cannot sign with
  the exchange's SFTP sign-in key, replaced under **SFTP sign-in**.
- **Could not sign in to the SFTP server.** The server refused the sign-in, the
  connection ended before the sign-in finished, a scheduled run found no key
  or password saved, or the server, username, or relay was changed after you
  gave the sign-in. Check the key or password, and give or replace it under **SFTP
  sign-in** on the exchange's page where none is saved, it is wrong or this keeps
  happening, or ask the server's administrator.
- **You need to settle something with your partner.** Their run refused your
  linkage terms (see [What the setup consent covers across
  runs](#what-the-setup-consent-covers-across-runs)); their set is [too large
  for this browser](#a-partners-set-too-large-for-this-browser), or their run
  [refused to send it](#a-partners-run-that-refuses-to-send-its-set); the two
  of you do not agree on signing (see [A partner that signs
  receipts](#a-partner-that-signs-receipts) and [An exchange that signs
  receipts](#an-exchange-that-signs-receipts)); they opened a data channel that
  can lose or reorder messages, which this browser refused before anything was
  sent; or their data [did not follow the exchange
  protocol](#partner-data-that-does-not-follow-the-protocol) or their run
  stopped as matching started; or, over SFTP, their run handles the exchange
  files differently, which can mean that one of you uses one folder and the
  other two. The exchange's page names this exchange's folders. The side that
  does not see the other's files reports that its partner did not arrive, so the
  page then names the folders too.
- **Your partner's data could not be used.** Your records were sent, but there
  is no result. The text says to contact your partner, and names the next
  scheduled run, which sends your records again (see [Partner data that does not
  follow the protocol](#partner-data-that-does-not-follow-the-protocol)).
- **Your networks did not allow a direct connection.** You and your partner were
  both online, but a network between you blocked the connection. The text names
  the relay setting to change on the exchange's page; later scheduled runs use
  what you save there.
- **This exchange needs a fresh invitation.** Your partner could not save the
  new secret, and this device holds no earlier one to reach them with.
- **This exchange may need a fresh invitation.** Your partner could not save the
  new secret, but the next run can still reach them; or, over WebRTC, a window
  was missed after a cut key exchange or a restore (see [A missed window is
  neither desync nor attack](#a-missed-window-is-neither-desync-nor-attack)).
- **This run failed and needs you to check with your partner.** Nothing on this
  device explains why the run could not verify your partner (see [Telling a
  desync from an attack](#telling-a-desync-from-an-attack)).
- **The run could not be completed.** Running again is the step. It is notified
  only where a change you made since has cleared the cause, such as allowing a
  column to be blank, where your partner's terms and yours differ and you
  declined theirs, or, over SFTP, where the
  server was refusing connections for a short time, usually after failed
  sign-ins (wait a few minutes, then try again), the server kept ending the
  connection (ask whoever runs it about its limit), or files from another run, or
  one with this side's name, were in the exchange folder (run the exchange from
  its page, which names them); others wait for your next visit.

Where every later run stops the same way until you act, the text says so. The
run control stays enabled throughout.

Each notification fires once, when its state begins, and a condition already
reported is not repeated at later wakes. A run that sent your records for no
usable result is notified each time it happens. The app remembers what it last reported
for each exchange, so an app relaunched while a state stands can report it once
more. Without notifications, you lose only the earlier report: every state is
shown at your next visit.

#### Turning notifications on

The app never asks for notification permission on its own: the prompt follows a
press of **Notify me between visits**, shown only in the installed app: with the
recurring exchanges, and at the end of the list under **For runs with nobody
present** on a scheduled exchange's page. In an ordinary tab, that list says
where to turn notifications on. A notification names the exchange by its label
and can show a window's time and how many windows have been missed.
Where a setting holds the runs, it shows that setting's name, which can include
a column name from the exchange's cleaning steps, and never a value, a url, or a
host. Where a scheduled run stopped on a [blank
column](#the-input-file-each-run), it shows that column's name.
The operating system may show it on a locked screen or mirror it to your other
devices. A denied permission, a dismissed prompt, a browser with no
notification support, and never turning it on all mean nothing is shown between
visits, and every state is reported at the next visit; a denial is reported
where the control was, naming the browser settings that undo it. Turning it
off is the same control.
The choice is a device preference kept in this browser, not part of an exchange
or its export.

## The second run, end to end

On the installed app, a run after the first one is **scheduled**, and nobody is
present:

1. **The window arrives.** The installed app begins the run, and no other run of
   the exchange can start until it ends (see [When a run is already in
   progress](#when-a-run-is-already-in-progress)).
2. **The input file is re-read** from the working folder by its name, with no
   prompt, and rejected if its columns cannot satisfy the standing terms (see
   [The input file each run](#the-input-file-each-run)).
3. **Rendezvous and handshake** with the partner's app, awake in the same
   window; a partner who does not arrive is a recorded miss, retried at the next
   window.
4. **The run saves the rotated secret, then exchanges data.** The changed secret
   is stored before any data is sent, as in an attended run
   ([MANAGED_EXCHANGE_CUSTODY.md](spec/MANAGED_EXCHANGE_CUSTODY.md#persist-before-success-ordering)).
5. **The outcome is recorded**, the disclosure is filed to the exchange's
   accounting, and the record and the results are written into the working
   folder, the results kept in the browser where the folder cannot take them (see [Where a scheduled run's
   results go](#where-a-scheduled-runs-results-go)). The next visit shows the
   results, the backup prompt, or the failure, and a notification reports it
   sooner (see [The between-visit
   notification](#the-between-visit-notification)).

The **attended re-run**, available on any platform, is the same run with you
present: open the app, pick the exchange, run it, and confirm the input file
(one action reading from the working folder, or choosing the file where the
browser cannot grant a folder). The results are written into the working folder
where one is granted, and the completion screen offers them and **download
updated backup**, since the secret just rotated. Take it, and the exchange shows
no warnings.

A re-run whose connection closed before the partner confirmed the final message
says so beside the results, in the words a one-shot run uses: your results are
complete, and the partner's copy is in doubt ([the clean
close](spec/WEBRTC_TRANSPORT.md#the-clean-close)). The run history does not
record it.

An attended re-run can also end with no partner: the wait runs out, no handshake
is attempted, and nothing leaves this device. The screen reports it as the
partner's absence, not a fault here, unless this device already holds a reason
its secret may no longer be the partnership's, which it reports instead (see [A
missed window is neither desync nor
attack](#a-missed-window-is-neither-desync-nor-attack)).

### The input file each run

Where the File System Access API exists (Chromium), you grant each recurring
exchange **one folder**, and every run reads its input from the file in it named
**`input.csv`** and writes its results and its record beside it. The command-line export works
in the same layout, so an exchange taken to the command line keeps the folder
(see [Exporting to the command line](#exporting-to-the-command-line)).

- **The grant.** You choose the folder on the exchange's page, with persistent
  permission where the browser grants it (the installed app). The record stores
  a pointer to the folder, never a copy of its contents
  ([MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md)).
- **What the app reads.** Each run looks up `input.csv` and reads it. The
  exchange's page reads the column names in its header, to list new columns
  under **Columns you send**. The app never lists the folder or reads another
  file in it, and writes only the files it names.
- **No folder yet.** An exchange with no folder (a fresh save, an import, or one
  whose folder was dropped) asks for one on its page, and no unattended run
  happens until one is chosen.
- **Browsers without the API** (Safari, Firefox): you choose the input file for
  each attended run, and no unattended run happens.

**Refreshing the input.** Each run reads whatever file stands under the name at
run start, so putting the current period's extract in the folder as `input.csv`
is the refresh. Overwriting the file in place, writing a temporary file and
renaming it over the name, deleting and re-creating it, and moving the old file
to an archive name before writing the new one all work. A run you start between
a delete and the new file's arrival fails as a missing file; overwriting or
renaming over the name leaves no such gap.

The record also holds the field delimiter you chose at the file step, so an
unattended run splits fields and writes its result file the same way. It applies
only to your side.

**The columns a run saves.** An exchange can hold no list of its columns, such as
one imported from a file that had none. Its first successful run finds them in
your file by their names, then saves them and how it cleaned them in the
exchange, so that later runs use the same ones when your file gains another
column.

- **What you see.** The run says which column each thing you match on came from.
  For a scheduled run, this is on the exchange's page, with what the run left
  under **Files from your runs** or **Results from earlier runs**. If a column
  is wrong, choose **Change columns and keys** on the same page.
- **When nothing is saved.** A run that fails, that you stop, or that matches no
  record saves nothing, and neither does one during which you changed the
  exchange's columns or keys.
- **Dates that fit two formats.** Where your dates do not show which format they
  are in, such as `03/04/1990`, the run saves the columns but not the cleaning,
  and says how it read the dates. If it read them wrong, write them as
  `YYYY-MM-DD` and run the exchange again.
- **If your browser cannot save them,** the run is still complete, and it says so.
  The next run tries again.
- **What it leaves alone.** Columns or cleaning steps the exchange already holds
  are not changed, and your partner is told nothing. Column names and cleaning
  steps are saved, never a value from your file.

Where an exchange lists its columns but none for something you match on, or for a
date of birth a key checks is missing, each run looks for that column in your
file by its name.

**A missing file.** A folder with no `input.csv` fails the run before any
connection is attempted, as a benign state. An attended run names the file and
the folder. An unattended run records a benign `input` failure, reports it by
notification, and goes on looking for the file while the window is open. It runs
once the file has been in the folder for about a minute without changing, so a
file still being copied is not read. If the window closes first, the missing file
is the outcome the next visit shows, and it does not count as a miss. You can
choose **Run exchange** yourself at any time in the window ([the
rule](spec/MANAGED_EXCHANGE_SCHEDULE.md#a-window-whose-input-file-is-missing)).
You can therefore move the file out after
each run and drop the next extract in before the next window, so the folder
holds input only around the run (see
[SECURITY_DESIGN.md](SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)).

**A file over the size limit.** The app reads an input file of up to 200 MiB, on
every path. A larger one fails the run before any connection is attempted. A run
you are watching, the between-visit notification, the saved-exchanges list, and
the run history on the exchange's page each name the limit. Use a file under
200 MiB, or run the exchange with the command line app, which takes larger files.
The record notes that the limit stopped the run, as it notes a missing file. For
an input failure with neither note, the saved-exchanges list and the run history
say only that the input file could not be used, and the between-visit
notification says that it could not be read.

**A file that cannot satisfy the terms.** On every path the app rejects an input
file that cannot satisfy the standing terms: every agreed linkage key must be
satisfiable, and no key's cleaning may drop every record. This catches the wrong
dataset, not a same-shaped wrong file; last period's file left in place is
reported separately (see [An input that has not changed since the last
run](#an-input-that-has-not-changed-since-the-last-run)). The shortfall is its
own state, with its own `failureKind`, distinct from an unreadable file, so an
unattended run that met it shows the two ways forward at the next visit: a file
covering every agreed key, or new terms agreed on with the partner over the keys
both files supply. The run control stays enabled. The message names no key or
field, since that detail is partner-authored.

Where the file read as a single column, the usual result of a field separator
other than the one the exchange reads it by, the next visit, the
saved-exchanges list, the run history and the notification name the separator as
the fix instead. The separator is one of the exchange's
**Local settings**; choosing another re-reads the input file and says whether it
then covers every agreed key, before the change is saved.

**A column with no values.** A run stops before it connects when a column it
matches on has no usable value in any row of the input file, such as a column
exported empty ([What counts as
blank](EXCHANGE_REFERENCE.md#columns-that-may-be-blank)). Nothing is sent and
the shared secret does not change. The run screen, the next visit, the
saved-exchanges list, the run history and the notification name the column. A
scheduled run that stops this way does not try again in that window. A Social
Security number column that holds only the last four digits stops the run the
same way where the keys need the full number, and each of those places says so.

- **If the file is wrong,** put a corrected file in its place and run again, or
  leave it for the next window.
- **If the column may be blank,** tick **May be blank** for it under **Local
  settings** on the exchange's page and save. Later runs go ahead without the
  matches that need the column. Alcove does not tell your partner about this
  setting, but your partner's software may be able to tell that the column had
  no values.

Local settings lists the columns the last run stopped on and those you already
allowed, since the page does not read the file there. A column with a very long
name is not listed
([the limit](spec/MANAGED_EXCHANGE_RUNS.md#the-other-members-of-an-entry)):
rename it in the file.

#### An input too large to send

A run sends each set of values in as many messages as it needs, and each set
must hold no more than the most values the partner states it can receive ([The
receive ceiling](spec/LINKAGE_MEMORY.md#the-receive-ceiling)). The party holding the
input checks its first round against that figure before building its first set,
and a later round checks each of its sets before sending it. A set over the
figure, or one that could not be counted, is refused. Retrying sends the same
set, so no retry is offered. Split the input into smaller files and set up one
exchange for each, or, for the first round's set, run the exchange with the
command line app over SFTP or a shared folder, which allow larger messages. An
attended run shows the set's size, the bound, and what to do; the next visit and
the notification state the bound and its figure, or that the set could not be
counted, and the remedy.

#### A partner's set too large for this browser

A browser can match a partner's set for one linkage key only up to a fixed size,
which it states to the partner when the run starts ([The receive
ceiling](spec/LINKAGE_MEMORY.md#the-receive-ceiling)). The partner refuses to send a
larger set, or this browser refuses it at its first part and tells the partner.
Either way, this party's own first set may already have been sent, so the run
history says the run did not complete and that whether any data reached the
partner is not recorded, and points at the accounting of disclosures. The same
partner input stops the same way at every window, so no retry is offered. The
remedy is for the partner to split their input into smaller files and set up one
exchange for each, or for you to run your side with the command line app. An
attended run this browser refused shows the partner's count and this browser's
ceiling.

#### A partner's run that refuses to send its set

A partner's run that refuses its first set tells this browser so, with one of
two fixed reasons: the set is too large
([above](#a-partners-set-too-large-for-this-browser)), or another cause. The
second is a state of its own: the run screen, the next visit, and the
notification say that the partner's run refused and to ask the partner, whose
own run reported why. No retry is offered, and the run history states the same
uncertain disclosure line as above.

#### A partner that signs receipts

A recurring exchange saved from a run that signed nothing signs no receipt. A
partner whose own run signs receipts stops each run of it after the terms
exchange, which can be after this party's first set was sent. The run screen,
the next visit, and the notification say that your partner signs receipts and
this exchange does not, and give two ways forward: ask your partner to stop
signing receipts for this exchange, or turn on **Sign a receipt** under
**Signed receipt** on this exchange's page (see [The receipt
setting](#the-receipt-setting)). No retry is offered, and the run history
states the same uncertain disclosure line as above.

#### An exchange that signs receipts

An exchange saved from a run that signed a receipt keeps signing: each run
signs with the signing key that run used, and checks the partner's
certificate against the fingerprint the partner presented then. So does a
command-line configuration that signs, imported with its key file ([Bringing a
command-line configuration
back](#bringing-a-command-line-configuration-back)): it signs with the
key chosen at the import, and checks the partner against the
configuration's `partner_fingerprint`, or, where it names none, against the
certificate the partner presents at the first run. That run saves the
certificate's fingerprint and names it: a run you start on the run screen, a
scheduled run in the diagnostic log. Where your browser cannot check
ML-DSA-87 signatures and the certificate has an ML-DSA-87 key, a warning
says that signature was not checked and how to check it on the run's receipt.
Either runs on a
schedule as any exchange does, and each scheduled run files its signed receipt
by the rule its results follow (see [Where a scheduled run's results
go](#where-a-scheduled-runs-results-go)). Four states stop its runs, and none
offers a retry:

- **This browser does not hold the key.** The run stops before
  connecting and nothing leaves the device. The run screen and the next visit
  name the key's fingerprint and say to load it from its file under
  **Signing keys**; without the file, choose another key in the
  receipt setting, then have your partner take the new key as [The receipt
  setting](#the-receipt-setting) describes. The notification says to load it from its file. The saved exchanges list marks
  an exchange whose key is not in this browser before any run meets it.
- **Your partner did not sign.** Their run presented no certificate, so
  they no longer sign receipts for this exchange. The run stops at the terms
  exchange, before any linkage key or payload was sent. The run screen, the next
  visit, and the notification say to ask your partner to sign receipts for
  this exchange again, or to turn off **Sign a receipt** on this exchange's
  page.
- **Your partner's certificate is refused.** Their certificate is
  damaged, for another name, or not the one this exchange holds for them. The
  run stops at the terms exchange, before it sends any linkage key or payload,
  and a scheduled run never takes a different certificate. Where it is not
  the one held, the run screen and the exchange's page at the next visit show
  both fingerprints, the one on file and the presented one, with **Trust the
  presented fingerprint**. Check with your partner first: if they changed
  signing key and the presented one is theirs, choose it, then run the
  exchange again; if they did not, ask them to sign with the key whose
  fingerprint is on file. It changes the fingerprint only while the exchange
  still holds the one the run was refused against. Note the one on
  file before you do: receipts your partner signed with that key verify only
  with it. The list
  says to trust it on the exchange's page or ask them to sign with the one
  on file, and the notification says to open this app and check its
  fingerprint with your partner. A re-invite keeps the fingerprint on
  file. A presented certificate that is damaged or for another name is
  refused for that, with no trust control: the run screen names which and
  says what your partner should fix; the next visit, the list, and the
  notification say what they say for any other refusal. For any other
  refusal, the run screen, the next visit, the list, and the notification
  say to ask your partner to check how they sign. An acceptor can also
  take a partner's invitation that names a new fingerprint, over SFTP by
  pasting it on the exchange's page, over WebRTC by opening its link in
  the browser, and confirm the change there ([Recovery: fast
  re-invite](#recovery-fast-re-invite)).
- **Your partner has a different fingerprint for you.** Their run stops yours
  after the terms exchange, which can be after this party's first set was
  sent. The run screen says that their run stopped too: ask your partner to
  check with you that the fingerprint this exchange signs with is yours and to
  trust it on their side, then run the exchange again, or, if this browser still
  holds the key they have on file for you, choose it under **Signed
  receipt**. The list and the notification say to ask your partner to check your
  fingerprint with you and trust it.

A signing key made in a browser that signs with ML-DSA-87, such as Chromium,
signs with ML-DSA-87 as well as P-256. In another browser it signs with P-256
alone. A key
that signs with P-256 alone keeps working, and partners accept it. To sign with
both, make a new key in a browser that can and choose it on each exchange
([The receipt setting](#the-receipt-setting) says what that costs).

An exchange holds one fingerprint for your partner, shown under
**Configuration**. No run replaces it. It changes when you trust a new one
after a refused run, take your partner's invitation that names another, or
import a backup or an `alcove.yaml` over the exchange. To verify a receipt your
partner signed with an earlier key, enter that key's fingerprint on the Verify
page, from your own notes or from your partner ([Checking a record
later](WEB_APP.md#checking-a-record-later)).

#### Partner data that does not follow the protocol

This browser refuses partner data that does not follow the exchange protocol: a
malformed or out-of-order PSI setup, an unreadable response or payload, a terms
message missing a required field, or another protocol version. No retry is
offered. The run screen says to ask the partner to check that they run a current
version of Alcove, and shows what was refused; where the two parties run
different protocol versions it says so, naming which runs the older one where it
can tell. The next visit and the notification say to check with the partner
which version each runs, and that whoever runs the older one updates it. The run
history states the same uncertain disclosure line as above.

Where the exchange completed and the result then could not be built from the
partner's data, your records were sent and there is no result. The run screen,
the next visit, and the notification say so, with the run's date. Contact your
partner: the usual cause is their software or settings.

The schedule keeps running on its dates, and each run sends your records again.
The message names the next one. If you would rather wait until your partner has
corrected the cause, turn the schedule off under **Run schedule**.

The warning stays on the exchange's page and in the recurring exchanges list
until a run completes with a result. A missed window or another failure after it
is shown as well and does not replace it, and a later run that ends the same way
gives it a new date and a new notification. The accounting of disclosures holds
what each run sent.

A partner whose run stopped as matching started is a state of its own: the run
screen, the next visit, and the notification say that the partner's run stopped,
and to make sure you both run the current version of Alcove, then run the
exchange again. No retry is offered, and the run history states the same
uncertain disclosure line.

#### An input that has not changed since the last run

Last period's extract left in the folder reads, satisfies every agreed key, and
links last period's rows again. Where the input file's last-changed time is
earlier than the exchange's last successful run, the schedule section says the
file has not changed since that run, states the run's time, and says to put
this period's file in place before the next window opens. Every way of
replacing the file listed above changes that time.
The note blocks nothing: the run control, the cadence, and the unattended
windows stay as they are. It shows nothing where the time cannot be read, where
the exchange has no successful run, or where the exchange has no schedule.

### When a setting holds the runs

A saved exchange can hold a setting no run can use, such as a coordination
server with a path written in its host, or a relay url with a port of 99999.
The exchange still opens, but it does not run, on its schedule or from its
page, and a scheduled window that passes meanwhile is not counted as missed,
whether Alcove next checks the schedule before or after you correct the
setting. It can be backed up unless a setting may hold a credential, such as a relay url
with a user name in it; the page then says what to do. Its page and its row in
the list name the setting:

- **Your own relay url, the coordination server of an exchange you invited your
  partner to, or the SFTP server's address, folder or username.** Correct it under **Connection settings** on the exchange's
  page and save.
- **What your partner's invitation set.** Ask your partner to invite you again,
  and accept the new invitation.
- **The SFTP server's fingerprint, until you trust it.** Only scheduled runs are held.
  Choose **Check the server's fingerprint** under **Connection settings**, or run
  the exchange and answer the question.
- **A setting this app does not edit**, such as this side's name in the SFTP
  exchange files or a cleaning step of your own. Export the exchange for the command line, correct
  the setting in the `alcove.yaml`, remove the exchange here, and import the
  `alcove.yaml` and `alcove.key` together. Or set up the exchange again with
  your partner. For an SFTP exchange saved from a run here, also write `@` and a
  key file's path at `private_key` before the import.

Removing the exchange and importing its two files loses what the files do not
hold. Note these first, and set them again after the import:

- the label, the schedule, and the working folder
- the API token of a Cloudflare TURN key, and whether the exchange uses this
  site's relay server
- the SFTP private key file or password, which you give again on the
  exchange's page

The run history, the accounting of disclosures, and any results and record files
kept here are deleted with the exchange and do not come back, so export the
accounting and download the results and those files first. The import asks again
for your signing key, and for
the relay and your side of an SFTP exchange. Your partner has nothing to do,
unless they administer the SFTP server: the files hold the current shared
secret. Turn on the same schedule you agreed with them.

Runs start again once the setting is corrected. An exchange restored from a
backup that holds such a setting is held the same way. A cleaning step in the
agreed terms does not hold the runs.

No backup is made of an exchange whose settings hold a credential written as a
value, a relay url that may hold one, or an ordered map or a set (`!!omap` or
`!!set`) in `provider_options`, since this app would refuse to restore
it. Its page names the setting and the step: correct your own relay url under
**Connection settings**, ask your partner for a new invitation where theirs set
the url, and otherwise set the exchange up again with your partner, leaving that
setting out.

## Running from one device

A recurring exchange runs from one browser on one device. Two copies that both
run split its shared secret: the first to run changes it, and the other copy can
no longer connect to your partner (see [Desync detection and
recovery](#desync-detection-and-recovery)). Exporting the exchange only writes
files, and neither export stops this copy: what moves the exchange is running
it somewhere else.

### When a run is already in progress

Only one run of an exchange happens at a time in a browser profile: a second
tab, or a run you start while a scheduled one is under way, waits or is told a
run is already in progress. During a scheduled window that lasts as long as the
window does, since the app keeps waiting for your partner across it. A run that
connects just before the window closes holds on until its exchange finishes,
which can be after the window is over.

The downloads and the terms controls stay available while a run is under way.
The run uses the terms it started with, and a change you make meanwhile is what
the exchange holds after it. Creating a fresh invitation and changing the relay
registration wait for the run to end, and the page says where the run is and
how to end it sooner.

### Moving the exchange to another device

To run the exchange in another browser or on another device, **Download a
backup** from the exchange's page and import that file there (see [Eviction
recovery is the import flow](#eviction-recovery-is-the-import-flow)). The
download changes nothing here but the backup state: the exchange stays runnable,
with its schedule as it was.

The first run elsewhere moves the exchange: it replaces the shared secret, and
the copy here can no longer connect to your partner. The page says so beside the
download, says that the file contains the [accounting of
disclosures](#the-accounting-of-disclosures), and, on an exchange scheduled
here, says to turn the schedule here off. Over WebRTC, a run of the copy here after a run elsewhere meets no partner,
since where the two parties meet is derived from the secret; its no-show message
and missed-window notification say that importing the exchange again here makes
it runnable. Over SFTP, the two meet in the exchange folder and their key
exchange fails, unless the partner kept the earlier secret. Importing the newer
backup here asks about the older copy: choose to replace it, and it takes the
backup's secret and terms in place, keeping its run history and adding the
backup's accounting of disclosures to its own. Where the backup does not list the columns you receive, or sets no
Allowed relays, the list stored here is kept. Where it does not name your
partner's fingerprint, the one stored here is kept too, and signed runs check
your partner's certificate against it.

Both downloads, the backup and the [command-line
files](#exporting-to-the-command-line), stay available while a run of the
exchange is under way, in this tab, another tab, or on its schedule. A file
downloaded then holds the secret that run is about to replace, so the page says
so beside both and asks you to download again once the run ends; the run's
change of secret also puts the backup state back to asking for a backup.

**The file is a credential.** It holds the exchange's shared secret in plain
text, like the command line's `.alcove.key` ([Key file
security](SECURITY_DESIGN.md#key-file-security)). Store it where only you can
read it, never send it over an unencrypted channel, and use an encrypted
location or a secrets manager if you want it encrypted at rest. It also shows
whoever reads it your partner's name and the categories, counts, and dates of
what you disclosed, from the accounting of disclosures, unless that was [too
large](#the-accounting-of-disclosures) for it. The secret stays usable
until a run changes the secret or the secret expires. If a copy leaks, follow
the [compromise response](SECURITY_DESIGN.md#compromise-response): tell your
partner over another channel and send a fresh invitation.

### Exporting to the command line

Where your organization can run installed software, the exchange's page has a
collapsed **Run this from the command line** panel beside the backup panel. It
downloads two files for `alcove exchange` to run under the host's own scheduler:

- `alcove.yaml`: the agreed terms and the connection settings. It does not hold
  the exchange's shared secret. If the configuration you imported has a key or
  a password in a setting the import does not check, such as the address of its
  wake call (`connection.server.provision`), it stays in this file.
- `alcove.key`: the exchange's shared secret, in plain text, under the key
  file's custody rules ([Key file
  security](SECURITY_DESIGN.md#key-file-security)).

Saved into one folder, the two are what the command the panel shows opens. The
command names the key file (`--key-file=alcove.key`), since the command line
writes `.alcove.key` and some browsers drop a leading dot from a download's
name. Any other command you run there, such as `alcove check`, uses
`alcove.key` where there is no `.alcove.key`; with Alcove 0.9.0-beta.3 or
earlier, give it the same option.

The command reads `input.csv`, appends to `exchange.log`, and writes each run's
result into the folder under that run's time stamp; on an exchange with an
agreed schedule it waits for the partner (`--peer-timeout`) as long as
the agreed window. The panel shows the command as the console's hand-off does
([Graduating to a scheduled run](CONSOLE.md#graduating-to-a-scheduled-run)): run
from Alcove's published image over the folder, with each path the configuration
names outside it mounted at its own path. Beside it are the cron and Task
Scheduler lines for the agreed schedule, or daily at 2am for an exchange with
none ([the scheduled
lines](spec/MANAGED_EXCHANGE_SCHEDULE.md#the-command-line-exports-scheduled-lines)),
and a cron line for an installed `alcove`. The rules for a scheduled
command-line run: [Scheduling the run](CLI.md#scheduling-the-run).

The export only writes files: the exchange here stays runnable, with its
schedule and backup state unchanged. It stays available while a run of the
exchange is in progress, with a note that the run is about to change the
secret the key file holds, so you download again once it ends. Every run, here
or from the files, replaces the shared secret, so the backup panel beside it
says, for both downloads, to import the exchange again to use it here after
running it elsewhere, and, on an exchange scheduled here, to turn the schedule
here off;
otherwise whichever copy runs second fails to connect ([Desync detection and
recovery](#desync-detection-and-recovery)). Importing the newer `alcove.yaml`
and `alcove.key` brings the current secret back, replacing the copy here in
place ([Bringing a command-line configuration
back](#bringing-a-command-line-configuration-back)).

An exchange that signs receipts exports its `signing` block with your
partner's fingerprint and an `identity_file`: the path the configuration you
imported named, or else the name this browser offers the identity's file
under, in the same folder. Saving a change to the receipt setting
drops the imported path. This browser cannot write that file, since the
identity's key cannot leave it. The panel names the file and the fingerprint
of the identity it must hold, the one this browser signs with: your partner
refuses a run signed with any other. For a name this browser chose, the panel
says to save the file into the folder, where only you can read it: the file
this browser offered when it made the identity, or the file you loaded the
identity from. If you have neither, the exchange cannot sign on the command
line, so keep running it here. For a path your configuration named, it says
to check that the file there holds that identity. Without the file,
`alcove exchange` stops before it contacts your partner, naming the path.

Two things are not in the files:

- **The schedule.** The command line does not read it; the cron entry or
  scheduled task is the schedule there, set to the window the partner expects.
- **The accounting of disclosures**, which the backup file contains and these
  files do not. To keep a copy with them, export the accounting as CSV.

`alcove.yaml` holds the TURN, STUN and WebSocket relay addresses of the
exchange's Connection settings, and the relay your partner's invitation named,
so a command-line run uses the same ones. Of the TURN and the STUN servers it
lists, it uses only the first ([the stated
limit](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator)). No relay
credential is in the file: each run makes its own from the shared secret. An address that may hold a
credential stops the export, naming the setting to correct.

This site's own relay is the exception. A command-line run can use it only where
your partner's invitation names it with its registrar, or the exchange is
enrolled there under Relay registration. Otherwise `alcove.yaml` leaves it out,
even where the Connection settings name it, and the panel says so where runs
here use it: for a relay on the command line, set one of your own under
Connection settings and download the files again.

A run on the command line contacts the STUN servers from the scheduling machine,
which then learn that machine's address instead of this browser's. Where neither
the Connection settings nor the invitation names a STUN server, a run uses the
default. The command line warns about the default on every run only where the
configuration lists no `turn` server either, or `allowed_relays` leaves out every
one. Name a STUN server under Connection settings to replace the default ([STUN,
and what it discloses](CLI.md#stun-and-what-it-discloses)).

The two files are the command line's working copy, not a backup: every run there
rewrites `alcove.key`. Downloading them does not change the exchange's backup
state.

#### Editing the scheduled lines

The panel's lines name placeholders: set `/path/to/your/exchange-folder` to the
folder holding the two files, and `/path/to/alcove` to where Alcove is
installed. Each run appends to `exchange.log` in that folder.

- **Add a cron line with `crontab -e` as the account that will run the
  schedule**, not with `sudo`: a line in root's crontab runs Alcove as root.
- **A path or name pasted between double quotes** in a Linux or macOS command
  takes a `\` before each `$`, backtick, `\`, or `"`, and each `!` is replaced
  with `"\!"`, quotes included. In PowerShell, put a backtick before each `$`,
  backtick, or typographic double quote instead; a `"` cannot be pasted there.
- **A folder in a `--mount` option** cannot hold a `,` or a `"`.
- **In a cron line**, write each `%` in a path as `\%`.
- **A scheduled job does not use your shell's `PATH`**, so check that
  `/usr/bin/docker` is where Docker is installed (`command -v docker`).
- **A folder owned by the image's account** (you ran `chown 1000:1000` on it)
  needs no `--user` option: leave it out of the Docker command and the cron
  line.
- **The times are in UTC**, from the time the exchange is agreed to open. cron
  and Task Scheduler read the machine's own time zone, so on a machine not set
  to UTC, change the hour to that zone's time, and the weekday or Task Scheduler
  start date where that change crosses midnight. For a schedule cron cannot
  state, the cron line runs daily and starts the exchange only on the days
  counted from the first window.

### When your relay runs a registrar

A relay run from the reference deployment accepts only credentials made from the
relay key it holds for each exchange, and that key changes each time the shared
secret rotates. When the relay in the exchange's Connection settings runs the
Alcove relay registrar, enroll the exchange there once, under **Relay
registration** on its page. The section is shown only while its Connection
settings name a TURN relay, or the exchange is already enrolled or has a registration pending. Enter the
registrar's address, the exchange id to hold the key under, and the relay-owner
token. The token is sent with that one request and kept nowhere. Leave it empty
when the registrar already holds the exchange's current key, as after enrolling
it from the command line ([Registering the relay key at your
relay](CLI.md#registering-the-relay-key-at-your-relay)).

After that, each run that relays through your relay registers the key derived
from the new secret, signed with the key being replaced, before it lets the
exchange go. A fresh invitation from here registers before it is shown, and
names the exchange id beside your WebSocket relay, where its Connection settings
name one.
An exchange accepted from an invitation naming your partner's relay registers
the same way, and its runs list your relay beside your partner's. Enrolling and
stopping registration wait while a run of the exchange is under way. If the run
is in this window and still waiting for your partner, **Stop the waiting run and
enroll** ends it and enrolls; the token you entered is kept if the enrollment is
refused because a run started.

A registration the registrar does not confirm is kept on the exchange and tried
again before the next run connects. If it still fails, the run stops before
contacting your partner and says why. Where the registrar refused, enroll the
exchange again with the relay-owner token, choosing to replace the key it holds.
A fresh invitation whose registration was not confirmed needs the same, and is
not tried again: no run can register the key that invitation made. A
registration pending with no registrar enrolled waits for you to enroll the
exchange. While a registration is pending, the recurring list and the
exchange's page say since when and what to do ([the pending
registration](spec/MANAGED_EXCHANGE_CUSTODY.md#the-pending-relay-registration)).

The enrollment travels with the exchange: a backup holds the registrar and any
pending registration. The command-line export writes the registrar and the TURN
urls it registers for into `alcove.yaml`, and a pending registration into
`alcove.key`, which the first command-line run tries again before it dials; the
export is refused while a fresh invitation's registration is pending. It writes
the relay your partner's invitation named as named, the site's [default
relay](DEPLOYMENT.md#the-default-relay) and its registrar included, and a
command-line run using that relay registers there first. The export panel names
that registrar and says whether a run registers there ([what a registrar
learns](../PRIVACY.md#what-supporting-services-can-observe)).

### Bringing a command-line configuration back

An `alcove.yaml` written for the command line imports here on its own, without
its key file, whichever channel it runs over. It lands as a
**configuration-only** exchange: the agreed terms, the connection, and the local
settings, with no shared secret. Read it in, edit what is editable, download it
again, and run it where the data and the scheduler are. The page shows the
command to run; if the key file is named `alcove.key`, not `.alcove.key`, and
Alcove there is 0.9.0-beta.3 or earlier, add `--key-file=alcove.key` to it.
The list's one import control takes an
`alcove.yaml`, as it takes a backup file ([Eviction recovery is the import
flow](#eviction-recovery-is-the-import-flow)).

**To run the exchange in this browser, choose its `.alcove.key` too**, in the
same pick as the `alcove.yaml`. The file chooser may hide it until hidden files
are shown, since its name starts with a dot; one exported from this browser is
`alcove.key`, which is not hidden. The pair lands as an exchange that
runs here, and the import names each setting of the file it keeps with no
control here: its column types and cleaning steps in those words, and any other
in the file's own snake_case. Before the first run here, stop the scheduled command-line run of
the same exchange: each run on either side changes the shared secret, and the
copy that falls behind can no longer connect to your partner. The pair import:

- **Takes only the key file Alcove wrote.** A file that is not JSON, holds no
  shared secret or one Alcove would not write, has an `expires` that is not a
  date and time, or holds any other field is refused, saying which, without
  showing what the file holds. A key file recording an unconfirmed relay key
  registration imports, and the first run here tries it again where the
  `alcove.yaml` names the registrar (see [When your relay runs a
  registrar](#when-your-relay-runs-a-registrar)).
- **Takes only an exchange this browser runs.** A filedrop configuration is
  refused with its key file, and so is an sftp one whose server is not a
  plain address; import the `alcove.yaml` on its own to edit it here. A `signing` block with `mode: none` asks for no
  receipt, so it runs here and is kept as written.
- **Asks which key signs a `certificate` block.** The import stops and
  asks for the signing key whose certificate names your party, as
  `linkage_terms.identity` states it: one already in this browser, or the
  signing key file the command line signs with (`signing.identity_file`), loaded
  as **Signing keys** loads one. A signing key for another party is
  refused and not added to this browser, and a configuration whose terms
  name no party is refused. The exchange
  then signs its receipts here, as [An exchange that signs
  receipts](#an-exchange-that-signs-receipts) states, and checks your
  partner's certificate against the configuration's `partner_fingerprint`.
  The import names the party and the fingerprint of the identity it signs
  with.
- **Asks for the SFTP relay and your side of an sftp configuration**, the
  inviter's file and the acceptor's alike. The relay is filled in from the
  file's `connection.sftp_relay`, or else from this browser's SFTP relay
  setting, and the import does not finish without one. The exchange then
  runs here as [An exchange run over SFTP](#an-exchange-run-over-sftp)
  states. It holds nothing to sign in with, so its page asks for your own
  private key file or password; a credential the file names is kept for the
  command line.
- **Refuses a second copy.** An exchange is recognized by its shared secret: if
  this browser already holds the key file's secret, nothing is imported and the
  refusal names the exchange.
- **Asks about an exchange you already have.** Where an exchange in the list has
  the same terms and side, the import stops and names it. The columns you
  receive count only where both state them, since a first run fills them in.
  You can complete or replace that copy with the files, keeping its run
  history, schedule, and accounting of disclosures as one entry; keep it; or
  add the files as a new exchange. Where replacing it changes its server, port,
  username or SFTP relay and an SFTP sign-in is saved for it, the question says
  that the sign-in will be removed. Where a sign-in is saved for it and the
  files keep that account and relay but hold a server fingerprint it does not, the
  question says that the sign-in is kept. If you had trusted another one,
  replace the exchange only if the server's administrator confirms that the
  server's fingerprint has changed. If you had trusted none, as after you change the
  server under **Connection settings**, you can cancel, choose
  **Check the server's fingerprint** on its page, and then import the files again.
  If you save, change or forget its sign-in in another tab while the question is
  open, and the question would then say something else of the sign-in, nothing is
  imported on your answer: the question is asked again as things stand.
  Where the
  files do not list the columns you
  receive, completing or replacing keeps the list stored here, and the same
  goes for the Allowed relays: runs here then do not use a relay from the files
  that the kept list leaves out, and the import names each one. Where the files
  do not name your partner's fingerprint, the one stored here is kept too, and
  the import names it; signed runs check your partner's certificate against it.
  Replacing takes
  the files' TURN, STUN and WebSocket relay addresses, and keeps the copy's own
  for each kind the files name none of, which the import names. Where the copy's Connection settings
  name this site's own relay and its export leaves that out of `alcove.yaml`,
  replacing keeps it, unless the file already names 8 TURN addresses. Where the
  export writes it and you took it out of the file, replacing removes it.

The secret is kept only in this browser's stored copy of the exchange. The
import marks the exchange as restored, and it shows as needing a backup until
you export one.

A configuration imported alone **does not run in this browser**: its row in the
list says so, and its page says why. A webrtc configuration has no
secret here, and an sftp one neither a secret nor an SFTP relay; this
browser runs no filedrop exchange; and a webrtc
configuration's `signing` block in `certificate` mode runs here only with the
identity chosen when its key file is imported with it.
Importing a configuration changes nothing on the other machine.

What the import accepts:

- **A file Alcove itself would load**, or a refusal naming the fields to fix. A
  file from a newer version of Alcove is refused as one, and a setting this app
  does not recognize as possibly from one; reload the page and import the file
  again. A cleaning step this app does not know is imported. One of your own holds the
  runs ([When a setting holds the runs](#when-a-setting-holds-the-runs)), and a
  run is refused on one in the agreed terms.
- **A connection this app can hold.** A webrtc connection may hold a rendezvous
  address, its `allowed_relays`, its `options`, which runs here do not use, and
  the relay addresses in `turn`, `stun` and `websocket_relay`. A PeerJS server
  key is refused by field name. A filedrop or sftp connection is held whole.
- **Relay addresses, without a credential.** With the key file, they become the
  exchange's Connection settings, and the import lists each one, the
  `relay_registrar` the exchange registers its relay key at, and the addresses
  the file gives under `invitation_relay` as your partner's, so check that you
  know them: they decide which servers see the exchange's traffic and
  connection details. Imported alone, they stay in the configuration, its page
  shows them, and it exports them back. Refused are more than 8 addresses of one kind, an address that may hold a
  credential, and an address no run can use, those under `invitation_relay`
  included, each named by its setting and place.
- **The rest of a file with relay settings this app cannot use.** The import
  leaves these out and names each one: a `turn` entry with a `username` and
  `credential`, since this app makes a relay's sign-in from the shared secret,
  and, where the file is imported alone, its `relay_registrar` and any
  Cloudflare TURN key. The `alcove.yaml` you export here is without them, so
  add them back before you run it on the command line.
- **A Cloudflare TURN key**, by its key id, with the key file only. Its API token
  is not imported: enter it under Connection settings. The import says so where
  it leaves out a key the command line would not use.
- **A `signing` block, unchanged.** The mode, `identity_file`, and
  `partner_fingerprint` are kept exactly as written, with no editor here; this
  browser opens no file they name.
- **Credentials only as `@path` references.** An sftp `password`, `private_key`,
  or `private_key_passphrase`; the `bearer` or `password` of a `provision`
  block's `auth`; and a `password`, `passphrase`, `privateKey`, or `private_key`
  key in `provider_options`, in any letter case and at any depth, are held when
  written as `@` and a path, and refused by field name when written as any other
  value ([File references](EXCHANGE_REFERENCE.md#file-references)). Any other
  `provider_options` setting, such as a cipher list, is held as written, but an
  ordered map or a set (`!!omap` or `!!set`) there is refused: write it as a
  plain map or list.
- **No shared secret** in the `authentication` block: the secret comes in only
  from the `.alcove.key` chosen beside it.
- **A `role` on a webrtc connection**, as the command line requires.

Editable here: the label; the inactivity limit
(`authentication.token_max_age_days`); and the settings that are this party's
alone, `include_own_columns`, `include_matching_key`, `allowed_blank_columns`
(the columns it already names), `csv_delimiter`, `retention_disposition`, and, on webrtc, `connection.allowed_relays`. The agreed
terms change only under [Change terms](#changing-the-terms-of-a-saved-exchange),
on an exchange imported with its key file. An import exports back with your
edits and every other setting it imported as the file stated it.

The page names every setting it keeps without showing it, and each setting that
holds an `@path` (never the path itself), since Alcove reads that file on the
machine that runs the exchange. An SFTP configuration that names no credential
or no server fingerprint exports without one, and the export panel says to add
`private_key` or `password` (as an `@path`), `host_key_fingerprint`, or both
under `connection.server` before running it.

## Desync detection and recovery

After every run both sides change the shared secret. If only one side saves the
change, or a browser loses its copy and restores an older one, the two sides hold
different secrets: they are out of sync, and their next run fails. A failed
handshake looks the same whether the cause is that or an attack, so this section
says how the app tells them apart and how you recover. The design behind it:
[Desync detection and recovery](notes/managed-exchange-design.md#desync-detection-and-recovery).

### A missed window is neither desync nor attack

A run the partner never arrives for is a **no-show, not a failed handshake**:
nothing was authenticated and nothing failed. A scheduled run records it when a
window passes with the partner absent; an attended run, when its own wait for
the partner runs out. It is recorded as a benign `"missed"` outcome
([MANAGED_EXCHANGE_RUNS.md](spec/MANAGED_EXCHANGE_RUNS.md)) and never leads
to the out-of-band confirmation below. The recovery is another attempt with both
parties present.

Over WebRTC, a no-show is no evidence for or against a desync: both rendezvous
ids derive from the shared secret, so two sides holding different secrets each
record a no-show at every window. Over SFTP the two sides meet in the exchange
folder whatever secret each holds, and their key exchange then fails, unless one
side kept the earlier secret the other still holds.

Where this device holds a standing reason its secret may no longer be the
partnership's (a one-sided save failure, an expired shared secret, a restore
whose key exchange has since failed, or, over WebRTC, any restore since the last
successful run or a rotation that never saved),
the run reports that state and its re-invite recovery instead. Otherwise the
no-show message asks for another run at an agreed time. Over WebRTC it also says
that a partner who was at their machine at an agreed time and still never
arrived points to a re-invite rather than another wait.

A run stopped partway through the key exchange, such as by a tab closed or
killed, can leave a marker on this device that its rotated secret was never
saved; which runs write it and what removes it: [the rotation-in-flight
marker](spec/MANAGED_EXCHANGE_CUSTODY.md#the-rotation-in-flight-marker). Over
WebRTC, a no-show after it reads as a probable partial rotation, with the
re-invite recovery and no attack checklist.

A restore is detected by the import marker, which a successful run clears
([the import
marker](spec/MANAGED_EXCHANGE_CUSTODY.md#the-backup-and-import-markers-local-siblings-never-in-the-artifact)).
Over WebRTC, a no-show after an import reads as a possibly out-of-date restored
copy, with two recoveries: import the newest copy of the exchange, or re-invite.

The other side of that rotation is reported too. This device saves the new
secret first when it accepted the invitation, and on an exchange that runs over
SFTP in this browser either side can be the first; when the partner's run then
reports that it could not save the new secret, this run says so, says that this
device also kept the earlier secret the partner still holds, so the next run can
still reach them, and names a fresh invitation as the step if runs keep missing
the partner or stopping, with no retry. The partner's report is matched against a fixed
reason and never shown as text the partner sent. Scheduled runs keep running
afterwards. Each side's meeting point derives from the secret it holds, so the
next run waits for the partner at the meeting points of both the new secret and
the one it kept, and its key exchange uses the kept one; once the partner's
device can save, both sides save a new secret and the two are back in step. A
no-show does not replace the report.

The run history, the recurring list, and a notification state the same while
this device would still offer that secret. Once it would not, because the
secret expired or an older version of this app last saved the exchange, they
name a fresh invitation as the step. A later run that succeeds clears the
report on its own, since both sides saved the new secret in it, unless this
device could not save a new secret after the report (see [A standing
condition outlives the run that raised
it](#a-standing-condition-outlives-the-run-that-raised-it)).

A run that heals a cut rotation this way is always reported, on both sides,
once both have saved the new secret, and in the run history: the side that kept
the secret says the run recovered from one cut off before the partner saved the
new secret, and the other side says it recovered from its own run that stopped
partway. The run used the secret from before the cut run, and both sides saved
a new secret in it. Each adds that if no run stopped partway, the exchange may also be
running from another copy, and that a fresh invitation then leaves only one copy
running, so a heal cannot hide a copy of the exchange used elsewhere. On an
exchange that runs over SFTP in this browser, either side can be the one that
kept the secret, so both sides state one note that names neither, and its step
is to re-invite the partner or ask them to re-invite. The
kept secret is not in a backup or a command-line export, so a copy moved that
way cannot heal and is recovered by a fresh invitation. A handshake that
fails closed replaces the report as the standing condition and takes the
confirmation below, because the partner's report is the other side's claim and
not local evidence.

Where this device could not save the new secret, the run says the next run can
still reach the partner
where the partner's key exchange used the secret it kept, which shows that it
keeps one. Otherwise it says the next run may still reach the partner, since
nothing shows whether the partner kept the secret that run used. Both name a
fresh invitation as the step if runs keep missing the partner or stopping: the
inviter re-invites, and the acceptor asks to be re-invited. The
exchange's page and the recurring list say the same at later visits, across
no-shows, until a handshake fails closed or a run succeeds. Once a run succeeds, they say so, and
you clear the report with its acknowledgement. That holds only while no save
has failed and no handshake has failed closed since the report, before or after
the success: otherwise they read the newest such run as above, so a handshake
that failed closed brings back the fresh invitation, and runs after it do not
settle the report.

A run that saved the new secret on both sides but could not remove the secret
from before it still succeeds. It says that the previous shared secret is still
on this device and that a later run replaces it; nothing needs doing, and the
next run works as usual.

The recurring list names a last run that healed a cut rotation, and the run
history beside it holds that run's note.

A no-show's run entry replaces the previous one, but a save failure on either
side or a failed-closed handshake is also kept as a standing condition, which a
no-show does not replace (below).

### A standing condition outlives the run that raised it

Three failures need a remedy carried out with your partner rather than on this
device: a rotation this device could not save, which may have left the two
parties on different secrets; a rotation your partner reported it could not
save, which did; and a handshake that failed closed with nothing to explain it.
Each is kept as a **standing condition** beside the run history,
which a later run's entry does not replace, so the recurring list, the
exchange's page, and a later run all read it until it is cleared. A later
failure of the same kind leaves the first in place, and the message you forward
names both, so the partner checks their logs for both. The exception is a
handshake that fails closed after a save failure your partner reported: this
device's own failed handshake replaces that report, because the report is the
other side's claim and not local evidence. A handshake that fails closed after a
save failure this device recorded, with no successful run between them, is read
as that save failure, which explains it. After a successful run, the failed
handshake replaces the save failure.

Three things clear any standing condition:

- **Your explicit acknowledgement**, on the exchange's page. For an unexplained
  handshake failure, that is the two-outcome gate below. Where the record
  already holds the explanation (a save failure, or a restore since the last
  success), or your partner reported a save failure, the page states the
  condition and its re-invite recovery, and a short acknowledgement clears it.
- **A re-invite**, which installs a fresh secret.
- **Removing the exchange.**

A no-show never clears one. A successful run clears a save failure, described
next.

**A successful run clears a save failure on either side.** Both sides saved
the new secret in that run, which answers a save failure this device recorded
or one your partner reported. Where that run used the secret from before the
failed save, its heal note asks whether the exchange also runs from another
copy. A successful run does not clear a save failure where a handshake failed
closed, or this device could not save a new secret, after it, among the runs in
its run history.

A handshake that fails closed after that success is not explained by the save
failure: it raises its own standing condition and gets the full confirmation.

A successful run leaves a handshake that failed closed in place, for your
acknowledgement. A later success rules out neither a third party's attempt nor a
copy of the exchange running elsewhere, and those are the readings the
confirmation exists to separate.

### Telling a desync from an attack

When a handshake fails, the app answers from what the exchange's record already
holds, so you face the full confirmation only when nothing else explains the
failure. A failure from a scheduled run is reported the same way at your next
visit.

**Tier 1: local evidence explains the failure.** A save failure this device
recorded (the last run's `failureKind`, or the standing condition it raised), a
restore or import since the last successful run,
or an expired shared secret (see [Expiry is its own
state](#expiry-is-its-own-state-never-routed-through-attack-framing)) shows as
that state, with the re-invite as its recovery and **without** the attack
checklist. A save failure your partner reported does not excuse a later failed
handshake from the confirmation, because the other side's claim is not local
evidence.

**Tier 2: no local explanation.** A handshake failure with no recorded benign
cause gets the full out-of-band confirmation: a **pre-filled message** you send
your partner over another channel, asking them:

- to confirm their identity on that channel, not just reply;
- what their own tool reported, and when;
- whether they ran the exchange from more than one place (a second browser or
  profile, another device, a restored backup; see [Running from one
  device](#running-from-one-device)).

Their reply feeds a **two-outcome gate**: the page asks "Did your partner confirm
that it failed on their side too?" "Yes, they confirmed it" proceeds to
re-invite. "No, or I'm not sure" routes to the [compromise
response](SECURITY_DESIGN.md#compromise-response). Above the question, the page
says to wait for your partner's reply, and to answer no if you cannot tell that
it is really them or they ran the exchange from more than one place. Running from
more than one place can be an accident, but is treated the same way. Also answer
no when your partner saw no failure of their own or something else points to
interference. You make the call, with your partner.

Answering no turns the exchange's schedule off, and the page says so and shows
the advice: treat the secret as exposed, stop running the exchange, and do not
send a new invitation the way you sent the last one. Nothing else changes. You
can still run the exchange by hand, create an invitation, use one your partner
sends, or turn the schedule on again under **Run schedule**, and the failure
check stays until you clear it. If this device could not save the change, the
page says the schedule is still on.

A run in the same window that is still waiting for your partner is stopped with
the answer, and the page says so. A run that has already met your partner goes
on, and the page says that instead. If you started that run and then stop it, the
page says if some of your columns may have been sent. A run in another window or
tab, or in the installed app, is not stopped.

Versions 0.9.0-beta.1 and 0.9.0-beta.2 instead put the exchange on hold: they
skipped its scheduled runs and refused invitations until you cleared the answer.
An exchange still on hold from one of them, or a backup of one, opens with its
schedule off, and its page says so.

While a run of the exchange is under way anywhere in the browser profile, no
control creates an invitation either, and the page says where the run is:

- **In this window, waiting for your partner.** **Stop the waiting run and
  re-invite** ends that run, which records nothing, and creates the
  invitation. A scheduled run stopped this way is not counted as a missed
  window, and its window's next attempt uses the new invitation.
- **In this window, exchanging data with your partner.** It can no longer be
  stopped this way; the controls return when it ends. If you started it,
  **Stop this run** ends it, and your partner's run too. A scheduled run has
  no such button.
- **In another window or tab, or the installed app.** Closing that window
  ends it. For a scheduled run, turning off the schedule under Run schedule
  ends the scheduled window after its current attempt, within about 10
  minutes.

This lifts on its own once the run finishes, whatever it finished with.

The top of the exchange's page also says where a run you did not start from that
page is, and **Run exchange** is off until it ends. For a scheduled run that is
waiting in this window, it says to turn off the schedule to stop it.

### Expiry is its own state, never routed through attack framing

An expired shared secret (`expires` in the past) is detected **before** any
connection or handshake, and when you open the exchange's page, so it shows as
its own benign state with a plain re-invite message, like the command line's expired-token error, and never as a
possible attack.

The inactivity limit, which expires the shared secret after a number of days
with no successful run, is **opt-in and off by default**, as on the command line
([Shared secret rotation and inactivity
limit](SECURITY_DESIGN.md#shared-secret-rotation-and-inactivity-limit)). It is
set at setup and can be changed or cleared on the exchange's page; a change
never moves the expiry later than it stood. With a limit set, the page states
"this exchange must run within N days", and where the next scheduled window
opens at or past the limit, the **Run schedule** section reports it. Set a limit
for a partnership that may go idle: rotation limits exposure only for an
exchange that runs
([The primary controls](SECURITY_DESIGN.md#the-primary-controls)).

### Recovery: fast re-invite

The recovery is a **fast re-invite**, as on the command line for a lost or
out-of-sync token ([Recurring exchange
authentication](SECURITY_DESIGN.md#recurring-exchange-authentication)): both
parties discard the desynced secret and set up a new one from a fresh
invitation. Runs with your partner stop until they accept it. The saved exchange
keeps its terms, so a re-invite reuses them and creates only a new setup secret.
Over WebRTC, its invitation names the
coordination server in the exchange's Connection settings, so to move an
exchange to another server, change it there and then re-invite. Over SFTP, it
names the SFTP server, folder, and relay in the exchange's Connection settings.
Where those settings are changed in another tab while the invitation is being
made, the invitation is made again from the changed ones before it is shown, so
it names what the exchange holds. Where every exchange
under the saved terms would be refused, because the legal agreement has expired
or neither party expects a result, no invitation is made and the page gives the
reason: apply a terms update from your partner that corrects it, where the
exchange can still take one, or set up a new exchange.

The inviter creates the invitation from its saved exchange, which replaces that
exchange's secret, and over WebRTC its coordination server, in place. The panel
shows the invitation as a link and as text, and **Download invitation.txt**
saves the link as a file, which `alcove accept "@invitation.txt"` reads and the
web app's start page opens. The file holds the invitation's one-time secret, so
send it only to your partner, as you would the link. A partner who takes it into
a saved exchange over SFTP can also open the file or paste its text on that
exchange's page, as below.

On either channel, the acceptor opens the fresh invitation in the browser that
holds the saved exchange.
The invitation names no saved exchange, so the accept page finds one by its
terms: a saved exchange of the acceptor's on the invitation's channel whose
terms match the invitation's, as a run checks them.

- Where one matches, the page names it and offers **Use it for this
  exchange**. Where several match, it lists them by label and last run, and
  you choose one.
- Over WebRTC, using it takes the invitation's secret and expiry, and the
  coordination server and relay it names, as accepting it would, and the page
  says so where those differ from the exchange's. The exchange keeps its label,
  schedule, maximum secret age, terms, allowed relays, and own relays. Where the
  exchange's allowed relays leave out the relay the invitation names, the page
  says its runs do not use that relay until you add it to **Allowed relays**
  under **Local settings** on the exchange's page.
- Over SFTP, using it takes the invitation's secret and expiry, and the
  exchange keeps everything else, as for an invitation pasted on its page
  below.
- Where the invitation is from a partner who signs receipts and the exchange
  does not sign, the page says so, and **Use it for this exchange** waits until
  you tick **Sign a receipt**. That chooses the signing key in this browser, or
  makes one if there is none. The new secret and the exchange's receipt setting
  are then saved together.
- An SFTP invitation is offered only to a saved exchange that handles the
  files the same way: both keep the exchange files, or both delete them.
- Using it takes the exchange's run lock, so a run of the exchange refuses it.
  The page names the run that holds the lock, as the saved exchange's page does
  for a pasted invitation: a run in this window that is waiting for your
  partner, which the page offers to stop and use the invitation at once, a run
  in this window that is exchanging data, or a run in another window or tab or
  in the installed app.
- **Accept it as a new exchange** goes on to the usual accept steps, as does an
  invitation whose terms match no saved exchange.
- The page leaves out a saved exchange that already uses the invitation's
  secret, or used it before, as after a reload of the page it was saved from.
  Using such an invitation changes nothing.
- An expired invitation and a change of the partner's signed-receipt key are
  handled as for an invitation pasted on an SFTP exchange's page below.
- On an exchange enrolled at a relay registrar, using it registers the fresh
  secret's relay key, as a fresh invitation from the inviter does ([When your
  relay runs a registrar](#when-your-relay-runs-a-registrar)).

Over SFTP, the acceptor can instead paste the fresh invitation under **Fresh
invitation from your partner** on the saved exchange's page, or choose **Open
an invitation file** there to read the invitation file into that field, as the
start page opens one. A file larger than an invitation can be, an empty one,
or one the browser cannot read is refused, and nothing changes. Where its terms match the
exchange's, as a run checks them, the exchange takes the new secret and its
expiry. It keeps its terms, SFTP sign-in, server fingerprint, schedule, relay, and
connection, and the page says so where the invitation names a different
server, folder, or relay. An invitation with different terms or another
channel, or one that keeps the exchange files where the exchange deletes them
or the reverse, is a new exchange, and the page offers to accept it as one.
On the production and staging sites, an invitation pasted as a link made on
the demo site is refused, as the start page refuses one; its code alone is taken.
An invitation the exchange already uses changes nothing. One it used before,
including the invitation the exchange was saved from, is refused: ask the
partner for a fresh one. Where the exchange's maximum secret age is shorter
than an invitation's lifetime, that refusal lasts only until the secret the
invitation set would have expired here. Using the invitation after that
takes it, replacing the exchange's secret with one the partner no longer
holds, so the next run fails and the recovery is another re-invite. An expired
invitation is refused. Where the invitation is from a partner who signs
receipts and the exchange does not sign, the page says so, and **Use this
invitation** waits until you tick **Sign a receipt**, as on the accept page
above; the new secret and the receipt setting are saved together.

On either channel, the exchange also takes the partner's signed-receipt key
the invitation names. Where that key differs from the one the exchange holds
for the partner, the page shows both and asks you to confirm the change: check with
your partner that they changed how they sign first. Nothing is saved until
you confirm, and the new secret and key are then saved together. An
invitation that names no key leaves the one the exchange holds as it is, and
a note before the control, where the exchange signs, says so: a run still
stops before any of your records are sent if your partner signs with a different
identity. An invitation cannot
remove the key by itself.

The inviter's fresh secret expires when the invitation does, an hour after it
was created, until a run with the partner succeeds. Run the exchange together
once by hand after the partner accepts, rather than waiting for the next
scheduled window. The command line's key file expires the same way.

Every re-invite puts a fresh setup secret on the channel you send invitations
over, so that channel has to stay trusted for as long as the partnership lasts
([Invitation contents and
confidentiality](SECURITY_DESIGN.md#invitation-contents-and-confidentiality)).
Send a re-invite only after the confirmation above, never as a reflex to a
failure.

## What the setup consent covers across runs

A recurring exchange runs on the agreement made at setup. The linkage terms and
the columns each side sends change afterwards in only three ways. Each is
reviewed by the other party before a run proceeds under it, except a change to
your duplicate matching alone, which a run can go ahead under where your
partner's exchange holds no record of your setting:

- **You change the columns you send**, and tell your partner with a terms update
  (see [Changing the terms of a saved
  exchange](#changing-the-terms-of-a-saved-exchange)).
- **You change what the exchange matches on**, and tell your partner the same way
  (**What you match on**, in [the same
  section](#changing-the-terms-of-a-saved-exchange)).
- **Your partner changes its terms**, and you answer when a run meets the change
  (see [When your partner's terms change](#when-your-partners-terms-change)).

A scheduled run presents nothing new to review: it runs the stored terms against
the current input file. A different partner, or linkage terms this app does not
edit, take a new exchange. Your own local acts are not changes of terms: the
schedule, pausing, removing, or moving the exchange, dropping in the next
extract, and your result file's own columns and matching-key column, the input's
field separator, and the retention note. Apart from the extract (below), none of
them changes what is sent.

The input file can change what is sent without anyone editing the terms, because
the set a run sends is resolved from the file's own columns. Before connecting,
this device checks only that the file is readable and supplies every agreed
linkage key. The run states its `payload.send` from the file's columns at the
terms exchange, so the partner's run meets a changed set as a change in your
terms, after the handshake and before any linkage key or payload moves
([TERMS_EXCHANGE.md](spec/TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)). A
scheduled partner run that does not take it on stops and records a
`terms-change` failure, and nothing is sent until the partner takes the change
on.

A re-invite reopens **the secret, not the agreement**. The inviter's fresh
invitation is built from the stored terms and column metadata, with a new setup
secret, the connection described in [Recovery: fast
re-invite](#recovery-fast-re-invite), and a fresh setup lifetime. Over WebRTC,
the acceptor walks the accept flow again, re-enters its own local fields (its
name, metadata, and standardization), and reviews the fresh invitation on its
own merits: nothing compares it with the old one. Over SFTP, the acceptor's
saved exchange takes the fresh invitation only where its terms match the ones
already agreed, so nothing new is agreed; any other invitation goes through
the accept flow as a new exchange.

A later run proves only that both sides still hold the shared secret descended
from the one exchanged at setup; it does not verify who your partner is. A
leaked or copied secret lets someone else take your partner's place until a run
replaces it.

### Changing the terms of a saved exchange

The exchange's page has a **Change terms** section, offered once the exchange
holds its shared secret. It does for a saved exchange what `alcove terms update` and
`alcove terms apply` do for a command-line configuration
([CLI.md](CLI.md#changing-the-terms-of-an-established-partnership)).

- **Columns you send.** Where the terms send your partner columns for matched
  records, each of your columns has a checkbox. Unticking a column stops sending
  it, and ticking it again sends it as before. If the terms described the
  column, that description is gone once you save, and ticking the column again
  does not bring it back. Unticking the record identifier leaves it your record
  identifier, and you still match on a column used to match, sent or not.
  **Save columns** changes the stored exchange: the next run sends the chosen
  columns and states them in its terms. A run already in progress keeps the
  columns it started with.
  - **A column new in your file.** A column your input file has gained since
    setup is listed too, unticked and marked "New in your file". Tick it and
    save to send it. Left unticked, it is not sent, and each run names it in a
    notice. If your cleaning steps already match on it, its checkbox cannot be
    changed, and it is not sent.
  - **Where the new columns come from.** The page reads the header of
    `input.csv` in the exchange's folder. Where there is no folder, or its file
    cannot be read, choose **Check your file for new columns** and pick the
    file.
  - **Sending only.** This list changes what you send, not what you match on.
    **Change what you match on**, below it, does that.
- **What you match on.** Under **Change what you match on**, choose **Change
  columns and keys**. The page needs your input file, so that it can check your
  columns: it reads `input.csv` in the exchange's folder, or, where there is no
  folder or its file cannot be read, a file you pick. The file is read in your
  browser and not saved.
  - **Your columns.** The page lists each thing you match on, with the column of
    your file it is read from, its date format, and how many records can be
    used, as it does for your partner's new terms (below). Change a column or a
    date format where it is wrong. If you change nothing else, your partner has
    nothing to accept.
  - **Stop matching on this.** The button on a line turns off every linkage key
    that matches on it. The keys stay in the list under **Matching keys**, where
    you can turn them back on. The line goes, unless a key that is still on
    checks that it is missing. The line then says "Used only to find records
    without it." and has no button.
  - **Add something to match on.** Choose what to add, such as a phone number, and
    choose **Add**. The built-in linkage keys that use it are added, and its
    line appears under **Check these columns**. The page fills in the column
    where exactly one in your file fits by its name; otherwise you choose it.
    For something the list does not have, such as a common ID, write a key with
    expert authoring.
  - **Matching keys.** Open them to turn keys on or off, reorder them, choose
    the built-in rules, or write your own, as for an invitation. When the last
    key that uses a line is off, the line goes. Turn a key back on before you
    save, and the line comes back as it was. Once you save without it, the
    cleaning steps this exchange had for it are gone.
  - **Matching settings.** Choose how keys are tried and, where you receive matched
    results, whether several of your records can match one partner record.
  - **What it leaves alone.** Matching on a column never starts or stops sending
    it. The cleaning steps, the record identifier, the algorithm, and who
    receives the result cannot be changed here. To change those, set up a new
    exchange with your partner.
  - **Saving.** **What you changed** lists what you added, removed, and changed.
    **Save changes** is offered once your file has a column for every key that
    is on. It saves the terms, your columns, and your cleaning together, and
    leaves the shared secret, schedule, folder, and run history as they were.
    Where the file or the exchange is no longer what the page showed, nothing is
    saved. If the terms changed while you were editing, for example because you
    accepted your partner's new terms in another window, the section starts again
    from the new terms: your changes in it are cleared, and the page says so. If
    only something else changed, such as the columns you send, your changes stay.
  - **Then tell your partner.** Make a terms update (below) and send it. Until
    your partner accepts it, a run between you stops before any linkage key or
    column is sent. A run you started may ask you to accept your partner's
    terms: those are the old ones, so decline them. A change to duplicate
    matching alone stops the run only where your partner's exchange holds a
    record of your earlier setting, as one that accepted your invitation does.
    Otherwise the run goes ahead under the new setting.
  - **An exchange that holds no columns yet** shows the ones your file has, as
    below. Saving a change saves them too.
- **Send a terms update.** **Make a terms update** makes the update `alcove
  update` prints for a configuration holding these terms: your linkage terms and
  the names of the columns you send, authenticated under the shared secret, with
  no secret, credential, or connection detail. Send it to your partner over any
  channel that delivers it unchanged; they apply it on their exchange's page, or
  with `alcove terms apply`. Once the update is made, the page shows that command
  for each version of Alcove. **Download terms update file** beside the text saves the
  same update as `terms-update-<UTC time>.txt`, the name and contents `alcove
  update` gives its file, which `alcove terms apply "@<file>"` reads. A run that gets
  past the terms check replaces the secret an update was made under, so an
  update not applied before such a run is refused and has to be made again. A
  run that the changed terms stop replaces nothing, and the update still
  applies after it
  ([SHARED_SECRET_ROTATION.md](spec/SHARED_SECRET_ROTATION.md#the-rotation-at-the-terms-exchange)).
- **Apply a terms update.** Paste an update your partner made and choose **Check
  update**, or choose **Open a terms update file** to take it from the file they
  sent: the file's text goes into the box and is checked as a paste of it is,
  wrapped across lines or not. A file larger than an update can be, or one the
  browser cannot read, is refused with a message saying so, and nothing is
  changed. An update is refused, naming what is wrong, when it is incomplete,
  made for a different exchange or under a replaced secret, altered, made from
  your own terms, states terms the exchange cannot be saved with, or fails a
  check `alcove terms apply` makes. An update that passes shows what your
  partner added, removed, and changed in what is matched on, whether what you
  send, what you receive, and who gets the results change, and any other term
  that differs. Open **The new terms** to see them as an invitation's terms are
  shown. **Accept** saves your partner's terms, and the next run uses them;
  **Decline** leaves the exchange as it is.
  Where the new terms leave your result file no linkage key to name
  (count only, all keys tried at once, or no result for you), **Accept** also
  turns off `include_matching_key`, and the check says so.
  - **A change to what is matched on** needs your input file, so the page can
    check that your columns cover the new terms. It reads the header and the
    first rows of `input.csv` in the exchange's folder, or, where there is no
    folder or its file cannot be read, of a file you pick with **Choose your
    input file**. The file is read in your browser and not saved. **Choose a
    different file** then takes another one.
  - **Check the column of each line.** The page lists each thing the new terms
    match on, with the column of your file it is read from. Lines that are new,
    or have no column, come first under **Check these columns**, and the rest
    are under **Other columns**. Choose another column where one is wrong or
    missing. One column can be used for two lines, such as a Social Security
    number and its last four digits. A line you leave alone stays as it was
    saved, and a choice changes neither another line nor which columns you send.
    A column that this exchange cannot use for a line is not listed for it. If
    the line names a column that is not in your file, and the right one is not
    listed, rename it in your file to the name the line gives. A choice your
    file no longer allows, because the file changed, is cleared, and its line
    says so.
  - **The date format of a date of birth** is shown beside its column. Where the
    dates fit more than one format, such as `03/04/1990`, choose the one they
    are written in. Where they are not all in the format this exchange saved,
    the line says so, and you can choose one that fits.
  - **How many records each line can use** is shown under it, such as "Usable in
    981 of the first 1,000 records." It counts the records in which the column,
    in the date format shown, gives a value that can be matched on, and it
    follows each choice you make. A low count, or none, can mean a wrong column
    or a wrong date format. Where no record has a usable value, the line says
    so. Where the whole file was counted and a run would stop before it connects
    because of that column, the line says that too ("A column with no values"
    under [The input file each run](#the-input-file-each-run)). A run does not
    stop for a column you marked **May be blank**. You can still accept. Only the
    first 1,000 records are counted, so a column that is empty only later in the
    file is not caught here, a date that fits two formats counts under either,
    and a date of birth of 1 January counts although it is never matched on. The
    records are read in your browser, and neither they nor the counts are saved.
  - **An exchange that holds no columns yet**, such as one imported from a file
    that had none and not run since, shows the columns found in your file by
    their names. Choose another where one is wrong. **Accept** saves them in the
    exchange. Without a file, the page shows no columns and **Accept** is not
    offered.
  - **An exchange with no saved cleaning steps** lets you choose a column, but not
    a date format: where the dates fit two formats and the page reads them under
    the wrong one, write them in your file as `YYYY-MM-DD`.
  - **Accept is offered only where your columns cover the new terms.** Otherwise
    the page names each field with no column, and each column you send that the
    file lacks, and nothing is changed. To go on without a field, ask your
    partner for terms that leave it out.
  - **A date of birth used only to find records that have none** can go without
    a column. All your records then count as having none, and a linkage key for
    records without one can match two different people. The page says so, and
    names the line where the new terms use more than one date of birth. If
    your file has the dates, choose their column. Choose **Not in my file** where
    the page picked a column that is not a date of birth.
  - **Your cleaning steps** follow the change: the steps of a field your partner
    dropped go, the steps of a field that stays are kept, and, where the
    exchange states its cleaning, a new field gets the built-in steps. Where you
    choose another column for a line, its own cleaning steps move to that column.
  - **Whether your partner receives those columns** follows the terms: they are
    sent only where the terms give your partner the result. Where the new terms
    change that, the page names the columns your partner starts or stops
    receiving, before you accept.
  - **Nothing is saved** where your file's columns or date formats, or the
    exchange itself, changed between the check and **Accept**. The page says
    which.

Making and applying an update are not offered once the secret has expired, or
where the terms name no identity for you. An update made while a run is in
progress is made under the secret that run replaces, so once the run finishes
your partner's apply refuses it and you make a new one. A partner who has not
applied your update meets the change at their
next run (below). How each write is stored:
[MANAGED_EXCHANGE_RUNS.md](spec/MANAGED_EXCHANGE_RUNS.md#a-terms-update).

### When your partner's terms change

A partner that changed its terms since your last run, most often by adding or
dropping a payload column, just runs. Your run meets the change at the terms
exchange, after the handshake and before any linkage key or payload moves. A
change is shown as a terms update is, by what it changes for this exchange. Terms
this exchange cannot take are shown as the command line shows them ([When your
partner's terms change](CLI.md#when-your-partners-terms-change)).

- **A run you started from this page** asks, on whichever page of the app is
  open. **Accept** saves your partner's
  terms and the run continues under them, except that a change to the linkage
  fields, keys, algorithm, strategy, or output direction, or to your partner's
  `deduplicate`, saves the terms and stops the run, and the next run uses them.
  **Decline** stops the run and leaves the exchange as it was. Your partner's
  run waits for your answer only within its own inactivity bound, so answer
  promptly. Where your input file does not cover the new terms, there is nothing
  to accept: the page keeps your partner's terms as a scheduled run does, before
  it asks, and the question says why, with **Stop this run** as its one button.
  Stop the run, then do what the question says. Where it asks for a column,
  you choose it on the exchange's page.
  Where the exchange itself changed while a question that stops the run was
  open, **Accept** saves nothing, and the page keeps your partner's terms for
  you to review.
- **A scheduled run** stops before any linkage key or payload moves, keeps your
  partner's terms beside the exchange in this browser, and notifies you if
  notifications are on.

The exchange's page then offers **Accept**, which saves the kept terms, and
**Decline**, which drops them. Where the terms change what is matched on, the
page checks your input file first, as for [a terms
update](#changing-the-terms-of-a-saved-exchange), and offers **Accept** only
where your columns cover them. After Decline, scheduled runs stop the same way
until one of you accepts the other's terms. A run in progress keeps the terms it
started with, and the exchange holds the accepted terms after it.

**Accept** turns off `include_matching_key` where the new terms leave no key to
name. Your partner's run ends with a partner refusal when you
decline or a scheduled run stops
([MANAGED_EXCHANGE_RUNS.md](spec/MANAGED_EXCHANGE_RUNS.md#a-refused-terms-change)).

Where your partner's run refuses your terms instead, your run stops at the same
point and the exchange states that your partner's terms and yours differ. No
retry is offered, since your partner refuses the same terms at every window:
agree on the terms through a terms update, then run the exchange again.

Each successful run produces the same self-attested exchange record a one-shot
exchange does ([EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md)), filed in the
exchange's [accounting of disclosures](#the-accounting-of-disclosures).

## The accounting of disclosures

Each recurring exchange keeps its own accounting of what it disclosed: one entry
per run that sent this party's payload, each entry that run's self-attested
exchange record. It is the source an operator draws a HIPAA accounting of
disclosures or a FERPA disclosure record from
([COMPLIANCE_PRIVACY_LAWS.md](COMPLIANCE_PRIVACY_LAWS.md#hipaa-considerations)), and it is on the
exchange's page, below its run history.

- **It is the records, not a summary.** An entry shows what that run's record
  says: the partner, the governing agreement and the purpose of the disclosure
  under it, the categories of data sent each way, how many records this party
  exposed, the result size where both parties received the result, and the time.
  It says "not recorded" where the record holds nothing. It is self-attested and
  unsigned, as the record is.
- **A run files its own entry, present or not**, before it reports its results.
- **A run that stopped after sending is in it, and is marked.** Cancelling a run
  or a dropped connection does not call back payload already sent. The entry
  states that delivery to your partner is not confirmed and that no result file
  was written; its columns are what had been sent and received when it stopped,
  and a result size beside them is the intersection computed, not a result you
  received. A run whose exchange completed and filed its record before a local
  output step failed keeps an unmarked completed entry, while the run history
  says no result file was written.
- **A run that stopped before sending a linkage key or payload is not in it.**
  The run history says what happened, and says so when your partner may have
  your terms and record count.
- **It is exportable** as a CSV, one row per run. A run's own record file,
  written to the working folder and offered to download when a run you start
  completes, can also go to an auditor, and the verify page checks one.
- **It is removed with the exchange, and a backup file contains a copy.**
  Nothing prunes it. A backup's copy is as of when the backup was made, so a run
  filed after that is only in the next one, and [importing the
  backup](#eviction-recovery-is-the-import-flow) restores it. Export it, or take
  a backup, before removing the exchange. An accounting too large for the file
  is left out of it whole ([the
  bound](spec/MANAGED_EXCHANGE_CUSTODY.md#the-accounting-in-the-artifact)). The
  exchange's page then says that the latest backup does not contain it, whether
  you downloaded that backup or a scheduled run wrote it, and an import of that
  file says so too. Export it as CSV.

### When a run's record is missing from the accounting

A run can disclose and still fail to file its record: this browser's storage
refuses the write, or the run could not build a record. The run leaves a note
beside the accounting, and the exchange's page shows it at your next visit,
above the entries:

- **The accounting states how many further runs disclosed with no entry here**,
  so a count of entries is not read as a count of disclosures. An accounting
  exported meanwhile is short those runs.
- **Where the note holds the run's record**, one action files it into the
  accounting. Adding the same run twice does not double an entry.
- **Where no record was kept**, nothing can add the entry; record that
  disclosure in your own compliance material.
- **Where this version cannot read the note of which run it was**, the page
  states only that the accounting may be missing at least one entry, without
  naming the run; record that run in your own compliance material too. A note
  a newer version wrote names its run after a reload to the current version,
  or once the newer version is deployed again.
- **It is removed with the exchange**, and it is not in the backup file. While
  the note says that a run's record is missing, or may be, the page says beside
  each backup download that the backup does not contain that disclosure, or may
  not. For a run that only the marker below reports, it says so only on the visit
  that shows the marker.

A run whose tab or browser closed after it was about to send your columns may
file no record either, and this browser cannot tell whether your partner
received them. The page lists that run by its time as one that may have sent
your columns, and the exchange's next run says so as it starts. If you keep an
account of disclosures, check that it has that run; your partner can tell you
whether they received anything. You can run the exchange again. Once you have
checked a run, press "Remove from this warning" beside it: that removes it from
the warning, and later runs of the exchange no longer say so. It changes
nothing else. The button is unavailable while a run of the exchange is under
way.

Filing can fail again for the same reason, most often an accounting this version
cannot read: clear it first (below), then add the records again.

Where this browser can store nothing at all (it is out of space, or its database
will not open), even the note cannot be written. A marker, which holds at most
20 exchanges, says that at least one run of the exchange could not be recorded;
that run cannot be added to the accounting afterwards. The marker is shown once,
on the exchange's page, and then cleared, even on a page left open unattended.
To find the run, check the run history, which keeps only the most recent runs
(the `recentRuns` row of
[MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md)), and the
browser's developer-tools console
([DEPLOYMENT.md](DEPLOYMENT.md#diagnosing-web-connection-failures)). Past 20
exchanges, or where even the marker cannot be written, nothing records the run:
free space on the device rather than keep exchanging.

### When an accounting cannot be read

A new version of the app reads an accounting an earlier one stored. If it
cannot convert the stored records to its own format, or they are damaged, the
accounting page says so instead of showing entries, and names why a conversion
failed. Records a version before 0.9.0-beta.1 stored are ones this version
cannot read, and the page says they are from an earlier version of Alcove. The
entries are
still
stored, and the exchange keeps running and disclosing, but none of its runs
files a record until the accounting is cleared. Take both steps, in order:

1. **Download stored records**, in the form they were stored, for your
   compliance material. It is not a run's record file, so neither the Verify
   page nor this app reads it back.
2. **Start a fresh accounting.** After you confirm, this permanently removes the
   stored records and lets the exchange file its disclosures again from its next
   run. The terms, the shared secret, the schedule, and the run history are
   kept.

A cleared accounting shows empty until the next run files into it. Where the run
history records a completed run, the page names the two ways an accounting is
emptied: clearing it, or importing the exchange from a file that holds no
accounting, which the command line's files and a backup from an earlier version
of the app do not. A backup you took before the records became unreadable may
hold a copy of them; keep it. Where the stored records are too damaged to download, the page says so;
clearing still lets the exchange file again.

### When the accounting could not be read right now

A different message, that the accounting could not be read **right now**,
means this browser's storage did not answer, not that anything is wrong with what
it holds. The usual cause is another tab running an older version of the app,
which holds the storage for a while and then lets go.

Nothing is offered to clear, because nothing is known to be damaged. Close any
other tab this app is open in and use the page's own "try reading it again"; a
page reload works too, but it would end a run in progress.

### When this page is the older version

A tab left open across a new deployment keeps running the version it loaded. If
a newer version has filed records for the exchange since, the page says **this
page is running an older version of Alcove**. Nothing is wrong with the records,
and clearing them is not offered. Reload before running: a run from this page
discloses and files no record. If a run is under way, reloading ends it. The
stored-records download stays available meanwhile, unless the newer version
changed the format of the accounting itself. The same holds for a saved
exchange, or a note of missing runs, that a newer version wrote: the page asks
for a reload, and the saved exchange cannot be removed from this version.

A saved exchange a newer version wrote also stops the recurring-exchanges list
from loading as usual. The list shows its recovery view instead: every saved
exchange is listed, and each one whose saved state this version reads opens from
its row as it does on the usual list. A damaged one does not open, and offers
its remove. The one a newer version wrote neither opens nor offers a remove.
Scheduled runs of the others go on.

If a reload shows the same message, the newer version is not deployed now, and
the records are read once it is back. Take the stored-records download if it is
offered, and do not leave the exchange running, since every run discloses and
files nothing. Removing the exchange is then the only way out this build
offers, and the downloaded records stay intact. A saved exchange a newer version
wrote cannot be removed this way: it waits for the newer version to be deployed
again, and the list loads as usual from then on. Meanwhile the other saved
exchanges open from the recovery view.

## Surviving storage eviction

Browser storage is not durable the way a file on disk is. The browser can
delete it **silently**, with no crash and no warning, so the backup you keep
outside the browser is what restores the exchange.

### The eviction threat

These browser behaviors come from vendor documentation and reports, and browsers
change them between versions: check them against the browser versions you
support.

- **Safari Intelligent Tracking Prevention (ITP)** deletes a site's
  script-writable storage, IndexedDB included, after about **seven days of
  Safari use without a user interaction** (a click or other gesture) on the
  site. Script activity and background runs do not reset that count. Under
  Safari, an exchange on a monthly cadence can be gone by its next scheduled
  run.
- **`navigator.storage.persist()` is best-effort.** Firefox prompts the user,
  Chromium grants or denies silently on engagement (an installed app, a
  bookmark, frequent use), and a grant can later be revoked. On WebKit a grant
  does not reliably exempt a site from the ITP limit, and the backup state never
  counts it. The app requests persistence but never assumes it.
- **Storage-pressure eviction** can clear non-persistent sites under disk
  pressure in any browser.
- **Clearing site data**, by the operator or an IT policy, is the most common
  loss, and removes the exchange.

### The durability backbone: export/import

Keep a backup outside the browser: the export file, held in your own secure
storage, restores the exchange after an eviction. It is the same file that moves
the exchange to another device (see [Moving the exchange to another
device](#moving-the-exchange-to-another-device)), and taking it leaves the
exchange runnable here. The attended run's completion screen and the backup
state below prompt a new one after each rotation; an unattended run writes one
into the working folder where it can.

### The backup state

Each exchange shows one backup state, which changes only when a backup is taken
or the secret changes:

- **Backed up.** An export taken since the last rotation exists. The exchange
  shows "backed up as of" its date, naming where the backup went: downloaded
  under its file name, or written to the working folder. Only the backup file
  counts; taking the command-line export's two files leaves the state as it was
  (see [Exporting to the command line](#exporting-to-the-command-line)).
- **Backup needed.** No export was ever taken, or the secret has rotated since
  the last one; an older export restores a stale secret and lands in [desync
  recovery](#desync-detection-and-recovery). The exchange shows "Back up this
  exchange".

After an attended run, take **download updated backup** on the completion screen
(see [The second run](#the-second-run-end-to-end)). A scheduled run writes the
backup into the working folder where it can (see [The backup a scheduled run
writes](#the-backup-a-scheduled-run-writes)); otherwise the state shows backup
needed at your next visit, and a notification prompts sooner (see [The
between-visit notification](#the-between-visit-notification)).

### The backup a scheduled run writes

A scheduled run that completes has rotated the secret, so your earlier backup no
longer restores the exchange. Where the exchange has a working folder, the run
writes a new backup there without asking:

- **When.** After every scheduled run that completes, once its results are
  delivered, and only where the folder grant still holds with nobody present,
  the same check the results write makes.
- **What.** The same contents **Back up this exchange** downloads, the accounting
  of disclosures included unless it is [too
  large](#the-accounting-of-disclosures), with this run's entry where the run
  could file it, under a name
  stating the exchange's label and the date and time it was written ([the exact
  name](spec/MANAGED_EXCHANGE_CUSTODY.md#the-backup-and-import-markers-local-siblings-never-in-the-artifact)),
  in the working folder and nowhere else.
- **What it replaces.** Once the new file is in the folder, the backup the
  previous scheduled run wrote there is deleted. A backup saved into the folder
  by hand is never deleted, nor is any other file.
- **What it changes.** The exchange reads "backed up as of" the date, with the
  folder's name and the file name, and no backup notification fires for that
  run.
- **What you are told.** Where the folder is chosen and once it is granted, the
  exchange says the file holds the shared secret and asks for a folder only you
  can read.

The exchange still asks for a backup, at the next visit and in the notification,
when it has no working folder; the browser would ask before letting the app use
the folder again, or the grant was revoked; a file already has the backup's
name, which is left untouched; or the write fails, leaving the previous backup
in place, or the secret changes again before the backup is recorded. None of
these changes the run's outcome. An attended run does not write this file.

Older backups can remain in the folder, such as one from before a run that wrote
none, or one saved by hand. Only the newest restores the exchange. Delete the
older files, and keep the folder for this exchange only: anyone who can read it
can read the current secret
([SECURITY_DESIGN.md](SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)).

### Eviction recovery is the import flow

When the browser copy is gone, evicted or cleared with site data, the empty
recurring-exchanges list offers the import of your backup file. Restoring after
an eviction and moving to a new device are the same import. The app cannot
always tell a first visit from one after an eviction, so the import control is
always shown, beside an empty, populated, or unreadable list. It routes a file
by what it is: a backup restores the exchange, and a command-line `alcove.yaml`
lands as a configuration-only exchange, or as one that runs here when its
`.alcove.key` is chosen with it ([Bringing a command-line configuration
back](#bringing-a-command-line-configuration-back)).

**A backup is checked against the one exchange it holds, not against the rest of
the list** ([the
rules](spec/MANAGED_EXCHANGE_CUSTODY.md#reconciling-a-backup-import)):

- **Not in this browser**: it is added as a new entry.
- **Already running here with the backup's secret**: nothing is imported, and
  the refusal names the entry to open instead. Where that entry's saved state
  cannot be read, the refusal says to remove it from the list, then import the
  backup again.

The secret changes on every run, so a backup and the saved copy of the same
exchange hold different secrets once either has run since the other. When listed
exchanges have the same agreed terms and the same side as the backup, the import
names them all and offers three answers:

- **Replace saved copy**, when the backup is newer because the exchange ran
  on another device. The saved copy takes the backup's secret, terms, and
  schedule in place, and keeps its label, working folder, and run history. The
  backup's [accounting of disclosures](#the-accounting-of-disclosures) is added
  to its own, each run once. It is refused
  while a run of that exchange is in progress. A configuration-only copy can be
  replaced by a backup of that exchange.
- **Keep saved copy**, when the backup is older: nothing is imported.
- **Add as a new exchange**, when the backup is a separate exchange with the
  same terms.

Each copy keeps a record of the secrets it replaced, so where one copy replaced
the other's secret, the question says which is newer. Where neither did, it
cannot tell. Either way you choose ([the
rule](spec/MANAGED_EXCHANGE_CUSTODY.md#replacing-a-saved-copy)). Replacing a copy
with an older backup leaves it holding a secret your partner has moved past, and
its next run fails to connect; import the newer backup or re-invite. Importing
the same backup again after a replace is refused as already here.

**A backup restores the accounting of disclosures.** An exchange added from a
backup shows the entries the backup holds. Where they could not be restored, the
exchange is imported all the same and the page says **The accounting of
disclosures was not restored** and why: the backup's copy is damaged or from a
version of the app that this one cannot read, it was too large for the file, or
the accounting of the saved copy you replaced cannot be read. Where it was too
large, the file holds no copy of it: if the exchange is still in the browser
that made the backup, export the accounting there as CSV. Otherwise, keep the
backup file: it may be the only copy of those records. An import refused because
this browser already holds the backup's secret restores no entries.

**A refused file says why.** A file that does not parse leaves only the file
itself to check. A file the format rejects, such as a backup exported by a newer
version than the page is running, names the version difference and both ways
past it: reload the page for the current version, or export the backup again
from the device that wrote it. A backup in the app's previous file format cannot
be imported; set up a new exchange with your partner.

**The import says when this browser does not hold the folder.** A backup holds
the exchange, not the pointer to the working folder (see [The input file each
run](#the-input-file-each-run)), so a restored exchange has no folder until you
choose it again here. Where the source exchange held a folder, the import says
so and links to where it is chosen.

## Removing a managed exchange

Removing a managed exchange is always available, and it removes **everything the
browser holds for it in one step**: the record, the secret, the working-folder
grant, the schedule, the run history, its [accounting of
disclosures](#the-accounting-of-disclosures), any [results a scheduled run
kept](#where-a-scheduled-runs-results-go), and any kept record files and keys.
The files this window holds of runs you started go too. The confirmation says to download those results and files and export
the accounting first if they must be kept. For an
exchange whose page cannot open, because part of its saved state cannot be read,
the confirmation says the accounting cannot be read and is removed with the
exchange. Removing the exchange stops a run of it that still waits for your
partner, and nothing is sent after the removal. In another window that run ends
once your partner connects. A run already exchanging data goes on: it may still
send data to your partner, and this browser keeps no record of it. While a run
is under way, in this tab or another, the confirmation says which. If your
partner connects after the confirmation said that removing stops the run,
removing still stops it, and your partner's run ends too.
Removal is local: it does not notify your partner, whose copy stands
until they remove it or a re-invite replaces it. It is not secret expiry: it
erases this party's stored information whatever the secret's state. Removal
covers the browser's storage only, so a backup file stays where it is: one you
exported is in your own custody, and the backup a scheduled run wrote stays in
the working folder, where the confirmation names it, beside the results and
records runs wrote there. You dispose of either (see [Moving the exchange to another
device](#moving-the-exchange-to-another-device)).

## See also

- [managed-exchange-design.md](notes/managed-exchange-design.md) - why a recurring web exchange is designed the way it is: who it serves, the automation goal, the durability contract, single-device ownership, and telling a desync from an attack
- [MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md) - the record's shape (the exchange-file document plus local fields)
- [MANAGED_EXCHANGE_RUNS.md](spec/MANAGED_EXCHANGE_RUNS.md) - what a run stores: its outcome, the standing condition, and the parked results of a scheduled run
- [MANAGED_EXCHANGE_CUSTODY.md](spec/MANAGED_EXCHANGE_CUSTODY.md) - the persist-before-success step sequence, the export artifact's custody model, and the rules an import follows
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges) - the browser at-rest threat model, the discard-secret reversal, the rollback and metadata-at-rest analyses, and the egress-hardening limits
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md#recurring-exchange-authentication) - the shared-secret rotation, `token_max_age_days`, and re-invite recovery the managed lifecycle reuses
- [EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md) - the self-attested per-run record of what this party disclosed, produced by every successful run
- [MANAGED_DISCLOSURE_ACCOUNTING.md](spec/MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures) - the accounting of disclosures' stored shape, its append rule, its retention, and the note a run leaves where its record was not filed
- [COMPLIANCE_PRIVACY_LAWS.md](COMPLIANCE_PRIVACY_LAWS.md#hipaa-considerations) - how those per-run records serve an accounting of disclosures
- [DEPLOYMENT.md](DEPLOYMENT.md) - the reverse-proxy responsibilities
- [infra/hosted/README.md](../infra/hosted/README.md#the-projects-hosted-web-deployment) - the hosted web app deployment posture
