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
unattended path relies on, the local sibling stores beside the record (the
backup and import markers, the accounting of disclosures each run files
its record into with the note left by a run that could not, and the results a
scheduled run parks for the operator's next visit), and the export artifact's
custody model and rollback caveats. It is the
implementation-level complement to the **Managed exchange lifecycle** overview in
[MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md), which says what the feature is for,
its automation goal and platform envelope, its durability and single-owner
contract, and its threat posture; this document covers the on-disk (in-browser)
shape those properties are enforced over. It does
not cover the browser at-rest threat model (see
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)),
the exchange-file artifact the record is composed from (see
[EXCHANGE_FILE.md](EXCHANGE_FILE.md)), the invitation wire format (see
[FILE_SYNC.md](FILE_SYNC.md)), the shared-secret rotation construction (see
[SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md)), or the run schedule and how
the runner counts and occupies its windows (see
[MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md)). Intended readers are security
auditors and implementors.

> **Normative, not aspirational:** the [persist-before-success
> ordering](#persist-before-success-ordering) and the [single-owner
> invariant](#single-owner-invariant) below bind any implementation of this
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
  resource](#the-secret-is-a-linear-resource)); the record stores the current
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
omits (see [Export artifact](#export-artifact)). Its core is this party's own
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

- **Runs are held.** Neither a scheduled window nor the exchange's Run button starts a run while such a url is stored. The hold is derived from the stored lists at each read (`managedRelayUrlHold` in `apps/web/src/psi/managed/managedExchangeRecord.ts`), never stored as a field.
- **What the exchange shows.** The setting and the url's place in it, and the fix for that setting. A url of `ownRelay` names its Connection settings field and line; saving a corrected list lifts the hold, with the secret and the partner pin unchanged. A url of the exchange file's own `stun` or `turn` list is replaced only by setting the exchange up again, and one of `connection.invitationRelay` only by accepting a new invitation from the partner.
- **New values are refused.** A record built from an import, an accepted invitation, or a backup restore, and an `ownRelay` a Connection settings save writes, are read under the refusing schemas, so no new value holding such a url is written.
- **No backup or command-line export.** A held record is neither backed up, by download or into its working folder, nor exported for the command line (`refuseManagedRelayUrlHold` in `apps/web/src/psi/managed/managedExchangeRecord.ts`). A backup holding such a url is refused whole at restore, and the command line refuses a configuration holding one.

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

### Persisted across runs

These fields survive a run, a crash, a tab close, and a browser restart. They
are the standing definition of the managed exchange.

| Field | Type | Notes |
| ----- | ---- | ----- |
| `schemaVersion` | string literal | The literal this build writes, `alcove-managed-exchange/v10`. A reader migrates an earlier version a step leads from (`MANAGED_EXCHANGE_MIGRATIONS`) and refuses any other value ([Versioning](#versioning-a-stored-record-is-migrated-on-read)). One step leads from `alcove-managed-exchange/v4`, whose records sign nothing, and one each from `alcove-managed-exchange/v7`, `alcove-managed-exchange/v8` and `alcove-managed-exchange/v9`, which production builds wrote; no step leads from the earlier development literals, `alcove-managed-exchange/v1` (whose records hold no `standingCondition`) and `alcove-managed-exchange/v2` (whose condition holds no operator response), or from `alcove-managed-exchange/v5` and `alcove-managed-exchange/v6`, which staging builds wrote. |
| `id` | string (UUID) | A locally-generated identifier for this managed exchange, distinct from any rendezvous id. Used only to name the record in local UI; never sent on the wire. |
| `label` | string, at most 120 UTF-16 code units (enforced at write; a character outside the Basic Multilingual Plane counts as two) | An operator-supplied display name for the partnership. Local only; never sent -- but disclosed to any reader of the store (see [Metadata at rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). The length cap is enforced; what the label discloses is not checked and cannot be. The label field states where the label appears, in results and backup file names and in notifications, and the operator applies their own rules to what they write there: **operator cooperation**, exactly as export-source invalidation is. The field's only structural protections are the cap and its never-sent locality. |
| `exchangeFile` | object | This party's exchange-file document, verbatim: the validated `ExchangeSpec` shape both applications share (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md), "The artifact is the CLI config schema") -- the linkage terms both parties validated (column **shape** and disclosed payload column **names**, never a row value), metadata, standardization, the acceptor's `expectedPartnerDeduplicate` -- the cardinality side the accepted invitation declared for the partner, which a re-run holds the partner to (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md#terms-binding-consent), "Terms-binding consent") -- this party's own `includeOwnColumns` output-composition choice, a closed two-value enum naming no column, this party's own `includeMatchingKey` choice, a boolean, this party's own `csvDelimiter` -- the field-delimiter choice its input file is read under and its result file written with, naming no column and holding no row value: one character, or the reserved word `detect` where the operator chose to have the delimiter taken from the file itself, a value distinct from the field being absent; an absent field is read and written with a comma, so every record stored without one keeps reading and no migration pass rewrites it -- and the connection block. A record stored before that rule holds no delimiter: it was read by detection and now reads as a comma, with no `schemaVersion` change, so a recurring exchange whose input is not comma-separated fails closed at its next window, with the single-column delimiter remedy stated at launch. It has **no `authentication` block** (the secret lives in `sharedSecret` below) and is composed exactly as the mint layer composes a downloadable file: assembled from a credential-free locator input, validated through the shared schema, with the **parse result** (never the raw input) persisted. The document's operator-authored free-text fields persist verbatim with it: each metadata column's optional `description` (no schema length bound), each standardization step's `params` (an open parameter map -- an authored cleaning step can embed a literal value, a pattern or a replacement string), and `retentionDisposition` (bounded at 1024 characters, the config schema's text bound), plus the terms' own 1024-bounded payload `description` and legal-agreement `purpose` strings. The retention note field states where the note is saved: with the exchange records, backup files, and configurations. The record stores the document as minted, or as the operator last edited its local settings, so what these fields disclose is the same **operator cooperation** the `label` row describes, and no additional bound or strip pass runs at persist time: the document is kept verbatim, and a document the mint layer accepts must remain saveable as managed (see [Metadata at rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). The document's connection is fixed for the partnership but for its `allowedRelays` and the `server` an inviter's re-invite replaces ([Role: a local `side` field](#role-a-local-side-field-not-the-document)), and a re-invite otherwise re-issues the document verbatim with a fresh secret, a `signing` block's `partnerFingerprint` included, so the first run on the new invitation still refuses a partner certificate other than the pin on file. Its terms change only as a partner's terms change is taken on ([A refused terms change](#a-refused-terms-change)) or through [a terms update](#a-terms-update); exchanging with a different partner is a new exchange. Its five per-party settings -- `includeOwnColumns`, `includeMatchingKey`, `csvDelimiter`, `retentionDisposition`, and a webrtc connection's `allowedRelays` -- are local fields the operator edits in place (see [Local settings of the document](#local-settings-of-the-document)). |
| `side` | enum (`"inviter"` \| `"acceptor"`), or absent | This party's side of the partnership; dispatches a re-run to the matching rendezvous flow (see [Role: a local `side` field](#role-a-local-side-field-not-the-document)). Local-only by design -- not the document's `connection.role`, which no web path reads. Present exactly when the document's connection is `webrtc`, the one channel whose connection names a `role`, or the record [runs over SFTP](#a-record-that-runs-over-sftp): a [configuration-only record](#the-configuration-only-record) on `sftp` or `filedrop` holds none, and a reader refuses a record whose `side` and channel disagree. An SFTP run takes its key exchange role from the exchange's folders, not from this field. |
| `sftpRelayUrl` | string or absent | The `wss:` url of the SFTP relay this exchange's runs reach the server through: the relay the run it was saved from dialed, the relay the operator gave at a pair import, or the backup's, validated by `@alcove/connection-settings`'s rule for an SFTP relay url (`sftpRelayUrlRefusal`) and at most `MAX_SFTP_RELAY_URL_LENGTH` code units. Present exactly beside a `sharedSecret` on an `sftp` connection, so it is what marks a record that [runs over SFTP](#a-record-that-runs-over-sftp); a reader refuses it on any other record. A change to this browser's own SFTP relay setting does not move it. The export artifact holds it in its `local` block, and the command-line export writes it as `connection.sftp_relay`. |
| `workingDirectoryHandle` | `FileSystemDirectoryHandle` or absent | A persisted **pointer** to the exchange's working folder, held where the File System Access API exists (Chromium), in `readwrite` mode: the one grant every run reads its input through and writes its results through, mirroring the single working directory the CLI runs in. **The app reads exactly one conventioned name from the folder and never enumerates it**: each run looks up `input.csv` (`MANAGED_INPUT_FILE_NAME`, the name the command-line export's emitted command also reads) afresh through `getFileHandle` and reads it with `getFile()` at run start; the exchange's page looks up the same name and reads the file's header, for the [columns this party sends](#a-terms-update), under a permission it queries and never requests; the results write looks up and creates only the results file it names, under the exchange's label and the run's own instant, and removes only an entry its own failed write created. The backup a scheduled run writes after its rotation ([below](#the-backup-and-import-markers-local-siblings-never-in-the-artifact)) looks up and creates only its own backup name, and stops without creating anything where the folder already holds an entry under it. That removal is best-effort, a stated limit rather than a guarantee: it asks again only while the platform refuses it for the write lock the aborted stream still holds, for at most `REMOVAL_LOCK_BUDGET_MS` (200 ms), and leaves the empty file standing on any other refusal or once that budget is spent. No entry is listed, no subfolder is opened, and no other file is read. `apps/web/test/unit/psi/unattendedRuntimeBoundaries.test.ts` holds this as far as its two checks reach: a recorder drives `acquireManagedInput`, `readInputFileModifiedAt`, `readManagedInputColumns`, `writeResultsToWorkingDirectory`, and `writeBackupToWorkingFolder` and fails on any folder access other than `getFileHandle`, `removeEntry`, and `name`; a source scan over `apps/web/src` fails on any `getFileHandle`, `getDirectoryHandle`, or `removeEntry` call beyond the known ones, and on any `for await` loop or `.values(`, `.keys(`, or `.entries(` call whose iterated expression names a handle, a directory, or a folder. An iteration elsewhere, reached through a name that says none of those, passes both. The pointer is a reference, never a copy: no input content or row value derived from it persists, which is where the no-second-copy invariant is enforced. It is live, not a snapshot: a `File` already obtained stops being readable once the file underneath it changes, so neither `File` objects nor file handles are kept across runs, which is what makes putting the current period's extract under that name the data-refresh workflow, by an overwrite in place, a rename over the name, or a delete and a create (see [The input file each run](../MANAGED_EXCHANGE.md#the-input-file-each-run)). A folder holding no file under that name at run start fails the read before any connection, naming the file expected and the folder looked in, recorded as a benign `"input"` failure (see `lastRun`), never routed through desync/attack framing. Successive results accumulate rather than overwrite, and a results name never equals the input's. A scheduled run and an attended run write through one writer, `writeRunResultsToWorkingFolder`, so both leave the same file under the same name; the same test file's call-site scan holds that writer to those two callers and the platform write beneath it to that writer, and holds the backup writer, `writeBackupToWorkingFolder`, to the scheduled runtime's backup step. A scheduled run whose grant is not honoured without a prompt or is revoked, and one whose write fails, parks the results instead (see [The parked results of a scheduled run](#the-parked-results-of-a-scheduled-run)); an attended run in either case reports the write that did not land beside the download it offers either way, and parks nothing. The grant is taken under an operator gesture -- where the exchange is put on a schedule, or on the run surface -- never at run time: the directory picker requires a user gesture, and at run time a scheduled run's permission is **queried and never prompted**. An attended run's input read may prompt, under the gesture that started the run, and asks in `readwrite` once so that the same answer also covers its results write, which only queries; a refused or declined request fails the read naming `readwrite`, with the permission failure copy, whose first remedy, choosing the folder again, needs no prompt. While it stands an in-origin script can read and write everything in that folder, and the folder's own name is disclosed to any reader of the store (see [Metadata at rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). A record stored with the earlier separate `inputFileHandle` or `outputDirectoryHandle` reads without either -- the reader drops both keys alike -- so the exchange asks once for its folder and neither old pointer is followed; until a folder is granted, its unattended windows are skipped as `no-working-folder`. Absent on browsers without the API (each attended run re-selects the input file, and no run happens unattended) and never in the export artifact: it is a device- and profile-local platform object stored by structured clone, with no serialization. A record holds a handle only beside a secret, so an import holds none and the folder is granted again: a fresh record has none, and neither has the configuration-only record a pair completes in place. |
| `sharedSecret` | string (base64url, 43 chars / 32 bytes), or absent | The **current** rotated shared secret, matching `SHARED_SECRET_REGEX` (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md)) -- the `.alcove.key` analog the exchange-file document never holds. This is the one at-rest secret in the record. Rotated after every successful run and re-persisted before the run is treated as succeeded (see [Persist-before-success ordering](#persist-before-success-ordering)). A record saved from a completed one-shot exchange starts at the next secret that run's terms exchange derived, which both parties hold; the invitation's secret is never stored. Absent in a [configuration-only record](#the-configuration-only-record), which runs nowhere here; its absence is what withholds the run, and no other field records that. Present only where the document's connection is `webrtc`, or `sftp` beside `sftpRelayUrl`, and the document states no `signing` block asking for a receipt this app cannot sign -- a mode other than `none`, unless it is `certificate` beside a browser identity in `signingIdentity` -- a part this app cannot run; a reader refuses a record holding one on any other channel or beside such a block. |
| `expires` | string (ISO 8601, UTC `Z`) or absent | The instant after which `sharedSecret` must not be used; the recovery when it lapses is re-invite. Absent means no bound is in force. The record inherits the CLI key file's **consumer** semantics for `expires` -- one field, one meaning to every consumer (see [Shared secret rotation and inactivity limit](../SECURITY_DESIGN.md#shared-secret-rotation-and-inactivity-limit), a citation about meaning, not sourcing). Three write paths stamp it. A successful run's rotation write-back stamps the max-age policy alone, `now + tokenMaxAgeDays`, and clears the bound when no policy is set. A re-invite stamps the earlier of the fresh invitation's own `expires` and that max-age stamp, so with no policy, the default, the fresh setup secret is refused past the invitation's expiry until the first successful run's write-back replaces it, as the command line's key file and the one-shot web inviter refuse it. An operator's in-place edit of `tokenMaxAgeDays` re-derives it under the never-move-later rule (see [Edit-time re-derivation of `expires`](#edit-time-re-derivation-of-expires)). |
| `tokenMaxAgeDays` | integer or absent | The operator's max-token-age policy for this exchange, the browser analog of the CLI `authentication.token_max_age_days`, and like it **off by default**: absent means no bound is in force, and a record is created with it absent unless the operator sets one. When set, each successful run stamps `expires` this many days out onto the rotated secret. The reason to opt in is a dormant partnership: rotation caps exposure only for an exchange that actually runs, so an idle stored secret has no automatic exposure bound without it (see [The primary controls](../SECURITY_DESIGN.md#the-primary-controls)). It is a **local field** the operator may edit in place without a re-invite; what the edit does to `expires` is [Edit-time re-derivation of `expires`](#edit-time-re-derivation-of-expires). |
| `schedule` | object or absent | The partnership-agreed run schedule the unattended path executes: the agreed recurrence and run window -- the schedule is partnership-level agreement, coordinated out-of-band exactly as the terms are -- plus the retry bookkeeping for a missed window (the next planned attempt). Absent for an exchange run attended-only. The field-by-field layout is in [The `schedule` object](MANAGED_EXCHANGE_SCHEDULE.md#the-schedule-object). |
| `lastRun` | object or absent | Run bookkeeping the backup state and the tiered desync UX read (see [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md)): `at` (ISO 8601 UTC), `outcome` (`"succeeded"` \| `"failed"` \| `"desynced"` \| `"missed"` \| `"skipped"`), and, for a non-succeeded outcome, an optional `failureKind` (`"auth"` \| `"transport"` \| `"storage"` \| `"custody-unreadable"` \| `"input"` \| `"terms-shortfall"` \| `"too-large"` \| `"partner-set-too-large"` \| `"partner-refused-set"` \| `"partner-storage"` \| `"partner-refused-terms"` \| `"partner-protocol-refusal"` \| `"partner-refused-certificate"` \| `"partner-channel-not-reliable"` \| `"refused-partner-certificate"` \| `"partner-stopped-signing"` \| `"signing-identity-missing"` \| `"turn-provider-credential"` \| `"partner-stop-at-matching-start"` \| `"partner-stopped-responding"` \| `"shard-stalled"` \| `"terms-change"` \| `"cancelled"`). A `"terms-change"` failure records a partner's changed linkage terms the run did not take on, refused at the terms exchange before any linkage key or data moved; its remedy is the operator's decision on the change: Apply or Decline where a proposal is stored, and otherwise a run the operator starts, which asks about the change again ([A refused terms change](#a-refused-terms-change)). A `"missed"` outcome records a no-show: the wait for the other party's runner spent its whole budget with nobody arriving, so no handshake ran. The wait is at the coordination server over WebRTC and in the exchange directory over SFTP, and both record the same outcome. Over SFTP, a partner's file the run ignored as too old is not an arrival. A scheduled run reaches it when an agreed window passes without a completed handshake; an attended run reaches it when its own wait for the partner expires. A wait over SFTP that ignored a file with this side's own name, which may be the partner's, records `"transport"` instead. A `"missed"` outcome has no `failureKind` -- the outcome is the whole account, and it is held apart from `"transport"` (a connection that was made and broke, whose remedy is retrying the connection) and from `"cancelled"` (the operator stopped the run). It is benign, retried at the next window or whenever the operator runs the exchange again, and never routed through the desync/attack framing (see [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#a-missed-window-is-neither-desync-nor-attack)). A `"skipped"` outcome records an agreed window the scheduled runner declined to open because the operator's [compromise response](#the-operators-response-to-it) stood on the record: nothing connected and nothing rotated, so it is neither a run nor a no-show, it has no `failureKind`, and it leaves the miss count where it stood (see [A due window under the operator's compromise response](MANAGED_EXCHANGE_SCHEDULE.md#a-due-window-under-the-operators-compromise-response)). An `"input"` failure records a benign pre-run acquisition problem -- the handle's file missing, moved, or unreadable at run start -- detected before any connection, likewise never routed through that framing; putting the file back clears it, so its surface offers the run again. A `"terms-shortfall"` failure records the other benign pre-run input state, held apart from it because its remedy is not another attempt: the file was read and cannot satisfy every linkage key the standing terms declare, so the run is refused before connecting (by the run-start input guard, or by the run boundary's own `assertLinkageTermsSatisfiable` inside the pre-connection prepare), and the same file refuses identically at the next window. Its remedy is a file covering every agreed key, or terms re-agreed with the partner out of band -- never a retry or a bare re-pick. A `"terms-shortfall"` entry additionally holds `singleColumnInput`, admitted only as `true` and omitted rather than written `false`, when the file the run-start input guard read came out as ONE column -- the shape a file separated by something other than this record's `csvDelimiter` comes out as. The reading is what tells the delimiter remedy apart from a real shortfall of the agreed keys, and by the next visit the launch error that held it is gone, so the next visit's summary and the between-visit notification read it off the entry: where it is set both state the delimiter remedy, and where it is absent both state the agreed-keys copy. A `"custody-unreadable"` failure records the third pre-connection refusal: the record itself failing the runnable check at the run's read inside the run+rotate lock -- gone, not a valid record, or holding a configuration only -- which stops the run before reading the input file and before connecting, and rotates nothing. It is held apart from `"storage"` because the two leave different states behind -- a `"storage"` failure rotated a secret it could not save, which can leave the two parties holding different ones and is recovered by re-inviting, while this refusal precedes the handshake and rotates nothing, so nothing here is a desync and a fresh secret would replace one nothing moved. A `"too-large"` failure records a refusal to send a PSI set of this party's own over the most values its partner stated it can receive, or over the most any receiver admits ([PROTOCOL.md](PROTOCOL.md#the-receive-ceiling)): the first-round check, before connecting against the most any receiver admits and after the terms exchange against the partner's figure, which refuses before any set is sent, including a set whose size that check could not count; and a later round, which refuses its set before sending any of it. It is benign and outside the desync/attack framing. The entry holds no size, as no entry holds a count: the next visit and the between-visit notification state the remedy, and the bound where the entry names one, and only a live launch shows the refusal's own message, with the size where the check counted one. The set over the bound is this party's own, so both surfaces state one remedy: split your input into smaller exchanges. An entry an earlier build wrote may also hold `tooLargeSetOwner` (`"local"` \| `"partner"`); a reader drops it and states that same remedy. A `"too-large"` entry also holds `tooLargeBound` (`"partner-ceiling"` \| `"webrtc-message"`), which bound the refusal found the set over: the most values the partner stated it can receive, or, in an entry an earlier build wrote, the bytes one WebRTC message holds. Both surfaces name that bound, and its figure for the second; an entry without it names no bound. Where the first-round check could not count the set at all, the entry holds `setUncounted` instead, admitted only as `true` and omitted rather than written `false`: no bound was found crossed, so both surfaces say the set could not be counted and name no bound, and a reader states that even beside a `tooLargeBound`. Why the count failed is in the live launch's message only, as no entry holds free text. A `"partner-set-too-large"` failure records a run stopped over a partner's set for a linkage key with more values than `BROWSER_PSI_SET_MAX_ELEMENTS` ([PROTOCOL.md](PROTOCOL.md#the-receive-ceiling)), at one of two points, both after sets of this party's may have been sent -- its sets of earlier rounds, and a sender's setup for the same round: the partner's abort in place of its set, stating the fixed reason "a PSI set is too large to send", or this browser's refusal at the first part of the partner's set inside a round. An entry an earlier build wrote may record a refusal at the terms exchange, before any linkage key moved. Both current cases hold `refusedInRound`, admitted only as `true` and omitted rather than written `false`; the run history states that no linkage key or payload was sent and that the partner may have this party's terms and record count for an entry without it, and for an entry with it states that the run did not complete and that whether any data reached the partner is not recorded. It is benign and outside the desync/attack framing, and the entry holds no count: both surfaces state the cause and the remedy, the command-line application or a smaller input on the partner's side. A `"partner-refused-set"` failure records the partner's abort in place of its first set stating the fixed reason "a PSI set was refused before sending": the partner's run refused the set for a cause other than its size. It is met at the same point, after sets of this party's may have been sent, so it always holds `refusedInRound` and the run history states the uncertain line. It is benign and outside the desync/attack framing; the reason names no cause, so both surfaces say the partner's run refused and to ask the partner. A `"partner-storage"` failure records the partner's abort stating the fixed reason "the partner could not save the next shared secret" on a run that stored the next secret itself, which only the initiator does before it ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-rotation-at-the-terms-exchange)), so the two parties now hold different secrets. It is met after the terms exchange, after sets of this party's may have been sent, so the run history states the uncertain line. The run's rotation write kept the secret the run used as `previousSharedSecret`, so the next run can still meet the partner. Both surfaces say that the partner could not save the new secret, that this device kept the secret the partner still holds, so the next run can still reach the partner, and that a re-invite is the step if runs keep missing the partner or stopping, and offer the re-invite. It raises a [standing condition](#the-standing-condition), which keeps that state past the runs after it until one succeeds. A `"partner-refused-terms"` failure records the partner's abort at the terms exchange naming linkage terms that differ from the partner's own (`termsDifferenceRefusedBy` reading `"partner"`, [PROTOCOL.md](PROTOCOL.md#a-terms-change-at-the-terms-exchange)), before any linkage key or data moved. It is benign and outside the desync/attack framing, and the run history states that no linkage key or payload was sent and that the partner may have this party's terms and record count. Both surfaces state the refusal and its remedy, terms agreed on with the partner through a [terms update](#a-terms-update) made or applied on the exchange's page, and only a live launch shows the terms that differ, as no entry holds free text. An entry an earlier build wrote for the same refusal holds `"transport"` and reads as the transport state. A `"partner-protocol-refusal"` failure records this party's refusal of what the partner sent as not following the exchange protocol (`isPartnerProtocolRefusal`, `packages/core/src/failureClass.ts`): a `PartnerProtocolRefusalError`, which only the sites refusing the partner's frames raise, such as a PSI setup out of ascending order, an unreadable response, a terms message missing a required field, or another protocol version ([PROTOCOL.md](PROTOCOL.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)). The partner's own abort, a refusal over the linkage terms, and a refusal whose fault could be either party's are not among them. It can be met at any point from the version hello on, after sets of this party's may have been sent, so the run history states the uncertain line. A refusal of another protocol version is met before the key exchange authenticates anything, so whoever passes frames between the parties, the signaling server included, can make an attempt end in this kind, and can choose which side a live launch names as running the older version ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#p-256-authenticated-key-exchange), The version hello, "A limit."). It is benign and outside the desync/attack framing. The entry does not hold whether the refusal was over a version mismatch, so both surfaces state that the partner's data did not follow the exchange protocol and that the two parties check which version each runs, the one running the older version updating; only a live launch shows what was refused, and for a version mismatch which party runs the older version where the partner's version is an integer, as no entry holds free text. An entry an earlier build wrote for the same refusal holds `"transport"` and reads as the transport state. A `"partner-refused-certificate"` failure records the partner's abort over this party's signing certificate (the catalog's `partner-refused-certificate` failure cause, `packages/failure-causes/src/failureCause.ts`): the partner's run signs receipts, and this exchange presented no certificate, or one whose fingerprint is not the one the partner holds for this party. It is met after the terms exchange, after sets of this party's may have been sent, so the run history states the uncertain line. It is benign and outside the desync/attack framing. A live launch names the state the cause holds. The entry does not hold which of the cause's two states the partner refused on, so the later surfaces read it off the record. For an exchange that signs nothing they state that the partner signs receipts and this exchange does not, and its remedy: the partner stops signing receipts for this exchange, or the operator turns on signing in the exchange's receipt setting. For an exchange that signs they state that the partner holds another fingerprint for this party, and its remedy: the operator sends the partner the fingerprint of the identity the exchange signs with, for the partner to replace the one it holds, then runs the exchange again. A `"partner-channel-not-reliable"` failure records this browser's refusal of the data channel its partner opened when that channel can lose or reorder a message (the catalog's `partner-channel-not-reliable` failure cause, [WEBRTC_STACK.md](WEBRTC_STACK.md#the-behavioural-assumptions)), which it reads once the channel is open, before it reads or sends a frame. It is recorded whether or not the data exchange had begun, so the run history states the uncertain line. It is benign and outside the desync/attack framing. The entry holds no free text, so the later surfaces state the cause's sentence and its remedy, that the partner connects with the Alcove web app or command-line application and the exchange is then run again, and offer no retry. A `"refused-partner-certificate"` failure records this browser's refusal, on an exchange that signs, of the certificate the partner presented at the terms exchange: one it cannot read, one that does not verify under its own key, one not for the partner's name, or one whose fingerprint is not the pin on file (a core `ReceiptVerificationError` whose message is one of `PARTNER_CERTIFICATE_REFUSAL_MESSAGES`, `packages/core/src/exchange/signingChecks.ts`, read through the error's cause chain). It is met before any linkage key or data moves, so the run history states that no linkage key or payload was sent and that the partner may have this party's terms and record count. It is benign and outside the desync/attack framing. Where the refusal was over a fingerprint other than the pin, the entry also holds `partnerCertificate`, `{pinned, presented}`: the two fingerprints (`FINGERPRINT_REGEX`) the refusal compared, so the refusal of a scheduled run, which never adopts a certificate, shows both at the next visit. While the document's pin is still `pinned`, both surfaces show the two fingerprints and say to check the presented one with the partner, and the exchange's page offers one control, which writes the stored `presented` as the pin (`trustManagedExchangePartnerCertificate`), taking the refusal the page showed as the one to trust: it compares that refusal with this entry inside the store transaction and writes the stored `presented`, never the shown one, only where both hold the same two fingerprints and the stored pin is still `pinned`, so a refusal a later run replaced writes nothing and the page then shows the refusal on file, and both surfaces offer the control only from the stored entry, so a refusal whose `lastRun` write has not landed offers none; the operator then runs the exchange again. No run makes that write. A limit: the trust step stores the presented certificate's fingerprint without checking that certificate's self-signature or that it names the partner's agreed identity, which core checks only on first contact, as the CLI's `alcove config set signing.partner_fingerprint=FINGERPRINT` does; a certificate made for another identity then fails at the receipt signature exchange, after the exchange's data has reached the authenticated partner. Once the pin equals `presented`, both surfaces say that fingerprint is trusted and to run the exchange again. Otherwise both surfaces name each refusal and say to ask the partner to check how they sign. An entry an earlier build wrote for the same refusal holds `"transport"` and is treated as the transport state. A `"partner-stopped-signing"` failure records the same refusal where the partner presented no certificate at all (the message `PARTNER_CERTIFICATE_REFUSAL_MESSAGES.absent`), recorded apart from it because a re-invite meets the same refusal. It is met at the same point, so the run history states the same, and it is benign and outside the desync/attack framing. Both surfaces say that the partner's run did not sign, and its remedy: the partner signs receipts for this exchange again, or the operator turns signing off in the exchange's receipt setting. An entry an earlier build wrote for the same refusal holds `"refused-partner-certificate"` and is treated as that state. A `"signing-identity-missing"` failure records a run of an exchange that signs stopped before connecting because this browser holds no usable identity under the fingerprint `signingIdentity` names (`ManagedSigningIdentityMissingError`). Nothing was sent, so the run history states that nothing was disclosed, and it is benign and outside the desync/attack framing. The next visit names the fingerprint; both surfaces say to load the identity from its file, and the next visit adds that without the file the operator chooses another identity in the exchange's receipt setting and re-invites, or asks the partner to re-invite. A `"turn-provider-credential"` failure records a run stopped before connecting because it could not mint from the provider TURN key `ownRelay` names: this browser holds no API token for the key, or the provider answered HTTP 401, 403 or 404, refusing the token or the key id (`ProviderTurnMintError`, [RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#provider-minted-credentials)). Nothing was sent to the partner, so the run history states that nothing was disclosed, and it is benign and outside the desync/attack framing. The entry does not hold which of the two it was, so the later surfaces name both and say to check the key id and API token under Connection settings on the exchange's page; only a live launch names the provider's answer. A mint that failed for any other cause records `"transport"`. A `"partner-stop-at-matching-start"` failure records this party's refusal of a partner whose first message of matching was its local-fault abort (`isPartnerStopAtMatchingStart`, `packages/core/src/failureClass.ts`), which a partner on an earlier build sends and a partner on this build sends when its run faults before its first still-working frame ([LINKAGE_MESSAGES.md](LINKAGE_MESSAGES.md#the-still-working-frame)). It is recorded apart from `"partner-protocol-refusal"`, and checked before it, because nothing shows which party runs the older version. It is met after sets of this party's may have been sent, so the run history states the uncertain line. It is benign and outside the desync/attack framing. Both surfaces state that the partner's run stopped, and that the two parties make sure each runs the current version, then run the exchange again. An entry an earlier build wrote for the same refusal holds `"partner-protocol-refusal"` and is treated as that state. A `"partner-stopped-responding"` failure records a run whose partner sent nothing during matching for as long as the run waits: the partner-silence bound on `webrtc` ([WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)), and the wait set from the record counts on `sftp` ([FILE_SYNC.md](FILE_SYNC.md#the-wait-through-a-partners-psi-step)). It is met after sets of this party's may have been sent, so the run history states the uncertain line. It is retried as `"transport"` is, and the next visit says that the partner stopped responding and to ask the partner to check their run. An entry an earlier build wrote for the same failure holds `"transport"` and is treated as the transport state. A `"shard-stalled"` failure records a run whose split encryption stopped on a PSI worker that reported no progress for `BROWSER_PSI_SHARD_PROGRESS_TIMEOUT_MS` ([PROTOCOL.md](PROTOCOL.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)), a fault on this device. It is met during matching, so the run history states the uncertain line. It is retried as `"transport"` is, and the next visit states the stall and to run the exchange again. An entry an earlier build wrote for the same failure holds `"transport"` and is treated as the transport state. An attended run refused for its saved signaling address is recorded as a `"transport"` failure, with no kind of its own; the refusal alert, which offers no retry, is shown only in the run that met it, and a later visit shows the generic transport alert. `"terms-shortfall"`, `"too-large"`, `"partner-set-too-large"`, `"partner-refused-set"`, `"partner-storage"`, `"partner-refused-terms"`, `"partner-refused-certificate"`, `"partner-channel-not-reliable"`, `"refused-partner-certificate"`, `"partner-stopped-signing"`, `"signing-identity-missing"`, `"turn-provider-credential"`, `"partner-protocol-refusal"`, `"partner-stop-at-matching-start"`, and `"custody-unreadable"` are the failure kinds a surface must **not** present as retryable: the same input falls the same way short of the same keys and builds the same too-large set, the same partner input is refused at the same ceiling, the partner's run refuses its set the same way, the partner's save must work before a run completes, which the next scheduled run tries under the secret this device kept, the partner refuses the same terms until the two parties agree on them, the partner refuses this party's certificate, or its absence, until one side changes how it signs, this browser refuses the data channel the partner opens until the partner connects another way, this browser refuses the partner's certificate until the operator trusts the presented fingerprint, a taken invitation replaces the pin, or the partner signs as before, and its absence until the partner signs again or this exchange stops signing, a run cannot sign until its identity is loaded in this browser, a run cannot mint from the provider TURN key until its token is saved or the key id or token the provider refused is changed, the partner's run sends the same nonconforming data, a partner on an earlier build stops at matching the same way until it updates, and a partner on this build whose run faulted shows its reason only on its own side, and a run reads the same unusable stored copy every time, so the remedy is the operator's, not another attempt's. A record written before a value was added to either enum still reads -- an entry with `"input"` for a shortfall loads and tiers as the generic input state; the converse is the reader-rejects-unknown rule's consequence, an artifact with an outcome or kind this reader does not know being refused whole rather than read with the value dropped. A value added to either enum after production served a version therefore moves `schemaVersion`, since that version's reader refuses the value and would call the record unreadable rather than a newer version's; the version also moves for a member an older build would read past and lose state by. It does not move for `singleColumnInput`, `tooLargeBound`, or `setUncounted`, whose absence is the copy every build states (the agreed-keys copy, and a too-large set with no bound named): a build that does not know one gives worse advice rather than reading a state wrongly. `refusedInRound` is outside that reasoning: a build that does not know it reads past it and states that nothing was disclosed. A **re-invite clears `lastRun`** in the same rotation transaction that advances the fresh secret: the re-invite is the recovery for the failure the entry recorded, so leaving it would re-derive a consumed tier at the next visit -- and once the import marker is cleared alongside, a stale `"auth"` failure would re-derive as the attack tier rather than the benign import one. A `"succeeded"` entry holds `healedCutRotation`, admitted only as `true` and omitted rather than written `false`, where either side's key exchange used its [previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret): the run healed one cut before the partner saved the rotated secret. The run states the heal note while it runs, and the run history states it beside the entry, the ahead side's copy on an acceptor and the behind side's on an inviter, so that a heal cannot hide a copy of the exchange running elsewhere. On a record that [runs over SFTP](#a-record-that-runs-over-sftp), where either side can be ahead, both state one note that names neither side, whose step is to re-invite the partner or ask them to re-invite. A build that does not know it reads past it and shows the run as an ordinary success. A `"storage"` entry holds `nextRunHeals`, admitted only as `true` and omitted rather than written `false`, where the partner saved the next secret first and completed the key exchange under its [previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret), which shows that it keeps one: the next run can still reach the partner under the secret this run used. The standing condition and the saved-exchanges list read it at later visits and name the next run, with the re-invite for runs that keep failing, until a later entry records a failed-closed handshake, a failed save without it, or a success; without it they say the next run may still reach the partner, with the same re-invite. A build that does not know it reads past it and names the re-invite, which is worse advice rather than a wrong reading, so `schemaVersion` does not move for it. A successful run instead advances `lastRun` to `"succeeded"`; two recoveries drop it: the re-invite, and an apply of a partner's terms change, which drops a `"terms-change"` entry for the same reason ([A refused terms change](#a-refused-terms-change)). Which of two runs' entries the store keeps is [Recording a run outcome](#recording-a-run-outcome). |
| `recentRuns` | array or absent | The outcomes `lastRun` has held, at most 10 (`MAX_RECENT_RUNS`): each entry has exactly the shape of a `lastRun` entry and is validated by the same schema, so it holds no free text. Every write that lands a `lastRun` entry puts that entry at the head and drops the oldest beyond the bound ([Recording a run outcome](#recording-a-run-outcome)). Entries are kept in the order recorded, most recently recorded first: the monotonic check compares a new entry with the stored `lastRun` only, so after `lastRun` is cleared (a re-invite, a terms decision) a later-recorded entry with an earlier timestamp sits above entries stamped after it. An exchange artifact that carries a `recentRuns` member is refused on import (the local block is strict), not ignored; an entry either write rule drops joins neither field. A write to a record holding a `lastRun` but no `recentRuns` -- one stored before this field -- starts the list from that `lastRun`. Nothing that removes `lastRun` (a re-invite, a terms decision) touches it, since it records what happened rather than a state to recover from. The exchange's page lists it as the run history, and the [standing condition](#the-standing-condition)'s view, failure copy and clear-on-success read it to see which runs are listed after the condition was raised. A list longer than the bound or holding an entry the `lastRun` schema refuses is refused whole at read. Absent in a [configuration-only record](#the-configuration-only-record), and never in the export artifact or the command-line export: an imported record starts it again from the `lastRun` the artifact holds. **`schemaVersion` does not move for it**, as it did not for `relayRegistrar`: a build that predates the field reads past it and drops it at its next write. A run no longer listed, past the bound or dropped that way, counts as not having happened for the standing condition. |
| `rotationInFlightSince` | string (ISO 8601, UTC `Z`) or absent | The instant a run began a key exchange that has not saved its rotated secret: written durably after the partner connects and before the key exchange starts, by a responder run only, and removed by the rotation write that stores the rotated secret, so a record still holding it outside a run records a key exchange that stopped between the two. What writes and reads it: [The rotation-in-flight marker](#the-rotation-in-flight-marker). Absent in a [configuration-only record](#the-configuration-only-record), and never in the export artifact or the command-line key file this app writes. |
| `rotationHistory` | array or absent | The [history verifiers](SHARED_SECRET_ROTATION.md#the-rotation-history) of the secrets this record retired, newest first, at most 64 (`ROTATION_HISTORY_MAX_ENTRIES`): each entry holds `verifier`, 32 bytes as 43 base64url characters, and the retired secret's own `expires` where it had one, the entry shape of the key file's `rotationHistory` ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-previous-secret-and-the-rotation-history)). A run's rotation write and a re-invite each put the entry of the secret they replace at the head, in the strict-durability transaction that stores the new secret, under the run+rotate lock; the verifier is derived before that transaction opens, and the write's check that the stored secret is the one it replaces makes it that secret's. The same write keeps the 64 newest entries and then removes, from the oldest end only, the entries whose `expires` has passed, so an expired entry newer than one still in force keeps its place and each position still counts the rotations since its secret was retired, as the handshake reads it. The entry the write just put at the head is no exception: a retired secret already past its own `expires` leaves with the expired entries behind it, so a re-invite of a lapsed exchange can leave no history. A record saved from a completed one-shot exchange starts with the entry of the invitation's secret, which that exchange's run retired: it holds the invitation's `expires` and is pruned at the save by the same rule, so it is the entry a rotation write records for the secret it replaces. Every run passes the list to the handshake, which checks a peer's history proof against it; over WebRTC two copies on different secrets derive different peer ids and never meet, so in this app the list chiefly orders two copies of one exchange at an import ([Replacing a saved copy](#replacing-a-saved-copy)). Absent while the record has retired no secret, and in a [configuration-only record](#the-configuration-only-record). The export artifact's `key` block and the command-line key file this app writes hold it under the same name, and a pair import reads it from the key file ([What the exports write](#what-the-exports-write)). **`schemaVersion` does not move for it**: a build that predates the field reads past it and drops it at its next write, which loses information and misstates nothing. The list the next rotation starts again is still a run of the newest retirements, so no position overstates a count, and a copy with no history orders nothing at an import and matches no proof, as before the field. |
| `previousSharedSecret` | string (base64url, 43 chars / 32 bytes), or absent | The [previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret): the secret a run's key exchange used, kept beside the rotated one by a run that stored as the initiator, the acceptor over WebRTC, so a run cut before the partner saved the rotated secret heals at the next one ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation), "While the acceptor holds a previous secret"). Written by the run's rotation write, in the strict-durability transaction that stores the rotated secret, under the run+rotate lock; that write stores none on a responder run. Removed at the partner's first frame after the terms exchange, by a strict-durability write under the same lock that leaves a record whose secret has moved since unchanged (`dropManagedExchangePreviousSecret`, `apps/web/src/psi/managed/managedExchangeStore.ts`), and by a re-invite's rotation write. A failed removal leaves the record as it was, holding both secrets; the run goes on, and once the exchange completes it states that the previous secret is still on this device and that a later run replaces it. A run whose key exchange used it keeps it again beside the next secret and adds no history entry for the current secret it replaces, which the partner saved only where an earlier removal of the previous secret had failed; a copy of the partner still on that current secret then gets the general authentication failure. Neither export writes it, and no import reads one onto the record ([What the exports write](#what-the-exports-write)). Absent in a [configuration-only record](#the-configuration-only-record). **`schemaVersion` does not move for it**: a build that predates the field reads past it and drops it at its next write, which loses the heal and misstates nothing, since a re-invite still recovers the cut run. |
| `previousExpires` | string (ISO 8601, UTC `Z`) or absent | The `expires` `previousSharedSecret` had while it was the current secret, held only beside it; a previous secret whose `expires` has passed is not offered, and the run waits under the current secret alone. Written and removed with `previousSharedSecret`. `schemaVersion` does not move for it, for the same reason. |
| `relayRegistrar` | object or absent | The relay registrar this browser enrolled the exchange at: `url`, the registrar's `https://` address, and `exchangeId`, the id it holds the exchange's relay key under, validated as the command line's [`connection.relay_registrar`](../EXCHANGE_REFERENCE.md#connectionrelay_registrar) is. It holds no credential: the relay-owner token is asked for at enrollment and written nowhere. Written by an enrollment once the registrar has confirmed it holds the relay key derived from the record's current secret; by a pair import whose configuration names a registrar; and by a backup restore holding one. A pair import or restore writes it whether or not that registrar confirmed the current key, and the key file's or backup's `relayRegistrationPendingSince` beside it records a registration it has not confirmed. Removed when the operator stops registering. A run registers there only when it relays through the exchange's own relay, `ownRelay` ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#registering-the-rotated-relay-key)). Absent in a [configuration-only record](#the-configuration-only-record). The export artifact holds it in its `local` block, and the command-line export writes it as `connection.relay_registrar` ([What the exports write](#what-the-exports-write)). |
| `relayRegistrationPendingSince` | string (ISO 8601, UTC `Z`) or absent | The instant the secret the record holds was rotated to, while the relay registrar has not confirmed that it holds the relay key derived from it. What writes and reads it: [The pending relay registration](#the-pending-relay-registration). Absent in a [configuration-only record](#the-configuration-only-record). The export artifact's `key` block and the command-line key file this app writes hold it under the same name ([What the exports write](#what-the-exports-write)). |
| `relayRegistrationPendingReason` | `"reinvite"` or absent | Why no run can confirm the registration `relayRegistrationPendingSince` records, held only beside it and `relayRegistrar`, so a record or backup holding it without either is refused whole: `"reinvite"` when a re-invite replaced the secret and the registrar did not confirm the fresh secret's key, so the key it holds is derived from a secret the record no longer holds. Absent beside the marker, a registration signed under the current key can confirm it. What writes and reads it: [The pending relay registration](#the-pending-relay-registration). The export artifact holds it in its `local` block; it has no key-file form, so the command-line export refuses a record holding it ([What the exports write](#what-the-exports-write)). |
| `ownRelay` | object or absent | The exchange's own relays: `turn` and `stun`, each a list of at most 8 urls (`MAX_RELAY_URLS`), and `websocket`, a WebSocket relay url, validated by `OwnRelaySchema` (`apps/web/src/psi/transport/ownRelaySetting.ts`), and `provider`, a relay provider's TURN key: `provider`, `cloudflare` the one, and `keyId`, validated as a `turn` entry's `key_id` is ([Provider-minted credentials](RELAY_CREDENTIALS.md#provider-minted-credentials)). It names at least one url or a provider's key. It holds no credential: each run mints its TURN credential from the shared secret, and the provider key's servers and credential from the provider with the key's API token, which is kept beside the record and never in it ([CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#browser-turn-provider-token)). The exchange's runs list it beside the relay the invitation named, its re-invites name it, and its relay key registration and command-line export read its TURN urls. The operator edits it under Connection settings on the exchange's page. A record saved from a run in this browser takes the relays that run's Connection settings set; a pair import takes the `connection.turn` urls the configuration names beside its registrar in place of the stored TURN urls, and the provider key of its `turn` entry naming one, its `key_id` without its `api_token`, in place of the stored key, and keeps the stored STUN and WebSocket relay urls; a backup restore takes the backup's. Absent in a [configuration-only record](#the-configuration-only-record). **`schemaVersion` does not move for it**, as it did not for `relayRegistrar`: a record stored without it has no own relay. Stated limit: no migration fills it, so a record saved before the field existed reads as no own relay with the switch off. Its runs stop using the browser's TURN, STUN and WebSocket relays. Where the invitation names no STUN url either, a run lists the default STUN server, `stun.l.google.com` ([Which relay a run uses](RELAY_CREDENTIALS.md#the-invitations-relay-locator)). A record enrolled at a relay registrar also stops listing that relay and registering its relay key there. The operator sets the exchange's relays under Connection settings on its page to restore them. The export artifact holds it in its `local` block. |
| `defaultRelayOn` | `true` or absent | Present where the exchange uses the relay server a build offers switched off ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)): its runs list that relay and its re-invites name it. Absent, they leave it off. The operator sets it under Connection settings on the exchange's page. A record saved from a run in this browser takes the switch as that run's Connection settings set it; a backup restore takes the backup's; a pair import keeps the stored value, since a configuration has no field for it. Absent in a configuration-only record. `schemaVersion` does not move for it: a record stored without it has the switch off. The export artifact holds it in its `local` block. |
| `standingCondition` | object | The unanswered **standing condition**: evidence that this device's secret may no longer be the partnership's, raised by a run and not answered since. It holds one of two forms, neither with free text: a raised condition, `since` (ISO 8601 UTC, the instant of the run that raised it) and `kind` (`"auth"` \| `"storage"` \| `"partner-storage"`), the three `failureKind`s whose remedy is out-of-band rather than an act on this device; or `{"kind": "none"}` while none stands. A raised condition additionally holds the operator's `response` where one has been given -- `kind` (`"compromise"`) and `at` (ISO 8601 UTC, the instant they answered) -- nested inside the condition it answers rather than beside it, so the acts that clear the condition clear the response with it (see [The standing condition](#the-standing-condition)). The field is **required**, so a reader never has to tell a record holding none from one written without the field: a record stored under `alcove-managed-exchange/v1`, which has no such field, is rejected whole and re-established by re-invite, as is one under `alcove-managed-exchange/v2`, whose condition cannot hold a response (see [Versioning](#versioning-a-stored-record-is-migrated-on-read)). It stands BESIDE `lastRun` rather than inside it because `lastRun` holds one run: the next run's stamp replaces it, so a no-show or a later success would otherwise carry the evidence off with the entry that held it and the operator would never again be asked for the confirmation the design requires (see [A standing condition outlives the run that raised it](../MANAGED_EXCHANGE.md#a-standing-condition-outlives-the-run-that-raised-it)). What raises and clears it is [The standing condition](#the-standing-condition). |
| `signingIdentity` | object | The browser signing identity the exchange signs its receipts with: `{kind: "browser", fingerprint}`, the certificate fingerprint the identity is stored under in this browser ([CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#browser-signing-identities)), which is also this party's own fingerprint for the exchange, or `{kind: "none"}` where the exchange signs nothing. The key is never in the record. The browser form is held only beside a `sharedSecret` and a document whose `signing` block is in `certificate` mode, the one mode it meets. The partner pin is that block's own `partnerFingerprint`: a run of an exchange holding none adopts the certificate the partner presents at the terms exchange and stores its fingerprint there before the run goes on, a run whose write fails stops, and no run replaces a pin on file except by a verified succession, which keeps the replaced fingerprint beside it ([A partner pin a succession moves](#a-partner-pin-a-succession-moves)). A run loads the identity by its fingerprint before connecting; where this browser holds no usable identity under it, the run stops there, records a `"signing-identity-missing"` failure, and names the fingerprint and the step that loads the identity from its file. Where the exchange signs nothing by the time that failure is read back, its notice says to run the exchange again instead, since that run needs no identity: the one exception to the `lastRun` rule that this kind is not presented as retryable. A scheduled run signs as a run the operator starts does. The exchange page's receipt setting changes the field through the local-fields edit (`signingIdentity`, a fingerprint or `null`): `null` writes `{kind: "none"}` and keeps the partner pin and the replaced fingerprint in a `signing` block of mode `none`, the form the command line holds a pin in while signing is off; a block holding neither is dropped. A fingerprint writes the browser form beside a `certificate` block that keeps the pin and the replaced fingerprint the block holds in either mode, so a run after signing is turned off and on again refuses a partner certificate other than that pin; where there is none, the next run adopts the partner's certificate. Neither a receipt-setting edit nor an inviter's re-invite removes the pin, and an acceptor's take of a partner's invitation replaces it after confirmation or keeps it ([A record that runs over SFTP](#a-record-that-runs-over-sftp)). |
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
without the receipt a `session-derived` block, or a `certificate` block beside
no such identity, asks for. The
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
page shows the receipt setting (a record this app runs over webrtc on a
build other than the console), and the block states nothing beyond its mode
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
  import](#reconciling-a-backup-import)).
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
[rotation-in-flight marker](#the-rotation-in-flight-marker), its optional
[pending relay registration](#the-pending-relay-registration), and its optional
`rotationHistory`, whose 64 newest entries the record keeps. A field the key
file schema does not know, and a format `version` above the one it reads, is
refused as written by a newer Alcove, as the command line refuses it
([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-key-file-schema)), naming the field
or the version and never a value, and nothing is imported. The command line's
previous secret, `previousSharedSecret` and `previousExpires`, is read and
dropped: an import, like an export, carries no previous secret. The landed import's notice
names each dropped field to the operator, by name only and never its value.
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
- A configuration stating a `signing` block in `session-derived` mode, which
  this app does not sign, and one in `certificate` mode whose terms name no
  party (`linkage_terms.identity`) for a certificate to name. The refusal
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
rule](#recognizing-a-stored-exchange-without-a-secret-match) finds, each with
whether it holds a configuration only or runs here, and installs nothing until
the operator answers (`decideCommandLinePairTarget`,
`apps/web/src/psi/managed/managedPairRecognition.ts`). The answers:

- **Complete a configuration-only one.** The pair's document, `side`, max-age
  policy, key pair, signing identity, relay registrar, and pending registration are laid over the
  configuration-only record, an absent policy clearing the stored one, and the
  `id`, label, and standing condition are kept
  (`applyManagedExchangeCommandLinePair`). A configuration-only record holds no
  schedule, run bookkeeping, rotation marker, or folder grant, so the completed
  record holds none either.
- **Replace one that runs here**, as [Replacing a saved
  copy](#replacing-a-saved-copy) states, the stored schedule kept, since a pair
  holds none.
- **Install as a new record**, beside every record named.
- **Cancel**, writing nothing.

A chosen record that no longer qualifies -- deleted, or no longer of the pair's
terms and side -- refuses, and nothing is written.

**The markers.** Every pair import that writes stamps the [import
marker](#the-backup-and-import-markers-local-siblings-never-in-the-artifact)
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
  depth under `provider_options`, that matches case-insensitively a key the SFTP
  option passthrough names as a credential: `password`, `passphrase`,
  `privateKey`, or `private_key`
  ([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#connectionprovider_options)),
  named by its dotted key path.
  Every other `provider_options` key is transport tuning, a cipher list for
  one, and is held unchanged whether it is written as a value or an `@path`.
- **The rule.** A credential position holding anything but a string that begins
  with `@` is refused by the command-line import and by the export, naming the
  setting and never its value. One holding an `@path` is held and exported
  byte-for-byte. The browser never reads the file an `@path` names, and the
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
([What the exports write](#what-the-exports-write)). The stored
document holds neither, and the backup import measures its document without
that exception, since the artifact holds the registrar in its own block.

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
in the record's transaction. A key cannot leave its browser, so every import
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
ordering](#persist-before-success-ordering) in that role: a responder writes
the [rotation-in-flight marker](#the-rotation-in-flight-marker) and keeps no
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
re-invite: the compromise-response refusal, the secret compare, and the
run+rotate lock.

**The partner's take.** An acceptor-side record that runs over SFTP here
(`takesPartnerReinvite`) takes a fresh invitation from its partner in place.
The invitation reaches it three ways: pasted on the record's page, read on that page from an invitation file the operator chooses (`readInvitationFile`, under `MAX_INVITATION_FILE_BYTES`) into the same field, or opened on the accept page, which offers it as for [a webrtc record](#a-webrtc-record-taking-its-partners-invitation).
A file the browser cannot read, one past that bound, and one holding only whitespace are refused with the start page's text, and the field is left as it was.
The take is not held while a file is read, or while the pin note shown before a take is worked out.
A take started while a file is read uses the field's text from before the file, and the file's text then replaces the take's message.
A take started before the pin note shows keeps the pin as any take does, and its message states the pin.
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
  the partner-deduplicate expectation the run derives from the record, are a
  new exchange. This is the run's own terms predicate, so an invitation the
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
which and says the exchange keeps its own. The write refuses while a compromise response stands, then
refuses a secret other than the one the read held, writing nothing either way.
It then refuses, writing nothing, a document whose `linkageTerms` or `expectedPartnerDeduplicate` differ from the ones the invitation was checked against, since a terms write takes no lock.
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
  certificate at the terms exchange, before any records are sent. Before the
  take, the page shows a note, with nothing to confirm, saying the invitation
  names no fingerprint and the exchange keeps the one it has on file.

The page states the replaced or kept pin with the taken invitation.

A limit: the used-before check reads the history as stored, and a write prunes an entry once its `expires` has passed.
A taken invitation's entry holds the bound the record held for its secret, the earlier of the invitation's `expires` and the `tokenMaxAgeDays` stamp.
So an invitation whose own lifetime outlasts the exchange's `tokenMaxAgeDays` is recognized as used only until that entry's bound, and taking it again after that replaces the working secret with one the partner no longer holds; the next run fails, and the recovery is another re-invite.

**The command line's take.** `alcove accept` takes an invitation into a kept configuration and the key stored beside it, the key file or the secret its `key_store` names, by the rules of the partner's take above (`apps/cli/src/keptConfigurationTake.ts`, [Taking a new invitation into a kept configuration](../CLI.md#taking-a-new-invitation-into-a-kept-configuration)).
It refuses, writing nothing, the secret the key holds, a secret whose `deriveHistoryVerifier` value the key's `rotationHistory` holds, and an endpoint on a channel other than the configuration's.
It also refuses linkage terms that the configuration's reconcile or `compareTerms`, with the configuration's `expectedPartnerDeduplicate`, finds different.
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
  A record with a standing compromise response is returned marked: the offer lists it with the reason, and while it is chosen withholds the take and the pre-take pin note, as the record's own page withholds its field. The first record without one is chosen first. The write still refuses such a record, so a response recorded after the offer read the store writes nothing.
- **How a record is found.** The invitation states no record id, so the match is on terms alone. Where several records match, the operator chooses one; the operator may also accept the invitation as a new exchange.
  The take reads the chosen record again under the run+rotate lock, taken with `ifAvailable`, or queued once the offer's stop control has stopped this window's waiting run, and the in-use and used-before refusals are made there, whatever the offer read.
- **The connection.** The rotation states the invitation's endpoint as `webrtcEndpoint`. `applyManagedExchangeAcceptedReinvite` requires one on a webrtc record and refuses one on an sftp record.
  The write replaces the connection's `server` and `invitationRelay` with the ones `connectionFromLocator` expands from that endpoint, and drops `invitationRelay` where the endpoint names no relay, as the deposit after an accept of the invitation stores them.
  The rest of the connection, `allowedRelays` included, and `ownRelay`, `defaultRelayOn`, the label, the schedule and `tokenMaxAgeDays` are kept. The page names the coordination server or relay that changed.
- **The relay registration.** On a record naming a `relayRegistrar`, the write stores the [pending relay registration](#the-pending-relay-registration) with the reason `"reinvite"`. Under the same lock, the driver then registers the fresh secret's relay key, signed with the replaced secret's (`registerReinvitedManagedRelayKey`). The take stands whatever the registrar answers.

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
- **The table.** It has four steps, each to `alcove-managed-exchange/v10`.
  One, from `alcove-managed-exchange/v4`, adds `signingIdentity` in its none
  form, since a v4 record signs nothing. Production builds wrote
  `alcove-managed-exchange/v7`, `alcove-managed-exchange/v8` and then
  `alcove-managed-exchange/v9`, and every record at any of them is a v10
  record, so the other three steps, from v7, v8 and v9, move the version alone:
  such a record reads as the same v10 record, and is written at v10 by the next
  store write that changes it. v9 took a literal of its own because it admits
  what a served reader refuses or drops: an SFTP record that runs here naming
  its credentials by `@` reference, which a v8 reader refuses, and the
  `sftpRelay` of a configuration-only SFTP record's connection, which a v7 or
  v8 reader refuses or drops. v10 takes a literal of its own because it admits
  the `partner-channel-not-reliable` value of `lastRun.failureKind`, which a
  v9 reader refuses, and the `common_id` type in its document's linkage terms or
  metadata, which a v9 reader refuses too. Such a reader names a v10 record
  as a newer version's rather than an unreadable one. Every literal before v4 is a development one with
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
  the reload and offers no remove.
- **A version production has not served absorbs later changes.** A version
  only staging or a development build wrote takes them without a literal of
  its own.

Production served v4 from that release, then v7, v8, v9 and v10.
v9 also took the partner's replaced
fingerprint in its document's signing block, with no literal of its own
([A partner pin a succession moves](#a-partner-pin-a-succession-moves)).

The persisted document inside the record states its own format version and is
read under the exchange file's policy (see
[EXCHANGE_FILE.md](EXCHANGE_FILE.md#versioning-and-compatibility-policy)).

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

A step carries the standing condition and its **compromise response** over,
since a migration that dropped either would be a fourth way to clear a
condition, and only the three clearers may. A version no step can carry them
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
  [run+rotate lock](#the-secret-is-a-linear-resource) serializes the runs it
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
carries: that one is the catch-up walk's verdict on an already-closed window, or
a skipped window's own stamp, rather than a run in flight, so it states no run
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

#### A partner pin a succession moves

A run of the record, scheduled or started by the operator, that verifies the
partner's succession statement against the pin
([SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#the-succession-statement)) records the
move in one field-scoped store write (`persistManagedRunPartnerCertificateMove`,
through `applyManagedExchangePartnerCertificateMove` in
`apps/web/src/psi/managed/managedRecordPartnerCertificate.ts`):

- **What it writes.** The document's `signing.partnerFingerprint` becomes the
  successor's fingerprint, and `signing.partnerPredecessor` holds the
  predecessor's, `{fingerprint, replacedOn}`, `replacedOn` the UTC date of the
  write as `YYYY-MM-DD`: the members and rules of the command line's
  `signing.partner_predecessor`. A replaced fingerprint already held is
  replaced, and the run's notice names the one it drops where it differs.
- **Compare-and-set.** The write reads the stored record in its own
  transaction and writes only where its document still pins the predecessor in
  `certificate` mode. The run+rotate lock keeps a second run and a take of the
  partner's invitation off the record, but a trust of a refused certificate or
  a receipt-setting edit, in another tab, takes no lock and can land during
  the run. A trust of a refused certificate, or an edit that turns signing
  off, makes the write store nothing; an edit that keeps the pin in
  `certificate` mode does not, and the move is recorded over it with that edit
  kept.
- **Not stored.** Where the compare fails or the write fails, the record is
  unchanged, the run goes on with the successor, and its notice states both
  fingerprints, why the move was not saved, and the new invitation that pins
  the successor.
- **Kept afterwards.** No later write removes or changes
  `partnerPredecessor` but the next recorded move, an import, and the
  operator's removal: a
  receipt-setting edit keeps it in either signing mode, as it keeps the pin,
  and a trust or a take that replaces the pin leaves it as it is. An import
  replacing the stored document takes the imported file's replaced fingerprint,
  or none where the file has none, as it takes the file's pin.
- **Removed by the operator.** The **Remove** control beside the replaced
  fingerprint in the exchange page's configuration view deletes
  `signing.partnerPredecessor` in one field-scoped store write
  (`removeManagedExchangeReplacedFingerprint`, through
  `applyManagedExchangeReplacedFingerprintRemoval`), as deleting
  `signing.partner_predecessor` does on the command line. The write compares
  the stored value with the one the page showed, fingerprint and
  `replacedOn`, and where they differ, because a run recorded a newer move or
  another write removed it, it stores nothing and raises
  `ManagedReplacedFingerprintChangedError`; the page then reads the record
  again and says so. Nothing else in the record changes, and no run calls it.
  An import of an older backup or command-line file holding the removed value
  brings it back.

The field is part of the document, so the command-line export writes it as
`signing.partner_predecessor`, and the backup artifact's embedded document
holds it, each at exchange-file format version 3
([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-format-version)); both imports keep
it. It took no `schemaVersion` of its own, under the version rule below:
production had not served `alcove-managed-exchange/v9` when it was added, so
v9 took it, and a v8 reader refuses every v9 record by its literal before
reading its document.

#### A refused terms change

A partner whose linkage terms changed since the last run is met at the terms exchange ([PROTOCOL.md](PROTOCOL.md#a-terms-change-at-the-terms-exchange)); the run hands core an `onTermsChange` (`managedTermsChangeHandler`, `apps/web/src/psi/managed/managedTermsProposal.ts`) and core states the change as a `TermsDelta`. What is written depends on who is there to answer:

- **Attended, accepted.** The record's `exchangeFile` takes the partner's terms in one field-scoped store write (`persistManagedRunTermsChange`, through `applyManagedExchangeTermsChange` in `managedRecordTerms.ts`), awaited before the run continues, so before any key or payload moves. The write is made only while the stored record holds the terms the run ran; where an operator's terms write moved the record past them, it writes nothing, the operator's write stands, and the run goes on or is refused as core decides. Where the run can continue (`TermsChange.continuable`), the write is the command line's attended one: `linkageTerms` becomes core's adopted terms, whose `payload.receive` is the partner's send set, and `expectedPartnerDeduplicate` is left as it was. Where it cannot -- a change to terms the run was prepared under, or to the partner's `deduplicate` -- the write is the apply below, and core then refuses the run; the run's bookkeeping records nothing for it, since nothing about the exchange failed and the next run holds the new terms.
- **Attended, declined.** Nothing is written. The run refuses with a `TermsChangeRefusedError` and records a `"terms-change"` failure.
- **Unattended.** The run keeps the partner's terms as the record's `termsProposal` local sibling ([below](#the-backup-and-import-markers-local-siblings-never-in-the-artifact)), replacing an earlier one, refuses with a `TermsChangeRefusedError`, and records a `"terms-change"` failure, which earns a [between-visit notification](#the-between-visit-notification-opt-in). A proposal the store does not keep leaves the refusal standing, its message stating the store failure.

**Applying a kept proposal.** The next visit shows the kept change with Apply and Decline, both offered while a run is in flight. Apply takes no lock -- a run in flight runs the terms it read when it took the [run+rotate lock](#the-secret-is-a-linear-resource), its own terms writes leave the applied ones stored ([Single-owner invariant](#single-owner-invariant)), and the next run holds them -- reads the stored proposal again, and applies that one only where its `proposedAt` is the one the operator reviewed; no proposal stored, or another one, refuses and writes nothing. The write compares the stored secret with the one the record held when the proposal was read, and refuses without writing where a run's rotation or a re-invite replaced it since ([Single-owner invariant](#single-owner-invariant)). It then writes the partner's terms and nothing else: `linkageTerms` derived from the partner's terms as an acceptance derives them (`deriveAcceptedLinkageTerms`), keeping this party's `identity` and `deduplicate`, with `payload.receive` the partner's send set; and `expectedPartnerDeduplicate` the partner's stated `deduplicate`. A `lastRun` holding a `"terms-change"` failure is dropped in the same write, as a re-invite drops the failure it recovers: the change it refused is the one applied. The proposal is then removed. Decline removes the proposal and writes nothing else, so the next run refuses the same way until the partner's terms match the record's again.

**What the surfaces show.** A `"terms-change"` failure is shown from two stored facts alone: the `lastRun` kind and whether a proposal is stored. With one, the run surface's alert, the saved-exchanges row, and the between-visit notification state that the partner's terms changed and point at Apply or Decline. Without one -- declined at the question or on the panel, not kept, or dropped as invalid -- they state that the change was declined and that the next run the operator starts asks about it again, and name no Apply.

**The matched-key setting.** Either write drops a stored `includeMatchingKey` where the terms it stores leave this party no key to name, as [a terms update](#a-terms-update) does. The question an attended run asks and the kept proposal's panel then state that taking the change on turns the setting off, and why; the alert after an accepted change the run cannot continue under states that it was turned off. Both statements are worked out from the record as read when the run started or the panel loaded, so a setting turned on after that point, during the run or in another tab, and then dropped by an accepted change is turned off without a statement; the saved exchange's settings show it off.

**Clearing.** A successful run removes any kept proposal, best-effort: terms agreed on with the partner leave nothing a proposal could still take on, and one left behind is one the operator can still decline. So does an attended run that accepted the change.

Neither write changes the secret, the connection block, or the schedule, and neither moves the record's `schemaVersion`: the proposal is a sibling rather than a record member, and the `"terms-change"` kind is in `alcove-managed-exchange/v4`, the version `0.9.0-beta.1` shipped. A failure kind added later falls under the [version rule](#versioning-a-stored-record-is-migrated-on-read).

#### A terms update

A runnable record changes its own terms between runs and tells its partner through the same terms update `alcove terms update` makes, and applies a partner's update as `alcove terms apply` does ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#terms-update)); the code is `apps/web/src/psi/managed/managedTermsUpdate.ts`.

- **The columns this party sends.** Offered where the document declares `metadata` and its terms send payload (not `psi-c`, and `output.shareWithPartner` true). The operator chooses which of the columns whose `role` is `payload`, `ignored`, or `identifier` are sent; a `role: linkage` column is left as it is, unless a run takes it as the record identifier ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#type-inference-from-column-names)): that column's `isPayload` is then the operator's choice too, and its stored `role` stays `linkage`. One field-scoped store write (`persistManagedExchangeSentColumns`, through `applyManagedExchangeSentColumns` in `managedRecordTerms.ts`) sets each changed `payload` or `ignored` column's `role` and `isPayload` to `payload`/`true` or `ignored`/`false`, and an `identifier` column's `isPayload` to `true` or `false` with its `role` kept, as the setup's column step does, and restates `linkageTerms.payload.send` from the edited metadata (`termsStatingDeclaredPayloadSend`), so the next run states the new set. The page passes the write only the columns the operator changed, each as sent or not sent, and every other column is left as stored; with no column changed, nothing is written. The page also lists, unsent, the named columns of the input file that `metadata` does not declare: from the header of the working folder's input file, read when the page opens and each time its window gains focus, or, where that file cannot be read, from the header of a file the operator chooses. That read (`readManagedInputColumns`) stops at the header and keeps no row value. A header holding none of the columns `metadata` declares lists none of its own, and the page says so instead. The same write adds each one chosen to send to `metadata`, with the `type` inferred from its name, `role` `payload`, and `isPayload` `true`, before it restates `payload.send`; one not chosen is not written. An undeclared column a `standardization` entry names as its `input` is listed as used to match, and its choice is not offered. The write is refused, with nothing written, where the stored document does not offer one of them; the page then reads the record again and says the choice was not saved. It takes no lock: a run in flight states the set it read when it took the [run+rotate lock](#the-secret-is-a-linear-resource). The secret, the connection, `expectedPartnerDeduplicate`, and the bookkeeping are untouched.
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
which replaces it only while it holds no response: this device's own failed handshake is local evidence, and the
partner's report is a claim. The other is an `"auth"` raise over a standing
`"storage"` condition holding no response, which replaces it where the record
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
  fresh secret is what the condition's recovery asked for -- which the rotation
  write itself refuses while the condition holds the operator's
  [response](#the-operators-response-to-it);
- **deleting** the record, which takes it along with everything else.

A no-show never clears it, and neither does a successful run on its own: a later
success rules out neither a third party's attempt nor an accidental self-fork,
which are exactly the readings the confirmation exists to separate. A no-show
cannot clear it structurally as well as by rule -- clearing runs only off a
rotation write, a success's stamp, or an operator's act, and a no-show is none
of them.

**The exception: a failed-save condition.** A successful run clears a
`"storage"` or `"partner-storage"` condition that holds no response. Both
sides stored the next secret in that run, which answers a failed save on
either side. Where that run used a previous secret, its heal note asks
whether a second copy of the exchange runs. The
`lastRun` write clears it where the entry it is handed is a success stamped
after the condition's `since`, or where the record already lists such a
success stamped no later than the writer's clock, so a failed save's entry
arriving after a later success raises nothing; the [schedule
advance](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake) clears it by the same rule.
Like the raise, the clear holds whether or not the success's own entry lands.
A condition holding the operator's response stays, and an `"auth"` condition
is cleared only by the three acts above.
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

#### The operator's response to it

The two-outcome gate's "something does not add up" reply -- the **compromise
response** (see [Telling a desync from an
attack](../MANAGED_EXCHANGE.md#telling-a-desync-from-an-attack)) -- is recorded
as a `response` member of the raised condition: the closed `kind`
(`"compromise"`) and the `at` instant the operator answered, no free text. It is
nested inside the condition rather than standing beside it so that it has
exactly the clearers the condition has and no clearer of its own; the three acts
that clear a condition each write the whole field, and each takes the response
with the condition. A run never writes it, and a run never clears it.

- **The first answer stands.** A second gate reached later leaves the recorded
  instant as it is, for the reason the first raise stands: the answer is a
  single act over everything that stood before it.
- **The answer always has a carrier.** Answered where no condition stands --
  the raise write the failure earned never landed -- the same write raises one,
  of the `"auth"` kind at the answered failure's instant (the last run's, or the
  answer's own where the record holds no run). Without it the answer would have
  nowhere to live and the gate would be put again at the next visit.
- **While it stands, the schedule's windows are skipped.** A window falling due
  under it is not attempted: nothing connects and nothing rotates, and the window
  records its own `"skipped"` outcome rather than a partner's absence (see [A due
  window under the operator's compromise
  response](MANAGED_EXCHANGE_SCHEDULE.md#a-due-window-under-the-operators-compromise-response)). A scheduled
  attempt reads the record again before it connects, so an answer written while a
  window is being occupied stops the attempts after it as well as the windows
  after it. The attended run is untouched -- it is the operator's own act, taken
  with the response's warning in front of them.
- **The clear-and-acknowledge folds the windows it held.** The acknowledgement
  applies the [catch-up](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake) a wake applies, at the clearing
  instant and in the same write that removes the answer, so every window that
  elapsed under it is recorded `"skipped"` there rather than counted a miss by
  the next wake, which would read a record the answer has left.
- **While it stands, no control offers a fresh invitation.** Neither gate is put
  again, no failure recovery mints, and the configuration section's re-invite on
  the same terms is withheld. The in-app re-invite is reachable only after the
  clear-and-acknowledge, which is the interposition the response exists for and
  not a gap in it.
- **The re-invite's own write refuses it.** The withheld controls are read off
  the record a page mounted with, so a page open since before the answer was
  written still offers them. The rotation write therefore re-reads the record
  inside its own transaction and refuses while a response stands, leaving the
  secret and the answer as they were; the page states the same withheld reason
  its controls do. That makes the clear-and-acknowledge the one order in which a
  fresh invitation is minted: the answer is cleared by the acknowledgement
  first, and the re-invite is on offer after it.
- **A run in flight is a second, independent withhold, excluded rather than
  checked.** The re-invite takes the record's [run+rotate
  lock](#the-secret-is-a-linear-resource) with `ifAvailable` before it reads the
  record, and refuses while a run holds it; under the lock it reads the stored
  record and composes over that copy, whatever copy the page showed. Both
  controls are withheld while the page reads a run as holding the lock, with a
  reason stating where the run is: in this app window and waiting for the
  partner, with a control that [stops it](#stopping-a-waiting-run) and then
  re-invites; in this app window and exchanging data with the partner; or in
  another window or tab of this app, or the installed app, which closing that
  window ends, or, for a scheduled run, turning the schedule off, which ends
  that window after its current attempt. This withhold needs no clearer of its
  own because it is not standing: ending the run restores the controls without
  an acknowledgement.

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

## The secret is a linear resource

The persisted `sharedSecret` is the single most consequential field, because it
is not an ordinary cache entry: it is a **linear resource**. After a successful
run, both parties derive the same replacement secret at the terms exchange
that follows the key exchange, and the old secret is retired. The side that
stores first, the initiator, keeps the old one as its [previous
secret](SHARED_SECRET_ROTATION.md#the-previous-secret) until its partner's first frame after
the terms exchange, so a run cut before the partner saved the replacement heals
at the next run; a completed run drops it. Two consequences follow, and both are normative:

### Single-owner invariant

A managed record's `sharedSecret` must be advanced (used to run, then rotated and
re-persisted) by **one device only**. If two devices both hold a copy and both
run, they fork the secret permanently: after the first device rotates, the second
device's copy is stale, and no automatic reconciliation exists (a previous secret
covers only a run cut between the two saves of one rotation; see [Desync detection and
recovery](../notes/managed-exchange-design.md#desync-detection-and-recovery)). The guard on a
single device is a cross-tab single-writer lock (Web Locks) held from a run's
begin through the success stamp it writes, so **one exchange of a record is in
flight at a time** on a browser profile: a second tab, a second attended Run, and
a scheduled attempt are each refused or queued across the whole run, the payload
exchange included, rather than across its rotation alone. Once it holds the
lock, a run reads the record again and runs that copy -- its secret, side,
terms, and max-age policy -- rather than one its surface or its scheduled window
read earlier, so each run, attended or scheduled, authenticates with and rotates
the secret stored when it takes the lock.

A run, attended or scheduled, a [re-invite](#the-operators-response-to-it), a
partner's invitation [taken in place](#a-record-that-runs-over-sftp), a
relay enrollment and stopping registration ([The pending relay
registration](#the-pending-relay-registration)), and an import's [replace of
the stored record](#replacing-a-saved-copy) take that lock. Each but the run
requests it with `ifAvailable`, so each is refused while a run of the exchange
holds it in any context; the re-invite, take or enrollment that follows a
[stop](#stopping-a-waiting-run) queues instead. The run's rotation, the
re-invite and the take are the writes that replace a runnable record's
secret, so none lands inside a run's locked section. Both
exports and the terms writes -- a terms update made or applied, a kept
proposal applied or declined, and the columns this party sends -- take no lock
and stay offered while an exchange is in flight.

**Which writes compare the secret.** A write compares, inside its own
transaction, the stored secret with the one it was made under, and writes
nothing where it changed, when a write replacing the secret can land between
its read and its write. A terms update's Accept and a kept proposal's Apply
read the record with no lock taken, so each compares and refuses. A run's
writes made after it releases the lock land only over the secret the run last
stored (the one it read, and once it rotates the rotated one), and otherwise
write nothing, without refusing: its failure `lastRun` stamp and the
`standingCondition` that stamp raises, and a scheduled run's [folder
backup](#the-backup-and-import-markers-local-siblings-never-in-the-artifact)
over the rotated secret. A scheduled window's own write after its attempts
advances the plan whatever a re-invite wrote, and lands its `lastRun` and
standing condition only over the secret its last attempt ran under
([Catch-up on wake](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake)). A run that could not read its record
holds no secret to compare, so the failure stamp it writes after releasing the
lock lands even over a re-invite made in that gap. The run's rotation and the
re-invite's secret write compare too, each refusing without writing, though
both hold the lock from their read to their write: a safety check. A terms
update made writes nothing, and the columns choice holds no secret, so neither
compares. A run's own terms writes, its `payload.receive` fill and an attended
run's take-on of a partner's changed terms, compare the terms instead: each
writes nothing where an operator's terms write changed the terms the run read,
so a terms write landing during a run is the one the record holds after it.

The compare refuses two controls a run's rotation overtakes, and each writes
nothing and stays offered. A terms update checked before a run rotated the
secret is refused on Accept as `partnership`; the pasted text is kept, and
since it was made under the replaced secret, the partner makes a new one. A
kept proposal applied while a run rotated the secret is refused; the page
states that the exchange ran, or a fresh invitation was made, while the change
was being applied, and a reload shows what is waiting.

The partner influences how long the payload exchange takes, so the run's cancel
reaches that width: it closes the run's connection, which rejects the wait the
exchange is parked in, so the run ends and the lock releases without the holding
tab being destroyed. Three limits of that remain. Between the channel being
acquired and the transport open resolving, the cancel reaches nothing: the
connection-open wait takes no signal of its own, so only its own 30-second
ceiling ends it, partner-influenced only up to that same ceiling, and the run
holds the record's single-writer lock throughout that handshake phase. The
cancel lands at the run's next act on the connection, so one arriving inside a
local PSI round takes effect when that round next reads or writes. And a run
nobody cancels holds the lock for as long as the partner takes, up to the
connection's inactivity budget; a destroyed tab still releases it.
A cancelled run cut after this party's payload send files its entry in the
[accounting of disclosures](#the-accounting-of-disclosures) like any other run
that disclosed, and so does a run a mid-exchange transport drop cuts in the same
window: the scope is the record-owed region, not how the run ended (see
**When an entry is written** under [the accounting of
disclosures](#the-accounting-of-disclosures)). One cut before that point files
nothing, and owes nothing -- no payload frame had reached the transport. Either way the record's own `lastRun` stamps the run `"failed"`, with
`failureKind` `"cancelled"` or `"transport"`, which does not itself say which
side of the send the run stopped on; the accounting does. And the cancel does not
discard what the transport already holds buffered: the teardown's close flushes
rather than drops, so a cancel does not mean nothing further leaves the device.
The lock guards one browser profile; across devices the guard is **migration,
not sync**. Nothing synchronizes a record between two devices, and no export
spends the source copy: a run of an exported copy elsewhere rotates the secret,
and this browser's copy, still holding the older one, runs again only once the
newer files are imported here.
The rationale for both guards is [Single-device
ownership](../notes/managed-exchange-design.md#single-device-ownership).

#### Stopping a waiting run

A re-invite or a relay enrollment refused by a run in the same app window that
is still waiting for its partner offers one control that stops that run and
then performs the operation ("Stop the waiting run and re-invite", "Stop the
waiting run and enroll"). The run decides whether the stop lands, not the
page. Each run has its own stop, and is listed in its window's runs from
taking the lock to releasing it (`apps/web/src/psi/managed/managedWindowRuns.ts`).
Inside the lock, immediately before its key exchange starts, where a responder
run writes the [rotation-in-flight marker](#the-rotation-in-flight-marker),
the run checks for a stop, whatever its role: one asked
before that check ends the run with nothing rotated and nothing recorded, and
one asked after it is refused, the page then stating that the run is
exchanging data with the partner. A stop asked after the channel opened but
before the check still lands, and the partner sees no key exchange. A run
whose checks before the handshake fail on their own -- the stored copy, its
expiry, or the input -- ends on that failure whether or not a stop was asked
meanwhile, and records and reports it as a run no stop was asked of does; the
operation still follows once the lock is free.

After the stop the operation requests the lock queued rather than with
`ifAvailable`. Web Locks grants an exclusive lock to queued requests in the
order they were made, so the operation takes the lock as the stopped run
releases it. A stopped scheduled attempt ends that attempt, not its window,
and counts no miss; the window waits for a queued turn of the lock, asked
only once the stopped attempt has unwound, so its next attempt follows the
operation, reads the record afresh, and runs on the secret the re-invite
stored. A stopped attended run records nothing. No signal crosses windows: a
run another window or tab, or the installed app, holds is only described.

### Persist-before-success ordering

The rotated secret must be durably persisted **before** this party's next
message of the terms exchange that follows the handshake, so before any payload
round. The terms exchange fixes each side's point: the initiator stores before
it sends terms message 3 `proceed`, and the responder on reading it
([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-rotation-at-the-terms-exchange)). Concretely,
within a single run:

1. Once the partner has connected, and before the key exchange starts, the
   [rotation-in-flight marker](#the-rotation-in-flight-marker) is written in a
   strict-durability transaction awaited to `complete`, by the responder only.
2. The handshake completes and yields the `AuthResult`
   (`{ sessionKey, nextSecretInputs, applyEncryption }`; see
   [SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md)), and the run hands
   `nextSecretInputs` and its rotation write to the terms exchange.
3. At this side's point in the terms exchange, `sharedSecret` (and `expires`,
   refreshed from `tokenMaxAgeDays` when a policy is set) is written, with the
   initiator's `previousSharedSecret` and `rotationHistory`, and the
   marker removed, in one write to IndexedDB in a transaction opened with
   **`{ durability: "strict" }`**, and the terms exchange awaits the write to
   the transaction's `complete` event, before step 4. Strict
   durability requests OS writeback before `complete` fires; the default
   (relaxed) durability fires `complete` once the write is visible in-process,
   **before** OS writeback -- surviving a tab or renderer crash but not an OS
   crash or power loss. Strict narrows that gap without closing it (it is
   honored variably across engines and is still not a forced media flush).
4. Only then does the party send its next message and go on to the payload
   rounds. The initiator removes `previousSharedSecret`, in a write of the
   same durability awaited before it reads on, when the responder's first
   frame after the terms exchange shows the responder saved too. A removal
   that fails does not end the run ([The previous
   secret](SHARED_SECRET_ROTATION.md#the-previous-secret)). On
   completion the party marks `lastRun.outcome = "succeeded"`.

This is the browser analog of the CLI's persist-then-exchange ordering, where the
key file is written (through an atomic, fsync-durable path) at the same point
of the terms exchange, before any payload round (see
[CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#posix-write-discipline)). Its
guarantee is precisely scoped: it eliminates **this party's contribution** to
the desync window and provides renderer-crash consistency. It does not cover the
partner's independent persist failure -- neither side can know whether the
other's save succeeded, the same one-sided limit the CLI states when its
key-file write fails after rotation -- nor an OS crash or power loss under the
durability limits above, nor wholesale storage eviction (see
[MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#surviving-storage-eviction)). That
residual is covered by the previous secret the initiator kept, which heals a
responder's failed save at the next run, and otherwise by fast re-invite, not
a stronger at-rest guarantee.

### The rotation-in-flight marker

The persist-before-success ordering cannot close the one-sided window between
the initiator's rotation write and the responder's: a responder's tab killed
there leaves the partner on the rotated secret and this device on the old one, and on WebRTC the rendezvous
ids and the relay key both derive from the secret, so each side then records a
no-show at every window. The `rotationInFlightSince` marker makes that window
visible after the fact. It changes nothing about the secret: the record still
holds exactly one live `sharedSecret`. The responder it marks keeps no
previous secret; the initiator's previous secret is what heals the window at
the next run ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-previous-secret)).

- **Written** by the run, inside its run+rotate lock, once the partner has
  connected and before the key exchange starts
  (`markManagedExchangeRotationInFlight`,
  `apps/web/src/psi/managed/managedExchangeStore.ts`), as a strict-durability,
  field-scoped write awaited to `complete`, and only when the run is the
  responder: the initiator stores the next secret first, so only the responder
  can be left behind. A marker already present keeps its first instant, and
  stays until a recorded outcome supersedes it, whichever role this run takes.
  A no-show never reaches it, and a write that fails stops the run before the
  key exchange, with nothing rotated.
- **Removed** by the rotation write that stores the rotated secret -- the run's
  own and a re-invite's -- in the same transaction. A recorded outcome supersedes it: the bookkeeping write
  that records a key exchange reaching a verdict at or after the marker -- a
  success, a failed-closed handshake, or a rotation not saved, the last two
  with the standing condition they raise -- removes it in the same write
  (`applyManagedExchangeLastRun`). A `"terms-change"` failure recorded at or
  after the marker removes it the same way, since that refusal comes before
  either side stores and so rotated nothing. A responder run that completed its key
  exchange and ended at the terms exchange with neither side able to have
  stored the next secret -- before it sent terms message 2, or on the
  initiator's abort in place of `proceed` -- removes it too, before its
  failure is recorded (`clearManagedExchangeRotationInFlight`), as the
  command line does ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-rotation-in-flight-marker)).
  A tab closed mid-run, a run cut or dropped before its key exchange
  completed, a run that ends after terms message 2 on anything but that
  abort, a refusal before connecting, and every no-show leave it standing.
- **Read** as the `"partial-rotation"` failure tier
  (`apps/web/src/psi/managed/managedFailureTiers.ts`) only where the exchange
  runs over WebRTC, a no-show is the record's last run, the marker predates that run, and no standing
  condition is raised: the pattern a secret the partner saved and this device
  did not produces. A live no-show is read the same way against the record as
  it stood at launch, where no standing condition is raised and no outcome
  recorded since the marker supersedes it. The tier is Tier 1, recovered by re-invite with no attack
  checklist. It never displaces a standing condition, and a failed-closed
  handshake beside a marker stays the unexplained tier: the marker is evidence
  for the benign reading only alongside the no-shows it predicts.
- **Not carried** between devices or applications: the export artifact and the
  command-line key file this app writes hold none. A command-line key file
  holding the CLI's own marker (see
  [EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-rotation-in-flight-marker)) is read
  and the marker dropped, since an import is already read through the import
  marker; an artifact whose key block holds one is refused whole, as for any
  unknown field.

### The pending relay registration

A run that relays through the exchange's own relay registers the relay key
derived from the rotated secret at the registrar the record names
([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#registering-the-rotated-relay-key)). The
`relayRegistrationPendingSince` field records a registration the registrar has
not confirmed. The code: `apps/web/src/psi/managed/managedRelayRegistration.ts`.

- **Written** by the rotation write that stores the rotated secret, in the same
  strict-durability transaction, whenever the record names a registrar --
  whether or not the run registers, since a run that does not leaves the
  registrar holding the key of a secret the record no longer holds; so no
  moment exists at which the record holds the rotated secret without it. The
  relay the invitation names does not change that. A rotation write on a record
  naming no registrar stores one only when it carries it in from a command-line
  key file (**Carried in**, below).
- **Written by a re-invite** on a record that names a registrar: the
  re-invite's rotation write stores the marker with
  `relayRegistrationPendingReason` `"reinvite"`. Still under the run+rotate
  lock the re-invite took, it then registers the key derived from the
  fresh secret, signed under the key of the secret it replaced, from
  its own copy of the record it read in that transaction
  (`registerReinvitedManagedRelayKey`). A confirmed registration removes both
  fields; any other answer leaves them.
  An acceptor's take of its partner's invitation on such a record does the same ([A webrtc record taking its partner's invitation](#a-webrtc-record-taking-its-partners-invitation)).
- **What it holds.** An instant, and the reason beside it. The pre-rotation
  secret a registration is signed with is the run's own copy of the record
  read inside the run+rotate lock, or the re-invite's copy of the record it
  replaced, held until that step ends, and no key derived from either secret
  is written.
- **The reason.** A rotation write that sets or keeps the marker keeps the
  reason the record held, since no rotation recovers the key the registrar
  holds. Every write that removes the marker removes the reason. A key
  file's marker carried in by a pair import holds no reason.
- **Removed** once the registrar confirms the key derived from the secret the
  record still holds, by a field-scoped write that leaves a record which has
  rotated since unchanged; by an enrollment; and by stopping registration. No
  other write removes it: a rotation write sets or keeps it, on a record
  naming a registrar or none.
- **Read** by the next run that relays through the exchange's own relay,
  inside the lock, after the input guard and before any contact with the
  partner. With no reason, it registers the current key again, signed under
  the relay key of `previousSharedSecret` while the record holds one, the key
  the rotation replaced, and otherwise under the current key, so a registrar
  holding either secret's key takes it ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#registering-the-rotated-relay-key)). With the reason `"reinvite"`, it sends nothing, since no key this
  browser holds can sign the registration, and stops the run with the
  owner-token re-enrollment step. A registrar that does not confirm stops the
  run with its answer, the registrar, and the next step; nothing rotated and no
  `lastRun` is written. A refusal names owner-token re-enrollment, since the
  key the registrar holds is not one this browser has.
- **Shown** by the exchange's page, in its Relay registration section, and the
  recurring list, with since when and the step that registers the key: the
  retry before the next run where a run can still confirm it, owner-token
  re-enrollment for the reason `"reinvite"`, and enrollment on a record naming
  no registrar.
- **Carried in** from a command-line key file holding the CLI's own field
  ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-pending-relay-registration)), by the
  pair import, so the exchange's first run here retries it. The
  configuration-only record a pair completes holds no registrar, marker, or
  reason, so the completed record holds the registrar the configuration names
  and the key file's marker, each only where the pair states it
  (`applyManagedExchangeCommandLinePair`).
  A marker carried in is kept on a record that names no registrar, where no
  run retries it; the page and the list name enrollment, which removes it,
  having registered the current key with the token.
- **Written out** by both exports, as the next section states.

### What the exports write

The three fields leave the browser with the exchange, so a restored, moved,
or command-line exchange keeps registering the key each rotation derives, and
the first run where it lands retries a pending registration before it dials.
The code: `encodeManagedExchangeArtifact` and `reconstructRecordFromArtifact`
(`managedExchangeArtifact.ts`), `composeManagedCronExport`
(`managedCronExport.ts`), `readManagedCommandLinePair`
(`managedCommandLineImport.ts`).

- **The export artifact** holds `relayRegistrationPendingSince` in its `key`
  block, under the key file's own name, and `relayRegistrar` and
  `relayRegistrationPendingReason` in `local`. A restore reconstructs all
  three, and the record schema refuses a reason without the marker. The `artifactVersion`
  literal does not move for them: an older build's strict schemas refuse the
  file whole.
- **The rotation history leaves with the exchange too.** The artifact's `key`
  block and the command-line key file hold the record's `rotationHistory`
  under the key file's own name, so a moved or restored copy can still be
  ordered against an older one at an import. Neither holds the record's
  previous secret, so a moved copy heals no cut run; the `key` block's strict schema refuses
  `previousSharedSecret` and `previousExpires` as unknown fields. A restore and
  a pair import read the history onto the record, the pair import its 64
  newest entries. The `artifactVersion` literal does not move for it, for the
  reason above.
- **The command-line export** writes the registrar as
  `connection.relay_registrar`, and the marker as the key file's
  `relayRegistrationPendingSince`, which the command line's next run retries
  before it dials, a renewal signed under the current key
  ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-pending-relay-registration)). The
  command line registers only for a relay its own `turn` entries name with a
  credential minted from the shared secret, and refuses a `relay_registrar`
  without one, so the export writes the exchange's own TURN urls
  (`ownRelay`) as those entries, a url each. It writes no STUN url. With no
  own TURN url, the export is refused, naming the two ways past it: add the
  relay's TURN url under Connection settings on the exchange's page, or stop
  registering.
- **The invitation's relay does not change it.** A command-line run lists
  the relay the invitation named beside its own and still registers at its
  own registrar ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#the-invitations-relay-locator)),
  so the export writes the registrar, the own `turn` entries and the marker
  whatever relay the invitation named.
- **The invitation's relay is written whole.** The export writes the record's
  `invitation_relay` as the invitation named it, its `registrar` included, so
  a command-line run lists that relay and enrolls at the registrar the
  invitation names, whichever build named it, only when the relay it
  allocates on is one the invitation names and takes the run's derived
  credential, or it dials the invitation's WebSocket relay under the id
  derived from the secret
  ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)).
  Where the invitation names a registrar, the export panel states, from the
  connection the export writes, whether a command-line run registers there
  before it connects, and where it does, that whoever runs that registrar
  then learns that machine's network address.
- **A re-invite's pending registration refuses the command-line export.** The
  reason has no key-file form, and the plain marker would not do: the
  registrar holds the key of the secret the re-invite replaced, which is not
  kept, so the command line's renewal under the current key would be refused
  at its first run, ending it with exit 77. The refusal names the registrar
  and owner-token re-enrollment under Relay registration, which confirms the
  current key and removes the reason, so the export that follows holds no
  marker.
- **The pair import** reads `connection.relay_registrar` into the record's
  `relayRegistrar`, and the urls of the `turn` entries beside it, where each
  has its credential minted, into the record's `ownRelay`, which the export
  writes back. A `turn` entry stating a credential is refused, as it is
  without a registrar, and so are more urls than `ownRelay` holds. The key
  file's marker becomes `relayRegistrationPendingSince`, and a fresh install
  keeps all three.
- **A provider TURN key.** The command-line export writes the provider key
  `ownRelay` names as the first `turn` entry, `provider` and `key_id` with
  `api_token` as `@./<provider>-api-token.txt`, a file it does not write: the
  browser's token never leaves it, and the export panel names the file to
  save the token in. The pair import reads one
  `turn` entry naming a provider into `ownRelay`'s `provider`, its `key_id`
  and never its `api_token`, with or without a registrar, refuses a
  configuration naming two, and writes no token, so the imported exchange's
  first run fails naming the setting where the token is entered
  ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#provider-minted-credentials)).
  A provider entry the command line would not mint from, one after a `turn`
  url the allowed relays keep or one whose host they leave out
  (`providerTurnEntryToMint`), is dropped, and its key id is not imported.
- **An `alcove.yaml` chosen alone naming a registrar is refused**: a
  configuration-only record registers nothing and holds no registrar. The
  refusal names choosing the key file too, or removing
  `connection.relay_registrar` and `connection.turn`.

## Derived, never stored

Two per-run values are always derived from the persisted `sharedSecret` and never
themselves persisted, so persisting the secret is sufficient to reconstruct them
and there is no second value to keep consistent with it:

- **The rendezvous peer id.** Derived from the decoded secret under the role
  label the local `side` field selects; the construction is specified in
  [KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation). Because it
  derives from the secret, it changes with every rotation, so it cannot be a
  stored field -- storing it would strand a stale id after a rotation.
- **The rotated replacement secret.** Derived from the key-exchange session key
  (see [SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md)). It is written into
  `sharedSecret` by the persist-before-success step above; the derivation itself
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

## Export artifact

The managed record can be exported to a file for device migration and
eviction recovery (see [the durability
backbone](../MANAGED_EXCHANGE.md#the-durability-backbone-exportimport)).
The artifact's shape and custody model:

- **Contents.** The persisted record fields above -- the exchange-file document
plus `sharedSecret`, `expires`, the schedule, and the local bookkeeping, the
browser analog of handing over `alcove.yaml` and `.alcove.key` together --
**minus the working-folder handle**. A `FileSystemDirectoryHandle` is a device-
and profile-local platform object with no file serialization, so the export omits
it and the folder is granted again after an import. In its place the export
writes a **marker in `local` recording that the source record held it** --
`heldOutputFolder`, written only when the handle was there, omitted rather than
written `false`. It is what lets an import name the grant to take again on the
importing browser (see [Eviction recovery is the import
flow](../MANAGED_EXCHANGE.md#eviction-recovery-is-the-import-flow)). The reader
also accepts `heldInputFile`, which an artifact written while the input was a
separate file pointer holds, and reads either marker as a held working folder,
since the folder is what the operator takes again; no writer sets it. An
artifact holding neither marker -- a source that held no handle, or a file
written before the markers existed -- names nothing rather than guessing. The
export omits `heldAppUpdate` as well, since it is about this device's code,
and `defaultRelayRefusal`, since it is about this device's network. The
record's `id` is likewise not included: it is a device-local record
  identifier, not partnership data, and an import is a **take-over that mints a
  fresh local record**, not a copy of the source's identity. The artifact does
  not rotate -- it snapshots the secret current at export -- so a stale artifact
  stays usable until the partnership rotates past it or any `expires` it holds
  (stamped when a max-age policy is set) lapses; the backup state prompts
  re-export after each rotation.
- **Top-level shape.** The artifact is a JSON document with an `artifactVersion`
tag and three parts that keep the two CLI halves separable from the browser-only
fields. The tag is its own literal --
`alcove-managed-exchange-backup/v5`, the one this build writes -- distinct from
the record's `schemaVersion`: the on-disk artifact format versions
independently of the stored record. An import migrates an earlier version a
step leads from into memory and refuses every other value (below).
`exchangeDocument` embeds the exchange-file document as a valid `alcove.yaml` (the snake_case YAML the CLI loads, serialized through the
same discipline the mint layer applies to a validated spec). `key` is the
`.alcove.key` pair (`sharedSecret`, `expires` when a bound is in force,
`relayRegistrationPendingSince` when a relay key registration is pending, and
`rotationHistory` when the record has one).
And `local` holds the record fields the two CLI artifacts do not (`label`,
`side`, `schedule`, `lastRun`, `standingCondition`, `tokenMaxAgeDays`,
`relayRegistrar`, `relayRegistrationPendingReason`, `ownRelay`,
`defaultRelayOn`, `sftpRelayUrl`, `signingIdentity`, and the two held-grant markers above; the relay fields: [What the exports
write](#what-the-exports-write)). `signingIdentity` holds the fingerprint of
the browser identity the exchange signs with, written only where it signs; the
identity itself never travels, so a restore names it, and a browser that does
not hold it says so at the run, before connecting. The fingerprint moved the
`artifactVersion` literal to `alcove-managed-exchange-backup/v4`, so a build
that does not know it refuses the file whole on the tag rather than
installing an exchange that signs with no identity named. v4 also takes
`sftpRelayUrl` without a tag of its own. A build that does not know it
refuses the file on the strict `local` schema with the same newer-version
refusal it gives a later tag, so a tag of its own would not change what that
build shows. The artifact holds no client key, and a restore makes a new one.
The [standing
condition](#the-standing-condition) travels, the operator's `response` to it
included, because an export that dropped either would be a fourth way to clear
one, and only the operator's acknowledgement, a re-invite, and a delete may. The
artifact's field is optional and omitted where none stands, so an import holding
none installs a record whose condition is the `"none"` form. The response rides
only in an `alcove-managed-exchange-backup/v3` artifact: the `artifactVersion`
literal moved for it, so a build that does not know the member refuses the file
whole on the tag. Nothing strips it -- an artifact holding an answered condition
either imports with the answer or is refused entire. The artifact's own
  JSON keys are `camelCase`, by design: the `.alcove.key` file the CLI reads is
  itself `camelCase` JSON (`sharedSecret`, `expires`), parsed without a
  `snake_case` conversion, so a `camelCase` `key` block is what maps onto a valid
  key file with no renaming. Only the embedded `exchangeDocument` is `snake_case`,
  because the CLI loads it as YAML through `camelizeKeys`.
- **What an older reader does with an optional `local` key.** The
  `artifactVersion` literal does not move for any of the optional keys in
  `local` -- `standingCondition`, `relayRegistrar`,
  `relayRegistrationPendingReason`, `ownRelay`, `defaultRelayOn`, and the
  held-grant marker
  `heldOutputFolder`, each written only where there is something to write, and
  the read-only `heldInputFile` --
  so the format does not version for them. That does not make an artifact
  holding one readable everywhere. A build whose `local` schema does not know
  the key refuses the artifact whole, because the strict reader-rejects-unknown
  schema rejects an unknown nested key and the top-level parse fails with it.
  That rule reaches only as far as the reading build's schemas are strict. The
  operator's `response` sits one level further in, inside the condition, and a
  build whose condition schema does not know the member drops it rather than
  refusing the file -- installing a record whose condition holds no answer and
  offering the fresh invitation over it. That is why the response moved the
  `artifactVersion` literal to `alcove-managed-exchange-backup/v3`: such a
  build refuses the whole file on the tag and reconstructs no record from it.
  The nested schemas do run, and one rejection can name the tag and a nested
  path together; what the tag fixes is that nothing is installed, not that
  nothing else was read. This build's condition schema is strict, so a member
  it does not know is refused rather than dropped from the record an import
  would otherwise reconstruct.
  The import surface holds that rejection apart from a file whose bytes do not
  parse at all: a document that parses and then fails the schema names a newer
  build's export as a likely cause and states the two ways past it -- bring the
  page up to date, or write the file from a build that matches -- alongside the
  wrong-file and modified-file checks.
- **A backup at an earlier version.** An import migrates a file at an earlier
  `artifactVersion` in memory through the steps of
  `MANAGED_EXCHANGE_ARTIFACT_MIGRATIONS`. The file is never rewritten, and the
  next export writes v5. The table has two steps, each moving the tag alone:
  from `alcove-managed-exchange-backup/v3`, whose exchange signs nothing, to
  v4, and from v4 to v5. v5 holds v4's fields and `ownRelay`'s provider TURN
  key id, and is versioned again because production served v4 without the
  local block's SFTP relay. Every tag before
  v3 is a development one. A file at an earlier tag no step leads from, or whose step
  fails, is refused naming the version found, the current version and the
  cause, never a value the file holds; the import surface shows the refusal in
  place of the newer-build remedies, which do not apply to an older file.
- **What a reconstructed `lastRun` can and cannot assert.** The `local.lastRun`
  block is validated against the record's own `lastRun` schema rather than a
  narrower one, so an artifact is accepted with every outcome and
  `failureKind` the [record shape](#persisted-across-runs) names, and an
  import copies what it read onto the reconstructed record verbatim. That
  widens what the surfaces display: an artifact asserting a kind misdescribes
  the tier shown for a record that is in the operator's own custody.
- **CLI-separable format.** The record is the CLI's config-plus-key pair kept
  as one browser object, and its export stays consumable by the CLI toolchain
  rather than becoming a third format. The embedded `exchangeDocument` is a
  valid `alcove.yaml`. The `key` block's `sharedSecret`, `expires`,
  `relayRegistrationPendingSince`, and `rotationHistory` map onto a valid `.alcove.key`, and can be
  lifted out verbatim, since the field names already match the key file's.
  The `local` block's fields are cleanly separable and ignorable. This is a
  format-compatibility commitment, not a claim the embedded exchange runs
  there: the composed webrtc connection holds
  no `role`, the field the CLI derives its rendezvous peer id from and refuses a
  webrtc run without (see [Role: a local `side` field](#role-a-local-side-field-not-the-document)).
- **Plaintext, custody-protected.** The artifact is a plaintext credential file,
  not passphrase-encrypted. Passphrase encryption is not done: the
  record must be usable with nobody present to supply a passphrase, and the
  artifact adopts the CLI key file's trust model instead. `.alcove.key` is a
  plaintext credential protected by custody and storage permissions, not by a
  passphrase, and the export asks for the same handling: owner-only storage,
  never an unencrypted transmission channel, and the backup guidance in [Key
  file security](../SECURITY_DESIGN.md#key-file-security). An operator who wants
  encryption at rest stores the file in an encrypted location or secrets
  manager, exactly as the CLI's backup guidance says.
- **A captured export is a captured credential.** It stays usable until the
  partnership rotates past it -- which a dormant partnership may not do for
  months -- so the response to a lost or copied artifact is the [compromise
  response](../SECURITY_DESIGN.md#compromise-response) (notify the partner
  out-of-band, re-invite), not quiet deletion.
- **No anti-rollback.** A restored artifact (or a browser-profile/VM snapshot)
  silently re-arms whatever secret it holds: still-current (the
  captured-credential case above) or rotated-past (a guaranteed desync at the
  next run). Keeping one copy running is an operator-cooperation property, not
  a cryptographic one. The record's `rotationHistory` recognizes a superseded
  copy only where the two copies meet: at an import, which states the order it
  found ([Replacing a saved copy](#replacing-a-saved-copy)), and in a
  handshake, which over WebRTC two copies on different secrets never reach. A
  restored copy's no-shows over WebRTC are read beside its import marker instead
  ([The backup and import markers](#the-backup-and-import-markers-local-siblings-never-in-the-artifact)).
  Nothing refuses the older copy (see
  [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#rollback-at-rest-copies-can-silently-resurrect)).

### The backup and import markers: local siblings, never in the artifact

Three pieces of state live **beside** the record, in a separate origin-local
store keyed by the record `id`, and are **neither record fields nor artifact
contents**: two of derived-backup and restore state, and this device's pending
decision on a partner's changed terms. The three:

- **The backup marker** (`backedUpAt`, an ISO 8601 UTC instant) records when a
  backup was last taken, and `savedAs`, where present, where it was saved:
  `{ kind: "downloaded", fileName }` for a download, or `{ kind: "folder",
  folderName?, fileName }` for a working-folder write, each name a non-empty
  string of at most 255 code units. A folder whose name falls outside that
  bound is stored without `folderName`, so the marker is still written. The
  merged entry is validated before it is written, so a marker the reader would
  reject is never stored. The backed-up state names that place. A
  marker an import stamps has no `savedAs`, since its file is the one
  imported, not one this app saved. It is the input to the derived backup state the UI
  surfaces (see [Moment-anchored backup
  surfaces](../notes/managed-exchange-design.md#moment-anchored-backup-surfaces)), which is
  simply **marker present / absent**: a present marker is "backed up", no marker is
  "backup needed". "Taken since the last rotation" is enforced **structurally**, not
  re-derived from `lastRun`, by the write-side rules below -- which also settle which
  export the state is about:
  - **A marking export binds the marker to the bytes it serialized.** The backup
    export reads the current record, serializes the bytes it will download,
    and stamps the marker in one atomic store step (a cross-store
    read-serialize-and-mark), then downloads exactly those bytes, so the marker can only
    ever attest the secret the file holds. It takes no lock and stays offered
    while a run is in flight, with a note beside it that a download then holds
    the secret the run replaces: that run's rotation clears the marker it
    stamped, so the state reads "backup needed" again once the run rotates, and
    the operator downloads again. A stale tab or a stale in-memory record
    cannot mark a secret it did not serialize. Serializing inside the step is what binds
    the marker to bytes that exist: a step that resolved without serializing would leave
    a marker attesting bytes nothing produced, so it fails the export instead.
  - **A folder backup marks after it lands, against the secret it holds.** After
    a scheduled run completes, the runtime reads the record by `id`, serializes
    the bytes the backup export downloads, and writes them into the record's
    working folder, querying the grant and never prompting, and never replacing
    an entry already held under that name.
    A download reports no landing, so the export stamps the marker first; a
    folder write does report one, so this backup stamps the marker only after
    the write lands, in one cross-store transaction that compares the stored
    `sharedSecret` with the secret the file holds and stamps nothing where it
    has moved on (`markManagedBackupIfCurrent`). A grant that does not hold
    with nobody present, a held name, a failed write, or a moved secret leaves
    the marker absent, so the derived state stays "backup needed". None of these
    changes the run's recorded outcome, and no record field is added.
    - **File names.** A download and a folder write take one name,
      `alcove-backup-<label>-<YYYY-MM-DD>T<HHMMSS>Z.json`
      (`managedBackupFileName`), its timestamp the UTC instant the backup is
      taken, to the second. `<label>` is the record's label reduced as the
      results file name reduces it -- ASCII letters and digits, every other run
      of characters one hyphen, at most 40 characters -- and is left out, with
      its hyphen, where the label reduces to nothing. The reduction is lossy:
      two labels can share a fragment, so the name identifies the exchange to
      the operator but does not tell two exchanges apart, and nothing reads the
      name to decide which exchange a file belongs to. A held name -- a file
      saved there by hand, such as this exchange's download taken in the same
      second, or another exchange's folder backup in the same second under the
      same fragment -- makes the folder write write nothing.
    - **The previous folder backup is replaced.** Once the new file has landed
      and the mark step has found the record still stored, the folder backup
      removes the file the backup marker's `savedAs` recorded as
      `{ kind: "folder" }`, read before the run, since the run's rotation clears
      the marker. Only a folder backup stamps that kind, so the marker, not a
      file's name, identifies a file this app wrote: a download saved into the
      folder by hand, or any other file the marker does not name, is never
      removed. The previous file is removed only where the marker's
      `folderName` equals the current folder's name; a marker without
      `folderName` removes nothing. A write that does not land removes
      nothing, so the previous backup stays. A marker that names no folder
      backup at the run's start -- cleared by an earlier rotation that wrote no
      folder backup (an attended run, or a scheduled run whose backup did not
      land), replaced by a download, or unreadable -- leaves every earlier
      backup in the folder for the operator to delete. A removal the folder
      refuses goes to the diagnostic log, and the new backup still counts.
  - **The command-line export marks nothing.** What it writes is the CLI's own
    `alcove.yaml` and `.alcove.key`. The import takes that pair back ([Importing
    the key file beside a configuration](#importing-the-key-file-beside-a-configuration)),
    so the files can restore the secret, and the export still stamps no marker: the
    marker attests a file nothing rewrites, and the key file is the command line's
    working copy, which every command-line run rewrites with the secret it rotated
    to, on a machine this browser cannot see. A marker stamped for it would read
    "backed up" about a copy the first run there replaces, and the backup surfaces
    that read the marker send the operator to the backup file, not to it. The pair
    import stamps no backup marker for the same reason. The export takes a plain
    read of the record by `id`, with no lock taken and the same note beside it
    while a run is in flight as the backup export, and leaves the
    marker -- present or absent -- exactly where it stood. The two exports are named apart where they are offered, so
    the operator chooses between "a file this browser restores from" and "the files
    the command line runs from" rather than between two downloads.
  - **Rotation clears the marker.** The persist-before-success rotation write clears
    the marker in the **same** transaction that advances the secret, so a rotation
    stales any prior export the instant it lands -- independent of how the run is
    later classified (a run that rotates and then fails in the data exchange has
    still rotated, and its marker is already gone). "Marker present" therefore means
    "an export containing the current secret was taken since the last rotation".

  The marker is a **plain timestamp**, honoring the derived-never-stored rule: it is
  no digest, fingerprint, or other secret-derived value, and there is no rotation
  epoch. `navigator.storage.persisted()` is never an input to the derivation, so a
  granted persist cannot suppress the actionable "backup needed" state (see
  [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)).
- **The import marker** (`importedAt`, an ISO 8601 UTC instant) records that this
  device installed the record from a backup artifact or from a command-line
  `alcove.yaml` and its `.alcove.key`, or completed one with them. It is the evidence the desync tiering reads to tell an
  **import/restore since the last successful run** apart from an unexplained
  handshake failure (Tier 1 versus
  Tier 2; see [Telling a desync from an
  attack](../notes/managed-exchange-design.md#telling-a-desync-from-an-attack)). A restored
  copy can hold a secret the partnership has rotated past, so a handshake
  failure while this marker stands is the benign import tier (recovery:
  re-invite), not the attack path. Over WebRTC such a copy derives peer ids its
  partner no longer listens at and never reaches a handshake, so on that channel
  alone the marker is also read beside a no-show: a `"missed"` `lastRun` stamped after `importedAt`,
  with no standing condition and no [rotation-in-flight
  marker](#the-rotation-in-flight-marker) before it, is the import tier, a
  possibly stale restored copy whose recovery is the newest copy or a
  re-invite. A `"missed"` entry stamped before the import, which the file
  itself brought in, is not read with it. "Since the last successful run" is enforced
  **structurally**, not by comparing timestamps, by two write-side rules that mirror
  the backup marker's:
  - **Import stamps it.** A fresh install stamps `importedAt` as of the import
    instant (from a backup, alongside the backup marker), in a separate
    best-effort write after the install, and a failure of that write leaves the
    installed record without it, so a stale-secret handshake failure on that
    record tiers as unexplained rather than as the import. A pair that completes
    a configuration-only record stamps it in the reconciliation's own
    transaction, so that record holds the evidence from the moment it lands. An
    import of a command-line
    `alcove.yaml` with its `.alcove.key` stamps it and no backup marker ([Importing
    the key file beside a configuration](#importing-the-key-file-beside-a-configuration)).
  - **Rotation clears it.** The persist-before-success rotation write clears the
    import marker in the **same** transaction that advances the secret. A rotation is
    driven by a completed handshake, which proves the two parties held the same
    secret, so a successful run **consumes** the evidence -- the marker's mere
    presence therefore means "restored and not yet successfully run since". This is
    what stops a stale import from shielding a later, genuinely-unexplained handshake
    failure (the secret-farming caveat: a benign reading is offered only when the
    record's own structured evidence still explains the failure).

  It too is a **plain timestamp**, no secret material and no rotation epoch.

- **The terms proposal** (`termsProposal`) is a partner's changed terms an
  unattended run refused, pending the operator's decision on this device rather
  than a term of the partnership: `proposedAt` (ISO 8601 UTC), `partnerTerms`
  (the partner's linkage terms as they crossed the wire, validated by `@alcove/linkage-terms`'s
  `LinkageTermsSchema`), and `delta` (core's `TermsDelta`, each part present
  where it differs). It holds the partner's column names, descriptions, and
  diagnostics raw, as the run received them, and the run surface escapes them
  where it shows them. It is written and removed as [A refused terms
  change](#a-refused-terms-change) states.

  Its members are strict like the entry's others, but it is validated on its
  own: a stored proposal that does not validate -- corrupted, or holding terms
  a later core no longer accepts -- is dropped on read and the entry loads
  without it, so it never takes the two markers above down with it. A write
  validates the proposal before storing it. A dropped proposal is the
  no-proposal state the surfaces show ([A refused terms
  change](#a-refused-terms-change)).

All three are **local siblings by design**. The marker's currency input, this
device's restore history, and this device's pending decision must not travel in
the export artifact: an imported copy is a fresh live owner, for which "the
source last backed up on X", "the source was imported on X", or "the source had
a change to decide on" is meaningless. And the record schema is not strict: a member it does not name
is dropped on read rather than rejected, and is gone at that build's next write.
Holding any of them on the record would therefore force a new `schemaVersion`,
so no older build drops it silently, or leak into the artifact. Keeping them siblings makes their non-inclusion **structural**: the
exporter reads
only the record. Removing a managed exchange removes the record and its sibling
state together (see [Removing a managed
exchange](../MANAGED_EXCHANGE.md#removing-a-managed-exchange)).

The sibling entry, unlike the record, is strict: a member its shape does not
name rejects the whole entry. An entry this build cannot parse -- a member its
shape does not name, a corrupted value, or a handed-off state an earlier
version wrote, which no current shape names -- rejects the strict reads. The
attended list read joins the sibling state and rejects wholesale on it, so the
operator meets the read-failed surface, and the exchange's own page does not
load. The recovery listing shows that record's label, side, and last run where
the record itself parses, noting that part of its saved state cannot be read,
and shows it as unreadable where it does not; either way it treats it as backed
up and offers the delete-by-key, which removes the record and its sibling entry
together. Its page cannot load, so its accounting of disclosures cannot be
exported first, and the delete confirm says the accounting is removed with it
unread rather than offering the export. A backup or pair import holding that
record's secret refuses as held, saying that part of its saved state cannot be
read so it cannot be opened, and that the way on is to remove it and import the
file again. No repair is offered. The wake skips that record alone ([Every
admitted schedule renders](MANAGED_EXCHANGE_SCHEDULE.md#every-admitted-schedule-renders)), and a rotation
deletes the entry unread rather than aborting on it.

A saved exchange an earlier pre-release build marked handed off, or whose run
history holds a hand-off run, does not read: the recovery listing shows it as
above, and discarding it and importing its files again restores it.

#### The local-state entry's format version

Every write stores the entry with `version`, the number 1
(`MANAGED_LOCAL_STATE_VERSION`,
`apps/web/src/psi/managed/managedLocalStateShape.ts`). The entry is
convenience state under the compatibility policy (see
[RELEASES.md](../RELEASES.md#compatibility-policy)): it has no migration step,
and a version this build does not read is discarded rather than refused.

- **No `version`.** An entry without the member is at version 1 and is read
  under its shape, so an entry written before the member existed, a handed-off
  state among them, is still refused as above.
- **Any other `version`.** The entry is discarded. Every read treats it as
  absent -- no backup marker, no import marker, no terms proposal -- and a
  warning in the browser's developer console names the exchange and the cause:
  a newer version of the app saved it, or this version of the app does not read
  its format version. It is never shown as unreadable, its record loads and
  runs, and the next write to it replaces it at version 1. A rotation deletes it
  as it deletes any entry.

Absent is a state each member already has. No backup marker reads "backup
needed"; no import marker tiers a handshake failure as unexplained rather than
as the import, as a failed import-marker write does; no proposal is the
no-proposal state, and the next unattended run that meets the change keeps it
again. A member whose absence would let a run go ahead that its presence stops
does not belong in this entry, since a build that does not read the entry's
version runs without it.

A discarded marker loses the saved folder location of the exchange's automatic
backup, so the next scheduled run's automatic folder backup writes a new file
and does not replace the earlier one. The earlier file, which holds the secret
as it stood when it was written, stays in the working folder until the operator
removes it. The folder-backup replace step above covers an unreadable marker.

### Reconciling a backup import

A backup artifact holds one exchange, so the guard on importing it is a lookup
against that exchange, not a condition on the rest of the store: the import is
offered beside every listing ([The configuration-only
record](#the-configuration-only-record)), and what else the store holds decides
nothing. The reconciliation runs in one transaction over the record and sibling
stores (`reconcileManagedBackupImport`, `managedExchangeStore.ts`), comparing
secrets in memory, and nothing is written on any outcome but a fresh install
or a replace ([Replacing a saved copy](#replacing-a-saved-copy)).

Stated limit: a fresh install is a second transaction, run after the
reconciliation has found no match. Two imports of the same artifact racing in
two tabs can therefore both find none and both install, leaving two live copies
of one secret, which split at the first rotation either makes exactly as the
live-copy refusal below describes.

**The outcomes**, each named to the operator:

- **Added as new.** No record holds the artifact's secret and no live copy is
  recognized: a fresh record installs with a new `id`.
- **Refused, a live copy is already here.** A stored record holds the
  artifact's secret: it is this exchange, and a second live copy of one secret splits from
  it at the first rotation either side makes. The refusal names that record and
  says to open it, or, where that record's sibling entry does not parse, to
  remove it and import the backup again.
- **Replaced.** The operator chose a stored record the rule below named: it
  takes the artifact in place ([Replacing a saved
  copy](#replacing-a-saved-copy)).

A copy recognized without a secret match (below) is asked about after the
refusal and before a fresh install.

**The reconciliation parses each stored record on its own.** An entry this
build cannot parse is **skipped** rather than failing the import: an invalid
record at rest must not block importing an artifact for a different exchange,
which is the way forward the read-failed recovery surface offers beside its
listing. A skipped entry is never a match, so an artifact holding its secret
installs fresh beside it, and the entry stays in the store, listed by that
surface's per-entry diagnostic read, until the operator discards it. The
reconciliation reads one sibling entry, the held record's, and only to word its
refusal, so one this build cannot parse decides no outcome here.

No refusal sends the operator to delete other exchanges: each names the one
record it is about and what to do with that record.

#### Recognizing a stored exchange without a secret match

A secret rotates at every run, so a file taken before a run -- a backup of a
live record, or the command line's files after a run there -- holds a secret
its own stored record does not, and the secret alone no longer finds it. The
rule that recognizes it, stated once here for every import that installs a
runnable record to call:

**Every stored record whose agreed terms and `side` equal the imported
record's is named, and the import installs nothing into or beside them until
the operator answers.** The agreed terms are the part of the linkage terms a
partner refuses an exchange over when its copy differs -- every field but this
party's own `identity` and the terms' `date` (`partnerBoundTerms`,
`@alcove/core`) -- compared in canonical form. A record with no `side` matches
nothing. The code: `findRecordsByTermsAndSide`
(`apps/web/src/psi/managed/managedLiveCopyMatch.ts`).

Which stored records each import asks about is what it can do with them:

- **The list's backup import asks about every stored record**, runnable or
  holding a configuration only, and offers to replace one ([Replacing a saved
  copy](#replacing-a-saved-copy)), keep them, or install beside them.
- **The command-line pair import asks about every stored record too**, and
  offers to complete a configuration-only one with the pair, replace one that
  runs here, install beside them, or cancel ([Importing the key file beside
  a configuration](#importing-the-key-file-beside-a-configuration)).

The answer naming one record is re-checked against the stored record inside
the transaction that writes it: one deleted since, or no longer of the
imported record's agreed terms and side, refuses, and nothing is written.

Equal terms and side is a heuristic: two separate exchanges with one partner
can share both. So the match is a question, never a refusal, and never a
write on its own. The operator is shown every matching record's name in one
question and chooses among the import's answers or cancels (nothing is
written). The matches are named together and acknowledged by one confirm: a
confirmed install names every record it goes beside, and only a match that
confirm did not name -- one added since the question -- is asked about again.

### Replacing a saved copy

**A stored record the operator chooses to replace takes the import in place,
keeping its entry.** A pair replaces a runnable record only, since it completes
a configuration-only one instead; a backup replaces either, and one holding a
configuration only runs here afterwards. The `id` is kept, so everything keyed
by it stays with
the exchange: the [accounting of disclosures](#the-accounting-of-disclosures),
the [parked results](#the-parked-results-of-a-scheduled-run), and the
[unfiled-record note](#a-run-whose-record-was-not-filed). The list holds one
entry for the exchange afterwards. The code:
`replaceManagedExchangeFromImport` (`managedExchangeStore.ts`) and
`applyManagedExchangeImportReplace` (`managedRecordImport.ts`).

The replaced record holds:

- **From the import**: the document, `side`, `sharedSecret`, `expires`, the
  max-age policy, the relay registrar and pending registration, and the
  rotation history, each absent where the import states none; from a backup
  also its schedule.
- **From the stored record**: the `id`, the label, and the working-folder
  grant, which the artifact never holds; from a pair import also the schedule,
  which a pair has no field for.
- **Merged**: `lastRun` is the later of the two by instant, the stored one on a
  tie, and the run list holds both records' entries newest first, an entry the
  two share once, at most `MAX_RECENT_RUNS`.
- **Across a channel change**: a pair on another channel than the stored
  record's keeps none of the stored `ownRelay` or `defaultRelayOn`, which the
  schema refuses beside `sftpRelayUrl`, nor its `defaultRelayRefusal`, which
  is about the default relay and so starts at the none form. The other fields the schema ties to
  one channel, `relayRegistrar` and `sftpRelayUrl`, come from the import
  alone, so the replaced record parses on either channel.
- **The standing condition**: the stored record's where one stands, else the
  import's. A replace is none of the [three acts that clear
  it](#the-standing-condition).
- **No rotation-in-flight marker**: a stored one belongs to the replaced
  secret's key exchange.

The sibling entry is rewritten in the same transaction: the [import
marker](#the-backup-and-import-markers-local-siblings-never-in-the-artifact)
is stamped as of the import, a backup marker as of the import where the import
is a backup (the file the operator holds is a backup of what is now stored)
and none where it is a pair, and the pending terms decision is kept.

**The replace takes the run lock and refuses rather than waits.** It takes the
exchange's single-writer lock with `ifAvailable` before it reads anything, as
a re-invite and a relay enrollment do, so while a run of the exchange holds
that lock in any context the replace refuses and nothing is written. Under
the lock, one strict-durability transaction over the record and sibling stores
reads the stored record, refuses where it is gone, no longer has the import's
agreed terms and side, or no longer holds the secret the reconciliation that
chose it read, and writes the record and its sibling entry. That
reconciliation is the one the resubmitted import runs once the operator has
answered, so the compare refuses a re-invite landing between that
reconciliation and the replace taking the lock.
Completing a configuration-only record takes no lock, since no run holds one.

**Which copy is the newer is the operator's call, and the question states
what the rotation histories show.** A copy whose `rotationHistory` holds the
verifier of the other's secret retired that secret, so it is the newer: the
saved copy's holding the import's means the import is older, and the import's
holding the saved copy's means it is newer. Where neither holds the other's,
or both do, nothing orders them ([No anti-rollback](#export-artifact); the
reasoning is in the [design
note](../notes/managed-exchange-design.md#exportimport-is-migration-not-sync)).
The question offers replace, keep, and install beside either way: it states
the order for each saved copy the histories order, and otherwise states when
each answer fits. The order is read from a second read of each saved copy
after the reconciliation, outside its transaction, and adds to the question
only; the replace the operator chooses re-checks the record it writes, as
below. The code: `orderManagedStoredCopies` (`managedCopyOrder.ts`).
Replacing a copy with an older import leaves it holding a secret the partner
has rotated past: its next run fails to connect, as any stale copy does, and
the remedy is the newer import or a re-invite.

After a replace, the stored record holds the import's secret, so importing the
same file again is refused as held and writes nothing.

Stated limit: the replace transaction does not look for another record holding
the imported secret. The reconciliation that asked found none, and one
installed since, in another tab, is the race the fresh install's own limit
states ([Reconciling a backup import](#reconciling-a-backup-import)).

Stated limit: a re-invite landing while the replace question is on screen is
not refused. The secret the replace compares with is the one the reconciliation
on the resubmitted import reads, after the operator answered, not the one the
question was asked over, so the replace writes over the re-invite's secret.
The same holds for a run's rotation in that window, and the question's
statement of which copy is newer is read when the question is shown, so it can
name a copy newer that a rotation has since moved past.

Stated limit: the replaced record takes the import's document and signing identity whole, so on an exchange that signs, a replace clears the partner pin or puts the import's pin in its place, and a pair import leaves the exchange signing with the identity chosen at the import, or signing nothing where the configuration signs nothing. The next run of an exchange left with no pin adopts the certificate the partner presents, as a first run does.

## The accounting of disclosures

A managed exchange's **accounting of disclosures** is a second local sibling, in
its own origin-local store keyed by the record `id`: the
[self-attested exchange records](EXCHANGE_RECORD.md) this exchange's runs have
produced, accumulated in run order. It is what an operator populates a HIPAA
accounting of disclosures or a FERPA disclosure record from (see
[COMPLIANCE.md](../COMPLIANCE.md#hipaa-considerations)).

**An entry is a run's exchange record, verbatim.** Not a summary of one, and not
a second format beside it. Every fact the accounting states is a field of that
record: the partner, the governing agreement and the purpose of the disclosure
under it, the categories disclosed each way, the records this party exposed, the
result size where the record format's entitlement gate recorded one, and the
instant. What a surface renders is therefore a reading of the artifact, and a
fact the record does not hold is reported as not recorded rather than inferred
from elsewhere.

**Why it cannot be a record field.** The managed record's `lastRun` and
`recentRuns` are timestamps and closed enums by design, `recentRuns` bounded
to the last ten runs, so they can hold no disclosure and no complete history;
and an exchange record holds free text a partner authored, which that field set
excludes. The accounting is
therefore its own store, which also keeps it out of the export artifact
structurally, exactly as the four local siblings above are kept out.

**Shape.** One object per exchange: a `version`
(`alcove-disclosure-accounting/v3`, its own literal) and `entries`, the exchange
records oldest first. A stored value that fails validation -- a version no step
leads from, a failed migration, an unknown key, or an entry that is not a valid
exchange record -- rejects the whole read rather than loading the entries that
parsed: a partially-loaded accounting would still render, as a shorter and
quietly false account of what was disclosed, so the failure is reported as a
failure.

**Versions.** The accounting is audit state, migrated on read as the record is
(see [Versioning](#versioning-a-stored-record-is-migrated-on-read)): the
envelope through `DISCLOSURE_ACCOUNTING_MIGRATIONS`, and each entry through the
exchange record's own migrations. An envelope step moves the envelope and never
an entry. The next append writes the envelope at the current version and the
stored entries exactly as they sit at rest, never their migrated reading, so a
past exchange record is never rewritten (see
[EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#record-fields)). A failed migration of
the envelope or of an entry leaves the accounting unreadable, and that state
shows the refusal. The envelope's table has one step, from
`alcove-disclosure-accounting/v2`, which moves the version alone (see [What an
exchange-record version bump does to a stored
accounting](#what-an-exchange-record-version-bump-does-to-a-stored-accounting));
the exchange record's table has none.

**When an entry is written.** A run appends its record once that record is owed
-- from the moment this party's payload crosses (see
[EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#when-a-record-is-owed)) -- inside a single
strict-durability transaction. A run that finishes appends before it reports its
outputs. A run that stops after that point appends before its failure propagates,
so an operator cancelling a run, and a transport drop cutting one, both leave the
disclosure accounted for; the scope is that region, not how the run ended. A run
that stops before it discloses appends nothing, and owes nothing. This is where
an **unattended** run's disclosure record lands: the per-run record is otherwise
offered only as a download at run completion, which requires an operator present,
so a scheduled run would otherwise leave no record of a disclosure it made. The
append is idempotent on the record's own binding nonce (per-exchange,
CSPRNG-generated, locally generated, so it identifies a run within this holder's
own log; see [EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#record-fields)), so a
retried write cannot inflate the count of disclosures the accounting reports. The
record is held to the exchange-record format on the way in, by the same validation
the read applies, and what is written is the parsed result: what is at rest is
structurally what the reader admits, so no field beyond the format can sit in the
store unseen, and a record the reader would reject is never written. A failed
append does not fail the run -- the disclosure has already happened and the
exchange's results stand -- and is reported as a notice instead. A failed append
on a run that STOPPED raises a notice of its own, beside the run's failure rather
than in place of it: the run still reports the failure it had, and the notice
states that the accounting is missing a disclosure that happened. It offers no
record download, unlike the completed run's, because a stopped run has no results
surface to offer one from. Both go to the diagnostic log as well, and both leave
a note of the run for the next visit (see [A run whose record was not
filed](#a-run-whose-record-was-not-filed)), which is what reaches an operator who
was not there for the notice.

**When no record could be built.** An owed record can still fail to build: the
build is a secondary artifact, so its failure leaves the run's result untouched
and reports that no record could be produced (see
[EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#when-a-record-is-owed)). That leaves a
disclosure that happened with nothing to append. A run that stopped in that state
raises a notice of its own, on the terms the failed append takes: beside the run's
failure rather than in place of it, with no record download to offer, and in the
diagnostic log as well. The notice states the consequence -- this run has no entry
in the accounting -- because the cause is written where the build failed, on the
operator log an unattended run discards. A run that FINISHED in that state raises
the matching notice, before its outputs are built. It names no download either --
the build produced no record file to offer -- and that ordering is what keeps it
independent of the completion surface, which a run whose outputs also fail to
build never reaches. Both runs leave a note holding no record, since nothing was
built to retain and no later filing can add the entry.

**What a stopped run's entry states.** The entry is the record, so what it states
is the record's fields and nothing beside them: the columns this party consented
to disclose and sent, the run's own instant, the records it exposed, and its
[`outcome`](EXCHANGE_RECORD.md#when-a-record-is-owed) -- which is what marks it as
a run that disclosed and then stopped rather than one that finished. A surface
reading the accounting **MUST** mark such an entry where it lists entries, not
only where it expands one, and **MUST NOT** present it as a completed disclosure:
what a record attests is this party's own act of disclosure and never the
partner's receipt of it, so an accounting drawn from the list must not take an
unconfirmed send for a delivered one. Whether the partner's payload came back is a
fact of the live run rather than of the frozen record (see
[EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#when-a-record-is-owed)), so no entry
states it as a field; but a terminated entry's received-columns fact lists what
had arrived, which for a non-empty list shows the partner's payload came back,
and an empty list is ambiguous -- nothing arrived, or the run stopped first.

**What it holds at rest, and retention.** The entries are the records' own
cleartext content: names, categories, references, and aggregate counts, never a
payload value, a linkage-field value, or a matched identifier. The `resultSize`
an entry holds is the intersection **cardinality** under the record format's
entitlement gate, not the intersection, so the managed record's no-match-result
rule is untouched -- but the accounting does add a growing, per-run set of
partner and agreement metadata to what a reader of the store learns (see
[Metadata at
rest](../SECURITY_DESIGN.md#metadata-at-rest-presence-and-shape)). It is bounded
only by the exchange's own run history: nothing prunes it, since a silently
dropped entry would falsify the account. Removing the managed exchange erases
its accounting, and the note of any run it could not file, in the same one-step
removal, so an operator who must keep it exports it first.

### What an exchange-record version bump does to a stored accounting

An entry is an exchange record, and the record format's version literal moves
with its field set. A reader migrates an entry at an earlier version where a
step leads from it, and the accounting then reads as one (see
[EXCHANGE_RECORD.md](EXCHANGE_RECORD.md)). A bump of `EXCHANGE_RECORD_VERSION`
with no step from the version before it, or a step that fails on an entry, leaves
the entries of an accounting at rest unreadable: a **failed migration**, which
with damage is all the recovery below serves. Two consequences follow, and the second is the
one that compounds:

- **The read refuses the whole value**, per the Shape rule above, so the
  accounting renders as unreadable rather than as an empty or shortened one.
- **The append refuses it too.** A run files its entry by reading the current
  accounting, appending, and writing back within one transaction, so the read
  failure is a write failure: the exchange goes on running and disclosing, and
  files nothing. A scheduled run's failed append raises the same notice any
  failed append raises, on a completion surface an unattended run does not open.

**The stored form survives the failed migration.** The accounting's own
`version` is a separate literal from the entries', and the envelope is validated
without looking inside an entry, so an entry's failed migration leaves the
envelope readable and the stored entries returned verbatim. Only the per-entry
validation refuses. An envelope whose own migration fails has no stored form to
return, the corruption case below. This is what recovery
rests on, and it is pinned by a test driving both parses against a moved version
rather than asserted here.

**The unreadable state is a value in hand, not a failure to read.** One read
obtains the stored value in a single round trip and classifies it. A store that
does not open and a read transaction that does not complete are both
*store-unavailable*, which offers neither arm below. A store fails to open under
private mode with storage blocked, on an engine without IndexedDB, or where a
version-change open is transiently held off by another tab's older connection.
Only a value that was obtained and then refused by
the parses is *unreadable*. The split is the one the saved-exchanges list
already makes between a failed open and a failed read after one, and it is
critical twice over. The blocked-open condition is transient and self-healing,
so routing it to the reset would offer to destroy records over a condition that
clears when the other tab yields. And reading once means the validating parse
and the envelope-only parse see the same bytes, so the two readings of an
accounting cannot disagree.

**A refused value is then split by which side is behind.** A bump strands entries
only in one direction, and the refused entries' own `version` literals -- held
in the same raw value the envelope parse returned -- say which one this is. Where
an entry names a later record format than the reading build admits, the entries
are not stranded: a build that reads them exists, and this page is running older
code than it. That is reachable in the deployed app, not hypothetical: the service
worker does not swap code under a running page (see
[../MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md)), so a tab left open across a
deployment reads what the newer build filed. It classifies as *stale-page*, whose
remedy is a reload; offering the reset there would destroy records the current
build reads. Only entries the reading build is ahead of are the *unreadable* state
the recovery below belongs to. A literal that cannot be ordered against this
build's -- another family, no ordinal, or an ordinal written with a leading
zero -- is not later, so a value nothing can
be concluded about keeps the reading that offers a way out. The append refuses in
both directions alike, since it re-reads through the same validating parse: a run
from a stale page discloses and files nothing, which is why that state's copy
states the consequence and not only the remedy.

The direction split reads the envelope's own `version` first: a later literal
of the accounting's family is *stale-page*, whatever its entries hold. With no
envelope this build admits, there is no stored form to export, so that state
offers only the reload. Past the envelope's `version`, the entry literals that
decide the split are read by the envelope-only parse, so a later build that
reshapes the envelope under the same `version` -- an added envelope key, which
the strict envelope schema refuses -- classifies here as *unreadable*, reset
offered, even when its entries are newer than this build. Nothing pins the
envelope's shape across builds (the recovery check pins the entry version
literal alone), so an envelope change is a compatibility decision that change
must itself state: bump the accounting `version`, which routes the new envelope
through this direction split, or accept that pages of this build offer the
reset over the value it writes.

**An accounting filed before the exchange-record reset.** Release 0.9.0-beta.1,
the first prerelease of 0.9.0, reset the exchange-record format to
`alcove-exchange-record/v1`. An entry a hosted build before that prerelease filed
names `v2` through `v12`, ordinals a later build reuses for other formats, so an
entry's ordinal alone cannot tell an earlier build's entry from a later build's.
The accounting's own `version` moved to `alcove-disclosure-accounting/v3` in the
same prerelease, so every such entry sits
in an envelope at `v2` or earlier, and no later build writes one there.

- An envelope before `v3` is *unreadable*, whatever its entries name, and never
  *stale-page*: its entries were filed by an earlier release, and no build reads
  them.
- The envelope step from `v2` moves the version alone, so the envelope-only parse
  still returns the stored entries and the export arm has them to hand over. An
  envelope holding no entry reads as an empty accounting.
- The surface states that the records are from an earlier version of Alcove that
  this version cannot read, and offers the export, then the reset.
- An envelope at `v3` or later keeps the direction split above.

**The recovery offered is export then reset**, in that order, from the unreadable
state -- a failed migration, a damaged value, or an accounting filed before the
exchange-record reset, never an accounting a migration reads -- and it never
removes the exchange:

| Arm | What it does | What it does not do |
| --- | --- | --- |
| Stored-form export | Writes the envelope and its entries out as JSON, verbatim | Does not restore appendability, and asserts nothing about the entries |
| Accounting-scoped reset | Deletes the accounting value alone, so the next run starts a fresh accounting and the exchange can file again | Does not retain the entries; they are destroyed |

Neither alone covers the failure, which is why the surface orders them: the
export is the only thing that retains the record, and the reset is the only thing
that restores appendability. The reset is confirmed explicitly, names what is
destroyed and what is kept, and is never a read's side effect. When the stored
value is damaged past its envelope -- corruption, or an envelope whose own
migration failed -- there is nothing to export and the surface says so rather than offering a
download it cannot honor. The export arm alone is offered from the stale-page
state as well, where its envelope is one this build admits: handing back stored
bytes asserts nothing in either direction,
where the reset belongs to the direction that has records stranded.

Two shapes are not offered. **Rewriting** an entry at the version a migration
reads it at would alter a self-attested artifact after the fact, so a migrated
entry is read in memory and written back as stored, and an entry no step can
move stays unreadable. A
**read-only legacy view** would render an earlier record's absent fields through
the current version's meaning of their absence -- the quietly false account the
whole-read rejection above exists to prevent. The export hands over stored bytes
and makes no claim about them; an extracted entry is an archival artifact, and a
build that does not recognize its version will not re-check it.

A bump is held to re-taking this decision by
`npm run check:exchange-record-version`,
which pins the record version literal and fails the move rather than letting it
ship past the obligation.

### A run whose record was not filed

A run that disclosed and did not file its entry -- the append refused it, or no
record could be built for it -- leaves a **note** in the same disclosure store,
under a key of its own: the array key of the record `id` and the fixed part
`unfiled`, beside the accounting that same id keys on its own. An array key
equals no string key, so a note collides with no exchange's accounting whatever
the id holds.

**Why it is neither a row nor a record field.** An accounting entry is a
self-attested exchange record that was filed; a placeholder row for a run that
was never filed would put a non-attested row into a log whose rows are attested
artifacts, and every count drawn from the log would have to be qualified by
which rows are real. The managed record cannot hold it either, for the reason it
holds no accounting: `lastRun` and `recentRuns` are timestamps and closed enums
with no free-text field, and they keep only the last ten runs.

**Shape.** One object per exchange: a `version`
(`alcove-unfiled-disclosure/v3`, its own literal) and
`entries`, oldest first. An entry holds `at`, the ISO 8601 instant the shortfall
was noted, which falls inside the run it stands for; and, where the run built a
record the reader admits, `record`, that run's exchange record retained verbatim.
An entry with no `record` is a run whose record could not be built, and nothing
can file it later.

**Versions.** The note is audit state: it stands for runs the accounting is
short, so it is migrated on read like the accounting rather than discarded
(`UNFILED_DISCLOSURE_MIGRATIONS`), and written at the current version by its
next write -- a further note, or a filing that leaves runs noted -- never by a
read. A step moves the note and never a retained record, which a filing appends
to the accounting as retained. A note whose migration fails is a note this build
cannot read, below, and that state shows the refusal. A note at a later version
than this build's is a stale page instead, whose surface states the reload. The
table has one step, from `alcove-unfiled-disclosure/v2`, which moves the version
alone: a note at `v2` was written before the exchange-record reset at release
0.9.0-beta.1, so each record it retained is one this build refuses, and the note reads
as runs whose records cannot be filed.

A later run that leaves a note merges into a note an earlier build wrote at `alcove-unfiled-disclosure/v2` and writes it back at v3, with that note's pre-reset records inside, so a v3 note can hold records from before the reset. A later exchange-record version bump that reuses the record-format ordinal of one of those pre-reset records reads such a record against its own schema.

**When an entry is written.** Whenever a run that disclosed does not file --
either arm above -- and on the same terms the append itself takes: best-effort,
never the run's outcome, and beside the notice the run raises rather than in
place of it. One entry per run: a repeated write is matched on the retained
record's own binding nonce, or for an entry with no record on its instant, so the
number of entries is the number of runs the accounting is short. The record is
held to the exchange-record format on the way in and the parsed result is what is
retained, so a record the reader would refuse is never retained -- an entry with
nothing filable is written instead, which is what that state is. A note already
stored that this build cannot read refuses the write rather than being replaced:
those bytes are the only thing standing for the runs they name, so the new run's
fact takes the fallback below instead.

**What it holds at rest, and retention.** A retained record is one exchange
record's own cleartext content -- the same names, categories, references, and
aggregate counts an accounting entry holds, and never a payload value, a
linkage-field value, or a matched identifier. An entry is deleted when its record
is filed into the accounting, and the whole note is deleted with the exchange, in
the same one-step delete. Nothing else prunes it: a dropped entry would retract a
true statement that a disclosure has no entry.

**Reading it.** The fact that a run went unfiled outlives any record format, so
the envelope parse looks inside no retained record. The reading then validates
each retained record on its own and treats one this build refuses as an entry
with nothing filable, the same thing an entry with no record means for filing:
the append would refuse it too. The two are marked apart because what the browser
holds differs -- the refused record is still at rest -- and a surface states them
apart for that reason. The stored bytes are untouched by that reading -- only a
write prunes an entry -- so a build that admits them again finds them.

**Filing what a note retained.** The note's records are appended to the
accounting in ONE transaction over both keys, so an entry cannot be dropped from
the note without landing in the accounting. The append is the accounting's own
and is idempotent on the record's binding nonce, so filing a run the accounting
already holds adds no second entry. An entry with no usable record stays noted.
An accounting this build refuses refuses the filing too, exactly as it refuses a
run's own append, so the note stands until that accounting is recovered by the
export-then-reset path above.

**What a surface reading it must state.** A surface showing the accounting while
an entry stands **MUST NOT** present it as a complete account of what the
exchange disclosed, and **MUST** state the number of runs it is short where it
states the number of entries it holds. A run whose record cannot be filed **MUST**
be stated as unrecoverable rather than offered a control that would not file it,
and **MUST NOT** be stated as a run no record is kept for where its record is
still at rest and only this build's refusal makes it unfilable.

**When the note cannot be written.** Storage full, a database that will not
open, or a note already stored that this build cannot read leaves the note
unwritable at exactly the moment it is owed. The fact then falls back to
origin-local `localStorage` under `alcove-unfiled-disclosure`: a version literal
and a bounded list of exchange ids, holding no instant and no record, so it can
be written where a record-sized write was refused. The flag is cleared where its
own alert has rendered -- not on a visit that shows nothing for the exchange,
which would destroy the fact unseen -- and where the exchange is deleted or every
exchange is cleared, so no id of an exchange the browser no longer holds is kept.
A run named only by that flag can never be filed: that is the limit of what is
recoverable, and the surface states it rather than offering a remedy.

That fallback has a floor of its own. The value names at most **20** exchanges
and is bounded to **4096** UTF-16 code units, and a flag past either bound, or one
`localStorage` refuses outright, is not stored: the fact then lands nowhere in
this browser, and the run reports it to the diagnostic log, which is the only
place left to state it. A browser out of storage is exactly the condition both
bounds hold the value small for, and a flag is refused rather than displacing one
already stored, since an earlier exchange's unrecorded run is no less true than a
later one's.

**Where a write is exclusive, and two cases nothing reaches.** Every write of the
fallback value -- a flag, one exchange's clear, and the clear of all of them --
holds one origin-wide Web Locks name across its read of the value and its write
back, so a second context cannot write between the two and have what it wrote
dropped. Where the context reaches no lock manager at all the write runs
unlocked, and a flag another context wrote in that window is lost. Two further
cases the code admits and nothing reaches today:

- A fallback value stored under another version is read as absent and
  **overwritten** by the next flag write, where a note this build cannot read
  instead fails the write and leaves those bytes untouched. The two differ
  because the note holds the runs themselves and the fallback holds ids alone.
  Version 1 is the only version of the value that has been written, so there is
  no other-version value to lose.
- Filing prunes note entries by the binding nonces it appended rather than by the
  entries it took them from, so two entries sharing one nonce would both go for
  one append. The merge that writes an entry refuses one whose nonce a stored
  entry already holds, so no write the app makes produces that pair.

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
filed to [the accounting of disclosures](#the-accounting-of-disclosures), and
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
`consecutiveMisses`, the standing condition, and the backup marker. No status of
its own is persisted: whether a state has already been announced is held **only**
in the running app runtime, so a relaunched runtime can raise a standing state's
notification once more and no stored field can disagree with the bookkeeping the
next visit reads.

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
- [KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation) - the rendezvous-peer-id derivation construction
- [EXCHANGE_RECORD.md](EXCHANGE_RECORD.md) - the self-attested per-run disclosure record (a distinct artifact; the managed record is not a disclosure log, and the accounting of disclosures above accumulates these records rather than defining a log of its own)
</content>
