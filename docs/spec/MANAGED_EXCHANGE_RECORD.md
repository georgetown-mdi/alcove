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
the persisted secret. It also covers the run bookkeeping the
unattended path relies on, and the local sibling store beside the record that
holds the results a scheduled run parks for the operator's next visit. It is the
implementation-level complement to the **Managed exchange lifecycle** overview in
[MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md), which says what the feature is for,
its automation goal and platform envelope, its durability and single-owner
contract, and its threat posture; this document covers the on-disk (in-browser)
shape those properties are enforced over. It does
not cover the accounting of disclosures each run files its record into, or the
note left by a run that could not (see
[MANAGED_DISCLOSURE_ACCOUNTING.md](MANAGED_DISCLOSURE_ACCOUNTING.md)), the
browser at-rest threat model (see
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)),
the exchange-file artifact the record is composed from (see
[EXCHANGE_FILE.md](EXCHANGE_FILE.md)), the invitation wire format (see
[FILE_SYNC.md](FILE_SYNC.md)), the shared-secret rotation construction (see
[SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md)), the custody of the
stored secret, the export artifact, the backup and import markers, and the
reconciling of an import (see
[MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md)), or the run schedule and how
the runner counts and occupies its windows (see
[MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md)). Intended readers are security
auditors and implementors.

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
omits (see [Export artifact](MANAGED_EXCHANGE_CUSTODY.md#export-artifact)). Its core is this party's own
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

The record schema reads a stored STUN or TURN entry listing several urls separated by commas, in `exchangeFile` and in `ownRelay`, as those urls ([A relay entry listing several urls](EXCHANGE_FILE.md#a-relay-entry-listing-several-urls)). A list holding a url that is not valid, or naming a url past its bound, is kept exactly as stored rather than refusing the record (`StoredRecordExchangeSpecSchema` in `packages/core/src/config/exchangeSpec.ts`, `StoredOwnRelaySchema` in `apps/web/src/psi/transport/ownRelaySetting.ts`):

- **Runs are held.** Such a url, and a url of `ownRelay` or of the exchange file's own `stun` or `turn` list that [the schema takes and no run can use](EXCHANGE_FILE.md#settings-no-run-can-use), such as one whose port is not from 1 to 65535, holds the runs as [a setting no run can use](#a-setting-no-run-can-use).
- **What the exchange shows.** The setting and the url's place in it, and the fix for that setting. A url of `ownRelay` names its Connection settings field and line; saving a corrected list lifts the hold, with the secret and the partner pin unchanged. A url of the exchange file's own `stun` or `turn` list is replaced only by setting the exchange up again, and one of `connection.invitationRelay` only by accepting a new invitation from the partner.
- **New values are refused.** A record built from a command-line import or an accepted invitation, and an `ownRelay` a Connection settings save writes, are read under the refusing schemas, so no new value holding such a url is written. A save also refuses a url no run can use.
- **A backup keeps it.** A held record is backed up, and a restore reads the lists as the stored record is read (`parseStoredExchangeSpec` in `packages/core/src/config/exchangeSpec.ts`), so the restored exchange is held the same way, whether it is installed as a new record (`createManagedExchangeFromBackup` in `apps/web/src/psi/managed/managedExchangeStore.ts`) or replaces a stored one. The exchange file's own `stun` and `turn` lists are restored as stored, valid or not, where no `turn` entry states a credential or a relay provider; a run in the browser reads neither list. A list with a url a credential may be written in is [not backed up](#what-no-backup-is-made-of). A `websocket` url that is not valid, and a list of `ownRelay` or `connection.invitationRelay` past its length or count bound, is refused at restore, as the record schema refuses it; the refusal names the setting, never its value, and says to correct it in the backup file or set the exchange up again (`importFailureReason` in `apps/web/src/recurring/managedImportFailure.ts`).
- **No command-line export.** A record a relay url holds is not exported for the command line (`refuseManagedRelayUrlHold` in `apps/web/src/psi/managed/managedExchangeRecord.ts`), which refuses a configuration holding one.

The nine bookkeeping fields, `schedule`, `lastRun`, `recentRuns`,
`standingCondition`, `heldAppUpdate`, `defaultRelayRefusal`, `rotationInFlightSince`, `relayRegistrationPendingSince`,
and `relayRegistrationPendingReason`, hold **no free text**: every field of each is a timestamp, an integer duration, a closed enum,
or a marker admitted only as `true`, so none can accumulate narrative, a match
result, a count, or a row value. The constraint is the type, not a prose
promise.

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
| `connection.server`'s `host`, `username`, `host_key_fingerprint`, `path`, `inbound_path` and `outbound_path`, `sftp`; `connection.options.peer_id`; this party's own `standardization` | Exporting the exchange for the command line, correcting the `alcove.yaml`, removing the exchange, and importing both files; or setting the exchange up again |

The export for the command line stays open to a record held over a setting other than a relay url, since the exported file is where the value is corrected.

These values do not hold the runs:

- A step in `linkage_terms`, which both parties agreed on.
- A port in `connection.invitation_relay`, which the partner's invitation sets.
- An sftp credential, a `connection.server.provision` block, or `connection.provider_options`, none of which a run in the browser uses.
- Any value of a configuration-only record, which has no runs here.

### What no backup is made of

A record whose document holds what a restore refuses is not backed up, by download or into its working folder: a credential position holding a literal value, or a `provider_options` credential key with a colon in it ([credential positions](#the-connection-block-credential-free-by-composition)), a `turn` entry stating a credential or a relay provider, a url of a TURN or STUN list, in the exchange file, `ownRelay`, or `connection.invitationRelay`, that names a user, sets a query parameter other than `transport`, or holds an `=` other than the one in a single `?transport=` query (`relayUrlMayHoldCredential` in `packages/connection-settings/src/connection.ts`), or any other field outside what this app holds. The backup and the restore measure the document by the same lists (`backupRefusal` in `apps/web/src/psi/managed/managedCommandLineDocument.ts`, `refuseDocumentNotHeld` and `refuseOwnRelayNotHeld` in `managedCommandLineImport.ts`). The refusal names the setting, never its value, and says to set the exchange up again without it, to correct `ownRelay` under Connection settings, or to accept a new invitation in place of `connection.invitationRelay`; the export for the command line refuses a credential in the same words. The exchange still opens, and runs unless a setting holds its runs.

### Persisted across runs

These fields survive a run, a crash, a tab close, and a browser restart. They
are the standing definition of the managed exchange.

| Field | Type | Notes |
| ----- | ---- | ----- |
| `schemaVersion` | string literal | The literal this build writes, `alcove-managed-exchange/v11`. A reader migrates an earlier version a step leads from (`MANAGED_EXCHANGE_MIGRATIONS`) and refuses any other value ([Versioning](#versioning-a-stored-record-is-migrated-on-read)). One step leads from `alcove-managed-exchange/v4`, whose records sign nothing, and one each from `alcove-managed-exchange/v7`, `alcove-managed-exchange/v8`, `alcove-managed-exchange/v9`, and `alcove-managed-exchange/v10`, which production builds wrote; no step leads from the earlier development literals, `alcove-managed-exchange/v1` (whose records hold no `standingCondition`) and `alcove-managed-exchange/v2` (whose condition holds no operator response), or from `alcove-managed-exchange/v5` and `alcove-managed-exchange/v6`, which staging builds wrote. |
| `id` | string (UUID) | A locally-generated identifier for this managed exchange, distinct from any rendezvous id. Used only to name the record in local UI; never sent on the wire. |
| `label` | string, at most 120 UTF-16 code units (enforced at write; a character outside the Basic Multilingual Plane counts as two) | An operator-supplied display name for the partnership. Local only; never sent -- but disclosed to any reader of the store (see [Metadata at rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). The length cap is enforced; what the label discloses is not checked and cannot be. The label field states where the label appears, in results and backup file names and in notifications, and the operator applies their own rules to what they write there: **operator cooperation**, exactly as export-source invalidation is. The field's only structural protections are the cap and its never-sent locality. |
| `exchangeFile` | object | This party's exchange-file document, verbatim: the validated `ExchangeSpec` shape both applications share (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md), "The artifact is the CLI config schema") -- the linkage terms both parties validated (column **shape** and disclosed payload column **names**, never a row value), metadata, standardization, the acceptor's `expectedPartnerDeduplicate` -- the cardinality side the accepted invitation declared for the partner, which a re-run holds the partner to (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md#terms-binding-consent), "Terms-binding consent") -- this party's own `includeOwnColumns` output-composition choice, a closed two-value enum naming no column, this party's own `includeMatchingKey` choice, a boolean, this party's own `csvDelimiter` -- the field-delimiter choice its input file is read under and its result file written with, naming no column and holding no row value: one character, or the reserved word `detect` where the operator chose to have the delimiter taken from the file itself, a value distinct from the field being absent; an absent field is read and written with a comma, so every record stored without one keeps reading and no migration pass rewrites it -- and the connection block. A record stored before that rule holds no delimiter: it was read by detection and now reads as a comma, with no `schemaVersion` change, so a recurring exchange whose input is not comma-separated fails closed at its next window, with the single-column delimiter remedy stated at launch. It has **no `authentication` block** (the secret lives in `sharedSecret` below) and is composed exactly as the mint layer composes a downloadable file: assembled from a credential-free locator input, validated through the shared schema, with the **parse result** (never the raw input) persisted. The document's operator-authored free-text fields persist verbatim with it: each metadata column's optional `description` (no schema length bound), each standardization step's `params` (an open parameter map -- an authored cleaning step can embed a literal value, a pattern or a replacement string), and `retentionDisposition` (bounded at 1024 characters, the config schema's text bound), plus the terms' own 1024-bounded payload `description` and legal-agreement `purpose` strings. The retention note field states where the note is saved: with the exchange records, backup files, and configurations. The record stores the document as minted, or as the operator last edited its local settings, so what these fields disclose is the same **operator cooperation** the `label` row describes, and no additional bound or strip pass runs at persist time: the document is kept verbatim, and a document the mint layer accepts must remain saveable as managed (see [Metadata at rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). The document's connection is fixed for the partnership but for its `allowedRelays` and the `server` an inviter's re-invite replaces ([Role: a local `side` field](#role-a-local-side-field-not-the-document)), and a re-invite otherwise re-issues the document verbatim with a fresh secret, a `signing` block's `partnerFingerprint` included, so the first run on the new invitation still refuses a partner certificate other than the pin on file. Its terms change only as a partner's terms change is taken on ([A refused terms change](#a-refused-terms-change)) or through [a terms update](#a-terms-update); exchanging with a different partner is a new exchange. Its five per-party settings -- `includeOwnColumns`, `includeMatchingKey`, `csvDelimiter`, `retentionDisposition`, and a webrtc connection's `allowedRelays` -- are local fields the operator edits in place (see [Local settings of the document](#local-settings-of-the-document)). |
| `side` | enum (`"inviter"` \| `"acceptor"`), or absent | This party's side of the partnership; dispatches a re-run to the matching rendezvous flow (see [Role: a local `side` field](#role-a-local-side-field-not-the-document)). Local-only by design -- not the document's `connection.role`, which no web path reads. Present exactly when the document's connection is `webrtc`, the one channel whose connection names a `role`, or the record [runs over SFTP](#a-record-that-runs-over-sftp): a [configuration-only record](#the-configuration-only-record) on `sftp` or `filedrop` holds none, and a reader refuses a record whose `side` and channel disagree. An SFTP run takes its key exchange role from the exchange's folders, not from this field. |
| `sftpRelayUrl` | string or absent | The `wss:` url of the SFTP relay this exchange's runs reach the server through: the relay the run it was saved from dialed, the relay the operator gave at a pair import, or the backup's, validated by `@alcove/connection-settings`'s rule for an SFTP relay url (`sftpRelayUrlRefusal`) and at most `MAX_SFTP_RELAY_URL_LENGTH` code units. Present exactly beside a `sharedSecret` on an `sftp` connection, so it is what marks a record that [runs over SFTP](#a-record-that-runs-over-sftp); a reader refuses it on any other record. A change to this browser's own SFTP relay setting does not move it. The export artifact holds it in its `local` block, and the command-line export writes it as `connection.sftp_relay`. |
| `workingDirectoryHandle` | `FileSystemDirectoryHandle` or absent | A persisted **pointer** to the exchange's working folder, held where the File System Access API exists (Chromium), in `readwrite` mode: the one grant every run reads its input through and writes its results through, mirroring the single working directory the CLI runs in. **The app reads exactly one conventioned name from the folder and never enumerates it**: each run looks up `input.csv` (`MANAGED_INPUT_FILE_NAME`, the name the command-line export's emitted command also reads) afresh through `getFileHandle` and reads it with `getFile()` at run start; the exchange's page looks up the same name and reads the file's header, for the [columns this party sends](#a-terms-update), under a permission it queries and never requests; the results write looks up and creates only the results file it names, under the exchange's label and the run's own instant, and removes only an entry its own failed write created. The backup a scheduled run writes after its rotation ([below](MANAGED_EXCHANGE_CUSTODY.md#the-backup-and-import-markers-local-siblings-never-in-the-artifact)) looks up and creates only its own backup name, and stops without creating anything where the folder already holds an entry under it. That removal is best-effort, a stated limit rather than a guarantee: it asks again only while the platform refuses it for the write lock the aborted stream still holds, for at most `REMOVAL_LOCK_BUDGET_MS` (200 ms), and leaves the empty file standing on any other refusal or once that budget is spent. No entry is listed, no subfolder is opened, and no other file is read. `apps/web/test/unit/psi/unattendedRuntimeBoundaries.test.ts` holds this as far as its two checks reach: a recorder drives `acquireManagedInput`, `readInputFileModifiedAt`, `readManagedInputColumns`, `writeResultsToWorkingDirectory`, and `writeBackupToWorkingFolder` and fails on any folder access other than `getFileHandle`, `removeEntry`, and `name`; a source scan over `apps/web/src` fails on any `getFileHandle`, `getDirectoryHandle`, or `removeEntry` call beyond the known ones, and on any `for await` loop or `.values(`, `.keys(`, or `.entries(` call whose iterated expression names a handle, a directory, or a folder. An iteration elsewhere, reached through a name that says none of those, passes both. The pointer is a reference, never a copy: no input content or row value derived from it persists, which is where the no-second-copy invariant is enforced. It is live, not a snapshot: a `File` already obtained stops being readable once the file underneath it changes, so neither `File` objects nor file handles are kept across runs, which is what makes putting the current period's extract under that name the data-refresh workflow, by an overwrite in place, a rename over the name, or a delete and a create (see [The input file each run](../MANAGED_EXCHANGE.md#the-input-file-each-run)). A folder holding no file under that name at run start fails the read before any connection, naming the file expected and the folder looked in, recorded as a benign `"input"` failure (see `lastRun`), never routed through desync/attack framing. Successive results accumulate rather than overwrite, and a results name never equals the input's. A scheduled run and an attended run write through one writer, `writeRunResultsToWorkingFolder`, so both leave the same file under the same name; the same test file's call-site scan holds that writer to those two callers and the platform write beneath it to that writer, and holds the backup writer, `writeBackupToWorkingFolder`, to the scheduled runtime's backup step. A scheduled run whose grant is not honoured without a prompt or is revoked, and one whose write fails, parks the results instead (see [The parked results of a scheduled run](#the-parked-results-of-a-scheduled-run)); an attended run in either case reports the write that did not land beside the download it offers either way, and parks nothing. The grant is taken under an operator gesture -- where the exchange is put on a schedule, or on the run surface -- never at run time: the directory picker requires a user gesture, and at run time a scheduled run's permission is **queried and never prompted**. An attended run's input read may prompt, under the gesture that started the run, and asks in `readwrite` once so that the same answer also covers its results write, which only queries; a refused or declined request fails the read naming `readwrite`, with the permission failure copy, whose first remedy, choosing the folder again, needs no prompt. While it stands an in-origin script can read and write everything in that folder, and the folder's own name is disclosed to any reader of the store (see [Metadata at rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). A record stored with the earlier separate `inputFileHandle` or `outputDirectoryHandle` reads without either -- the reader drops both keys alike -- so the exchange asks once for its folder and neither old pointer is followed; until a folder is granted, its unattended windows are skipped as `no-working-folder`. Absent on browsers without the API (each attended run re-selects the input file, and no run happens unattended) and never in the export artifact: it is a device- and profile-local platform object stored by structured clone, with no serialization. A record holds a handle only beside a secret, so an import holds none and the folder is granted again: a fresh record has none, and neither has the configuration-only record a pair completes in place. |
| `sharedSecret` | string (base64url, 43 chars / 32 bytes), or absent | The **current** rotated shared secret, matching `SHARED_SECRET_REGEX` (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md)) -- the `.alcove.key` analog the exchange-file document never holds. This is the one at-rest secret in the record. Rotated after every successful run and re-persisted before the run is treated as succeeded (see [Persist-before-success ordering](MANAGED_EXCHANGE_CUSTODY.md#persist-before-success-ordering)). A record saved from a completed one-shot exchange starts at the next secret that run's terms exchange derived, which both parties hold; the invitation's secret is never stored. Absent in a [configuration-only record](#the-configuration-only-record), which runs nowhere here; its absence is what withholds the run, and no other field records that. Present only where the document's connection is `webrtc`, or `sftp` beside `sftpRelayUrl`, and the document states no `signing` block asking for a receipt this app cannot sign -- a mode other than `none`, unless it is `certificate` beside a browser identity in `signingIdentity` -- a part this app cannot run; a reader refuses a record holding one on any other channel or beside such a block. |
| `expires` | string (ISO 8601, UTC `Z`) or absent | The instant after which `sharedSecret` must not be used; the recovery when it lapses is re-invite. Absent means no bound is in force. The record inherits the CLI key file's **consumer** semantics for `expires` -- one field, one meaning to every consumer (see [Shared secret rotation and inactivity limit](../SECURITY_DESIGN.md#shared-secret-rotation-and-inactivity-limit), a citation about meaning, not sourcing). Three write paths stamp it. A successful run's rotation write-back stamps the max-age policy alone, `now + tokenMaxAgeDays`, and clears the bound when no policy is set. A re-invite stamps the earlier of the fresh invitation's own `expires` and that max-age stamp, so with no policy, the default, the fresh setup secret is refused past the invitation's expiry until the first successful run's write-back replaces it, as the command line's key file and the one-shot web inviter refuse it. An operator's in-place edit of `tokenMaxAgeDays` re-derives it under the never-move-later rule (see [Edit-time re-derivation of `expires`](#edit-time-re-derivation-of-expires)). |
| `tokenMaxAgeDays` | integer or absent | The operator's max-token-age policy for this exchange, the browser analog of the CLI `authentication.token_max_age_days`, and like it **off by default**: absent means no bound is in force, and a record is created with it absent unless the operator sets one. When set, each successful run stamps `expires` this many days out onto the rotated secret. The reason to opt in is a dormant partnership: rotation caps exposure only for an exchange that actually runs, so an idle stored secret has no automatic exposure bound without it (see [The primary controls](../SECURITY_DESIGN.md#the-primary-controls)). It is a **local field** the operator may edit in place without a re-invite; what the edit does to `expires` is [Edit-time re-derivation of `expires`](#edit-time-re-derivation-of-expires). |
| `schedule` | object or absent | The partnership-agreed run schedule the unattended path executes: the agreed recurrence and run window -- the schedule is partnership-level agreement, coordinated out-of-band exactly as the terms are -- plus the retry bookkeeping for a missed window (the next planned attempt). Absent for an exchange run attended-only. The field-by-field layout is in [The `schedule` object](MANAGED_EXCHANGE_SCHEDULE.md#the-schedule-object). |
| `lastRun` | object or absent | Run bookkeeping the backup state and the tiered desync UX read (see [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md)): `at` (ISO 8601 UTC), `outcome` (`"succeeded"` \| `"failed"` \| `"desynced"` \| `"missed"` \| `"skipped"`), and, for a non-succeeded outcome, an optional `failureKind` (`"auth"` \| `"transport"` \| `"storage"` \| `"custody-unreadable"` \| `"input"` \| `"terms-shortfall"` \| `"too-large"` \| `"partner-set-too-large"` \| `"partner-refused-set"` \| `"partner-storage"` \| `"partner-refused-terms"` \| `"partner-protocol-refusal"` \| `"partner-data-unusable"` \| `"partner-refused-certificate"` \| `"partner-channel-not-reliable"` \| `"refused-partner-certificate"` \| `"partner-stopped-signing"` \| `"signing-identity-missing"` \| `"turn-provider-credential"` \| `"partner-stop-at-matching-start"` \| `"partner-stopped-responding"` \| `"shard-stalled"` \| `"shared-name"` \| `"message-write-unconfirmed"` \| `"sftp-connections-refused"` \| `"other-run-files"` \| `"terms-change"` \| `"cancelled"`). A `"terms-change"` failure records a partner's changed linkage terms the run did not take on, refused at the terms exchange before any linkage key or payload moved; its remedy is the operator's decision on the change: Apply or Decline where a proposal is stored, and otherwise a run the operator starts, which asks about the change again ([A refused terms change](#a-refused-terms-change)). A `"missed"` outcome records a no-show: the wait for the other party's runner spent its whole budget with nobody arriving, so no handshake ran. The wait is at the coordination server over WebRTC and in the exchange directory over SFTP, and both record the same outcome. Over SFTP, a partner's file the run ignored as too old is not an arrival. A scheduled run reaches it when an agreed window passes without a completed handshake; an attended run reaches it when its own wait for the partner expires. A wait over SFTP that ignored a file with this side's own name, which may be the partner's, records a `"shared-name"` failure instead. A `"missed"` outcome has no `failureKind` -- the outcome is the whole account, and it is held apart from `"transport"` (a connection that was made and broke, whose remedy is retrying the connection) and from `"cancelled"` (the operator stopped the run). It is benign, retried at the next window or whenever the operator runs the exchange again, and never routed through the desync/attack framing (see [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#a-missed-window-is-neither-desync-nor-attack)). No current build writes a `"skipped"` outcome: it records an agreed window an earlier build's scheduled runner declined to open while the exchange was [on hold](#a-record-an-earlier-build-put-on-hold). Nothing connected and nothing rotated, so it is neither a run nor a no-show, and it has no `failureKind`. An `"input"` failure records a benign pre-run acquisition problem -- the handle's file missing, moved, or unreadable at run start -- detected before any connection, likewise never routed through that framing; putting the file back clears it, so its surface offers the run again. An `"input"` entry additionally holds `oversizedInput`, admitted only as `true` and omitted rather than written `false`, when the file was over `MAX_CSV_FILE_BYTES` (`packages/csv/src/file.ts`), checked before any of it is read: where it is set, the saved-exchanges list and the between-visit notification name that limit and the command-line tool, and the run history names the limit; where it is absent, the saved-exchanges list and the run history say only that the input file could not be used, and the between-visit notification says it is missing, unreadable, or lacks the columns. A `"terms-shortfall"` failure records the other benign pre-run input state, held apart from it because its remedy is not another attempt: the file was read and cannot satisfy every linkage key the standing terms declare, so the run is refused before connecting (by the run-start input guard, or by the run boundary's own `assertLinkageTermsSatisfiable` inside the pre-connection prepare), and the same file refuses identically at the next window. Its remedy is a file covering every agreed key, or terms re-agreed with the partner out of band -- never a retry or a bare re-pick. A `"terms-shortfall"` entry additionally holds `singleColumnInput`, admitted only as `true` and omitted rather than written `false`, when the file the run-start input guard read came out as ONE column -- the shape a file separated by something other than this record's `csvDelimiter` comes out as. The reading is what tells the delimiter remedy apart from a real shortfall of the agreed keys, and by the next visit the launch error that held it is gone, so the next visit's summary and the between-visit notification read it off the entry: where it is set both state the delimiter remedy, and where it is absent both state the agreed-keys copy. A `"custody-unreadable"` failure records the third pre-connection refusal: the record itself failing the runnable check at the run's read inside the run+rotate lock -- gone, not a valid record, or holding a configuration only -- which stops the run before reading the input file and before connecting, and rotates nothing. It is held apart from `"storage"` because the two leave different states behind -- a `"storage"` failure rotated a secret it could not save, which can leave the two parties holding different ones and is recovered by re-inviting, while this refusal precedes the handshake and rotates nothing, so nothing here is a desync and a fresh secret would replace one nothing moved. A `"too-large"` failure records a refusal to send a PSI set of this party's own over the most values its partner stated it can receive, or over the most any receiver admits ([LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-receive-ceiling)): the first-round check, before connecting against the most any receiver admits and after the terms exchange against the partner's figure, which refuses before any set is sent, including a set whose size that check could not count; and a later round, which refuses its set before sending any of it. It is benign and outside the desync/attack framing. The entry holds no size, as no entry holds a count: the next visit and the between-visit notification state the remedy, and the bound where the entry names one, and only a live launch shows the refusal's own message, with the size where the check counted one. The set over the bound is this party's own, so both surfaces state one remedy: split your input into smaller exchanges. An entry an earlier build wrote may also hold `tooLargeSetOwner` (`"local"` \| `"partner"`); a reader drops it and states that same remedy. A `"too-large"` entry also holds `tooLargeBound` (`"partner-ceiling"` \| `"webrtc-message"`), which bound the refusal found the set over: the most values the partner stated it can receive, or, in an entry an earlier build wrote, the bytes one WebRTC message holds. Both surfaces name that bound, and its figure for the second; an entry without it names no bound. Where the first-round check could not count the set at all, the entry holds `setUncounted` instead, admitted only as `true` and omitted rather than written `false`: no bound was found crossed, so both surfaces say the set could not be counted and name no bound, and a reader states that even beside a `tooLargeBound`. Why the count failed is in the live launch's message only, as no entry holds free text. A `"partner-set-too-large"` failure records a run stopped over a partner's set for a linkage key with more values than `BROWSER_PSI_SET_MAX_ELEMENTS` ([LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-receive-ceiling)), at one of two points, both after sets of this party's may have been sent -- its sets of earlier rounds, and a sender's setup for the same round: the partner's abort in place of its set, stating the fixed reason "a PSI set is too large to send", or this browser's refusal at the first part of the partner's set inside a round. An entry an earlier build wrote may record a refusal at the terms exchange, before any linkage key moved. Both current cases hold `refusedInRound`, admitted only as `true` and omitted rather than written `false`; the run history states that no linkage key or payload was sent and that the partner may have this party's terms and record count for an entry without it, and for an entry with it states that the run did not complete and that whether any data reached the partner is not recorded. It is benign and outside the desync/attack framing, and the entry holds no count: both surfaces state the cause and the remedy, the command-line application or a smaller input on the partner's side. A `"partner-refused-set"` failure records the partner's abort in place of its first set stating the fixed reason "a PSI set was refused before sending": the partner's run refused the set for a cause other than its size. It is met at the same point, after sets of this party's may have been sent, so it always holds `refusedInRound` and the run history states the uncertain line. It is benign and outside the desync/attack framing; the reason names no cause, so both surfaces say the partner's run refused and to ask the partner. A `"partner-storage"` failure records the partner's abort stating the fixed reason "the partner could not save the next shared secret" on a run that stored the next secret itself, which only the initiator does before it ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-rotation-at-the-terms-exchange)), so the two parties now hold different secrets. It is met after the terms exchange, after sets of this party's may have been sent, so the run history states the uncertain line. The run's rotation write kept the secret the run used as `previousSharedSecret`, so the next run can still meet the partner. Both surfaces say that the partner could not save the new secret, that this device kept the secret the partner still holds, so the next run can still reach the partner, and that a re-invite is the step if runs keep missing the partner or stopping, and offer the re-invite. It raises a [standing condition](#the-standing-condition), which keeps that state past the runs after it until one succeeds. A `"partner-refused-terms"` failure records the partner's abort at the terms exchange naming linkage terms that differ from the partner's own (`termsDifferenceRefusedBy` reading `"partner"`, [TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)), before any linkage key or payload moved. It is benign and outside the desync/attack framing, and the run history states that no linkage key or payload was sent and that the partner may have this party's terms and record count. Both surfaces state the refusal and its remedy, terms agreed on with the partner through a [terms update](#a-terms-update) made or applied on the exchange's page, and only a live launch shows the terms that differ, as no entry holds free text. An entry an earlier build wrote for the same refusal holds `"transport"` and reads as the transport state. A `"partner-protocol-refusal"` failure records this party's refusal of what the partner sent as not following the exchange protocol (`isPartnerProtocolRefusal`, `packages/core/src/failureClass.ts`): a `PartnerProtocolRefusalError`, which only the sites refusing the partner's frames raise, such as a PSI setup out of ascending order, an unreadable response, a terms message missing a required field, or another protocol version ([SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)). The partner's own abort, a refusal over the linkage terms, and a refusal whose fault could be either party's are not among them. It can be met at any point from the version hello until the exchange completes, after sets of this party's may have been sent, so the run history states the uncertain line. A refusal of another protocol version is met before the key exchange authenticates anything, so whoever passes frames between the parties, the signaling server included, can make an attempt end in this kind, and can choose which side a live launch names as running the older version ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#p-256-authenticated-key-exchange), The version hello, "A limit."). It is benign and outside the desync/attack framing. The entry does not hold whether the refusal was over a version mismatch, so both surfaces state that the partner's data did not follow the exchange protocol and that the two parties check which version each runs, the one running the older version updating; only a live launch shows what was refused, and for a version mismatch which party runs the older version where the partner's version is an integer, as no entry holds free text. An entry an earlier build wrote for the same refusal holds `"transport"` and reads as the transport state. A `"partner-refused-certificate"` failure records the partner's abort over this party's signing certificate (the catalog's `partner-refused-certificate` failure cause, `packages/failure-causes/src/failureCause.ts`): the partner's run signs receipts, and this exchange presented no certificate, or one whose fingerprint is not the one the partner holds for this party. It is met after the terms exchange, after sets of this party's may have been sent, so the run history states the uncertain line. It is benign and outside the desync/attack framing. A live launch names the state the cause holds. The entry does not hold which of the cause's two states the partner refused on, so the later surfaces read it off the record. For an exchange that signs nothing they state that the partner signs receipts and this exchange does not, and its remedy: the partner stops signing receipts for this exchange, or the operator turns on signing in the exchange's receipt setting. For an exchange that signs they state that the partner holds another fingerprint for this party, and its remedy: the operator sends the partner the fingerprint of the identity the exchange signs with, for the partner to replace the one it holds, then runs the exchange again. A `"partner-channel-not-reliable"` failure records this browser's refusal of the data channel its partner opened when that channel can lose or reorder a message (the catalog's `partner-channel-not-reliable` failure cause, [WEBRTC_STACK.md](WEBRTC_STACK.md#the-behavioural-assumptions)), which it reads once the channel is open, before it reads or sends a frame. Nothing was sent to the partner, so the run history states that nothing was disclosed. It is benign and outside the desync/attack framing. The entry holds no free text, so the later surfaces state the cause's sentence and its remedy, that the partner connects with the Alcove web app or command-line application and the exchange is then run again, and offer no retry. A `"refused-partner-certificate"` failure records this browser's refusal, on an exchange that signs, of the certificate the partner presented at the terms exchange: one it cannot read, one that does not verify under its own key, one not for the partner's name, or one whose fingerprint is not the pin on file (a core `ReceiptVerificationError` whose message starts with one of `PARTNER_CERTIFICATE_REFUSAL_MESSAGES`, `packages/core/src/exchange/signingChecks.ts`, read through the error's cause chain). It is met before any linkage key or payload moves, so the run history states that no linkage key or payload was sent and that the partner may have this party's terms and record count. It is benign and outside the desync/attack framing. Where the refusal was over a fingerprint other than the pin, the entry also holds `partnerCertificate`, `{pinned, presented}`: the two fingerprints (`FINGERPRINT_REGEX`) the refusal compared, so the refusal of a scheduled run, which never adopts a certificate, shows both at the next visit. While the document's pin is still `pinned`, both surfaces show the two fingerprints and say to check the presented one with the partner, and the exchange's page offers one control, which writes the stored `presented` as the pin (`trustManagedExchangePartnerCertificate`), taking the refusal the page showed as the one to trust: it compares that refusal with this entry inside the store transaction and writes the stored `presented`, never the shown one, only where both hold the same two fingerprints and the stored pin is still `pinned`, so a refusal a later run replaced writes nothing and the page then shows the refusal on file, and both surfaces offer the control only from the stored entry, so a refusal whose `lastRun` write has not landed offers none; the operator then runs the exchange again. No run makes that write. A limit: the trust step stores the presented certificate's fingerprint without checking that certificate's self-signature or that it names the partner's agreed identity, which core checks only on first contact, as the CLI's `alcove config set signing.partner_fingerprint=FINGERPRINT` does; a certificate made for another identity then fails at the receipt signature exchange, after the exchange's data has reached the authenticated partner. Once the pin equals `presented`, both surfaces say that fingerprint is trusted and to run the exchange again. Otherwise both surfaces name each refusal and say to ask the partner to check how they sign. `lastRun` holds the latest run only, so a later run that fails otherwise replaces a recorded certificate refusal and its alert until a run meets the certificate again. An entry an earlier build wrote for the same refusal holds `"transport"` and is treated as the transport state. A `"partner-stopped-signing"` failure records the same refusal where the partner presented no certificate at all (the message `PARTNER_CERTIFICATE_REFUSAL_MESSAGES.absent`), recorded apart from it because a re-invite meets the same refusal. It is met at the same point, so the run history states the same, and it is benign and outside the desync/attack framing. Both surfaces say that the partner's run did not sign, and its remedy: the partner signs receipts for this exchange again, or the operator turns signing off in the exchange's receipt setting. An entry an earlier build wrote for the same refusal holds `"refused-partner-certificate"` and is treated as that state. A `"signing-identity-missing"` failure records a run of an exchange that signs stopped before connecting because this browser holds no usable identity under the fingerprint `signingIdentity` names (`ManagedSigningIdentityMissingError`). Nothing was sent, so the run history states that nothing was disclosed, and it is benign and outside the desync/attack framing. The next visit names the fingerprint; both surfaces say to load the identity from its file, and the next visit adds that without the file the operator chooses another identity in the exchange's receipt setting and re-invites, or asks the partner to re-invite. A `"turn-provider-credential"` failure records a run stopped before connecting because it could not mint from the provider TURN key `ownRelay` names: this browser holds no API token for the key, or the provider answered HTTP 401, 403 or 404, refusing the token or the key id (`ProviderTurnMintError`, [RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#provider-minted-credentials)). Nothing was sent to the partner, so the run history states that nothing was disclosed, and it is benign and outside the desync/attack framing. The entry holds which it was in `turnKeyFailure`, and the run history, the next visit's alert, the between-visit notification, and the saved-exchanges list state that reason, a missing token in the past tense. An entry without `turnKeyFailure` does not say which: the run history, the next visit's alert, and the between-visit notification then name both reasons, and the saved-exchanges list says only that the key could not be used. All but the run history say to check the key id and API token under Connection settings. A mint that failed for any other cause records `"transport"`. A `"partner-stop-at-matching-start"` failure records this party's refusal of a partner whose first message of matching was its local-fault abort (`isPartnerStopAtMatchingStart`, `packages/core/src/failureClass.ts`), which a partner on an earlier build sends and a partner on this build sends when its run faults before its first still-working frame ([LINKAGE_MESSAGES.md](LINKAGE_MESSAGES.md#the-still-working-frame)). It is recorded apart from `"partner-protocol-refusal"`, and checked before it, because nothing shows which party runs the older version. It is met after sets of this party's may have been sent, so the run history states the uncertain line. It is benign and outside the desync/attack framing. Both surfaces state that the partner's run stopped, and that the two parties make sure each runs the current version, then run the exchange again. An entry an earlier build wrote for the same refusal holds `"partner-protocol-refusal"` and is treated as that state. A `"partner-stopped-responding"` failure records a run whose partner sent nothing during matching for as long as the run waits: the partner-silence bound on `webrtc` ([WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)), and the wait set from the record counts on `sftp` ([FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#the-wait-through-a-partners-psi-step)). It is met after sets of this party's may have been sent, so the run history states the uncertain line. It is retried as `"transport"` is, and the next visit says that the partner stopped responding and to ask the partner to check their run. An entry an earlier build wrote for the same failure holds `"transport"` and is treated as the transport state. A `"shard-stalled"` failure records a run whose encryption or match stopped on a PSI worker that reported no progress for `PSI_PROGRESS_TIMEOUT_MS` ([SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)), a fault on this device. It is met during matching, so the run history states the uncertain line. It is retried as `"transport"` is, and the next visit states the stall and to run the exchange again. An entry an earlier build wrote for the same failure holds `"transport"` and is treated as the transport state. A `"partner-data-unusable"` failure records the same kind of refusal raised after the exchange completed, as this party built the result from the partner's data (`ManagedPartnerDataUnusableError`, `apps/web/src/psi/managed/managedRun.ts`), such as a payload with no row for a matched record. This party's records were sent and the accounting of disclosures holds the run, so the run history states the line a succeeded run states. It is recorded also where the operator stopped the run after the exchange completed, since `"cancelled"` would lose the warning. The live launch, the next visit, and the between-visit notification state what the one-off exchange states: the exchange completed with no result, and is not run again until the two parties have found the cause, since a new run sends this party's records again; where the record holds a `schedule`, each also says to turn it off, as does the saved-exchanges list; only a live launch shows what was refused. **Limit:** any later recorded run or missed window replaces this entry in `lastRun`, so the alert, the list and the notification stop giving the warning, only the run history still names the cause, and the schedule stays on. An entry an earlier build wrote for the same failure holds `"partner-protocol-refusal"`, or `"transport"`, and is treated as that state. A `"shared-name"` failure records a run over SFTP that found a file with this side's own name in the exchange folder, as it started or while it waited for the partner (the catalog's `shared-name-at-entry` failure cause, or the shared-name fact on its `partner-never-arrived`, [CLI_EVENTS.md](CLI_EVENTS.md#the-failure-cause)). It is recorded only before the data exchange begins, so the run history states that nothing was disclosed, and it is benign and outside the desync/attack framing. The entry does not hold which of the two found the file, or any file's name, so the next visit says to ask the partner to change their name and, where the file is this side's own leftover, to remove it. A `"message-write-unconfirmed"` failure records a run over SFTP that could not confirm that a message it wrote reached the exchange folder (the catalog's `message-write-unconfirmed` failure cause). It can be met before or after a linkage key or payload was sent, so the run history states that the run did not complete and that whether any data reached the partner is not recorded. A failed-closed handshake keeps `"auth"` and a run the operator stopped keeps `"cancelled"`, whatever write either had not confirmed. The next visit says to remove this exchange's files from the exchange folder on the server, and then to have both parties start the exchange again. An entry an earlier build wrote for either failure holds `"transport"` and is treated as the transport state. An `"sftp-connections-refused"` failure records a run over SFTP whose server sent OpenSSH's refusal line before the data exchange began (the catalog's `sftp-connections-refused` failure cause; [SFTP_CONNECTION.md](SFTP_CONNECTION.md)). It is retried as `"transport"` is. The run history, the next visit's alert, and the between-visit notification say that the server was refusing connections for a short time, and the alert and the notification say to wait a few minutes and run again. An entry an earlier build wrote for the same refusal holds `"transport"` and is treated as the transport state. An `"other-run-files"` failure records a run over SFTP refused, before it met the partner, because the exchange folder held files of another run (`OtherRunFilesAtEntryError`, [FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#bounded-error-enumeration)). It is retried as `"transport"` is, and is recorded only before the data exchange begins, so the run history states that nothing was disclosed. The entry holds no file or folder name. Where the refusal stated the age past which a run ignores every one of the files, the entry holds it as `filesIgnoredPastAgeMs`, a positive integer of milliseconds, and the next visit and the between-visit notification state that age; without it they state no wait. Both say to run the exchange from its page, whose live alert names the files. An entry an earlier build wrote for the same refusal holds `"transport"` and is treated as the transport state. An attended run refused for its saved signaling address is recorded as a `"transport"` failure, with no kind of its own; the refusal alert, which offers no retry, is shown only in the run that met it, and a later visit shows the generic transport alert. `"terms-shortfall"`, `"too-large"`, `"partner-set-too-large"`, `"partner-refused-set"`, `"partner-storage"`, `"partner-refused-terms"`, `"partner-refused-certificate"`, `"partner-channel-not-reliable"`, `"refused-partner-certificate"`, `"partner-stopped-signing"`, `"signing-identity-missing"`, `"turn-provider-credential"`, `"partner-protocol-refusal"`, `"partner-data-unusable"`, `"partner-stop-at-matching-start"`, `"shared-name"`, `"message-write-unconfirmed"`, and `"custody-unreadable"` are the failure kinds a surface must **not** present as retryable: the same input falls the same way short of the same keys and builds the same too-large set, the same partner input is refused at the same ceiling, the partner's run refuses its set the same way, the partner's save must work before a run completes, which the next scheduled run tries under the secret this device kept, the partner refuses the same terms until the two parties agree on them, the partner refuses this party's certificate, or its absence, until one side changes how it signs, this browser refuses the data channel the partner opens until the partner connects another way, this browser refuses the partner's certificate until the operator trusts the presented fingerprint, a taken invitation replaces the pin, or the partner signs as before, and its absence until the partner signs again or this exchange stops signing, a run cannot sign until its identity is loaded in this browser, a run cannot mint from the provider TURN key until its token is saved or the key id or token the provider refused is changed, the partner's run sends the same nonconforming data, a run that completed with unusable partner data sends this party's records again at each attempt, a partner on an earlier build stops at matching the same way until it updates, and a partner on this build whose run faulted shows its reason only on its own side, a run finds a file with its own name until the two names differ or the file is removed, a run in a folder that may hold an unconfirmed message cannot go on from it, and a run reads the same unusable stored copy every time, so the remedy is the operator's, not another attempt's. A record written before a value was added to either enum still reads -- an entry with `"input"` for a shortfall loads and tiers as the generic input state; the converse is the reader-rejects-unknown rule's consequence, an artifact with an outcome or kind this reader does not know being refused whole rather than read with the value dropped. A value added to either enum after production served a version therefore moves `schemaVersion`, since that version's reader refuses the value and would call the record unreadable rather than a newer version's; the version also moves for a member an older build would read past and lose state by. It does not move for `singleColumnInput`, `tooLargeBound`, `setUncounted`, or `filesIgnoredPastAgeMs`, whose absence is the copy every build states (the agreed-keys copy, a too-large set with no bound named, and another run's files with no wait named): a build that does not know one gives worse advice rather than reading a state wrongly. `refusedInRound` is outside that reasoning: a build that does not know it reads past it and states that nothing was disclosed. A **re-invite clears `lastRun`** in the same rotation transaction that advances the fresh secret: the re-invite is the recovery for the failure the entry recorded, so leaving it would re-derive a consumed tier at the next visit -- and once the import marker is cleared alongside, a stale `"auth"` failure would re-derive as the attack tier rather than the benign import one. A `"succeeded"` entry holds `healedCutRotation`, admitted only as `true` and omitted rather than written `false`, where either side's key exchange used its [previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret): the run healed one cut before the partner saved the rotated secret. The run states the heal note while it runs, and the run history states it beside the entry, the ahead side's copy on an acceptor and the behind side's on an inviter, so that a heal cannot hide a copy of the exchange running elsewhere. On a record that [runs over SFTP](#a-record-that-runs-over-sftp), where either side can be ahead, both state one note that names neither side, whose step is to re-invite the partner or ask them to re-invite. A build that does not know it reads past it and shows the run as an ordinary success. A `"storage"` entry holds `nextRunHeals`, admitted only as `true` and omitted rather than written `false`, where the partner saved the next secret first and completed the key exchange under its [previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret), which shows that it keeps one: the next run can still reach the partner under the secret this run used. The standing condition and the saved-exchanges list read it at later visits and name the next run, with the re-invite for runs that keep failing, until a later entry records a failed-closed handshake, a failed save without it, or a success; without it they say the next run may still reach the partner, with the same re-invite. A build that does not know it reads past it and names the re-invite, which is worse advice rather than a wrong reading, so `schemaVersion` does not move for it. A `"turn-provider-credential"` entry holds `turnKeyFailure`: the `provider` whose TURN key stopped the run, and the `reason`, `"no-token"` where this browser held no API token for it, or the status (401, 403, or 404) with which the provider refused the key id or token. It holds neither the key id nor the token. A successful run instead advances `lastRun` to `"succeeded"`; two recoveries drop it: the re-invite, and an apply of a partner's terms change, which drops a `"terms-change"` entry for the same reason ([A refused terms change](#a-refused-terms-change)). Which of two runs' entries the store keeps is [Recording a run outcome](#recording-a-run-outcome). |
| `recentRuns` | array or absent | The outcomes `lastRun` has held, at most 10 (`MAX_RECENT_RUNS`): each entry has exactly the shape of a `lastRun` entry and is validated by the same schema, so it holds no free text. Every write that lands a `lastRun` entry puts that entry at the head and drops the oldest beyond the bound ([Recording a run outcome](#recording-a-run-outcome)). Entries are kept in the order recorded, most recently recorded first: the monotonic check compares a new entry with the stored `lastRun` only, so after `lastRun` is cleared (a re-invite, a terms decision) a later-recorded entry with an earlier timestamp sits above entries stamped after it. An exchange artifact that carries a `recentRuns` member is refused on import (the local block is strict), not ignored; an entry either write rule drops joins neither field. A write to a record holding a `lastRun` but no `recentRuns` -- one stored before this field -- starts the list from that `lastRun`. Nothing that removes `lastRun` (a re-invite, a terms decision) touches it, since it records what happened rather than a state to recover from. The exchange's page lists it as the run history, and the [standing condition](#the-standing-condition)'s view, failure copy and clear-on-success read it to see which runs are listed after the condition was raised. A list longer than the bound or holding an entry the `lastRun` schema refuses is refused whole at read. Absent in a [configuration-only record](#the-configuration-only-record), and never in the export artifact or the command-line export: an imported record starts it again from the `lastRun` the artifact holds. **`schemaVersion` does not move for it**, as it did not for `relayRegistrar`: a build that predates the field reads past it and drops it at its next write. A run no longer listed, past the bound or dropped that way, counts as not having happened for the standing condition. |
| `rotationInFlightSince` | string (ISO 8601, UTC `Z`) or absent | The instant a run began a key exchange that has not saved its rotated secret: written durably after the partner connects and before the key exchange starts, by a responder run only, and removed by the rotation write that stores the rotated secret, so a record still holding it outside a run records a key exchange that stopped between the two. What writes and reads it: [The rotation-in-flight marker](MANAGED_EXCHANGE_CUSTODY.md#the-rotation-in-flight-marker). Absent in a [configuration-only record](#the-configuration-only-record), and never in the export artifact or the command-line key file this app writes. |
| `rotationHistory` | array or absent | The [history verifiers](SHARED_SECRET_ROTATION.md#the-rotation-history) of the secrets this record retired, newest first, at most 64 (`ROTATION_HISTORY_MAX_ENTRIES`): each entry holds `verifier`, 32 bytes as 43 base64url characters, and the retired secret's own `expires` where it had one, the entry shape of the key file's `rotationHistory` ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-previous-secret-and-the-rotation-history)). A run's rotation write and a re-invite each put the entry of the secret they replace at the head, in the strict-durability transaction that stores the new secret, under the run+rotate lock; the verifier is derived before that transaction opens, and the write's check that the stored secret is the one it replaces makes it that secret's. The same write keeps the 64 newest entries and then removes, from the oldest end only, the entries whose `expires` has passed, so an expired entry newer than one still in force keeps its place and each position still counts the rotations since its secret was retired, as the handshake reads it. The entry the write just put at the head is no exception: a retired secret already past its own `expires` leaves with the expired entries behind it, so a re-invite of a lapsed exchange can leave no history. A record saved from a completed one-shot exchange starts with the entry of the invitation's secret, which that exchange's run retired: it holds the invitation's `expires` and is pruned at the save by the same rule, so it is the entry a rotation write records for the secret it replaces. Every run passes the list to the handshake, which checks a peer's history proof against it; over WebRTC two copies on different secrets derive different peer ids and never meet, so in this app the list chiefly orders two copies of one exchange at an import ([Replacing a saved copy](MANAGED_EXCHANGE_CUSTODY.md#replacing-a-saved-copy)). Absent while the record has retired no secret, and in a [configuration-only record](#the-configuration-only-record). The export artifact's `key` block and the command-line key file this app writes hold it under the same name, and a pair import reads it from the key file ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). **`schemaVersion` does not move for it**: a build that predates the field reads past it and drops it at its next write, which loses information and misstates nothing. The list the next rotation starts again is still a run of the newest retirements, so no position overstates a count, and a copy with no history orders nothing at an import and matches no proof, as before the field. |
| `previousSharedSecret` | string (base64url, 43 chars / 32 bytes), or absent | The [previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret): the secret a run's key exchange used, kept beside the rotated one by a run that stored as the initiator, the acceptor over WebRTC, so a run cut before the partner saved the rotated secret heals at the next one ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation), "While the acceptor holds a previous secret"). Written by the run's rotation write, in the strict-durability transaction that stores the rotated secret, under the run+rotate lock; that write stores none on a responder run. Removed at the partner's first frame after the terms exchange, by a strict-durability write under the same lock that leaves a record whose secret has moved since unchanged (`dropManagedExchangePreviousSecret`, `apps/web/src/psi/managed/managedExchangeStore.ts`), and by a re-invite's rotation write. A failed removal leaves the record as it was, holding both secrets; the run goes on, and once the exchange completes it states that the previous secret is still on this device and that a later run replaces it. A run whose key exchange used it keeps it again beside the next secret and adds no history entry for the current secret it replaces, which the partner saved only where an earlier removal of the previous secret had failed; a copy of the partner still on that current secret then gets the general authentication failure. Neither export writes it, and no import reads one onto the record ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). Absent in a [configuration-only record](#the-configuration-only-record). **`schemaVersion` does not move for it**: a build that predates the field reads past it and drops it at its next write, which loses the heal and misstates nothing, since a re-invite still recovers the cut run. |
| `previousExpires` | string (ISO 8601, UTC `Z`) or absent | The `expires` `previousSharedSecret` had while it was the current secret, held only beside it; a previous secret whose `expires` has passed is not offered, and the run waits under the current secret alone. Written and removed with `previousSharedSecret`. `schemaVersion` does not move for it, for the same reason. |
| `relayRegistrar` | object or absent | The relay registrar this browser enrolled the exchange at: `url`, the registrar's `https://` address, and `exchangeId`, the id it holds the exchange's relay key under, validated as the command line's [`connection.relay_registrar`](../EXCHANGE_REFERENCE.md#connectionrelay_registrar) is. It holds no credential: the relay-owner token is asked for at enrollment and written nowhere. Written by an enrollment once the registrar has confirmed it holds the relay key derived from the record's current secret; by a pair import whose configuration names a registrar; and by a backup restore holding one. A pair import or restore writes it whether or not that registrar confirmed the current key, and the key file's or backup's `relayRegistrationPendingSince` beside it records a registration it has not confirmed. Removed when the operator stops registering. A run registers there only when it relays through the exchange's own relay, `ownRelay` ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#registering-the-rotated-relay-key)). Absent in a [configuration-only record](#the-configuration-only-record). The export artifact holds it in its `local` block, and the command-line export writes it as `connection.relay_registrar` ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). |
| `relayRegistrationPendingSince` | string (ISO 8601, UTC `Z`) or absent | The instant the secret the record holds was rotated to, while the relay registrar has not confirmed that it holds the relay key derived from it. What writes and reads it: [The pending relay registration](MANAGED_EXCHANGE_CUSTODY.md#the-pending-relay-registration). Absent in a [configuration-only record](#the-configuration-only-record). The export artifact's `key` block and the command-line key file this app writes hold it under the same name ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). |
| `relayRegistrationPendingReason` | `"reinvite"` or absent | Why no run can confirm the registration `relayRegistrationPendingSince` records, held only beside it and `relayRegistrar`, so a record or backup holding it without either is refused whole: `"reinvite"` when a re-invite replaced the secret and the registrar did not confirm the fresh secret's key, so the key it holds is derived from a secret the record no longer holds. Absent beside the marker, a registration signed under the current key can confirm it. What writes and reads it: [The pending relay registration](MANAGED_EXCHANGE_CUSTODY.md#the-pending-relay-registration). The export artifact holds it in its `local` block; it has no key-file form, so the command-line export refuses a record holding it ([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). |
| `ownRelay` | object or absent | The exchange's own relays: `turn` and `stun`, each a list of at most 8 urls (`MAX_RELAY_URLS`), and `websocket`, a WebSocket relay url, validated by `OwnRelaySchema` (`apps/web/src/psi/transport/ownRelaySetting.ts`), and `provider`, a relay provider's TURN key: `provider`, `cloudflare` the one, and `keyId`, validated as a `turn` entry's `key_id` is ([Provider-minted credentials](RELAY_CREDENTIALS.md#provider-minted-credentials)). It names at least one url or a provider's key. It holds no credential: each run mints its TURN credential from the shared secret, and the provider key's servers and credential from the provider with the key's API token, which is kept beside the record and never in it ([CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#browser-turn-provider-token)). The exchange's runs list it beside the relay the invitation named, its re-invites name it, and its relay key registration and command-line export read its TURN urls. The operator edits it under Connection settings on the exchange's page. A record saved from a run in this browser takes the relays that run's Connection settings set; a pair import takes the `connection.turn` urls the configuration names beside its registrar in place of the stored TURN urls, and the provider key of its `turn` entry naming one, its `key_id` without its `api_token`, in place of the stored key, and keeps the stored STUN and WebSocket relay urls; a backup restore takes the backup's. Absent in a [configuration-only record](#the-configuration-only-record). **`schemaVersion` does not move for it**, as it did not for `relayRegistrar`: a record stored without it has no own relay. Stated limit: no migration fills it, so a record saved before the field existed reads as no own relay with the switch off. Its runs stop using the browser's TURN, STUN and WebSocket relays. Where the invitation names no STUN url either, a run lists the default STUN server, `stun.l.google.com` ([Which relay a run uses](RELAY_CREDENTIALS.md#the-invitations-relay-locator)). A record enrolled at a relay registrar also stops listing that relay and registering its relay key there. The operator sets the exchange's relays under Connection settings on its page to restore them. The export artifact holds it in its `local` block. |
| `defaultRelayOn` | `true` or absent | Present where the exchange uses the relay server a build offers switched off ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)): its runs list that relay and its re-invites name it. Absent, they leave it off. The operator sets it under Connection settings on the exchange's page. A record saved from a run in this browser takes the switch as that run's Connection settings set it; a backup restore takes the backup's; a pair import keeps the stored value, since a configuration has no field for it. Absent in a configuration-only record. `schemaVersion` does not move for it: a record stored without it has the switch off. The export artifact holds it in its `local` block. |
| `standingCondition` | object | The unanswered **standing condition**: evidence that this device's secret may no longer be the partnership's, raised by a run and not answered since. It holds one of two forms, neither with free text: a raised condition, `since` (ISO 8601 UTC, the instant of the run that raised it) and `kind` (`"auth"` \| `"storage"` \| `"partner-storage"`), the three `failureKind`s whose remedy is out-of-band rather than an act on this device; or `{"kind": "none"}` while none stands. A condition an earlier build stored may also hold a `response`, which the read drops (see [A record an earlier build put on hold](#a-record-an-earlier-build-put-on-hold)). The field is **required**, so a reader never has to tell a record holding none from one written without the field: a record stored under `alcove-managed-exchange/v1`, which has no such field, is rejected whole and re-established by re-invite, as is one under `alcove-managed-exchange/v2` (see [Versioning](#versioning-a-stored-record-is-migrated-on-read)). It stands BESIDE `lastRun` rather than inside it because `lastRun` holds one run: the next run's stamp replaces it, so a no-show or a later success would otherwise carry the evidence off with the entry that held it and the operator would never again be asked for the confirmation the design requires (see [A standing condition outlives the run that raised it](../MANAGED_EXCHANGE.md#a-standing-condition-outlives-the-run-that-raised-it)). What raises and clears it is [The standing condition](#the-standing-condition). |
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
`.key`, the name Alcove writes (`DEFAULT_KEY_PATH`, `apps/cli/src/keyFile.ts`)
-- and two files that are not one of each, a key file chosen alone, and more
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
  SFTP](#a-record-that-runs-over-sftp) with a key of its own.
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
  `id`, label, and standing condition are kept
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
(`beginManagedRendezvous`). The one field the block holds beside that subset
is this party's own `allowed_relays`, where set: a list of relay hosts,
holding no credential, which the record's runs and re-invites apply
(`managedAllowedRelays`), and which the operator edits in place ([Local
settings of the document](#local-settings-of-the-document)). This
party's side lives in the local `side` field, not the document (see [Role: a
local `side` field](#role-a-local-side-field-not-the-document)). The full shared schema **can** represent those
credential-bearing fields, so the guarantee comes from composition, exactly as
in the mint layer: the record composer assembles the connection from a
credential-free locator input and persists the schema's parse result. The
downloadable-file mint path's credential-free input union covers only the
file-sync channels (a webrtc exchange is coordinated live, not from a
downloadable file), so core holds the composer's webrtc arm as three distinct
pieces. They are a credential-free `WebRTCExchangeLocator` type
(`host`/`port`/`path` and a url-only `relay`); a `webrtc` arm in `connectionFromLocator`, the
locator-to-connection expansion in `packages/core/src/config/exchangeFile.ts`;
and the composition guarantee extending to the nested `server` object's two
credential fields (`server.username` and the PeerJS `server.key`), which the
flat file-sync locators never had to exclude. The webrtc locator is the
invitation's endpoint schema (`WebRTCEndpointSchema`,
`packages/core/src/config/invitation.ts`), which is already credential-free by
schema, so there is one locator source of truth rather than two, and the
locator-to-connection expansion validates through it -- rejecting any field
outside the allowlist rather than letting the non-strict webrtc connection
schema silently strip it. The composition rule, not a strip pass, is the
enforcement.

A backup file's document was composed by this app, but the file is in the
operator's hands before it is imported, so the backup import measures its
document against the same allowlist a command-line import applies
(`refuseDocumentNotHeld`, `apps/web/src/psi/managed/managedCommandLineImport.ts`):
a connection field outside its channel's locator subset, a literal credential,
or a top-level field this app does not keep is refused, naming the fields a
command-line import of that document names, and nothing is installed. The
refusal tells the operator to remove them from the configuration inside the
backup file, since a backup holds that configuration as text.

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
honor"). A credential among them is held only as an `@path` reference, never
as a value:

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

The command-line import and export apply one rule, measured off the locator arms,
the webrtc one as the record composer writes it with `allowed_relays`, plus the
sftp held set (`apps/web/src/psi/managed/managedCommandLineDocument.ts`),
so neither leg holds a field the other would refuse.
A webrtc configuration's `connection.allowed_relays` is held in the stored
document as the file states it, an empty list included, and both exports
write it back unchanged, so an unedited import exports the file it read.

Beyond the allowlist, the command-line export writes a webrtc record's relay
registrar as `connection.relay_registrar`, with the `turn` entries the command
line requires beside it, and the pair import reads both out of the document
into the record rather than storing them there
([What the exports write](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)). The stored
document holds neither, and the backup import measures its document without
that exception, since the artifact holds the registrar in its own block. It
takes the document's own `stun` and `turn` lists instead
([What no backup is made of](#what-no-backup-is-made-of)).

#### A record that runs over SFTP

A record holding `sftpRelayUrl` runs over SFTP in this browser, through that
relay, attended or on a schedule. Three routes write one:

- **The save** an exchange page offers once its own SFTP run has completed
  (`manageExchange` in `apps/web/src/exchange/InviterScreen.tsx` and
  `AcceptorScreen.tsx`), offered only after that run signed in. It writes the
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
  back, and runs here sign in with this browser's own key.
- **A backup restore**, which writes the backup's relay and side.

The record schema refuses a record holding `sftpRelayUrl` whose document
states `server.password`, `server.private_key` or
`server.private_key_passphrase` as anything but an `@path` reference, or which
holds `ownRelay`, `defaultRelayOn` or `relayRegistrar`.

**A sign-in key.** Each run signs in with a client key of the exchange's own,
generated in this browser and stored beside the record
([CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#browser-sftp-client-key)). A
saved exchange gets its key when it is saved; an imported or restored one gets
it the first time its sign-in key panel opens or it runs. The save goes
through `createManagedSftpExchange`
(`apps/web/src/psi/managed/managedSftpClientKey.ts`), which generates the key
before the record's transaction and adds it inside it. A key cannot leave its browser, so every import
-- a restore, a pair import, a replace, or a completion -- writes the record
alone, and `readOrMakeManagedSftpClientKey` generates its key at the first of
those uses, in a transaction that adds a key only while the record still runs
over SFTP and holds none. A replace onto a stored copy that runs over SFTP
keeps that copy's key. The save's page shows the key's
`authorized_keys` line once saved, and the exchange's own page shows it, for
the server's administrator to add to the account; until then a run's sign-in
is refused. Where the document names a command-line credential, the page adds
that the line goes beside it, so the account then signs in from either.

**A run.** `openManagedSftpRunConnection`
(`apps/web/src/psi/managed/managedSftpRun.ts`) reads the client key, decides
the server's pin through `establishBrowserHostKeyTrust`
([SFTP_CONNECTION.md](SFTP_CONNECTION.md)), signs in with the key through the
record's relay, and meets the partner in the exchange's folders. The document's
credential, where it names one, is not read. A record with a pin connects
against it. With none, a run started on the exchange's page asks with the
first-use dialog and stores the key the operator trusts with the record
(`persistManagedExchangeHostKeyPin`) before it signs in, and a scheduled run is
refused before it dials.

**The key exchange role.** Over SFTP the handshake role is assigned in the
exchange's folders, not read from `side`: the connection reports the role it
assigned, and the run passes it to `beginKeyExchange`. `managedKeyExchangeRole`
(`apps/web/src/psi/managed/managedExchangeRun.ts`) throws on an sftp record
whose connection reported none rather than falling back to `side`. The
rotation then follows the [persist-before-success
ordering](MANAGED_EXCHANGE_CUSTODY.md#persist-before-success-ordering) in that role: a responder writes
the [rotation-in-flight marker](MANAGED_EXCHANGE_CUSTODY.md#the-rotation-in-flight-marker) and keeps no
previous secret, and an initiator keeps `previousSharedSecret`. A run that
fails after the key exchange, other than by a cancel or the partner's own
abort, writes the abort marker a one-off run writes, to the folder it writes to,
so the partner stops waiting.

**Its files.** A backup holds `sftpRelayUrl` in its `local` block and no
client key, so a restored exchange gets a fresh one on first use. The command-line export writes
the record's relay as `connection.sftp_relay`, which the command line reads and
does not dial, and the document's credential reference as stored. A record
whose document names no credential -- one saved from a run here -- signs in
with a key that cannot leave this browser, so the export writes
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
re-invite: the secret compare and the run+rotate lock.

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
A limit: where the configuration holds no `metadata` and the acceptance is given no input file, it names no column, and the next `alcove exchange`, which then sends none, is refused at the terms exchange.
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
the re-invite dials.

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
- **The table.** It has five steps, each to `alcove-managed-exchange/v11`.
  One, from `alcove-managed-exchange/v4`, adds `signingIdentity` in its none
  form, since a v4 record signs nothing. Production builds wrote
  `alcove-managed-exchange/v7`, `alcove-managed-exchange/v8`,
  `alcove-managed-exchange/v9`, and then `alcove-managed-exchange/v10`, and
  every record at any of them is a v11 record, so the other four steps, from
  v7, v8, v9, and v10, move the version alone: such a record reads as the same
  v11 record, and is written at v11 by the next store write that changes it. v9 took a literal of its own because it admits
  what a served reader refuses or drops: an SFTP record that runs here naming
  its credentials by `@` reference, which a v8 reader refuses, and the
  `sftpRelay` of a configuration-only SFTP record's connection, which a v7 or
  v8 reader refuses or drops. v10 takes a literal of its own because it admits
  the `partner-channel-not-reliable` value of `lastRun.failureKind`, which a
  v9 reader refuses, and the `common_id` type in its document's linkage terms or
  metadata, which a v9 reader refuses too. v11 takes a literal of its own
  because it admits the `shared-name` and `message-write-unconfirmed` values of
  `lastRun.failureKind`, which a v10 reader refuses. v11 also takes `lastRun.turnKeyFailure`, with no literal of its own. v11 also takes
  `lastRun.oversizedInput`, with no literal of its own. v11 also takes the
  `sftp-connections-refused` value of `lastRun.failureKind`, with no literal of
  its own. v11 also takes the `partner-data-unusable` and `other-run-files`
  values of `lastRun.failureKind`, and `lastRun.filesIgnoredPastAgeMs`, with no
  literal of their own. A served reader names a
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

Production served v4 from that release, then v7, v8, v9 and v10.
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
condition, and only the three clearers may. After the steps, the read drops the
answer [an earlier build's hold](#a-record-an-earlier-build-put-on-hold) stored
on it. A version no step can carry the condition
from has no step, so its record is refused whole, no surface renders an
invitation control over a record that does not load, and re-establishing the
exchange is the delete-and-re-invite. A page running older code than the record
it reads refuses the record rather than reading it as unanswered.

#### Local settings of the document

Five settings of the stored document are this party's alone: `includeOwnColumns`
(which of its own columns its result file holds), `includeMatchingKey` (whether
that file ends with the `matched_on_key` column), `csvDelimiter` (how its input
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
  off core's entry form, an own-columns
  choice on a count-only exchange, or a matched-key choice on terms that leave
  this party no key to name, fails the write and nothing is stored.
- **Only what changed.** A save writes a setting only where the operator changed
  it, so a document that is not edited keeps each setting as it stated it -- an
  absent `csvDelimiter` stays absent rather than becoming a comma. Clearing the
  own-columns choice, the matched-key choice, the retention note, or the
  allowed relays drops the field; a changed delimiter is written as the value
  chosen, and changed allowed relays as the entries typed, each normalized as
  core normalizes an entry.
- **Allowed relays.** Core's entry rule is their only bound. An empty list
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
  too a save leaves the stored value as it is. The allowed-relays control is
  offered only on a webrtc connection; elsewhere a save leaves the connection
  as it is. On a webrtc connection it is shown where the document holds a
  list, where the field holds text, or where the record's runs list a TURN
  or WebSocket relay url for the list to keep or leave out: a browser-run
  record's as `runListsRelay` reads them, in
  `apps/web/src/psi/transport/runRelayPlan.ts`, and a configuration-only
  record's as core's `selectRunRelay` lists them; hidden, a save leaves the
  connection as it is.
- **What reads them.** The next run takes the edited document: it reads its input
  and writes its result by `csvDelimiter`, composes its result under
  `includeOwnColumns` and `includeMatchingKey`, and writes
  `retentionDisposition` into the exchange record it files. The command-line export and the export artifact hold the edited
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
created, absent where none are set; the other three come from the setup's own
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
`expires` unchanged. The settings card sends `tokenMaxAgeDays` on every save,
`null` while the policy is off, so a `null` on a record with no policy, or the
stored number, re-derives nothing.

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

Every runner -- the attended Run and the scheduled one alike -- records its
`lastRun` through one field-scoped store write
(`recordManagedExchangeLastRun` in
`apps/web/src/psi/managed/managedExchangeStore.ts`), which leaves the secret,
the document, and the schedule untouched. An entry that lands is also put at the head of
`recentRuns`, in the same write; the [schedule advance](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake) does
the same with the entry it holds. Two rules decide whether the entry it is handed lands,
and each drops the entry whole rather than writing part of it:

- **Monotonic on `at`.** An entry stamped before the stored one is dropped. The
  [run+rotate lock](MANAGED_EXCHANGE_CUSTODY.md#the-secret-is-a-linear-resource) serializes the runs it
  binds, but not every entry reaches this write from inside it -- a run that
  fails stamps and writes its bookkeeping tail
  (`apps/web/src/psi/managed/managedRun.ts`) after its lock has released -- so
  an entry stamped behind the stored one can still arrive; this rule makes it a
  no-op instead.
- **A failure MUST NOT overwrite a success stamped after its own run began.**
  Every write states the instant its run began -- stamped before the run's first
  check, so it precedes every act the run makes -- and an entry whose outcome is
  not `"succeeded"` is dropped when the stored entry is a `"succeeded"` one
  stamped at or after that instant. The rule above does not cover this: a
  failing run's bookkeeping tail is stamped after its lock has released, so
  another context can run a whole exchange under the lock and record its success
  in between -- leaving the failure as the newer stamp, which would otherwise
  land over that success.

The second rule is what makes an inter-attempt yield safe (see [Occupying a due
window](MANAGED_EXCHANGE_SCHEDULE.md#occupying-a-due-window)): the free interval it opens is exactly when an
attended run can complete inside a scheduled window, and every ordering that
would have erased that run's success reduces to a failing run stamping over it.
A success is the entry nothing re-derives -- a window that recorded one and then
folded to a miss counts a window that was met -- so a stamp sharing the run's
start instant is kept as well.

The rules are the store write's, not a runner's, so they hold for a refusal
recorded inside the lock (an input rejection, a failed rotation persist) exactly as for one the runner classifies
after the fact. They do not reach the entry a [schedule advance](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake)
carries: that one is the catch-up walk's verdict on an already-closed window
rather than a run in flight, so it states no run
start and the monotonic rule is what holds a newer success off it. Where that
rule drops the entry, the schedule still advances, since the window did close.

A stored entry stamped later than the writer's own clock holds nothing off, for
the run write and the schedule advance alike: the incoming entry replaces it. A
stamp from the future -- a clock that ran fast and was corrected, or a record
imported from such a machine -- would otherwise drop every later outcome until
wall time passed it, the same stamp [catch-up](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake) already
refuses as evidence.

Both writes compare stamps as the instants they denote, never as strings: the
record schema admits fractional seconds of any length, so the order of two
strings is not the order of their instants. A stamp with no UTC designator,
which the schema refuses, denotes no instant, so a stored entry with one holds
nothing off.

Neither rule reaches the [standing condition](#the-standing-condition) an entry
raises. They choose which of two runs' **stamps** the record keeps, while the
condition is not one run's stamp but evidence nobody has answered, so a run that
met one raises it whether or not its own entry lands.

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

A partner whose linkage terms changed since the last run is met at the terms exchange ([TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)); the run hands core an `onTermsChange` (`managedTermsChangeHandler`, `apps/web/src/psi/managed/managedTermsProposal.ts`) and core states the change as a `TermsDelta`. What is written depends on who is there to answer:

- **Attended, accepted.** The record's `exchangeFile` takes the partner's terms in one field-scoped store write (`persistManagedRunTermsChange`, through `applyManagedExchangeTermsChange` in `managedRecordTerms.ts`), awaited before the run continues, so before any key or payload moves. The write is made only while the stored record holds the terms the run ran; where an operator's terms write moved the record past them, it writes nothing, the operator's write stands, and the run goes on or is refused as core decides. Where the run can continue (`TermsChange.continuable`), the write is the command line's attended one: `linkageTerms` becomes core's adopted terms, whose `payload.receive` is the partner's send set, and `expectedPartnerDeduplicate` is left as it was. Where it cannot -- a change to terms the run was prepared under, or to the partner's `deduplicate` -- the write is the apply below, and core then refuses the run; the run's bookkeeping records nothing for it, since nothing about the exchange failed and the next run holds the new terms.
- **Attended, declined.** Nothing is written. The run refuses with a `TermsChangeRefusedError` and records a `"terms-change"` failure.
- **Unattended.** The run keeps the partner's terms as the record's `termsProposal` local sibling ([The backup and import markers](MANAGED_EXCHANGE_CUSTODY.md#the-backup-and-import-markers-local-siblings-never-in-the-artifact)), replacing an earlier one, refuses with a `TermsChangeRefusedError`, and records a `"terms-change"` failure, which earns a [between-visit notification](#the-between-visit-notification-opt-in). A proposal the store does not keep leaves the refusal standing, its message stating the store failure.

**Applying a kept proposal.** The next visit shows the kept change with Apply and Decline, both offered while a run is in flight. Apply takes no lock -- a run in flight runs the terms it read when it took the [run+rotate lock](MANAGED_EXCHANGE_CUSTODY.md#the-secret-is-a-linear-resource), its own terms writes leave the applied ones stored ([Single-owner invariant](MANAGED_EXCHANGE_CUSTODY.md#single-owner-invariant)), and the next run holds them -- reads the stored proposal again, and applies that one only where its `proposedAt` is the one the operator reviewed; no proposal stored, or another one, refuses and writes nothing. The write compares the stored secret with the one the record held when the proposal was read, and refuses without writing where a run's rotation or a re-invite replaced it since ([Single-owner invariant](MANAGED_EXCHANGE_CUSTODY.md#single-owner-invariant)). It then writes the partner's terms and nothing else: `linkageTerms` derived from the partner's terms as an acceptance derives them (`deriveAcceptedLinkageTerms`), keeping this party's `identity` and `deduplicate`, with `payload.receive` the partner's send set; and `expectedPartnerDeduplicate` the partner's stated `deduplicate`. A `lastRun` holding a `"terms-change"` failure is dropped in the same write, as a re-invite drops the failure it recovers: the change it refused is the one applied. The proposal is then removed. Decline removes the proposal and writes nothing else, so the next run refuses the same way until the partner's terms match the record's again.

**What the surfaces show.** A `"terms-change"` failure is shown from two stored facts alone: the `lastRun` kind and whether a proposal is stored. With one, the run surface's alert, the saved-exchanges row, and the between-visit notification state that the partner's terms changed and point at Apply or Decline. Without one -- declined at the question or on the panel, not kept, or dropped as invalid -- they state that the change was declined and that the next run the operator starts asks about it again, and name no Apply.

**The matched-key setting.** Either write drops a stored `includeMatchingKey` where the terms it stores leave this party no key to name, as [a terms update](#a-terms-update) does. The question an attended run asks and the kept proposal's panel then state that taking the change on turns the setting off, and why; the alert after an accepted change the run cannot continue under states that it was turned off. Both statements are worked out from the record as read when the run started or the panel loaded, so a setting turned on after that point, during the run or in another tab, and then dropped by an accepted change is turned off without a statement; the saved exchange's settings show it off.

**Clearing.** A successful run removes any kept proposal, best-effort: terms agreed on with the partner leave nothing a proposal could still take on, and one left behind is one the operator can still decline. So does an attended run that accepted the change.

Neither write changes the secret, the connection block, or the schedule, and neither moves the record's `schemaVersion`: the proposal is a sibling rather than a record member, and the `"terms-change"` kind is in `alcove-managed-exchange/v4`, the version `0.9.0-beta.1` shipped. A failure kind added later falls under the [version rule](#versioning-a-stored-record-is-migrated-on-read).

#### A terms update

A runnable record changes its own terms between runs and tells its partner through the same terms update `alcove terms update` makes, and applies a partner's update as `alcove terms apply` does ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#terms-update)); the code is `apps/web/src/psi/managed/managedTermsUpdate.ts`.

- **The columns this party sends.** Offered where the document declares `metadata` and its terms send payload (not `psi-c`, and `output.shareWithPartner` true). The operator chooses which of the columns whose `role` is `payload`, `ignored`, or `identifier` are sent; a `role: linkage` column is left as it is, unless a run takes it as the record identifier ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#type-inference-from-column-names)): that column's `isPayload` is then the operator's choice too, and its stored `role` stays `linkage`. One field-scoped store write (`persistManagedExchangeSentColumns`, through `applyManagedExchangeSentColumns` in `managedRecordTerms.ts`) sets each changed `payload` or `ignored` column's `role` and `isPayload` to `payload`/`true` or `ignored`/`false`, and an `identifier` column's `isPayload` to `true` or `false` with its `role` kept, as the setup's column step does, and restates `linkageTerms.payload.send` from the edited metadata (`termsStatingDeclaredPayloadSend`), so the next run states the new set. The page passes the write only the columns the operator changed, each as sent or not sent, and every other column is left as stored; with no column changed, nothing is written. The page also lists, unsent, the named columns of the input file that `metadata` does not declare: from the header of the working folder's input file, read when the page opens and each time its window gains focus, or, where that file cannot be read, from the header of a file the operator chooses. That read (`readManagedInputColumns`) stops at the header and keeps no row value. A header holding none of the columns `metadata` declares lists none of its own, and the page says so instead. The same write adds each one chosen to send to `metadata`, with the `type` inferred from its name, `role` `payload`, and `isPayload` `true`, before it restates `payload.send`; one not chosen is not written. An undeclared column a `standardization` entry names as its `input` is listed as used to match, and its choice is not offered. The write is refused, with nothing written, where the stored document does not offer one of them; the page then reads the record again and says the choice was not saved. It takes no lock: a run in flight states the set it read when it took the [run+rotate lock](MANAGED_EXCHANGE_CUSTODY.md#the-secret-is-a-linear-resource). The secret, the connection, `expectedPartnerDeduplicate`, and the bookkeeping are untouched.
- **Making the update.** The update is composed from the stored `linkageTerms` and `metadata` by core's `termsUpdateFor`, the function `alcove terms update` composes it with, and encoded under `sharedSecret`, so a record and a command-line configuration holding the same terms, metadata, and secret make byte-identical updates. Nothing is written, and no lock is taken: an update made while a run is in flight is made under the secret that run then rotates, so the partner's apply refuses it as `partnership` once the run completes, and a new update is made. The update is shown in the copy row an invitation code uses, not downloaded.
- **Applying a partner's update.** The pasted text, with whitespace removed, is decoded under `sharedSecret` by core's `decodeTermsUpdate`, and refused on the check that fails: `format`, `partnership` (made under another secret: another exchange, or one a run has since rotated), or `authentication`. It is then refused as `own-terms` where the update's `identity` equals the record's own `linkageTerms.identity` -- the check `alcove terms apply` makes, since applying one's own update would swap this party's side of the terms for the partner's -- and passed through the terms-update write (`applyManagedExchangeTermsChange`, its `update` scope), the `apply` write of [A refused terms change](#a-refused-terms-change), which derives this party's terms from the update's through `@alcove/standardization`'s `deriveAcceptedLinkageTerms`, as `alcove terms apply` does. It is refused as `not-runnable` where that derivation refuses the update's terms -- `psi-c` terms outside the count-only shape, a `deduplicate` no implemented strategy matches, an element transform that does not compile, or derived terms that are not a valid terms document -- and as `not-applicable` where the record that write produces fails the record schema. It is then refused as `not-runnable` where a run under the terms that write stores, beside the record's own `metadata` and `standardization`, would refuse before it sends anything: core's `assertTermsRunnable`, the check `alcove terms apply` makes before its write, refusing count-only terms beside metadata that transmits a column, a standardization that does not match the terms, an algorithm, `deduplicate`, or fan-out this build does not implement, and a transform step that does not compile. Either `not-runnable` refusal shows core's message naming the rule, the one `alcove terms apply` prints for the same update. An update that passes is shown as the delta core's `compareTerms` finds between the record's terms and the update's, holding the partner to the record's `expectedPartnerDeduplicate` as a run does, through the display a run's terms change uses (`termsDeltaSections`). On Accept, the stored record is read again, with no lock taken, and checked again, so an update a run's rotation or a re-invite has since overtaken is refused there as `partnership`; the write compares the stored secret with the one that read holds, and refuses as `partnership` without writing where it was replaced between the read and the write. It is written through that same write (`persistManagedExchangeTermsChange`) only where its delta, and whether the write turns off `includeMatchingKey`, still equal the ones shown, and refused as `changed` otherwise. Where the stored document sets `includeMatchingKey` and the terms the write stores leave this party no key to name (`@alcove/linkage-terms`'s `matchingKeyUnavailableReason`), the write drops `includeMatchingKey` with the terms, as every `applyManagedExchangeTermsChange` write does, rather than failing the record schema; the shown change states that accepting turns the setting off, and the notice after Accept states that it was turned off. A stored terms proposal is then dropped, best-effort, since the partner's newer terms answer it. Every refusal writes nothing.

An update is neither made nor applied for a record whose `expires` has passed, or whose terms name no `identity` (absent, blank, or the `alcove init` placeholder, through `@alcove/linkage-terms`'s `unnamedPartyIdentity`), as `alcove terms update` and `alcove terms apply` refuse an expired key file and an unnamed identity. One function, `managedTermsUpdateRefusal`, decides both; the page withholds both controls on it, and the make, the read, and the apply re-evaluate it at the time of the call. The record's `schemaVersion` does not move: the column choice and the apply change values of fields the record already holds.

#### The standing condition

A `"storage"`, `"partner-storage"`, or `"auth"` failure is the one class whose remedy is out-of-band --
re-inviting the partner, or the confirmation that tells a desync from an attack --
and it is also the class a later run's stamp would quietly consume: a no-show
replaces `lastRun` with an entry that records no failure kind at all. The
`standingCondition` field is that evidence held where no run stamp reaches it.

**Raised** by any `lastRun` entry whose `failureKind` is `"auth"`, `"storage"`, or
`"partner-storage"`, at that entry's own instant. The first raise stands: a later condition leaves the
standing one as it is, since answering is a single act over everything that stood
before it, and the earlier evidence is the one still unanswered. One
exception is an `"auth"` raise over a standing `"partner-storage"` condition,
which replaces it: this device's own failed handshake is local evidence, and the
partner's report is a claim. The other is an `"auth"` raise over a standing
`"storage"` condition, which replaces it where the record
lists a success after the condition's `since` and no later than the
handshake: that success put both sides on one secret, so the failed save no
longer explains the handshake. It is raised at two sites, and needs both:

- the `lastRun` write above, which every runner records through; and
- the [schedule advance](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake), which carries the condition its
  window's run raised. That is the second chance for the window whose run could
  not write at all: a store failure spanning the rotation write and the run's own
  best-effort bookkeeping write, recovering in time to answer the advance, would
  otherwise leave the plan moved past a window that neither ran nor recorded
  anything. It lands under the same plan condition as the rest of the advance,
  and only while the record holds the secret that run read, so it is a second
  chance and not a guarantee.

**Cleared** -- returned to the `"none"` form -- by exactly three things, and
nothing else, but for the one exception below:

- the operator's explicit clear-and-acknowledge on the exchange's page, which for
  an unexplained handshake failure is the two-outcome gate (see
  [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#a-standing-condition-outlives-the-run-that-raised-it));
- a **re-invite**, in the same rotation transaction that drops `lastRun` -- the
  fresh secret is what the condition's recovery asked for;
- **deleting** the record, which takes it along with everything else.

A no-show never clears it, and neither does a successful run on its own: a later
success rules out neither a third party's attempt nor an accidental self-fork,
which are exactly the readings the confirmation exists to separate. A no-show
cannot clear it structurally as well as by rule -- clearing runs only off a
rotation write, a success's stamp, or an operator's act, and a no-show is none
of them.

**The exception: a failed-save condition.** A successful run clears a
`"storage"` or `"partner-storage"` condition. Both
sides stored the next secret in that run, which answers a failed save on
either side. Where that run used a previous secret, its heal note asks
whether a second copy of the exchange runs. The
`lastRun` write clears it where the entry it is handed is a success stamped
after the condition's `since`, or where the record already lists such a
success stamped no later than the writer's clock, so a failed save's entry
arriving after a later success raises nothing; the [schedule
advance](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake) clears it by the same rule.
Like the raise, the clear holds whether or not the success's own entry lands.
An `"auth"` condition is cleared only by the three acts above.
Neither write clears it while the record lists a run after the condition's
`since` holding a failed save on this device or a failed-closed handshake,
whichever side of the success it falls: the first raise kept that run off the
record, so the condition stays standing for the operator's acknowledgement.

The condition tiers as the equivalent `lastRun` entry would: a `"storage"`
condition is the benign persist-failure state, a `"partner-storage"` condition
is the partner's persist-failure state, and an `"auth"` condition is the
benign restore state while the import marker stands and the unexplained state
otherwise. Surfaces read it where the record's own bookkeeping has no failure to
show, and they phrase it as the standing state it is rather than as a reading of
the last run, which may since be a no-show or a success.

It supplies the tier in one further place: a recorded unexplained handshake
failure standing beside a `"storage"` condition is treated as the storage tier,
since the persist failure explains that handshake -- a one-sided persist failure
leaves the two parties on different secrets, and the handshakes after it fail
closed. It is the Tier 1 reading ("the record holds a benign explanation") made
durable rather than a rule of its own, and the rationale for that tiering,
including what an adversary gains by provoking the benign reading, is [Telling a
desync from an attack](../notes/managed-exchange-design.md#telling-a-desync-from-an-attack).
A recorded benign cause is not displaced by either rule: it is the run's own
actionable state, and the condition stands until something clears it.
A handshake that fails closed after a success raises an `"auth"` condition of
its own and tiers as one: the success cleared the `"storage"` condition, or,
where a run listed after the condition kept it standing, the `"auth"` raise
replaces it (above).

A `"partner-storage"` condition supplies its tier only where the last run
records no failure or a no-show. A handshake that fails closed after one raises an
`"auth"` condition in its place, which takes the Tier 2 confirmation across the
windows after it: the partner's reported save failure is the other side's claim,
which anyone holding the current secret can send, so it is not local evidence.
A `"partner-storage"` condition is raised only by the partner's abort read on the channel its handshake authenticated.

A standing condition on its own holds no window: the scheduled runner opens each one as before, and
since each party derives its rendezvous from the secret it holds
([Derived, never stored](#derived-never-stored)), a window after a one-sided
persist failure finds no partner, recorded as a no-show, or fails closed at the
handshake where the two do meet.

#### The suspected-compromise answer

The two-outcome gate's "No, or I'm not sure" answer (see [Telling a desync
from an attack](../MANAGED_EXCHANGE.md#telling-a-desync-from-an-attack)) turns
the exchange's schedule off: one write removes the record's `schedule`, and
nothing else of the answer is stored. The page then states that the schedule is
off and shows the advice for a possible compromise, until the partner's new
invitation is taken on the page, a run starts, the operator gives the partner's
confirmation or clears the condition, or the page is left.

- **The condition stands.** The answer neither raises, alters, nor clears one,
  so the gate is asked again at a later visit. While a failure with no local
  explanation, or one after a restore, stands on an exchange with no schedule,
  the page states beside it that the schedule is off.
- **It withholds nothing.** The attended run, the re-invite, an invitation from
  the partner, and turning the schedule on again are each the operator's own
  act, taken with the advice shown.
- **A failed write is stated.** The page then says the schedule is still on and
  where to turn it off. The waiting run is stopped all the same, and a scheduled
  attempt it stopped is then followed by another while its window is open, since
  the schedule is still on.
- **A waiting run of the same window is stopped**, attended or scheduled, by the
  stop a re-invite uses ([Stopping a waiting
  run](MANAGED_EXCHANGE_CUSTODY.md#stopping-a-waiting-run)). The page states the
  stop, and shows no advice to run the exchange again beside it.
- **A run past that point goes on**, and the page says so while it does. A run in
  another window or tab, or in the installed app, is not reached.
- **A run pressed but not yet started is not stopped.** One still in its network
  check or folder permission prompt starts after the answer, and its start takes
  the advice off the page.
- **No scheduled attempt follows.** A scheduled attempt reads the record again
  before it connects, and the write that removes the schedule starts before the
  stop, so the answer stops the attempts after the one in progress as well as the
  windows after it.

#### A record an earlier build put on hold

Builds 0.9.0-beta.1 and 0.9.0-beta.2 stored the answer as a `response` member of the
raised condition, `kind` (`"compromise"`) and `at` (ISO 8601 UTC), and refused
scheduled runs and invitations while it stood. A read of a record holding one
drops `response` and `schedule` and takes the condition as an `"auth"` one with
its `since` kept, so no scheduled run starts until the operator turns the
schedule on, and no later success clears the failure the operator answered. The
next write of the record stores that form, so a schedule turned on afterwards
stays on. The [backup artifact](MANAGED_EXCHANGE_CUSTODY.md#export-artifact) is
read by the same rule. `schemaVersion` does not move, since the stored shape
loses an optional member a build that knows it reads as absent. A `response` of
any other shape is refused with the record. The code: `withoutStoredHold`
(`managedExchangeRecord.ts`).

#### A re-invite while a run is in flight

The re-invite takes the record's [run+rotate
lock](MANAGED_EXCHANGE_CUSTODY.md#the-secret-is-a-linear-resource) with `ifAvailable` before it reads the
record, and refuses while a run holds it; under the lock it reads the stored
record and composes over that copy, whatever copy the page showed. Both
re-invite controls are withheld while the page reads a run as holding the lock, with a
reason stating where the run is: in this app window and waiting for the
partner, with a control that [stops it](MANAGED_EXCHANGE_CUSTODY.md#stopping-a-waiting-run) and then
re-invites; in this app window and exchanging data with the partner; or in
another window or tab of this app, or the installed app, which closing that
window ends, or, for a scheduled run, turning the schedule off, which ends
that window after its current attempt. Ending the run restores the controls.

### The schedule object

The optional `schedule` object, the run window it defines, the run bookkeeping that counts missed windows, and the scheduled lines and command rules of the command-line export (its mount paths and its PowerShell and pasted-text quoting) are specified in [MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md).

### Re-supplied each run

These are never persisted in the record. They are supplied at each run -- by
the scheduled runtime, or by the operator on an attended run.

| Input | Why it is not persisted |
| ----- | ----------------------- |
| The input file's contents | Never persisted -- the record holds a pointer to the folder the file stands in at most (`workingDirectoryHandle` above), never content. The file is read in the browser at each run, exactly as the one-shot flow reads it. Nothing from it leaves except in the exchange's encrypted messages to the partner, which neither the coordination server nor a relay can read (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#invitation-contents-and-confidentiality)). See [The input file each run](../MANAGED_EXCHANGE.md#the-input-file-each-run). |
| Any connection credential | The persisted document's connection block is composed from a credential-free locator (see [The connection block](#the-connection-block-credential-free-by-composition)), so no credential is representable in the record. |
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
  is core's.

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

A run with nobody present builds the same results file an attended run builds and
has no one to hand it to. The run **writes** the file into the working folder it
read its input from (`workingDirectoryHandle` under [Persisted across
runs](#persisted-across-runs)); whenever that grant or write does not hold, it
**parks** the file: a third local sibling, in its own
origin-local store keyed by the record `id`, holding what each unattended run
produced until the operator returns for it or the retention releases it.

**Which of the two a run takes.** The folder first, parking as the fallback:

| The run finds | What it does | What the next visit is told |
| --- | --- | --- |
| A grant held, permission `"granted"`, write lands | Writes the results into the folder | The folder and file name the results went to |
| A grant held, permission not `"granted"` (never honoured unattended, or revoked) | Parks the results; never prompts | The results, and that the folder could not be written to without asking |
| A grant held, write throws | Parks the results | The results, and that the write to the folder failed |
| No grant held | Parks the results | The results |

The permission is queried, never requested: a run with nobody present has nobody
to answer a prompt, so a grant that is not already in force is the second row,
not a prompt nobody sees. Neither a failed write nor a failed park may restate
the run's outcome: it rotated, disclosed, and succeeded before any of this.

**An attended run writes the same file and parks nothing.** An attended run of
an exchange holding a grant writes its results into the folder through the same
writer, under the same name, with the same queried-never-requested permission:
the write follows the run, past the gesture a prompt would need. It still offers
the download, and its completion surface states where the file went or why it
did not land. It leaves no entry here, neither the results nor a written note:
the operator is present, holds the download, and has read the outcome. An
attended run of an exchange holding no grant writes nothing and offers the
download alone.

**What an entry holds.** One entry per run, in run order, as one of five shapes.
Every shape holds `runAt` (ISO 8601 UTC, the run's own bookkeeping stamp) and an
optional `pairTableFactors`, the two declared record counts described under
"What a run projects and what it keeps" below:

| Shape | Further fields | What it means |
| --- | --- | --- |
| Results | `fileName` (the download name: the exchange's label and the run's stamp), `csv` (the results file as a `Blob`), optional `matchedRecordCount`, optional `fallback` (`"ungranted"` \| `"write-failed"`), optional `receipt` | The run's results, waiting for the operator; `fallback` names why a granted folder did not take them, and is absent where no grant was held |
| Written | `kind: "written"`, `fileName`, `directoryName` (the granted folder's own name, the leaf a handle reports -- no path is disclosed to the app), optional `matchedRecordCount`, optional `receipt` | The run's results are in the granted folder; this entry is the note saying where, and holds no rows |
| Storage refused | `kind: "storage-refused"`, optional `receipt`, optional `receiptNotKept` (`true`) | This browser would not store that run's results; the rows are gone and the run itself completed. `receiptNotKept` is present where the run's signed receipt was to be kept here and this browser would not store it either |
| Too large | `kind: "too-large"`, `resultBytes` (what the results file weighed), optional `matchedRecordCount`, optional `fallback` (`"ungranted"` \| `"write-failed"`), optional `receipt` | The run's results were above the size this browser keeps; none of them are here, none were shortened to fit, and the run itself stands. `fallback` names which folder outcome preceded the bound, on the same values the results shape holds, and is absent where no grant was held |
| Receipt | `kind: "receipt"`, `receipt` | The run signed a receipt and produced no results file |

**A signed receipt is filed by the rule its results follow.** A scheduled run of
an exchange that signs files its signed receipt as it files its results, under
the name `alcove-receipt-<label>-<stamp>.json`, stamped as the results file is.
The `receipt` field says where it went: `{kind: "written", fileName,
directoryName}` where the granted folder took it, or `{kind: "kept", fileName,
receipt}` holding the receipt as a `Blob` where no grant was held or the write
failed. The receipt and the results are written separately, each to the folder
when its own write succeeds and kept in this browser otherwise, so the two can
land in different places; the run's entry records where each went. The receipt
is kept whatever the results weighed. Where this browser would not store the
results, the storage-refused entry holds the `receipt` field, and where it
would not store that entry either, the run records the storage-refused entry
with `receiptNotKept` in place of a kept receipt, or with no receipt field in
place of a written one, whose file stays in the folder.

A written entry is the one results shape that leaves no row value at rest in the
browser: the rows are in the operator's own folder, under whatever protection
that filesystem gives them, and the retention below applies to the note alone. A
kept receipt holds no row value either: public certificates, signatures, the
agreed-terms hash, session-keyed payload MACs, the binder, and the partner's
linkage terms ([EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#signed-receipt-file),
"Contents and custody").

The results CSV and the run's signed receipt are the whole of what is parked. The
run's exchange record and its verification keys are not: the record is already
filed to [the accounting of disclosures](MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures), and
parking a second copy of it beside the rows would put the same artifact in two
stores with two lifetimes. A run that produced no result table -- a count-only
run, or one whose agreed terms give this party no output -- parks nothing but its
signed receipt, where it signed one.

**What a run projects and what it keeps.** Two sizes, one measurement.

- **The bound.** A parked results file is bounded at **`MAX_PARKED_RESULT_BYTES`,
  which IS the web app's CSV intake cap `MAX_CSV_FILE_BYTES`**
  (`apps/web/src/psi/resultSizeProjection.ts`, `packages/csv/src/file.ts`),
  not a second figure: a result too large for this app to read back as an input
  is not one it holds at rest for the operator, so raising the intake cap raises
  this bound in the same edit. A unit test pins the derivation. The bound is
  weighed against the built file's own bytes, and only on the parking route --
  the granted folder takes a result of any size.
- **The projection.** The results file holds one row per matched pair, so a
  projected pair count converts to a file size through the writer's bytes per
  pair -- the arithmetic behind the pair-table advisory
  ([DEDUPLICATING_MATCHES.md](DEDUPLICATING_MATCHES.md#deriving-one-table-from-the-exchanged-association-maps),
  "The advisory bound is 10,000,000 projected pairs"), whose measurement this
  reads: **`RESULT_BYTES_PER_PAIR` = 41**, the widest of the shapes measured
  there. The pair count is the product of the two DECLARED
  record counts, which is what `pairTableFactors` holds -- present only where the
  agreed cardinality makes the pair table their product (`many-to-many`), absent
  under every other, where a single record count bounds it and there is no
  product to project.
- **Why the widest cost.** The projection warns rather than refuses, so it takes
  the direction that warns early: at the widest measured shape it reaches the
  bound while a narrower result of the same pair count still fits. A run whose
  projection is over the bound is warned about once, in the run schedule
  section, where a folder is granted, before the run it speaks about.

**Why it cannot be a record field.** Two reasons, either sufficient. The export
artifact must not hold row values, and a sibling store makes that exclusion
structural, as it does for the markers and the accounting: the exporter reads
only the record. And the record schema drops a member it does not name rather
than rejecting it, so a delivery-state field on the record would make every
later delivery shape a `schemaVersion` event, lest an older build drop the field
at its next write.

**The retention is arithmetic, not a timer.** An entry is offered and kept while
`now` is before `runAt` plus the retention, which is **30 days**. There is no
stored expiry field: the bound is derived from the entry's own run instant at
every reading, so the number a surface states and the number enforced cannot
drift apart. The rule is applied inside every transaction over the store, the
read included, and an entry past it is deleted there rather than merely withheld
-- so the stated retention holds whether or not any sweep fires, and no code path
hands a caller an entry it has released. A transaction runs only when the app
reads or writes that exchange's store, so an exchange nobody revisits and that
never runs again keeps a past-retention entry on disk until one of those two
happens. An entry whose `runAt` this reader
cannot place on the clock -- the same UTC-designator rule the record's stored
instants take -- is dropped by that same rule: it can be held to no retention at
all, and content at rest that nothing bounds is what the rule exists to prevent.
A read that empties the value removes the key, leaving no envelope behind.

**Clearing is the operator's own bound, beside the retention.** One step removes
everything this exchange's runs left in the store -- the parked rows, the written
notes, and the recorded states -- and removes the key itself, so no envelope is
left at rest. It reads nothing first, so it also removes a value this build
refuses, the one state the read offers no other way out of. The written notes go
with the rows rather than staying behind them: a note holds the granted folder's
own name, which [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)
classes as presence and shape at rest. What is in the operator's own folder stays
there, and the accounting of disclosures is untouched.

**A result above the bound is a recorded state too, and parks nothing.** The
results are kept whole or not at all: nothing is parked, nothing is shortened,
and the too-large shape above stands in their place under the same `runAt`,
naming what the file weighed. Its remedy is the working-folder grant, which the
bound does not apply to -- and the entry's `fallback` decides which step that
grant is, because a result this size reaches the bound from every folder outcome
above but a landed write: choose a folder where no grant was held, grant the
folder again where the run could not use the grant with nobody present, or check
the folder still exists and has room where the write failed. The next visit's row
and the run's own diagnostic line each name the case rather than the grant alone.
The run's own bookkeeping is untouched, as it is for a refusal: the run rotated,
disclosed, and succeeded before any of this.

**A storage refusal is a recorded state, not a silent drop.** A run whose results
the store will not take -- the quota refusing the rows is the expected case --
records the refused shape above under the same `runAt`. The entry holds no rows,
which is what lets it be written where the results were not. The run's own
bookkeeping is untouched by either outcome: it rotated, disclosed, and succeeded,
and the parking is downstream of all three. A refusal the store will not record
either leaves only a diagnostic-log line; nothing else is claimed.

**Reader-rejects-unknown, with no recovery arm.** The stored value carries its
own format literal (`alcove-parked-results/v2`), and a reader refuses an
unrecognized version, an unknown key, or an entry that is not one of the five
shapes, rather than loading a shortened set. The refused value is left exactly
where it is, and neither recovery arm the accounting offers is offered here: no
export, because the bytes are matched rows no reading of which this build can
vouch for, and no reset, because destroying results an operator may still want is
not something a read may do on their behalf. The parking write re-reads through
the same parse, so while such a value sits there a later run parks nothing and
cannot record the refused state either; what the operator meets is the unreadable
state itself, and the run's own bookkeeping still states what the run did.
Clearing what this exchange has parked, or deleting the exchange, removes the
value.

**What the format literal does and does not decide.** An optional field added to
a shape -- `fallback` on the results and too-large shapes, `receipt` on those and
the written and storage-refused shapes, `receiptNotKept` on the storage-refused
shape -- or a shape added beside them, as the receipt shape is, leaves
`alcove-parked-results/v2` where it is. Moving it would refuse every entry an
operator has not collected yet, which is the loss the reader-rejects-unknown rule
exists to bound rather than to cause. A newer build reads an entry holding no
`fallback` as the plain case, no grant held, which is what that absence means in
the shape. The other direction the literal does not decide at all: the entry
schema is strict down to unknown keys, so a build that does not know the field
refuses a value holding it whatever the literal says. What bounds that direction
is the continuous-deployment policy -- reject, re-invite, re-create (see
[EXCHANGE_FILE.md](EXCHANGE_FILE.md#versioning-and-compatibility-policy)) -- not
a version the two builds negotiate over.

**What it discloses at rest** is not what the rest of this document describes.
Every other store here holds presence, shape, and aggregate counts; this one
holds matched identifiers and disclosed payload values, unencrypted -- for every
entry but the written one, whose rows are in the granted folder instead. See
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#results-of-a-scheduled-run-at-rest),
which states the reach and the bounds, and claims no at-rest protection.

Removing a managed exchange erases its parked results in the same one-step
removal (see [Removing a managed
exchange](../MANAGED_EXCHANGE.md#removing-a-managed-exchange)).

## The between-visit notification opt-in

The operator's opt-in to OS notifications about scheduled runs (see
[MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#the-between-visit-notification)) is
a **device preference**, not record state. It is stored in origin-local
`localStorage` under `alcove-between-visit-notifications`, holding the literal
`on` and nothing else; any other value, an absent key, and storage that refuses
the read alike mean not opted in. It **MUST NOT** enter the record, a local
sibling keyed by record `id`, or the export artifact: it says nothing about an
exchange, and a device that imports one decides for itself.

What a notification says is derived at the moment it is raised, from the
bookkeeping the window just wrote -- `lastRun`, the schedule's
`consecutiveMisses`, the standing condition, and the backup marker -- and from
the record's `expires`. No status of its own is persisted: whether a state has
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
- [MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md) - the schedule object, the run window, catch-up on wake, and the command-line export's scheduled lines and command rules
- [MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md) - the custody of the stored secret: the single-owner invariant, the persist-before-success ordering, the export artifact, and the reconciling of an import
- [MANAGED_DISCLOSURE_ACCOUNTING.md](MANAGED_DISCLOSURE_ACCOUNTING.md) - the accounting of disclosures: the exchange records each run files, the recovery from an accounting that cannot be read, and the note of a run whose record was not filed
- [KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation) - the rendezvous-peer-id derivation construction
- [EXCHANGE_RECORD.md](EXCHANGE_RECORD.md) - the self-attested per-run disclosure record (a distinct artifact; the managed record is not a disclosure log, and the [accounting of disclosures](MANAGED_DISCLOSURE_ACCOUNTING.md) accumulates these records rather than defining a log of its own)
</content>
