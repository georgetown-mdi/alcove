---
title: "CLI Warning Inventory"
---

# CLI warning inventory: every site where the CLI warns

_Status: built.
The rows listed under [Applied](#applied) are in effect.
Every disposition below is decided: the owner ruled the 18 rows a two-lens review flagged on 2026-12-11, and their cells state the ruled outcome; every other row goes ahead as proposed.
L110 to L129 are sites added after the first sweep.
There is no L12: L11 covers its site, since one helper composes both messages.
L59 was removed: `alcove accept` refuses the case it warned of ([Applied](#applied)).
L118 and L119 were removed: no run moves a pin to a partner's new certificate, so there is no move to report.
The test is the one [warning-inventory.md](warning-inventory.md) applies to the web app, read for a terminal ([The test this inventory applies](#the-test-this-inventory-applies)).
The console's frame around a relayed line, row E5a of that note, is audited here ([The console's relayed-warning frame](#the-consoles-relayed-warning-frame-row-e5a)).
See [docs/notes/README.md](README.md)._

This note lists every site in `apps/cli/src`, and every site in `packages/core/src` whose text reaches the CLI's terminal, that raises a warning, and proposes what each becomes under the warning test.
Sites under `apps/cli/src` are given from there; a site starting `core/` is under `packages/core/src`.
Line numbers are as of staging `9c5213f3d` and move with any edit above them.

## Summary

| Disposition | Rows |
| --- | --- |
| keep | 59 |
| shorten or reword, stays a warning | 12 |
| information | 41 |
| shorten or reword, becomes information | 10 |
| debug | 3 |
| warns with L89's text (L114) | 1 |
| Total | 126 |

- L64 is split by its two variants, each counted under its own disposition, so the table counts 126 for 125 rows.
- Four rows are held as warnings by the acceptance criteria, whatever the test says: L2 and L34 (checking the SFTP host-key fingerprint against an independent source), L35 (a quick exchange has no shared secret), and L33 (a credential file inside a folder the partner syncs).
  L2 is counted under shorten, stays a warning; the rest under keep.
- 71 still raise a warning after the dispositions: the 59 kept and the 12 shortened or reworded that stay warnings, both variants of L64 among them.
- **Rows the console relays.** A console run raises 26 rows as fd-3 `warning` events, which the console shows in its run view: L1, L2, L3, L4, L5, L6, L8, L9, L10, L11, L13, L14, L15, L16, L17, L20, L21, L22, L30, L33, L116, L120, L121, L124, L125, and L126.
  Of these, 17 stay warnings (L2, L4, L9, L11, L13, L15, L16, L17, L20, L21, L22, L33, L116, L120, L121, L124, and L126) and 9 become information (L1, L3, L5, L6, L8, L10, L14, L30, and L125).
  One more, L7, is an fd-3 warning the relay would pass through, but no console run sets the flag that raises it.
  L109 shows in the console's relay check, not in the run view.
- **Rows the console shows from a child's stderr.** L76, L77 and L78 show in the console's verify view, and L60, L65, L112 and L113 in its terms update notice, from `alcove record verify` and `alcove terms update` ([How the sites were found](#how-the-sites-were-found)).
  Every other row shows on the terminal only.
- The four default flows measured for the web note ([The default flows, measured](warning-inventory.md#the-default-flows-measured)) relayed no CLI warning event: the two warnings the console flows showed, E22 and E5c, are the console's own.
  No CLI flow was measured for this note.

## Applied

These rows are in effect as proposed, at every site the row lists:

- Kept as warnings, unchanged: L24, L33, L34, L63, L65, L66, L67, L72, L74, L75, L96, L97, L104, L105, L106 and L107.
- Shortened, still warnings: L79.
- Information: L39, L73, L80, L81, L82, L85, L86, L91, L92, L94, L95, L98, L100 and L102.
- Shortened, now information: L83 and L88.
- Debug: L42 and L93.
- L90 in part: the line is information where the run still has STUN or TURN servers. Where it has none, the same line also states L89's built-in STUN disclosure, so it stays a warning with L89.

The 18 rows the owner ruled are in effect as their cells state:

- Unchanged: L23, whose warn level is a storage rule for the log copy.
- Kept as warnings, unchanged: L69, L77, L78, L103 and L108.
- Shortened or reworded, still warnings: L7, L36, L89, L99 and L101, and L64's `shared_secret` variant.
- Shortened or reworded, now information: L10, L41, L44, L52 and L84.
  L10 is a relayed row: the CLI logs it at info and still emits its fd-3 `warning` event, and the console shows its `source` as information ([What information means for a relayed row](#what-information-means-for-a-relayed-row)).

The rows left over from the earlier changes, applied as proposed:

- Information: L1, L3, L5, L6, L8, L14, L26, L27, L29, L30, L40, L43, L45, L48, L49, L50, L53, L55, L56, L57 and L70.
  L1, L3, L5, L6, L8, L14 and L30 are relayed rows: the CLI logs each at info and still emits its fd-3 `warning` event, as for L10.
- Shortened, now information: L37, L38, L46 and L47.
  L47's server variant ends "Set it/them in the written configuration's connection block before 'alcove exchange'."; its options variant ends "Set it/them under connection.options in the written configuration before 'alcove exchange'.", keeping the options block's name where the inventory's one text named the connection block.
- Shortened, still warnings: L2, which drops the leading "WARNING:", L21, which drops "the exit code does not reflect this", and L71, which reads as its cell states.
  L2 and L71 are security notices (a host-key divergence and a regenerated signing identity); only their text changed.
- Debug: L31.
- Kept as warnings, unchanged: L4, L9, L11, L13, L15 to L20, L22, L25, L28, L32, L35, L51, L54, L58, L60, L61, L62, L76 and L109.
- L110 to L129, listed under [Sites added after the first sweep](#sites-added-after-the-first-sweep), with the dispositions their cells state.
  L114 was ruled after the 2026-12-11 review: a run whose ICE list holds no `stun` url asks its first TURN url's host where that url runs over UDP, and gives L89's line where it does not.
- The CLI's folder-path refusal: the remedy now reads "Run again with your own folders: <template>, or mount the shared folder at that path and run again." (plural for two folders), and "<template>." alone where a path names something other than a folder. Under `--no-run` the text is unchanged.
- The console's display of the relayed rows that became information: L1, L3, L5, L6, L8, L10, L14 and L30 show in the information notice beside the warning frame ([The split, as applied](#the-split-as-applied)).

A later owner ruling replaced L68: a `--force` run over a file it cannot load is refused up front where no name is available to bind the new key to, and otherwise warns once before it replaces the file, naming why the file did not load and that partners who saved the old fingerprint must trust the new key. That warning takes the place of L71 on that path ([CLI.md](../CLI.md#signing-key-fingerprint)).

L30 named nothing to do and showed on the terminal only. It stays information, names a page that says what to do for each reason, and is a relayed row: a run on Windows without a container can lose the faster engine to a missing file or an application control policy, which the operator can correct ([CLI.md](../CLI.md#when-the-faster-matching-engine-does-not-load)).

L64's `expires` variant and L87 were information, and are warnings since a run warns of every setting it does not use ([Settings a run does not use](../spec/EXCHANGE_FILE.md#settings-a-run-does-not-use)), which also added L127 and L128.

L59 was kept as a warning, that the invitation accepts no payload columns while the input sends some, and is removed: only a configuration already at the path can send a column, and `alcove accept` refuses that pair, writing nothing ([CLI.md](../CLI.md#checking-your-input-against-the-terms)).

No other row has changed.

## How the sites were found

The inventory starts from the CLI's emitters, not from a search for the word "warning":

- **The logger's warn level.** `getLogger(...).warn` (`packages/untrusted-text/src/logger.ts`) writes `[ISO] [WARN] [CONTEXT]` lines to stderr, or to the `--log-file` sink (`util/logging.ts`).
  Every `.warn(` call in non-test code under `apps/cli/src` (140) and `packages/core/src` (22) was read, and each warn sink passed as a callback was followed to the text it receives: `csvDelimiterForRun`, the SFTP adapter's paced ledger, `brokerLocationFromConnection`, `buildPeerConfiguration`, the held warnings of `provision.ts`, and the warning lists of the reconcile diffs.
- **The consent-surface sink at warn.** `consentSurfaceSink({ level: "warn" })` (`invitationDisplay.ts`) prints plain lines to stderr and records them at warn in a separate `--log-file`; it is used for the exchange disclosure, an unattended terms change, and two acceptance notices.
- **The fd-3 event stream.** Every `warning` event goes through `buildWarningEvent` (`eventStream.ts`), under one of the 25 `source` values of `WARNING_SOURCES` (`packages/cli-contract/src/warningSources.ts`); every call of the stream's `warning`, `logFileLoss`, `partnerCertificatePinned`, `invitationRelayEnrollment`, and `payloadReceiveTaken` methods, and of `reportPersistenceLoss`, was traced to its text, as were the proxy notices `openEventStream` sends.
  The console relays this stream for the two kinds of run it starts with fd 3 open, `alcove exchange` and a quick exchange (`spawnExchangeJob` and `spawnZeroSetupJob` in `apps/console/src/jobs/cliDriver.ts`).
  Its other CLI children run without fd 3.
  Two of them pass their warnings to the console on success: `alcove record verify` and `alcove terms update` run at `--log-level=warn` (`apps/console/src/jobs/verifyChild.ts`, `termsUpdateChild.ts`), and the console shows whatever they write on stderr, the verify view after "It also noted:" (`console/consoleVerifyModel.ts`) and a made terms update in a `warn` Alert after "The command line warned while making the update." (`console/TermsUpdateOffer.tsx`).
  The rest (invite, accept, settings, relay check, probe) pass their stderr to the console only as the cause of a refusal.
- **Direct stderr writes.** Each `process.stderr.write` and `console.error` was read: the log-file loss lines in `util/logging.ts` are warnings (L21); the usage errors (`cliParser.ts`, `util/flags.ts`), the failure renderers (`util/exit.ts`), the PSI worker's start failure and the progress display are not.
- **`alcove doctor`.** A check with status `warn` (`warn` in `doctor/verdict.ts`, and `doctor/relay.ts`) prints a `WARN` line; its own definition is "a check that passed and still has something for the operator to do".
- **Core's terms warnings.** Core hands the CLI one list of terms warnings through `onWarning` (`core/exchange.ts`), whose one entry is the date mismatch (`core/linkageTermsNegotiation.ts`).
- Not a warning: the `note:` lines `alcove record verify` prints in its report (`core/records/recordVerification.ts`), which are part of the verdict on stdout.

A row is one warning and the sites that raise it:

- A message logged on the terminal and emitted on fd 3 for the same condition is one row, which lists both sites.
- A message composed by one helper and raised at several call sites is one row.
- A family of messages one function composes for the same condition, such as the eight "has no effect on the ... channel" lines, is one row; where its variants take different dispositions, each variant has its own row.
- A per-row warning that is capped or summarized (the key-round drop lines) is one row.

## Reading the table

- **Shows**: where the operator sees it.
  `terminal` is stderr, or the `--log-file` where one is set; `both` with a `source` named is the terminal and the console's run view, through the relayed fd-3 event; `both` with a console screen named is the terminal and that screen.
- **Disposition**, proposed:
  - **keep**: stays a warning, with the reason it passes the test; **held** marks a row the acceptance criteria keep.
  - **information**: logged at info, its text unchanged; on a relayed row, the console also shows that `source` as information ([What information means for a relayed row](#what-information-means-for-a-relayed-row)).
  - **shorten**: the shortened text, and the status it takes.
  - **debug**: moved to the debug level, out of a default run's output: a line for diagnosing the CLI, with nothing for the operator in it.
  - **(close call)**: a row the test does not decide on its own; the alternative is named in [Close calls](#close-calls).
- No proposed disposition adds copy: each shortened text replaces the text before it.

## The test this inventory applies

- **The warning test**: a notice the operator can act on now, where not acting changes what is disclosed, what is kept, or whether the run succeeds ([STATUS_COLOURS.md](../STATUS_COLOURS.md)).
- **A choice just made is information**: a line about a flag, setting, or configuration value the operator just chose states a consequence they chose.
  Where the choice leaves a run that is refused or fails, or an artifact that cannot serve its purpose, the line is kept as a close call.
  A flag that is ignored is not a consequence the operator chose: where the ignored flag would have changed what is disclosed, the line is kept as a close call; otherwise it is information.
- **Text not needed to move forward is cut or shortened**: a row keeps the sentence that names the condition and the one that names the action.
  Reassurance the operator cannot act on, design rationale, and advice addressed to a maintainer (check a library's changelog) are the text a shortened row drops.
- **A line that accompanies a failure** whose own error states the step is information: the error is what the operator acts on.

### What information means for a relayed row

The fd-3 stream has no information event: `warning` is its only notice type (`EVENT_TYPES` in `packages/cli-contract/src/events.ts`).
For a relayed row, information therefore makes two changes, separately:

- The CLI logs the line at info on the terminal.
- The console shows that `source` as information rather than in the warning frame, a change keyed on the closed `source` set, which the contract states a consumer may switch on.

The CLI keeps emitting the `warning` event, since an unattended supervisor reading fd 3 has no other channel for it (`describeResolvedRunShape`'s call in `protocol.ts` states this for L5 and L6).
Whether the event itself changes, by a new event type or a field on `warning`, is a contract change outside this inventory.

## Close calls

1. L1 and L57, a date mismatch: information, since every term that decides what is linked and sent matched, or the run would have stopped; keep is the alternative, since a stale copy of the terms may be the wrong file.
2. L4, an unnamed partner: kept, since the record of a disclosure lacks its recipient; information is the alternative, since the record is still written.
3. L5, the resolved cardinality: information, since both parties agreed the terms it follows from; keep is the alternative, since the resolved disclosure is decided only at this point.
4. L7, signing without a record: kept, shortened, since the receipt this run writes can never verify above INCOMPLETE; information is the alternative, a choice just made.
5. L11, a run that may run out of memory: kept, since the run may fail for both parties; information is the alternative, since the need is an estimate.
6. L13, a healed rotation: kept, since a second copy of the exchange makes later runs fail; information is the alternative, since this run heals and the step applies only if no run stopped partway.
7. L14, a registrar that did not enroll the exchange: information, since the text names no step and the run goes on; keep is the alternative, since the run may then fail to connect.
8. L21, log-file loss: kept, shortened, since it is the one report of a lost log on an unattended run; information is the alternative, since the log is not an artifact the run must produce.
9. L23, the disclosure's log copy: information, since it states the disclosure the operator configured; keep is the alternative, since its warn level is what keeps the file copy at `--log-level warn`, and a demotion needs another way to keep it. Ruled: no change, since the warn level is a storage rule for the log copy.
10. L24, an unattended terms change: kept, since the run stopped and these lines are what the operator weighs before `alcove terms apply`; folding them into the error is the alternative.
11. L26, a receipt that never arrived: information, since the run's own failure is the error; keep is the alternative, since the run keeps no receipt.
12. L29 and L41, a key exchange recorded as in flight: information, since the step applies only if the run then fails, and that failure states it; keep is the alternative.
13. L45, L53 and L90, a setting that fails only under conditions outside the run (a server's flood limit, a late acceptance, a network that needs a relay): information; keep is the alternative.
14. L54, a terms flag with no effect: kept, since the terms agreed are the file's, not the ones typed; information is the alternative, since the terms display states the file's values.
15. L60, `payload.send` rewritten to the metadata: kept, as L9, since the columns sent differ from the list the operator wrote; information is the alternative, since the invitation states the columns.
16. L67, a Windows access list that could not be checked: kept, since the key file may be readable by other users; information is the alternative, since nothing was found.
17. L71, a regenerated signing identity: kept, shortened, since every partner refuses runs until they pin the new fingerprint; information is the alternative, a choice just made.
18. L76, a send set the verifier cannot know: kept, since the verdict then reports an agreed-terms mismatch that is not one; information is the alternative, as for the web's E10.
19. L79, a held SFTP session re-dialed: kept, shortened, since the run fails once the re-dial budget is spent; information is the alternative, since this run continues.
20. L82, an SFTP library defect: information, since the failure it accompanies is reported as its own error; keep is the alternative, since it asks the operator to report the defect.
21. L89, the built-in STUN server: information, shortened, since it is the default and discloses no exchange content; keep is the alternative, since this host's address goes to a third-party server. Ruled: kept, shortened.
22. L94, `--force-retain-sweep`: information, a choice just made; keep is the alternative, since an audit transcript is deleted.
23. L97, an unexpected file in the exchange folder: kept, since something else may be using the folder and only the operator can check; information is the alternative, since the run continues.
24. L99, a date-of-birth format that could not be inferred: information, since only matching suffers; keep is the alternative, since misparsed dates can leave almost no matches. Ruled: kept, shortened.
25. L101, a wide per-record expansion: kept, shortened, since it changes what the partner can learn; information is the alternative, since nothing is refused.
26. L103, L106 and L108, `alcove doctor` findings that do not stop an exchange (a marker from another run, a cut listing, low free space): L106 kept, L103 and L108 information; the opposite is the alternative for each. Ruled: all three kept, since a doctor check has no information status.

## Warnings that may belong to an error or a refusal

Recorded for the CLI rewording stage; nothing here changes in this inventory:

- L54: a terms flag (`--deduplicate`, `--identity`, `--linkage-strategy`) that a configuration overrides could be refused as a usage error, as other conflicting flags are; the operator is trusted and the CLI warns on their own choices (`CLAUDE.md`, Applications), so it stays a warning unless the owner rules otherwise.
- L24 and L26: each explains a run that already failed, and could be part of that failure's own step (the error event's `nextStep`, [CLI_EVENTS.md](../spec/CLI_EVENTS.md#the-next-step)) rather than a separate warning.

## The inventory

### Run notices on the event stream

| # | Site | Text | Trigger | Operator can | If nothing | Shows | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L1 | `protocol.ts:619`; `core/linkageTermsNegotiation.ts:797` | "terms exchange: date mismatch: yours is ..., your partner's is ...; one of you may have a stale copy of the linkage terms" | The two parties' terms state different dates | Confirm with the partner which copy is current | Run goes on; every other term matched | both (`termsExchange`) | information (close call) |
| L2 | `protocol.ts:638`; `core/hostKeyReconciliation.ts:48` | "WARNING: the two parties observed different SFTP host keys. ..." | The parties observed different SFTP host keys | Confirm the host key out-of-band with both parties | A one-sided interception goes unchecked | both (`hostKeyDivergence`) | shorten, stays a warning (held: host-key check): drop the leading "WARNING:", which the `[WARN]` prefix and the console frame already state |
| L3 | `protocol.ts:436`; `run/notices.ts:215` | "Pinned the partner's signing certificate on this first contact: fingerprint ..., recorded as signing.partner_fingerprint in ..." (and, where the run cannot verify ML-DSA-87, "This run checked the pinned certificate's ECDSA signature only, since it cannot verify ML-DSA-87. To check its ML-DSA-87 signature, ...") | First authenticated contact with certificate signing; never after an `alcove invite` from a configuration that pins, which keeps the pin | Nothing asked | Later runs refuse another certificate | both (`partnerCertificatePinned`); the console rebuilds the text | information: a record of what the run did, which asks nothing (as the web's C13a, cut) |
| L4 | `protocol.ts:713`; `run/notices.ts:206` | "terms agreed, partner identity: .... This exchange's record will hold no partner name, ..." | The partner named no identity on a run that writes a record | Note the partner in own records, or ask them to set an identity | Accounting lacks the recipient | both (`unnamedPartnerRecord`) | keep (close call): the record of a disclosure lacks its recipient |
| L5 | `protocol.ts:744`; `core/pairTableProjection.ts:127` | "This exchange resolved to many-to-one matching: ..." (and one-to-many, many-to-many) | Agreed `deduplicate` values resolve past one-to-one | Nothing in this run | Result has the stated shape | both (`resolvedCardinality`) | information (close call): it follows from terms both parties agreed |
| L6 | `protocol.ts:744`; `core/pairTableProjection.ts:180` | "This run projects up to N matched pairs ... above the advisory bound ... Nothing refuses on ..." | Projected pair table past the advisory bound | Nothing named | Run goes on | both (`pairTableAdvisory`) | information: the text names no step, and nothing is refused |
| L7 | `run/prepare.ts:313`; `run/notices.ts:65` | `SIGNING_WITHOUT_RECORD_WARNING`: "A signing identity is configured but record writing is off (--no-record). ..." | `--no-record` with a signing identity | Drop `--no-record` or the signing block, before anything is sent | Receipt never verifies above INCOMPLETE | terminal; no console run passes `--no-record` (`signingWithoutRecord`) | ruled: shorten, stays a warning, naming both ways out: "Record writing is off (--no-record), so this run's signed receipt can never verify above INCOMPLETE, and the record cannot be made afterward. Drop --no-record to keep the record, or remove the signing block." |
| L8 | `run/prepare.ts:348`; `run/notices.ts:146` | `undeclaredColumnsNotice`: the input's columns the metadata does not declare, which are not sent, and how to declare one | Input has undeclared columns | Declare one to send it, or mark it ignored | Those columns are not sent | both (`undeclaredColumns`) | information: nothing is sent that the operator did not declare (as the web's C4f) |
| L9 | `run/prepare.ts:769`; `run/notices.ts:161` | "This run tells your partner it sends N columns that payload.send does not list ..." | Metadata sends columns `payload.send` omits | Record them in `payload.send`, or change the metadata | Columns sent that the configuration does not list | both (`payloadSendBeyondConfiguration`) | keep: the run discloses columns the operator's `payload.send` does not list |
| L10 | `run/prepare.ts:825`; `run/notices.ts:53` | `WRITE_WITHOUT_RENAMING_NOTICE`: "Writing without renaming: ... only safe if the shared folder never passes a file to your partner while it is still being written; ..." | `write_without_renaming` on an sftp or filedrop run | Turn it off | Partner may read a partial file | both (`writeWithoutRenaming`) | ruled: reword, becomes information (a choice just made), logged at info with its fd-3 `warning` event kept: "Writing without renaming is only safe if the shared folder never passes a file to your partner while it is still being written. Alcove cannot check this." |
| L11 | `inputHeapCheck.ts:195`; `run/prepare.ts:414`; `protocol.ts:648` | `memoryWarning`: "This run may run out of memory before it finishes: ... If it does, ..." | This party's input, the partner's declared size, or a single-pass run's distinct values may need more memory than the process has | Stop, and give the process more memory or split the input | Run may fail for both parties | both (`memoryShortfall`) | keep (close call): the run may fail for both parties |
| L13 | `protocol.ts:1409`; `protocol.ts:1206` | `rotationHealWarning`: "The last run stopped before your partner saved the new shared secret, ... ask your partner whether they ran this exchange from another copy." (and the partner's variant) | Key exchange used the previous secret | If no run stopped partway, look for a second copy of the exchange | A second copy makes later runs fail | both (`rotationHeal`) | keep (close call): a second copy of the exchange makes later runs fail |
| L14 | `invitationRelayEnrollment.ts:118`; `core/relayCheck.ts:431` | "the relay registrar at ... that your partner's invitation names did not enroll this exchange (...). The run continues with its other relays, ..." | The invitation's registrar refused, or did not answer | Nothing named | Run goes on with its other relays | both (`invitationRelayEnrollment`) | information (close call): the text names no step, and the run goes on |
| L15 | `run/outputs.ts:286`; `recordFile.ts:187`; `receiptFile.ts:63`; `core/internal/exchange/owedRecord.ts:98` | "the exchange and results succeeded but the exchange record could not be written (...); ... need not be re-run" (and the receipt's and the unbuilt record's) | A completed run's record or receipt was not written | Keep the result, do not re-run, record the disclosure elsewhere | No audit artifact for a disclosure | both (`persistenceLoss`, exit 73) | keep: a disclosure has no record |
| L16 | `run/outputs.ts:307` | "..., so the post-exchange persistence step did not run: ... The exchange itself completed, so do not re-run it; ..." | The result was not delivered, so later persistence was skipped | Confirm with the partner what each side saved | Recurring setup missing on this side | both (`persistenceLoss`); the terminal line is at error | keep: the configuration a later run needs is missing |
| L17 | `run/outputs.ts:330`, `:349`; `commands/exchange.ts:957` | "a post-exchange persistence step did not complete; ... must not be re-run, and the error logged beside this notice names the step" (and the relay registrar's) | A post-exchange write or remote registration failed | Do the step the logged error names; do not re-run | The next run lacks what the step writes | both (`persistenceLoss`); the terminal line is at error | keep: a later run lacks what the step writes |
| L18 | `protocol.ts:1286`; `acceptedTermsRecords.ts:148` | "writing the configuration after the terms exchange did not complete; ..." and "... recording the duplicate matching your partner declared in it failed; ..." | An online invite or accept could not write its configuration or consent record | Restore the configuration; do not re-run | A later run lacks the setup or the consent record | terminal (`persistenceLoss`; the console runs no online invite or accept) | keep: a later run lacks what was not written |
| L19 | `commands/zeroSetup.ts:1064`; `commands/zeroSetup.ts:696` | `unsavedBootstrapNotice`: the configuration and key file a `--save` could not write | A quick exchange with `--save` could not save | Set up with `alcove invite`; do not re-run | No recurring setup | terminal (`persistenceLoss`; the console passes no `--save`) | keep: the recurring setup was not saved |
| L20 | `protocol.ts:2672`, `:2675`; `recordFile.ts:187`; `run/notices.ts:196`; `core/internal/exchange/owedRecord.ts:98`; `core/exchange/failureRecords.ts:78` | "the exchange disclosed before it failed, but the exchange record of that disclosure could not be written ..." and `TERMINATED_RECORD_UNBUILT_WARNING` | A terminated run's record of its disclosure was not written or built | Record the disclosure in own compliance files | A disclosure has no local record | both (`terminatedRunRecord`); the non-object failure in `failureRecords.ts` is terminal only | keep: a disclosure has no local record |
| L21 | `util/logging.ts:333`, `:503` | "log file ... write error: .... Lines that cannot be written to it are counted, ..." then "N diagnostic lines could not be written to log file ..., and the file is missing them; the exit code does not reflect this. Check the disk or mount ..." | `--log-file` writes failed | Check the disk or mount | The log keeps missing lines | both (`logFileLoss`), on a console run with diagnostics on | shorten, stays a warning (close call): drop "the exit code does not reflect this" |
| L22 | `termsChange.ts:481` | "this run took the payload columns your partner declares it sends you, without asking: .... They were written to ... as linkage_terms.payload.receive, ..." | Unattended run whose terms list no columns received | Review the columns and edit `payload.receive` | Columns no one reviewed are received and kept | both (`payloadReceiveTaken`); stderr at every level; the console rebuilds the text | keep: the run received partner columns no one reviewed |

### Run notices on the terminal only

| # | Site | Text | Trigger | Operator can | If nothing | Shows | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L23 | `exchangeDisclosure.ts:431`, `:438` | The exchange disclosure, and "Disclosure digest: sha256:..." | Every self-authored exchange; stderr in plain text, the `--log-file` copy at warn | Nothing asked | Nothing | terminal | ruled: no change: the warn level is a storage rule for the log copy |
| L24 | `termsChange.ts:216` | "Your partner's linkage terms differ from those in ...:" and the differences | Unattended run meets the partner's changed terms | Review them, then `alcove terms apply` or ask the partner | Every run stops until applied | terminal | keep (close call): the run stopped, and these lines are what the operator weighs |
| L25 | `protocol.ts:2294`; `failureRemedy.ts:423` | `keyFileStateStep`: "The shared secret was already rotated and saved before the exchange was interrupted. ..." | Interrupted run with the key file in a known state | Take the step it names before the next run | The two key files may not match | terminal | keep: the next run may fail authentication |
| L26 | `protocol.ts:2639`; `failureRemedy.ts:646` | "A signed receipt was configured for this exchange, but no receipt reached this side ..." | A failed run with signing configured | Check the transport and the peer's logs | No receipt | terminal | information (close call): the run's own failure is the error |
| L27 | `protocol.ts:2572`; `exchangeOutcome.ts:99` | "no records matched. If you expected matches, confirm with your partner ..." | Zero matches | Check keys and input files, if matches were expected | Nothing | terminal | information: a result, with a step only for an operator who expected matches |
| L28 | `protocol.ts:1700`; `connection/webrtc/webrtcMessageConnection.ts:150` | "the exchange partner did not confirm receiving this side's last message ... Check with your partner that their exchange finished ..." | A completed webrtc run's last message unconfirmed | Check with the partner | The partner's copy may be incomplete | terminal | keep: the partner's run may have ended without the last message |
| L29 | `protocol.ts:1067` | "the key file at ... still records this key exchange as in flight, because removing that record failed: ..." | Clearing the in-flight mark failed | Nothing named | The next run reports a key exchange in flight (L41) | terminal | information (close call): the text names no step |
| L30 | `protocol.ts`; `run/notices.ts` | `slowerMatchingNotice`: "Matching will be slower in this run, because Alcove's faster matching engine did not load. The slower engine gives the same result. See ... for what to do. Reason: ..." | The native addon is there for this platform and did not load | Install the missing file, or have the policy that blocks it changed | Every run is slower | both (`slowerMatching`) | information: not acting changes only how long the run takes |
| L31 | `protocol.ts:1739` | "failed to close connection during cleanup: ..." | Transport close failed after the run | Nothing | Nothing | terminal | debug |
| L32 | `commands/exchange.ts:1032`, `:386` | `tokenExpiringAdvisory`: "the shared secret in ... is expiring soon (expires ...)" or "... expired at ... during this exchange and was not refreshed. Ask your partner for a new invitation, ..." | Secret near or past expiry after the run | Ask for a new invitation | Later runs are refused | terminal | keep: later runs are refused (as the web's R15) |
| L33 | `run/prepare.ts:798`; `resultFile.ts:74` | `runFilesInSharedFolderWarnings`: the output folder, working directory, key file, signing identity file, or log file "is inside the shared folder ..., so anyone who can read that folder, your partner included, can read ..." | A run file inside a filedrop shared folder | Move it out, and pass the new path | The partner can read it | both (`runFilesInSharedFolder`) | keep (held: a credential in a folder the partner syncs) |
| L34 | `hostKeyTrust.ts:259` | "The authenticity of host ... cannot be established: ... Verify this matches the server's published fingerprint out-of-band ..." | No pinned host key; the `--log-file` copy of the prompt line | Check the fingerprint elsewhere | An unverified server sees the records | terminal | keep (held: host-key check) |
| L35 | `commands/zeroSetup.ts:916`, `:131` | `QUICK_EXCHANGE_TRUST_NOTICE`: "This quick exchange has no shared secret, so anyone who administers the server or shared folder could stand in for your partner. ..." | Every quick exchange | Set up with `alcove invite` and `alcove accept` | An administrator could stand in for the partner | terminal | keep (held: a quick exchange has no shared secret) |
| L36 | `commands/zeroSetup.ts:850` | "existing file(s) ... will be ignored by this quick exchange; ..." | Configuration or key file present on a quick exchange | Run `alcove exchange` instead | The run proceeds as a quick exchange | terminal | ruled: reword, stays a warning, since only this line names `alcove exchange`: "Not using the existing <files>: this quick exchange takes its terms from the input file and sends every column it does not recognize as a key or id. To run with your saved configuration, use 'alcove exchange'." |
| L37 | `commands/valueConstraintWarnings.ts:34` | "value constraint warning: N cleaned values of linkage field "..." flagged "..." (a warning only; the exchange still proceeds)." | Cleaned values fail a type constraint | Change the cleaning steps | Nothing; constraints do not change matching | terminal | shorten, becomes information (as the web's K11): "N cleaned values of linkage field "..." flagged "..."." |
| L38 | `onlineBootstrap.ts:1410` | "column(s) N of your CSV input had names that held invisible control characters, ..." | Own header had control characters | Check the column names | Names used without those characters | terminal | information (as the web's E3, E4, E16, E19 and E21) |
| L39 | `psiMemoryBudget.ts:486` | "your partner declared N value slots, ... at worst this run needs about ... of memory and N minute(s), ..." | A single-pass partner declares a large set | Nothing named | Nothing | terminal | information |
| L40 | `config/loaders.ts:775`, raised from `commands/exchange.ts:746`, `commands/accept.ts:887` and `commands/invite.ts:1296` | "--csv-delimiter ... applies to this run; every later exchange over ... Edit csv_delimiter in ... to change it." | `--csv-delimiter` differs from the configuration's | Edit `csv_delimiter` | Later runs use the configuration's | terminal | information: a choice just made |
| L41 | `config/exchangeConfig.ts:447`; `keyFile.ts:344` | `rotationInFlightNotice`: "The key file at ... records a key exchange that began at ... and did not save its rotated shared secret: ... If this run fails authentication ..." | Key file marks a key exchange in flight | Nothing yet; a new invitation if the run fails | The run may fail authentication, which states the step | terminal | ruled: shorten, becomes information, keeping both symptoms: "The key file at ... records a key exchange that began at ... and did not finish. The next run usually completes it. If this run fails authentication or never meets your partner, see ... before asking for a new invitation." |
| L42 | `util/runtimeEnv.ts:101` | "runtime: environment probe failed (...)" | Runtime banner probe failed | Nothing | Nothing | terminal | debug |

### Setup commands and flags

| # | Site | Text | Trigger | Operator can | If nothing | Shows | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L43 | `optionDefinitions.ts:1019` to `:1060` | "--X has no effect on the Y channel and will be ignored; it is only supported on sftp[ and filedrop]" (eight flags) | A file-sync flag on another channel | Drop the flag | Run as without it | terminal | information |
| L44 | `optionDefinitions.ts:1124`, `:1132`, `:1159` | "--server-port has no effect on the webrtc channel ...", "--server-username ...", and the SSH sign-in flags: "... What you typed is neither used nor echoed. ..." | A server flag on a webrtc run | Drop the flag | Run as without it | terminal | ruled: shorten, becomes information: `:1132` drops "A username has no webrtc form and is never sent."; `:1159` reads "--server-password has no effect on the webrtc channel and is ignored. A coordination server's API key is set as connection.server.key in the configuration.", or on an invite from a URL names authoring `channel: webrtc` in alcove.yaml; `:1124` unchanged |
| L45 | `optionDefinitions.ts:1215` | "--polling-frequency Nms is below ...; polling this aggressively may trip an SFTP server's anti-flood/DoS protection ..." | Sub-second polling | Raise the interval | The server may drop the connection | terminal | information (close call): a choice just made, failing only on a server that limits it |
| L46 | `optionDefinitions.ts:1253` | "--connection-per-poll with a Nms poll interval opens a fresh SFTP session every cycle, ... The mode exists to survive ..." | Connection per poll with a short interval | Lengthen the interval | Slower run | terminal | shorten, becomes information: "--connection-per-poll with a Nms poll interval opens a new SFTP session every cycle. Pair it with a --polling-frequency of minutes." |
| L47 | `optionDefinitions.ts:1345`, `:1457` | "... have no effect on an offline invite/accept: the connection block is written for you to edit ..." | Connection or tuning flags on an offline invite or accept | Set them in the written configuration | Not applied | terminal | shorten, becomes information: name the flags and "Set them in the written configuration's connection block before 'alcove exchange'." |
| L48 | `commands/invite.ts:316` | "--sftp-relay applies only to an invitation that names an SFTP server: ..., so it was ignored." | `--sftp-relay` on another invitation | Drop the flag | Not applied | terminal | information |
| L49 | `commands/invite.ts:510`, `:517`, `:524` | "--folder-name applies only to ...", "--outbound-folder-name applies only to ..." | Folder-name flags where they do not apply | Drop the flag | Not applied | terminal | information |
| L50 | `commands/invite.ts:943`, `:1124` | "--X applies only to an online invitation over a webrtc URL ..." and "... this ... invitation names no relay and saves none, so it was ignored." | Relay flags where no relay is saved | Set the relay in the configuration | Not applied | terminal | information |
| L51 | `commands/invite.ts:1114`, `:1458`, `:735` | `plaintextEndpointWarning`: "this invitation's connection endpoint names the coordination server but not the plaintext (ws://) scheme, ...; your partner's configuration will be seeded to dial it over TLS (wss://). ..." | Invite over a ws:// coordination server | Invite over wss://, or tell the partner to set `secure: false` | The partner's run cannot connect | terminal | keep: the partner's run fails unless one side acts |
| L52 | `commands/invite.ts:1168` | "--peer-timeout does not bound this online invitation: --accept-timeout (...) is how long ... When the configuration is saved, ..." | `--peer-timeout` on an online invite | Use `--accept-timeout` | Recorded for later runs | terminal | ruled: shorten, becomes information, dropping the persistence sentence the saved-budget notice states once the configuration is written: "--peer-timeout does not bound this online invitation: --accept-timeout (...) is how long this run waits for your partner to accept." |
| L53 | `commands/invite.ts:1181` | "--accept-timeout (...) exceeds the invitation lifetime (...); the token will expire first and a later acceptance will be rejected." | Accept timeout past the token lifetime | Shorten the timeout | A late acceptance is rejected | terminal | information (close call): a choice just made, failing only on a late acceptance |
| L54 | `commands/invite.ts:1256`, `:1278`; `commands/accept.ts:906`, `:1327` | "--linkage-strategy ... has no effect when the linkage terms come from an existing configuration file; ...", the same for `--identity`, and for an acceptance `--deduplicate` and `--identity`; where an acceptance that runs no exchange checked the kept signing key against `--identity`, "--identity ... is used here only to check your signing key. ..." | A terms flag overridden by a configuration | Edit the configuration | Terms agreed are the file's, not the ones typed | terminal | keep (close call): the terms agreed are not the ones the operator typed |
| L55 | `commands/accept.ts:932`, `:1027`, `:1096`, `:1151`, `:1198` | `FOLDER_PATH_NO_EFFECT`, `OUTPUT_FOLDER_UNUSED`, `NO_RUN_NO_EFFECT` | A flag or positional that does nothing on this acceptance | Drop it | Not applied | terminal | information |
| L56 | `commands/accept.ts:1500` | "the connection details you specified differ from the saved configuration at ...; they apply to this exchange only ..." | Connection flags differ from a kept configuration | Edit the configuration to keep them | Later runs use the saved details | terminal | information: a choice just made |
| L57 | `acceptedTermsRecords.ts:110`; `config/reconcileDiffs.ts:484`, `:613` | "the existing config's linkage-terms date (...) differs from the invitation's (...); one copy may be stale" and "... could not be compared ...; verify it manually (the exchange re-checks compatibility before running)" | A kept configuration differs softly from the invitation | Check the copies | The exchange re-checks compatibility | terminal | information (close call), as L1 |
| L58 | `commands/accept.ts:726`; `onlineBootstrap.ts:551` | "this invitation names ... as the folder you read from and ... as the folder you write to, and on this computer ... does not exist. Before running 'alcove exchange', ..." | `--no-run` acceptance of filedrop folders absent here | Mount the folders, or edit the connection block | The next exchange fails | terminal | keep: the next exchange fails (with a run, the same text is the refusal) |
| L60 | `commands/invite.ts:1824`; `commands/update.ts:91`; `config/persist.ts:751` | `replacedPayloadSendWarning`: "linkage_terms.payload.send in ... named other columns than its metadata sends. ... rewritten to match. ..." | `payload.send` disagrees with the metadata | Change the metadata and generate it again | The metadata's columns are stated and sent | terminal; for `alcove terms update`, also the console's terms update notice | keep (close call): as L9, the columns sent differ from the list the operator wrote |
| L61 | `literalCredentials.ts:297`, `:236`; `commands/provision.ts:254` | "the configuration saved to ... holds a credential as typed in ..., and anyone with a copy of the file can use it. ..." | A saved configuration has a typed credential | Move it to a file and write `@path` | Anyone with the file can use it | terminal | keep: anyone with a copy of the file can use the credential |
| L62 | `config/exchangeConfig.ts:280`; `literalCredentials.ts:260` | "the configuration ... holds a ... API token as typed in the api_token of a connection.turn entry, ..." | A typed TURN provider token | Move it to a file and write `@path` | Anyone with the file can use it | terminal | keep: as L61 |
| L63 | `literalCredentials.ts:229`, `:210` | "the command line holds a credential as typed in ..., which other users of this machine can see while the command runs and your shell may keep in its history. ..." | A credential typed on the command line | Use the remedy it names next time; clear the history | Other users and the history can read it | terminal | keep: other users of the machine can read it |
| L64 | `config/exchangeConfig.ts:114` | "...: authentication.shared_secret is set and will be ignored; the shared secret is always loaded from the key file ..." | A secret field in the configuration's authentication block | Remove it | The key file is used | terminal | ruled: split. The `shared_secret` variant stays a warning, as L61, since the value stays in the file: "...: authentication.shared_secret is ignored; the shared secret comes from the key file. Remove the line: a secret written here stays readable by anyone with a copy of this file." The `expires` variant is a warning too. Both come from `config/unusedSettings.ts`, with no file path, and end "Remove it from the config file" |
| L65 | `fileUtils.ts:402` | "... has permissions 0644; restrict to 0600 (owner-read-only) to prevent other users from reading the ..." | Key or credential file readable by others | `chmod 600` | Other users can read the secret | terminal; for `alcove terms update`, also the console's terms update notice | keep: other users of the machine can read the secret |
| L66 | `fileUtils.ts:182`, `:262` | "... has ACL entries granting read access to other users; restrict to owner-read-only via icacls ..." | Windows access list grants others | Restrict it | Other users can read the secret | terminal | keep: as L65 |
| L67 | `fileUtils.ts:163`, `:206`, `:217`, `:228`, `:243` | "The access list on ... could not be checked: ...; check it by hand with `icacls ...`" (and could not be read, could not determine the current user) | The Windows access-list check could not run | Check it by hand | The file may be readable by others | terminal | keep (close call): the key file may be readable by other users |
| L68 | `commands/fingerprint.ts:293` | "the existing signing identity at ... could not be read (...); --force regenerates it." (and the format-version variant) | `--force` over an unreadable identity | Nothing | Replaced | terminal | ruled later: refused up front where no name is available, else a warning (see [Applied](#applied)) |
| L69 | `commands/fingerprint.ts:321` | "--identity is ignored: the existing signing key is bound to .... Use --force to regenerate ..." | `--identity` with an existing identity | `--force` | The existing identity is kept | terminal | ruled: keep, as L54: the ignored flag would have changed the name the partner sees |
| L70 | `commands/fingerprint.ts:374` | "another process created the signing key concurrently; using the existing file ..." | A concurrent create | Nothing | Nothing | terminal | information |
| L71 | `commands/fingerprint.ts:428` | "this is a NEW identity with a NEW fingerprint. Any partner who pinned the previous fingerprint refuses it until they pin this one: re-invite your partner, ..." | `alcove signing fingerprint --force` regenerated | Check the new fingerprint with each partner who pinned the old one, who trusts it on their side | Every pinning partner refuses runs | terminal | shorten, stays a warning (close call), without the capitals and naming no re-invite, since the partner's step is to trust the new fingerprint: "This is a new signing key with a new fingerprint. A partner who pinned the previous one refuses it until they trust this one: their run stops and shows both fingerprints, so check this fingerprint with them." It then states the previous fingerprint, and that receipts the previous key signed verify only with it. |
| L72 | `signingIdentityDivergence.ts:61`, `:70` | "the signing key is bound to "...", which differs from linkage_terms.identity "..." in the config. ... an exchange configured this way is refused before it runs. ..." | `alcove signing fingerprint` finds the identity differs from the terms | Set `linkage_terms.identity`, or create a new identity | Every exchange is refused | terminal | keep: every exchange is refused |
| L73 | `relayKeyRotation.ts:199` | "the key file still records the registration as unconfirmed, so the next run confirms it again before it dials: ..." | Clearing the unconfirmed mark failed | Nothing | The next run confirms again | terminal | information |

### Records and verification

| # | Site | Text | Trigger | Operator can | If nothing | Shows | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L74 | `recordFile.ts:109` | "the agreed terms could not be written to ... (...); the record is unaffected; ..." | The agreed-terms file beside the record failed | Take the remedy it names | Verification lacks the agreed terms | terminal | keep: what verification needs is not kept |
| L75 | `recordFile.ts:204` | "the private verification keys were already written to ... before this failure; ... Delete them or keep them private" | A record write failed after the keys file | Delete or protect the keys file | A private file is left on disk | terminal | keep: a private file is left on disk |
| L76 | `commands/verifyReceipt.ts:982`, `:1014` | `SEND_SET_UNKNOWN_WARNING`: "... the agreed-terms hash will not match; pass the exchange's input and result files ..." | `record verify` cannot know the stated send set | Pass the files, or add the metadata block | The verdict reports a hash mismatch that is not one | both, in the console's verify view | keep (close call): the verdict misreports |
| L77 | `commands/verifyReceipt.ts:1039`, `:1059`, `:1069`, `:1085` | "the agreed-terms file ... is not a regular file / is larger than ... / could not be read / is not valid, so it supplies no terms" | The agreed-terms file is unusable | Supply a valid file | The verdict leaves that check open | both, in the console's verify view | ruled: keep: the console's verify view runs at `--log-level=warn`, so information would drop the line there |
| L78 | `commands/verifyReceipt.ts:1277`, `:1294` | "the signing key at ... could not be read / does not exist, so it anchors no certificate in this record" | Own identity unreadable or absent | Fix the path | The certificate check stays open | both, in the console's verify view | ruled: keep, as L77 |

### SFTP transport

| # | Site | Text | Trigger | Operator can | If nothing | Shows | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L79 | `connection/ssh2SftpAdapter.ts:1330`; `connection/sftpAdapterWarnings.ts:192` | `sessionRecoveredHeldWarning`: "The SFTP session dropped mid-exchange and was transparently re-dialed ... N further mid-exchange re-dials are allowed ..." (paced) | A held session dropped and was re-dialed | Use `--connection-per-poll` on the next run | The run fails once the budget is spent | terminal | shorten, stays a warning (close call): the condition, the re-dials left, and "If the server limits session length, use --connection-per-poll." |
| L80 | `connection/ssh2SftpAdapter.ts:1323`; `connection/sftpAdapterWarnings.ts:163` | `sessionRecoveredEphemeralNotice`: "The SFTP session dropped mid-exchange and was transparently re-dialed (N sessions lost ...); the exchange continues. ..." (paced) | A per-poll session dropped and was re-dialed | Nothing | Run continues | terminal | information |
| L81 | `connection/ssh2SftpAdapter.ts:2445`, `:2458`, `:2701`, `:2766`, `:2782`; `connection/sftpAdapterWarnings.ts:370`, `:412`, `:436`, `:457` | Idle release declined, partner dropped at an idle boundary, forced idle release, re-dial skipped, "ephemeral SFTP re-dial failed; skipping this poll cycle ..." (paced) | Connection-per-poll boundary events | Nothing | Run continues | terminal | information: each line ends "the exchange continues" |
| L82 | `connection/ssh2SftpAdapter.ts:1185`, `:1517`, `:1528`, `:1542`, `:1557`, `:1937`, `:2009`, `:2230`, `:2318` | "... This build of Alcove is not compatible with the installed SFTP library; report it at ... with the version from 'alcove --version'." | An SFTP library internal is missing or misbehaves | Report it | The operation's own failure, if any, is reported | terminal | information (close call): the failure is its own error |
| L83 | `connection/ssh2SftpAdapter.ts:596`, `:1744`, `:1764`, `:2451`; `connection/sftpAdapterWarnings.ts:393` | "ssh2's client.setNoDelay() is not available after connect(); ... Check the ssh2 / ssh2-sftp-client changelog." (and the listener ceiling, keepalive, and idle release that did not close) | An ssh2 internal is unavailable | Nothing; the changelog step is for a maintainer | Slower run, or a session held across an idle gap | terminal | shorten, becomes information: drop the changelog sentence |
| L84 | `connection/ssh2SftpAdapter.ts:1970`, `:2035`, `:2250`, `:2257`, `:2337`, `:2341`; `connection/sftpAdapterWarnings.ts:338`, `:351` | "Closing the SFTP connection from this side failed at teardown: .... The connection is left to the operating system, may stay half-open, ..." | Teardown or dial close failed | Nothing | The connection is left to the operating system; the process still exits on the CLI's exit bound | terminal | ruled: shorten, becomes information: drop "a half-open connection can keep this process from exiting", which the exit bound makes untrue |
| L85 | `connection/sftpLivenessGuard.ts:234` | "SFTP ... of ... is still running after N ms ...; this may be a slow transfer or an unresponsive server" | A slow SFTP operation | Wait | The liveness bound decides | terminal | information |
| L86 | `connection/sftpKexCapability.ts:220`, `:234`, `:262` | "dropping N key-exchange algorithm(s) from connection.provider_options.algorithms.kex: this process's crypto provider does not offer ..." (and an empty or malformed list) | Configured kex list adjusted to the crypto provider | Edit the list | Run uses the remaining algorithms | terminal | information |
| L87 | `core/internal/connection/sftpSession.ts:227`, `:260`, `:273` | "ignoring connection.providerOptions....: not in the allowed set of SFTP transport-tuning options. ..." | A provider option outside the allowed set | Remove it | Not applied | terminal | reworded, stays a warning: one line from `config/unusedSettings.ts` as the file is read, naming the options a run takes. The lines in core are debug |

### File sync and WebRTC transport

| # | Site | Text | Trigger | Operator can | If nothing | Shows | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L88 | `connection/webrtc/weriftPeer.ts:258`, raised at `:614` | `PLAINTEXT_SIGNALING_NOTICE`: "this webrtc connection sets `secure: false`, so signaling runs over a plain `ws:` socket: ... No exchange content is disclosed. ..." | `secure: false` | Use TLS | The network sees ids and addresses | terminal | shorten, becomes information (a choice just made, as the web's C12): drop the sentences stating what is not disclosed |
| L89 | `connection/webrtc/weriftPeer.ts:226`, raised at `:928` | `NO_STUN_URL_WARNING`: "no ICE servers are configured for this webrtc connection, so the built-in default (...) will be used to discover this host's public address. ..." | A webrtc run with no `stun` set | Set `stun` | This host's address goes to the default STUN server | terminal | ruled: shorten, stays a warning: "No stun server is set, so the built-in default (stun:stun.l.google.com:19302) learns this host's public address and that a session took place. Set stun to use your own." |
| L90 | `connection/webrtc/weriftPeer.ts:245`, raised at `:927` | "connection.allowed_relays left out every TURN url this connection lists (...), so the run continues without a relay. ..." | `allowed_relays` excludes every TURN url | Add a relay host, or remove the setting | A network that needs a relay cannot connect | terminal | information (close call) |
| L91 | `connection/webrtc/weriftPeer.ts:1437`, `:1825`, `:1883` | "...; trying again until the wait for the partner ends" and "...; starting a new connection attempt" | Rendezvous or attempt failed, retried | Wait | Retried | terminal | information |
| L92 | `core/connection/relayFallback.ts:336` | Each relay refusal other than the one the run fails with | A relay race fails | Nothing beyond the failure | The run fails with its primary cause | terminal | information |
| L93 | `core/connection/fileSyncConnection.ts:669` | "[role] superseding earlier buffered error: ..." | Two transport errors before a listener | Nothing | Nothing | terminal | debug |
| L94 | `core/connection/fileSyncRendezvous.ts:1221`, `:1232` | "--force-retain-sweep: permanently deleting a retain-mode audit transcript ... This is destructive and irreversible; ..." | `--force-retain-sweep` over a retain transcript | Nothing; the deletion runs | The transcript is deleted | terminal | information (close call): a choice just made |
| L95 | `core/connection/fileSyncRendezvous.ts:1891` | "[joiner] could not delete ... after writing this party's hello (...); it is removed when the exchange closes." | Joining file not deleted | Nothing | Removed at close | terminal | information |
| L96 | `core/connection/fileSyncMessageLoop.ts:518`, `:526` | "[role] could not delete the refused message file (two attempts). In delete mode ... the account must be allowed to delete files ..." (and acknowledge) | A refused message's file not deleted or acknowledged | Grant delete permission, or set `retain_files: true` on both sides | Later runs fail | terminal | keep: later runs fail until the account may delete |
| L97 | `core/connection/fileSyncMessageLoop.ts:843` | "[role] ... appeared in ... during the exchange and is not part of it. The exchange continues. Check what else uses this folder." | Unexpected file | Check the folder | Run continues | terminal | keep (close call): it is the only sign that something else uses the folder |
| L98 | `core/connection/fileSyncMessageLoop.ts:1485` | "[role] message from ... disappeared between list and get; ..." | A message vanished before it was read | Nothing | Retried, or taken as cleaned up | terminal | information |

### Core data and exchange

| # | Site | Text | Trigger | Operator can | If nothing | Shows | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L99 | `core/exchange.ts:739` | "could not infer the date of birth format: ... parsed as .... Set the parse_date input_format ..." | No candidate format parses most values | Set the input format | Fewer matches | terminal | ruled: shorten, stays a warning: "no date of birth format parses most of the N sampled values, so they are parsed as .... Set input_format on the parse_date step of the standardization in your configuration." |
| L100 | `core/standardization.ts:3602`, `:3624`, `:3631` | "row N, key "...": ..., so the record contributes no value to this key's round ..." (capped, then summarized) | A row's value for a key cleans away | Change the cleaning steps | Fewer matches | terminal | information (as the web's E23) |
| L101 | `core/standardization.ts:3653`, `:3673`, `:3681` | "row N, key "...": cross-product produced N key strings (>...); a wide per-record expansion in dual-party-output exchanges may degrade privacy guarantees" | A row fans out into many key strings | Change the key or its cleaning | The partner can learn more from the output | terminal | ruled: shorten, stays a warning, naming the terms change the key needs: "row N, key "...": produced N key strings. When both parties receive output, a row this wide tells your partner more about it. To narrow it, change the key in the agreed terms with 'alcove terms update', or the cleaning steps in your configuration." The two summary lines end on the same two sentences |
| L102 | `core/internal/exchange/psiPhase.ts:202` | "the connection to the exchange partner ended (...) while a PSI crypto step was running; the run stops ..." | Connection ended mid-step | Wait | The run fails with that error, or with the partner's abort where one had arrived | terminal | information: the failure is its own error |

### alcove doctor

| # | Site | Text | Trigger | Operator can | If nothing | Shows | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L103 | `doctor/mount.ts:122` | "... is here but is not this run's file." | Another run's marker in the folder | Delete it and run again | Nothing; the mount reached the folder | terminal | ruled: keep as WARN: a doctor check has no information status, and an ok check cannot state the step |
| L104 | `doctor/mount.ts:137` | "the folders match, but the marker could not be removed." | The mount refuses deletes | Fix write access, remove the marker | Write checks fail too | terminal | keep: an exchange in delete mode fails |
| L105 | `doctor/mount.ts:301`, `:327` | "this share does not refuse to create a file that already exists." and "this share will not rename a file onto an existing one." | The share lacks a primitive the rendezvous uses | Pass `--lockless-rendezvous` on both sides | Both sides may believe they went first | terminal | keep: the rendezvous misbehaves |
| L106 | `doctor/probe.ts:245` | The folder's listing was too long to capture, so its entry count is unknown | A cut listing | Confirm the count, or use a dedicated folder | An exchange refuses a folder past the bound | terminal | keep (close call) |
| L107 | `doctor/probe.ts:575` | "the share reports no free space." | No free space | Ask for quota | An exchange fails partway | terminal | keep: an exchange fails partway |
| L108 | `doctor/probe.ts:584` | "N MB free on this share." (low) | Low free space | Ask for quota, if inputs are large | A large exchange may exhaust it | terminal | ruled: keep as WARN, as L103 |
| L109 | `doctor/relay.ts:335` | The registrar did not record this exchange's relay key | Relay enrollment failed | Run it again, or ask the partner about the registrar | The relay refuses the run's credential | both, in the console's relay check (`console/relayCheckModel.ts` labels it "Failed") | a `fail` check, not a warning: the relay refuses the run |

### Sites added after the first sweep

Found by diffing `apps/cli/src` against the sweep's date; the table's columns are as above.

| # | Site | Text | Trigger | Operator can | If nothing | Shows | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L110 | `commands/accept.ts:939` | `KEEP_URL_FOLDER_NO_EFFECT`: "--keep-url-folder has no effect on this acceptance: it applies only to the online form, where your URL names the folder." | `--keep-url-folder` on an offline acceptance | Drop it | Nothing; the flag does nothing | terminal | information, as L55; applied |
| L111 | `commands/accept.ts:826`, `:1240` | `retainModeOverrideLine`: "--no-retain-files has no effect on this acceptance: the invitation keeps its exchange files, so retain_files, lockless_rendezvous, and timestamp_in_filename are on." | A `--no-` retain flag against an invitation that keeps its exchange files | Ask the partner to re-invite without retain mode, or accept it | The shared folder keeps the files the operator meant not to keep | terminal | keep (close call): the ignored flag would have changed what is kept on the shared folder; information is the alternative, since the invitation states the retain mode |
| L112 | `commands/update.ts:86` | "The terms update was not saved to a file: .... Send your partner the update text instead." | The update file could not be written | Send the printed update text | The partner gets nothing from a file that does not exist | terminal; also the console's terms update notice | keep: the step is the one way the update reaches the partner |
| L113 | `commands/update.ts:188` | "linkage_terms.payload.send in ... was not set, so it was written with the columns your metadata discloses." | `alcove terms update` against a configuration with no `payload.send` | Check the written list | The columns sent follow the metadata | terminal; also the console's terms update notice | keep (close call): the console's terms update notice shows `alcove terms update` lines at warning level, so lowering it would drop it from that view (as L77); information is the alternative, since the text names no step |
| L114 | `connection/webrtc/weriftPeer.ts`, `buildPeerConfiguration` | L89's line, where a webrtc ICE list holds `turn` urls and no `stun` url and its first TURN url is a `turns:` url or sets `transport=tcp`. A first TURN url that is a `turn:` url over UDP serves as the STUN server, so the default is not used and no line is given ([WEBRTC_STACK.md](../spec/WEBRTC_STACK.md), the server-reflexive address bullet) | A `turn`-only ICE list whose first TURN url runs over TCP or TLS | Add a `stun` url | This host's address goes to the default STUN server | terminal | ruled: use the operator's relay as its STUN server, and warn with L89's text where it cannot; in L90's line where `allowed_relays` left out every TURN url |
| L115 | `commands/accept.ts:765`, `:1481` | `offlineRetainFilesLine`: "--retain-files has no effect on this acceptance: ..." with the reason for the case: a webrtc exchange has no exchange files to keep; a kept configuration's `connection.options.retain_files` governs (change it with `alcove config set connection.options.retain_files=true`); the invitation keeps its exchange files; or it does not, and the configuration is written without them | `--retain-files` on an offline acceptance | Ask the partner for an invitation that keeps its files, or set the kept configuration's `retain_files` | Nothing; the flag does nothing | terminal | information, as L55 and L110; applied |
| L116 | `protocol.ts:562`; `run/notices.ts:250` | `PARTNER_ML_DSA_87_NOT_CHECKED_WARNING`: "Your partner signs with ML-DSA-87 as well as ECDSA, and this run cannot verify ML-DSA-87 signatures, so only your partner's ECDSA signatures were checked. ... To check its ML-DSA-87 signatures, verify it where ML-DSA-87 is verified: ..." | A signing run whose partner's certificate has an ML-DSA-87 key, in a process that cannot verify ML-DSA-87 | Verify the written receipt with `alcove record verify` from the standard image, or in the web app in Chromium | The receipt's ML-DSA-87 signatures stay unchecked | both (`partnerMlDsa87NotChecked`) | keep: the receipt was written as received, and only a verify elsewhere checks the rest |
| L117 | `commands/accept.ts:2757`, raised from `keptConfigurationTake.ts:432` | "could not write the configuration at ... back as it was (...), so it may hold records of this invitation while its key holds the secret it replaced. Accept the invitation again to finish taking it in, before running 'alcove exchange'." | Taking an invitation into a kept configuration failed, and writing the configuration back failed too | Accept the invitation again | The next exchange runs from a configuration its key file does not match | terminal | keep: the take's own error does not say the configuration was left changed, and only this line names the step before the next exchange |
| L120 | `protocol.ts:1650`, `:2747` | `previousSecretKeptWarning`: "This run finished, but could not remove the previous shared secret from the key file. A later run replaces it." (or the Vault secret, and, where another copy changed that secret, "... Stop the other copy of this exchange." in place of the last sentence), after a line at the failure itself: "could not remove the previous shared secret from the key file at ...: ..." | The removal of the previous secret failed once the partner had saved the new one | Nothing named; on a Vault secret another copy changed, stop that copy | A secret meant to be removed stays in the store until a later run | both (`previousSecretKept`); the line with the cause is on the terminal alone | keep (close call): a secret stays where it should not, and the cause can be another copy of the exchange |
| L121 | `run/prepare.ts`; `unfinishedRunNote.ts` | `unfinishedRunNotice`: "An earlier run may have sent your data to your partner at ..., and no exchange record of it was saved. ..." | The note a run saves before its payload is there at the next run's start | Add that run to an account of what was disclosed | The disclosure is in no record | terminal; `unfinishedRun` event; the console, from `alcove check` | keep: a disclosure may be missing from the operator's account |
| L122 | `unfinishedRunNote.ts` | "the note that this run is about to send data could not be saved to ... The run goes on. If it is killed before it ends, there may be no file saying that data may have gone out." | The note could not be written | Fix what blocked the write | Nothing, unless this run is killed | terminal | keep (close call): the run's exit code is what is left if it is killed |
| L123 | `unfinishedRunNote.ts` | "this run's note at ... could not be removed ... Delete it: ..." | The note could not be removed once the run's record was saved | Delete the file | The next run reports a record that was not saved | terminal | keep: the text names the step |
| L124 | `protocol.ts:1113` | `ID_HELD_NOTICE`: "The coordination server still holds a connection for this side of the exchange, probably from a run that was cut off. Trying again for up to 2 minutes. If another run of this exchange is going, or your partner set the same connection.role, stop this run and fix that first." | A WebRTC run's first registration was refused because the server holds this side's id | Nothing after an outage; otherwise stop this run, and stop the other run or correct `connection.role` | The run ends with exit 64 after 2 minutes where the id stays held | both (`coordinationIdHeld`) | keep: the wait can be the sign of a second run or of a wrong role, which only the operator can correct |
| L125 | `connection-settings/environmentProxy.ts` | "HTTP and WebSocket connections go through the proxy ..., which HTTPS_PROXY names. If a host must be reached directly, list it in NO_PROXY." | The first connection through the proxy the environment names | List a host in `NO_PROXY`, if one must be reached directly | Nothing | both (`networkProxy`) | information: the machine's own setting is in use, and a connection it breaks names it |
| L126 | `connection-settings/environmentProxy.ts` | "HTTPS_PROXY does not hold the address of a proxy, so it is not used. Set it to an address such as http://proxy.example:8080, or unset it." | The first connection the variable would have covered | Correct or unset the variable | The run connects without a proxy, which fails where the network allows none | both (`networkProxyUnusable`) | keep: a setting the operator made is not in effect |
| L127 | `config/unusedSettings.ts` | "<setting> is not used ...", for a `server.provision` block "... does nothing with mode: create ...", or for `payload.send` "... lists a column ...", and what to do | [A setting a run does not use](../spec/EXCHANGE_FILE.md#settings-a-run-does-not-use), other than L64, L87 and L89 | Remove or correct the setting | The run goes on without it | terminal; `alcove check` | keep: the operator may be relying on a setting that does nothing |
| L128 | `optionDefinitions.ts`, `warnUnusedConnectionFlags` | "--server-... is not used: the exchange runs over a shared folder, which has no server to sign in to. Leave the flag out.", and "--ignore-files-older-than is not used: the run does not keep exchange files, so it ignores none by age. Leave the flag out, or add --retain-files." | A server sign-in flag or `--server-port` given for a shared folder; `--ignore-files-older-than` without retain mode | Leave it out, or add `--retain-files` | Nothing; the flag does nothing | terminal | keep: the operator may have meant an SFTP server, or a run that keeps its files |
| L129 | `commands/invite.ts`, `createModeNotice` | "Alcove no longer makes a new server for an invitation, so `mode: create` in ... has no effect: this configuration uses the server in connection.server. To take the setting out of the file, run: alcove config set ... --unset connection.server.provision" | An offline invitation from a configuration whose `connection.server.provision` states `mode: create` | Remove the block with the command | The invitation names the server in `connection.server`, and nothing calls the block's endpoint | terminal | keep: the operator may expect a new server, and the partner is sent the address in the file |

## The console's relayed-warning frame (row E5a)

### What the console shows around a relayed line

- **Where**: `RunWarningsAlert` (`apps/web/src/exchange/RunSurface.tsx`), rendered in the run view on the console and in the hosted app's run views.
  One frame takes every warning the run reports: the CLI's relayed fd-3 warnings (E5a), the console's job-start shared-folder notice (E5b), its other notices and the relay's own degradations (E5c, the `relay...` sources of `RELAY_WARNING_SOURCES` in `apps/console/src/jobs/cliDriver.ts`), and, in the hosted app, the in-browser run's warnings (E5d).
- **Colour and title**: a `warn` Alert with the triangle icon, titled "The exchange reported a warning", or "The exchange reported warnings" for more than one.
- **Lines**: each message a paragraph of its own, line breaks kept, escaped once and fitted to 4,096 characters (`WARNING_MESSAGE_MAX_DISPLAY_LENGTH`).
  The text is the CLI's own, except two sources the console server rebuilds: `partnerCertificatePinned` and `payloadReceiveTaken` (`relayedForConsole` in `apps/console/src/jobs/consoleRelayRewrite.ts`).
- **Region**: the Alert takes `role="presentation"`; a polite region beside it announces only the count, "The exchange reported N warnings".
- **Persistence**: not dismissible; it stays through completion and failure.

### Against the test

- **The colour failed for information rows, and is fixed.** The frame painted every line `warn`, whatever its source.
  8 of the 23 relayed rows became information (L1, L3, L5, L6, L8, L10, L14 and L30), and each now shows in the information notice instead ([The split, as applied](#the-split-as-applied)).
  The warning frame passes the test while every line in it is a kept row.
- **The title passes as a heading for kept rows only.** It names no condition or step, which the lines state; it adds nothing for an information line.
  It also says "the exchange" reported a notice the console composed before the exchange started (`relayRendezvousPreflight`) or a degradation of the relay itself.
- **Persistence and the count announcement pass**: a kept row such as a persistence loss (L15 to L17), whose step is not to re-run, has to stay visible after completion, and the count changes with each arrival, so every arrival is announced once.
- **CLI wording in a console**: a relayed line keeps the CLI's terminal wording, so a remedy can name a flag or file the console operator does not use.
  Among the relayed rows, L8 names the configuration's metadata block where the console offers the columns step, and L17 points at "the error logged beside this notice", a terminal line the console does not show.
  Rewording a relayed line is a CLI change; changing how the console shows it is not.

### Two other console frames around CLI text

Neither is row E5a:

- **The terms update notice** (`console/TermsUpdateOffer.tsx:90`, row C16 of [warning-inventory.md](warning-inventory.md)): a `warn` Alert, `role="presentation"`, reading "The command line warned while making the update." and then every line `alcove terms update` wrote on stderr at `--log-level=warn`.
  The rows it can show, L60, L65, L112 and L113, are all kept, so the frame passes for them; it would fail for any line a later stage demotes, since it paints all of them `warn`.
- **The verify view** (`console/consoleVerifyModel.ts:170`): "The report from alcove record verify follows. It also noted:" and then `alcove record verify`'s stderr, inside the verdict's own Alert: success, error, or the warning of an incomplete verdict (the web's C14).
  It shows L76, L77 and L78, all kept, at the verdict's status, so it adds no warning of its own.

### The split, as applied

- The frame is split by `source`: the relayed sources whose rows stay warnings keep the `warn` frame, and the nine sources whose rows are information (`termsExchange`, `partnerCertificatePinned`, `resolvedCardinality`, `pairTableAdvisory`, `undeclaredColumns`, `writeWithoutRenaming`, `invitationRelayEnrollment`, `networkProxy` and `slowerMatching`, rows L1, L3, L5, L6, L8, L10, L14, L125 and L30) show in an `info` notice of their own beside it (`RunWarningsAlert`, `packages/console-job-api/src/relayedNoticeSources.ts`).
  The `source` set is closed and none of it is partner-derived, so the split needs no parsing of `message`.
- No copy is added: the information notice has no title, so it is shorter than the warning frame's, which keeps its title, and its lines do not count toward the warnings the polite region announces.
- The relay's degradations and the console's own notices are web rows (E5b and E5c) and keep the dispositions ruled there.
