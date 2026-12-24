# User journeys and their audit coverage

For the session running an audit day (`.claude/review-day/audit.md`).
Never give this file to a tester.

Checked at commit: `13904dafa890b99730f7ecb2bbf58d63a6262005`.
Watched paths, whose change since the last check starts the audit day's journey check: `site/guides/`, `apps/web/src/`, `apps/cli/src/`.

One row per journey: a user's goal on one application, with the partner's application in brackets where it matters.
The web app is an equal partner to the command line (`.claude/product-principles.md`), so the rows pairing them are journeys of their own.
The console is single-exchange and author-and-run, and sends a recurring exchange to the command line (`CLAUDE.md`, Applications), so it has no scheduling row of its own.

Coverage names the charter in `charters.md` that last tested the journey; `unaudited` where the product supports it and no charter has tested it; `unsupported` where the product has no path for it, with the evidence.
Guides are under `site/guides/`.

| Journey | App (partner) | Channel | Guide | Coverage | Evidence or note |
| --- | --- | --- | --- | --- | --- |
| **First exchange** | | | | | |
| Invite a partner and run the first exchange | Web (web) | WebRTC | `agree-on-terms.md`, `web-invite.md` | `paired-web-exchange` | |
| Accept an invitation and run it | Web (web) | WebRTC | `web-accept.md` | `paired-web-exchange` | |
| Practice with sample data before the real run | Web (web) | WebRTC | `web-invite.md`, Practice with sample data | unaudited | The audit day's smoke runs it as a precondition, not as a trial. |
| Invite a partner over SFTP from the browser | Web (CLI) | SFTP | `web-invite.md`, Review & create | unaudited | |
| Accept an SFTP invitation in the browser | Web (CLI or web) | SFTP | `web-accept.md` | unaudited | One shared directory on a plain host address; `apps/web/src/psi/acceptInvitation.ts` refuses the rest, naming the command line. |
| Invite a partner who uses the web app | CLI (web) | WebRTC, SFTP | `cli-other.md`, A partner in the browser; `cli-invite.md`, If your partner uses the console or the web app | unaudited | The web app refuses a connection block that still holds a placeholder, and on SFTP separate inbound and outbound directories, a server that is not a plain address, and an invitation that keeps the exchange files on the server. |
| Accept a web app invitation | CLI (web) | WebRTC | `cli-accept.md` | unaudited | |
| Invite or accept, and run the first exchange | CLI (CLI) | SFTP, synced folder, WebRTC | `cli-install.md`, `cli-invite.md`, `cli-accept.md` | unaudited | |
| Run one exchange with no invitation | CLI (CLI) | SFTP, synced folder | `cli-other.md`, Try one exchange with no setup | unaudited | |
| Author an invitation and run it once | Console (console, CLI or web) | SFTP, synced folder, WebRTC | `console-start.md`, `console-invite.md` | unaudited | |
| Accept an invitation and run it once | Console (console, CLI or web) | SFTP, synced folder, WebRTC | `console-accept.md` | unaudited | |
| Exchange through a shared folder | Web (any) | synced folder | none | unsupported | `apps/web/src/psi/acceptInvitation.ts:162` drives a file-drop invitation on a console build only; `site/guides/index.md`, the note under Your partner uses a different app, lists the web app's channels as WebRTC and SFTP. |
| **Recurring or scheduled** | | | | | |
| Save an exchange and let the installed app run it at agreed windows | Web (web) | WebRTC, SFTP | `web-schedule.md` | unaudited | |
| Run a saved exchange by hand each period | Web (web) | WebRTC, SFTP | `web-schedule.md`, Run it by hand instead | unaudited | |
| Schedule an exchange with cron or Task Scheduler | CLI (any) | SFTP, synced folder, WebRTC | `cli-schedule.md` | unaudited | |
| Run a recurring exchange with a partner on the other app | Web (CLI) | WebRTC | none | unaudited | `web-schedule.md` and `cli-schedule.md` each describe a partner on the same app. |
| Move a tested exchange to a schedule | Console, then CLI | SFTP, synced folder, WebRTC | `console-schedule.md` | unaudited | The console hands the exchange to the command line by design. |
| **Recovery** | | | | | |
| The partner does not open the link before the page stops waiting | Web (web) | WebRTC | `web-invite.md`, step 6 | unaudited | |
| The inviter's page is closed when the acceptor starts | Web (web) | WebRTC | `web-accept.md`, step 5 | unaudited | |
| The invitation expired before it was accepted | Web, console | SFTP, WebRTC | `web-accept.md`, If the link does not open; `console-accept.md`, If the console refuses the invitation | unaudited | |
| The partner never arrives | CLI, console | SFTP, synced folder, WebRTC | `cli-accept.md`, step 5; `console-invite.md`, step 6 | unaudited | |
| The tab is reloaded or closed while waiting or running | Web (web) | WebRTC, SFTP | `web-invite.md`, step 6; `web-accept.md`, step 5 | unaudited | |
| The connection drops during the exchange | CLI (any) | SFTP, synced folder, WebRTC | `cli-accept.md`, step 5 | unaudited | |
| The console is restarted during a run | Console | SFTP, synced folder, WebRTC | `console-start.md`, Stop or restart the console | unaudited | |
| The wrong file was chosen, or it lacks a column the terms need | Web, CLI | any | `web-accept.md`, step 4; `cli-accept.md`, step 3 | unaudited | |
| A scheduled run is missed | Web (web) | WebRTC, SFTP | `web-schedule.md`, When a run is missed | unaudited | |
| The key file is lost, stale, or used by two runs at once | CLI (any) | SFTP, synced folder, WebRTC | `cli-install.md`; `cli-schedule.md`, Never overlap runs | unaudited | |
| **Withdraw or re-invite** | | | | | |
| Turn down an invitation whose terms differ and ask for a new one | Web (web) | WebRTC | `web-accept.md`, step 2 | `paired-web-exchange` | |
| Replace an invitation after the partner reports a different term | Web (web) | WebRTC | `web-invite.md`, step 5 | `paired-web-exchange` | |
| Withdraw an invitation | Web, CLI, console | any | `web-invite.md`, step 5; `cli-invite.md`, step 4; `console-start.md`, Stop or restart the console | unaudited | |
| Decline an invitation | CLI | any | `cli-accept.md`, step 2 | unaudited | |
| Re-invite a recurring partner with the same terms | Web (web) | WebRTC, SFTP | `web-schedule.md`, When a run is missed | unaudited | |
| Start over after the shared secret falls out of step | CLI (any) | SFTP, synced folder, WebRTC | `cli-schedule.md`, Never overlap runs | unaudited | |
| Stop a recurring exchange | Web | WebRTC, SFTP | none | unaudited | `docs/MANAGED_EXCHANGE.md` covers removing a saved exchange; no guide gives the steps. |
