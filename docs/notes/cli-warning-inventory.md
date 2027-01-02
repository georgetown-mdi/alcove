---
title: "CLI Warning Inventory"
---

# CLI warnings: the test, the close calls, and the rulings

_Status: built.
Every decision below is in effect.
The code is current: this note gives the reasons and the decisions, and is not updated when a warning is added, reworded, or removed.
The warnings of the event stream are listed in [CLI_EVENTS.md](../spec/CLI_EVENTS.md#warning-sources).
The test is the one [warning-inventory.md](warning-inventory.md) applies to the web app, read for a terminal.
See [docs/notes/README.md](README.md)._

A code such as L60 names one warning, or one family of warnings that share a condition.
Only a warning with a decision recorded here has an entry, so the numbers have gaps.

## The test this inventory applies

- **The warning test**: a notice the operator can act on now, where not acting changes what is disclosed, what is kept, or whether the run succeeds ([STATUS_COLOURS.md](../STATUS_COLOURS.md)).
- **A choice just made is information**: a line about a flag, setting, or configuration value the operator just chose states a consequence they chose.
  Where the choice leaves a run that is refused or fails, or an artifact that cannot serve its purpose, the line is kept as a close call.
  A flag that is ignored is not a consequence the operator chose: where the ignored flag would have changed what is disclosed, the line is kept as a close call; otherwise it is information.
- **Text not needed to move forward is cut or shortened**: a warning keeps the sentence that names the condition and the one that names the action.
  Reassurance the operator cannot act on, design rationale, and advice addressed to a maintainer (check a library's changelog) are the text a shortened one drops.
- **A line that accompanies a failure** whose own error states the step is information: the error is what the operator acts on.

Four warnings stay whatever the test says:

- L2 and L34: check the SFTP host-key fingerprint against an independent source.
- L33: a credential file is inside a folder the partner syncs.
- L35: a quick exchange has no shared secret.

### What information means for a relayed row

The fd-3 stream has no information event: `warning` is its only notice type (`EVENT_TYPES` in `packages/cli-contract/src/events.ts`).
For a warning the console relays, information therefore makes two changes, separately:

- The CLI logs the line at info on the terminal.
- The console shows that `source` as information rather than in the warning frame, a change keyed on the closed `source` set, which the contract states a consumer may switch on.

The CLI keeps emitting the `warning` event, since an unattended supervisor reading fd 3 has no other channel for it.
Changing the event itself, by a new event type or a field on `warning`, would be a contract change.

## Close calls

Each entry gives the decision and the alternative.

- **L1 and L57**, a date mismatch: information, since every term that decides what is linked and sent matched, or the run would have stopped; keep is the alternative, since a stale copy of the terms may be the wrong file.
- **L4**, an unnamed partner: kept, since the record of a disclosure lacks its recipient; information is the alternative, since the record is still written.
- **L5**, the resolved cardinality: information, since both parties agreed the terms it follows from; keep is the alternative, since the resolved disclosure is decided only at this point.
- **L7**, signing without a record: kept, shortened, since the receipt this run writes can never verify above INCOMPLETE; information is the alternative, a choice just made.
  [Ruled](#the-rows-the-owner-ruled-on).
- **L11**, a run that may run out of memory: kept, since the run may fail for both parties; information is the alternative, since the need is an estimate.
- **L13**, a healed rotation: kept, since a second copy of the exchange makes later runs fail; information is the alternative, since this run heals and the step applies only if no run stopped partway.
- **L14**, a registrar that did not enroll the exchange: information, since the text names no step and the run goes on; keep is the alternative, since the run may then fail to connect.
- **L21**, log-file loss: kept, shortened, since it is the one report of a lost log on an unattended run; information is the alternative, since the log is not an artifact the run must produce.
- **L23**, the disclosure's log copy: information, since it states the disclosure the operator configured; keep is the alternative, since its warn level is what keeps the file copy at `--log-level warn`, and a demotion needs another way to keep it.
  [Ruled](#the-rows-the-owner-ruled-on): no change.
- **L24**, an unattended terms change: kept, since the run stopped and these lines are what the operator weighs before `alcove terms apply`; folding them into the error, as part of its own step, is the alternative.
- **L26**, a receipt that never arrived: information, since the run's own failure is the error; keep is the alternative, since the run keeps no receipt.
  It too could be part of that failure's own step.
- **L29 and L41**, a key exchange recorded as in flight: information, since the step applies only if the run then fails, and that failure states it; keep is the alternative.
  L41 is [ruled](#the-rows-the-owner-ruled-on).
- **L45, L53, and L90**, a setting that fails only under conditions outside the run (a server's flood limit, a late acceptance, a network that needs a relay): information; keep is the alternative.
  L90 stays a warning where the run has no STUN or TURN server left, since the same line then states L89's disclosure.
- **L54**, a terms flag with no effect: kept, since the terms agreed are the file's, not the ones typed; information is the alternative, since the terms display states the file's values.
  The flag could be refused as a usage error, as other conflicting flags are; the operator is trusted and the CLI warns on their own choices (`CLAUDE.md`, Applications), so it stays a warning unless the owner rules otherwise.
- **L60**, `payload.send` rewritten to the metadata: kept, since the columns sent differ from the list the operator wrote; information is the alternative, since the invitation states the columns.
- **L67**, a Windows access list that could not be checked: kept, since the key file may be readable by other users; information is the alternative, since nothing was found.
- **L71**, a regenerated signing identity: kept, shortened, since every partner refuses runs until they pin the new fingerprint; information is the alternative, a choice just made.
- **L76**, a send set the verifier cannot know: kept, since the verdict then reports an agreed-terms mismatch that is not one; information is the alternative, as for the web's E10.
- **L79**, a held SFTP session re-dialed: kept, shortened; information is the alternative, since the run continues.
- **L82**, an SFTP library defect: information, since the failure it accompanies is reported as its own error; keep is the alternative, since it asks the operator to report the defect.
- **L89**, the built-in STUN server: information, shortened, since it is the default and discloses no exchange content; keep is the alternative, since this host's address goes to a third-party server.
  [Ruled](#the-rows-the-owner-ruled-on): kept, shortened.
- **L94**, `--force-retain-sweep`: information, a choice just made; keep is the alternative, since an audit transcript is deleted.
- **L97**, an unexpected file in the exchange folder: kept, since something else may be using the folder and only the operator can check; information is the alternative, since the run continues.
- **L99**, a date-of-birth format that could not be inferred: information, since only matching suffers; keep is the alternative, since misparsed dates can leave almost no matches.
  [Ruled](#the-rows-the-owner-ruled-on): kept, shortened.
- **L101**, a wide per-record expansion: kept, shortened, since it changes what the partner can learn; information is the alternative, since nothing is refused.
  [Ruled](#the-rows-the-owner-ruled-on).
- **L103, L106, and L108**, `alcove doctor` findings that do not stop an exchange (a marker from another run, a cut listing, low free space): L106 kept, L103 and L108 information; the opposite is the alternative for each.
  [Ruled](#the-rows-the-owner-ruled-on): all three kept.
- **L111**, a `--no-` retain flag against an invitation that keeps its exchange files: kept, since the ignored flag would have changed what is kept on the shared folder; information is the alternative, since the invitation states the retain mode.
- **L113**, `alcove terms update` writing a `payload.send` the configuration did not set: kept, since the console's terms update notice shows that command's lines at the warning level, so lowering it would drop it from that view; information is the alternative, since the text names no step.
- **L120**, a previous shared secret that could not be removed: kept, since a secret stays where it should not, and the cause can be another copy of the exchange.

## The rows the owner ruled on

The owner ruled on these on 2026-12-11, except L114 and the later ruling on L68.
Each ruling is given without the text it approved, which the code states.

Kept as warnings, or unchanged:

- **L23**, the disclosure's log copy: no change, since the warn level is a storage rule for the log copy.
- **L69**, `--identity` with an existing signing key: keep, as L54, since the ignored flag would have changed the name the partner sees.
- **L77**, an agreed-terms file `alcove record verify` cannot use: keep, since the console's verify view runs at `--log-level=warn`, so information would drop the line there.
- **L78**, a signing key `alcove record verify` cannot read: keep, as L77.
- **L103**, another run's marker in the folder: keep as WARN, since a doctor check has no information status, and an ok check cannot state the step.
- **L106**, a folder listing too long to read in full: keep as WARN.
- **L108**, low free space: keep as WARN, as L103.

Shortened or reworded, still warnings:

- **L7**, signing without a record: shorten, naming both ways out.
- **L36**, a quick exchange beside an existing configuration or key file: reword, and keep it a warning, since only this line names `alcove exchange`.
- **L64**, an `authentication` field the run does not use: split.
  The `shared_secret` variant stays a warning, since the value stays in the file.
  The `expires` variant was ruled information and is a warning, since a run warns of every setting it does not use ([Settings a run does not use](../spec/EXCHANGE_FILE.md#settings-a-run-does-not-use)).
- **L89**, the built-in STUN server: shorten.
- **L99**, a date-of-birth format that could not be inferred: shorten.
- **L101**, a wide per-record expansion: shorten, naming the terms change the key needs.

Shortened or reworded, and information:

- **L10**, writing without renaming: reword, a choice just made, with its fd-3 `warning` event kept.
- **L41**, a key exchange recorded as in flight: shorten, keeping both symptoms, a run that fails authentication and one that never meets the partner.
- **L44**, a server flag on a webrtc run: shorten.
- **L52**, `--peer-timeout` on an online invitation: shorten, dropping the sentence on later runs, which the saved-budget notice states once the configuration is written.
- **L84**, an SFTP connection that did not close at teardown: shorten, dropping the claim that a half-open connection can keep the process from exiting, which the exit bound makes untrue.

Ruled later:

- **L68**, `--force` over a signing key file that cannot be loaded: refused up front where no name is available to bind the new key to.
  Otherwise the run warns once before it replaces the file, naming why the file did not load and that a partner who saved the old fingerprint must trust the new key.
  That warning takes the place of L71 on that path ([CLI.md](../CLI.md#signing-key-fingerprint)).
- **L114**, a TURN list with no `stun` url: use the operator's relay as its STUN server, and warn with L89's text where it cannot, or in L90's line where `allowed_relays` left out every TURN url.

## Kept rows another note cites

[warning-inventory.md](warning-inventory.md) cites these with L60 and L113, for the console's terms update notice:

- **L65**, a key or credential file other users can read: kept, since other users of the machine can read the secret.
  It is information in `alcove exchange`, whose save of the next secret restricts the file; a run that ends before that save warns.
- **L112**, a terms update that was not saved to a file: kept, since the printed text is the one way the update reaches the partner.
- **L135**, a field cleaned by the built-in steps of another type: kept, since the step is the operator's, in a file no command changes for them.

## The console's relayed-warning frame (row E5a)

Row E5a of [warning-inventory.md](warning-inventory.md) is the frame the console shows around a line the CLI warned with (`RunWarningsAlert`, `apps/web/src/exchange/RunSurface.tsx`).

### Against the test

- **The colour**: the warning frame passes the test while every line in it is a kept warning, so the frame is split by `source`.
  A source whose lines are information shows in an information notice of its own beside it (`packages/console-job-api/src/relayedNoticeSources.ts`).
  The `source` set is closed and none of it is partner-derived, so the split needs no parsing of `message`.
- **One source differs from the CLI's own level**: `payloadReceiveTaken` stays a warning in the CLI, since the run received partner columns no one reviewed.
  The console shows it as information: it rebuilds the text as the list of columns the partner sent, and a run that finished asks nothing of the operator over it.
- **The title passes as a heading for kept warnings only.**
  It names no condition or step, which the lines state; it adds nothing for an information line, so the information notice has no title.
  It also says "the exchange" reported a notice the console composed before the exchange started (`relayRendezvousPreflight`) or a degradation of the relay itself.
- **Persistence passes**: a warning such as a persistence loss, whose step is not to re-run, has to stay visible after completion.
- **The announcement passes**: it states the count, which changes with each arrival, so each arrival during the run is announced once.
- **CLI wording in a console**: a relayed line keeps the CLI's terminal wording, so a remedy can name a flag or file the console operator does not use.
  The undeclared-columns notice names the configuration's metadata block where the console offers the columns step, and a persistence-loss line can point at "the error logged beside this notice", a terminal line the console does not show.
  Rewording a relayed line is a CLI change; changing how the console shows it is not.

### Two other console frames around CLI text

Neither is row E5a:

- **The terms update notice** (`apps/web/src/console/TermsUpdateOffer.tsx`, row C16 of [warning-inventory.md](warning-inventory.md)) paints every line `alcove terms update` wrote on stderr as a warning.
  The command runs at `--log-level=warn`, so a line the CLI logs at information never reaches it.
- **The verify view** (`apps/web/src/console/consoleVerifyModel.ts`) shows what `alcove record verify` wrote on stderr inside the verdict's own Alert, at the verdict's status, so it adds no warning of its own.
