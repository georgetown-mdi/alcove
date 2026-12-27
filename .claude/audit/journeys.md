# User journeys and their audit coverage

For the session running an audit day (`.claude/review-day/audit.md`).
Never give this file to a tester.

Checked at commit: `13904dafa890b99730f7ecb2bbf58d63a6262005`.
Watched paths, whose change since the last check starts the audit day's journey check: `site/guides/`, `apps/web/src/`, `apps/cli/src/`.

One row per journey: a user's goal on one application, with the partner's application in brackets where it matters.
The web app is an equal partner to the command line (`docs/DESIGN.md`, Web application), so the rows pairing them are journeys of their own.
The console is single-exchange and author-and-run, and sends a recurring exchange to the command line (`CLAUDE.md`, Applications), so it has no scheduling row of its own.

Coverage names the charter in `charters.md` that last tested the journey; `unaudited` where the product supports it and no charter has tested it; `unsupported` where the product has no path for it, with the evidence.
Guides are under `site/guides/`.
A tester can play a party on any of the three applications, with the exceptions in `charters.md`, Unavailable.

| Journey | App (partner) | Channel | Guide | Coverage | Evidence or note |
| --- | --- | --- | --- | --- | --- |
| **First exchange** | | | | | |
| Invite a partner and run the first exchange | Web (web) | WebRTC | `agree-on-terms.md`, `web-invite.md` | `paired-web-exchange` | |
| Accept an invitation and run it | Web (web) | WebRTC | `web-accept.md` | `paired-web-exchange` | |
| Practice with sample data before the real run | Web (web) | WebRTC | `web-invite.md`, Practice with sample data | unaudited | The audit day's smoke runs it as a precondition, not as a trial. |
| Invite a command-line or console partner, live | Web (CLI or console) | WebRTC | `index.md`, Your partner uses a different app; `web-invite.md`, step 4 | unaudited | |
| Accept a command-line or console invitation, live | Web (CLI or console) | WebRTC | `web-accept.md`, Before you open the link; `cli-other.md`, A partner in the browser | unaudited | |
| Invite a partner over SFTP from the browser | Web (any) | SFTP | `web-invite.md`, Review & create | unaudited | |
| Create an invitation for the command line to run | Web, then CLI | SFTP, synced folder | `web-invite.md`, step 4 | unaudited | |
| Accept an SFTP invitation in the browser | Web (any) | SFTP | `web-accept.md` | unaudited | One shared directory on a plain host address; `apps/web/src/psi/acceptInvitation.ts` refuses the rest, naming the command line. |
| Invite a partner who uses the web app | CLI (web) | WebRTC, SFTP | `cli-other.md`, A partner in the browser; `cli-invite.md`, If your partner uses the console or the web app | unaudited | The web app refuses a connection block that still holds a placeholder, and on SFTP separate inbound and outbound directories, a server that is not a plain address, and an invitation that keeps the exchange files on the server. |
| Accept a web app invitation | CLI (web) | WebRTC | `cli-accept.md` | unaudited | |
| Invite or accept, and run the first exchange | CLI (CLI) | SFTP, synced folder, WebRTC | `cli-install.md`, `cli-invite.md`, `cli-accept.md` | unaudited | |
| Run one exchange with no invitation | CLI (CLI) | SFTP, synced folder | `cli-other.md`, Try one exchange with no setup | unaudited | |
| Author an invitation and run it once | Console (console, CLI or web) | SFTP, synced folder, WebRTC | `console-start.md`, `console-invite.md` | unaudited | |
| Accept an invitation and run it once | Console (console, CLI or web) | SFTP, synced folder, WebRTC | `console-accept.md` | unaudited | |
| Practice with sample data, then go live | Console (any) | SFTP, synced folder, WebRTC | `console-start.md`, Practice with sample data; Then go live | unaudited | |
| Run one exchange with no invitation | Console (console or CLI) | SFTP, synced folder | none | unaudited | `docs/CONSOLE.md`, Quick exchange: no invitation. |
| Start the console with a shared folder on a network drive | Console | any | `console-start.md`, Use a shared folder on a network drive | unaudited | |
| Exchange through a shared folder in the browser | Web (any) | synced folder | `index.md`, the note under Your partner uses a different app | unsupported | Out of the web app's scope (`CLAUDE.md`, Applications): `endpointDrivableHere` in `apps/web/src/psi/acceptInvitation.ts` refuses the invitation, and an inviter saves a file for the command line instead. |
| **Recurring or scheduled** | | | | | |
| Save an exchange and let the installed app run it at agreed windows | Web (web) | WebRTC, SFTP | `web-schedule.md` | unaudited | |
| Run a saved exchange by hand each period | Web (web) | WebRTC, SFTP | `web-schedule.md`, Run it by hand instead | unaudited | |
| Schedule an exchange with cron or Task Scheduler | CLI (any) | SFTP, synced folder, WebRTC | `cli-schedule.md` | unaudited | |
| Run a recurring exchange with a partner on the other app | Web (CLI) | WebRTC, SFTP | `cli-other.md`, step 3; `console-schedule.md` | unaudited | No guide tells the web side how to line up its window with a cron start. |
| Hand a saved exchange to the command line, or bring a configuration back | Web, CLI | any | none | unaudited | `docs/MANAGED_EXCHANGE.md`, Exporting to the command line; Bringing a command-line configuration back. |
| Move a saved exchange to another computer, or into Safari's Dock app | Web | WebRTC, SFTP | `web-schedule.md`, steps 6 and 7 | unaudited | `docs/MANAGED_EXCHANGE.md`, Moving the exchange to another device. |
| Change a saved exchange's terms with the partner | Web (any) | WebRTC, SFTP | none | unaudited | `docs/MANAGED_EXCHANGE.md`, Changing the terms of a saved exchange; When your partner's terms change. |
| Open an `alcove.yaml` in the working folder and run it, or change its terms | Console (any) | SFTP, synced folder, WebRTC | none | unaudited | `docs/CONSOLE.md`, Opening a configuration from your folder. |
| Move a tested exchange to a schedule | Console, then CLI | SFTP, synced folder, WebRTC | `console-schedule.md` | unaudited | The console hands the exchange to the command line by design. |
| **Recovery** | | | | | |
| The partner does not open the link before the page stops waiting | Web (web) | WebRTC | `web-invite.md`, step 6 | unaudited | |
| The inviter's page is closed when the acceptor starts | Web (web) | WebRTC | `web-accept.md`, step 5 | unaudited | |
| The invitation expired before it was accepted | Web, console | SFTP, WebRTC | `web-accept.md`, If the link does not open; `console-accept.md`, If the console refuses the invitation | unaudited | |
| The partner never arrives | CLI, console | SFTP, synced folder, WebRTC | `cli-accept.md`, step 5; `console-invite.md`, step 6 | unaudited | |
| The tab is reloaded or closed while waiting or running | Web (any) | WebRTC, SFTP | `web-invite.md`, step 6; `web-accept.md`, step 5 | unaudited | A reload keeps a waiting WebRTC invitation only; over SFTP it starts over (`keepsPendingInvitation`, `apps/web/src/exchange/WebInviterScreen.tsx`), which `web-invite.md` does not say. |
| Back up a saved exchange, and restore it after the browser loses it | Web | WebRTC, SFTP | `web-schedule.md`, step 7 | unaudited | |
| The connection drops during the exchange | CLI (any) | SFTP, synced folder, WebRTC | `cli-accept.md`, step 5 | unaudited | |
| Leave the page and come back to a running exchange | Console | SFTP, synced folder, WebRTC | `console-invite.md`, step 6; `console-accept.md`, step 6 | unaudited | |
| The console is restarted during a run | Console | SFTP, synced folder, WebRTC | `console-start.md`, Stop or restart the console | unaudited | |
| The wrong file was chosen, or it lacks a column the terms need | Web, CLI | any | `web-accept.md`, step 4; `cli-accept.md`, step 3 | unaudited | |
| A scheduled run is missed | Web (web) | WebRTC, SFTP | `web-schedule.md`, When a run is missed | unaudited | |
| The key file is lost, stale, or used by two runs at once | CLI (any) | SFTP, synced folder, WebRTC | `cli-install.md`; `cli-schedule.md`, Never overlap runs | unaudited | |
| **Withdraw or re-invite** | | | | | |
| Turn down an invitation whose terms differ and ask for a new one | Web (web) | WebRTC | `web-accept.md`, step 2 | `paired-web-exchange` | |
| Replace an invitation after the partner reports a different term | Web (web) | WebRTC | `web-invite.md`, step 5 | `paired-web-exchange` | |
| Withdraw an invitation | Web, CLI, console | any | `web-invite.md`, step 5; `cli-invite.md`, step 4; `console-invite.md`, step 5 | unaudited | |
| Decline an invitation | CLI | any | `cli-accept.md`, step 2 | unaudited | |
| Re-invite a recurring partner with the same terms | Web (web) | WebRTC, SFTP | `docs/MANAGED_EXCHANGE.md`, Recovery: fast re-invite | unaudited | |
| Start over after the shared secret falls out of step | CLI (any) | SFTP, synced folder, WebRTC | `cli-schedule.md`, Never overlap runs | unaudited | |
| Stop a recurring exchange | Web | WebRTC, SFTP | none | unaudited | `docs/MANAGED_EXCHANGE.md` covers removing a saved exchange; no guide gives the steps. |
| **Records and receipts** | | | | | |
| Check an exchange record later | Web | any | none | unaudited | `docs/WEB_APP.md`, Checking a record later, which `web-invite.md` and `web-accept.md` link. |
| Check an exchange record later | Console | any | none | unaudited | `docs/CONSOLE.md`, Verifying an exchange record. |
| Sign receipts on a saved exchange, and decide on a partner's changed certificate | Web (any) | WebRTC, SFTP | none | unaudited | `docs/MANAGED_EXCHANGE.md`, The receipt setting, which an SFTP exchange's page does not offer; An exchange that signs receipts. |
| Sign a receipt, and decide on a partner's changed certificate | Console (any) | any | none | unaudited | `docs/CONSOLE.md`, Signing a receipt, and noting where the result is filed. |
