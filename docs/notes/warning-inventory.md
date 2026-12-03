---
title: "Warning Inventory"
---

# Warning inventory: every site that renders the warning status

_Status: open.
The test is the `warn` row of [STATUS_COLOURS.md](../STATUS_COLOURS.md) (The statuses); every disposition below is a proposal awaiting the owner's ruling, and no notice has changed.
See [docs/notes/README.md](README.md)._

This note lists every site in `apps/web/src`, tests excluded, that renders the `warn` status, and proposes what each becomes under the warning test.
Line numbers are as of staging `5bc628eac` and move with any edit above them.

## How the sites were found

- The colour lint rule holds every Alert and Badge `color` and every `c` to the names in `STATUS_COLOURS` (`apps/web/src/styles/statusColours.ts`), so a search for the string `"warn"` finds every literal site and every value declared in data.
- A status chosen at run time is typed `StatusColour` or narrowed to `"warn" | ...`; each `color={...}` and `c={...}` with a non-literal value was traced to where its value is chosen (`TONE_COLOR`, `STATUS_BADGES`, `keyVerdictBadge`, `reviewBlock`, `importFailureAlert`, the readiness and standing-condition colours).
- The wrappers that pass a colour to an Alert: `MountStateNotice` (`console/mountListing.tsx`) takes only `info` or `error`, so it renders no warning; `RunWarningsAlert`, `NoticesAlert`, `EditedTermsNotice`, `SftpCredentialWarnings`, `SharedFolderExposureNotice` and `LimitedReachAlert` each fix `warn`.
- Two CSS classes paint the `--app-warn` token directly: `valAttention` (the Cleaning value on the exchange's Customize list) and `savedRowMiss` (the repeated-miss line on a recurring exchange's row).
- Where one Alert lists messages from several sources whose dispositions differ, each source has its own row under the same site.
- Not a status: `unexpectedFiles: "warn"` (a configuration value, offered as "Warn and continue" in `console/ExchangeFilesCard.tsx:46`) and the `IconAlertTriangle` on three `error` Alerts.

## Reading the table

- **Builds; default**: the build that can show the site, and whether the standard invitation flow with the sample files and default settings shows it.
  The default half is measured: the four flows were driven in Chromium at staging `5fdc348eb` ([The default flows, measured](#the-default-flows-measured) gives how, and what was left unmeasured), and a row no measured flow rendered reads "no".
- **Region**: what a screen reader hears when the notice appears.
  `status` is the polite live region every non-error Alert takes by default, `alert` an assertive one, `note` and `presentation` no live region of their own, `own region` a separate polite region announcing the title, `live div` an `aria-live` container around the text, and `none` a Badge, Text or class with no region.
- **Disposition**: keep, info (change to information), help text (move beside its control), merge (into the named row), or delete.
  "Held" marks the three warnings the acceptance criteria keep whatever the test says.
- No proposed disposition adds copy.

## The inventory

### console

| # | Site | Text | Trigger | Operator can | If nothing | Builds; default | Region | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | `console/ExchangeFilesCard.tsx:229` | "Only safe on some shared folders" | Ticks write without renaming | Untick it | Partner may read a partial file | console; no | status | keep |
| C2 | `console/RunDiagnosticsCard.tsx:129` | "Before you clear them" | Ticks clear leftover files | Confirm no session uses the folder | Run held until confirmed | console; no | status | keep |
| C3 | `console/SharedFolderExposureNotice.tsx:35` | "The shared folder holds your own files" | Shared folder is the working folder | Mount it separately, restart | Partner's sync gets input, key, results | console; no | note | keep (held: credential in a synced folder) |
| C4a | `console/MountedConfigurationCard.tsx:87` | `TRANSPORT_UNAVAILABLE_NOTICE` | Opened shared-folder config, no folder mounted | Mount one or pick a transport | Run cannot use that transport | console; no | presentation | keep |
| C4b | `console/MountedConfigurationCard.tsx:87` | `carriedThroughNotice` | Opened config has settings with no control | Nothing here | Settings kept unchanged | console; no | presentation | info |
| C4c | `console/MountedConfigurationCard.tsx:87` | `credentialWarningNotice` | Opened config names a credential | Supply it in the connection step | Run cannot sign in | console; no | presentation | keep |
| C4d | `console/MountedConfigurationCard.tsx:87` | `RELAY_ENROLLMENT_NOTICE`, owner variant | Opened config names a relay registrar | Enroll, or have the owner register | Relay refuses the connection | console; no | presentation | keep (close call) |
| C4e | `console/MountedConfigurationCard.tsx:87` | `termsNotAppliedNotice` | Input cannot supply stated settings | Run with the CLI instead | Steps keep what the columns support | console; no | presentation | info |
| C4f | `console/MountedConfigurationCard.tsx:87` | `columnsNotCoveredNotice` | Input has columns the config omits | Change use on the next step | Those columns are not sent | console; no | presentation | info |
| C5 | `console/MountedConfigurationCard.tsx:125` | "Your partner holds the terms you opened" | Edits an opened config's terms | Undo, or `alcove update` | Partner refuses the differing terms | console; no | own region | keep |
| C6 | `console/MountedConfigurationCard.tsx:252` | `keyFileNotice` (absent, unreadable, newer) | Opened config's `.alcove.key` unusable | Restore it or make a new invitation | Run refused | console; no | presentation | keep |
| C7 | `console/SftpAuthoringForm.tsx:856` | "This host key is the only thing protecting your records" | Quick-exchange SFTP fingerprint step | Check fingerprint elsewhere | Unverified server sees the records | console; no | status | keep (held: host-key check, quick exchange has no secret) |
| C8 | `console/SftpConnectionCard.tsx:36` | Badge "Needs retain mode" | Split directories with retain mode off | Turn retain mode on | Run refused | console; no | none | keep |
| C9 | `console/SftpCredentialWarnings.tsx:44` | "Credential file location" | Credential file inside the working folder | Mount a read-only secrets folder | Credential sits in a syncable folder | console; no | own region | keep (held: credential in a synced folder) |
| C10 | `console/AcceptorSignalingServerNotice.tsx:57` | ws:// is not encrypted | Accepting after setting a ws:// server | Nothing here (read-only) | Network sees ids and addresses | console; no | status | info (close call) |
| C11 | `console/SignalingServerCard.tsx:390` | "Your partner may not reach this server" | Server on this computer or network | Set a reachable server | Partner elsewhere cannot connect | console; no | status | keep |
| C12 | `console/SignalingServerCard.tsx:400` | `SIGNALING_UNENCRYPTED_WARNING` (server text) | Sets a ws:// server | Use wss:// | Network sees ids and addresses | console; no | status | keep |
| C13a | `console/ReceiptsCard.tsx:555` | `FIRST_CONTACT_PIN_ADVISORY` | Certificate mode, no partner pin | Enter partner's fingerprint | Receipt attests to the invitation's sender | console; no | status | info (close call) |
| C13b | `console/ReceiptsCard.tsx:555` | `IDENTITY_SHARED_MOUNT_*_ADVISORY` | Certificate mode, no separate shared mount | Mount the shared folder separately | Signing key readable by the partner | console; no | status | keep (held: credential in a synced folder) |
| C13c | `console/ReceiptsCard.tsx:555` | `IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT` | Picked identity location, old key left | Move or remove the old key | Shared-folder run refused | console; no | status | keep (held: credential in a synced folder) |

### exchange

| # | Site | Text | Trigger | Operator can | If nothing | Builds; default | Region | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E1 | `exchange/DirectConfirmSection.tsx:265` | `SINGLE_PASS_DISCLOSURE_TITLE` | Quick exchange set to single-pass | Choose cascade | One party sees weaker-key matches | console; no | alert | keep |
| E2 | `exchange/DirectConfirmSection.tsx:289` | "If your partner sets this too, the exchange stops" | Quick exchange deduplicate ticked | Untick or agree with partner | Run stops if both set it | console; no | alert | keep |
| E3 | `exchange/DirectConfirmSection.tsx:314` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | console; no | status | merge into E4 |
| E4 | `exchange/DirectExchangeScreen.tsx:372` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | console; no | note | info |
| E5a | `exchange/RunSurface.tsx:1090` | CLI `[WARN]` lines, relayed (`jobs/cliDriver.ts`); wording is a CLI change | CLI reports a warning | Varies by line | Varies by line | console; depends on the run | own region | keep (close call) |
| E5b | `exchange/RunSurface.tsx:1090` | Job-start shared-folder exposure (`jobs/jobRendezvous.ts`) | Shared-folder run on the working folder | Mount it separately, restart | Partner's sync gets input, key, results | console; no | own region | merge into C3 (close call) |
| E5c | `exchange/RunSurface.tsx:1090` | Other console notices (`jobs/jobRendezvous.ts`, `serverJobExchangeDriver.ts`) | Folder missing, unwritable, leftovers; skipped event | Fix the folder; reload | Run cannot start, or event lost | console; yes (accept) | own region | keep |
| E5d | `exchange/RunSurface.tsx:1090` | In-browser run warnings | Browser exchange reports a warning | Varies | Varies | hosted; depends on the run | own region | keep |
| E6 | `exchange/KeysTab.tsx:382` | `ONE_FIELD_KEY_COPY.keyLine` | Inviter picks a one-field key | Choose another key | Partner can guess values in the file | both; no | none | keep |
| E7 | `exchange/KeysTab.tsx:478` | `SINGLE_PASS_DISCLOSURE_TITLE` | Inviter picks single-pass | Choose cascade | One party sees weaker-key matches | both; no | alert | keep |
| E8 | `exchange/AcceptorCleaningStep.tsx:138` | "A linkage key's rule drops every record" | Partner's rule empties a key | Ask partner for a new invitation | That key adds no matches | both; no | note | merge into E15 |
| E9 | `exchange/VerifyReceiptScreen.tsx:159` | "Supply both the input and the result..." | One of the two files supplied | Supply both or neither | Verification held back | both; no | alert | keep |
| E10 | `exchange/VerifyReceiptScreen.tsx:761` | Verdict "Incomplete" (`TONE_COLOR`) | Some checks could not run | Supply the kept files | Record stays partly unchecked | both; no | status | info (close call) |
| E11 | `exchange/VerifyReceiptScreen.tsx:797` | "Signed receipt incomplete" (`TONE_COLOR`) | Some signed checks could not run | Enter a pin or own certificate | Receipt stays short of verified | both; no | status | info (close call) |
| E12 | `exchange/VerifyReceiptScreen.tsx:818` | Signed guidance lines | Pin or certificate unmatched or unanchored | Enter or correct the pin | Receipt not tied to a party | both; no | none | keep (close call) |
| E13 | `exchange/VerifyReceiptScreen.tsx:1012` | Row status "Not opened", "Not checked" | A check row could not run | Supply the kept files | That row stays unchecked | both; no | none | info |
| E14 | `exchange/AcceptorColumnsStep.tsx:354` | Partial key coverage verdict | Columns miss some agreed keys | Map more columns | Run refused | both; no | presentation | keep |
| E15 | `exchange/AcceptorColumnsStep.tsx:409` | "A linkage key's rule drops every record" | Partner's rule empties a key | Ask partner for a new invitation | That key adds no matches | both; no | note | info |
| E16 | `exchange/AcceptorColumnsStep.tsx:580` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | both; no | note | merge into E19 |
| E17 | `exchange/AcceptorScreen.tsx:1510` | `ALLOWED_RELAYS_CHANGED_SINCE_CONTINUE` | Relays edited after Continue | Press Continue | Exchange does not start | both; no | status | keep |
| E18 | `exchange/AcceptorScreen.tsx:1527` | `acceptUnsupported` (runtime `reviewBlock`) | Console cannot run the invitation's endpoint | Accept with the CLI, or ask partner | Cannot accept here | console; no | status | keep (a refusal, out of scope) |
| E19 | `exchange/AcceptorScreen.tsx:1837` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | both; no | note | info |
| E20 | `exchange/ReviewCreateSection.tsx:712` | `inertCoalesceNotice` | Default step placed where it never applies | Move or remove the step | Step does nothing | both; no | note | merge into K8 |
| E21 | `exchange/YourFileSection.tsx:260` | `sanitizedColumnsAlert` | Own header had control characters | Check the column names | Names used without those characters | both; no | status | info |
| E22 | `exchange/InviterExchangeSection.tsx:524` | "This invitation only works on ..." | Link on a local address | Send as text, or use a reachable site | Partner cannot accept | both; yes on the console (invite) | status | keep |
| E23 | `exchange/Ledger.tsx:92` | Cleaning value "N fields failing" (`valAttention`) | A field cleans to no value | Open Cleaning and fix it | Fewer matches | both; no | none | info (close call) |

### components

| # | Site | Text | Trigger | Operator can | If nothing | Builds; default | Region | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| K1 | `components/CleaningSettingsEditor.tsx:145` | "... drops "x", so it never matches. Remove it." | Last-name rule entry cleaned away | Remove the entry | Entry has no effect | both; no | live div | help text |
| K2 | `components/CleaningSettingsEditor.tsx:150` | "Add at least one ..., or this rule drops nothing." | Last-name rule half filled | Fill the other list | Rule has no effect | both; no | live div | help text |
| K3 | `components/AppShellStatus.tsx:149` | "You are offline" | Browser reports no network | Reconnect | A run cannot connect | both; no | own region | info (close call) |
| K4 | `components/ExpertKeyEditor.tsx:92` | Badge "cleaning drops every value" | Key's cleaning empties every value | Fix the transform | Generate stays closed | both; no | none | keep |
| K5 | `components/ExpertKeyEditor.tsx:414` | `ONE_FIELD_KEY_COPY.keyLine` | Expert key uses one field | Add another field | Partner can guess values in the file | both; no | none | keep |
| K6 | `components/InvitationTerms.tsx:380` | `ONE_FIELD_KEY_COPY.keyLine` per key | Terms hold a one-field key | Decline, or change keys | Partner can guess values in the file | both; no | none | info (close call) |
| K7 | `components/InvitationTerms.tsx:1317` | `ONE_FIELD_KEY_COPY.termsLine` | Terms hold a one-field key | Decline, or change keys | Partner can guess values in the file | both; no | none | keep (close call) |
| K8 | `components/StepListEditor.tsx:300` | `INERT_COALESCE_ADVICE` | Default step placed where it never applies | Move or remove the step | Step does nothing | both; no | note | help text |
| K9 | `components/TermsImportExport.tsx:222` | "Some cleaning steps were not loaded" | Pasted terms hold unloadable steps | Review the loaded terms | Terms run without those steps | both; no | note | info |
| K10 | `components/StandardizationPreview.tsx:59` | Badge "empty value" | A value cleans to empty | Change the cleaning steps | Empty values can match each other | both; no | none | keep (close call) |
| K11 | `components/StandardizationPreview.tsx:86` | Constraint badges ("invalid SSN") | A value fails its type's constraint | Change the cleaning steps | Nothing; constraints do not change matching | both; no | none | info |

### recurring

| # | Site | Text | Trigger | Operator can | If nothing | Builds; default | Region | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | `recurring/KeepRunningSection.tsx:90` | Readiness "Not ready" lines | Readiness check finds a gap | Complete the checklist | Next unattended run is missed | hosted; no | status | keep |
| R2 | `recurring/ManagedConfigurationSurface.tsx:99` | "Files Alcove reads when it runs" | Config names `@path` files | Nothing in the browser | Paths read where the run happens | hosted; no | status | info |
| R3 | `recurring/ManagedRunSurface.tsx:254` | "This run's success was not saved" | Store write failed after a run | Download the results | Results lost on leaving | hosted; no | status | keep |
| R4 | `recurring/ManagedRunSections.tsx:131` | "Not written to your folder" | Result copy to the folder failed | Download the results | Results not in the folder | hosted; no | status | keep |
| R5 | `recurring/ManagedRunSections.tsx:182` | "That folder was not set" | Folder grant failed on the run page | Choose again | Run cannot read input | hosted; no | status | keep |
| R6 | `recurring/LocalDocumentFields.tsx:133` | "Check this separator" | Separator re-read short or unreadable | Pick the right separator | Run refused | hosted; no | status | keep |
| R7 | `recurring/SavedExchanges.tsx:376` | Repeated-miss line (`savedRowMiss`) | Windows missed repeatedly | Open the schedule, coordinate | Runs keep missing | hosted; no | none | keep |
| R8 | `recurring/SavedExchanges.tsx:702` | "Nothing was imported" (also `:726`) | Chosen exchange cannot take the import | Wait, then import again | Nothing changes | hosted; no | status | info |
| R9 | `recurring/SavedExchanges.tsx:708` | "That exchange is already here" (also `:732`) | Import matches a held exchange | Nothing | Nothing changes | hosted; no | status | info |
| R10 | `recurring/SavedExchanges.tsx:1026` | `STORED_COPY_IMPORT_TITLE` with choices | Import may duplicate a stored exchange | Pick a copy or cancel | Nothing imported | hosted; no | status | keep |
| R11 | `recurring/SavedExchanges.tsx:1057` | `LIVE_COPY_IMPORT_TITLE` with choices | Import may duplicate a live exchange | Pick a copy or keep | A second copy falls behind | hosted; no | status | keep |
| R12a | `recurring/SavedExchanges.tsx:1088` | "Imported with its key file" | Pair import installed an exchange | Stop the CLI schedule | Copies diverge, runs fail | hosted; no | status | keep |
| R12b | `recurring/SavedExchanges.tsx:1088` | "Choose this exchange's folder again" | Import lacks a folder grant | Open it, choose the folder | Unattended runs stop | hosted; no | status | keep |
| R13 | `recurring/ManagedTermsChange.tsx:83` | "Your partner's linkage terms changed" | Partner proposed new terms | Apply or decline | Runs held on old terms | hosted; no | status | keep |
| R14 | `recurring/ManagedExchangeDetail.tsx:657` | Result could exceed browser storage (schedule editor) | Scheduled; projected result large | Grant a folder or change terms | Result not kept | hosted; no | status | keep |
| R15 | `recurring/ManagedExchangeDetail.tsx:670` | `SECRET_EXPIRES_BETWEEN_RUNS_TITLE` | Interval longer than the secret's age limit | Shorten interval or lengthen limit | Secret expires, runs fail | hosted; no | status | keep |
| R16 | `recurring/ManagedExchangeDetail.tsx:912` | "That folder was not set" | Folder grant failed on the detail page | Choose again | Runs keep the old folder | hosted; no | status | keep |
| R17 | `recurring/ManagedExchangeDetail.tsx:918` | "That folder was not removed" | Stop-using failed | Try again | Runs keep writing there | hosted; no | status | keep |
| R18 | `recurring/ManagedExchangeDetail.tsx:991` | `REPEATED_MISS_TITLE` | Windows missed repeatedly | Coordinate with partner | Runs keep missing | hosted; no | status | keep |
| R19 | `recurring/ManagedExchangeDetail.tsx:996` | `UNCHANGED_INPUT_TITLE` | Input older than the last run | Replace the input file | Same period linked again | hosted; no | status | info (close call) |
| R20 | `recurring/ManagedExchangeDetail.tsx:1057` | Result could exceed browser storage (run history) | Scheduled; projected result large | Grant a folder or change terms | Result not kept | hosted; no | status | removed from the run history; R14 alone shows it |
| R21 | `recurring/ManagedExchangeDetail.tsx:1172` | "These results cannot be read" | Parked store unreadable | Clear what is kept | Scheduled results cannot park | hosted; no | status | keep |
| R22 | `recurring/ManagedExchangeDetail.tsx:1504` | Record missing, note unreadable | Unfiled-run note unreadable | Record it in own compliance files | Accounting short an entry | hosted; no | status | keep |
| R23 | `recurring/ManagedExchangeDetail.tsx:1521` | Record missing, note from newer app | Stale page | Reload | Accounting short an entry | hosted; no | status | keep |
| R24 | `recurring/ManagedExchangeDetail.tsx:1545` | Records missing, with File control | Runs' records unfiled | File them | Export misses those runs | hosted; no | status | keep |
| R25 | `recurring/ManagedExchangeDetail.tsx:1594` | "At least one run ... could not be recorded" | Store took no record or note | Record it in own compliance files | Disclosure goes unrecorded | hosted; no | status | keep |
| R26 | `recurring/ManagedRunRecovery.tsx:164` | `COMPROMISE_RESPONSE_UNSAVED_TITLE` | Answer could not be saved | Answer again later | Question returns | hosted; no | status | keep |
| R27 | `recurring/ManagedRunRecovery.tsx:272` | Standing condition, acknowledge tier (runtime) | Storage or restored-copy failure stands | Acknowledge or re-invite | Runs keep failing | hosted; no | status | keep |

## The default flows, measured

The four flows the owner used were driven to their result screens at staging `5fdc348eb`, and every warning element each rendered was recorded.

### What each flow rendered

| Flow | Build | Screen state | Row | Text as rendered |
| --- | --- | --- | --- | --- |
| Invite | hosted | none | - | - |
| Accept | hosted | none | - | - |
| Invite | console | Your invitation is ready, until the run starts, where it clears | E22 | Title "The link only works on this computer", body "Send your partner the invitation as text instead of the link." |
| Accept | console | Exchange in progress, and on through Exchange complete | E5c | Title "The exchange reported warnings", listing "the shared folder `<path>` holds an earlier exchange's files, which an exchange refuses to start on. Turn on "Clear leftover exchange files" and re-run. Your own input and results are not what it refuses over." and "the shared folder holds `<id>-hello-48.json`" |

- Both runs completed with 41 matched records on each side.
- E22 renders on the console because the console is reached at a loopback address (`127.0.0.1`), the only address it is published on ([CONSOLE.md](../CONSOLE.md#running-the-container)).
  The hosted flow, served at a public `https` origin, does not render it.
- The file E5c names is the inviting party's own hello file for the same exchange, written when its run started at the mint.
  The accepting run then started and completed, so the notice's statement that an exchange refuses to start on the file did not hold in this run.
- No row was added: both elements are in the inventory, so the Counts are unchanged.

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
  The probe is not committed; the committed check is a later stage.

### Left unmeasured

- The console's single-mount layout, where the shared folder is the working folder: C3 and E5b are expected there and were not driven.
- The console's SFTP and WebRTC transports, and the hosted SFTP and shared-folder choices: none is the default.
- The cards a default flow leaves closed (How files are handled, Connection tuning, Diagnostics and recovery, Receipts and record keeping) were not opened.
- The dark scheme: the flows ran in the light scheme only.

## What a screen reader hears after the proposals

- A move from `warn` to `info` keeps the same polite `status` region, and no proposal moves a notice to or from `error`, so no info change alters what is announced.
- The merges remove a notice: E3 and R20 stop a polite announcement, E5b drops out of the run-warnings count the own region announces, and E8, E16 and E20 announce nothing today (`note`).
- The help-text moves keep their text: K1 and K2 sit in an `aria-live` container that still announces them, and K8 is a `note`.
- E1, E2, E7 and E9 pin `role="alert"` and are kept; a later change to any of them revisits that role with it.

## Counts

| Disposition | console | exchange | components | recurring | other | Total |
| --- | --- | --- | --- | --- | --- | --- |
| keep | 15 | 13 | 4 | 23 | 0 | 55 |
| info | 5 | 8 | 4 | 4 | 0 | 21 |
| help text | 0 | 0 | 3 | 0 | 0 | 3 |
| merge | 0 | 5 | 0 | 1 | 0 | 6 |
| delete | 0 | 0 | 0 | 0 | 0 | 0 |
| Total | 20 | 26 | 11 | 28 | 0 | 85 |

Of the 85 rows, 5 are held by the acceptance criteria (C3, C7, C9, C13b and C13c, counted under keep), and two show on the measured default flows, both in the console: E22 on the inviter's share screen and E5c on the acceptor's run and result screens; the hosted flows show none.
The console alone shows the `console` rows, E1 to E5c, and E18; the hosted build alone shows the `recurring` rows and E5d; both show the rest.

## Close calls for the owner's ruling

1. C4d, relay enrollment: it is conditional ("if not yet enrolled"), so for most opened configurations there is nothing to do; info is the alternative.
2. C10, ws:// on accept: the choice was made in the inviting flow and is read-only here, so info; keep if the owner wants the disclosure restated where it applies.
3. C13a, first-contact pin: `.claude/product-principles.md` (The invitation channel is trusted) holds that an out-of-band value adds no protection, so the advised action changes nothing the test names; info, or delete the advice.
4. E5a, relayed CLI `[WARN]` lines: whether CLI warnings are in this task is an open question on the item; the alert is kept until that is ruled, and rewording any line is a CLI change (`docs/CONSOLE.md`, The input folder).
5. E5b, job-start shared-folder warning: it restates C3, where the transport is chosen, but `docs/CONSOLE.md` (The input folder) states the console warns at both points.
6. E10, E11, E12 and E13, receipt verification: the test names a run's success, not a verification's; the proposal makes "incomplete" information, since its own copy says "not a failure", and keeps the guidance lines that say a receipt is not from the pinned party.
7. E23, the Customize list's Cleaning value: a field that cleans to nothing weakens matching without failing the run, which the test does not cover.
8. K3, offline: a run started offline fails, but the run screen reports that itself; the banner also shows on the console with copy about recurring exchanges, a wording point for stage 3.
9. K6 and K7, one-field keys in the terms panel: the acceptor decides on this screen, so K7 stays; for the inviter it restates the key editor's choice (E6, K5), and K6 repeats K7 key by key.
10. K10, empty value: an empty key still matches other empty keys, which can change what matches and so what is disclosed.
11. R19, unchanged input: the next run links the same period again; nothing new is disclosed, but the result is not the one the operator expects.
12. R20, result size in the run history: the code shows it twice by design, so an operator who never reopens the schedule editor still sees it; merging leaves R14 alone.
