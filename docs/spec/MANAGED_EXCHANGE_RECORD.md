---
title: "Managed Exchange Record"
---

# Managed exchange record

This document specifies the **managed exchange record**: the browser-persisted
state that lets a two-party PPRL exchange run again on an agreed schedule from
the web application -- unattended where the platform allows -- without
re-authoring the exchange or re-establishing a shared secret. It covers the
record's field-by-field shape -- what persists across runs versus what is
supplied at each run -- the field types, and the key-derivation implications of
the persisted secret. It also covers the run bookkeeping fields the unattended
path relies on. It is the implementation-level complement to the **Managed
exchange lifecycle** overview in [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md),
which says what the feature is for, its automation goal and platform envelope,
its durability and single-owner contract, and its threat posture; this document
covers the on-disk (in-browser) shape those properties are enforced over. It
does not cover the outcome entry a run records, a partner's terms change met at
a run, a terms update, the standing condition and the answer to it, a re-invite
while a run is in flight, or the local sibling store beside the record that holds
the results a scheduled run parks for the operator's next visit (see
[MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md)), the accounting of
disclosures each run files its record into, or the note left by a run that could
not (see [MANAGED_DISCLOSURE_ACCOUNTING.md](MANAGED_DISCLOSURE_ACCOUNTING.md)),
the browser at-rest threat model (see
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)),
the exchange-file artifact the record is composed from (see
[EXCHANGE_FILE.md](EXCHANGE_FILE.md)), the invitation wire format (see
[FILE_SYNC.md](FILE_SYNC.md)), the shared-secret rotation construction (see
[SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md)), the custody of the
stored secret, the export artifact, the backup and import markers, and the
reconciling of an import (see
[MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md)), or the run schedule
and how the runner counts and occupies its windows (see
[MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md)). Intended readers
are security auditors and implementors.

> **Normative, not aspirational:** the [persist-before-success
> ordering](MANAGED_EXCHANGE_CUSTODY.md#persist-before-success-ordering) and the [single-owner
> invariant](MANAGED_EXCHANGE_CUSTODY.md#single-owner-invariant) bind any implementation of this
> record. Sections that specify design intent rather than shipped behavior say
> so at their own head.

## What the record is, and what it is not

A managed exchange record is the minimal state a party's own browser retains so
that a recurring exchange with the same partner, over the same terms, can be run
again. It is **not** a saved copy of the exchange's inputs or outputs:

- **It never holds the input data, nor any row value derived from it.** The
  record holds a **pointer** to the folder the operator's file stands in at
  most, never a copy of its contents (`workingDirectoryHandle` under [Persisted
  across runs](#persisted-across-runs)). This mirrors the CLI, where `alcove.yaml`
  references data by path and never embeds it, and the exchange-record artifact
  commits to data rather than embedding it (see
  [EXCHANGE_RECORD.md](EXCHANGE_RECORD.md)).
- **It never holds a match result.** The intersection and any received payload
  are the run's output, handled under the operator's data governance, not
  folded back into the managed record.
- **It holds the current shared secret, and after a cut run the previous
  one.** The secret is a linear resource (see [The secret is a linear
  resource](MANAGED_EXCHANGE_CUSTODY.md#the-secret-is-a-linear-resource)); the record stores the current
  rotated value. A run in which this party stored as the initiator also keeps
  the secret that run used (`previousSharedSecret`) until the partner's first
  frame after the terms exchange. The record holds it past the run only where
  the run was cut before that frame or the removal failed, and a run cut before
  the partner saved the rotated secret heals at the next one under it ([The
  previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret)).
  Of each secret it retired it keeps only a history verifier, from which the
  secret cannot be recovered (`rotationHistory`).

## Record shape

The record is a single object, persisted in the browser's IndexedDB under the
app's origin -- JSON-serializable but for the optional working-folder handle, a
platform object IndexedDB stores by structured clone and the export artifact
omits (see [Export artifact](MANAGED_EXCHANGE_CUSTODY.md#export-artifact)). Its library is this party's own
**exchange-file document** -- the same shared config schema the web app mints
and the CLI consumes -- plus the secret and the small set of local-only fields
that document does not hold. This is the CLI-parity shape: what
the CLI keeps as `alcove.yaml` plus `.alcove.key`, the browser keeps as one
record. Persisting the whole document, rather than a bespoke subset of its
fields, keeps the record from becoming a parallel format of the kind the
no-parallel-format contract in [EXCHANGE_FILE.md](EXCHANGE_FILE.md) exists to
prevent. `camelCase` on the TypeScript side; the persisted key names below are
the normative field names.

Stated limit: browser storage is per origin, so a record saved at an origin
that later redirects elsewhere stays with that origin, and a recurring exchange
comes across only as a backup taken there before the redirect.

The record schema reads a stored STUN or TURN entry listing several urls separated by commas, in `exchangeFile` and in `ownRelay`, as those urls ([A relay entry listing several urls](EXCHANGE_FILE.md#a-relay-entry-listing-several-urls)). A list holding a url that is not valid, or naming a url past its bound, is kept exactly as stored rather than refusing the record (`StoredRecordExchangeSpecSchema` in `packages/exchange-file/src/exchangeSpec.ts`, `StoredOwnRelaySchema` in `apps/web/src/psi/transport/ownRelaySetting.ts`):

- **Runs are held.** Such a url, and a url of `ownRelay` or of the exchange file's own `stun` or `turn` list that [the schema takes and no run can use](EXCHANGE_FILE.md#settings-no-run-can-use), such as one whose port is not from 1 to 65535, holds the runs as [a setting no run can use](#a-setting-no-run-can-use).
- **What the exchange shows.** The setting and the url's place in it, and the fix for that setting. A url of `ownRelay` names its Connection settings field and line; saving a corrected list lifts the hold, with the secret and the partner pin unchanged. A url of the exchange file's own `stun` or `turn` list is replaced only by setting the exchange up again, and one of `connection.invitationRelay` only by accepting a new invitation from the partner.
- **New values are refused.** A record built from a command-line import or an accepted invitation, and an `ownRelay` a Connection settings save writes, are read under the refusing schemas, so no new value holding such a url is written. A save also refuses a url no run can use.
- **A backup keeps it.** A held record is backed up, and a restore reads the lists as the stored record is read (`parseStoredExchangeSpec` in `packages/exchange-file/src/exchangeSpec.ts`), so the restored exchange is held the same way, whether it is installed as a new record (`createManagedExchangeFromBackup` in `apps/web/src/psi/managed/managedExchangeStore.ts`) or replaces a stored one. The exchange file's own `stun` and `turn` lists are restored as stored, valid or not, where no `turn` entry states a credential or a relay provider; a run in the browser reads neither list. A list with a url a credential may be written in is [not backed up](#what-no-backup-is-made-of). A `websocket` url that is not valid, and a list of `ownRelay` or `connection.invitationRelay` past its length or count bound, is refused at restore, as the record schema refuses it; the refusal names the setting, never its value, and says to correct it in the backup file or set the exchange up again (`importFailureReason` in `apps/web/src/recurring/managedImportFailure.ts`).
- **No command-line export.** A record a relay url holds is not exported for the command line (`refuseManagedRelayUrlHold` in `apps/web/src/psi/managed/managedExchangeRecord.ts`), which refuses a configuration holding one.

The nine bookkeeping fields, `schedule`, `lastRun`, `recentRuns`,
`standingCondition`, `heldAppUpdate`, `defaultRelayRefusal`, `rotationInFlightSince`, `relayRegistrationPendingSince`,
and `relayRegistrationPendingReason`, hold **no free text but one kind of name**: every value in them is a timestamp, an integer duration,
the integer count of missed windows (`schedule`'s `consecutiveMisses`), a closed enum,
a marker admitted only as `true`, one of the two certificate fingerprints of `lastRun`'s `partnerCertificate`
(each matching `FINGERPRINT_REGEX`), an SFTP host-key fingerprint in the `changedServerKey` of a run entry
(each matching `HOST_KEY_FINGERPRINT_REGEX`), a column name of this party's own input in the `blankColumns` of a run entry,
or an object or list of these. The column name is at most `MAX_NAME_LENGTH`
characters, comes from the file's header, and is one the document's `metadata`
or `standardization` names too, so the entry adds that the column was blank. For
every other value the type rules out a narrative, a match result, a record
count, and a row value; for the name, only the run that writes it does.

The CLI parity has one deliberate break. The CLI's two artifacts are separable:
an operator can retire the secret alone (delete `.alcove.key`, keep the config)
and permission the two files differently. The one-record design does not offer
that separability: there is no secret-only retirement -- removing a managed
secret means deleting the whole record and re-establishing it by re-invite --
and one store read discloses the secret and the partnership metadata together.
The trade buys the single persist-before-success write and one import/export
artifact; it is stated here so a reviewer does not infer a separability the
design does not have.

### A setting no run can use

A record holding a setting no run can use opens, and is backed up and restored where [no other rule](#what-no-backup-is-made-of) refuses that, with its runs held: neither a scheduled window nor the exchange's Run button starts a run. The page reads the stored record again when Run is pressed, and a hold it finds is shown with no lock taken. A run that finds the hold in the record it reads inside the run+rotate lock stops before the input is read and before connecting, and records no outcome (`ManagedExchangeHeldError` in `apps/web/src/psi/managed/managedExchangeRun.ts`). The hold is derived from the stored values at each read (`managedRunHold` in `apps/web/src/psi/managed/managedRunHold.ts`), never stored as a field, so the write that corrects the value lifts it. The exchange's page and its row in the list name the setting and where to correct it.

What holds the runs is a relay url, above, and every setting the rule for an `alcove.yaml` refuses ([Settings no run can use](EXCHANGE_FILE.md#settings-no-run-can-use)), read from the stored document:

| Setting | Corrected by |
| --- | --- |
| The webrtc coordination server, on the inviting party's record | Connection settings |
| The webrtc coordination server, on the accepting party's record | Accepting a new invitation from the partner |
| `connection.server`'s `host`, `username`, `path`, `inbound_path` and `outbound_path`, on a record that runs over SFTP and holds no setting of the row below | Connection settings |
| `connection.server`'s `host_key_fingerprint`, `sftp`; `connection.options.peer_id`; this party's own `standardization` | Exporting the exchange for the command line, correcting the `alcove.yaml`, removing the exchange, and importing both files; or setting the exchange up again |

The export for the command line stays open to a record held over a setting other than a relay url, since the exported file is where the value is corrected.

**Scheduled runs alone** are also held while a record that [runs over SFTP](#a-record-that-runs-over-sftp) holds no host-key pin, since only a person at the page can confirm the server's key (`managedScheduledRunHold`). A scheduled run sends nothing to the server, the relay or the partner; the window passes as any held window does, with no outcome recorded, no retry and no miss counted ([Catch-up on wake](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake)); and the page, the list, and the notification say to check the key. A run started on the page is not held: it asks about the key first.

These values do not hold the runs:

- A step in `linkage_terms`, which both parties agreed on.
- A port in `connection.invitation_relay`, which the partner's invitation sets.
- An sftp credential, a `connection.server.provision` block, or `connection.provider_options`, none of which a run in the browser uses.
- Any value of a configuration-only record, which has no runs here.

### What no backup is made of

A record whose document holds what a restore refuses is not backed up, by download or into its working folder: a credential position holding a literal value, or a `provider_options` credential key with a colon in it ([credential positions](#the-connection-block-credential-free-by-composition)), an ordered map or a set under `provider_options`, a `turn` entry stating a credential or a relay provider, a url of a TURN or STUN list, in the exchange file, `ownRelay`, or `connection.invitationRelay`, that names a user, sets a query parameter other than `transport`, or holds an `=` other than the one in a single `?transport=` query (`relayUrlMayHoldCredential` in `packages/connection-settings/src/connection.ts`), any other field outside what this app holds, or a document over the 1,000,000 bytes a restore reads (`MAX_CONFIGURATION_IMPORT_BYTES`). The backup and the restore measure the document by the same lists (`backupRefusal` in `apps/web/src/psi/managed/managedCommandLineDocument.ts`, `refuseProviderOptionsNotPlain`, `refuseDocumentNotHeld`, and `refuseOwnRelayNotHeld` in `managedCommandLineImport.ts`). The refusal names the setting, never its value, and says to set the exchange up again without it, or with a smaller document, to correct `ownRelay` under Connection settings, or to accept a new invitation in place of `connection.invitationRelay`; the export for the command line refuses a credential, and an ordered map or a set, in the same words. The exchange still opens, and runs unless a setting holds its runs.

### Persisted across runs

These fields survive a run, a crash, a tab close, and a browser restart. They
are the standing definition of the managed exchange.

| Field | Type | Notes |
| ----- | ---- | ----- |
| `schemaVersion` | string literal | The literal this build writes, `alcove-managed-exchange/v14`. A reader migrates an earlier version a step leads from (`MANAGED_EXCHANGE_MIGRATIONS`) and refuses any other value ([Versioning](#versioning-a-stored-record-is-migrated-on-read)). One step leads from `alcove-managed-exchange/v4`, whose records sign nothing, and one each from `alcove-managed-exchange/v7`, `alcove-managed-exchange/v8`, `alcove-managed-exchange/v9`, `alcove-managed-exchange/v10`, `alcove-managed-exchange/v11`, `alcove-managed-exchange/v12`, and `alcove-managed-exchange/v13`, which production builds wrote; no step leads from the earlier development literals, `alcove-managed-exchange/v1` (whose records hold no `standingCondition`) and `alcove-managed-exchange/v2` (whose condition holds no operator response), or from `alcove-managed-exchange/v5` and `alcove-managed-exchange/v6`, which staging builds wrote. |
| `id` | string (UUID) | A locally-generated identifier for this managed exchange, distinct from any rendezvous id. Used only to name the record in local UI; never sent on the wire. |
| `label` | string, at most 120 UTF-16 code units (enforced at write; a character outside the Basic Multilingual Plane counts as two) | An operator-supplied display name for the partnership. Local only; never sent -- but disclosed to any reader of the store (see [Metadata at rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). The length cap is enforced; what the label discloses is not checked and cannot be. The label field states where the label appears, in results and backup file names and in notifications, and the operator applies their own rules to what they write there: **operator cooperation**, exactly as export-source invalidation is. The field's only structural protections are the cap and its never-sent locality. |
| `exchangeFile` | object | This party's exchange-file document, verbatim: the validated `ExchangeSpec` shape both applications share (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md), "The artifact is the CLI config schema") -- the linkage terms both parties validated (column **shape** and disclosed payload column **names**, never a row value), metadata, standardization, the acceptor's `expectedPartnerDeduplicate` -- the cardinality side the accepted invitation declared for the partner, which a re-run holds the partner to (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md#terms-binding-consent), "Terms-binding consent") -- this party's own `includeOwnColumns` output-composition choice, a closed two-value enum naming no column, this party's own `includeMatchingKey` choice, a boolean, this party's own `csvDelimiter` -- the field-delimiter choice its input file is read under and its result file written with, naming no column and holding no row value: one character, or the reserved word `detect` where the operator chose to have the delimiter taken from the file itself, a value distinct from the field being absent; an absent field is read and written with a comma, so every record stored without one keeps reading and no migration pass rewrites it -- and the connection block. A record stored before that rule holds no delimiter: it was read by detection and now reads as a comma, with no `schemaVersion` change, so a recurring exchange whose input is not comma-separated fails closed at its next window, with the single-column delimiter remedy stated at launch. It has **no `authentication` block** (the secret lives in `sharedSecret` below) and is composed exactly as the mint layer composes a downloadable file: assembled from a credential-free locator input, validated through the shared schema, with the **parse result** (never the raw input) persisted. The document's operator-authored free-text fields persist verbatim with it: each metadata column's optional `description` (no schema length bound), each standardization step's `params` (an open parameter map -- an authored cleaning step can embed a literal value, a pattern or a replacement string), and `retentionDisposition` (bounded at 1024 characters, the config schema's text bound), plus the terms' own 1024-bounded payload `description` and legal-agreement `purpose` strings. The retention note field states where the note is saved: with the exchange records, backup files, and configurations. The record stores the document as minted, or as the operator last edited its local settings, so what these fields disclose is the same **operator cooperation** the `label` row describes, and no additional bound or strip pass runs at persist time: the document is kept verbatim, and a document the mint layer accepts must remain saveable as managed (see [Metadata at rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). The document's connection is fixed for the partnership but for its `allowedRelays` and the `server` an inviter's re-invite replaces ([Role: a local `side` field](#role-a-local-side-field-not-the-document)), and a re-invite otherwise re-issues the document verbatim with a fresh secret, a `signing` block's `partnerFingerprint` included, so the first run on the new invitation still refuses a partner certificate other than the pin on file. Its terms change only as a partner's terms change is taken on ([A refused terms change](MANAGED_EXCHANGE_RUNS.md#a-refused-terms-change)) or through [a terms update](MANAGED_EXCHANGE_RUNS.md#a-terms-update); exchanging with a different partner is a new exchange. Its five per-party settings -- `includeOwnColumns`, `includeMatchingKey`, `csvDelimiter`, `retentionDisposition`, and a webrtc connection's `allowedRelays` -- are local fields the operator edits in place (see [Local settings of the document](#local-settings-of-the-document)). |
| `side` | enum (`"inviter"` \| `"acceptor"`), or absent | This party's side of the partnership; dispatches a re-run to the matching rendezvous flow (see [Role: a local `side` field](#role-a-local-side-field-not-the-document)). Local-only by design -- not the document's `connection.role`, which no web path reads. Present exactly when the document's connection is `webrtc`, the one channel whose connection names a `role`, or the record [runs over SFTP](#a-record-that-runs-over-sftp): a [configuration-only record](#the-configuration-only-record) on `sftp` or `filedrop` holds none, and a reader refuses a record whose `side` and channel disagree. An SFTP run takes its key exchange role from the exchange's folders, not from this field. |
| `sftpRelayUrl` | string or absent | The `wss:` url of the SFTP relay this exchange's runs reach the server through: the relay the run it was saved from dialed, the relay the operator gave at a pair import, the backup's, or the one saved under Connection settings on the exchange's page, validated by `@alcove/connection-settings`'s rule for an SFTP relay url (`sftpRelayUrlRefusal`) and at most `MAX_SFTP_RELAY_URL_LENGTH` code units. Present exactly beside a `sharedSecret` on an `sftp` connection, so it is what marks a record that [runs over SFTP](#a-record-that-runs-over-sftp); a reader refuses it on any other record. A change to this browser's own SFTP relay setting does not move it. The export artifact holds it in its `local` block, and the command-line export writes it as `connection.sftp_relay`. |
| `workingDirectoryHandle` | `FileSystemDirectoryHandle` or absent | A persisted **pointer** to the exchange's working folder, held where the File System Access API exists (Chromium), in `readwrite` mode: the one grant every run reads its input through and writes its results through, mirroring the single working directory the CLI runs in. **The app reads exactly one conventioned name from the folder and never enumerates it**: each run looks up `input.csv` (`MANAGED_INPUT_FILE_NAME`, the name the command-line export's emitted command also reads) afresh through `getFileHandle` and reads it with `getFile()` at run start; the exchange's page looks up the same name and reads the file's header, for the [columns this party sends](MANAGED_EXCHANGE_RUNS.md#a-terms-update), under a permission it queries and never requests; the results write looks up and creates only the results file it names, under the exchange's label and the run's own instant, and removes only an entry its own failed write created. A run's record write looks up and creates only the record's three names, and creates none of them where the folder already holds one ([The run's record goes into the folder](MANAGED_EXCHANGE_RUNS.md#the-parked-results-of-a-scheduled-run)). A lookup that fails for any reason but the name's absence creates and removes nothing. The backup a scheduled run writes after its rotation ([below](MANAGED_EXCHANGE_CUSTODY.md#the-backup-and-import-markers-local-siblings-never-in-the-artifact)) looks up and creates only its own backup name, and stops without creating anything where the folder already holds an entry under it. That removal is best-effort, a stated limit rather than a guarantee: it asks again only while the platform refuses it for the write lock the aborted stream still holds, for at most `REMOVAL_LOCK_BUDGET_MS` (200 ms), and leaves the empty file standing on any other refusal or once that budget is spent. No entry is listed, no subfolder is opened, and no other file is read. `apps/web/test/unit/psi/unattendedRuntimeBoundaries.test.ts` holds this as far as its two checks reach: a recorder drives `acquireManagedInput`, `readInputFileModifiedAt`, `readManagedInputColumns`, `writeResultsToWorkingDirectory`, `writeRunRecordToWorkingFolder`, `writeBackupToWorkingFolder`, and `removeBackupFromWorkingFolder` and fails on any folder access other than `getFileHandle`, `removeEntry`, and `name`; a source scan over `apps/web/src` fails on any `getFileHandle`, `getDirectoryHandle`, or `removeEntry` call beyond the known ones, and on any `for await` loop or `.values(`, `.keys(`, or `.entries(` call whose iterated expression names a handle, a directory, or a folder. An iteration elsewhere, reached through a name that says none of those, passes both. The pointer is a reference, never a copy: no input content or row value derived from it persists, which is where the no-second-copy invariant is enforced. It is live, not a snapshot: a `File` already obtained stops being readable once the file underneath it changes, so neither `File` objects nor file handles are kept across runs, which is what makes putting the current period's extract under that name the data-refresh workflow, by an overwrite in place, a rename over the name, or a delete and a create (see [The input file each run](../MANAGED_EXCHANGE.md#the-input-file-each-run)). A folder holding no file under that name at run start fails the read before any connection, naming the file expected and the folder looked in, recorded as a benign `"input"` failure (see `lastRun`), never routed through desync/attack framing. Successive results accumulate rather than overwrite, and a results name never equals the input's. A scheduled run and an attended run write through one writer, `writeRunResultsToWorkingFolder`, so both leave the same file under the same name; the same test file's call-site scan holds that writer to those two callers and the platform write beneath it to that writer, and holds the backup writer, `writeBackupToWorkingFolder`, to the scheduled runtime's backup step. A scheduled run whose grant is not honoured without a prompt or is revoked, and one whose write fails, parks the results instead (see [The parked results of a scheduled run](MANAGED_EXCHANGE_RUNS.md#the-parked-results-of-a-scheduled-run)); an attended run in either case reports the write that did not land beside the download it offers either way, and parks nothing. The grant is taken under an operator gesture -- where the exchange is put on a schedule, or on the run surface -- never at run time: the directory picker requires a user gesture, and at run time a scheduled run's permission is **queried and never prompted**. An attended run's input read may prompt, under the gesture that started the run, and asks in `readwrite` once so that the same answer also covers its results write, which only queries; a refused or declined request fails the read naming `readwrite`, with the permission failure copy, whose first remedy, choosing the folder again, needs no prompt. While it stands an in-origin script can read and write everything in that folder, and the folder's own name is disclosed to any reader of the store (see [Metadata at rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). A record stored with the earlier separate `inputFileHandle` or `outputDirectoryHandle` reads without either -- the reader drops both keys alike -- so the exchange asks once for its folder and neither old pointer is followed; until a folder is granted, its unattended windows are skipped as `no-working-folder`. Absent on browsers without the API (each attended run re-selects the input file, and no run happens unattended) and never in the export artifact: it is a device- and profile-local platform object stored by structured clone, with no serialization. A record holds a handle only beside a secret, so an import holds none and the folder is granted again: a fresh record has none, and neither has the configuration-only record a pair completes in place. |
| `sharedSecret` | string (base64url, 43 chars / 32 bytes), or absent | The **current** rotated shared secret, matching `SHARED_SECRET_REGEX` (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md)) -- the `.alcove.key` analog the exchange-file document never holds. This is the one at-rest secret in the record. Rotated after every successful run and re-persisted before the run is treated as succeeded (see [Persist-before-success ordering](MANAGED_EXCHANGE_CUSTODY.md#persist-before-success-ordering)). A record saved from a completed one-shot exchange starts at the next secret that run's terms exchange derived, which both parties hold; the invitation's secret is never stored. Absent in a [configuration-only record](#the-configuration-only-record), which runs nowhere here; its absence is what withholds the run, and no other field records that. Present only where the document's connection is `webrtc`, or `sftp` beside `sftpRelayUrl`, and the document states no `signing` block asking for a receipt this app cannot sign -- a mode other than `none`, unless it is `certificate` beside a browser identity in `signingIdentity` -- a part this app cannot run; a reader refuses a record holding one on any other channel or beside such a block. |
| `expires` | string (ISO 8601, UTC `Z`) or absent | The instant after which `sharedSecret` must not be used; the recovery when it lapses is re-invite. Absent means no bound is in force. The record inherits the CLI key file's **consumer** semantics for `expires` -- one field, one meaning to every consumer (see [Shared secret rotation and inactivity limit](../SECURITY_DESIGN.md#shared-secret-rotation-and-inactivity-limit), a citation about meaning, not sourcing). Three write paths stamp it. A successful run's rotation write-back stamps the max-age policy alone, `now + tokenMaxAgeDays`, and clears the bound when no policy is set. A re-invite stamps the earlier of the fresh invitation's own `expires` and that max-age stamp, so with no policy, the default, the fresh setup secret is refused past the invitation's expiry until the first successful run's write-back replaces it, as the command line's key file and the one-shot web inviter refuse it. An operator's in-place edit of `tokenMaxAgeDays` re-derives it under the never-move-later rule (see [Edit-time re-derivation of `expires`](#edit-time-re-derivation-of-expires)). |
| `tokenMaxAgeDays` | integer or absent | The operator's max-token-age policy for this exchange, the browser analog of the CLI `authentication.token_max_age_days`, and like it **off by default**: absent means no bound is in force, and a record is created with it absent unless the operator sets one. When set, each successful run stamps `expires` this many days out onto the rotated secret. The reason to opt in is a dormant partnership: rotation caps exposure only for an exchange that actually runs, so an idle stored secret has no automatic exposure bound without it (see [The primary controls](../SECURITY_DESIGN.md#the-primary-controls)). It is a **local field** the operator may edit in place without a re-invite; what the edit does to `expires` is [Edit-time re-derivation of `expires`](#edit-time-re-derivation-of-expires). |
| `schedule` | object or absent | The partnership-agreed run schedule the unattended path executes: the agreed recurrence and run window -- the schedule is partnership-level agreement, coordinated out-of-band exactly as the terms are -- plus the retry bookkeeping for a missed window (the next planned attempt). Absent for an exchange run attended-only. The field-by-field layout is in [The `schedule` object](MANAGED_EXCHANGE_SCHEDULE.md#the-schedule-object). |
| `lastRun` | object or absent | The outcome of this exchange's latest run, or of an agreed window no run met. The saved-exchanges list, the exchange's page, the between-visit notification, and the [schedule's catch-up](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake) read it. `at` is an ISO 8601 UTC instant, and `outcome` is `"succeeded"`, `"failed"`, `"desynced"`, `"missed"`, or `"skipped"` ([The outcomes](MANAGED_EXCHANGE_RUNS.md#the-outcomes)). `failureKind`, optional on a failed run, is one member of a closed enum: what each kind means, what it says was sent, and what the operator does next are in [The failure kinds](MANAGED_EXCHANGE_RUNS.md#the-failure-kinds). The rest are optional and held only beside the outcome or kind they describe: markers admitted only as `true`, closed enums, two certificate fingerprints, SFTP host-key fingerprints, a duration, a file handling setting of this side's, the number of records a completed run matched, and the names of this party's input columns a run found blank ([The other members of an entry](MANAGED_EXCHANGE_RUNS.md#the-other-members-of-an-entry)). No other member holds free text, none holds another count, and none holds a file name. When an entry is written, replaced, and removed: [Recording a run outcome](MANAGED_EXCHANGE_RUNS.md#recording-a-run-outcome). |
| `recentRuns` | array or absent | The outcomes `lastRun` has held, at most 10 (`MAX_RECENT_RUNS`): each entry has exactly the shape of a `lastRun` entry and is validated by the same schema, so it holds no free text but the names in `blankColumns`. Every write that lands a `lastRun` entry puts that entry at the head and drops the oldest beyond the bound ([Recording a run outcome](MANAGED_EXCHANGE_RUNS.md#recording-a-run-outcome)), except that the newest `"partner-data-unusable"` entry keeps the last place while no `"succeeded"` entry is above it, since [its warning](MANAGED_EXCHANGE_RUNS.md#more-on-single-kinds) is read from this list. An import that merges two lists cuts them the same way. Entries are kept in the order recorded, most recently recorded first: the monotonic check compares a new entry with the stored `lastRun` only, so after `lastRun` is cleared (a re-invite, a terms decision) a later-recorded entry with an earlier timestamp sits above entries stamped after it. An exchange artifact that carries a `recentRuns` member is refused on import (the local block is strict), not ignored; an entry either write rule drops joins neither field. A write to a record holding a `lastRun` but no `recentRuns` -- one stored before this field -- starts the list from that `lastRun`. A re-invite or a terms decision that drops `lastRun` from such a record starts it the same way. Nothing else about removing `lastRun` (a re-invite, a terms decision) touches it, since it records what happened rather than a state to recover from. The exchange's page lists it as the run history, and the [standing condition](MANAGED_EXCHANGE_RUNS.md#the-standing-condition)'s view, failure copy and clear-on-success read it to see which runs are listed after the condition was raised. A list longer than the bound or holding an entry the `lastRun` schema refuses is refused whole at read. Absent in a [configuration-only record](#the-configuration-only-record), and never in the export artifact or the command-line export: an imported record starts it again from the `lastRun` the artifact holds. **`schemaVersion` does not move for it**, as it did not for `relayRegistrar`: a build that predates the field reads past it and drops it at its next write. A run no longer listed, past the bound or dropped that way, counts as not having happened for the standing condition. |
| `rotationInFlightSince` | string (ISO 8601, UTC `Z`) or absent | The instant a run began a key exchange that has not saved its rotated secret: written durably after the partner connects and before the key exchange starts, by a responder run only, and removed by the rotation write that stores the rotated secret, so a record still holding it outside a run records a key exchange that stopped between the two. What writes and reads it: [The rotation-in-flight marker](MANAGED_EXCHANGE_CUSTODY.md#the-rotation-in-flight-marker). Absent in a [configuration-only record](#the-configuration-only-record), and never in the export artifact or the command-line key file this app writes. |
| `rotationHistory` | array or absent | The [history verifiers](SHARED_SECRET_ROTATION.md#the-rotation-history) of the secrets this record retired, newest first, at most 64 (`ROTATION_HISTORY_MAX_ENTRIES`): each entry holds `verifier`, 32 bytes as 43 base64url characters, and the retired secret's own `expires` where it had one, the entry shape of the key file's `rotationHistory` ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-previous-secret-and-the-rotation-history)). A run's rotation write and a re-invite each put the entry of the secret they replace at the head, in the strict-durability transaction that stores the new secret, under the run+rotate lock; the verifier is derived before that transaction opens, and the write's check that the stored secret is the one it replaces makes it that secret's. The same write keeps the 64 newest entries and then removes, from the oldest end only, the entries whose `expires` has passed, so an expired entry newer than one still in force keeps its place and each position still counts the rotations since its secret was retired, as the handshake reads it. The entry the write just put at the head is no exception: a retired secret already past its own `expires` leaves with the expired entries behind it, so a re-invite of a lapsed exchange can leave no history. A record saved from a completed one-shot exchange starts with the entry of the invitation's secret, which that exchange's run retired: it holds the invitation's `expires` and is pruned at the save by the same rule, so it is the entry a rotation write records for the secret it replaces. Every run passes the list to the handshake, which checks a peer's history proof against it; over WebRTC two copies on different secrets derive different peer ids and never meet, so in this app the list chiefly orders two copies of one exchange at an import ([Replacing a saved copy](MANAGED_EXCHANGE_CUSTODY.md#replacing-a-saved-copy)). Absent while the record has retired no secret, and in a [configuration-only record](#the-configuration-only-record). The export artifact's `key` block and the command-line key file this app writes hold it under the same name, and a pair import reads it from the key file ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). **`schemaVersion` does not move for it**: a build that predates the field reads past it and drops it at its next write, which loses information and misstates nothing. The list the next rotation starts again is still a run of the newest retirements, so no position overstates a count, and a copy with no history orders nothing at an import and matches no proof, as before the field. |
| `previousSharedSecret` | string (base64url, 43 chars / 32 bytes), or absent | The [previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret): the secret a run's key exchange used, kept beside the rotated one by a run that stored as the initiator, the acceptor over WebRTC, so a run cut before the partner saved the rotated secret heals at the next one ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation), "While the acceptor holds a previous secret"). Written by the run's rotation write, in the strict-durability transaction that stores the rotated secret, under the run+rotate lock; that write stores none on a responder run. Removed at the partner's first frame after the terms exchange, by a strict-durability write under the same lock that leaves a record whose secret has moved since unchanged (`dropManagedExchangePreviousSecret`, `apps/web/src/psi/managed/managedExchangeStore.ts`), and by a re-invite's rotation write. A failed removal leaves the record as it was, holding both secrets; the run goes on, and once the exchange completes it states that the previous secret is still on this device and that a later run replaces it. A run whose key exchange used it keeps it again beside the next secret and adds no history entry for the current secret it replaces, which the partner saved only where an earlier removal of the previous secret had failed; a copy of the partner still on that current secret then gets the general authentication failure. Neither export writes it, and no import reads one onto the record ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). Absent in a [configuration-only record](#the-configuration-only-record). **`schemaVersion` does not move for it**: a build that predates the field reads past it and drops it at its next write, which loses the heal and misstates nothing, since a re-invite still recovers the cut run. |
| `previousExpires` | string (ISO 8601, UTC `Z`) or absent | The `expires` `previousSharedSecret` had while it was the current secret, held only beside it; a previous secret whose `expires` has passed is not offered, and the run waits under the current secret alone. Written and removed with `previousSharedSecret`. `schemaVersion` does not move for it, for the same reason. |
| `relayRegistrar` | object or absent | The relay registrar this browser enrolled the exchange at: `url`, the registrar's `https://` address, and `exchangeId`, the id it holds the exchange's relay key under, validated as the command line's [`connection.relay_registrar`](../EXCHANGE_REFERENCE.md#connectionrelay_registrar) is. It holds no credential: the relay-owner token is asked for at enrollment and written nowhere. Written by an enrollment once the registrar has confirmed it holds the relay key derived from the record's current secret; by a pair import whose configuration names a registrar; and by a backup restore holding one. A pair import or restore writes it whether or not that registrar confirmed the current key, and the key file's or backup's `relayRegistrationPendingSince` beside it records a registration it has not confirmed. Removed when the operator stops registering. A run registers there only when it relays through the exchange's own relay, `ownRelay` ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#registering-the-rotated-relay-key)). Absent in a [configuration-only record](#the-configuration-only-record). The export artifact holds it in its `local` block, and the command-line export writes it as `connection.relay_registrar` ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). |
| `relayRegistrationPendingSince` | string (ISO 8601, UTC `Z`) or absent | The instant the secret the record holds was rotated to, while the relay registrar has not confirmed that it holds the relay key derived from it. What writes and reads it: [The pending relay registration](MANAGED_EXCHANGE_CUSTODY.md#the-pending-relay-registration). Absent in a [configuration-only record](#the-configuration-only-record). The export artifact's `key` block and the command-line key file this app writes hold it under the same name ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). |
| `relayRegistrationPendingReason` | `"reinvite"` or absent | Why no run can confirm the registration `relayRegistrationPendingSince` records, held only beside it and `relayRegistrar`, so a record or backup holding it without either is refused whole: `"reinvite"` when a re-invite replaced the secret and the registrar did not confirm the fresh secret's key, so the key it holds is derived from a secret the record no longer holds. Absent beside the marker, a registration signed under the current key can confirm it. What writes and reads it: [The pending relay registration](MANAGED_EXCHANGE_CUSTODY.md#the-pending-relay-registration). The export artifact holds it in its `local` block; it has no key-file form, so the command-line export refuses a record holding it ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). |
| `ownRelay` | object or absent | The exchange's own relays: `turn` and `stun`, each a list of at most 8 urls (`MAX_RELAY_URLS`), and `websocket`, a WebSocket relay url, validated by `OwnRelaySchema` (`apps/web/src/psi/transport/ownRelaySetting.ts`), and `provider`, a relay provider's TURN key: `provider`, `cloudflare` the one, and `keyId`, validated as a `turn` entry's `key_id` is ([Provider-minted credentials](RELAY_CREDENTIALS.md#provider-minted-credentials)). It names at least one url or a provider's key. It holds no credential: each run mints its TURN credential from the shared secret, and the provider key's servers and credential from the provider with the key's API token, which is kept beside the record and never in it ([CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#browser-turn-provider-token)). The exchange's runs list it beside the relay the invitation named, its re-invites name it, its relay key registration reads its TURN urls, and the command-line export writes it ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). The operator edits it under Connection settings on the exchange's page. A record saved from a run in this browser takes the relays that run's Connection settings set; a pair import takes the configuration's TURN servers (the `connection.turn` urls, and the provider key of an entry naming one, its `key_id` without its `api_token`), its `connection.stun` urls and its `connection.websocket_relay` url, each in place of the stored ones, and keeps the stored ones of a kind the configuration names none of; a backup restore takes the backup's. Absent in a [configuration-only record](#the-configuration-only-record). **`schemaVersion` does not move for it**, as it did not for `relayRegistrar`: a record stored without it has no own relay. Stated limit: no migration fills it, so a record saved before the field existed reads as no own relay with the switch off. Its runs stop using the browser's TURN, STUN and WebSocket relays. Where the invitation names no STUN url either, a run lists the default STUN server, `stun.l.google.com` ([Which relay a run uses](RELAY_CREDENTIALS.md#the-invitations-relay-locator)). A record enrolled at a relay registrar also stops listing that relay and registering its relay key there. The operator sets the exchange's relays under Connection settings on its page to restore them. The export artifact holds it in its `local` block. |
| `defaultRelayOn` | `true` or absent | Present where the exchange uses the relay server a build offers switched off ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)): its runs list that relay and its re-invites name it. Absent, they leave it off. The operator sets it under Connection settings on the exchange's page. A record saved from a run in this browser takes the switch as that run's Connection settings set it; a backup restore takes the backup's; a pair import keeps the stored value, since a configuration has no field for it. Absent in a configuration-only record. `schemaVersion` does not move for it: a record stored without it has the switch off. The export artifact holds it in its `local` block. |
| `standingCondition` | object | The unanswered **standing condition**: evidence that this device's secret may no longer be the partnership's, raised by a run and not answered since. It holds one of two forms, neither with free text: a raised condition, `since` (ISO 8601 UTC, the instant of the run that raised it) and `kind` (`"auth"` \| `"storage"` \| `"partner-storage"`), the three `failureKind`s whose remedy is out-of-band rather than an act on this device; or `{"kind": "none"}` while none stands. A condition an earlier build stored may also hold a `response`, which the read drops (see [A record an earlier build put on hold](MANAGED_EXCHANGE_RUNS.md#a-record-an-earlier-build-put-on-hold)). The field is **required**, so a reader never has to tell a record holding none from one written without the field: a record stored under `alcove-managed-exchange/v1`, which has no such field, is rejected whole and re-established by re-invite, as is one under `alcove-managed-exchange/v2` (see [Versioning](#versioning-a-stored-record-is-migrated-on-read)). It stands BESIDE `lastRun` rather than inside it because `lastRun` holds one run: the next run's stamp replaces it, so a no-show or a later success would otherwise carry the evidence off with the entry that held it and the operator would never again be asked for the confirmation the design requires (see [A standing condition outlives the run that raised it](../MANAGED_EXCHANGE.md#a-standing-condition-outlives-the-run-that-raised-it)). What raises and clears it is [The standing condition](MANAGED_EXCHANGE_RUNS.md#the-standing-condition). |
| `signingIdentity` | object | The browser signing identity the exchange signs its receipts with: `{kind: "browser", fingerprint}`, the certificate fingerprint the identity is stored under in this browser ([CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#browser-signing-identities)), which is also this party's own fingerprint for the exchange, or `{kind: "none"}` where the exchange signs nothing. The key is never in the record. The browser form is held only beside a `sharedSecret` and a document whose `signing` block is in `certificate` mode, the one mode it meets. The partner pin is that block's own `partnerFingerprint`: a run of an exchange holding none adopts the certificate the partner presents at the terms exchange and stores its fingerprint there before the run goes on, a run whose write fails stops, and no run replaces a pin on file ([The partner's pin](#the-partners-pin)). A run loads the identity by its fingerprint before connecting; where this browser holds no usable identity under it, the run stops there, records a `"signing-identity-missing"` failure, and names the fingerprint and the step that loads the identity from its file. Where the exchange signs nothing by the time that failure is read back, its notice says to run the exchange again instead, since that run needs no identity: the one exception to the `lastRun` rule that this kind is not presented as retryable. A scheduled run signs as a run the operator starts does. The exchange page's receipt setting changes the field through the local-fields edit (`signingIdentity`, a fingerprint or `null`): `null` writes `{kind: "none"}` and keeps the partner pin in a `signing` block of mode `none`, the form the command line holds a pin in while signing is off; a block holding none is dropped. A fingerprint writes the browser form beside a `certificate` block that keeps the pin the block holds in either mode, so a run after signing is turned off and on again refuses a partner certificate other than that pin; where there is none, the next run adopts the partner's certificate. Neither a receipt-setting edit nor an inviter's re-invite removes the pin, and an acceptor's take of a partner's invitation replaces it after confirmation or keeps it ([A record that runs over SFTP](#a-record-that-runs-over-sftp)). |
| `heldAppUpdate` | object | Whether the last scheduled window that made an attempt started it on the code its page loaded while a newer app version waited, because something held the update back (see [Applying a waiting app version between windows](MANAGED_EXCHANGE_SCHEDULE.md#applying-a-waiting-app-version-between-windows)). It holds one of two forms, neither with free text: a held update, `kind` (`"held"`), `at` (ISO 8601 UTC, the instant the runner found it held) and `holders`, one to four distinct members of the closed enum `"run"` \| `"file"` \| `"results"` \| `"edits"`; or `{"kind": "none"}`. Only the window's own bookkeeping write sets it, and only for a window that made an attempt: the held form where a hold kept a waiting update back before the first attempt, the none form otherwise. A window that made no attempt leaves it as it is. A takeover that did not land within the wait writes the none form, since nothing held the update back (see "The one exception to the holds" there), and so does a lock state the runner could not read where nothing in its own window holds the update, since it names no holder. It is this device's alone: an export does not include it, a new or imported record starts at the none form, and a replace keeps the stored one. Every record this build writes holds the field; a reader takes a stored record lacking it as holding the none form ([Versioning](#versioning-a-stored-record-is-migrated-on-read)). |
| `defaultRelayRefusal` | object | Why the last scheduled window that made an attempt went ahead without the build's default relay, because its registrar did not enroll the exchange ([Enrolling at a default relay](RELAY_CREDENTIALS.md#enrolling-at-a-default-relay), "What the run says of a failure"). It holds one of two forms, neither with free text: a refusal, `kind` (`"refused"`), `at` (ISO 8601 UTC, the instant the enrollment failed), `cause`, one member of the closed enum `"address-cap"` \| `"rate-limit"` \| `"address-table-full"` \| `"relay-full"` \| `"unreachable"` \| `"other"`, and `retryAfterSeconds`, an integer from 0 to 86400 counted from `at`, present where the registrar's answer gave a `Retry-After` wait; or `{"kind": "none"}`. The registrar's own text is never stored. Only the window's own bookkeeping write sets it, and only for a window that made an attempt: the refusal form where the window's latest attempt that tried to enroll at the default relay failed there, the none form where that attempt's enrollment confirmed or no attempt tried. A window that made no attempt leaves it as it is. It is this device's alone, as `heldAppUpdate` is: an export does not include it, a new or imported record starts at the none form, and a replace keeps the stored one unless it changes the channel, which writes the none form. Every record this build writes holds the field; a reader takes a stored record lacking it as holding the none form, as for `heldAppUpdate`. |

Everything in this table except `sharedSecret` is non-secret but not
non-sensitive. The `rotationHistory` verifiers are derived from retired
secrets and authenticate nothing ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-rotation-history),
What a verifier grants), and they travel only where the secret beside them
does. Together the persisted fields disclose the partnership's
existence and shape to any reader of the store: who links with whom, over which
field categories, on what agreed schedule, whatever the document's
operator-authored free-text fields hold (see the `exchangeFile` row), and, when
a handle is persisted, from which named input file. That
presence-and-shape disclosure, and why none of the secret-centric controls
reduce it, is analyzed in [Metadata at
rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape).

#### The configuration-only record

A record MAY hold **no `sharedSecret`**. Such a record is a **configuration
only**: the agreed terms, the connection, and the local settings, with nothing to
run them on. One route writes one -- importing a command-line `alcove.yaml`
without its `.alcove.key` (see [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#bringing-a-command-line-configuration-back))
-- and the exchange it describes keeps running wherever that key file is.

**A record on any channel but `webrtc` is one, unless it runs over SFTP
here.** The record schema refuses a `sharedSecret` on a `filedrop`
connection, and on an `sftp` one except beside `sftpRelayUrl`, which a save
from a completed run, a pair import, and a backup restore write ([A record
that runs over SFTP](#a-record-that-runs-over-sftp)); an `alcove.yaml`
imported alone holds no secret on any channel. So the narrowing that withholds a
keyless record's run withholds the run of every imported configuration on a
channel this app does not run: the limit is met where a run would start, not
at the import. The surfaces read the channel off the document to say which
reason applies -- the channel, where it is one this app does not run, and the
key file otherwise.

**A record whose document states a `signing` block asking for a receipt this
app cannot sign is one.** This app signs a receipt only with a browser signing
identity the record names in `signingIdentity`, so a run here would complete
without the receipt a `certificate` block beside no such identity asks for. The
record schema refuses a `sharedSecret` beside such a block on the same terms as
beside another channel, so the one narrowing withholds the run, and an artifact
holding both is refused whole rather than installed, under the generic
newer-version reason, since no artifact this app exports holds both; a record
such an artifact installed before this rule fails the list read and is
discarded from the recovery surface. The command-line import holds the block
unchanged -- every field, an `@` in any of its values kept as text and never
resolved in the browser -- no editor changes it, and the export writes it back
as read. The configuration page names the block, as the file spells it, as the
part this app cannot run, in place of the key-file reason on `webrtc` and
beside the channel reason on `sftp` and `filedrop`, and the list row names it
in place of the key-file reason on `webrtc` and beside the channel on `sftp`
and `filedrop`; the page's list of settings held without an editor leaves it
out, since that reason already names it. The parts this app cannot run are one
list (`DOCUMENT_PARTS_THIS_APP_DOES_NOT_RUN`, read through
`documentPartsThisAppDoesNotRun`,
`apps/web/src/psi/managed/managedExchangeRecord.ts`), which the record schema,
the import and export allowlist, and the surfaces all read.

**A `signing` block whose mode is `none` is not one.** It asks for no receipt,
which this app meets by signing nothing, so it takes no part in the narrowing:
a pair stating it imports runnable, the record holds it beside a secret, and
both exports -- the command-line configuration and the backup artifact --
write it back unchanged. It is held as any other setting without an editor.
The page's list of those settings leaves it out where two things hold: the
page shows the receipt setting (a record this app runs, on a build other
than the console), and the block states nothing beyond its mode
and a partner pin, the form signing off leaves, with the pin or without it.
Elsewhere the list names it.

**Nor is a `certificate` block beside a browser identity.** A record naming
one in `signingIdentity` signs its receipts with it, so it holds the block
beside a secret and runs. The command-line import names one only for a
configuration imported with its key file, as [Importing the key file beside
a configuration](#importing-the-key-file-beside-a-configuration) states, so a
command-line configuration that signs, imported alone, is a configuration
only.

The command-line export of an exchange that signs writes its `certificate`
block with the partner's pinned fingerprint and an `identity_file`: the path
the imported configuration stated, or, where it stated none, the file name
this browser offers the identity's file under (`signingIdentityFileName`,
`apps/web/src/psi/signingIdentityStore.ts`), relative to the folder the
command runs in. This browser never writes that file, since the identity's key
is not extractable. The export panel names the file and the fingerprint of
the identity the file must hold, the one this browser signs with. For a file
name the export chose, it says to save into the folder the file this browser
offered when it made the identity or the file it was loaded from, and that
without either the exchange cannot sign on the command line; for a path the
imported configuration stated, it says to check that the file there holds
that identity. Run without the file, `alcove exchange` stops before it contacts
the partner (`apps/web/test/interop/managedSigningExport.test.ts`).

Saving a change to the receipt setting drops an imported `identity_file` path:
turning receipts on or off, or choosing another key, rebuilds the `signing`
block from its mode and the partner pin
(`signingWithIdentity`, `apps/web/src/psi/managed/managedRecordLocalEdits.ts`).
Turning receipts off and on again with the same key does not bring the path
back. A later export
then writes the file name this browser offers, as where the configuration
stated no path.

**The withheld run is the record's shape, not a flag.** Every path that runs,
rotates, re-invites, hands off, or backs up an exchange takes the narrowed record
type that holds a secret (`RunnableManagedExchangeRecord`), so a configuration-only
record cannot be handed to one: the surfaces narrow first and show the
configuration-only state where the narrowing fails, and the unattended tick skips
such a record. Where the type is erased the narrowing is made again at runtime: a
store entry point takes the record's `id`, which carries no shape, so the
rotation and re-invite writes narrow the record they read INSIDE the transaction
and refuse a configuration-only one there, aborting the transaction with the
record still holding no secret. There is no transition into or out of the state,
and no stored marker to disagree with the record.

**It holds nothing a run or a secret produces.** The record schema refuses a
configuration-only record that also holds `expires` (a bound on a secret it does
not have), `schedule`, `lastRun`, or `recentRuns` (nothing here runs to meet a
window or record an outcome), or the working-folder handle (no run reads a file or writes a folder).
`label` and `tokenMaxAgeDays` are the record fields it does hold, and it edits
them in place beside the document's [local settings](#local-settings-of-the-document);
an edit of the policy stamps no `expires`.

**The shape has no `schemaVersion` of its own.** It predates `0.9.0-beta.1`,
which shipped it in `alcove-managed-exchange/v4`, so it comes before the
[version rule](#versioning-a-stored-record-is-migrated-on-read).
A development build that predates this shape requires `sharedSecret`, so it
refuses a configuration-only record whole rather than reading one as runnable,
while every record such a build wrote stays readable here. The same holds for an
absent `side`, which a build that predates it also requires.

**One import is offered beside every listing.** The list offers one import
control whether it is empty, populated, or unreadable. It takes the backup
artifact or a command-line `alcove.yaml` and routes by what the file holds, not
by which listing it stands beside:

- **A backup** installs a runnable record, reconciled against the
  one exchange it holds ([Reconciling a backup
  import](MANAGED_EXCHANGE_CUSTODY.md#reconciling-a-backup-import)).
- **An `alcove.yaml` chosen alone**, on any channel, installs a
  configuration-only record: a `webrtc` file lands as a record with no key, and
  an `sftp` or `filedrop` file as a record on a channel this app does not run.
  It holds no secret, reconciles against no stored record, and runs nowhere
  here, so nothing it installs can be a second live copy of anything.
- **An `alcove.yaml` chosen together with its `.alcove.key`** installs a
  runnable record ([Importing the key file beside a
  configuration](#importing-the-key-file-beside-a-configuration)), with a
  reconciliation and refusals of its own.

#### Importing the key file beside a configuration

An `alcove.yaml` chosen together with its `.alcove.key`, in one pick of the
import control, installs a **runnable** record: the configuration-only record
the `alcove.yaml` alone would install, holding the key file's secret. Which
file is the key file is read off the names -- the one whose name ends in
`.key`, as the command line's (`defaultKeyFileFor`, `apps/cli/src/keyFile.ts`)
and the command-line export's (`CRON_EXPORT_KEY_FILE_NAME`,
`managedCronExport.ts`) both do -- and two files that are not one of each, a key file chosen alone, and more
than two files are refused before either is read. The code:
`readManagedCommandLinePair` and `readManagedCommandLineKeyFile`
(`apps/web/src/psi/managed/managedCommandLineImport.ts`),
`importManagedCommandLinePair` (`managedExchangeImport.ts`).

**What it accepts.** The configuration exactly as the configuration-only import
accepts it, and a key file holding exactly what Alcove writes there: a JSON
object with a `sharedSecret` matching `SHARED_SECRET_REGEX`, an optional ISO
8601 `expires`, the command line's optional
[rotation-in-flight marker](MANAGED_EXCHANGE_CUSTODY.md#the-rotation-in-flight-marker), its optional
[pending relay registration](MANAGED_EXCHANGE_CUSTODY.md#the-pending-relay-registration), and its optional
`rotationHistory`, whose 64 newest entries the record keeps. A field the key
file schema does not know, and a format `version` above the one it reads, is
refused as written by a newer Alcove, as the command line refuses it
([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-key-file-schema)), naming the field
or the version and never a value, and nothing is imported. The command line's
previous secret, `previousSharedSecret` and `previousExpires`, is read and
dropped: an import, like an export, carries no previous secret. Its
`invitationVerifier` is read and dropped too, without being named. The landed import's notice
names each other dropped field to the operator, by name only and never its value.
The key file is validated on its own -- the configuration's schema parse never
sees it -- through the sensitive-JSON chokepoint and the shared key-file schema
(`KeyFileSchema`), under the key file's own size cap
(`MAX_KEY_FILE_IMPORT_BYTES`), applied before the file is read. The export artifact's key half is read against the key-pair schema
(`keyPairFieldsSchema`) instead, which admits the pending relay registration
and the rotation history, and no rotation-in-flight marker or previous secret.

**What it refuses**, with nothing written:

- A key file over the cap, one that is not JSON, one that is not an object, and
  one whose `sharedSecret` is absent or not an Alcove shared secret, whose
  `expires`, rotation-in-flight marker or pending relay registration is not an
  ISO 8601 date and time, or whose `rotationHistory` is not the list the key
  file schema admits. The refusal names each problem in fixed words and
  states no byte of the file: no field value, no parser message.
- A configuration this app does not run with its key file: one on
  `filedrop`, and one on `sftp` that names a server that is not a plain
  address (`isBareSftpHost`), which a browser does not run for an SFTP
  invitation either. The record schema holds a secret only where
  this app runs the exchange, and the operator chose the key file to run it
  here, so the pair is refused, naming the reason and the configuration-only
  import as the way to edit it here, rather than installed without the key.
- A configuration stating a `signing` block in `certificate` mode whose terms
  name no party (`linkage_terms.identity`) for a certificate to name. The refusal
  names the setting to change and says to import both files again.
- A configuration in `certificate` mode imported with no signing identity
  chosen. The import stops after reading both files and asks for the browser
  signing identity whose certificate names the terms' party: one this browser
  holds, or the identity file, loaded as [Browser signing
  identities](CREDENTIAL_STORAGE.md#browser-signing-identities) loads one
  (`ImportSigningIdentityQuestion`, `apps/web/src/recurring/`). An identity
  naming another party, and one this browser no longer holds in a form that
  passes its check, are refused. The record then holds the chosen identity in
  `signingIdentity` beside the document's `signing` block, kept as written,
  whose `partner_fingerprint` is the record's pin, and the landed import names
  the party and the identity's fingerprint.
- A configuration on `sftp` imported with no SFTP relay and side given. The
  import stops after reading both files, and after the signing identity
  where it asks for one, and asks for the SFTP relay this browser reaches the
  server through and this party's side, which no field of the file states
  (`ImportSftpRelayQuestion`, `apps/web/src/recurring/`). The relay is
  pre-filled from the configuration's `connection.sftp_relay`, else from this
  browser's SFTP relay setting, else left blank, and is judged by the rule
  that setting applies (`parseSftpRelayUrl`); the import does not finish
  without a relay and a side. The record then holds the relay as
  `sftpRelayUrl` and the document without its `sftp_relay` line, which the
  export writes back from the record, and [runs over
  SFTP](#a-record-that-runs-over-sftp). It is stored with nothing to sign in
  with, and its page asks for the person's own private key file or password.
- Every configuration the configuration-only import refuses, and the app's
  backup artifact chosen as the configuration.
- A pair whose exchange a stored record already is, where the rule below
  refuses it.

**Where the secret lands.** In the installed or completed record's `sharedSecret`,
with the key file's `expires` in `expires`: the record fields every runnable
record keeps them in, written by `createManagedExchange` or inside the
reconciliation's transaction, with the at-rest treatment the backup import's
install gives the artifact's secret. It is written to no other store, field,
or sibling entry; it is never rendered, logged, or stated in a refusal, and no
request carries it (`apps/web/test/unit/psi/managedCommandLineKeyImport.test.ts`,
`apps/web/test/browser/managedCommandLinePairImport.test.ts`, and the pair cases
in `apps/web/test/browser/savedExchanges.test.ts` pin each).

**One rule decides whether it is a stored exchange: the same secret.** A pair
holds no record `id` and no other identity: the configuration names no exchange,
and the key file holds the secret and its bound. The rendezvous ids both parties
register under are derived from the secret, so the secret is the exchange's
identity, and it is the one the backup import already matches on. The pair is
reconciled in the backup import's transaction (`reconcileManagedCommandLinePair`,
`reconcileManagedBackupImport`'s own, `managedExchangeStore.ts`), compared in
memory:

- **A match refuses**, naming the record, as it does for a backup: the
  pair holds nothing the stored record lacks, so a second live copy of one
  secret is all installing it could add.
- **No match asks, then installs fresh**, with a new `id`, as the next
  paragraph states.

**A pair no stored secret matches is recognized by its terms and side.** A
configuration-only record holds no secret to match, and a runnable record
holds the secret its own last run left, which a command-line run since has
rotated past. The import names every record the [no-secret-match
rule](MANAGED_EXCHANGE_CUSTODY.md#recognizing-a-stored-exchange-without-a-secret-match) finds, each with
whether it holds a configuration only or runs here, and installs nothing until
the operator answers (`decideCommandLinePairTarget`,
`apps/web/src/psi/managed/managedPairRecognition.ts`). The answers:

- **Complete a configuration-only one.** The pair's document, `side`, max-age
  policy, key pair, signing identity, relay registrar, pending registration,
  own relays, SFTP relay, and `rotationHistory` are laid over the
  configuration-only record, an absent policy clearing the stored one, and the
  `id`, label, and standing condition are kept, as are a `payload.receive`, a
  webrtc connection's `allowed_relays`, and a partner pin the pair leaves unset
  ([Replacing a saved
  copy](MANAGED_EXCHANGE_CUSTODY.md#replacing-a-saved-copy))
  (`applyManagedExchangeCommandLinePair`). A configuration-only record holds no
  schedule, run bookkeeping, rotation marker, or folder grant, so the completed
  record holds none either.
- **Replace one that runs here**, as [Replacing a saved
  copy](MANAGED_EXCHANGE_CUSTODY.md#replacing-a-saved-copy) states, the stored schedule kept, since a pair
  holds none.
- **Install as a new record**, beside every record named.
- **Cancel**, writing nothing.

A chosen record that no longer qualifies -- deleted, or no longer of the pair's
terms and side -- refuses, and nothing is written.

**The markers.** Every pair import that writes stamps the [import
marker](MANAGED_EXCHANGE_CUSTODY.md#the-backup-and-import-markers-local-siblings-never-in-the-artifact)
as of the import: a key file obtained outside this browser can hold a secret the
partnership has rotated past, the reading the desync tiering gives it until a
run succeeds. It stamps **no backup marker** -- the pair is not the app's backup
file (the command-line export's rule, below).

#### The connection block: credential-free by composition

For the browser path the document's connection block is the `webrtc` channel
restricted to its credential-free locator subset: `server` locator fields only
(`host`/`port`/`path` -- no `server.username`, no PeerJS `key`), the
`invitation_relay` the invitation named (TURN and STUN urls, a WebSocket
relay url with its exchange id, and a registrar url only, see
[RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#the-invitations-relay-locator)), and no
`turn` or `provider_options` entries (a TURN entry holds
relay credentials, and the provider map is opaque and `@`-file-pathed). An
acceptor's record keeps `invitation_relay`, and each re-run relays through it
(`beginManagedRendezvous`). Beside that subset the block holds this party's own
`allowed_relays`, where set: a list of relay hosts, holding no credential, which
the record's runs and re-invites apply (`managedAllowedRelays`), and which the
operator edits in place ([Local settings of the
document](#local-settings-of-the-document)). A block imported from an
`alcove.yaml` also holds that file's `options`, which no run here reads and the
export writes back. A configuration-only record's block holds the file's `turn`,
`stun` and `websocket_relay` too, where no `turn` entry states a credential. This
party's side lives in the local `side` field, not the document (see [Role: a
local `side` field](#role-a-local-side-field-not-the-document)). The full shared schema **can** represent those
credential-bearing fields, so the guarantee comes from composition, exactly as
in the mint layer: the record composer assembles the connection from a
credential-free locator input and persists the schema's parse result. The
downloadable-file mint path's credential-free input union covers only the
file-sync channels (a webrtc exchange is coordinated live, not from a
downloadable file), so the library holds the composer's webrtc arm as three distinct
pieces. They are a credential-free `WebRTCExchangeLocator` type
(`host`/`port`/`path` and a url-only `relay`); a `webrtc` arm in `connectionFromLocator`, the
locator-to-connection expansion in `packages/exchange-file/src/exchangeFile.ts`;
and the composition guarantee extending to the nested `server` object's two
credential fields (`server.username` and the PeerJS `server.key`), which the
flat file-sync locators never had to exclude. The webrtc locator is the
invitation's endpoint schema (`WebRTCEndpointSchema`,
`packages/exchange-file/src/invitation.ts`), which is already credential-free by
schema, so there is one locator source of truth rather than two, and the
locator-to-connection expansion validates through it -- rejecting any field
outside the allowlist rather than letting the non-strict webrtc connection
schema silently strip it. The composition rule, not a strip pass, is the
enforcement.

A backup file's document was composed by this app, but the file is in the
operator's hands before it is imported, so the backup import measures its
document against the same allowlist a command-line import applies
(`refuseProviderOptionsNotPlain` and `refuseDocumentNotHeld`,
`apps/web/src/psi/managed/managedCommandLineImport.ts`):
a connection field outside its channel's locator subset, a literal credential,
an ordered map or a set under `provider_options`, or a top-level field this app
does not keep is refused, naming the fields a
command-line import of that document names, and nothing is installed. The
refusal tells the operator to remove them from the configuration inside the
backup file, or to write an ordered map or a set there as a plain map or list,
since a backup holds that configuration as text. A `turn` entry
stating a `username` or `credential` is refused here, where a command-line
import [leaves it out](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write).

A configuration-only record on `filedrop` holds that channel's credential-free
locator subset under the same rule: what `connectionFromLocator`'s arm for the
channel expands to, the folder fields and `options`.

A configuration-only record on `sftp` holds the whole connection the shared
schema admits: the locator subset (`server.host`, `server.port`,
`server.username`, the `server` folder fields `path`, `inbound_path`, and
`outbound_path`, and `options`) and, beyond it, `server.password`,
`server.private_key`, `server.private_key_passphrase`,
`server.keyboard_interactive`, `server.host_key_fingerprint`,
`server.provision`, `provider_options`, and `sftp_relay`. Nothing in this
app runs a configuration-only record, and a run of a record that [runs over
SFTP](#a-record-that-runs-over-sftp) reads only the locator subset, with its
`options`, and the host-key pin, so each of the others is held unchanged for
the file Alcove runs (EXCHANGE_FILE.md, "What a consumer does with a setting it cannot
honor"). A credential in one of the positions below is held only as an `@path`
reference, never as a value:

- **Credential positions.** `server.password`, `server.private_key`,
  `server.private_key_passphrase`, the `bearer` and `password` of
  `server.provision.auth`, and the value of every key, at any
  depth under `provider_options`, whose part before any colon matches
  case-insensitively a key the SFTP option passthrough names as a credential:
  `password`, `passphrase`, `privateKey`, or `private_key`
  ([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#connectionprovider_options)),
  named by its dotted key path, each key cut after a colon.
  Every other `provider_options` key is transport tuning, a cipher list for
  one, and is held unchanged whether it is written as a value or an `@path`.
- **The rule.** A credential position holding anything but a string that begins
  with `@` is refused by the command-line import and by the export, naming the
  setting and never its value. A `provider_options` credential key that holds a
  colon is refused whatever its value. Stated limit: the same text written as a
  value rather than a key, as in `provider_options: {a: [password:VALUE]}`, is
  not recognized as a credential and is held as written. A position holding an
  `@path` is held and exported byte-for-byte. The browser never reads the file an `@path` names, and the
  configuration page names each setting written as one (the host-key pin and
  any other `provider_options` key included) with a warning that Alcove reads
  that file on the machine that runs the exported document.
- **Ordered maps and sets.** An sftp `provider_options` that is, or holds at any
  depth, a value other than a plain map, list, or scalar, which in YAML is an
  ordered map (`!!omap`) or a set (`!!set`), is refused by the command-line
  import, the export, the backup, and the restore, naming the setting and never
  its value (`providerOptionsNotPlain`). The command line refuses one as
  the whole of `provider_options`, and reads one below that as an empty map. A
  saved exchange holding one still opens. A date (`!!timestamp`)
  and binary data (`!!binary`) are scalars and are held, except in a credential
  position; the files this app writes hold the date as text and the binary data
  as a list of its byte values.
- **The limits of the check.** The check for a credential covers the
  positions listed above only. Text in these other settings is held, backed up,
  and exported as written, even where it holds a credential: `server.host`,
  `server.path`, `server.inbound_path`, `server.outbound_path`,
  `server.username`, the `host`, `path`, and `auth.username` of
  `server.provision`, any other `provider_options` key
  (`private_key_passphrase` among them), and the `about` block. An import with
  the key file refuses an sftp `server.host` that is not a plain address.

The command-line import and export apply one rule, measured off the locator arms,
the webrtc one as the record composer writes it with `allowed_relays`, plus
webrtc's `options` and the sftp held set (`apps/web/src/psi/managed/managedCommandLineDocument.ts`),
so neither leg holds a field the other would refuse.
A webrtc configuration's `connection.allowed_relays` is held in the stored
document as the file states it, an empty list included, and both exports
write it back unchanged, so an unedited import exports the file it read.

Beyond the allowlist, the command-line export writes a webrtc record's relay
registrar as `connection.relay_registrar` and its `ownRelay` as `turn`, `stun`
and `websocket_relay`, and the pair import reads them out of the document
into the record rather than storing them there
([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). The
document of a record that runs here holds none of them, and the backup import measures its document without
that exception, since the artifact holds the registrar in its own block. It
takes the document's own `stun` and `turn` lists instead
([What no backup is made of](#what-no-backup-is-made-of)).

#### A record that runs over SFTP

A record holding `sftpRelayUrl` runs over SFTP in this browser, through that
relay, attended or on a schedule. Three routes write one:

- **The save** an exchange page offers once its own SFTP run has completed
  (`manageExchange` in `apps/web/src/web/WebInviterScreen.tsx` and
  `AcceptorSaveOffer.tsx`), offered only after that run signed in. It writes the
  connection the run signed in over with no credential:
  `sftpConnectionWithoutCredential` keeps `server.host`, `server.port`,
  `server.path` or the `server.inbound_path` and `server.outbound_path`
  pair, `server.username`, `server.host_key_fingerprint`, the pin the run
  checked the server against, and the options `retain_files`,
  `lockless_rendezvous` and `timestamp_in_filename`, and drops every other
  field, the password and the run's other `options` included. It writes the relay the run
  dialed as `sftpRelayUrl`, not this browser's SFTP relay setting, which a
  later change does not carry into the record, and this party's `side` and
  the next secret the run's terms exchange derived, as a webrtc save does.
- **The [pair import](#importing-the-key-file-beside-a-configuration)** of an
  `alcove.yaml` on `sftp` with its `.alcove.key`, the inviter's file and the
  acceptor's alike. It writes the relay and side the operator gave and the
  document as read, without its `sftp_relay` line. A credential the file
  names is an `@path` on the command line's machine, which this browser does
  not read: it is kept in the document, so the command-line export writes it
  back, and runs here sign in with what the operator gives.
- **A backup restore**, which writes the backup's relay and side.

The record schema refuses a record holding `sftpRelayUrl` whose document
states `server.password`, `server.private_key` or
`server.private_key_passphrase` as anything but an `@path` reference, or which
holds `ownRelay`, `defaultRelayOn` or `relayRegistrar`.

**The sign-in.** A run signs in with the private key or password the operator
gives on the exchange's page, or with the one this browser holds for the
exchange, stored beside the record and never in it
([CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#a-saved-exchanges-sftp-sign-in)).
Holding one is the operator's choice, on at first. Saving an exchange after a
one-off run stores what that run signed in with where the operator keeps it, and
the other two routes store none, so a restored or imported exchange asks for
it. What removes it differs between the two ways its server can change:

- **An import** that replaces a stored copy keeps the copy's sign-in only where
  the server's host, port and username and the SFTP relay stay the same. The
  file can come from someone else, who could name a server of their own. The
  replace is refused where any of these, or the host-key pins, changed after
  the import's question was made, and the question is asked again where the
  sign-in changed so that it would say something else ([Replacing a saved
  copy](MANAGED_EXCHANGE_CUSTODY.md#replacing-a-saved-copy)).
- **An edit on the page** removes it only where the username changes, since it
  is the old account's. Here the operator types the change, and the sign-in goes
  to another server only once they have confirmed its key or replaced the
  exchange with an import that pins one.

An exchange an earlier build saved
may hold a key that build made for it, which its runs sign in with until the
operator replaces or forgets it.

**A run.** `openManagedSftpRunConnection`
(`apps/web/src/psi/managed/managedSftpRun.ts`) takes the sign-in given or
stored, decides the server's pin through `establishBrowserHostKeyTrust`
([SFTP_CONNECTION.md](SFTP_CONNECTION.md)), signs in through the
record's relay, and meets the partner in the exchange's folders. With neither
given nor stored it is refused before it dials
(`ManagedSftpSignInMissingError`). The document's
credential, where it names one, is not read. A record with a pin connects
against it. With none, a run started on the exchange's page asks with the
first-use dialog and stores the key the operator trusts with the record
(`persistManagedExchangeHostKeyPin`) before it signs in, and a scheduled run is
[held](#a-setting-no-run-can-use) before it dials.

**Changing its connection.** The exchange's page edits `sftpRelayUrl` and
`server.host`, `server.port`, `server.path` or the pair, and `server.username`,
each alone, through the local-fields write (`recordWithSftpSettings` in
`apps/web/src/psi/managed/managedRecordConnection.ts`). Nothing is
sent to the partner, who edits their own record.

- **One folder to a pair, or back.** The same write replaces `server.path` with
  the pair, or the pair with `server.path`, and sets the file handling that goes
  with it. For a pair it sets `options.retain_files`,
  `options.lockless_rendezvous` and `options.timestamp_in_filename` to `true`,
  as a pair [requires](FILE_SYNC_MODES.md#split-inboundoutbound-directories),
  and adds `-%Y%m%d%H%M%S` to an `options.peer_id` with no
  [field](FILE_SYNC_MODES.md#per-run-peer-id), since a run whose file names an
  earlier one used is refused. An id that would then pass 211 bytes with its
  fields filled in is first cut at its end, at a whole character. For one folder
  it removes the three, except `timestamp_in_filename` where the record holds a
  `peer_id`, which needs it, and leaves the `peer_id` as it is. Every other
  option stays, and an `options` block left empty is removed. A limit: the
  record does not say what a one-folder exchange set before it went to a pair,
  so going back turns off kept files, and drops an explicit
  `lockless_rendezvous`, or a `timestamp_in_filename` with no `peer_id`. The
  edits are derived from the stored record inside the
  store transaction, so a folder typed in a tab opened before another tab made
  the change is written with the form that tab shows, never as half of a pair.
- **The pins.** A write that names another host or port drops
  `server.host_key_fingerprint` with it, in the same transaction. A blank port
  is 22, so naming 22 changes nothing. Another relay, folder or username keeps
  the pins: the pin, not the relay, is what a run checks the server by.
- **The new server's key.** After such a save the page reads the new server's
  key through the relay without signing in and asks with the first-use dialog
  (`checkManagedSftpServerKey`). Where the operator declines, the
  record stays with no pin, and a control on the page asks again. While a run
  started on the page is under way, a save asks nothing and the control is
  withheld until the run has ended, since the run can have a question of its own
  about a key.
- **A changed key at the same server.** The control is on the page whether or not
  the record holds a pin, and always reads the key the server presents, through
  the relay and without signing in. It then reads the record again, and stops
  where the record's host, port, relay or pins changed meanwhile
  (`checkManagedSftpServerKey`). Where the key is one of the pins, it says so and
  writes nothing. Otherwise it shows the pins beside the presented fingerprint,
  and a yes makes that fingerprint the record's only pin
  (`replaceManagedExchangeHostKeyPin`). Inside the store transaction it writes
  nothing where the stored record no longer holds the host, port, relay and pins
  the question showed, except where it already holds that one fingerprint alone.
  The sign-in, schedule and secret are not touched. No run makes this write or
  asks this question. A limit: a server that presents several keys in turn needs
  all of them pinned. This control writes one pin; several come from the
  fingerprints typed for a run that was then saved, or from an import.
- **A run's pin is written only for the server it was read from.**
  `persistManagedExchangeHostKeyPin` takes the host and port the key was read
  from and writes nothing where the stored record names others, so a run or a
  question opened before the edit, in this tab or another, stores no key on the
  changed record.
- **A run under way** goes on with the settings it started with, as over webrtc.
  A run that has read the record and not yet its sign-in when the edit lands is
  refused before it dials: at the page as
  `ManagedSftpAccountChangedError`; on a schedule as a stopped attempt, whose
  next attempt reads the record again.

**The key exchange role.** Over SFTP the handshake role is assigned in the
exchange's folders, not read from `side`: the connection reports the role it
assigned, and the run passes it to `beginKeyExchange`. `managedKeyExchangeRole`
(`apps/web/src/psi/managed/managedExchangeRun.ts`) throws on an sftp record
whose connection reported none rather than falling back to `side`. The
rotation then follows the [persist-before-success
ordering](MANAGED_EXCHANGE_CUSTODY.md#persist-before-success-ordering) in that role: a responder writes
the [rotation-in-flight marker](MANAGED_EXCHANGE_CUSTODY.md#the-rotation-in-flight-marker) and keeps no
previous secret, and an initiator keeps `previousSharedSecret`. A run that
fails or is cancelled after the key exchange, other than by the partner's own
abort, writes the abort marker a one-off run writes, to the folder it writes to,
so the partner stops waiting.

**Its files.** A backup holds `sftpRelayUrl` in its `local` block and nothing of
the sign-in. The command-line export writes
the record's relay as `connection.sftp_relay`, which the command line reads and
does not dial, and the document's credential reference as stored. A record
whose document names no credential, as one saved from a run here does, exports
none of what it signs in with here, so the export writes
`connection.server.private_key: REPLACE_WITH_SSH_PRIVATE_KEY`
(`SFTP_PRIVATE_KEY_PLACEHOLDER`, `apps/web/src/psi/managed/managedCronExport.ts`),
which `alcove exchange` refuses before it connects, naming the field, until the
operator writes an `@path` to a key of their own there; the command-line panel
says so.

**The inviter's re-invite.** `canReinviteFromRecord` holds for an inviter-side
record that runs over SFTP here (`managedSftpRunTarget`). Its invitation's
endpoint is `reinviteSftpEndpoint`
(`apps/web/src/psi/managed/managedReinvite.ts`): the document's server `host`,
`port`, and `path` or directory pair, and the record's `sftpRelayUrl` as
`relayUrl`. It names no username, credential, or host-key pin. The invitation
states `inviterRetainsFiles` as the record's document does. It does not state
`lockless_rendezvous` on its own, so where the document sets
`lockless_rendezvous` without `retain_files`, a partner that accepts the
invitation afresh in the web app stops at the first contact with the
file-handling message, and has to set it in the command-line tool's
configuration and run the exchange there. The rotation the
re-invite stores names no coordination server, and
`applyManagedExchangeReinviteRotation` refuses one on an sftp record and
requires one on a webrtc record. The write keeps the document's connection
and the relay, and takes the fresh secret under every rule of a webrtc
re-invite: the secret compare, the run+rotate lock, and the [compare with the
record the invitation was composed
over](MANAGED_EXCHANGE_RUNS.md#a-re-invite-while-a-run-is-in-flight).

**The partner's take.** An acceptor-side record that runs over SFTP here
(`takesPartnerReinvite`) takes a fresh invitation from its partner in place.
The invitation reaches it three ways: pasted on the record's page, read on that page from an invitation file the operator chooses (`readInvitationFile`, under `MAX_INVITATION_FILE_BYTES`) into the same field, or opened on the accept page, which offers it as for [a webrtc record](#a-webrtc-record-taking-its-partners-invitation).
A file the browser cannot read, one past that bound, and one holding only whitespace are refused with the start page's text, and the field is left as it was.
The take is held until the page has read the field's text, which gives the pin note and says whether the partner signs; it is not held while a file is read.
Where the partner signs and the record does not, the take also waits until this party turns signing on, and one write stores the new secret and the signing setting.
A take started while a file is read uses the field's text from before the file, and the file's text then replaces the take's message.
The text is decoded as an invitation; under the run+rotate lock, taken
with `ifAvailable`, the stored record is read and narrowed.
The driver (`apps/web/src/psi/managed/managedReinviteAcceptDriver.ts`) then
compares the invitation's `sharedSecret` with that record: the record's
current secret is reported as already in use, and a secret whose
`deriveHistoryVerifier` value the record's `rotationHistory` holds is
reported as used before, and neither writes anything.
The invitation a record was saved from is in that history, since the deposit records its secret as retired.
Otherwise `readPartnerReinvite`
(`apps/web/src/psi/managed/managedReinviteAccept.ts`) decides, in this order:

- an invitation past its `expires` is refused;
- an endpoint on another channel is a new exchange;
- an invitation an accept would run in retain mode (`invitationRequiresRetainedFiles`: it declares `inviterRetainsFiles: true`, or its endpoint names a directory pair) where the document's `retain_files` is not on, or the reverse, is a new exchange, since a run against a partner in the other mode stops at the hello;
- linkage terms that `compareTerms` finds different from the record's, with
  the partner-deduplicate expectation the run derives from the record and
  `payload.send` stated from the document's `metadata` as the run states it,
  in place of any list the document holds
  (`termsStatingDeclaredPayloadSend`), are a new exchange. This is the run's own terms predicate, so an invitation the
  run would meet as a terms change is never taken;
- an `inviterSigningFingerprint` other than the document's
  `signing.partnerFingerprint` is a change of the partner's signing
  fingerprint, which writes nothing until the operator confirms it (below);
- otherwise the record takes it.

Taking writes, through `persistManagedExchangeAcceptedReinvite`, the
invitation's `sharedSecret` and an `expires` that is the earlier of the
invitation's and the record's `tokenMaxAgeDays` bound, and resets every field
a re-invite resets: the previous secret, `lastRun`, the rotation-in-flight
marker and the standing condition are cleared, and the retired secret's
history verifier is added. Nothing else of the invitation reaches the record but the partner signing pin below:
the document, including its server, path and host-key pin, the relay, the label and the schedule are kept as stored. Where the
invitation's server, folder or relay differ from the record's, the page names
which and says the exchange keeps its own. The write
refuses a secret other than the one the read held, writing nothing.
It then refuses, writing nothing, a document whose `linkageTerms`, `metadata` or `expectedPartnerDeduplicate` differ from the ones the invitation was checked against, since a write of any of them takes no lock.
A new exchange is not written: the page offers the invitation to the accept
flow, which saves it as a new record.

**The partner signing pin on a take.** The take's one write stores the pin
with the secret, so neither is stored without the other:

- An invitation stating the fingerprint the record holds, or one where the
  record holds none, stores it as `signing.partnerFingerprint` where the
  document signs in certificate mode, as an accept of the invitation pins it.
  A document that signs nothing stores no pin.
- An invitation stating another fingerprint is shown to the operator with
  both fingerprints and the step to check the change with the partner, and
  nothing is written. A confirmed take reads the record again under the lock
  and takes the invitation only where the record still holds the fingerprint
  the operator was shown and the invitation states the one the operator
  confirmed; otherwise it shows the change again. Its write refuses a record
  holding another fingerprint than the one the confirmed change replaces,
  and stores the invitation's fingerprint in the pin's place in either
  signing mode.
- An invitation stating no fingerprint leaves a pin the document holds as it
  is: the rotation states no pin field, and the take reports the pin as
  kept. An invitation cannot remove
  the pin by itself, so a run still refuses a partner presenting another
  certificate at the terms exchange, before it sends any records. Before the
  take, the page shows a note, with nothing to confirm, saying the invitation
  names no fingerprint and the exchange keeps the one it has on file.

The page states the replaced or kept pin with the taken invitation.

A limit: the used-before check reads the history as stored, and a write prunes an entry once its `expires` has passed.
A taken invitation's entry holds the bound the record held for its secret, the earlier of the invitation's `expires` and the `tokenMaxAgeDays` stamp.
So an invitation whose own lifetime outlasts the exchange's `tokenMaxAgeDays` is recognized as used only until that entry's bound, and taking it again after that replaces the working secret with one the partner no longer holds; the next run fails, and the recovery is another re-invite.

**The command line's take.** `alcove accept` takes an invitation into a kept configuration and the key stored beside it, the key file or the secret its `key_store` names, by the rules of the partner's take above (`apps/cli/src/keptConfigurationTake.ts`, [Taking a new invitation into a kept configuration](../CLI.md#taking-a-new-invitation-into-a-kept-configuration)).
It refuses, writing nothing, the secret the key holds, a secret whose `deriveHistoryVerifier` value the key's `rotationHistory` holds, and an endpoint on a channel other than the configuration's.
It also refuses linkage terms that the configuration's reconcile or `compareTerms`, with the configuration's `expectedPartnerDeduplicate`, finds different.
Both state `payload.send` as the columns the configuration's `metadata` sends, as the run and the web take do, where the configuration leaves it unset or the `metadata` sends every column the invitation requests (`termsStatingPayloadSendForRequest`): an invitation requesting exactly those columns is taken, and one requesting fewer is refused, whatever `payload.send` lists.
Where the invitation requests a column the `metadata` does not send, both keep a `payload.send` the configuration states: an invitation requesting exactly the stated columns is taken, and the acceptance names each one the `metadata` does not send and stops before any run; any other is refused.
Both also keep it where the invitation states no `payload.receive`, which the reconcile refuses, and where no payload moves to the partner (`payloadSendStatedFromMetadata`), where a run states it as written too.
A limit: where the invitation states another `algorithm` too, the refusal can name the algorithm alone, and `alcove accept` run again after that edit is then refused over the columns, with the step that clears it.
Where the configuration holds no `metadata` and the acceptance is given no input file, it names every requested column, since the next `alcove exchange` sends none and is refused at the terms exchange.
The reconcile (`diffLinkageTerms` in `apps/cli/src/config/reconcileDiffs.ts`) is otherwise stricter than `compareTerms`: a payload list only one side states differs, except an unset `payload.send`, or a `payload.receive` the invitation states no `send` for, where `compareTerms` takes the two.
A completed run fills the inviter's `payload.receive`, or the acceptor's, so a re-invite after one meets both cases.
It writes the invitation's `sharedSecret`, an `expires` that is the earlier of the invitation's and the configuration's `token_max_age_days` stamp, and a `rotationHistory` with the retired secret's verifier added; the previous secret, the rotation-in-flight marker, and the pending relay registration are not kept.
An invitation whose `inviterRetainsFiles` is true also writes `true` into each of the connection's `retain_files`, `lockless_rendezvous` and `timestamp_in_filename` not already `true`, as a fresh acceptance of it does (`retainModeSettingsTaken` in apps/cli); a take never turns retain mode off.
A server, folder, SFTP relay, or coordination server the invitation names differently is named on the confirmation, and the configuration keeps its own.
Where the acceptance runs the exchange, the run is `alcove exchange`'s on the configuration the take wrote, with two limits.
The confirmation does not name the run's sends to the operator's own servers: the wake call to the configuration's `server.provision` endpoint, with its credential, and the SFTP sign-in; the invitation changes neither.
A partner presenting at the terms exchange a `deduplicate` other than the one its invitation stated meets `alcove exchange`'s terms-change handling, not the invitation binding the URL-driven acceptance refuses it by: the run stops before any key moves and writes the partner's terms beside the configuration, encoded under the taken secret, for `alcove terms apply`, a file the confirmation does not name.
It differs from the web take in these ways:

- The partner signing pin follows the command line's acceptance rule: an invitation stating a fingerprint writes it as `signing.partner_fingerprint`, and the confirmation names both where it replaces a different one.
- The confirmation also names the configuration records every command-line acceptance of a kept configuration refreshes, `expected_partner_deduplicate` and `connection.invitation_relay`, and the take writes them.
- The configuration and the key are two files. The records are written first and the key last, once a read of the key finds the secret the acceptance read; where the key write fails, the configuration is written back as it was read. A key file's read is not a lock, so a run that replaces the key between that read and the write is overwritten; a Vault secret's write is a check-and-set against the version the acceptance read.

#### A webrtc record taking its partner's invitation

An acceptor-side record on a webrtc connection that holds a secret (`takesPartnerInvitationInPlace`) takes a fresh invitation from its partner in place.
It goes through the driver, the reading, the refusals, the pin handling and the write of [the partner's take](#a-record-that-runs-over-sftp), with these differences.

- **Where it is offered.** The invitation is not pasted on the record's page.
  Once the accept page has decoded a webrtc or sftp invitation, on a build other than the console, it reads the stored records and offers the invitation to each one that `savedExchangesForInvitation` (`apps/web/src/psi/managed/managedReinviteAcceptDriver.ts`) returns.
  That is a record that takes an invitation in place, whose connection is on the invitation's channel and whose terms `compareTerms` finds no difference in, as the take reads them (`partnerReinviteMatchesRecord`), and whose current secret and `rotationHistory` do not hold the invitation's secret.
  An invitation whose `inviterRetainsFiles` is true is offered to no record, since every take refuses it.
  An entry that does not parse is skipped, and a store that cannot be read offers nothing.
  The first record returned is chosen first.
  A limit: the page reads whether a record signs when it lists the record, so where signing is turned off in another tab after that, the take leaves the exchange unsigned, and a partner that signs refuses each run until signing is turned on again under **Signed receipt** on the exchange's page or the partner stops signing.
- **How a record is found.** The invitation states no record id, so the match is on terms alone. Where several records match, the operator chooses one; the operator may also accept the invitation as a new exchange.
  The take reads the chosen record again under the run+rotate lock, taken with `ifAvailable`, or queued once the offer's stop control has stopped this window's waiting run, and the in-use and used-before refusals are made there, whatever the offer read.
- **The connection.** The rotation states the invitation's endpoint as `webrtcEndpoint`. `applyManagedExchangeAcceptedReinvite` requires one on a webrtc record and refuses one on an sftp record.
  The write replaces the connection's `server` and `invitationRelay` with the ones `connectionFromLocator` expands from that endpoint, and drops `invitationRelay` where the endpoint names no relay, as the deposit after an accept of the invitation stores them.
  The rest of the connection, `allowedRelays` included, and `ownRelay`, `defaultRelayOn`, the label, the schedule and `tokenMaxAgeDays` are kept. The page names the coordination server or relay that changed.
- **The relay registration.** On a record naming a `relayRegistrar`, the write stores the [pending relay registration](MANAGED_EXCHANGE_CUSTODY.md#the-pending-relay-registration) with the reason `"reinvite"`. Under the same lock, the driver then registers the fresh secret's relay key, signed with the replaced secret's (`registerReinvitedManagedRelayKey`). The take stands whatever the registrar answers.

#### Role: a local `side` field, not the document

The record's local `side` field (`"inviter"` \| `"acceptor"`) dispatches a
re-run to the right rendezvous flow: the web selects its role by **which
function runs** -- `listenAsInviter` or `dialAsAcceptor`
(`apps/web/src/psi/transport/rendezvous.ts`), each hardcoding its peer-id derivation
label and its handshake role (the inviter is the `"responder"`, the acceptor
the `"initiator"`). The document's `connection.role` field is not
used for this: no web path reads it, and the record does not change that -- the
document is persisted untouched. The field is not inert everywhere, which is why
the local `side` is not redundant with it: on the CLI, `role` is what a webrtc
run derives its own rendezvous peer id from, and `alcove exchange` refuses a
webrtc connection that has none (`apps/cli/src/run/prepare.ts`). A document the
web composes has no `role` at all -- the locator expansion writes only
`host`/`port`/`path` (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md)) -- so the side a
browser record runs is knowable only from `side`.

On the webrtc re-run path the document's `server` locator is what both
sides' later runs reach. Each record saved the `host`, `port` and `path` of
the invitation: the acceptor's from the invitation it accepted or last took
in place, the inviter's from the invitation it created or last re-invited
with. Every
re-run reaches that address and no other -- not the page's location, not its
own deployment's setting -- so two parties on different deployments keep
reaching each other. The operator changes
the address under Connection settings on the exchange's page, held to the
validation below; the partner's record keeps its own copy. The acceptor dials the
address and the inviter registers there. Before any
connection, including a relay registration, the saved address goes through the
validation a fresh invitation's endpoint gets: the invitation endpoint schema,
the host and path refusals, and the dial's port and scheme defaults (see
[WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#the-browser-partys-own-signaling-address)).
An address failing it refuses the run with a message naming the exchange, and
the same record refuses identically at every later run, so a scheduled window
does not retry it. The other connection field a re-run reads is an acceptor's
`invitation_relay`.

An inviter's re-invite names the address the record saved, after the
validation a re-run applies; a saved address failing that validation refuses
the re-invite before anything is minted. The write that stores the fresh
secret writes that endpoint's `host`, `port` and `path` as the document's
`server`, so the inviter's later runs register where the partner's accept of
the re-invite dials. An address edited while the invitation is being composed is
[composed into it again](MANAGED_EXCHANGE_RUNS.md#a-re-invite-while-a-run-is-in-flight).

#### Versioning: a stored record is migrated on read

A stored record is partner state under the compatibility policy (see
[RELEASES.md](../RELEASES.md#compatibility-policy)), so an app upgrade does not
invalidate it:

- **Read.** A reader migrates a record at an earlier `schemaVersion` into
  memory through the steps of `MANAGED_EXCHANGE_MIGRATIONS`
  (`apps/web/src/psi/managed/managedExchangeRecord.ts`), and leaves the stored
  value as it is.
- **Write.** The record is written at the current version by the next store
  write that changes it -- a run's outcome, a rotation, an edit -- and never by
  a read.
- **Failure.** A migration that fails leaves the stored value unchanged and is
  refused naming the version found, the current version and the cause, never a
  value the record holds. The refusal is a read failure like any other: the
  attended list routes to its read-failed recovery surface, and the unattended
  read skips the entry. That surface shows the refusal in the record's row.
  Each row of that surface whose record and sibling entry both parse opens its
  exchange, whose page reads its own record (`getManagedExchange`); a row whose
  record or sibling entry does not parse does not open.
- **Later.** A record at a later `schemaVersion` than this build's means this
  page is behind the build that wrote it, not that the record is damaged. The
  read-failed surface names the record as a newer version's and states the
  reload, and offers no remove for it. It also states the case where a reload
  shows the same record: the record opens once the newer version is back.
- **The table.** It has eight steps, each to `alcove-managed-exchange/v14`.
  One, from `alcove-managed-exchange/v4`, adds `signingIdentity` in its none
  form, since a v4 record signs nothing. Production builds wrote
  `alcove-managed-exchange/v7`, `alcove-managed-exchange/v8`,
  `alcove-managed-exchange/v9`, `alcove-managed-exchange/v10`,
  `alcove-managed-exchange/v11`, `alcove-managed-exchange/v12`, and then
  `alcove-managed-exchange/v13`, and
  every record at any of them is a v14 record, so the other seven steps, from v7,
  v8, v9, v10, v11, v12, and v13, move the version alone: such a record reads as the
  same v14 record, one before v12 with no column allowed to be blank, and is
  written at v14 by the next store write that changes it. v9 took a literal of its own because it admits
  what a served reader refuses or drops: an SFTP record that runs here naming
  its credentials by `@` reference, which a v8 reader refuses, and the
  `sftpRelay` of a configuration-only SFTP record's connection, which a v7 or
  v8 reader refuses or drops. v10 takes a literal of its own because it admits
  the `partner-channel-not-reliable` value of `lastRun.failureKind`, which a
  v9 reader refuses, and the `common_id` type in its document's linkage terms or
  metadata, which a v9 reader refuses too. v11 takes a literal of its own
  because it admits the `shared-name` and `message-write-unconfirmed` values of
  `lastRun.failureKind`, which a v10 reader refuses. v11 also takes `lastRun.turnKeyFailure`, with no literal of its own. v11 also takes
  `lastRun.oversizedInput`, with no literal of its own. v11 also takes
  `lastRun.missingInput`, `lastRun.appNotRunning`, and `schedule.missCauses`,
  with no literal of their own. v11 also takes the
  `sftp-connections-refused` value of `lastRun.failureKind`, with no literal of
  its own. v11 also takes the `partner-data-unusable` and `other-run-files`
  values of `lastRun.failureKind`, and `lastRun.filesIgnoredPastAgeMs`, with no
  literal of their own. v11 also takes the `no-direct-connection` value of
  `lastRun.failureKind`, `lastRun.noDirectConnectionRelay`, and
  `lastRun.defaultRelayOff`, with no literal of their own. v12 takes a literal
  of its own because it admits the `matching-column-blank` value of
  `lastRun.failureKind` and `allowedBlankColumns` in the document, each of
  which a v11 reader refuses. v13 takes a literal of its own because it admits
  `lastFourOnly` in an entry of `lastRun.blankColumns`, which a v12 reader
  refuses. v13 also takes the `sftp-sign-in`, `sftp-sign-in-key-unusable` and
  `sftp-sign-in-missing` values of `lastRun.failureKind`, with no literal of
  their own. v14 takes a literal of its own because it admits the
  `sftp-server-key-changed` value of `lastRun.failureKind`, which a v13 reader
  refuses, with its `lastRun.changedServerKey`. v14 also takes the
  `sftp-sessions-cut-off`, `sftp-server-sent-too-much` and
  `file-handling-mismatch` values of
  `lastRun.failureKind`, and `lastRun.fileHandling`, `lastRun.stoppedAtTerms`, and
  `lastRun.matchedRecords`, with no literal of
  their own. A served reader names a
  record at a later version as a newer version's rather than an unreadable one.
  Every literal before v4 is a development one with
  no step. Staging builds wrote `alcove-managed-exchange/v5` and
  `alcove-managed-exchange/v6` before the record was folded back to v4, and
  no step leads from either: a record at one is refused as a failed
  migration, not named as a newer version's.

**The version rule.** `0.9.0-beta.1`, the first published release, shipped
`alcove-managed-exchange/v4`. Production deploys from each push to `main`
([infra/hosted/README.md](../../infra/hosted/README.md#deploying-to-cloudflare-pages)),
so a version reaches users without a tagged release, and the rule follows the
versions production has served. From that release on:

- **A change a served page would refuse moves the version.** Any change to the
  record that a page production has served would refuse, a new value in a field
  the record already holds included, moves `schemaVersion` past every version
  production has served. A migration step leads from each served version, one
  that changes only the version where the change adds no member. The older page
  then names the record as a newer version's, as Later above states: it states
  the reload and offers no remove. Raising a number's maximum is the exception:
  it moves no version, and an older page refuses a record holding a value above
  its own maximum as one it cannot read: it offers that record's remove, not the
  reload, and does not name the setting.
- **A version production has not served absorbs later changes.** A version
  only staging or a development build wrote takes them without a literal of
  its own.

Production served v4 from that release, then v7, v8, v9, v10, v11, v12 and v13.
A document stored at v9 or later can hold a
`partnerPredecessor` in its signing block, which a reader ignores
([The partner's pin](#the-partners-pin)).

The persisted document inside the record states its own format version and is
read under the exchange file's policy (see
[EXCHANGE_FILE.md](EXCHANGE_FILE.md#versioning-and-compatibility-policy)).
A `signing.mode` of `session-derived` in it, or in a backup's embedded document,
is read as `none` with the rest of the document unchanged, since no run signed
in that mode. An imported `alcove.yaml` stating the mode is refused.

The shape grows the same way: a schema revision adds its fields under a new
`schemaVersion`, required on that new shape, rather than as optional,
structurally always-absent placeholders on the version already stored, and adds
the step that moves the version before it.

`heldAppUpdate` and `defaultRelayRefusal` are the two exceptions, both in the
`alcove-managed-exchange/v4` shape with no version of their own:

- **Absent on read.** A v4 record stored by a build that predates either field
  lacks it, and a reader takes the absent field as its none form, since that
  build recorded no held update and no refusal.
- **Older build.** A v4 build that predates them reads past both and drops them
  at its next write of the record. Each holds only what the exchange's page
  states about the last scheduled window, so the drop loses that statement and
  nothing a run reads.

A step carries the standing condition over,
since a migration that dropped it would be a fourth way to clear a
condition, and only the [three clearers](MANAGED_EXCHANGE_RUNS.md#the-standing-condition) may. After the steps, the read drops the
answer [an earlier build's hold](MANAGED_EXCHANGE_RUNS.md#a-record-an-earlier-build-put-on-hold) stored
on it. A version no step can carry the condition
from has no step, so its record is refused whole, no surface renders an
invitation control over a record that does not load, and re-establishing the
exchange is the delete-and-re-invite. A page running older code than the record
it reads refuses the record rather than reading it as unanswered.

#### Local settings of the document

Six settings of the stored document are this party's alone: `includeOwnColumns`
(which of its own columns its result file holds), `includeMatchingKey` (whether
that file ends with the `matched_on_key` column), `allowedBlankColumns` (which
columns of its input a run may find blank,
[EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#allowed_blank_columns)), `csvDelimiter` (how its input
file is read and its result file written), `retentionDisposition` (the note
filed with its exchange record), and a webrtc connection's `allowedRelays` (the
relays its runs may use, the command line's `connection.allowed_relays`). None
is a linkage term -- none is sent,
cross-validated, or folded into the agreed-terms hash (see
[EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#retention_disposition)) -- so
each is a local field the operator edits in place, on a runnable record and a
configuration-only one alike, without a re-invite.

- **One write.** The edit goes through the same field-scoped local-fields write
  as `label` and `tokenMaxAgeDays`, and the edited document is re-validated
  through the shared schema: a delimiter the schema refuses, an allowed relay
  off the library's entry form, an own-columns
  choice on a count-only exchange, or a matched-key choice on terms that leave
  this party no key to name, fails the write and nothing is stored.
- **Only what changed.** A save writes a setting only where the operator changed
  it, so a document that is not edited keeps each setting as it stated it -- an
  absent `csvDelimiter` stays absent rather than becoming a comma. Clearing the
  own-columns choice, the matched-key choice, every column allowed to be blank,
  the retention note, or the allowed relays drops the field; a changed delimiter is written as the value
  chosen, and changed allowed relays as the entries typed, each normalized as
  the library normalizes an entry. A change is told against the settings the form was
  typed over, so a setting another window saved since then stays, and where both
  changed one setting the last save wins. The label, the token age, each field
  of the schedule, and each of the Connection settings are saved the same way;
  a schedule another window turned off stays off unless this save turns one on.
- **Allowed relays.** The library's entry rule is their only bound. An empty list
  keeps no TURN url, so the record's runs use no relay;
  the editor shows it as a line stating so, a save leaves it while the field
  stays empty, and entered relays replace it. While the
  document holds a list, empty or not, the editor offers a control that
  removes it: a save after it drops the field, so the record's runs use
  every relay they list, and opening the field before the save restores the
  stored list.
- **Offered where it acts.** The own-columns control is offered only where the
  terms give this party a result file (not on a count-only exchange, and not
  where `output` gives it none); elsewhere a save leaves the stored value as it
  is. The matched-key control is shown disabled, with the reason, where `@alcove/linkage-terms`'s
  `matchingKeyUnavailableReason` finds the terms leave this party no key to name
  (a count-only exchange, a `single-pass` one, or `output` giving it none); there
  too a save leaves the stored value as it is. The "May be blank" checkbox is
  offered for the columns `lastRun` holds in `blankColumns` and for those the
  document allows, since the editor does not read the input file. The allowed-relays control is
  offered only on a webrtc connection; elsewhere a save leaves the connection
  as it is. On a webrtc connection it is shown where the document holds a
  list, where the field holds text, or where the record's runs list a TURN
  or WebSocket relay url for the list to keep or leave out: a browser-run
  record's as `runListsRelay` reads them, in
  `apps/web/src/psi/transport/runRelayPlan.ts`, and a configuration-only
  record's as `@alcove/relay`'s `selectRunRelay` lists them; hidden, a save leaves the
  connection as it is.
- **What reads them.** The next run takes the edited document: it reads its input
  and writes its result by `csvDelimiter`, composes its result under
  `includeOwnColumns` and `includeMatchingKey`, goes ahead over a blank column
  `allowedBlankColumns` names, and writes `retentionDisposition` into the exchange record it files. The command-line export and the export artifact hold the edited
  document.
  Each run, and each re-invite, applies the record's `allowedRelays`, as
  [RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#the-invitations-relay-locator) states the
  setting. A record that holds no `allowedRelays` applies no restriction.
- **A changed delimiter re-reads the file.** Before a changed delimiter is saved,
  the input file in the stored `workingDirectoryHandle` is read with it and the
  columns it yields are graded against the agreed terms, as the run-start input
  guard grades them; the save waits for that read, and the editor states the
  result. The read queries the folder's read grant and never prompts for it, and
  only the column names are kept. A file it cannot read, or columns short of an
  agreed key, is stated as a warning and does not block the save: the operator
  may be about to replace the file. A record with no usable folder has nothing to
  re-read, and its next run reads the file under the new delimiter.

At setup the offer to save an exchange as recurring authors `retentionDisposition`
beside the label and the max-age policy; `allowedRelays` starts as the
Allowed relays set on the review of the invitation this party accepted or
created, absent where none are set; the other four come from the setup's own
file and columns steps.

#### Edit-time re-derivation of `expires`

The `tokenMaxAgeDays` policy is a local field an operator may edit in place
(distinct from a run rotation or a re-invite). Editing it re-derives `expires`
conservatively, under one normative constraint: **an edit never moves `expires`
later**. The bound is a stored-credential exposure bound, so an in-place edit --
which does not rotate the secret -- must not stretch that credential's usable
life; a longer policy set by an edit takes effect only at the **next rotation's**
write-back, which restamps from the real advance instant.

The derivation needs the last-advance anchor -- the creation deposit, run
rotation, or re-invite the current `expires` was stamped from -- but that instant
is not persisted (the record holds only the resulting `expires` and
the policy). It is **reconstructed** as `current expires - previous
tokenMaxAgeDays`, exact whenever a **reconstructable bound** exists: a prior
policy and a parseable current `expires` together. The arms discriminate on that
bound-existence, not on policy-existence, so the import-reachable state
{`tokenMaxAgeDays` present, `expires` absent} -- a record with a policy but no
stamped bound -- falls to the edit-instant anchor exactly as an add-where-none
does, because there is no bound to reconstruct an anchor from. The new bound is
then:

- **Edit with a reconstructable bound in force** (a prior policy and a parseable
  current `expires`). `min(reconstructed anchor + new days, current expires)` --
  so a shorter policy recomputes an earlier bound from the anchor, and a longer
  policy keeps the current bound (the `min` floors it there, never moving
  `expires` later).
- **Edit with no reconstructable bound** -- no prior policy, or a policy but no
  parseable `expires` (the {policy present, bound absent} state, and the corrupt-
  `expires` case). No bound to reconstruct an anchor from, so the anchor is the
  **edit instant**: the bound is `edit instant + new days`. Where a parseable
  `expires` is stamped without a policy (the {policy absent, bound present}
  state, which a key-file import can leave), the bound is floored at it,
  `min(edit instant + new days, current expires)`, so this arm never moves
  `expires` later either. Introducing a bound where none was in force only
  tightens (unbounded to bounded).
- **Clearing the policy.** Keeps the current `expires`. A clear is an unbounded
  lengthen, so like any lengthen it takes effect at the next rotation's
  write-back, which with no policy clears the bound.

A save that leaves the policy as it stands is not an edit of it, and leaves
`expires` unchanged: a `null` on a record with no policy, or the stored number,
re-derives nothing.

A computed bound past the representable date range clears rather than storing a
nonsense value: an edit that refuses to extend a credential must never harden a
bounded secret into an unbounded one on a bad stamp, so clearing is the
conservative outcome (re-invite recovers a mistaken clear). The schema's day-count
cap makes this unreachable through the UI; the rule holds for a schema-bypassing
caller.

The decoupling has a real consequence, always in the **safe** (never-later)
direction. After a lengthen keeps the current bound, the reconstructed anchor no
longer matches the real advance instant: `current expires - new (longer) days`
lands **earlier** than the true anchor. A re-invite whose invitation expires
before the policy's stamp leaves the same offset: the reconstructed anchor lands
earlier than the re-invite. A subsequent shorten therefore computes
from that earlier reconstructed anchor and can land a bound sooner than a run
rotation would have -- strictly the conservative direction, and recoverable by
re-invite if it lands an already-lapsed bound (the standing recovery for a lapsed
`expires`). The implementation of this derivation is
`apps/web/src/psi/managed/managedTokenAgeEdit.ts`.

Limit: shortening the policy while a re-invite's setup secret is pending can
end that secret at once. Its `expires` is the invitation's, an hour out by
default, and a shorten moves it back by the days removed, since the record
keeps no instant at which the secret was written. A further re-invite recovers.

#### Recording a run outcome

The outcome entry a run or a missed window records in `lastRun` and `recentRuns` (its outcomes, failure kinds and other members, where a failure is shown, and which entry the store keeps) is specified in [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#recording-a-run-outcome).

#### The partner's pin

The document's `signing.partnerFingerprint` is the partner's pin, and the
record holds one. No run replaces a pin on file: a partner presenting another
certificate is refused ([SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#changing-a-signing-key)).
It is written by:

- **A first contact.** A run of an exchange holding no pin stores the
  fingerprint of the certificate the partner presents, before the run goes on.
- **A trust of a refused certificate.** The operator's control on the
  exchange's page replaces the pin with the fingerprint the refusal stated.
- **A take of the partner's invitation** that states another fingerprint, after
  confirmation ([A record that runs over SFTP](#a-record-that-runs-over-sftp)).
- **An import** that replaces the stored document, which takes the imported
  file's pin.

A document Alcove 0.9.0-beta.2 stored, and the document in a backup it wrote,
can also hold `signing.partnerPredecessor`, a fingerprint an earlier pin had.
It is a [removed setting](EXCHANGE_FILE.md#removed-settings): a reader ignores
it, whatever its value within the limits stated there, and the next store
write that rewrites the document leaves it out.

#### A refused terms change

What is written when a partner's changed linkage terms are met at the terms exchange, and how a kept proposal is applied or declined, is specified in [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#a-refused-terms-change).

#### A terms update

How a runnable record changes the columns it sends between runs, and how it makes a terms update and applies a partner's, is specified in [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#a-terms-update); how it changes what it matches on, in [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#changing-what-an-exchange-matches-on). Neither moves `schemaVersion`.

#### The standing condition

What raises and clears the `standingCondition` field, and the tier it supplies, is specified in [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#the-standing-condition).

#### The suspected-compromise answer

What the two-outcome gate's "No, or I'm not sure" answer does is specified in [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#the-suspected-compromise-answer).

#### A record an earlier build put on hold

How a record on which an earlier build stored that answer is read is specified in [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#a-record-an-earlier-build-put-on-hold).

#### A re-invite while a run is in flight

What a re-invite does while a run holds the record's run+rotate lock is specified in [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#a-re-invite-while-a-run-is-in-flight).

### The schedule object

The optional `schedule` object, the run window it defines, the run bookkeeping that counts missed windows, and the scheduled lines and command rules of the command-line export (its mount paths and its PowerShell and pasted-text quoting) are specified in [MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md).

### Re-supplied each run

These are never persisted in the record. They are supplied at each run -- by
the scheduled runtime, or by the operator on an attended run.

| Input | Why it is not persisted |
| ----- | ----------------------- |
| The input file's contents | Never persisted -- the record holds a pointer to the folder the file stands in at most (`workingDirectoryHandle` above), never content. The file is read in the browser at each run, exactly as the one-shot flow reads it. Nothing from it leaves except in the exchange's encrypted messages to the partner, which neither the coordination server nor a relay can read (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#invitation-contents-and-confidentiality)). See [The input file each run](../MANAGED_EXCHANGE.md#the-input-file-each-run). |
| A connection credential | For an exchange set up, accepted, or saved in this app, the persisted document's connection block is composed without one (see [The connection block](#the-connection-block-credential-free-by-composition)). An imported SFTP configuration may name a credential's file by `@path`: the record holds the path, and this browser does not read the file. The import refuses a credential written as a value in the credential positions listed there; the record holds one written in a setting its limits name. |
| The live rendezvous / peer id | Derived fresh each run from `sharedSecret` under the label the local `side` field selects (see [Derived, never stored](#derived-never-stored)); storing it would duplicate a value that changes with every rotation. |
| The session key and AEAD keys | Ephemeral per run; derived by the handshake and discarded after. Never persisted. |

## Custody of the secret and the exports

The secret as a linear resource (the single-owner invariant, the persist-before-success ordering, the rotation-in-flight marker, the pending relay registration, and what the exports write) and the export artifact, with the backup and import markers and the reconciling of an import, are specified in [MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md).

## Derived, never stored

Two per-run values are always derived from the persisted `sharedSecret` and never
themselves persisted, so persisting the secret is sufficient to reconstruct them
and there is no second value to keep consistent with it:

- **The rendezvous peer id.** Derived from the decoded secret under the role
  label the local `side` field selects; the construction is specified in
  [KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation). Because it
  derives from the secret, it changes with every rotation, so it cannot be a
  stored field -- storing it would strand a stale id after a rotation.
- **The rotated replacement secret.** Derived from the key-agreement output and
  both parties' random values, not from the key-exchange session key
  (see [SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md)). It is written into
  `sharedSecret` by the [persist-before-success step](MANAGED_EXCHANGE_CUSTODY.md#persist-before-success-ordering); the derivation itself
  is the library's.

The rule has one exception, the `rotationHistory` verifiers. Each is derived
from a secret the record no longer holds, so it cannot be derived again and no
stored value has to be kept consistent with it.

The managed record introduces no new KDF, info string, or salt: it persists the
same 32-byte secret the invitation and rotation already define, and every
derived value uses the labels those constructions hold. The record's own at-rest hygiene
(see
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges))
is a secondary control layered over that secret, not a change to how it is
derived or rotated.

## The accounting of disclosures

The accounting of disclosures (the store of the exchange records an exchange's runs have produced, when an entry is written, what it holds and for how long, what an exchange-record version bump does to a stored accounting, and the note of a run whose record was not filed) is specified in [MANAGED_DISCLOSURE_ACCOUNTING.md](MANAGED_DISCLOSURE_ACCOUNTING.md).

## The parked results of a scheduled run

The results a scheduled run writes into the working folder or parks in this browser (what an entry holds, its size bound and retention, and what it discloses at rest) are specified in [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#the-parked-results-of-a-scheduled-run).

## The between-visit notification opt-in

The operator's opt-in to OS notifications about scheduled runs (see
[MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#the-between-visit-notification)) is
a **device preference**, not record state. It is stored in origin-local
`localStorage` under `alcove-between-visit-notifications`, holding the literal
`on` and nothing else; any other value, an absent key, and storage that refuses
the read alike mean not opted in. It **MUST NOT** enter the record, a local
sibling keyed by record `id`, or the export artifact: it says nothing about an
exchange, and a device that imports one decides for itself.

What a notification says is derived at the moment it is raised, from the record
and its local state as the window left them, which the next visit's failure
reading also reads. No status of its own is persisted: whether a state has
already been announced is held **only** in the running app runtime, so a
relaunched runtime can raise a standing state's notification once more and no
stored field can disagree with the bookkeeping the next visit reads. The
notification of a window passed while [a setting holds the
runs](#a-setting-no-run-can-use) is derived from that setting instead.

An absent Notification API, a refused permission, and a failing show each
produce no notification and no error; an installed runtime with no
service-worker registration shows the notice through the page's own
`Notification` constructor instead.

## See also

- [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md) - the guide to running a recurring exchange in the web app: saving, scheduled runs, installing, the input file, moving between devices, recovery, and deleting
- [managed-exchange-design.md](../notes/managed-exchange-design.md) - the design rationale: who it serves, the automation goal and platform envelope, the durability contract, the single-owner invariant, the desync story, and the moment-anchored backup surfaces
- [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges) - the browser at-rest threat model for the persisted secret: the primary controls, the rollback and metadata-at-rest analyses, and the egress-hardening limits
- [EXCHANGE_FILE.md](EXCHANGE_FILE.md) - the exchange-file artifact and the credential-free endpoint locator the record composes from
- [SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md) - the shared-secret rotation construction
- [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md) - what a run stores: its outcome entry, a refused terms change and a terms update, the standing condition, and the parked results of a scheduled run
- [MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md) - the schedule object, the run window, catch-up on wake, and the command-line export's scheduled lines and command rules
- [MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md) - the custody of the stored secret: the single-owner invariant, the persist-before-success ordering, the export artifact, and the reconciling of an import
- [MANAGED_DISCLOSURE_ACCOUNTING.md](MANAGED_DISCLOSURE_ACCOUNTING.md) - the accounting of disclosures: the exchange records each run files, the recovery from an accounting that cannot be read, and the note of a run whose record was not filed
- [KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation) - the rendezvous-peer-id derivation construction
- [EXCHANGE_RECORD.md](EXCHANGE_RECORD.md) - the self-attested per-run disclosure record (a distinct artifact; the managed record is not a disclosure log, and the [accounting of disclosures](MANAGED_DISCLOSURE_ACCOUNTING.md) accumulates these records rather than defining a log of its own)
</content>
