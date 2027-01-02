---
title: "Managed Exchange Custody"
---

# Managed exchange custody

This document specifies the **custody of a managed exchange's shared secret** and the exports that take the exchange out of the browser: the single-owner invariant and the lock and compares that hold it, the persist-before-success ordering, the rotation-in-flight marker, the pending relay registration, the export artifact's contents, format and rollback caveats, the backup and import markers stored beside the record, and how an import is reconciled with the exchanges already stored or replaces one of them.
It does not cover the rest of the record's fields, its versioning, or the import of a command-line configuration and key file (see [MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md)), what a run stores in the record (see [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md)), the accounting of disclosures (see [MANAGED_DISCLOSURE_ACCOUNTING.md](MANAGED_DISCLOSURE_ACCOUNTING.md)), the run schedule or the command-line export's scheduled lines (see [MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md)), the shared-secret rotation construction (see [SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md)), the browser at-rest threat model (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)), or the design rationale (see [managed-exchange-design.md](../notes/managed-exchange-design.md)).
Intended readers are security auditors and implementors.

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
lock, a run reads the record again and runs that copy -- its secret, side, and
terms -- rather than one its surface or its scheduled window
read earlier, so each run, attended or scheduled, authenticates with and rotates
the secret stored when it takes the lock. The max-age policy is not fixed there:
the new secret's `expires` comes from the `tokenMaxAgeDays` the record holds
when that secret is stored ([Persist-before-success
ordering](#persist-before-success-ordering)).

A run, attended or scheduled, a [re-invite](MANAGED_EXCHANGE_RUNS.md#a-re-invite-while-a-run-is-in-flight), a
partner's invitation [taken in place](MANAGED_EXCHANGE_RECORD.md#a-record-that-runs-over-sftp), a
relay enrollment and stopping registration ([The pending relay
registration](#the-pending-relay-registration)), an import's [replace of
the stored record](#replacing-a-saved-copy), and the [removal of a run that may
have sent](MANAGED_DISCLOSURE_ACCOUNTING.md#a-run-whose-record-was-not-filed) take that
lock. Each but the run requests it with `ifAvailable`, so each is refused while a
run of the exchange holds it in any context; the re-invite, take or enrollment that follows a
[stop](#stopping-a-waiting-run) queues instead. The run's rotation, the
re-invite and the take are the writes that replace a runnable record's
secret, so none lands inside a run's locked section. Both
exports and the terms writes -- a terms update made or applied, a kept
proposal applied or declined, and the columns this party sends or matches on --
take no lock
and stay offered while an exchange is in flight.

**Which writes compare the secret.** A write compares, inside its own
transaction, the stored secret with the one it was made under, and writes
nothing where it changed, when a write replacing the secret can land between
its read and its write. Accept, of a terms update or of a kept proposal,
reads the record with no lock taken, so it compares and refuses. A run's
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
update made writes nothing, and the choice of columns sent holds no secret, so
neither compares. A change to what this party matches on compares both the
secret and the terms, columns, and cleaning it was made to
([Changing what an exchange matches
on](MANAGED_EXCHANGE_RUNS.md#changing-what-an-exchange-matches-on)). A run's own
terms writes, its `payload.receive` fill and an attended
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
[accounting of disclosures](MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures) like any other run
that disclosed, and so does a run a mid-exchange transport drop cuts in the same
window: the scope is the record-owed region, not how the run ended (see
**When an entry is written** under [the accounting of
disclosures](MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures)). One cut before that point files
nothing, and owes nothing -- no payload frame had reached the transport. Either way the record's own `lastRun` stamps the run `"failed"`, with
`failureKind` `"cancelled"` or `"transport"`, which does not itself say which
side of the send the run stopped on; the accounting does. And a cancel
does not mean nothing further leaves the device. Over WebRTC it does not discard
what the transport already holds buffered: the teardown's close flushes rather
than drops. Over SFTP a message still waiting for the partner is not sent, and
one whose write had begun can still land
([CHANNEL_SECURITY.md](CHANNEL_SECURITY.md#authenticated-abort-marker)).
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
waiting run and enroll"). **Stop this run**, which the exchange's page offers for
a run the operator started, in place of **Run exchange**, and not for a
scheduled one, and the removal of the
exchange in the run's own window, make the same stop with no operation to
follow. The run decides whether the stop lands, not the page. The page reads
where the run stands at an interval, so for a moment after the key exchange
starts it can still say that the run waits, and a **Stop this run** made then is
recorded as `"cancelled"` although none of this party's data was sent. Each run
has its own stop, and is listed in its window's runs from taking the lock to releasing
it (`apps/web/src/psi/managed/managedWindowRuns.ts`).
Inside the lock, immediately before its key exchange starts, where a responder
run writes the [rotation-in-flight marker](#the-rotation-in-flight-marker),
the run checks for a stop, whatever its role: one asked
before that check ends the run with nothing rotated and nothing recorded, and
one asked after it is refused, the page then stating that the run is
exchanging data with the partner. There, **Stop this run** cancels a run the
operator started instead: its connection closes, which ends the partner's run
too, and it records a `"cancelled"` failure, except where the person's answer to
a terms question is what refuses the run ([A refused terms
change](MANAGED_EXCHANGE_RUNS.md#a-refused-terms-change)). No control stops a scheduled run
past that check. A removal leaves either kind to go on, unless its confirmation
last said that it stops the run, which was then still waiting: it cuts that run
as **Stop this run** does (`cutManagedWindowRun`), unless it is a run the
operator started whose exchange with the partner is over. A scheduled run is cut
until it releases the lock. A stop asked after
the channel opened but before the check still lands, and the partner sees no
key exchange. A run whose checks before the handshake fail on their own -- the
stored copy, its expiry, or the input -- ends on that failure whether or not a
stop was asked meanwhile, and records and reports it as a run no stop was asked
of does; the operation still follows once the lock is free.

After the stop the operation requests the lock queued rather than with
`ifAvailable`. Web Locks grants an exclusive lock to queued requests in the
order they were made, so the operation takes the lock as the stopped run
releases it. A stopped scheduled attempt ends that attempt, not its window,
and counts no miss; the window waits for a queued turn of the lock, asked
only once the stopped attempt has unwound, so its next attempt follows the
operation, reads the record afresh, and runs on the secret the re-invite
stored. A stopped attended run records nothing. The [suspected-compromise
answer](MANAGED_EXCHANGE_RUNS.md#the-suspected-compromise-answer) makes the
same stop with no operation to queue. No signal crosses windows: a
run another window or tab, or the installed app, holds is only described.

**A run its page did not start is stated at the top of the page**, scheduled or
in another window, and **Run exchange** is off until it ends. For a scheduled run
that waits in this window, the page gives turning off the schedule as the way to
stop it, since a stop of one attempt would have the window start the next. Where
this window holds the lock for a re-invite or an enrollment, the page states no
run.

**A removal from another window ends a run at its key exchange.** Immediately
before the check for a stop, each run, whatever its role and attended or not,
reads whether its exchange is still stored, and ends where it is not
(`beginKeyExchange`, `apps/web/src/psi/managed/managedExchangeRun.ts`). The
partner's channel has opened by then, and no message of the key exchange is sent
on it. A removal another window commits after that read does not stop the run.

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
   worked out inside the write's transaction from the `tokenMaxAgeDays` of the
   record read there, and cleared when no policy is set) is written, with the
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
  An acceptor's take of its partner's invitation on such a record does the same ([A webrtc record taking its partner's invitation](MANAGED_EXCHANGE_RECORD.md#a-webrtc-record-taking-its-partners-invitation)).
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
- **The exchange's own relays.** The command-line export writes `ownRelay`'s
  TURN urls as `connection.turn` entries, a url each, whose credential each run
  mints from the shared secret, its STUN urls as `connection.stun`, and its
  WebSocket relay url as `connection.websocket_relay`, whether or not a
  registrar is enrolled. It writes no credential. A TURN or STUN url a
  credential may be written in refuses the export, naming its Connection
  settings field and not the url, as it refuses a backup.
- **This build's default relay is left out** (`defaultRelayUrlsLeftOut`,
  `apps/web/src/psi/managed/managedDefaultRelayExport.ts`), even where `ownRelay`
  names it and whether or not a run here uses it. A run here enrolls at its registrar; a command-line run enrolls only where
  the invitation names the url and a registrar, or the record's
  `relayRegistrar` is the default relay's (`registrarUrl`) and `ownRelay` names
  the url, and the export keeps an own url in those two cases. The export
  panel states when a run here uses the default relay and a command-line run
  does not. Stated limit: a STUN url
  `ownRelay` names is written whatever host it names.
- **The command-line export** writes the registrar as
  `connection.relay_registrar`, and the marker as the key file's
  `relayRegistrationPendingSince`, which the command line's next run retries
  before it dials, a renewal signed under the current key
  ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#the-pending-relay-registration)). The
  command line registers only for a relay its own `turn` entries name with a
  credential minted from the shared secret, and refuses a `relay_registrar`
  without one. With a registrar and no
  own TURN url to write, this build's default relay left out, the export is
  refused, naming the two ways past it: add the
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
  `relayRegistrar`, and, with or without one, the urls of `connection.turn`,
  `connection.stun` and `connection.websocket_relay` into the record's
  `ownRelay`, which the export writes back. The notice of a landed pair lists
  every address `ownRelay` then holds; the address of the file's
  `relay_registrar`, as the server the exchange registers its relay key at; as
  coming from the partner's invitation, every address of the file's
  `invitation_relay`, its `registrar` included; and which of the TURN and
  WebSocket relay addresses the record's allowed relays leave out of its runs.
  Each is escaped, and none is cut (`relayUrlForDisplay`), so the end of its
  host is shown. The key file's marker becomes
  `relayRegistrationPendingSince`, and a fresh install keeps all three.
- **Relay settings an import refuses** (`refuseRelaySettings`,
  `apps/web/src/psi/managed/managedCommandLineImport.ts`), with or without the
  key file: more than one provider entry, which refuses only a file imported
  with its key file, more TURN or STUN urls than `ownRelay` holds, and a url that a
  credential may be written in or a Connection settings save refuses. The `turn`
  and `stun` urls of the file's `invitation_relay` are held to the same url
  checks, and to the count an invitation takes (`MAX_RELAY_LOCATOR_URLS`). The
  refusal names each setting, and for a refused url the place of its entry in
  the file's list, never the url's text.
- **Relay settings an import leaves out** (`relaySettingsUsedHere`, the same
  file), importing the rest: each `turn` entry stating a `username` or
  `credential`, since a run here makes a relay's sign-in from the shared
  secret, and, from an `alcove.yaml` chosen alone, `relay_registrar` and each
  provider entry, since a configuration-only record registers nothing and holds
  neither. The import's notice names each by its setting and, for a `turn`
  entry, its place in the file's list, and says what it was, never its url, key
  id, username, credential, or token; none of those is stored. The refusals above
  do not judge the url of an entry left out, and the entry still counts in the
  places they name.
- **An `alcove.yaml` chosen alone** keeps `turn`, `stun` and `websocket_relay` in
  its document, since a configuration-only record holds no `ownRelay`. Its page
  lists them and its export writes them back. Completing it with its key file
  takes them from the file into `ownRelay`.
- **A provider TURN key.** The command-line export writes the provider key
  `ownRelay` names as the first `turn` entry, `provider` and `key_id` with
  `api_token` as `@./<provider>-api-token.txt`, a file it does not write: the
  browser's token never leaves it, and the export panel names the file to
  save the token in. The pair import reads one
  `turn` entry naming a provider into `ownRelay`'s `provider`, its `key_id`
  and never its `api_token`, with or without a registrar, refuses a
  pair whose configuration names two, and writes no token, so the imported exchange's
  first run fails naming the setting where the token is entered
  ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#provider-minted-credentials)).
  A provider entry the command line would not mint from, one after a `turn`
  url the allowed relays keep or one whose host they leave out
  (`providerTurnEntryToMint`), is dropped, its key id is not imported, and the
  import notice says so. This is judged without the entries the import leaves
  out, so a provider entry after only those is imported.

## Export artifact

The managed record can be exported to a file for device migration and
eviction recovery (see [the durability
backbone](../MANAGED_EXCHANGE.md#the-durability-backbone-exportimport)).
The artifact's shape and custody model:

- **Contents.** The [persisted record fields](MANAGED_EXCHANGE_RECORD.md#persisted-across-runs) -- the exchange-file document
plus `sharedSecret`, `expires`, the schedule, and the local bookkeeping, the
browser analog of handing over `alcove.yaml` and `.alcove.key` together --
**minus the working-folder handle**, and the exchange's accounting of
disclosures ([The accounting in the artifact](#the-accounting-in-the-artifact)). A `FileSystemDirectoryHandle` is a device-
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
tag, three parts that keep the two CLI halves separable from the browser-only
fields, and an optional `disclosureAccounting`. The tag is its own literal --
`alcove-managed-exchange-backup/v8`, the one this build writes -- distinct from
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
build shows. The artifact holds nothing the exchange signs in to its SFTP server with, and a
restored exchange asks for it.
The [standing
condition](MANAGED_EXCHANGE_RUNS.md#the-standing-condition) travels,
because an export that dropped it would be a fourth way to clear
one, and only the operator's acknowledgement, a re-invite, and a delete may. The
artifact's field is optional and omitted where none stands, so an import holding
none installs a record whose condition is the `"none"` form. An artifact whose
condition holds a `response`, written by an earlier build for an exchange on
hold, imports with its schedule off, on the same rule as [a stored
record](MANAGED_EXCHANGE_RUNS.md#a-record-an-earlier-build-put-on-hold). The artifact's own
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
  This build's condition schema is strict, so a member it does not know, other
  than an earlier build's `response` in its own shape, is refused rather than
  dropped from the record an import would otherwise reconstruct.
  The import surface holds that rejection apart from a file whose bytes do not
  parse at all: a document that parses and then fails the schema names a newer
  build's export as a likely cause and states the two ways past it -- bring the
  page up to date, or write the file from a build that matches -- alongside the
  wrong-file and modified-file checks.
- **A backup at an earlier version.** An import migrates a file at an earlier
  `artifactVersion` in memory through the steps of
  `MANAGED_EXCHANGE_ARTIFACT_MIGRATIONS`. The file is never rewritten, and the
  next export writes v8. The table has five steps, each moving the tag alone:
  from `alcove-managed-exchange-backup/v3`, whose exchange signs nothing, to
  v4, from v4 to v5, from v5 to v6, from v6 to v7, and from v7 to v8. v5 holds v4's fields and `ownRelay`'s provider TURN
  key id, and is versioned again because production served v4 without the
  local block's SFTP relay. v6 admits `allowed_blank_columns` in the exchange
  document and the `matching-column-blank` failure kind with its `blankColumns`
  in `lastRun`, and is versioned again because production served v5, whose
  reader refuses both. v7 admits `lastFourOnly` in an entry of `lastRun`'s
  `blankColumns`, and is versioned again because production served v6, whose
  reader refuses it. v7 admits `disclosureAccounting` under the same tag, since
  production had not served v7 when it was added. v8 admits the
  `sftp-server-key-changed` failure kind with its `changedServerKey` in
  `lastRun`, and is versioned again because production served v7, whose reader
  refuses both. Every tag before
  v3 is a development one. A file at an earlier tag no step leads from, or whose step
  fails, is refused naming the version found, the current version and the
  cause, never a value the file holds; the import surface shows the refusal in
  place of the newer-build remedies, which do not apply to an older file.
- **What a reconstructed `lastRun` can and cannot assert.** The `local.lastRun`
  block is validated against the record's own `lastRun` schema rather than a
  narrower one, so an artifact is accepted with every outcome and
  `failureKind` the [record's specification](MANAGED_EXCHANGE_RUNS.md#recording-a-run-outcome) names, and an
  import copies what it read onto the reconstructed record verbatim. That
  widens what the surfaces display: an artifact asserting a kind misdescribes
  the tier shown for a record that is in the operator's own custody.
- **CLI-separable format.** The record is the CLI's config-plus-key pair kept
  as one browser object, and its export stays consumable by the CLI toolchain
  rather than becoming a third format. The embedded `exchangeDocument` is a
  valid `alcove.yaml`. The `key` block's `sharedSecret`, `expires`,
  `relayRegistrationPendingSince`, and `rotationHistory` map onto a valid `.alcove.key`, and can be
  lifted out verbatim, since the field names already match the key file's.
  The `local` block's fields and `disclosureAccounting` are cleanly separable
  and ignorable. This is a
  format-compatibility commitment, not a claim the embedded exchange runs
  there: the composed webrtc connection holds
  no `role`, the field the CLI derives its rendezvous peer id from and refuses a
  webrtc run without (see [Role: a local `side` field](MANAGED_EXCHANGE_RECORD.md#role-a-local-side-field-not-the-document)).
- **Plaintext, custody-protected.** The artifact is a plaintext credential file,
  not passphrase-encrypted. Passphrase encryption is not done: the
  record must be usable with nobody present to supply a passphrase, and the
  artifact adopts the CLI key file's trust model instead. `.alcove.key` is a
  plaintext credential protected by custody and storage permissions, not by a
  passphrase, and the export asks for the same handling: owner-only storage,
  never an unencrypted transmission channel, and the backup guidance in [Key
  file security](../SECURITY_DESIGN.md#key-file-security). An operator who wants
  encryption at rest stores the file in an encrypted location or secrets
  manager, exactly as the CLI's backup guidance says. Its accounting shows a
  reader what a stored one does ([what it holds at
  rest](MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures)), which
  adds disclosure metadata to the secret and not a payload value or a matched
  identifier.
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

### The accounting in the artifact

`disclosureAccounting` holds the exchange's [accounting of
disclosures](MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures):
the stored value exactly as the disclosure store holds it, an envelope with its
own `version` and its entries. A download reads it in the transaction that reads
the record and stamps the backup marker; a scheduled run's backup reads it on its
own, after the record, and stamps the marker once the file is written. It is
absent where the exchange has none. The download and the backup a scheduled run
writes hold it alike; the command-line export does not.

- **It is written unparsed.** An accounting this build cannot read is written as
  stored, for a build that can read it, and does not refuse the backup.
- **It holds no verification keys.** They are in the files a run hands over, and
  in the browser only on a [parked results
  entry](MANAGED_EXCHANGE_RUNS.md#the-parked-results-of-a-scheduled-run), which no
  export reads.
- **It holds no agreed terms.** An entry leaves them out, and they are in the
  record file the run handed over
  ([MANAGED_DISCLOSURE_ACCOUNTING.md](MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures)).
- **Too large, it is left out whole.** An import reads at most 20,000,000 bytes
  (`MAX_ARTIFACT_IMPORT_BYTES`), some thousands of runs. Where the accounting
  would take the file past that, the export writes `null` in its place and sets
  `accountingLeftOut` on the [backup
  marker](#the-backup-and-import-markers-local-siblings-never-in-the-artifact),
  for the download and the scheduled run's backup alike. The exchange's page
  reads it from there, so it says that the latest backup does not contain the
  accounting until the next backup. A scheduled run also logs it. It is never
  shortened, since a shortened accounting is a false account of what was
  disclosed, and the backup is still made, since the secret in it is what
  restores the exchange.
- **An import validates it as untrusted input**, by the rules a stored
  accounting is read under (`parseImportedDisclosureAccounting`,
  `disclosureAccounting.ts`): one entry that is not a valid exchange record
  refuses the whole accounting. An entry at any record version is stored in its
  parsed form without its agreed terms, as an `alcove-exchange-record/v1`
  document holding only the members of that format.
- **Nothing else in the file grows with that cap.** The embedded
  `exchangeDocument`, before the YAML parse, and everything beside it and the
  accounting, taken together, are each held to 1,000,000 bytes
  (`MAX_CONFIGURATION_IMPORT_BYTES`). A file over either is refused as one over
  the file's own cap is, and an exchange whose document is over it is not backed
  up (`backupRefusal`), so no backup this app writes meets that refusal.
- **An accounting that does not validate does not refuse the exchange.** Where it
  does not validate, or was left out, the import installs the exchange without it
  and says that the accounting was not restored, and why.
- **It is unauthenticated, as the rest of the file is.** An entry is a
  self-attested, unsigned record, and whoever can alter the file can alter or
  add one. An import shows only that each entry has the format of a record.
- **The note of a run whose record was not filed is not in the artifact** ([A
  run whose record was not
  filed](MANAGED_DISCLOSURE_ACCOUNTING.md#a-run-whose-record-was-not-filed)).
  It is the state of this browser's store. Once its record is filed here, the
  next backup holds that entry. Until then both places that offer a backup say
  that it does not contain that disclosure; for an entry with `mayHaveSent`, or a
  note this build cannot read, they say that it may not.

Stated limits:

- A file past the JSON parser's structure limits (65,536 members in one object,
  16,777,216 elements in one array, or 4,096 levels of nesting) is refused
  whole, wherever in it they are passed. An accounting this app writes is within
  them at any size the cap admits: its objects have fixed members, and that many
  elements need more bytes than the cap.
- The accounting is installed in the transaction that installs or replaces the
  exchange, so where the browser's storage quota has no room for it the import
  of the exchange fails too.
- The accounting is as of the backup. A stopped run writes no backup, so its
  entry is in no file until the next one is made.
- An import refused because a stored record holds the artifact's secret merges
  no accounting.
- A build that does not know `disclosureAccounting` refuses the file whole. It
  reads v6 at most and refuses a later tag as a newer build's,
  or refuses a file over 1,000,000 bytes on its own size bound first.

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
  imported, not one this app saved. `accountingLeftOut`, only ever `true`, says
  that the file the marker stands for does not hold the accounting of
  disclosures, which was [too large for it](#the-accounting-in-the-artifact);
  its absence reads as an accounting the file holds, or as none to hold. An
  import does not set it, since the import's own notice says the accounting was
  not restored. The marker is the input to the derived backup state the UI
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
    `alcove.yaml` and key file, the latter named `alcove.key`. The import takes that pair back ([Importing
    the key file beside a configuration](MANAGED_EXCHANGE_RECORD.md#importing-the-key-file-beside-a-configuration)),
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
  itself brought in, is not read with it. An SFTP sign-in failure stamped before
  the import is [set aside](MANAGED_EXCHANGE_RUNS.md#where-a-failure-is-shown). "Since the last successful run" is enforced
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
    the key file beside a configuration](MANAGED_EXCHANGE_RECORD.md#importing-the-key-file-beside-a-configuration)).
  - **Rotation clears it.** The persist-before-success rotation write clears the
    import marker in the **same** transaction that advances the secret. A rotation is
    driven by a completed handshake, which proves the two parties held the same
    secret, so a successful run **consumes** the evidence -- the marker's mere
    presence therefore means "restored and not yet successfully run since". This is
    what stops a stale import from shielding a later, genuinely-unexplained handshake
    failure (the secret-farming caveat: a benign reading is offered only when the
    record's own structured evidence still explains the failure).

  It too is a **plain timestamp**, no secret material and no rotation epoch.

- **The terms proposal** (`termsProposal`) is a partner's changed terms a
  run refused and kept, pending the operator's decision on this device rather
  than a term of the partnership: `proposedAt` (ISO 8601 UTC), `partnerTerms`
  (the partner's linkage terms as they crossed the wire, validated by `@alcove/linkage-terms`'s
  `LinkageTermsSchema`), and `delta` (`@alcove/exchange`'s `TermsDelta`: `received`, `sent`,
  `partnerDeduplicate`, `partnerDeduplicateOn` and `otherTerms`, each of the
  first four present where the library states it). It holds the partner's column names, descriptions, and
  diagnostics raw, as the run received them, and the run surface escapes them
  where it shows them. It is written and removed as [A refused terms
  change](MANAGED_EXCHANGE_RUNS.md#a-refused-terms-change) states.

  Its members are strict like the entry's others, but it is validated on its
  own: a stored proposal that does not validate -- corrupted, or holding terms
  a later library no longer accepts -- is dropped on read and the entry loads
  without it, so it never takes the two markers above down with it. A write
  validates the proposal before storing it. A dropped proposal is the
  no-proposal state the surfaces show ([A refused terms
  change](MANAGED_EXCHANGE_RUNS.md#a-refused-terms-change)).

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
exchange](../MANAGED_EXCHANGE.md#removing-a-managed-exchange)), and state left by
an earlier build under a removed exchange's id is [cleared at app
start](MANAGED_EXCHANGE_RUNS.md#what-is-cleared-at-app-start).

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

An optional member added to the terms proposal takes no new version. An entry
stored without it still reads. A build that does not name it drops the proposal
alone, which is the no-proposal state, and reads the markers beside it, where a
new version would have it discard the markers too, and have this build discard
every entry stored at version 1. `partnerDeduplicateOn` is such a member.
The backup marker's `accountingLeftOut` takes none either, for the second reason,
but a build that does not name it refuses the entry, as it does any malformed
marker. It is stored only where an accounting was too large for a backup, and the
next rotation clears it with the marker.

A discarded marker loses the saved folder location of the exchange's automatic
backup, so the next scheduled run's automatic folder backup writes a new file
and does not replace the earlier one. The earlier file, which holds the secret
as it stood when it was written, stays in the working folder until the operator
removes it. The folder-backup replace step above covers an unreadable marker.

### Reconciling a backup import

A backup artifact holds one exchange, so the guard on importing it is a lookup
against that exchange, not a condition on the rest of the store: the import is
offered beside every listing ([The configuration-only
record](MANAGED_EXCHANGE_RECORD.md#the-configuration-only-record)), and what else the store holds decides
nothing. The reconciliation runs in one transaction over the record and sibling
stores (`reconcileManagedBackupImport`, `managedExchangeStore.ts`), comparing
secrets in memory, and nothing is written on any outcome but a fresh install
or a replace ([Replacing a saved copy](#replacing-a-saved-copy)). A fresh
install writes the record and the artifact's accounting under the new `id` in
one transaction.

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
`@alcove/exchange`) -- compared in canonical form. `payload.receive` is compared
only where both records state it: a run fills an unset list with whatever
columns the partner sends, none included ([An unset
`payload.receive`](EXCHANGE_FILE.md#an-unset-payloadreceive-is-filled-on-the-first-run)),
so an unset list matches any list, and two stated lists that differ do not
match. A record with no `side` matches
nothing. The code: `findRecordsByTermsAndSide`
(`apps/web/src/psi/managed/managedLiveCopyMatch.ts`).

Which stored records each import asks about is what it can do with them:

- **The list's backup import asks about every stored record**, runnable or
  holding a configuration only, and offers to replace one ([Replacing a saved
  copy](#replacing-a-saved-copy)), keep them, or install beside them.
- **The command-line pair import asks about every stored record too**, and
  offers to complete a configuration-only one with the pair, replace one that
  runs here, install beside them, or cancel ([Importing the key file beside
  a configuration](MANAGED_EXCHANGE_RECORD.md#importing-the-key-file-beside-a-configuration)).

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
the exchange: the [accounting of disclosures](MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures),
to which a backup's is added, the [parked results](MANAGED_EXCHANGE_RUNS.md#the-parked-results-of-a-scheduled-run), and the
[unfiled-record note](MANAGED_DISCLOSURE_ACCOUNTING.md#a-run-whose-record-was-not-filed). The list holds one
entry for the exchange afterwards. The code:
`replaceManagedExchangeFromImport` (`managedExchangeStore.ts`) and
`applyManagedExchangeImportReplace` (`managedRecordImport.ts`).

The replaced record holds:

- **From the import**: the document, `side`, `sharedSecret`, `expires`, the
  max-age policy, the relay registrar and pending registration, the rotation
  history, `signingIdentity`, and `sftpRelayUrl`, each absent, or for
  `signingIdentity` the none form, where the import states none; from a backup
  also its schedule, `ownRelay`, and `defaultRelayOn`.
- **Kept from the stored document**: `payload.receive`, a webrtc
  connection's `allowed_relays`, `[]` included, and the partner pin
  (`signing.partner_fingerprint`), each where the stored document
  states it and the imported one leaves it unset. A pair completing a
  configuration-only record keeps all three too. A relay the import brings that the
  kept `allowed_relays` do not name is left out of the runs here.
- **From the stored record**: the `id`, the label, the working-folder grant,
  `heldAppUpdate`, and `defaultRelayRefusal`, which the artifact never holds;
  from a pair import also the schedule and `defaultRelayOn`, which a pair has
  no field for.
- **Merged**: `lastRun` is the later of the two by instant, the stored one on a
  tie, and the run list holds both records' entries newest first, an entry the
  two share once, at most `MAX_RECENT_RUNS`. From a backup, the [accounting of
  disclosures](MANAGED_DISCLOSURE_ACCOUNTING.md#merging-a-backups-accounting)
  holds every run of both, each once. From a pair import, `ownRelay` is
  the pair's TURN servers (its TURN urls and provider key together), STUN urls
  and WebSocket relay url, each kind the pair names none of kept as stored. A
  `turn` entry [left out of the import](#what-the-exports-write) names none. The
  notice of the landed pair names each address of a kind it kept as kept.
  A stored url of this build's default relay that the pair does not name stays
  only where the export of the stored record leaves it out of the file
  (`defaultRelayUrlsLeftOut`): the TURN url at its stored place, unless the
  pair's list already holds as many urls as `ownRelay` holds, and the WebSocket
  relay url where the pair names none. Where that export writes the url, as it
  always writes the STUN url, the operator removed it from the file, and it is
  dropped.
- **Across a channel change**: a pair on another channel than the stored
  record's keeps none of the stored `ownRelay` or `defaultRelayOn`, which the
  schema refuses beside `sftpRelayUrl`, nor its `defaultRelayRefusal`, which
  is about the default relay and so starts at the none form. The other fields the schema ties to
  one channel, `relayRegistrar` and `sftpRelayUrl`, come from the import
  alone, so the replaced record parses on either channel.
- **The standing condition**: the stored record's where one stands, else the
  import's. A replace is none of the [three acts that clear
  it](MANAGED_EXCHANGE_RUNS.md#the-standing-condition).
- **No rotation-in-flight marker and no previous secret**: a stored marker
  belongs to the replaced secret's key exchange, and the stored
  `previousSharedSecret` and `previousExpires` are dropped with that secret.

The sibling entry is rewritten in the same transaction: the [import
marker](#the-backup-and-import-markers-local-siblings-never-in-the-artifact)
is stamped as of the import, a backup marker as of the import where the import
is a backup (the file the operator holds is a backup of the secret now stored)
and none where it is a pair, and the pending terms decision is kept.

**The replace takes the run lock and refuses rather than waits.** It takes the
exchange's single-writer lock with `ifAvailable` before it reads anything, as
a re-invite and a relay enrollment do, so while a run of the exchange holds
that lock in any context the replace refuses and nothing is written. Under
the lock, one strict-durability transaction over the record, sibling,
disclosure and [sign-in](CREDENTIAL_STORAGE.md#a-saved-exchanges-sftp-sign-in)
stores
reads the stored record, refuses where it is gone, no longer has the import's
agreed terms and side, or no longer holds what the reconciliation that chose it
read (`ManagedReplaceTarget`): the secret, and for a record that runs over SFTP
the host, port, username, relay and host-key pins. It refuses too where the
question did not say what the replace does to the saved sign-in (below).
Otherwise it writes the
record, its sibling entry, and the merged accounting a backup brings. That
reconciliation is the one the resubmitted import runs once the operator has
answered, so the compare refuses a re-invite, or an edit of the server, landing
between that reconciliation and the write.
Completing a configuration-only record takes no lock, since no run holds one.

**The question's own SFTP settings are compared too.** An edit on the
exchange's page takes no lock and leaves the secret, so it can land while the
question is open. The operator's answer therefore carries the SFTP connection
the saved copy held when the question was made (`sftpTarget`), and the
reconciliation refuses as `chosen-copy-changed` where the stored record's host,
port, username, relay or pins differ from it, or where only one of the two runs
over SFTP here (`chosenStoredCopy`, `managedPairRecognition.ts`). The folder is
not compared, nor is any setting outside the SFTP connection. The page says the
exchange was deleted or changed and to choose the file again, which asks afresh.

**A saved sign-in the question did not name is neither removed nor kept for a
new server key.** A sign-in can be saved, replaced or forgotten in another tab
while the question is open. The operator's answer carries what the question said
of it (`signInRemoved`, `signInKeptForNewServerKey`), and the replace works out
the same statement from the record and the sign-in it reads in its own
transaction (`managedSignInChange.ts`). Where the two differ it writes nothing
(`"sign-in-changed"`), and the import reconciles again without the answer and
puts the question over what is stored by then. An answer that carries no
statement stands for a question that said nothing of a sign-in. Stated limit: the
statement holds the kind of sign-in alone, so a password saved in place of
another is not told apart, and one saved since that the replace keeps, where the
import pins no new server key, is kept without asking again, since the question
would read the same.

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
below. The code: `orderManagedStoredCopies` (`managedCopyOrder.ts`). In the
same way it states, for each saved copy, that a replace removes the [SFTP
sign-in](CREDENTIAL_STORAGE.md#a-saved-exchanges-sftp-sign-in) saved for it,
where one is saved and the import names another host, port, username or relay;
a key an earlier version made in the browser is named as one that cannot be
recovered. Where a replace keeps the sign-in and the import pins an SFTP server
key the saved copy does not, the question states that too, since later runs then
sign in to a server with the new key: that the replace changes the key, where
the copy pins another, or that it takes the import's key, where the copy pins none, as after an edit
of its host or port. An import that pins no key, or fewer of
the copy's own, is not stated: a run with no pin asks the operator, and is
held on a schedule (`withSignInChanges`, `managedSftpCredential.ts`).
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

**The partner pin is kept where the import states none.** Everything else about
signing is the import's:

- **Whether the exchange signs, and with which identity.** An import whose
  document has no `signing` block, or one in mode `none`, leaves the exchange
  signing nothing, holding the stored pin in a block of mode `none` as [signing
  off](MANAGED_EXCHANGE_RECORD.md#the-configuration-only-record) leaves it. A
  pair in `certificate` mode signs with the identity chosen at the import.
- **A pin the import states** takes the stored one's place, whatever the mode.
- **What is shown.** The notice of a landed pair names the fingerprint it kept.

The pin is kept on the operator's answer alone: every write into a stored record
follows the question of [Recognizing a stored exchange without a secret
match](#recognizing-a-stored-exchange-without-a-secret-match), which offers
adding a separate exchange as a new one, and an import whose secret a stored
record holds is refused. No check shows that the two secrets come from one
invitation, since the rotation histories need not reach back to one both hold.
Where the operator replaces a copy of another exchange, the kept pin admits no
certificate the import would not: the next signed run stops at the terms
exchange on a partner certificate other than the pinned one, before any linkage
key or payload is sent, and shows both fingerprints
([MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md)).

Stated limit: where neither the stored record nor the import states a pin, the
next signed run adopts the certificate the partner presents, as a first run
does.

## See also

- [MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md) - the record the secret is stored in: its fields and its versioning
- [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md) - what a run stores in the record: its outcome entry, the standing condition, and the parked results
- [MANAGED_DISCLOSURE_ACCOUNTING.md](MANAGED_DISCLOSURE_ACCOUNTING.md) - the accounting of disclosures: the exchange records each run files, and the note of a run whose record was not filed
- [EXCHANGE_FILE.md](EXCHANGE_FILE.md) - the configuration and key file the command-line export writes and the artifact stays separable into
- [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md) - the guide to backing up, moving, and recovering a recurring exchange
