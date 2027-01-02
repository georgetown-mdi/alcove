---
title: "Managed Disclosure Accounting"
---

# Managed disclosure accounting

This document specifies the **accounting of disclosures** of a managed exchange: the local store, beside the [managed exchange record](MANAGED_EXCHANGE_RECORD.md), of the exchange records that exchange's runs have produced.
It covers the store's shape and versions, when an entry is written, the notice where no record could be built, what a stopped run's entry states, what is held at rest and for how long, what an exchange-record version bump does to a stored accounting and the recovery from one that cannot be read, and the note of a run whose record was not filed, with filing from it, what a surface reading it must state, removing an entry that may have sent, and the fallback where that note cannot be written.
It does not cover the exchange record's format, when a record is owed, or a run that is killed (see [EXCHANGE_RECORD.md](EXCHANGE_RECORD.md)), the managed record's fields and versioning (see [MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md)), the custody of the stored secret and the export artifact (see [MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md)), or the guide to running a recurring exchange (see [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md)).
Intended readers are security auditors, implementors, and compliance reviewers.

## The accounting of disclosures

A managed exchange's **accounting of disclosures** is a second local sibling, in
its own origin-local store keyed by the record `id`: the
[self-attested exchange records](EXCHANGE_RECORD.md) this exchange's runs have
produced, accumulated in run order. It is what an operator populates a HIPAA
accounting of disclosures or a FERPA disclosure record from (see
[COMPLIANCE_PRIVACY_LAWS.md](../COMPLIANCE_PRIVACY_LAWS.md#hipaa-considerations)).

**An entry is a run's exchange record without its agreed terms.** Every other
field is verbatim: not a summary of a record, and not a second format beside it.
Every fact the accounting states is a field of that
record: the partner, the governing agreement and the purpose of the disclosure
under it, the categories disclosed each way, the records this party exposed, the
result size where the record format's entitlement gate recorded one, and the
instant. What a surface renders is therefore a reading of the artifact, and a
fact the record does not hold is reported as not recorded rather than inferred
from elsewhere.

**Why it leaves the terms out.** The [agreed
terms](EXCHANGE_RECORD.md#agreed-terms) are most of a record's bytes, alike from
one run to the next, and nothing the accounting shows or exports reads them.
With them, a backup would reach its size cap after far fewer runs and leave the
accounting out ([The accounting in the
artifact](MANAGED_EXCHANGE_CUSTODY.md#the-accounting-in-the-artifact)). An entry
is stored as an `alcove-exchange-record/v1` document, the version that holds no
agreed terms, and is migrated on read as any other (`accountingEntry`,
`disclosureAccounting.ts`). The terms are in the record file the run handed over.
A record of either version is filed or imported this way: the entry holds the
members of that format and no others, so a member the format does not name, in a
backup file for example, is not stored. A valid `v1` record is stored equal in
content. A record holding [terms this build cannot
read](EXCHANGE_RECORD.md#terms-a-reader-cannot-read) is filed the same way, and
its entry is the one it would leave had they been read: every field but the
terms, the agreed-terms hash included.

**Why it cannot be a record field.** The managed record's `lastRun` and
`recentRuns` are timestamps and closed enums by design, `recentRuns` bounded
to ten runs, so they can hold no disclosure and no complete history;
and an exchange record holds free text a partner authored, which that field set
excludes. The accounting is therefore its own store. The backup artifact holds a
copy of it ([The accounting in the
artifact](MANAGED_EXCHANGE_CUSTODY.md#the-accounting-in-the-artifact)).

**Shape.** One object per exchange: a `version`
(`alcove-disclosure-accounting/v3`, its own literal) and `entries`, the exchange
records oldest first. A stored value that fails validation -- a version no step
leads from, a failed migration, an unknown key, or an entry that is not a valid
exchange record -- rejects the whole read rather than loading the entries that
parsed: a partially-loaded accounting would still render, as a shorter and
quietly false account of what was disclosed, so the failure is reported as a
failure.

**Versions.** The accounting is audit state, migrated on read as the record is
(see [Versioning](MANAGED_EXCHANGE_RECORD.md#versioning-a-stored-record-is-migrated-on-read)): the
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
the exchange record's table has one, from `alcove-exchange-record/v1`, which
leaves the agreed terms absent.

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
removal, so an operator who must keep it exports it first, or keeps a backup
file, which holds the accounting as of when it was made unless it was [too large
for the file](MANAGED_EXCHANGE_CUSTODY.md#the-accounting-in-the-artifact). The
exchange's page lists every entry with no paging, so a very long accounting makes
it open slowly.

### Merging a backup's accounting

An import of a backup writes its accounting under the exchange's `id`, in the
transaction that installs or replaces the record. A fresh install stores it as
the exchange's accounting. A replace merges it into the stored one
(`mergeIntoStoredDisclosureAccounting`, `disclosureAccounting.ts`):

- **Every run of either is kept, each once**, matched on the record's binding
  nonce, as the append matches. Where both hold a run, the stored entry is kept.
- **The order is run order.** Each side keeps its own order, and the two are
  interleaved by the instant each record states.
- **No stored entry is rewritten**, as for the append.
- **A stored accounting this build cannot read is left as it is.** The replace
  goes through, nothing is merged, and the import says so.
- **The unfiled note is not changed.** Where the merge brings the entry of a run
  the note retains, filing that run adds no second entry.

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
names `v2` through `v12`, ordinals a later build uses for other formats, so an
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
export is the only thing in this browser that retains the record, and the reset is
the only thing that restores appendability. A record file a run wrote, or a backup
file taken earlier, can hold a copy outside it. The reset is confirmed explicitly, names what is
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
the id holds. A run also keeps an entry there from just before it sends its
payload until a second write, after its record is filed, removes it, so a run
whose tab closes in between leaves one saying that it may have sent
([EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#a-run-that-is-killed)).

**Why it is neither a row nor a record field.** An accounting entry is a
self-attested exchange record that was filed; a placeholder row for a run that
was never filed would put a non-attested row into a log whose rows are attested
artifacts, and every count drawn from the log would have to be qualified by
which rows are real. The backup file does not hold it: it states what this browser's
store failed to file, and its actions file into this browser's accounting. The
managed record cannot hold it either, for the reason it
holds no accounting: `lastRun` and `recentRuns` are timestamps and closed enums
with no free-text field, and they keep at most ten runs.

**Shape.** One object per exchange: a `version`
(`alcove-unfiled-disclosure/v4`, its own literal) and
`entries`, oldest first. An entry holds `at`, the ISO 8601 instant it
was noted, which falls inside the run it stands for; and, where the run built a
record the reader admits, `record`, the entry the accounting would hold for that
run.
An entry with neither `record` nor `mayHaveSent` is a run whose record could not
be built, and nothing can file it later.
An entry with `mayHaveSent`, always `true` and never beside a `record`, is a run that was about to send its payload at `at`: whether it sent is not known.

**Versions.** The note is audit state: it stands for runs the accounting is
short, so it is migrated on read like the accounting rather than discarded
(`UNFILED_DISCLOSURE_MIGRATIONS`), and written at the current version by its
next write -- a further note, or a filing that leaves runs noted -- never by a
read. A step moves the note and never a retained record, which a filing appends
to the accounting as retained. A note whose migration fails is a note this build
cannot read, below, and that state shows the refusal. A note at a later version
than this build's is a stale page instead, whose surface states the reload. The
table has two steps, and each moves the version alone. The step from
`alcove-unfiled-disclosure/v3` leads to the version that added `mayHaveSent`. The
step from `alcove-unfiled-disclosure/v2` leads to v3: a note at `v2` was written before the exchange-record reset at release
0.9.0-beta.1, so each record it retained is one this build refuses, and the note reads
as runs whose records cannot be filed.

A later run that leaves a note merges into a note an earlier build wrote at `alcove-unfiled-disclosure/v2` and writes it back at the current version, with that note's pre-reset records inside, so a note at v3 or later can hold records from before the reset. A later exchange-record version bump that reuses the record-format ordinal of one of those pre-reset records reads such a record against its own schema.

**When an entry is written.** Whenever a run that disclosed does not file --
either arm above -- and on the same terms the append itself takes: best-effort,
never the run's outcome, and beside the notice the run raises rather than in
place of it. One entry per run: a repeated write is matched on the retained
record's own binding nonce, or for an entry with no record on its instant, so the
number of entries without `mayHaveSent` is the number of runs the accounting is
known to be short. The record is
held to the exchange-record format on the way in and the parsed result is what is
retained, so a record the reader would refuse is never retained -- an entry with
nothing filable is written instead, which is what that state is. A note already
stored that this build cannot read refuses the write rather than being replaced:
those bytes are the only thing standing for the runs they name, so the new run's
fact takes the fallback below instead.

**The entry a run leaves before it sends.** Written with `mayHaveSent`, in a strict-durability transaction that completes before the first part of the payload is given to the transport. The append that files the run's record is a transaction of its own, so a note that cannot be written never costs the run its record, and the entry is removed in a second one. The write of the entry above that takes its place removes it in the same transaction. In this order, once the entry is stored, the store always holds at least one statement about the run. A run that ends owing no record removes it. A write refused here is logged and takes no fallback: the flag states a disclosure, and nothing has been sent yet.

**What it holds at rest, and retention.** A retained record is one exchange
record's own cleartext content -- the same names, categories, references, and
aggregate counts an accounting entry holds, and never a payload value, a
linkage-field value, or a matched identifier. An entry is deleted when its record
is filed into the accounting, and the whole note is deleted with the exchange, in
the same one-step delete. Nothing else prunes it, a `mayHaveSent`
entry apart, which the run that left it removes, or the operator does (below): a
dropped entry would retract a true statement that a disclosure, or a run that may
have disclosed, has no entry.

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
exchange disclosed, and **MUST** state the number of runs it is known to be short
where it states the number of entries it holds.
A run whose entry holds `mayHaveSent` **MUST** be stated as one that may have sent, with its time, and **MUST NOT** be counted or stated as one that disclosed; the statement **MUST** allow for a run that is still going in another tab.
A run whose record cannot be filed **MUST**
be stated as unrecoverable rather than offered a control that would not file it,
and **MUST NOT** be stated as a run no record is kept for where its record is
still at rest and only this build's refusal makes it unfilable.

**Removing an entry that may have sent.** A surface MAY let the operator remove
one `mayHaveSent` entry, once they have checked that run. The removal takes the
exchange's run lock with `ifAvailable`, so it is refused while a run holds the
exchange, whose entry is the only statement of that run until it ends. It leaves
every other entry, the accounting, and the record as stored.

**When the note cannot be written.** Storage full, a database that will not
open, or a note already stored that this build cannot read leaves the note
unwritable at exactly the moment it is owed. The fact then falls back to
origin-local `localStorage` under `alcove-unfiled-disclosure`: a version literal
and a bounded list of exchange ids, holding no instant and no record, so it can
be written where a record-sized write was refused. The flag is cleared where its
own alert has rendered -- not on a visit that shows nothing for the exchange,
which would destroy the fact unseen -- and where the exchange is deleted or every
exchange is cleared, so no id of an exchange the browser no longer holds is kept.
A run whose exchange was removed before its note was written notes nothing: a
flag it raised is dropped again where the database holds no record under the id.
Where the database does not answer that question either, the flag stands, holding
the id alone, until an [app
start](MANAGED_EXCHANGE_RUNS.md#what-is-cleared-at-app-start) that finds the
database and no record under the id drops it.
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
