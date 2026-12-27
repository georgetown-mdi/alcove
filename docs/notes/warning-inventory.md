---
title: "Warning Inventory"
---

# Warning inventory: every site that renders the warning status

_Status: open.
The test is the `warn` row of [STATUS_COLOURS.md](../STATUS_COLOURS.md) (The statuses), read with the owner's two rules of 2026-12-01 ([The test this pass applies](#the-test-this-pass-applies)).
Ruled on 2026-12-01: the default flows are measured before any notice changes, a stricter pass over this table precedes the owner's ruling on it, and the CLI's own warnings, with the relayed row E5a, are weighed by the same test after the web side.
Ruled on 2026-12-03: the result-size rows R14 and R20.
Ruled on 2026-12-04: every other row as proposed, with the alternatives and row fixes the rows below carry (C4a to C4f, C10, E5b, E12, K6, R11, R16, R19, R20).
Ruled on 2026-12-07: E3, and the two console verify rows C14 and C15.
Ruled on 2026-12-09: E4, E15 and E16.
The console rows shipped in #2969.
The shared exchange screens' rows, the components only they render, and C15 shipped in #3011, with E16 as information.
E15: a dead key closes the acceptor's launch (`acceptorLaunchBlockedReason`, `exchange/acceptorColumnsModel.ts`), so it stays a warning, shortened, as ruled on 2026-12-09.
E16: the browser build reads the file on "Accept and continue", which moves on to the columns step, so E19 shows on the intake step only when a refusal holds it there (`file-accepted` and `unnameable-columns-refused`, `exchange/acceptorScreenModel.ts`); merged, the notice would leave the browser's normal path, so E16 stays information, as ruled on 2026-12-09.
K3, the last components row to change, and the 2026-12-09 rulings on E4 and E15 shipped in #3035; K4, K7 and K10 stay warnings, as ruled.
Ruled on 2026-12-13: the sentence beside E15's disabled Start button keeps the notice's remedy and states the count of keys, as E15's row gives.
The recurring rows shipped in #3036, R14 earlier in #2958, except R9's pair-import variant, held for an owner call.
The CLI's own warnings, and the console's display of the lines it relays, are in [cli-warning-inventory.md](cli-warning-inventory.md).
See [docs/notes/README.md](README.md)._

This note lists every site in `apps/web/src`, tests excluded, that renders the `warn` status, and proposes what each becomes under the warning test.
Line numbers are as of staging `5bc628eac` and move with any edit above them.

## How the sites were found

- The colour lint rule holds every Alert and Badge `color` and every `c` to the names in `STATUS_COLOURS` (`apps/web/src/styles/statusColours.ts`), so a search for the string `"warn"` finds every literal site and every value declared in data.
- A status chosen at run time is typed `StatusColour` or narrowed to `"warn" | ...`; each `color={...}` and `c={...}` with a non-literal value was traced to where its value is chosen (`TONE_COLOR`, `STATUS_BADGES`, `keyVerdictBadge`, `reviewBlock`, `importFailureAlert`, the readiness and standing-condition colours).
- The wrappers that pass a colour to an Alert: `MountStateNotice` (`console/mountListing.tsx`) takes only `info` or `error`, so it renders no warning; `RunWarningsAlert`, `NoticesAlert`, `EditedTermsNotice`, `SftpCredentialWarnings`, `SharedFolderExposureNotice` and `LimitedReachAlert` each fix `warn`.
- Two CSS classes paint the `--app-warn` token directly: `valAttention` (the Cleaning value on the exchange's Customize list) and `savedRowMiss` (the repeated-miss line on a recurring exchange's row).
- Where one Alert lists messages from several sources whose dispositions differ, each source has its own row under the same site.
- Not a status: the `IconAlertTriangle` on three `error` Alerts.
- Not a row here: the console's partner-certificate refusal (`console/partnerCertificateRefusal.ts`), which the receipt-signing work rewords.

## Reading the table

- **Builds; default**: the build that can show the site, and whether the standard invitation flow with the sample files and default settings shows it.
  The default half is measured: the four flows were driven in Chromium at staging `5fdc348eb` ([The default flows, measured](#the-default-flows-measured) gives how, and what was left unmeasured), and a row no measured flow rendered reads "no".
- **Region**: what a screen reader hears when the notice appears.
  `status` is the polite live region every non-error Alert takes by default, `alert` an assertive one, `note` and `presentation` no live region of their own, `own region` a separate polite region announcing the title, `live div` an `aria-live` container around the text, and `none` a Badge, Text or class with no region.
- **Disposition**, ruled on 2026-12-04 unless a row names another ruling, and marked **shipped** with its pull request once it lands:
  - **keep**: stays a warning, with the reason it passes the test; **held** marks a row the acceptance criteria keep whatever the test says ([Summary](#summary-of-the-dispositions)).
  - **information**: becomes `info`, or plain text beside its control, with its text unchanged.
  - **shorten**: the shortened text, and the status it takes.
  - **merge**: removed, its content stated by the named row.
  - **cut**: removed, with nothing in its place.
  - **ruled**: the owner's disposition, with its date.
- No proposed disposition adds copy: E22's link variant gets a title and body that together are shorter than the pair they replace, and each shortened text replaces the text before it.

## The test this pass applies

- **The warning test**: a notice the operator can act on now, where not acting changes what is disclosed, what is kept, or whether the run succeeds ([STATUS_COLOURS.md](../STATUS_COLOURS.md)).
- **A choice just made is information**: a notice about a choice the operator just made states a consequence they chose, so it is information, not a warning.
  Where the choice leaves a run that is refused or fails whatever the partner does, the notice is kept: it states a problem the operator did not choose, and each such row is a close call.
- **Text not needed to move forward is cut or shortened**, not only recoloured: a row keeps only the sentence that names the condition and the one that names the action.

## Summary of the dispositions

| Disposition | console | exchange | components | recurring | Total |
| --- | --- | --- | --- | --- | --- |
| keep | 13 | 7 | 3 | 20 | 43 |
| shorten, stays a warning | 0 | 2 | 0 | 1 | 3 |
| information | 3 | 15 | 6 | 7 | 31 |
| shorten, becomes information | 6 | 1 | 3 | 0 | 10 |
| merge | 0 | 2 | 0 | 0 | 2 |
| cut | 1 | 0 | 0 | 0 | 1 |
| removed, ruled 2026-12-03 | 0 | 0 | 0 | 1 | 1 |
| Total | 23 | 27 | 12 | 29 | 91 |

- Five rows are held as warnings by the acceptance criteria and counted under keep: C7 (checking the SFTP host-key fingerprint against an independent source, on a quick exchange, which has no shared secret), and C3, C9, C13b and C13c (a credential file inside a folder the partner syncs).
- After the rulings, 46 rows render a warning: the 43 kept and the 3 shortened that stay warnings; E22's browser-partner variant stays a warning too.
- The 2026-12-04 ruling split E12 and R16 into two rows each, so the total rose from 85 to 87; the 2026-12-07 ruling added C14 and C15, for 89; C16 and K12, found unlisted on 2026-12-12, make 91.
- The 2026-12-09 ruling moved E15 from shorten, becomes information, to shorten, stays a warning, and E16 from merge to information.
- On the measured default flows, E22 becomes information and E5c stays a warning; the statement E5c made on the measured accept flow was false ([What each flow rendered](#what-each-flow-rendered)), so its trigger is fixed, not its wording.
- The console alone shows the `console` rows, E1 to E5c, and E18; the hosted build alone shows the `recurring` rows and E5d; both show the rest.

### Close calls for the owner's ruling

Ruled on 2026-12-04 as proposed, except 3 (C10 becomes a dimmed information line), 7 (E5b is kept), 8 (E12 is split), 12 (R11 becomes information), 13 (R19 is kept) and 14 (R16 is split); the rows give each.

1. C5, C8, E17, K4, R12a and R15: each follows a choice the operator just made but leaves a run that is refused or fails, so each is kept; information is the alternative.
2. C4d, relay enrollment: kept, since the owner variant asks for a step before every run; the self-enroll variant is conditional ("if not yet enrolled"), and information for it is the alternative.
3. C10, ws:// on accept: merged into C12, which states it where the server is set; here it is read-only, and information is the alternative.
4. C11 and E2: a choice that fails the run only with a partner elsewhere (C11) or a partner who also sets deduplicate (E2), so information; keep is the alternative.
5. C13a, first-contact pin: cut, since the card's pin line states the same and an out-of-band fingerprint adds no protection; information is the alternative.
6. E1 and E7, single-pass: information with the words unchanged, which drops the pinned `role="alert"`; keep is the alternative.
7. E5b, job-start shared-folder warning: merged into C3, where the transport is chosen; [CONSOLE.md](../CONSOLE.md#the-input-folder) states the console warns at both points, and the single-mount layout was not measured.
8. E12, signed guidance lines: kept, since they say a receipt is not tied to the pinned party; information is the alternative.
9. E22, local address: the link variant shows on every console invitation, so it is shortened to information; the browser-partner variant, where the partner cannot accept at all, stays a warning.
10. K6 and K7, one-field keys in the terms panel: K7 is kept for the acceptor, who decides on this screen, though for the inviter it restates their own choice; K6 is shortened to a mark.
11. K10, empty value: kept, since empty values match each other and so change what is disclosed; information is the alternative.
12. R10 and R11, import questions: R10 is information, since nothing is imported until the operator answers; R11 is kept, since a second live copy falls behind.
13. R19, unchanged input: information, since the next run links the same period again and discloses nothing new; keep is the alternative.
14. R16, folder not set on the detail page: information, since nothing changed and runs keep the folder they had; keep, as for R5 and R17, is the alternative.

### The named rows

- E1: information - the operator just chose single-pass, and the terms preview below states the same statement whenever it shows.
- E7: information - the inviter just chose single-pass; the body is the consent statement the partner reads again on the terms panel in the same words (`psi/linkageStrategyChoice.ts`), so only its status and pinned role change.
- E6: information - the inviter just ticked a one-field key, and the line is one sentence beside it; the acceptor reads K7.
- K5: information - the same line about the same choice as E6, in the expert key editor.
- C12: shorten, becomes information - the operator just set the ws:// address. Ruled on 2026-12-07: the sentence advising wss:// stays, as the one place the console names the remedy.
- C11: shorten, becomes information - the operator just set a server on this computer or network, which suits a test with a partner on the same machine, and the title already names the risk.
- R13: keep - not the operator's choice: a scheduled run already stopped on the partner's changed terms, and runs stay held until they apply or decline.
- C13a: cut - the card's pin line already states that nothing is pinned and the first exchange pins the partner's certificate (`partnerPinStatement`, `psi/receiptsModel.ts`), and the advised out-of-band fingerprint is no more trustworthy than the invitation ([SECURITY_DESIGN.md](../SECURITY_DESIGN.md#invitation-contents-and-confidentiality)).

## The inventory

### console

| # | Site | Text | Trigger | Operator can | If nothing | Builds; default | Region | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | `console/ExchangeFilesCard.tsx:229` | "Only safe on some shared folders" | Ticks write without renaming | Untick it | Partner may read a partial file | console; no | status | shorten, becomes information (a choice just made): "Use this only if the shared folder never passes a file to your partner while it is still being written. Alcove cannot check this."; shipped in #2969 |
| C2 | `console/RunDiagnosticsCard.tsx:129` | "Before you clear them" | Ticks clear leftover files | Confirm no session uses the folder | Run held until confirmed | console; no | status | shorten, becomes information (a choice just made; the checkbox below holds the run): "This deletes the hellos, locks, acknowledgements, and messages earlier runs left in this folder, and nothing else. Clearing them while an exchange runs here stops that exchange."; shipped in #2969 |
| C3 | `console/SharedFolderExposureNotice.tsx:35` | "The shared folder holds your own files" | Shared folder is the working folder | Mount it separately, restart | Partner's sync gets input, key, results | console; no | note | keep (held: credential in a synced folder) |
| C4a | none | `TRANSPORT_UNAVAILABLE_NOTICE` | Opened shared-folder config, no folder mounted | Nothing here | The run uses the folders the file names | console; no | presentation | removed: the console runs an opened shared-folder file in place over the folders it names, so no mount of its own is needed |
| C4b | `console/MountedConfigurationCard.tsx:87` | `carriedThroughNotice` | Opened config has settings with no control | Nothing here | Settings kept unchanged | console; no | presentation | shorten, becomes information: "Kept unchanged, with no control here: <fields>.", in the information part of the split alert; shipped in #2969 |
| C4c | `console/mountedConfiguration.ts:1040` | `credentialWarningNotice` | Opened SFTP config names a credential file inside the working folder | Move the file to the secrets folder and name it there | The run uses it; the file sits beside each run's files | console; no | presentation | keep: warn and guide, the run still uses it |
| C4g | `console/mountedConfiguration.ts:1063` | `inlineCredentialNotice` | Opened SFTP config writes a credential inline | Put it in a file in the secrets folder and name that file | The run uses it; the value sits in the working folder | console; no | presentation | keep: warn and guide, the run still uses it |
| C4i | `console/mountedConfiguration.ts:1262` | `unusedAuthenticationNotice` | Opened config states `authentication.shared_secret` or `expires` | Remove the lines from alcove.yaml | The run uses the key file; the stated secret stays readable in alcove.yaml | console; no | presentation | keep: warn and guide, the run ignores the lines |
| C4h | `console/mountedConfiguration.ts:1091` | `consoleOwnedCredentialNotice` | Opened SFTP config's credential names a file the console wrote | Name the file holding the SFTP credential in alcove.yaml | The run sends that file's contents to the server | console; no | presentation | keep: warn and guide, the run still uses it |
| C4d | `console/MountedConfigurationCard.tsx:87` | `RELAY_ENROLLMENT_NOTICE` (self-enroll) and `RELAY_OWNER_ENROLLMENT_NOTICE` (owner) | Opened config names a relay registrar (self-enroll) or carries a minted relay credential (owner) | Enroll, or have the owner register | Relay refuses the connection | console; no | presentation | keep (close call): the relay refuses the run until the key is registered; renders in the warning part of the split alert, shipped in #2969 |
| C4e | `console/MountedConfigurationCard.tsx:87` | `termsNotAppliedNotice` | Input cannot supply stated settings | Run with the CLI instead | Steps keep what the columns support | console; no | presentation | shorten, becomes information: "Your input file cannot supply what this configuration states under <fields>, so the steps below use what your columns support.", in the information part of the split alert; shipped in #2969 |
| C4f | `console/MountedConfigurationCard.tsx:87` | `columnsNotCoveredNotice` | Input has columns the config omits | Change use on the next step | Those columns are not sent | console; no | presentation | information, in the information part of the split alert; shipped in #2969 |
| C5 | `console/MountedConfigurationCard.tsx:125` | "Your partner holds the terms you opened" | Edits an opened config's terms | Undo, or `alcove terms update` | Partner refuses the differing terms | console; no | own region | keep (close call): the partner refuses the run until both hold the same terms |
| C6 | `console/MountedConfigurationCard.tsx:252` | `keyFileNotice` (absent, unreadable, newer) | Opened config's `.alcove.key` unusable | Restore it or make a new invitation | Run refused | console; no | presentation | keep: the run is refused |
| C7 | `console/SftpAuthoringForm.tsx:856` | "This host key is the only thing protecting your records" | Quick-exchange SFTP fingerprint step | Check fingerprint elsewhere | Unverified server sees the records | console; no | status | keep (held: host-key check, quick exchange has no secret) |
| C8 | none | Badge "Needs retain mode" | Split directories with retain mode off | Turn retain mode on | Run refused | console; no | none | keep (close call): the run is refused; the badge is gone, since separate folders turn retain mode on |
| C9 | `console/SftpCredentialWarnings.tsx:44` | "Credential file location" | Credential file inside the working folder | Mount a read-only secrets folder | Credential sits in a syncable folder | console; no | own region | keep (held: credential in a synced folder) |
| C10 | `console/AcceptorSignalingServerNotice.tsx:57` | ws:// is not encrypted | Accepting after setting a ws:// server | Nothing here (read-only) | Network sees ids and addresses | console; no | status | information, as a dimmed line with its words unchanged: C12 is on the inviter's path, which the acceptor does not see; shipped in #2969 |
| C11 | `console/SignalingServerCard.tsx:390` | "Your partner may not reach this server" | Server on this computer or network | Set a reachable server | Partner elsewhere cannot connect | console; no | status | shorten, becomes information (close call; a choice just made), title unchanged: "A partner elsewhere cannot reach a server on this computer." ("on your local network" for a network address); shipped in #2969 |
| C12 | `console/SignalingServerCard.tsx:400` | `SIGNALING_UNENCRYPTED_WARNING` (server text) | Sets a ws:// server | Use wss:// | Network sees ids and addresses | console; no | status | shorten, becomes information (a choice just made): "ws:// is not encrypted, so anyone on the network between here and the server can read the rendezvous ids and both parties' addresses. Use wss:// unless the server runs on this machine.", the remedy kept as ruled on 2026-12-07; shipped in #2969 |
| C13a | `console/ReceiptsCard.tsx:555` | `FIRST_CONTACT_PIN_ADVISORY` | Certificate mode, no partner pin | Enter partner's fingerprint | Receipt attests to the invitation's sender | console; no | status | cut (close call): the card's pin line states the same; shipped in #2969 |
| C13b | `console/ReceiptsCard.tsx:555` | `IDENTITY_SHARED_MOUNT_*_ADVISORY` | Certificate mode, no separate shared mount; on an SFTP or WebRTC exchange, only where a shared folder was mounted | Mount the shared folder separately | Signing key readable by the partner | console; no | status | keep (held: credential in a synced folder) |
| C13c | `console/ReceiptsCard.tsx:555` | `IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT` | Picked identity location, no separate shared mount, old key left; on an SFTP or WebRTC exchange, only where a shared folder was mounted | Move or remove the old key | Shared-folder run refused | console; no | status | keep (held: credential in a synced folder) |
| C14 | `console/consoleVerifyModel.ts:114` | "Some checks could not run" | `alcove record verify` gives an incomplete verdict | Supply the files the report names, verify again | Record stays partly unchecked | console; no | status | ruled 2026-12-07: keep |
| C15 | `console/consoleVerifyModel.ts:155` | "Another check is running" | Verify while another check runs | Wait, then verify again | Nothing is checked yet | console; no | status | ruled 2026-12-07: information; shipped in #3011 |
| C16 | `console/TermsUpdateOffer.tsx:90` | "The command line warned while making the update." and then the lines `alcove terms update` wrote on stderr | A made terms update, where `alcove terms update` wrote a line at the warn level | Act on what the line names: check the columns it rewrote, restrict the key file, or send the printed update when the file was not saved | The columns sent differ from the list the operator wrote, the key file stays readable by other users, or the partner gets no file | console; no | presentation | keep: every line it can show (L60, L65, L112 and L113 of [cli-warning-inventory.md](cli-warning-inventory.md)) is a kept warning, and the command runs at the warn level, so a line the CLI logs at information never reaches it |

### exchange

| # | Site | Text | Trigger | Operator can | If nothing | Builds; default | Region | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E1 | `exchange/DirectConfirmSection.tsx:265` | `SINGLE_PASS_DISCLOSURE_TITLE` | Quick exchange set to single-pass | Choose cascade | One party sees weaker-key matches | console; no | alert | information (close call): a choice just made; shipped in #2969 |
| E2 | `exchange/DirectConfirmSection.tsx:289` | "If your partner sets this too, the exchange stops" | Quick exchange deduplicate ticked | Untick or agree with partner | Run stops if both set it | console; no | alert | information (close call): a choice just made, failing only if the partner sets it too; shipped in #2969 |
| E3 | `exchange/DirectConfirmSection.tsx:314` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | console; no | status | ruled 2026-12-07: information, its own notice on the confirm step with `role="note"` and E4's icon, without the sentence about names the linkage terms or a metadata block declare, which this path has none of; shipped in #3011 |
| E4 | `exchange/DirectExchangeScreen.tsx:372` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | console; no | note | information; shipped in #2969. Ruled on 2026-12-09: `directFileSanitizedNotice` passes `declaredNames: false`, leaving out the sentence about names the linkage terms or a metadata block declare, which this path has none of, as E3; shipped in #3035 |
| E5a | `exchange/RunSurface.tsx:1090` | CLI `[WARN]` lines, relayed (`jobs/cliDriver.ts`); wording is a CLI change | CLI reports a warning | Varies by line | Varies by line | console; depends on the run | own region | keep for the lines the CLI logs as warnings; the lines it logs at information level (the sources `termsExchange`, `partnerCertificatePinned`, `resolvedCardinality`, `pairTableAdvisory`, `undeclaredColumns`, `writeWithoutRenaming` and `invitationRelayEnrollment`) show in an information box beside the frame, as [cli-warning-inventory.md](cli-warning-inventory.md) states |
| E5b | `exchange/RunSurface.tsx:1090` | Job-start shared-folder exposure (`jobs/jobRendezvous.ts`) | Shared folder holds the working folder or the input folder | Mount it separately, restart | Partner's sync gets input, key, results | console; no | own region | keep: it also fires where the shared folder holds only the input folder, where C3 does not show, so a merge into C3 would lose that disclosure warning |
| E5c | `exchange/RunSurface.tsx:1090` | Other console notices (`jobs/jobRendezvous.ts`, `serverJobExchangeDriver.ts`) | Folder missing, unwritable, leftovers; skipped event | Fix the folder; reload | Run cannot start, or event lost | console; yes (accept) | own region | keep: the run cannot start, or an event is lost; the default-flow instance is a false statement, fixed in its trigger; trigger fixed, shipped in #2969: the one partner hello the entry guard starts on is no longer listed as a leftover |
| E5d | `exchange/RunSurface.tsx:1090` | In-browser run warnings | Browser exchange reports a warning | Varies | Varies | hosted; depends on the run | own region | keep: each line reports a problem with the run under way |
| E6 | `exchange/KeysTab.tsx:382` | `ONE_FIELD_KEY_COPY.keyLine` | Inviter picks a one-field key | Choose another key | Partner can guess values in the file | both; no | none | information: a choice just made; shipped in #3011, as dimmed text |
| E7 | `exchange/KeysTab.tsx:478` | `SINGLE_PASS_DISCLOSURE_TITLE` | Inviter picks single-pass | Choose cascade | One party sees weaker-key matches | both; no | alert | information (close call): a choice just made, words unchanged; shipped in #3011 |
| E8 | `exchange/AcceptorCleaningStep.tsx:138` | "A linkage key's rule drops every record" | Partner's rule empties a key | Ask partner for a new invitation | That key adds no matches | both; no | note | merge into E15; shipped in #3011, and the acceptor's Customize Cleaning value counts no dead key, since the tab states none |
| E9 | `exchange/VerifyReceiptScreen.tsx:159` | "Supply both the input and the result..." | One of the two files supplied | Supply both or neither | Verification held back | both; no | alert | information: a choice just made, and only the verification waits; shipped in #3011, as dimmed text, announced once through a polite status region |
| E10 | `exchange/VerifyReceiptScreen.tsx:761` | Verdict "Incomplete" (`TONE_COLOR`) | Some checks could not run | Supply the kept files | Record stays partly unchecked | both; no | status | information: a verification, not a run, and its copy says "not a failure"; shipped in #3011 |
| E11 | `exchange/VerifyReceiptScreen.tsx:797` | "Signed receipt incomplete" (`TONE_COLOR`) | Some signed checks could not run | Enter a pin or own certificate, or verify where ML-DSA-87 is checked | Receipt stays short of verified | both; no | status | information: as E10; shipped in #3011 |
| E12a | `exchange/VerifyReceiptScreen.tsx:818` | Signed guidance lines, unanchored | Pin or certificate unanchored | Enter or correct the pin | Receipt not tied to a party | both; no | none | information: the two lines repeat E11; shipped in #3011, as dimmed text |
| E12b | `exchange/VerifyReceiptScreen.tsx:818` | Signed guidance lines, unmatched | Pin or certificate unmatched | Enter or correct the pin | Receipt not tied to a party | both; no | none | keep: each of the three lines is a finding that the receipt is not tied to the pinned party; the split from E12a shipped in #3011 |
| E13 | `exchange/VerifyReceiptScreen.tsx:1012` | Row status "Not opened", "Not checked" | A check row could not run | Supply the kept files | That row stays unchecked | both; no | none | information; shipped in #3011 |
| E14 | `exchange/AcceptorColumnsStep.tsx:354` | Partial key coverage verdict | Columns miss some agreed keys | Map more columns | Run refused | both; no | presentation | shorten, stays a warning (the run is refused), delimiter remedy unchanged: "This exchange will not run until your columns cover every agreed key. Map more columns below, or agree new terms with your partner."; shipped in #3011 |
| E15 | `exchange/AcceptorColumnsStep.tsx:409` | "A linkage key's rule drops every record" | Partner's rule empties a key | Ask partner for a new invitation | Run refused | both; no | note | ruled 2026-12-09: shorten, stays a warning, since a dead key closes the launch (`acceptorLaunchBlockedReason`): "This key's cleaning rule drops every record, so the exchange cannot start. Ask your partner for a corrected invitation."; shipped in #3035. Ruled 2026-12-13, the sentence beside the disabled Start button: "Ask your partner for a corrected invitation before you can start: a linkage key's rule drops every record", or for N keys "... N linkage keys have a rule that drops every record." |
| E16 | `exchange/AcceptorColumnsStep.tsx:580` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | both; no | note | ruled 2026-12-09: information, not merged into E19, since in the browser build E19 shows only while a refusal holds the intake step; shipped in #3011, its text unchanged |
| E17 | `exchange/AcceptorScreen.tsx:1510` | `ALLOWED_RELAYS_CHANGED_SINCE_CONTINUE` | Relays edited after Continue | Press Continue | Exchange does not start | both; no | status | keep (close call): the exchange did not start |
| E18 | `exchange/AcceptorScreen.tsx:1527` | `acceptUnsupported` (runtime `reviewBlock`) | Console cannot run the invitation's endpoint | Accept with the CLI, or ask partner | Cannot accept here | console; no | status | keep: a refusal, out of scope |
| E19 | `exchange/AcceptorScreen.tsx:1837` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | both; no | note | information; shipped in #3011 |
| E20 | `exchange/ReviewCreateSection.tsx:712` | `inertCoalesceNotice` | Default step placed where it never applies | Move or remove the step | Step does nothing | both; no | note | merge into K8; shipped in #3011 |
| E21 | `exchange/YourFileSection.tsx:260` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | both; no | status | information; shipped in #3011 |
| E22 | `exchange/InviterExchangeSection.tsx:524` | "This invitation only works on ..." | Link on a local address | Send as text, or use a reachable site | Partner cannot accept | both; yes on the console (invite) | status | shorten, becomes information (close call), for the link variant: title "Send your partner the invitation as text", body "The link opens only on this device." ("on your local network" for a network address); the browser-partner variant stays a warning; shipped in #3011 |
| E23 | `exchange/Ledger.tsx:92` | Cleaning value "N fields failing" (`valAttention`) | A field cleans to no value | Open Cleaning and fix it | Fewer matches | both; no | none | information: fewer matches, nothing disclosed or refused; shipped in #3011, `valAttention` painted with the `info` token |

### components

| # | Site | Text | Trigger | Operator can | If nothing | Builds; default | Region | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K1 | `components/CleaningSettingsEditor.tsx:145` | "... drops "x", so it never matches. Remove it." | Last-name rule entry cleaned away | Remove the entry | Entry has no effect | both; no | live div | information: a choice just made, beside its control; shipped in #3011, as dimmed text |
| K2 | `components/CleaningSettingsEditor.tsx:150` | "Add at least one ..., or this rule drops nothing." | Last-name rule half filled | Fill the other list | Rule has no effect | both; no | live div | information: a choice just made, beside its control; shipped in #3011, as dimmed text |
| K3 | `components/AppShellStatus.tsx:149` | "You are offline" | Browser reports no network | Reconnect | A run cannot connect | both; no | own region | shorten, becomes information (a run started offline reports its own failure), title unchanged: "Running an exchange needs a connection."; shipped in #3035 |
| K4 | `components/ExpertKeyEditor.tsx:92` | Badge "cleaning drops every value" | Key's cleaning empties every value | Fix the transform | Generate stays closed | both; no | none | keep (close call): Generate stays closed until the key is fixed |
| K5 | `components/ExpertKeyEditor.tsx:414` | `ONE_FIELD_KEY_COPY.keyLine` | Expert key uses one field | Add another field | Partner can guess values in the file | both; no | none | information: a choice just made; shipped in #3011, as dimmed text |
| K6 | `components/InvitationTerms.tsx:380` | `ONE_FIELD_KEY_COPY.keyLine` per key | Terms hold a one-field key | Decline, or change keys | Partner can guess values in the file | both; no | none | shorten, becomes information (close call; K7 states the consequence once), in strings of its own, since `keyLine` is shared with E6, K5 and the CLI: "Uses one field." and, for a key that may use one field, "May use one field."; shipped in #3011, as dimmed text (`ONE_FIELD_KEY_MARK`) |
| K7 | `components/InvitationTerms.tsx:1317` | `ONE_FIELD_KEY_COPY.termsLine` | Terms hold a one-field key | Decline, or change keys | Partner can guess values in the file | both; no | none | keep (close call): the acceptor decides on this screen whether to accept the disclosure |
| K8 | `components/StepListEditor.tsx:300` | `INERT_COALESCE_ADVICE` | Default step placed where it never applies | Move or remove the step | Step does nothing | both; no | note | shorten, becomes information (a choice just made), the no-text-default variant unchanged: "This default is never used: no step before it can leave a value empty. Move it after a step that can, or remove it."; shipped in #3011 |
| K9 | `components/TermsImportExport.tsx:222` | "Some cleaning steps were not loaded" | Pasted terms hold unloadable steps | Review the loaded terms | Terms run without those steps | both; no | note | information: a choice just made; shipped in #3011 |
| K10 | `components/StandardizationPreview.tsx:59` | Badge "empty value" | A value cleans to empty | Change the cleaning steps | Empty values can match each other | both; no | none | keep (close call): empty values match each other, which changes what is disclosed |
| K11 | `components/StandardizationPreview.tsx:86` | Constraint badges ("invalid SSN") | A value fails its type's constraint | Change the cleaning steps | Nothing; constraints do not change matching | both; no | none | information; shipped in #3011, its label "Constraint note" |
| K12 | `components/SigningIdentities.tsx:443` | `Made "<name>"`, with the offer to save the identity to a file | The operator makes a new identity | Save it to a file, or choose Done without saving | The identity stays in this browser and no file exists to use it in the command line app or another browser | both; no | status | information: a choice just made, and not saving discloses nothing and fails no run; the saved variant is a success |

### recurring

| # | Site | Text | Trigger | Operator can | If nothing | Builds; default | Region | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | `recurring/KeepRunningSection.tsx:90` | Readiness "Not ready" lines | Readiness check finds a gap | Complete the checklist | Next unattended run is missed | hosted; no | status | keep: the next unattended run is missed |
| R2 | `recurring/ManagedConfigurationSurface.tsx:99` | "Files Alcove reads when it runs" | Config names `@path` files | Nothing in the browser | Paths read where the run happens | hosted; no | status | information; shipped in #3036 |
| R3 | `recurring/ManagedRunSurface.tsx:254` | "This run's success was not saved" | Store write failed after a run | Download the results | Results lost on leaving | hosted; no | status | keep: the results are lost on leaving |
| R4 | `recurring/ManagedRunSections.tsx:131` | "Not written to your folder" | Result copy to the folder failed | Download the results | Results not in the folder | hosted; no | status | keep: the results are not kept in the folder |
| R5 | `recurring/ManagedRunSections.tsx:182` | "That folder was not set" | Folder grant failed on the run page | Choose again | Run cannot read input | hosted; no | status | keep: the run cannot read its input |
| R6 | `recurring/LocalDocumentFields.tsx:133` | "Check this separator" | Separator re-read short or unreadable | Pick the right separator | Run refused | hosted; no | status | keep: the run is refused |
| R7 | `recurring/SavedExchanges.tsx:376` | Repeated-miss line (`savedRowMiss`) | Windows missed repeatedly | Open the schedule, coordinate | Runs keep missing | hosted; no | none | keep: runs keep missing |
| R8 | `recurring/managedImportFailure.ts`, `importFailureAlert` | "Nothing was imported" (also `pairImportFailureAlert`) | Chosen exchange cannot take the import | Wait, then import again | Nothing changes | hosted; no | status | information; shipped in #3036 |
| R9 | `recurring/managedImportFailure.ts`, `importFailureAlert` | "That exchange is already here" (also `pairImportFailureAlert`) | Import matches a held exchange | Nothing | Nothing changes | hosted; no | status | information for a backup import; shipped in #3036. A pair import's refusal keeps its warning, held for an owner call: its reason asks the operator to stop a second schedule of the exchange, the remedy R12a keeps as a warning |
| R10 | `recurring/SavedExchanges.tsx:1026` | `STORED_COPY_IMPORT_TITLE` with choices | Import may duplicate a stored exchange | Pick a copy or cancel | Nothing imported | hosted; no | status | information (close call): a choice just made, and nothing is imported until it is answered; shipped in #3036 |
| R11 | `recurring/SavedExchanges.tsx:1057` | `LIVE_COPY_IMPORT_TITLE` with choices | Import may duplicate a live exchange | Pick a copy or dismiss | Nothing imported; dismissing keeps the saved copy | hosted; no | status | information (close call), as R10: the text starts "Nothing was imported", and only "Add as a new exchange", which R10 also offers, leaves a second copy; shipped in #3036 |
| R12a | `recurring/SavedExchanges.tsx:1088` | "Imported with its key file" | Pair import installed an exchange | Stop the CLI schedule | Copies diverge, runs fail | hosted; no | status | keep (close call): two schedules of one exchange make its runs fail |
| R12b | `recurring/SavedExchanges.tsx:1088` | "Choose this exchange's folder again" | Import lacks a folder grant | Open it, choose the folder | Unattended runs stop | hosted; no | status | keep: unattended runs stop |
| R13 | `recurring/ManagedTermsChange.tsx:83` | "Your partner's linkage terms changed" | Partner proposed new terms | Apply or decline | Runs held on old terms | hosted; no | status | keep: runs stay held until the operator applies or declines |
| R14 | `recurring/ManagedExchangeDetail.tsx:657` | Result could exceed browser storage (schedule editor) | Scheduled; projected result large | Grant a folder or change terms | Result not kept | hosted; no | status | ruled 2026-12-03: removed from Local settings; R20 is the one result-size warning; shipped in #2958 |
| R15 | `recurring/ManagedExchangeDetail.tsx:670` | `SECRET_EXPIRES_BETWEEN_RUNS_TITLE` | Interval longer than the secret's age limit | Shorten interval or lengthen limit | Secret expires, runs fail | hosted; no | status | keep (close call): the secret expires between runs, and runs fail |
| R16a | `recurring/ManagedExchangeDetail.tsx:912` | "That folder was not set" | Folder grant failed, no folder granted before | Choose again | Unattended runs cannot run | hosted; no | status | keep (close call), as R5: with no folder, runs with nobody present cannot run; the split from R16b shipped in #3036 |
| R16b | `recurring/ManagedExchangeDetail.tsx:912` | "That folder was not set" | Folder grant failed, a folder granted before | Choose again | Runs keep the old folder | hosted; no | status | information (close call): nothing changed, and runs keep the folder they had; shipped in #3036 |
| R17 | `recurring/ManagedExchangeDetail.tsx:918` | "That folder was not removed" | Stop-using failed | Try again | Runs keep writing there | hosted; no | status | keep: runs keep writing to a folder the operator meant to stop using |
| R18 | `recurring/ManagedExchangeDetail.tsx:991` | `REPEATED_MISS_TITLE` | Windows missed repeatedly | Coordinate with partner | Runs keep missing | hosted; no | status | keep: runs keep missing |
| R19 | `recurring/ManagedExchangeDetail.tsx:996` | `UNCHANGED_INPUT_TITLE` | Input older than the last run | Replace the input file | Same period linked again | hosted; no | status | keep (close call): the operator puts the period's file in place before the next window opens, or the unattended run links last period's file against the partner's new records |
| R20 | `recurring/ManagedExchangeDetail.tsx:994` | Result could exceed browser storage (Run schedule section) | Scheduled with a folder granted; projected result large | Nothing named | A run that cannot write to the folder may keep no result | hosted; no | status | ruled 2026-12-03 as the one result-size warning, in the Run schedule section, shown only when a folder is granted; ruled 2026-12-04: information, since its text names no action; shipped in #3036 |
| R21 | `recurring/ManagedExchangeDetail.tsx:1172` | "These results cannot be read" | Parked store unreadable | Clear what is kept | Scheduled results cannot park | hosted; no | status | keep: scheduled results cannot be kept |
| R22 | `recurring/ManagedExchangeDetail.tsx:1504` | Record missing, note unreadable | Unfiled-run note unreadable | Record it in own compliance files | Accounting short an entry | hosted; no | status | keep: a disclosure is missing from the accounting |
| R23 | `recurring/ManagedExchangeDetail.tsx:1521` | Record missing, note from newer app | Stale page | Reload | Accounting short an entry | hosted; no | status | keep: a disclosure is missing from the accounting |
| R24 | `recurring/ManagedExchangeDetail.tsx:1545` | Records missing, with File control | Runs' records unfiled | File them | Export misses those runs | hosted; no | status | keep: an exported accounting misses these runs |
| R25 | `recurring/ManagedExchangeDetail.tsx:1594` | "At least one run ... could not be recorded" | Store took no record or note | Record it in own compliance files | Disclosure goes unrecorded | hosted; no | status | shorten, stays a warning (the disclosure goes unrecorded): "A run of this exchange disclosed your columns, and this browser could not store its record, so the accounting below has no entry for it. Record the disclosure in your own compliance material. If this browser is low on storage, free space so the next run can store its record."; shipped in #3036 |
| R26 | `recurring/ManagedRunRecovery.tsx:164` | `COMPROMISE_RESPONSE_UNSAVED_TITLE` | Answer could not be saved | Answer again later | Question returns | hosted; no | status | keep: the answer is lost on leaving the page. Gone since: the answer turns the schedule off, and a failed write is an error alert |
| R27 | `recurring/ManagedRunRecovery.tsx:272` | Standing condition, acknowledge tier (runtime) | Storage or restored-copy failure stands | Acknowledge or re-invite | Runs keep failing | hosted; no | status | keep: runs keep failing |

## The default flows, measured

The four flows the owner used were driven to their result screens at staging `5fdc348eb`, and every warning element each rendered was recorded.

### What each flow rendered

| Flow | Build | Screen state | Row | Text as rendered |
| --- | --- | --- | --- | --- |
| Invite | hosted | none | - | - |
| Accept | hosted | none | - | - |
| Invite | console | Your invitation is ready, until the run starts, where it clears | E22 | Title "The link only works on this device", body "Send your partner the invitation as text instead of the link." |
| Accept | console | Exchange in progress, and on through Exchange complete | E5c | Title "The exchange reported warnings", listing "the shared folder `<path>` holds an earlier exchange's files, which an exchange refuses to start on. Turn on "Clear leftover exchange files" and re-run. Your own input and results are not what it refuses over." and "the shared folder holds `<id>-hello-48.json`" |

- Both runs completed with 41 matched records on each side.
- E22 renders on the console because the console is reached at a loopback address (`127.0.0.1`), the only address it is published on ([CONSOLE.md](../CONSOLE.md#running-the-container)).
  The hosted flow, served at a public `https` origin, does not render it.
- The file E5c names is the inviting party's own hello file for the same exchange, written when its run started at the mint.
  The accepting run then started and completed, so the notice's statement that an exchange refuses to start on the file did not hold in this run.
- No row was added: both elements are in the inventory, so the counts are unchanged.

### How it was measured

- **Detector**: a script installed before the app's own, scanning on every DOM mutation, so an element that shows and then clears is recorded with the screen it showed on.
  It reports any element whose inline style names a Mantine `warn` colour variable, which is how Mantine renders an Alert, Badge or `c` set to `warn` (literal, chosen at run time, or fixed by one of the six wrappers), any element carrying the `valAttention` or `savedRowMiss` class, and, as a cross-check, any element whose computed text colour is the resolved `--app-warn` token.
  Before the flows were read, the same run proved it on K3: taking the browser offline rendered "You are offline", which it reported, then reported cleared on reconnecting; an injected `valAttention` element and an injected element painted with `--app-warn` were reported too.
- **Hosted**: the production build (`npm run build -w apps/web`), served by the static-host harness (`apps/web/test/staticHost/`) at a public `https` origin, its signaling server routed to the standalone broker (`apps/web/test/utils/standaloneBroker.ts`).
  Both parties are tabs of one Chromium profile, as the lobby's sample link directs: the inviter takes "See how it works with example data", the acceptor opens the copied link and takes the sample partner file it offers, and the run is a real WebRTC exchange.
- **Console**: two built console servers (`npm run build:console` and `build:console-server`), each running the built CLI as its child (`JOB_CLI_BINARY`), started through `spawnConsoleServer` (`apps/web/test/integration/prodServer.ts`).
  Each is laid out as the first `docker run` line of [CONSOLE.md](../CONSOLE.md#running-the-container): a working folder and a separate shared folder, the two parties sharing one shared folder as a sync would.
  The default transport with a shared folder mounted is the shared folder.
  The inviter takes the lobby's sample link and chooses the inviter sample; the acceptor pastes the invitation text and chooses the partner sample, copied into its working folder from the inviter's.
- **Not mocked**: neither build's run or job API was stubbed.
  The browser suite's console tests do stub the job API at the fetch boundary (`apps/web/test/browser/consoleStates.ts`) and run no CLI child, so this measurement ran in the web integration project instead; it needed no host step.
- **Command**: a probe run as `npx vitest run --project integration <probe>` from `apps/web`, after the builds above and `npm run build -w apps/cli`.
  The committed check is `apps/web/test/integration/defaultFlowWarnings.test.ts`.

### Left unmeasured

- The console's single-mount layout, where the shared folder is the working folder: C3 and E5b are expected there and were not driven.
- The console's SFTP and WebRTC transports, and the hosted SFTP and shared-folder choices: none is the default.
- The cards a default flow leaves closed (How files are handled, Connection tuning, Diagnostics and recovery, Receipts and record keeping) were not opened.
- The dark scheme: the flows ran in the light scheme only.

## What a screen reader hears after the proposals

- A move from `warn` to `info` keeps the region a notice has, except where a warning pins `role="alert"`: E1, E2, E7 and E9 become information without that role, so none of them interrupts; E9 takes a `status` region; the accessibility suite is run with that change.
- E3 takes `role="note"`, as ruled on 2026-12-07, so it stops its polite announcement.
- C10 becomes a dimmed line of text, which has no region, so it stops its polite announcement.
- No proposal moves a notice to or from `error`.
- A shortened notice keeps its region and announces less text: K3 its own region, K8 and E15 a `note`, K6 none, and the rest a `status` region or `presentation`.
- A removed notice stops its announcement: the cut C13a and the ruled R14 each stop a polite announcement, and E8 and E20 announced nothing (`note`); E16 is kept as an information `note`.
- K1 and K2 sit in an `aria-live` container that still announces them.
