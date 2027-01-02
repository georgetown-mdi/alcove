---
title: "Managed Exchange Runs"
---

# Managed exchange runs

This document specifies what a run of a [managed exchange](MANAGED_EXCHANGE_RECORD.md) stores and what the operator does about it: the outcome entry a run or a missed window records, with its outcomes, failure kinds and other members, where a failure is shown, the trust of a refused certificate, entries of another version, what drops an entry, and which entry the store keeps; a partner's terms change met at a run, and a terms update made or applied between runs; the standing condition, the suspected-compromise answer, and a record an earlier build put on hold; a re-invite while a run is in flight; and the results and signed receipt a scheduled run writes to its working folder or parks in the browser.
It does not cover the record's fields, its versioning, the partner's pin, or what is supplied at each run (see [MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md)), the custody of the stored secret, the export artifact, or the backup and import markers (see [MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md)), the run schedule and catch-up on wake (see [MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md)), the accounting of disclosures (see [MANAGED_DISCLOSURE_ACCOUNTING.md](MANAGED_DISCLOSURE_ACCOUNTING.md)), the guide to running a recurring exchange (see [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md)), or the browser at-rest threat model (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)).
Intended readers are security auditors and implementors.

## Recording a run outcome

A `lastRun` entry states one `outcome`, and a run that failed at most one
`failureKind`: the member is optional. A `"failed"` entry without one still
reads, is treated as an unexplained failure, and its run history states
*Not known*. The two tables below hold every value of each.

### The outcomes

| `outcome` | Recorded when | What it says |
| --- | --- | --- |
| `"succeeded"` | The run completed | It replaces whatever failure the entry held |
| `"failed"` | The run stopped, or completed with no usable result | [The failure kind](#the-failure-kinds) says why |
| `"missed"` | A no-show: the wait for the other party's runner spent its whole budget with nobody arriving, so no handshake ran. Also an agreed window the [catch-up on wake](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake) found elapsed with no run in it, which holds `appNotRunning` | It is the whole account, with no `failureKind`. It is benign, and is retried at the next window or whenever the operator runs the exchange again |
| `"skipped"` | No current build writes it. An earlier build's scheduled runner declined to open an agreed window while the exchange was [on hold](#a-record-an-earlier-build-put-on-hold) | Nothing connected and nothing rotated, so it is neither a run nor a no-show, and it has no `failureKind` |
| `"desynced"` | No current build writes it: a handshake that fails over different secrets records `"failed"` with `"auth"` | The run history labels it "Out of sync" and states that nothing was disclosed; the other surfaces treat it as a failed run |

- **Who records a no-show.** A scheduled run, when an agreed window passes
  without a completed handshake, and an attended run, when its own wait for the
  partner expires. The wait is at the coordination server over WebRTC and in the
  exchange directory over SFTP, and both record the same outcome.
- **A file that is not an arrival.** Over SFTP, a partner's file the run ignored
  as too old is not an arrival. A wait that ignored a file with this side's own
  name, which may be the partner's, records a `"shared-name"` failure instead.
- **Never a desync or an attack.** A no-show is never routed through that framing
  ([A missed window is neither desync nor
  attack](../MANAGED_EXCHANGE.md#a-missed-window-is-neither-desync-nor-attack)).
- **A secret that expires during a run.** A run that stops because it finds that
  the record's `expires` passed before it stored the next secret writes no entry,
  since the record states the expiry. A run that fails for any other cause is recorded as
  that cause is, whether or not the `expires` it began under has passed by then.
  A partner that refuses the expired secret first is such a cause.

### The failure kinds

The rows are roughly in the order a run can meet them. Two columns use fixed
words:

- **Sent** is what the run history states of what left this device:
  - *Nothing*: nothing was disclosed.
  - *Terms*: no linkage key or payload was sent, and the partner may have this
    party's terms and record count.
  - *Not known*: the run did not complete, and whether any data reached the
    partner is not recorded, since sets of this party's may have been sent.
  - *All*: the line a succeeded run states.
- **Retry** is whether running again is the step. A surface must **not** present
  a kind as retryable where the row says no, for the reason it gives: the
  remedy is the operator's act, not another attempt.

| `failureKind` | Recorded when | Sent | What the operator is told to do | Retry |
| --- | --- | --- | --- | --- |
| `"custody-unreadable"` | The record failed the runnable check at the run's read inside the run+rotate lock: it is gone, is not a valid record, or holds a configuration only. The run stops before it reads the input file or connects, and rotates nothing | Nothing | Reload the list and open the exchange again | No: a run reads the same unusable stored copy every time |
| `"input"` | The input file was missing (the entry holds `missingInput`) or unreadable at run start, or was over `MAX_CSV_FILE_BYTES` (`packages/csv/src/file.ts`), which is checked before any of it is read. Found before any connection | Nothing | Put the file in place. Where the entry holds `oversizedInput`, use a smaller file or the command-line tool | No: a run needs the file in place, which clears it. Inside a scheduled window, a missing file is [looked for until the window closes](MANAGED_EXCHANGE_SCHEDULE.md#a-window-whose-input-file-is-missing) |
| `"terms-shortfall"` | The file was read and cannot satisfy every linkage key the standing terms declare. The run-start input guard refuses it, or the run boundary's own `assertLinkageTermsSatisfiable` inside the pre-connection prepare | Nothing | Use a file covering every agreed key, or agree on terms again with the partner out of band. Where the entry holds `singleColumnInput`, correct the file's separator | No: the same file falls short of the same keys, so choosing it again is no remedy |
| `"matching-column-blank"` | A column of the file that a linkage key matches on has no value in any row, or holds only the last four digits of a Social Security number the key needs in full, and the document's `allowedBlankColumns` does not name it (`MatchingColumnBlankError`, raised inside the pre-connection prepare) | Nothing | Correct the input file, or allow the column to be blank under Local settings on the exchange's page. Once every column the entry names is allowed, run again | No, until the file is corrected or the column allowed: the same file stops the same way |
| `"signing-identity-missing"` | An exchange that signs stopped before connecting because this browser holds no usable identity under the fingerprint `signingIdentity` names (`ManagedSigningIdentityMissingError`) | Nothing | Load the identity from its file. Without the file, choose another in the exchange's receipt setting; then an inviter re-invites, and an acceptor runs the exchange and asks the partner to trust the new fingerprint | No: a run cannot sign until its identity is loaded in this browser |
| `"turn-provider-credential"` | The run stopped before connecting because it could not mint from the provider TURN key `ownRelay` names: this browser holds no API token for the key, or the provider answered HTTP 401, 403, or 404, refusing the token or the key id (`ProviderTurnMintError`, [RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#provider-minted-credentials)). A mint that failed for any other cause records `"transport"` | Nothing | Check the key id and API token under Connection settings | No: a run cannot mint until the token is saved, or the key id or token the provider refused is changed |
| `"sftp-connections-refused"` | Over SFTP, the server sent OpenSSH's refusal line before the data exchange began (the catalog's `sftp-connections-refused` failure cause, [SFTP_CONNECTION.md](SFTP_CONNECTION.md)) | Nothing | The server was refusing connections for a short time: wait a few minutes and run again | Yes |
| `"sftp-sign-in"` | Over SFTP, the server refused the sign-in, or the connection ended before the sign-in succeeded, before the data exchange began (the catalog's `sftp-sign-in-refused` and `sftp-sign-in-unfinished` failure causes, [SFTP_CONNECTION.md](SFTP_CONNECTION.md)). A server that takes no password where one was given is recorded as this kind too (`BrowserSshPasswordNotOfferedError`, which has no failure cause). The entry does not say which | Nothing | Check the key or password, and replace it under SFTP sign-in on the exchange's page if it is wrong or this keeps happening, or ask the server's administrator whether the account still accepts it | No: repeated failed sign-ins can lock the account. A scheduled window [tries once more](MANAGED_EXCHANGE_SCHEDULE.md#a-sign-in-that-failed) where the server is not known to have ended the sign-in |
| `"sftp-sign-in-key-unusable"` | Over SFTP, this browser could not sign with the exchange's sign-in key, or what is stored for it is not one a run uses, so it offered the server no sign-in (`BrowserSshSignInKeyUnusableError`). Recorded only before the data exchange begins | Nothing | Replace it under SFTP sign-in on the exchange's page with a private key file or password | No: the key does not sign at the next run either |
| `"sftp-sign-in-missing"` | Over SFTP, the run was given nothing to sign in with and this browser holds nothing for the exchange, so it did not dial (`ManagedSftpSignInMissingError`); or what it was given was for another host, port, username or relay than the stored record names after an import or an edit on the page, so it did not dial either (`ManagedSftpAccountChangedError`). The entry does not say which. Recorded only before the data exchange begins | Nothing | Give a private key file or password under SFTP sign-in on the exchange's page, saved in this browser for a scheduled run | No: a scheduled run finds nothing until one is saved |
| `"sftp-server-key-changed"` | Over SFTP, the server presented a host key that matches none of the record's pins (`HostKeyRefusedError` with its `changedKey`, `packages/errors/src/errors.ts`), at the run's first connection or at a later one. The entry holds `changedServerKey`. Every connection checks the key before it signs in | Nothing at the run's first connection. *Not known* where the entry holds `acceptedBefore` | Ask the server's administrator for its current fingerprint, and replace the saved one with it under Connection settings on the exchange's page. If the presented one is not the administrator's, the relay may lead to another server: ask whoever runs it. Once the record holds other pins than the entry's `saved`, run again | No, until the pins are changed: every run is refused while the server presents that key |
| `"other-run-files"` | Over SFTP, the run was refused before it met the partner because the exchange folder held files of another run (`OtherRunFilesAtEntryError`, [FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#bounded-error-enumeration)). Recorded only before the data exchange begins | Nothing | Run the exchange from its page, whose live alert names the files | Yes |
| `"shared-name"` | Over SFTP, the run found a file with this side's own name in the exchange folder, as it started or while it waited for the partner (the catalog's `shared-name-at-entry` failure cause, or the shared-name fact on its `partner-never-arrived`, [CLI_EVENTS.md](CLI_EVENTS.md#the-failure-cause)). Recorded only before the data exchange begins | Nothing | Run the exchange from its page, whose live alert names the file and the step | No: a run finds the file until the two names differ or the file is removed |
| `"file-handling-mismatch"` | Over SFTP, the partner's first message stated a file handling setting other than this side's (the catalog's `file-handling-mismatch` failure cause, [CLI_EVENTS.md](CLI_EVENTS.md#the-failure-cause)). One folder against two can show as this on the side that reads the other's message, and as a no-show on the side that does not. Recorded only before the data exchange begins; the entry holds `fileHandling` | Nothing | Ask the partner to use the same file handling, or change the folders under Connection settings on the exchange's page. Once the record's folders or kept files differ from the entry's, run again | No: a run stops the same way until one side changes |
| `"partner-channel-not-reliable"` | This browser refused the data channel its partner opened, which can lose or reorder a message (the catalog's `partner-channel-not-reliable` failure cause, [WEBRTC_STACK.md](WEBRTC_STACK.md#the-behavioural-assumptions)). It reads this once the channel is open, before it reads or sends a frame | Nothing | Ask the partner to connect with the Alcove web app or command-line application, then run again | No: this browser refuses the channel until the partner connects another way |
| `"no-direct-connection"` | Over WebRTC, both parties were online and their networks let no data channel open (the catalog's `no-direct-connection` failure cause, [CLI_EVENTS.md](CLI_EVENTS.md#the-failure-cause)). Recorded only before the data exchange begins | Nothing | Change the relay setting `noDirectConnectionRelay` and `defaultRelayOff` point to, on the exchange's page, then run again; if that does not connect the two, ask the partner to turn on a relay too | Yes: a partner whose app reloaded as the channel opened ends a run the same way |
| `"auth"` | The handshake failed closed, before the data exchange began | Nothing | Confirm with the partner before a re-invite, unless the record explains the failure ([Telling a desync from an attack](../MANAGED_EXCHANGE.md#telling-a-desync-from-an-attack)). It raises a [standing condition](#the-standing-condition) | No: the confirmation or the re-invite comes first |
| `"terms-change"` | The run did not take on the partner's changed linkage terms, and refused at the terms exchange before any linkage key or payload moved ([A refused terms change](#a-refused-terms-change)) | Terms | Review the change on the exchange's page where a proposal is stored. Otherwise run the exchange, which asks about the change again | Only where no proposal is stored |
| `"partner-refused-terms"` | The partner's abort at the terms exchange named linkage terms that differ from the partner's own (`termsDifferenceRefusedBy` reading `"partner"`, [TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)), before any linkage key or payload moved | Terms | Agree on terms with the partner through a [terms update](#a-terms-update) made or applied on the exchange's page | No: the partner refuses the same terms until the two parties agree on them |
| `"refused-partner-certificate"` | On an exchange that signs, this browser refused the certificate the partner presented at the terms exchange, before any linkage key or payload moved: one it cannot read, one that does not verify under its own key, one not for the partner's name, or one whose fingerprint is not the pin on file (a library `ReceiptVerificationError` whose message starts with one of `PARTNER_CERTIFICATE_REFUSAL_MESSAGES`, `packages/exchange/src/signingChecks.ts`, read through the error's cause chain) | Terms | Ask the partner to check how they sign. Where the entry holds `partnerCertificate`, check the presented fingerprint with the partner and trust it ([Trusting a refused certificate](#trusting-a-refused-certificate)) | No: this browser refuses the certificate until the operator trusts the presented fingerprint, a taken invitation replaces the pin, or the partner signs as before |
| `"partner-stopped-signing"` | The same refusal, where the partner presented no certificate at all (the message `PARTNER_CERTIFICATE_REFUSAL_MESSAGES.absent`) | Terms | The partner signs receipts for this exchange again, or the operator turns signing off in the exchange's receipt setting | No: the run is refused until one of the two is done, and a re-invite meets the same refusal |
| `"storage"` | The run rotated a secret this device could not save, which can leave the two parties holding different ones | Terms | The next run can or may still reach the partner, as `nextRunHeals` says. Re-invite if runs keep failing. It raises a [standing condition](#the-standing-condition) | No: the re-invite is the recovery where the next run does not reach the partner |
| `"too-large"` | This party refused to send a PSI set of its own: one over the most values its partner stated it can receive, one over the most any receiver admits ([LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-receive-ceiling)), or one the first-round check could not count. [Where the set is checked](#more-on-single-kinds) | Not known | Split the input into smaller exchanges | No: the same input builds the same too-large set |
| `"partner-storage"` | The partner's abort stated the fixed reason "the partner could not save the next shared secret" on a run that stored the next secret itself, which only the initiator does before it ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-rotation-at-the-terms-exchange)), so the two parties hold different secrets. Met after the terms exchange | Not known | The next run can still reach the partner under the secret this device kept. Re-invite if runs keep missing the partner or stopping. [Once that secret is not offered](#more-on-single-kinds), re-invite. It raises a [standing condition](#the-standing-condition) | No: the partner's save must work before a run completes, which the next scheduled run tries under the secret this device kept |
| `"partner-refused-certificate"` | The partner's abort over this party's signing certificate (the catalog's `partner-refused-certificate` failure cause, `packages/failure-causes/src/failureCause.ts`): the partner's run signs receipts, and this exchange presented no certificate, or one whose fingerprint is not the one the partner holds for this party. Met after the terms exchange | Not known | Where this exchange signs nothing: the partner stops signing receipts for it, or the operator turns on signing in its receipt setting. Where it signs: send the partner the fingerprint of the identity it signs with, for the partner to replace the one it holds, then run again | No: the partner refuses the certificate, or its absence, until one side changes how it signs |
| `"partner-set-too-large"` | The partner's set for a linkage key has more values than `BROWSER_PSI_SET_MAX_ELEMENTS` ([LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-receive-ceiling)). Either the partner aborted in place of its set, stating the fixed reason "a PSI set is too large to send", or this browser refused the first part of the set inside a round. Sets of this party's earlier rounds, and a sender's setup for the same round, may have been sent | Not known | Run this side with the command-line application, or ask the partner for a smaller input | No: the same partner input is refused at the same ceiling |
| `"partner-refused-set"` | The partner aborted in place of its first set, stating the fixed reason "a PSI set was refused before sending": its run refused the set for a cause other than its size, which the reason does not name | Not known | Ask the partner, whose run refused | No: the partner's run refuses its set the same way |
| `"partner-stop-at-matching-start"` | This party refused a partner whose first message of matching was its local-fault abort (`isPartnerStopAtMatchingStart`, `packages/connection/src/failureClass.ts`). A partner on an earlier build sends that, and a partner on this build sends it when its run faults before its first still-working frame ([LINKAGE_MESSAGES.md](LINKAGE_MESSAGES.md#the-still-working-frame)) | Not known | The two parties make sure each runs the current version, then run again | No: a partner on an earlier build stops the same way until it updates, and one on this build shows its reason only on its own side |
| `"partner-stopped-responding"` | The partner sent nothing during matching for as long as the run waits: the partner-silence bound on `webrtc` ([WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)), and the wait set from the record counts on `sftp` ([FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#the-wait-through-a-partners-psi-step)) | Not known | Ask the partner to check their run, then run again | Yes |
| `"shard-stalled"` | A fault on this device: encryption or matching stopped on a PSI worker that reported no progress for `PSI_PROGRESS_TIMEOUT_MS` ([SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)) | Not known | Run again | Yes |
| `"partner-protocol-refusal"` | This party refused what the partner sent as not following the exchange protocol, at any point from the version hello until the exchange completes. [What counts as one](#more-on-single-kinds) | Not known | The two parties check which version each runs, and the one running the older version updates | No: the partner's run sends the same nonconforming data |
| `"message-write-unconfirmed"` | Over SFTP, the run could not confirm that a message it wrote reached the exchange folder (the catalog's `message-write-unconfirmed` failure cause), before or after a linkage key or payload was sent | Not known | Remove this exchange's files from the exchange folder on the server, then both parties start the exchange again | No: a run in a folder that may hold an unconfirmed message cannot go on from it |
| `"sftp-sessions-cut-off"` | Over SFTP, the server ended the connection twice in a row at one step of the run (the catalog's `sftp-sessions-cut-off` failure cause, [SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#the-switch-to-a-session-for-each-poll)), before or after a linkage key or payload was sent | Not known | Ask whoever runs the server whether it limits how long one connection may last and whether the limit can be raised, then run again | Yes |
| `"sftp-server-sent-too-much"` | Over SFTP, the server sent more than this browser holds unread, or had it keep back too many messages in one key exchange (`BrowserSshServerExcessError`, [TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md#browser-sftp-transport-bounds)), before or after a linkage key or payload was sent | Not known | Run again; if it keeps happening, tell the server's administrator | Yes, but a schedule does not run again in the same window |
| `"cancelled"` | The operator stopped the run | *Terms* where the entry holds `stoppedAtTerms`, and otherwise not known | Shown as `"transport"` is, except that the run history says the operator stopped the run | Yes |
| `"transport"` | A connection was made and broke, or the run failed for a cause no other row names | Not known | Run again. Where the entry holds `defaultRelayOff`, also turn on the site's relay. Where it keeps failing, re-invite the partner, or over SFTP check the server and relay under Connection settings | Yes |
| `"partner-data-unusable"` | The exchange completed, and this party then refused the partner's data as it built the result, such as a payload with no row for a matched record (`ManagedPartnerDataUnusableError`, `apps/web/src/psi/managed/managedRun.ts`) | All | Contact the partner, since the usual cause is their software or settings. The next run, the next scheduled one where one follows (the `schedule` is on, the record holds a working folder, no setting holds the runs, and the secret does not expire first), sends this party's records again. The warning [stays until a run succeeds](#more-on-single-kinds) | No: a new run sends this party's records again, and the partner's data is the thing to correct |

### Where a failure is shown

Every kind but `"auth"` is outside the desync and attack framing. The
surfaces name the cause and the remedy in the row above. A changed server key
says nothing of the partner: it is never recorded as `"auth"`, raises no standing
condition and offers no re-invite, and its text is about the server and the
relay.

- **The run history** states the outcome, the kind, and what was sent. It states
  no remedy, except for a `"turn-provider-credential"` entry holding
  `turnKeyFailure`, a `"no-direct-connection"`, `"sftp-sign-in"`,
  `"sftp-sign-in-key-unusable"`, or `"sftp-sign-in-missing"` entry, a `"terms-shortfall"` entry holding
  `singleColumnInput`, and a `"transport"` entry holding
  `defaultRelayOff`. What a succeeded run sent is stated once above the list, for
  each run in it that succeeded. Such a run's own line gives the number of records
  it matched, where its entry holds `matchedRecords`.
- **The saved-exchanges list** names the latest run's kind and the shortest form
  of its remedy. It states no remedy for `"transport"` without
  `defaultRelayOff`, `"cancelled"`, `"custody-unreadable"`, or an `"input"` entry with neither `oversizedInput` nor `missingInput`. A
  lapsed secret takes the line instead, as does a standing condition where it
  supplies the tier ([The standing condition](#the-standing-condition)). A
  `"partner-data-unusable"` warning whose run is not the one that line states
  has a line of its own.
- **An alert on the exchange's page at a later visit** is shown for
  `"other-run-files"`, `"shared-name"`,
  `"message-write-unconfirmed"`, `"sftp-connections-refused"`,
  `"sftp-sessions-cut-off"`, `"sftp-server-sent-too-much"`,
  `"sftp-sign-in"`, `"sftp-sign-in-key-unusable"`,
  `"sftp-sign-in-missing"`, `"sftp-server-key-changed"`,
  `"file-handling-mismatch"`, and
  `"no-direct-connection"`, for a `"transport"` entry holding `defaultRelayOff`,
  for a `"missed"` entry of an exchange that runs over SFTP without
  `appNotRunning`, whose alert names the folders the exchange uses,
  and for a `"refused-partner-certificate"` entry where the document's pin is either
  fingerprint of its `partnerCertificate`. The `"missed"` alert is not shown
  while the record holds a `schedule` and no working folder, which also leaves
  out an attended run's no-show with a chosen file there, and a folder chosen,
  or the schedule removed, after an unattempted window brings it up for that
  window. The three kinds that raise a
  [standing condition](#the-standing-condition) are shown by that condition. The
  `"partner-data-unusable"` warning has an alert of its own, shown beside any of
  these, while a run is in progress, and once the secret has lapsed.
- **The between-visit notification** follows a scheduled run that failed, for
  every kind but `"custody-unreadable"`, `"storage"`,
  `"partner-stopped-responding"`, `"shard-stalled"`, `"cancelled"`,
  `"transport"`, and an `"auth"` failure that an import or a standing `"storage"`
  condition explains. An `"input"` entry holding `missingInput` is notified while
  its window is still open, and not again as the window ends. Where a window was missed and `lastRun` holds a failure
  this notifies of, from an attended run or a scheduled one, the notification is
  that failure's. A kind already notified of is not repeated by the windows
  after it, with two exceptions: each run that ends as
  `"partner-data-unusable"` is notified, since each sent records, and an import
  over the exchange sets the earlier failure aside, so the first one after it is
  notified. That second exception holds for a failure before the run stores its
  new shared secret, as each failed sign-in is: that write removes the import
  marker, so a later failure of a kind notified of before the import is not
  notified again.
  A `"sftp-server-key-changed"` failure is notified again where the server
  presents a fingerprint other than the one notified of.
- **Only a live launch** shows what no entry holds, since an entry holds no
  count but `matchedRecords`, no file name, and no free text but the names in `blankColumns`: the size of a set over a bound and why a count
  failed, the terms that differ, what was refused as nonconforming or unusable,
  which party runs the older version where the partner's version is an integer,
  the fingerprint of a missing signing identity, and the names of another run's
  files.

An import sets `"sftp-sign-in"`, `"sftp-sign-in-key-unusable"` and
`"sftp-sign-in-missing"` aside: an entry of any of the three stamped before the
[import marker](MANAGED_EXCHANGE_CUSTODY.md#the-backup-and-import-markers-local-siblings-never-in-the-artifact)
is shown in the run history only, and the list says that there was no run since
the import. A fresh install holds no sign-in and asks for one, so the entry says
nothing about it. A [replace of a saved
copy](MANAGED_EXCHANGE_CUSTODY.md#replacing-a-saved-copy) may keep what the copy
signs in with, and sets the entry aside too, until the next run records its own.

### More on single kinds

- **`"too-large"`: where the set is checked.** The first-round check runs before
  connecting, against the most any receiver admits, and after the terms exchange,
  against the partner's figure. It refuses before any set is sent, a set it could
  not count included. A later round refuses its set before sending any of it.
- **`"partner-storage"`: the kept secret.** The run's rotation write kept the
  secret the run used as `previousSharedSecret`, which the partner still holds.
  Once the record holds none, or its `previousExpires` has passed, the surfaces
  say that the exchange needs a fresh invitation.
- **`"partner-refused-certificate"`: which refusal it was.** The entry does not
  hold which of the two states the partner refused on. A live launch names the
  state its cause holds, and the later surfaces read it from whether the exchange
  signs.
- **`"partner-stop-at-matching-start"` comes first.** It is checked before
  `"partner-protocol-refusal"`, since nothing shows which party runs the older
  version.
- **`"partner-protocol-refusal"`: what counts as one.** A
  `PartnerProtocolRefusalError` (`isPartnerProtocolRefusal`,
  `packages/connection/src/failureClass.ts`), which only the sites refusing the
  partner's frames raise: a PSI setup out of ascending order, an unreadable
  response, a terms message missing a required field, or another protocol version
  ([SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)).
  The partner's own abort, a refusal over the linkage terms, and a refusal whose
  fault could be either party's are not among them. The entry does not hold
  whether the refusal was over a version mismatch.
- **`"partner-protocol-refusal"`: a limit.** A refusal of another protocol
  version is met before the key exchange authenticates anything. So whoever
  passes frames between the parties, the signaling server included, can make an
  attempt end in this kind, and can choose which side a live launch names as
  running the older version
  ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#p-256-authenticated-key-exchange), The
  version hello, "A limit.").
- **`"message-write-unconfirmed"` gives way.** A failed-closed handshake keeps
  `"auth"`, and a run the operator stopped keeps `"cancelled"`, whatever write
  either had not confirmed.
- **`"partner-data-unusable"` over a stop.** It is recorded also where the
  operator stopped the run after the exchange completed, since `"cancelled"`
  would lose the warning. The accounting of disclosures holds the run.
- **`"partner-data-unusable"`: the warning stays until a run succeeds.** It is
  read from `recentRuns` (`unusablePartnerDataRun`,
  `apps/web/src/psi/managed/managedRecordLastRun.ts`): the newest entry of this
  kind, where no `"succeeded"` entry is listed above it. A later miss or a later
  failure of any other kind leaves it, a later run of this kind gives it that
  run's date, and a re-invite, an edit, or turning the schedule off leaves it.
  The entry it is read from is kept in the list past the bound
  ([`recentRuns`](MANAGED_EXCHANGE_RECORD.md#record-shape)). While it stays, the
  notification of a missed window says to open the app rather than how to run
  sooner. The schedule is not paused.
- **`"partner-data-unusable"`: a limit.** The export artifact has `lastRun` and
  not `recentRuns`, so a copy imported in another browser has the warning only
  where this entry was the latest when the file was made.
- **`"sftp-server-key-changed"`: what was sent.** A run whose connection dropped
  checks the server's key again as it reconnects
  ([SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#the-browser-sftp-transport)).
  It had signed in by then, so the entry holds `acceptedBefore`, and the page says
  that the run may already have sent data. The list and the notification name the
  failure and send the person to the page. They show neither fingerprint and say
  nothing of what was sent.
- **`"matching-column-blank"` and `"sftp-server-key-changed"`: the live alert.** The
  step follows the settings saved since the run stopped. The columns, the
  fingerprints and what was sent are those the run itself met, and no later run's
  entry replaces them (`settingsStopFailure`).
- **`"sftp-server-key-changed"`: a limit.** Only a key that was read and matches no
  pin is this kind. A key the check could not read is refused too, and keeps the
  kind it had, `"auth"`. A server that presents one of the pins again needs no
  step: the next run signs in.
- **`"no-direct-connection"`: limits.** A side that saw only its channel close
  records `"transport"`. The surfaces name the setting the run had, and do not
  check whether it was changed since. A later recorded run or missed window
  replaces the entry in `lastRun`, and only the run history still names it.
- **`"transport"`: a refused signaling address.** An attended run refused for its
  saved signaling address is recorded as `"transport"`, with no kind of its own.
  The refusal alert, which offers no retry, is shown only in the run that met it,
  and a later visit shows the `"transport"` lines.

### Trusting a refused certificate

A `"refused-partner-certificate"` entry holds `partnerCertificate` where the
refusal was over a fingerprint other than the pin. The refusal of a scheduled
run, which never adopts a certificate, so shows both fingerprints at the next
visit.

- **While the document's pin is still `pinned`.** The exchange's page shows the
  two fingerprints and says to check the presented one with the partner. It
  offers one control, which writes the stored `presented` as the pin
  (`trustManagedExchangePartnerCertificate`), and the operator then runs the
  exchange again. No run makes that write.
- **The control trusts the refusal the page showed.** The write compares that
  refusal with this entry inside the store transaction, and writes the stored
  `presented`, never the shown one, only where both hold the same two
  fingerprints and the stored pin is still `pinned`. A refusal a later run
  replaced therefore writes nothing, and the page then shows the refusal on file.
- **Only from the stored entry.** The live alert and a later visit's both offer
  the control from the stored entry alone, so a refusal whose `lastRun` write has
  not landed offers none.
- **Once the pin equals `presented`.** The surfaces say that the fingerprint is
  trusted and to run the exchange again.
- **Otherwise.** The surfaces name each possible refusal and say to ask the
  partner to check how they sign.
- **A limit: the certificate is not checked.** The trust step stores the
  presented certificate's fingerprint without checking that certificate's
  self-signature or that it names the partner's agreed identity, which the library
  checks only on first contact, as the CLI's
  `alcove config set signing.partner_fingerprint=FINGERPRINT` does. A certificate
  made for another identity then fails at the receipt signature exchange, after
  the exchange's data has reached the authenticated partner.
- **A limit: a later failure replaces it.** `lastRun` holds the latest run only,
  so a later run that fails otherwise replaces a recorded certificate refusal and
  its alert until a run meets the certificate again.

### The other members of an entry

Each is held only by an entry of the kind or outcome its row names. A member
whose value is `true` is admitted only as `true`, and is omitted rather than
written `false`.

| Member | Held by | Value | What it changes |
| --- | --- | --- | --- |
| `oversizedInput` | `"input"` | `true` where the file was over `MAX_CSV_FILE_BYTES` | The list and the notification name that limit and the command-line tool, and the run history names the limit. Without it or `missingInput`, the list and the run history say the input file could not be used and ask to check that it is a CSV file and, if this exchange has a folder, that this app can open it; the notification says it could not be read and asks for a CSV file rather than a spreadsheet |
| `missingInput` | `"input"` | `true` where the folder held no input file | The list and the run history say that there was no input file in the folder. An entry an earlier build wrote for a missing file does not hold it |
| `appNotRunning` | `"missed"` | `true` on an entry the [catch-up on wake](MANAGED_EXCHANGE_SCHEDULE.md#catch-up-on-wake) wrote for a window that passed unattempted, unless the record held no working folder at the wake (that entry has [no alert](#where-a-failure-is-shown) until a folder is chosen or the schedule removed) | The list, the run history, and the notification say that this app was not running during the window. Without it the list and the run history say that the partner did not arrive. The notification says so only where a scheduled attempt found no partner, and otherwise says that the exchange missed a scheduled run window. A limit: the app does not know why it made no attempt, so a computer that slept through the window, and a copy imported after it, read the same |
| `singleColumnInput` | `"terms-shortfall"` | `true` where the file the run-start input guard read came out as one column, the shape a file separated by something other than this record's `csvDelimiter` comes out as | The list, the run history, and the notification state the separator remedy, and without it the agreed-keys one |
| `blankColumns` | `"matching-column-blank"` | One or more entries, each the `name` of a blank column of this party's input and the `type` of the linkage field it gives no value for, with `lastFourOnly`, `true` where an `ssn` column holds only the last four digits; the reader refuses it beside any other type. A column whose name is over `MAX_NAME_LENGTH` characters is left out, and the member is absent where that leaves none | The surfaces name each column and what it lacks, or that it holds only the last four digits, and the exchange's page offers the "May be blank" checkbox for it. Where the names run past 160 characters, the notification gives the number of columns, or for one column no name. Without the member the surfaces name no column, the page offers no checkbox for it, and the step is to correct the file |
| `tooLargeBound` | `"too-large"` | `"partner-ceiling"`, the most values the partner stated it can receive, or `"webrtc-message"`, the bytes one WebRTC message holds, which only an earlier build wrote | The list, the run history, and the notification name that bound, and the notification gives the figure of the second. Without it they name no bound |
| `setUncounted` | `"too-large"` | `true` where the first-round check could not count the set, so no bound was found crossed. A current build then writes no `tooLargeBound` | The surfaces say the set could not be counted and name no bound, even beside a `tooLargeBound` |
| `refusedInRound` | `"partner-set-too-large"`, `"partner-refused-set"` | `true` on every entry a current build writes | The run history states *Not known*. A `"partner-set-too-large"` entry without it states *Terms* |
| `turnKeyFailure` | `"turn-provider-credential"` | The `provider` whose TURN key stopped the run, and the `reason`: `"no-token"` where this browser held no API token for it, or the status (401, 403, or 404) with which the provider refused the key id or token. It holds neither the key id nor the token | The surfaces state that reason, a missing token in the past tense, and its step. Without it, the run history and the notification name both reasons, and the list says only that the key could not be used |
| `partnerCertificate` | `"refused-partner-certificate"` | `{pinned, presented}`, the two fingerprints (`FINGERPRINT_REGEX`) the refusal compared | [Trusting a refused certificate](#trusting-a-refused-certificate) |
| `changedServerKey` | `"sftp-server-key-changed"` | `{saved, presented, acceptedBefore}`: the pins the server was checked by, one or more, and the fingerprint it presented (`HOST_KEY_FINGERPRINT_REGEX`), with `acceptedBefore` `true` where the server had presented a saved key earlier in the same run, or the data exchange had begun | The page shows both sides, up to three of `saved` by name. With `acceptedBefore` it says that the run may have sent data, and without it that nothing was sent |
| `filesIgnoredPastAgeMs` | `"other-run-files"` | A positive integer of milliseconds: the age past which a run ignores every one of the files, where the refusal stated it | The alert and the notification state that age, and without it no wait |
| `noDirectConnectionRelay` | `"no-direct-connection"` | What the run had of a relay: `"turn"`, `"websocket"`, `"left-out"` (the allowed relays left it out), or `"none"` | The surfaces name the relay setting that value needs changed. Without it they read `"none"` |
| `defaultRelayOff` | `"no-direct-connection"`, and `"transport"` where the connection did not open | `true` where the site offers its own relay server and the run left it off | The surfaces say to turn that relay on, whatever `noDirectConnectionRelay` holds. The notification says it for `"no-direct-connection"` alone, since it does not follow `"transport"` |
| `nextRunHeals` | `"storage"` | `true` where the partner saved the next secret first and completed the key exchange under its [previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret), which shows that it keeps one | The standing condition and the list say that the next run can still reach the partner, under the secret this run used, until a later entry records a failed-closed handshake, a failed save without it, or a success. Without it they say the next run may still reach the partner. Both give the re-invite for runs that keep failing |
| `fileHandling` | `"file-handling-mismatch"` | `{setting, thisSideOn, separateFolders}`: the setting the two sides differ on, whether this side has it on, and `separateFolders`, `true` where this side's run used two folders. It names no folder | The surfaces say what differs. Where it may come down to one folder against two, the page names the folders the record holds and the setting to change. Where the record's folders or kept files have changed since, the surfaces say to run again |
| `stoppedAtTerms` | `"cancelled"` | `true` where the operator stopped the run at the question about the partner's changed terms | The run history states *Terms* |
| `matchedRecords` | `"succeeded"` | `{count, reportedByPartner}`: how many records the run matched, as its output gave it to this party: the rows of its result table, zero included, or the count of a count-only run. `reportedByPartner` is `true` where the partner computed the count. Absent where the agreed terms give this party no output | The run history gives the number, and says that the partner reported it where it did |
| `healedCutRotation` | `"succeeded"` | `true` where either side's key exchange used its [previous secret](SHARED_SECRET_ROTATION.md#the-previous-secret): the run healed one cut before the partner saved the rotated secret | The run states the heal note, and the run history states it beside the entry, so that a heal cannot hide a copy of the exchange running elsewhere |

The heal note is the ahead side's on an acceptor and the behind side's on an
inviter. On a record that [runs over SFTP](MANAGED_EXCHANGE_RECORD.md#a-record-that-runs-over-sftp), where
either side can be ahead, both state one note that names neither side, whose step
is to re-invite the partner or ask them to re-invite.

### Entries and readers of another version

**An entry an earlier build wrote** can hold a different kind for the same
failure, and is treated as the state of the kind it holds:

| It holds | For what a current build records as |
| --- | --- |
| `"transport"` | `"partner-refused-terms"`, `"partner-protocol-refusal"`, `"refused-partner-certificate"`, `"partner-stopped-responding"`, `"shard-stalled"`, `"partner-data-unusable"`, `"shared-name"`, `"message-write-unconfirmed"`, `"sftp-connections-refused"`, `"sftp-sessions-cut-off"`, `"sftp-server-sent-too-much"`, `"sftp-sign-in"`, `"sftp-sign-in-key-unusable"`, `"other-run-files"`, `"file-handling-mismatch"`, `"no-direct-connection"` |
| `"partner-protocol-refusal"` | `"partner-stop-at-matching-start"`, `"partner-data-unusable"` |
| `"refused-partner-certificate"` | `"partner-stopped-signing"` |
| `"input"` | `"terms-shortfall"` |
| `"auth"`, or `"transport"` once the data exchange began | `"sftp-server-key-changed"` |

- **`tooLargeSetOwner`.** An earlier build's `"too-large"` entry may hold it
  (`"local"` or `"partner"`). A reader drops it and states the same remedy.
- **`"partner-set-too-large"` without `refusedInRound`.** An earlier build
  recorded a refusal at the terms exchange, before any linkage key moved.

**A reader refuses a value it does not know.** A record written before a value
was added to either enum still reads. An artifact with an outcome or kind the
reader does not know is refused whole rather than read with the value dropped.
What follows for `schemaVersion` ([Versioning](MANAGED_EXCHANGE_RECORD.md#versioning-a-stored-record-is-migrated-on-read)):

- **A value added to either enum** after production served a version moves it,
  since that version's reader refuses the value and would call the record
  unreadable rather than a newer version's.
- **A member an older build would read past and lose state by** moves it too.
- **A member whose absence only gives worse advice** does not:
  `singleColumnInput`, `missingInput`, `appNotRunning`, `tooLargeBound`,
  `setUncounted`, `filesIgnoredPastAgeMs`,
  `noDirectConnectionRelay`, `defaultRelayOff`, `blankColumns`,
  `fileHandling`, `stoppedAtTerms`, `matchedRecords`, and
  `nextRunHeals`. A build that does not know one states what every build
  states without it, or, for `nextRunHeals`, names the re-invite.
- **`refusedInRound` is outside that reasoning.** A build that does not know it
  reads past it and states that nothing was disclosed.
- **`healedCutRotation`.** A build that does not know it reads past it and shows
  the run as an ordinary success.

### What drops the entry

A successful run replaces `lastRun` with a `"succeeded"` entry. Two recoveries
remove it:

- **A re-invite**, in the same rotation transaction that advances the fresh
  secret, since the re-invite is the recovery for the failure the entry recorded.
- **An apply of a partner's terms change**, which drops a `"terms-change"` entry
  for the same reason ([A refused terms change](#a-refused-terms-change)).

### What repeated misses say

At two consecutive misses the list, the exchange's page and the notification
state the repeated misses (`repeatedMissCoordination` in
`apps/web/src/psi/managed/managedFailureCopy.ts`). `consecutiveMisses` counts
every miss alike, so the cause comes from
[`missCauses`](MANAGED_EXCHANGE_SCHEDULE.md#the-schedule-object). The first of
these that holds decides the words:

| `missCauses` | What the surfaces say |
| --- | --- |
| `notRunning` is one or more, and at least `partnerAbsent` | For how many of them this app was not running, and the steps that keep it running |
| `partnerAbsent` is two or more | The two schedules most likely open different windows, and how to compare them |
| Neither, or absent | Where the page lists what an unattended run needs |

Each opens with the number of missed runs, and none calls them consecutive,
since a window that failed can lie between them. The notification's tag names
the cause, so a later miss is notified only where the steps change.

A limit: catch-up reads `lastRun` alone, so where the app stopped inside a
window after an attempt, and a by-hand run was recorded before the next wake,
that window counts as one this app was not running for.

### Which entry the store keeps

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

## The columns and cleaning a completed run saves

An exchange whose stored document states no `metadata`, no `standardization`, or neither takes what is missing from its input file at each run, so a file that gains a column can change what is matched on. A completed run, attended or scheduled, over WebRTC or SFTP, stores what it used in their place (`saveManagedRunColumns`, `apps/web/src/psi/managed/managedRunColumns.ts`).

**What is stored.** The blocks the command line saves by the same code (`missingBlocks`, `packages/standardization/src/columnSettingsToSave.ts`; [DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#columns-a-run-saves)), from the settings the run itself prepared its input with:

- Only a block the document lacks is stored, and what it states is never changed. Unlike a command-line run, a run adds no entry to a stated block: a column found by its name beside one ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#a-field-no-stated-column-serves)) is looked for again by each run.
- Where the dates of a column do not show their layout, the columns are stored and the cleaning is not, until a run over a file that shows it ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#saving-the-cleaning-of-dates)).
- The names and types of columns and the cleaning steps are stored, and no value of a row. The linkage terms are not written.

An exchange exported to the command line or backed up afterwards holds the stored blocks, as both copy the document.

**When nothing is stored.** After a run that failed or was stopped, and after one that this party knows matched no record, which a wrong column can cause. A run that gives this party neither a result nor a count stores the blocks, since it cannot know.

**A change made during the run.** The write compares, in its own transaction, the `linkageFields`, `linkageKeys`, `metadata`, `standardization`, and `includeOwnColumns` of the stored document with those of the document the run read (`applyManagedExchangeColumnSettings`). Where one differs, nothing is stored and the change stands. A change to anything else is kept beside the blocks stored.

**What is said.** The run's page shows, as information, what was saved, the column of each field a linkage key reads, and, where the terms name this party, that **Change columns and keys** on the exchange's page changes them. It shows a warning for dates that kept the cleaning from being stored, with the layout they were read in, and for a write that failed, with the reason. Such a failure leaves the run complete, and the next run tries again. A scheduled run writes the lines to the diagnostic log and keeps them for the next visit, in `columnNotes` ([The parked results of a scheduled run](#the-parked-results-of-a-scheduled-run)). Column names and the field names of the terms are escaped once, where a line is shown.

## A refused terms change

A partner whose linkage terms changed since the last run is met at the terms exchange ([TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)); the run hands the library an `onTermsChange` (`managedTermsChangeHandler`, `apps/web/src/psi/managed/managedTermsProposal.ts`) and the library states the change as a `TermsDelta`. What is written depends on who is there to answer:

- **Attended, accepted.** The record's `exchangeFile` takes the partner's terms in one field-scoped store write (`persistManagedRunTermsChange`, through `applyManagedExchangeTermsChange` in `managedRecordTerms.ts`), awaited before the run continues, so before any key or payload moves. The write is made only while the stored record holds the terms the run ran; where an operator's terms write moved the record past them, it writes nothing, the operator's write stands, and a run that can continue goes on. The apply below is also written only while its result is the document the question was made from (`sameManagedTermsDocument`). Where the apply writes nothing, the run keeps the proposal and refuses as an unattended one does, and its message states that the exchange changed after the question. Where the run can continue (`TermsChange.continuable`), the write is the command line's attended one: `linkageTerms` becomes the library's adopted terms, whose `payload.receive` is the partner's send set, and `expectedPartnerDeduplicate` is left as it was. Where it cannot -- a change to terms the run was prepared under, or to the partner's `deduplicate` -- the write is the apply below, and the library then refuses the run; the run's bookkeeping records nothing for it, since nothing about the exchange failed and the next run holds the new terms.
- **Attended, not covered.** Where the write would be the apply below, the change is first weighed over the input file this run reads ([The columns a terms change matches on](#the-columns-a-terms-change-matches-on)). Where it cannot be accepted, there is nothing to answer: the run keeps the proposal as an unattended one does before it asks, so a tab closed on the question loses nothing. The question then states the reason, and whether the terms were kept for the page, and only stops the run. Whatever the answer, the run refuses.
- **Attended, declined.** Nothing is written. The run refuses with a `TermsChangeRefusedError` and records a `"terms-change"` failure. A stop withdraws an unanswered question, which refuses the same way, and the run records `"cancelled"` instead, whether or not the change could be accepted. Where the person's answer is what refuses the run -- a no, any answer to a change that cannot be accepted, or a yes the store did not take on -- a stop after it leaves the record `"terms-change"`, and the page shows that failure.
- **Unattended.** The run keeps the partner's terms as the record's `termsProposal` local sibling ([The backup and import markers](MANAGED_EXCHANGE_CUSTODY.md#the-backup-and-import-markers-local-siblings-never-in-the-artifact)), replacing an earlier one, refuses with a `TermsChangeRefusedError`, and records a `"terms-change"` failure, which earns a [between-visit notification](MANAGED_EXCHANGE_RECORD.md#the-between-visit-notification-opt-in). A proposal the store does not keep leaves the refusal standing, its message stating the store failure.

**Applying a kept proposal.** The next visit shows the kept change with Accept and Decline, both offered while a run is in flight. Accept takes no lock -- a run in flight runs the terms it read when it took the [run+rotate lock](MANAGED_EXCHANGE_CUSTODY.md#the-secret-is-a-linear-resource), its own terms writes leave the applied ones stored ([Single-owner invariant](MANAGED_EXCHANGE_CUSTODY.md#single-owner-invariant)), and the next run holds them -- reads the stored proposal again, and applies that one only where its `proposedAt` is the one the operator reviewed, compared once more inside the transaction that writes the record; no proposal stored, or another one, refuses and writes nothing, and the one stored stays. The write compares the stored secret with the one the record held when the proposal was read, and refuses without writing where a run's rotation or a re-invite replaced it since ([Single-owner invariant](MANAGED_EXCHANGE_CUSTODY.md#single-owner-invariant)). It is applied only as the panel showed it, over the input file where it was decided over one ([The columns a terms change matches on](#the-columns-a-terms-change-matches-on)). It then writes, in one write, this party's own `metadata` and `standardization` under the new terms as that section states; `linkageTerms` derived from the partner's terms as an acceptance derives them (`deriveAcceptedLinkageTerms`), keeping this party's `identity` and `deduplicate`, with `payload.receive` the partner's send set; and `expectedPartnerDeduplicate` the partner's stated `deduplicate`. A `lastRun` holding a `"terms-change"` failure is dropped in the same write, as a re-invite drops the failure it recovers: the change it refused is the one applied. The proposal is removed in the same transaction. The connection, the schedule, and every other setting are left as stored. Decline removes the proposal reviewed, refusing where another one is stored, and writes nothing else, so the next run refuses the same way until the partner's terms match the record's again.

**What the surfaces show.** A `"terms-change"` failure is shown from two stored facts alone: the `lastRun` kind and whether a proposal is stored. With one, the run surface's alert, the saved-exchanges row, and the between-visit notification state that the partner's terms and this party's differ, not who changed them, since the record keeps no earlier agreed terms to tell, and point at the exchange's page to review them, since Accept may not be offered there. Without one -- declined at the question or on the panel, not kept, or dropped as invalid -- they state that the run did not take the partner's terms on and that the next run the operator starts asks about them again, and name no Accept control. They do not say that the terms were declined, which the two facts do not tell. The run surface's alert gives the plan both parties read first ([TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)).

**The matched-key setting.** Either write drops a stored `includeMatchingKey` where the terms it stores leave this party no key to name, as [a terms update](#a-terms-update) does. The question an attended run asks and the kept proposal's panel then state that taking the change on turns the setting off, and why; the alert after an accepted change the run cannot continue under states that it was turned off. Both statements are worked out from the record as read when the run started or the panel loaded, so a setting turned on after that point, during the run or in another tab, and then dropped by an accepted change is turned off without a statement; the saved exchange's settings show it off.

**Clearing.** A successful run removes any kept proposal, best-effort: terms agreed on with the partner leave nothing a proposal could still take on, and one left behind is one the operator can still decline. So does an attended run that accepted the change.

Neither write changes the secret, the connection block, or the schedule, and neither moves the record's `schemaVersion`: the proposal is a sibling rather than a record member, and the `"terms-change"` kind is in `alcove-managed-exchange/v4`, the version `0.9.0-beta.1` shipped. A failure kind added later falls under the [version rule](MANAGED_EXCHANGE_RECORD.md#versioning-a-stored-record-is-migrated-on-read).

## A terms update

A runnable record changes its own terms between runs and tells its partner through the same terms update `alcove terms update` makes, and applies a partner's update as `alcove terms apply` does ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#terms-update)); the code is `apps/web/src/psi/managed/managedTermsUpdate.ts`.

- **The columns this party sends.** Offered where the document declares `metadata` and its terms send payload (not `psi-c`, and `output.shareWithPartner` true). The operator chooses which of the declared columns are sent, whatever their `role` and whether or not a linkage key reads them. A `role: linkage` column is shown as sent or not sent as its `isPayload` says, so it is never sent unless it was already or the operator chooses it. Once changed, its stored `role` stays `linkage` and only its `isPayload` changes, so a run matches on a column no longer sent as before, and the shared-value screens still count people from a first name or date of birth column ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#counting-distinct-people)). One field-scoped store write (`persistManagedExchangeSentColumns`, through `applyManagedExchangeSentColumns` in `managedRecordTerms.ts`) sets each changed `payload` or `ignored` column's `role` and `isPayload` to `payload`/`true` or `ignored`/`false`, and an `identifier` column's `isPayload` to `true` or `false` with its `role` kept, as the setup's column step does, and restates `linkageTerms.payload.send` from the edited metadata (`termsStatingDeclaredPayloadSend`), so the next run states the new set. A column left out by one save and sent again by a later one is listed without the description it had, and the list can stand in another order than before. The page passes the write only the columns the operator changed, each as sent or not sent, and every other column is left as stored; with no column changed, nothing is written. The page also lists, unsent, the named columns of the input file that `metadata` does not declare: from the header of the working folder's input file, read when the page opens and each time its window gains focus, or, where that file cannot be read, from the header of a file the operator chooses. That read (`readManagedInputColumns`) stops at the header and keeps no row value. A header holding none of the columns `metadata` declares lists none of its own, and the page says so instead. The same write adds each one chosen to send to `metadata`, with the `type` inferred from its name, `role` `payload`, and `isPayload` `true`, before it restates `payload.send`; one not chosen is not written. An undeclared column a `standardization` entry names as its `input` is listed as used to match, and its choice is not offered. The write is refused, with nothing written, where the stored document does not offer one of them; the page then reads the record again and says the choice was not saved. It takes no lock: a run in flight states the set it read when it took the [run+rotate lock](MANAGED_EXCHANGE_CUSTODY.md#the-secret-is-a-linear-resource). The secret, the connection, `expectedPartnerDeduplicate`, and the bookkeeping are untouched.
- **What this party matches on.** The operator changes the linkage keys, strategy, and `deduplicate`, and the columns the fields are read from, as [Changing what an exchange matches on](#changing-what-an-exchange-matches-on) states.
- **Making the update.** The update is composed from the stored `linkageTerms` and `metadata` by `@alcove/exchange-file`'s `termsUpdateFor`, the function `alcove terms update` composes it with, and encoded under `sharedSecret`, so a record and a command-line configuration holding the same terms, metadata, and secret make byte-identical updates. Nothing is written, and no lock is taken: an update made while a run is in flight is made under the secret that run then rotates, so the partner's apply refuses it as `partnership` once the run completes, and a new update is made. The update is shown in the copy row an invitation code uses, not downloaded.
- **Applying a partner's update.** The pasted text, with whitespace removed, is decoded under `sharedSecret` by `@alcove/exchange-file`'s `decodeTermsUpdate`, and refused on the check that fails: `format`, `partnership` (made under another secret: another exchange, or one a run has since rotated), or `authentication`. It is then refused as `own-terms` where the update's `identity` equals the record's own `linkageTerms.identity` -- the check `alcove terms apply` makes, since applying one's own update would swap this party's side of the terms for the partner's -- and passed through the terms-update write (`applyManagedExchangeTermsChange`, its `update` scope), the `apply` write of [A refused terms change](#a-refused-terms-change), which derives this party's terms from the update's through `@alcove/standardization`'s `deriveAcceptedLinkageTerms`, as `alcove terms apply` does. It is refused as `not-runnable` where that derivation refuses the update's terms -- `psi-c` terms outside the count-only shape, a `deduplicate` no implemented strategy matches, an element transform that does not compile, or derived terms that are not a valid terms document -- and as `not-applicable` where the record that write produces fails the record schema. It is then refused as `not-runnable` where a run under the terms that write stores, beside the `metadata` and `standardization` it stores with them, would refuse before it sends anything: `@alcove/exchange`'s `assertTermsRunnable`, the check `alcove terms apply` makes before its write, refusing count-only terms beside metadata that transmits a column, a standardization that does not match the terms, an algorithm, `deduplicate`, or fan-out this build does not implement, and a transform step that does not compile. Either `not-runnable` refusal shows the library's message naming the rule, the one `alcove terms apply` prints for the same update. An update that passes is shown as [The columns a terms change matches on](#the-columns-a-terms-change-matches-on) states under "What the review shows", and Accept is offered only as that section states. On Accept, the stored record is read again, with no lock taken, and checked again, so an update a run's rotation or a re-invite has since overtaken is refused there as `partnership`; the write compares the stored secret with the one that read holds, and refuses as `partnership` without writing where it was replaced between the read and the write. It is written through that same write (`persistManagedExchangeTermsChange`) only where the delta `@alcove/exchange`'s `compareTerms` finds between the record's terms and the update's, holding the partner to the record's `expectedPartnerDeduplicate` as a run does, and whether the write turns off `includeMatchingKey`, still equal the ones it was read with, and the document it stores is the one shown, and refused as `changed` otherwise; it is refused as `columns` or `input-changed` as that section states. Where the stored document sets `includeMatchingKey` and the terms the write stores leave this party no key to name (`@alcove/linkage-terms`'s `matchingKeyUnavailableReason`), the write drops `includeMatchingKey` with the terms, as every `applyManagedExchangeTermsChange` write does, rather than failing the record schema; the shown change states that accepting turns the setting off, and the notice after Accept states that it was turned off. A stored terms proposal is then dropped, best-effort, since the partner's newer terms answer it. Every refusal writes nothing.

An update is neither made nor applied for a record whose `expires` has passed, or whose terms name no `identity` (absent, blank, or the `alcove init` placeholder, through `@alcove/linkage-terms`'s `unnamedPartyIdentity`), as `alcove terms update` and `alcove terms apply` refuse an expired key file and an unnamed identity. One function, `managedTermsUpdateRefusal`, decides both; the page withholds both controls on it, and the make, the read, and the apply re-evaluate it at the time of the call. The record's `schemaVersion` does not move: the column choice and the apply change values of fields the record already holds.

## Changing what an exchange matches on

This party's own change is new values for `linkageFields`, `linkageKeys`, `linkageStrategy`, and `deduplicate`, with the column choices of [Choosing the columns](#the-columns-a-terms-change-matches-on) (`apps/web/src/psi/managed/managedMatchingEdit.ts`). It then takes the path a partner's changed terms take, as the `own` scope of `applyManagedExchangeTermsChange`. The exchange's columns and cleaning are not converted for editing, so any document a run accepts opens as stored, one whose cleaning reads a column of another type included.

**The keys.** Keys that are all built-in ones, as this exchange's fields are named, open as the invitation's guided list, at the most precise built-in rule choice that has them all, with the built-in rules the terms leave out turned off. Any others open as keys written by hand. A built-in key reads, among several fields of one type, one the stored keys read before one they do not, and then the one named for its type. Adding a thing to match on turns on the built-in keys that it makes possible beside the things already matched on. Stopping one turns off every listed key with an element that reads it (`withManagedFieldStopped`), and leaves the keys in the list. A key that names the field only in its `condition` stays as it is, and a field that only conditions read cannot be stopped.

**The fields.** A field the keys read is stated as it was stored, or, where the stored terms had none of its type, as the built-in terms declare it. A stored field that the keys stop reading is dropped, and its `standardization` entry with it. One that no stored key read stays. A field that the keys newly read gets the one column of the input file whose type fits it, by `metadata` or, for a column `metadata` does not name, by its name. Where there is none, or more than one, the operator chooses.

**What is stored.** The new terms, `metadata`, and `standardization`, in one store write, with `includeMatchingKey` dropped where the new terms leave no key to name. The two blocks are set as [What the document takes](#the-columns-a-terms-change-matches-on) and "Choosing the columns" state, so a field the operator leaves alone is read from the same column under the same cleaning, and a change undone before the save gives the stored document. A key edited in expert authoring that has the name of a stored key and the same effect, as [What the review shows](#the-columns-a-terms-change-matches-on) lists it, is stored as the stored key is written (`packages/standardization/src/linkageKeyEffect.ts`), so a switch turned on and off again, or a transform added and removed, changes nothing. In the step editor, emptying a text box or a list removes the parameter (`emptiedParamValue`), so text typed and cleared, or a list entry added and removed, changes nothing either. A text box or a menu whose parameter is not stated names under it the default the step uses, where the parameter has one other than the empty text. A text parameter the step can state as empty, and that was empty when the editor opened, is stated as empty again. The step editor does not remember this once it is closed: where such a parameter was typed over, the editor closed and opened again, and the box then emptied, the parameter is removed, which is a change to save. One the step cannot do without, such as `split_on`'s `delimiter`, is marked until it is filled. One exception. Where no cleaning is stored and the full SSN is matched from a column declared as its last four, that column is declared as the SSN, and the last four are then taken from it by the SSN's cleaning. Every other part of `linkageTerms`, `payload.send` included, `expectedPartnerDeduplicate`, the connection, `sharedSecret`, `schedule`, the working folder, `lastRun`, and a kept proposal stay as stored.

**What differs from a partner's change.** The input file is always read, and the change can be saved only where a run under the resulting document would take that file by its columns, whatever was changed. A matching column with no usable value does not stop the save; what its line says is stated under "Counting the usable values" in [The columns a terms change matches on](#the-columns-a-terms-change-matches-on). The layouts of every date the keys read must be read first. The summary names a field read from another column or in another date layout, and says of a new key order, or of new keys that run before kept ones, only that the page lists the order.

**What is checked at the write.** What a partner's change is checked for, and that the stored document is the one the change was made to (`sameManagedTermsDocument`), so a save cannot undo a change it did not show, even where both lead to the same document. The write compares the stored secret too. A refused save writes nothing, and the page keeps the edits unless the stored terms changed. While a save runs, the section takes no edit. No lock is taken.

**A newer stored exchange.** Where the page reads stored `linkageTerms` that differ from the ones the section was opened on, the section opens again on the stored ones: the edits are cleared, and the page says so. `payload` is left out of that comparison (`sameTermsBesideColumns`), since saving the columns this party sends, and a run, set it. Where only `payload` or a part outside `linkageTerms` changed, the edits stay, are made to the document as it now is, and nothing is said.

**What a run does until the partner applies it.** Saving tells the partner nothing: the operator makes a terms update and sends it. Until the partner applies it, a run stops on both sides at the terms exchange, with terms and a refusal the only messages sent. The responder, which the other's terms reach first, answers or keeps them as [A refused terms change](#a-refused-terms-change) states, so the changing party can be asked to take its partner's old terms, or keep them as a proposal. A change of `deduplicate` alone stops a run only where the partner's record holds an `expectedPartnerDeduplicate` that differs; elsewhere the run completes under the new value. `apps/web/test/unit/psi/managedOwnTermsRun.test.ts` holds each case. A change of columns or date layouts alone changes no terms, and a run goes ahead under it.

**Limits.** One field can be added for each type: a second field of a type already declared, such as a maiden name beside a last name, cannot be. The section is not offered where a terms update can be neither made nor applied.

## The columns a terms change matches on

A partner's changed terms applied between runs, from a terms update or a kept proposal, or by an attended run they stop, and [this party's own change](#changing-what-an-exchange-matches-on), pass through one decision (`decideManagedTermsChange`, `apps/web/src/psi/managed/managedTermsDecision.ts`), so every route makes the same check and stores the same document. It covers the `apply`, `update`, and `own` scopes of `applyManagedExchangeTermsChange`; a change a run continues under leaves the linkage fields and keys alone and is written as above.

**When the input file is read.** Where the new terms' `linkageFields` or `linkageKeys` differ from the stored ones, or the change is this party's own, and on no other change. The file is the working folder's input file, its grant queried and never requested, read when the review opens and each time the window gains focus; where it cannot be read, or leaves a column unnamed while the document declares no `metadata`, the operator chooses a file, which is not stored. An attended run weighs the change over the file it already read. The decision keeps the header's column names, the date layout of the column dates of birth are matched on, inferred as a run infers it ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#date-format-inference)), and, for each date of birth the new keys read, the layouts that parse the most of its column's values, and no row value (`readManagedInputHeader`). Where the stored `standardization` states a layout for that column that parses as many of the values, that one is kept. Which columns' dates are needed follows from the header and the columns chosen. Where the dates held lack one of them, the file is read again, and the change cannot be accepted until they are read; a read that ends without the dates then needed is dropped and made again.

**Counting the usable values.** With the header, the review reads the file's first 1,000 records (`readManagedInputForReview`), and each line whose column is in the file says in how many of them a run would find a usable value (`managedFieldCounts`, `apps/web/src/psi/managed/managedFieldCounts.ts`):

- **What is counted.** The values of the line's own column under the cleaning of the document accepting would store, or, where it states none, the built-in cleaning a run applies, with the date format a run infers for the column that document reads dates of birth from, through the counter the accept and invite screens use (`createFieldCoverageAccumulator`). The count says whether it is over the first 1,000 records or all of a shorter file. A column whose cleaned values are all empty counts as having none, as it does at a run.
- **When it changes.** The records are kept in memory while the review is open, so that a choice is counted again without reading the file, and are dropped when it closes. They are replaced whenever the file is read again. A count is computed with the line it is shown on, from the same read of the file, so it is never of an earlier choice. Where the dates of a chosen column are still to be read, the line has no count until they are.
- **What it decides.** Nothing. A line with no usable value says so and says to check the column, and also the date format where one can be chosen. Where the count is over the whole file and a run would stop for that column, by the run's own rule for a blank column (`blankMatchingColumns`, asked through `blankFieldStates`), the line also says that a run with this file will stop: not where `allowedBlankColumns` names the column, nor where only a key's condition reads the field. Accept is offered as without it, and the check at the write does not compare it. Only the number is shown. No value of a record is shown, logged, or stored, and neither is the count stored.
- **Where there is none.** A file whose first records cannot be read, or that has no record, gives no count, and the review is otherwise the same. An attended run's question has none.

The count has these limits. A column that is empty only later in the file is not caught. Two date formats that the same dates fit, such as `03/04/1990`, give the same count. The counter reads one record at a time, so it counts a value that a shared-value screen or a rule of a linkage key drops later. Nor does it apply a cleaning entry's `nullIfLastName` rule, so a first name that the rule drops beside a listed last name is counted. A cleaned date of birth of 1 January is counted, though no key element reads one ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#filler-dates)). A blank cell counts as usable where the field is read with no cleaning step to drop it and another record has a value.

**What the document takes.** Beside the new `linkageTerms` and `expectedPartnerDeduplicate`, `managedCleaningUnder` (`managedTermsColumns.ts`) sets this party's `standardization`:

- An entry stays as stored, or is removed, by the rule the command line follows too ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#what-applying-writes), The cleaning that stays).
- Where the document states `standardization`, a field the keys start to read gets the built-in cleaning ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md)) of the column a run reads it from, with the date layout above. Where the document states none, none is added.

- Between runs, the columns a run over the same file finds by their names ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#a-field-no-stated-column-serves)) are added, `metadata` after the stored entries and, beside a stated `standardization`, with their cleaning. They are listed with the others, and accepting stores them. A date of birth found beside a stated `standardization` is added once its dates are read.
- Where the document states neither `metadata` nor `standardization`, `metadata` becomes the columns a run over the same file under the new terms saves ([The columns and cleaning a completed run saves](#the-columns-and-cleaning-a-completed-run-saves)), and no `standardization` is added: the next completed run stores it.

Otherwise `metadata` is left as stored, except as a column the operator chooses below changes it, and no column is chosen by a name in the partner's terms. Nothing of this is stored before the operator accepts.

**Choosing the columns.** The review lists each field the new keys read, with the column a run under the resulting document reads it from and, for a date of birth, its layout (`managedFieldLines`, `managedTermsFieldChoices.ts`). A field the change adds or keeps under another type, or one whose column the file lacks, comes first. The operator can change each, whether or not the document states a column. Without a file, no column is listed and none is assumed. The choices are one state, at most one for each field and in no order, and `managedOwnSideUnder` makes them all at once on the stored document, writing for each the one field it is for:

- **Its cleaning.** Where the document states `standardization`, the field's entry takes the chosen column as its `input` and keeps its steps. Steps that are the built-in ones for a column of another type become the built-in ones for this column's type, and a date takes a layout that parses the most of the column's values. A field that was read from no column gets the built-in cleaning. Where the document states none, none is added.
- **Its column.** Where the document states `metadata`, a column it names under another role becomes a `role: linkage` column, and one it does not name is added as one with `isPayload` false. The column a field was read from is set to `payload` or `ignored` where a field would otherwise still be read from it. Whether each stored column is sent stays as it was, so a choice changes nothing that is sent: where a choice changes a column stored as `ignored`, which is not sent whatever its `isPayload`, the column is written with `isPayload` false.
- **What is offered.** The choices fit where every field a key reads is then read from the column chosen for it or, with none chosen, from the one it was read from. A column is offered for a field only where the choices with that one among them fit, so a choice changes its own line and no other. The columns left out are not listed. The review says that there are some on a line with no column, and on a line whose stored column the file lacks it says to rename the right one to that column's name. One column can supply several fields, such as a Social Security number and its last four digits.
- **"Not in my file"** is offered only for a field that a key's `condition` alone reads, and only where the document can then read it from no column. Otherwise the review names the column that would be read in its place. A column a run would find for the field by its name is stored as `payload` or `ignored`, not sent, so that no later run takes it.
- **A choice that no longer fits**, because the file was read again and changed, is cleared: one whose column the file lacks, or, where the others then do not fit together, each choice of a column. The line is read as if it had not been made and names the cleared choice until another is made for the field.
- **A date layout** can be chosen where the document states `standardization` and either more than one layout parses the most of the column's values, or the stored one parses fewer than another does. The review then says that not all the dates are written in the stored layout, and the stored entry stays until a layout is chosen. Where no layout can be chosen and more than one fits, the review says to write the dates as `YYYY-MM-DD`.

A field the operator leaves alone writes nothing: with no choice made, the document is the one the two bullets above give, its stored entries unchanged. Choosing the column that labels the results' records ends that, as its `role` is then `linkage`, and the review says so.

Whether the partner receives the chosen columns follows the terms: a run sends them only where `output` gives the partner the result and the algorithm is not `psi-c` (`payloadSendStatedFromMetadata`). Where the new terms change that, the review and the question of an attended run name the columns the partner starts or stops receiving (`managedSendingChange`). Without `metadata`, a run infers the columns and sends none of them, so the review states none as sent.

**What the review shows.** The command line and the console show the same sentences ([CLI_STDOUT_LINES.md](CLI_STDOUT_LINES.md#the-summary-of-a-terms-change)). The stored `linkageTerms` and the ones accepting would store are compared part by part (`termsChangeSummary`, `packages/consent/src/termsChangeSummary.ts`), and each part that differs has a sentence:

- **Added**, **Removed**, and **Changed** list each linkage field and linkage key that differs. A field is paired by its name and type, and a key by its name. A key under a new name is stated as renamed only where one key of each document, and no other, matches on the same; anything else is one removed and one added. A changed part states both values. A field's constraints or a key written differently with the same effect -- for a key, an element `name` equal to its `field`, an empty `transform`, a step's empty `params`, a parameter stating the default a step takes without it, such as `include_original: false` for `split_on` or `algorithm: soundex` for `phonetic`, or an empty `values` for a `null_if` with no `value` -- are stated as that.
- What this party sends, what it receives, and who gets the results each state what changes, or that nothing does. What this party sends is `managedSendingChange` and any difference in `payload.send`. Each column is in one of those sentences, chosen by whether a run sends it before and after as well as by whether the terms list it, so a column the partner starts to receive is never said not to start. A column the new terms ask for that a run does not send, and one a run sends that they do not ask for, is stated even where the stored terms and columns already stood so; that alone counts as no difference. Where the new terms state no list of what this party receives, the review says that the next exchange takes whatever columns the partner sends. Whether the terms ask for a column is read from the new list alone, and where the new terms state no list, the review says that once and otherwise states only what a run sends. A column added to or removed from a list is stated with its `description`, where it has one.
- Every other member that differs is stated under "Other terms", with `expectedPartnerDeduplicate`. Where the record holds no value for that one, the review states the partner's and counts it as no difference. The order of `linkageFields` is compared by field name, and is stated to differ where a name both documents list has another place among them or comes after a name only the new one lists. A field that changes its type alone keeps its place, so no sentence on the order is added.

In the summary the partner's text is redacted, escaped, cut at the display length, and put in quotes. Where a value is cut or redacted, or the two values read the same once shown, the sentence says that part of the change is not shown. One such difference is not said: a parameter its function does not read, changed in a way that reads the same once shown (a number written as the same digits in text, for one), in a key that another change also touches.

The new terms are shown as an invitation's terms are, by the same component, closed at first. They are redacted and escaped there, and only the names of `common_id` fields are put in quotes.

That view leaves out the terms' `version`, `identity`, and `date`, the `description` of a payload column, the values of a field's `exclude` (it counts them), an `allowedCharacters` that is the built-in one, constraints that limit nothing, a `cascade` strategy, an element's own `name`, the name of a field that is not a `common_id`, and requested columns past the display bound, and it shows `payload.send` as the columns this party's run sends rather than as the partner's terms list them. The summary above it states every change to those, apart from the excluded values past the display bound, which it counts, and, for a field added or removed, a built-in `allowedCharacters` and a constraint that limits nothing.

An attended run's question shows the same, of the document the run stops for or continues under (`managedRunTermsChanged`). For terms the exchange cannot take, which give no document to compare, the display is the run's own (`termsDeltaSections`).

**When it can be accepted.** Accept is offered only where a run under the resulting document would take the file by its columns, or where the change leaves the linkage fields and keys as they were. The first is decided by the functions the run decides it with: `decideLinkageTermsVerdict` for the columns matched on, `missingDeclaredPayloadColumns` for the columns `metadata` declares as sent, and then the run's own preparation over the file's columns and no row (`prepareManagedRerunExchange`). A change that leaves the fields and keys as they were reads no file. Otherwise the review names each field a linkage key reads that has no column, as its line names it, and each column declared as sent that the file lacks, or states that a key drops every record by a rule of its own. A date of birth that only a key's `condition` reads needs no column: every record of this party then counts as lacking the date ([Keys with a missing-field condition](PROTOCOL.md#keys-with-a-missing-field-condition)), and the review says that no column is in use for it, not that the file has none, naming the field as its line does where a key reads another date of birth. Terms no run accepts (`assertTermsRunnable`) are not offered, and the review shows the rule they break. The text above the change names Accept only while the control is shown (`termsLead`). For a field with no column the review says to choose one from the list, and names asking the partner for terms without the field. A file with none of the columns the exchange matches on -- none of its declared ones or, without `metadata`, no recognized linkage column and no column its `standardization` reads -- is stated to be the wrong one instead.

**What is checked at the write** (`applyManagedTermsDecision`). A decision that cannot be accepted is refused as `columns`. One made over the input file reads the file again, and is refused as `input-changed` where the file cannot be read, or its columns or date layouts are not the ones decided over; a change to its rows that leaves these as they were is not. The terms, `metadata`, and `standardization` are then written in one store write, which computes the document again from the stored record inside its transaction and refuses where it is not the one shown (`sameManagedTermsDocument`: `linkageTerms`, `metadata`, `standardization`, `expectedPartnerDeduplicate`, and `includeMatchingKey`). Every refusal writes nothing, and a refused proposal stays stored.

**Limits.** A document that states no `standardization` offers no choice of a date layout: a run infers it from the file. An attended run offers no choice and stores no column found by its name: it stops, and the choice is made on the exchange's page over the terms it kept or, where they could not be kept, over a terms update. The decision reads which columns the file has, not whether their values can be used: a column whose values yield nothing to match on is refused at the next run, before it connects, as `"matching-column-blank"`. The check at the write does not cover a file replaced after it: the next run checks its own input before it connects, and records a `"terms-shortfall"` failure where a key has no column.

## The standing condition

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
  [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#a-standing-condition-outlives-the-run-that-raised-it)).
  It clears only the condition whose `since` the page showed; where the stored
  record holds another one, nothing is written and the page shows that one;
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
([Derived, never stored](MANAGED_EXCHANGE_RECORD.md#derived-never-stored)), a window after a one-sided
persist failure finds no partner, recorded as a no-show, or fails closed at the
handshake where the two do meet.

## The suspected-compromise answer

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
- **A run past that point goes on**, and the page says so while it does. Where
  the operator stops it once its data exchange began, the page shows that
  columns may have been sent, beside the advice. A run in another window or
  tab, or in the installed app, is not reached.
- **A run pressed but not yet started is not stopped.** One still in its network
  check or folder permission prompt starts after the answer, and its start takes
  the advice off the page.
- **No scheduled attempt follows.** A scheduled attempt reads the record again
  before it connects, and the write that removes the schedule starts before the
  stop, so the answer stops the attempts after the one in progress as well as the
  windows after it.

## A record an earlier build put on hold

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

## A re-invite while a run is in flight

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

An edit of the exchange takes no lock, so one can land in another tab while the
invitation is being composed. **The invitation handed over and the stored record
name the same connection.** The write that stores the fresh secret compares, in
its own transaction, the stored record with the one the invitation was composed
over: the document with its connection and terms, the relays, the registrar, the
signing identity and `tokenMaxAgeDays`. Where they differ it writes nothing, the
invitation is dropped before anything shows it, and another is composed over the
edited record under the same lock. After five compositions, each followed by an
edit, the re-invite fails and the record keeps its secret
(`reinviteManagedExchange`, `managedReinviteDriver.ts`). An edit made after the
write is not covered: the invitation then names the connection as it was.

## The parked results of a scheduled run

A run with nobody present builds the same results file an attended run builds and
has no one to hand it to. The run **writes** the file into the working folder it
read its input from (`workingDirectoryHandle` under [Persisted across
runs](MANAGED_EXCHANGE_RECORD.md#persisted-across-runs)); whenever that grant or write does not hold, it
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

**An attended run writes the same files and parks nothing.** An attended run of
an exchange holding a grant writes its results and its signed receipt into the
folder through the same writers, under the same names, with the same
queried-never-requested permission: the write follows the run, past the gesture a prompt would need. It still offers
the downloads, and its completion surface states where the files went or why one
did not land. It leaves neither the results nor a written note here. An
attended run of an exchange holding no grant writes nothing to a folder and
offers the downloads alone.

**An attended run belongs to its window.** It runs outside the page that started
it (`apps/web/src/recurring/attendedRunLauncher.ts`), so opening another page
stops it at no point. A store outside the pages
(`apps/web/src/recurring/attendedRuns.ts`) holds its state in memory, and pages
read it.

- **What the pages show.** The exchange's page shows the run as it stands, a wait
  for the partner told apart from the exchange with it, and
  the saved-exchanges list says "Running now." How it ended is held until the
  exchange's page has shown it and is left. Once the save of the sign-in an SFTP
  run was given has ended, an open exchange page reads what is saved again. Why
  this browser did not save it is held until that page shows it.
- **What ends it early.** [Stop this
  run](MANAGED_EXCHANGE_CUSTODY.md#stopping-a-waiting-run) on the exchange's
  page; the exchange's removal, while the run waits for the partner or where the
  confirmation said that it stops the run; and the end
  of the window, which the browser asks about first.
- **One at a time.** The window starts no second run of an exchange while one is
  in progress. The run+rotate lock keeps out another window's run and a scheduled
  one.
- **Its questions show over every page.** The partner's changed terms and an SFTP
  server's key are asked in a dialog that the app's root draws on whichever page
  is open (`apps/web/src/utils/questionOverPages.ts`). It names the exchange by
  its label, or where it has none by the partner's name from the last run here,
  said to be a name not verified, or says that the exchange is not named. Its
  buttons, its Close button and Escape answer it, and the last two answer no.
  Opening another page does not answer it, and neither does a click outside it.
  A question waits for the one asked before it, of whichever run. The end of the
  run's exchange with the partner, a stop, and the exchange's removal each
  withdraw the question, which answers no.
- **An answer counts only once the question has shown for half a second**
  (`ANSWER_DELAY_MS`), so that the second click of a double click, or a click or
  key press meant for the page below, answers nothing. Time in a hidden tab does
  not count, and the half second starts again when the tab is shown. The focus
  opens on the question's text, not on a button, and goes back there after an
  answer that did not count. A withdrawal does not wait.

**An attended run holds its files in its window.** The same store holds each
run's files in memory: the results, the record, the keys and the signed receipt
of a run that completed, and the record and the keys of one that stopped or
failed after it built a record.

- **What is offered.** Every file the folder did not take, or that had no folder,
  on the exchange's page, until the window is closed or reloaded. A file the
  folder took is let go once the completion screen is left. Each run has its own
  files: a later run replaces none. A downloaded file stays offered.
- **What the browser asks.** The window has its leave-page prompt armed while
  the run is under way, its folder writes included, and after that while any file
  it offers is not downloaded. Following a file's link counts as downloading it.
- **What is stored.** None of these files. The accounting of disclosures files
  what the record states, without its agreed terms, as it does for every run
  that sent. As soon as a file has no place but the window, the run writes one
  files-not-downloaded entry, below, which holds the run's time and the kinds of
  file not downloaded. It is rewritten as that set
  changes and removed when the set is empty. A store that refuses the entry,
  because it is full or holds a value this build cannot read, leaves none, and a
  later visit does not say that the files are missing. The page that offers the
  files does not show the entry.
- **What drops the files.** The clear, once the store has taken it, drops the
  files the window offered when it was asked, in every run. A file still being
  written to the folder is kept: where the folder then refuses it, it is offered
  and noted as usual. Removing the exchange, once the removal has committed,
  drops all of them, those being written included, and a run still under way
  then holds nothing when it ends. Dropping a file revokes its object URL. The
  writes of the entry and the clear run one after another, and a write names
  only files the window still holds, so no write puts back a dropped file.
- **Stated limit.** Each window holds the files of its own runs. A clear or a
  removal made in another window removes the entry and does not reach the files,
  which stay offered where they are until that window is closed or reloaded.

**The run's record goes into the folder with the results.** Every run that holds
a folder grant and built an [exchange record](EXCHANGE_RECORD.md) writes two
files there: the verification keys and the record, in that order, under the names the command line gives them ([Record and verification-keys
files](EXCHANGE_RECORD.md#record-and-verification-keys-files)). That is a
scheduled run and an attended one, a run that completed, with a results file or
without, and one that stopped after it sent, whose record states that in its
`outcome`.

- **One stamp per run.** The results file and the signed receipt are stamped with
  the record's `createdAt`, as the record files are, so a run's files sort and
  pair by name. A run that built no record stamps them with its own `runAt`.
- **When it is written.** After the run has settled and the accounting has taken
  the record or refused it, under the same queried-never-requested permission as
  the results. A scheduled run writes it before the results.
- **It is never replaced and never removed.** Where the folder already holds any
  of the two names, the write fails and writes neither, so one run's keys are
  never beside another run's record. Tabs of one browser take turns, under a
  Web Lock on the record's file name, where two runs built records in the same
  millisecond. No rule of this app deletes from the folder except the removal of
  the previous automatic backup, by the name its marker recorded.
- **A write that fails** changes neither the run's outcome, its results, nor its
  entry in the accounting. Keys that landed before the failure stay. A scheduled
  run's entry below states it as `recordNotWritten`. An attended run's surface
  states it, and its window offers both files. Neither says that the accounting shows
  the disclosure where the accounting refused the record.
- **Stated limits.** Another browser, or a command-line run, writing to the same
  folder takes no part in the lock. A context closed between the two writes
  leaves the keys alone, with no entry to say so.
- **The keys are written beside the record**, as the command line writes them. With
  the record and the input they can show which rows matched, whether or not the
  folder holds the results, so they are to be protected like results. Where the
  folder did not take both, a completed scheduled run parks the two on the entry
  for its results, as `recordFiles` below. A scheduled run with no such entry has
  lost those the folder refused. An attended run offers them in its window.

**What an entry holds.** One entry per run, in run order, as one of nine shapes.
Every shape holds `runAt` (ISO 8601 UTC, the run's own bookkeeping stamp). Every
shape but Files not downloaded also holds an optional `recordNotWritten` (`"ungranted"` \| `"write-failed"`), present where
the folder did not take both of the run's record files, and an optional
`disclosureNotFiled` (`true`), present where the accounting of disclosures
refused the run's record. Every shape but Files not downloaded and Files not
kept also holds an optional
`pairTableFactors`, the two declared record counts described under "What a run
projects and what it keeps" below, and an optional `columnNotes`, the lines the
run says of its columns
([The columns and cleaning a completed run saves](#the-columns-and-cleaning-a-completed-run-saves)),
unescaped:

| Shape | Further fields | What it means |
| --- | --- | --- |
| Results | `fileName` (the download name: the exchange's label and the run's stamp), `csv` (the results file as a `Blob`), optional `matchedRecordCount`, optional `fallback` (`"ungranted"` \| `"write-failed"`), optional `receipt`, optional `recordFiles`, optional `recordWritten` | The run's results, waiting for the operator; `fallback` names why a granted folder did not take them, and is absent where no grant was held. `recordFiles` is present where the folder did not take both of the run's record files and this browser stored them. `recordWritten`, `{fileName, directoryName}`, is present where the folder took both, and names the record's file and the folder |
| Written | `kind: "written"`, `fileName`, `directoryName` (the granted folder's own name, the leaf a handle reports -- no path is disclosed to the app), optional `matchedRecordCount`, optional `receipt`, optional `recordFiles` | The run's results are in the granted folder; this entry is the note saying where, and holds no rows. `recordFiles` is present where the folder did not take both of the run's record files and this browser stored them |
| Storage refused | `kind: "storage-refused"`, optional `receipt`, optional `receiptNotKept` (`true`), optional `recordWritten` | This browser would not store that run's results; the rows are gone and the run itself completed. `recordWritten` is as on the results shape. `receiptNotKept` is present where the run's signed receipt was to be kept here and this browser would not store it either |
| Too large | `kind: "too-large"`, `resultBytes` (what the results file weighed), optional `matchedRecordCount`, optional `fallback` (`"ungranted"` \| `"write-failed"`), optional `receipt`, optional `recordWritten`, as on the results shape | The run's results were above the size this browser keeps; none of them are here, none were shortened to fit, and the run itself stands. `fallback` names which folder outcome preceded the bound, on the same values the results shape holds, and is absent where no grant was held |
| Receipt | `kind: "receipt"`, `receipt` | The run signed a receipt and produced no results file |
| Record not written | `kind: "record-not-written"`, `recordNotWritten` (always present), optional `stopped` (`true`), optional `attended` (`true`) | The run left neither results nor a receipt here, and the folder did not take its record. `stopped` is present where the record's `outcome` says the run stopped after it sent, and absent where the exchange completed and a later step failed. `attended` is on entries an earlier version of the app wrote for a run the operator started and whose page was gone by then. `runAt` is the record's `createdAt` on a run that failed or was attended |
| Column notes | `kind: "column-notes"`, `columnNotes` (always present) | The run completed and left nothing else here |
| Files not kept | `kind: "files-not-kept"`, optional `resultsNotKept` (`true`), optional `receiptNotKept` (`true`), optional `fallback` (`"ungranted"` \| `"write-failed"`) | Read, and written by earlier versions of the app alone: a completed run the operator started and whose page was gone by then built the named files, and nothing kept them. `fallback` names why a granted folder did not take them, the results' cause where the two differ, and is absent where no grant was held. The entry holds no row, count, file name, or folder name. `runAt` is the record's `createdAt`, or the run's own stamp where it built no record |
| Files not downloaded | `kind: "files-not-downloaded"`, `files` (one or more of `"result"`, `"record"`, `"keys"`, `"receipt"`), optional `fallback` (`"ungranted"` \| `"write-failed"`), optional `stopped` (`true`) | The window that ran an attended run is the only place the named files are, and they are not downloaded. `fallback` names why a granted folder did not take them, the last refused write's cause where two differ, and is absent where no grant was held. `stopped` is present where the record's `outcome` says the run stopped after it sent. The entry holds no row, count, file name, folder name, or value the partner sent. `runAt` is the record's `createdAt`, or the run's own stamp where it built no record |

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
place of a written one, whose file stays in the folder. Where this browser would
not store a receipt entry that has `recordNotWritten`, the run records a
record-not-written entry in its place, which says nothing of the receipt.

A written entry is the one results shape that leaves no row value at rest in the
browser: the rows are in the operator's own folder, under whatever protection
that filesystem gives them, and the retention below applies to the note and to
any record files it holds. A
kept receipt holds no row value either: public certificates, signatures, the
agreed-terms hash, session-keyed payload MACs, the binder, and the partner's
linkage terms ([EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#signed-receipt-file),
"Contents and custody").

**The record files are parked on a results entry or a written one.**
`recordFiles` is `{record, keys}`, each `{fileName, content}`: the name the folder
would have given the file, and its whole text. It is written where the folder did
not take both files, and always holds both, so a folder that took the keys and
refused the record leaves the pair whole here and a second copy of the keys
there. The rows stay where they landed. A results entry an earlier version of the
app kept also holds `terms`, the [agreed-terms
file](EXCHANGE_RECORD.md#agreed-terms-file) of its version 1 record, and the page
offers it beside them. No other shape has the field, so the files are kept only
for a completed run whose results are kept, here or in the folder:

- **Nothing is kept** where the folder took both files, where no grant was held,
  where the results were above the bound or this browser would not store them,
  for a run with no results file, and for a run that failed.
- **The results come first.** Where the store refuses the entry with
  `recordFiles`, the run writes it once more without, and the next visit says that
  the run may not be checkable. Such an entry has `recordNotWritten` and no
  `recordFiles`.
- **What the next visit says.** Where the results went, and that the two files are
  here; where a write failed, also that the folder may hold a copy of the keys.
- **They go with the entry**: at the retention, by the clear, and with the
  exchange. No export reads this store.
- **What they disclose.** With the input, the keys can show which rows matched.

The results CSV, the run's signed receipt, and these files are the whole of what
is parked. The record is also filed to [the accounting of
disclosures](MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures), which
never holds the keys. A run that produced no result table -- a count-only
run, or one whose agreed terms give this party no output -- parks nothing but its
signed receipt, where it signed one, and the state of its record, where the folder
did not take it.

**What a run projects and what it keeps.** Two sizes, one measurement.

- **The bound.** A parked results file is bounded at **`MAX_PARKED_RESULT_BYTES`,
  which IS the web app's CSV intake cap `MAX_CSV_FILE_BYTES`**
  (`apps/web/src/psi/resultSizeProjection.ts`, `packages/csv/src/file.ts`),
  not a second figure: a result too large for this app to read back as an input
  is not one it holds at rest for the operator, so raising the intake cap raises
  this bound in the same edit. A unit test pins the derivation. The bound is
  weighed against the built file's own bytes, and only on the parking route --
  the granted folder takes a result of any size. `recordFiles` is not weighed: its
  files grow with the columns and the terms, not with the rows.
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
structural, as it does for the markers: the exporter reads only the record and
the accounting, which holds no row value. And the record schema drops a member it does not name rather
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
notes, and the recorded states -- drops the files its window holds of attended
runs, and removes the key itself, so no envelope is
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
unrecognized version, an unknown key, or an entry that is not one of the eight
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
the written and storage-refused shapes, `recordFiles` on the results and
written shapes, `recordWritten` on the results, too-large and storage-refused
shapes,
`receiptNotKept` on the storage-refused shape, `recordNotWritten` and
`disclosureNotFiled` on every shape that holds them -- or a shape added beside
them, as the receipt, record-not-written, files-not-kept, and
files-not-downloaded shapes are, leaves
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

**What it discloses at rest.** This store holds matched identifiers and disclosed payload values, unencrypted -- for every
entry but the written one, whose rows are in the granted folder instead -- and,
in `recordFiles`, verification keys. See
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#results-of-a-scheduled-run-at-rest),
which states the reach and the bounds, and claims no at-rest protection.

Removing a managed exchange erases its parked results in the same one-step
removal (see [Removing a managed
exchange](../MANAGED_EXCHANGE.md#removing-a-managed-exchange)).

**What a run stores once its exchange has been removed.** Nothing. Each of a
run's writes under the exchange's id -- its entry in the accounting of
disclosures, its note of a disclosure not filed or that may have been sent, its
parked results and notes, and a kept terms proposal -- looks for the record in
its own transaction, and writes nothing where the record is gone. The removal
deletes the record and everything beside it in one transaction, so whichever of
the two commits first, nothing stays under the removed id. The record is looked
for by its key and is not parsed, so an exchange this build cannot read still
takes a run's writes.

A removal stops this window's run where it waits for the partner, and a run
whose exchange another window removed ends before its key exchange ([Stopping a
waiting run](MANAGED_EXCHANGE_CUSTODY.md#stopping-a-waiting-run)). A run whose
exchange is removed after that point and before it stores its next secret fails,
at that write at the latest. A first run also fails at the store of the
partner's certificate or of the filled list of columns to receive. A run past
those writes ends as it would have, and raises no notice that a write failed. An
attended run that fails once its exchange is gone shows no failure: where its
page is open, the page says that the exchange was not found.

The confirmation of a removal says, where this window's run waits for the
partner, that the removal stops it. While any other run holds the exchange's
lock, in any context, it says that the run may still send data and that this
browser will hold no record of it. The page reads the lock on opening the
question and every 400 ms after, and says nothing where the
browser does not answer that query. Where the partner connects between the last
reading and the removal, after the question said that the removal stops the run,
the removal cuts the run, which ends the partner's run too, unless the run's
exchange with the partner is over. A limit: a run cut after it began to send may
have sent data, and this browser holds no record of it.

### What is cleared at app start

A build that did not look for the record before a run's write could leave an
entry under the id of a removed exchange. At app start, one readwrite
transaction over the record store and the five stores beside it reads the keys
of all six and deletes every entry whose exchange id no record is stored under:
the local state, the accounting of disclosures and the unfiled-run note, the
parked results, the SFTP sign-in and the TURN token
(`pruneRemovedExchangeEntries`, `managedExchangeStore.ts`).

- **Nothing is deleted on a failed read.** A database that does not open, or a
  read or a transaction that fails, deletes nothing, and the next start tries
  again.
- **An exchange being saved loses nothing.** Its record and what is saved with
  it are written in one transaction, which runs before this one or after it, and
  every later write beside the record looks for the record first.
- **A record this build cannot read counts as stored**, since its key is
  compared and its value is not parsed.
- **Only an entry keyed by an exchange id is deleted.** A key of any other
  shape is left, and the signing identities, which belong to no exchange, are not
  read.

The clearing runs only where the browser lists the database among those it
holds, so a page load in a browser that saved no exchange creates none. A
browser that cannot list its databases clears nothing.

## See also

- [MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md) - the record a run reads and writes: its fields, its versioning, and the partner's pin
- [MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md) - the custody of the stored secret: the single-owner invariant, the persist-before-success ordering, the export artifact, and the reconciling of an import
- [MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md) - the schedule object, the run window, and catch-up on wake
- [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md) - the guide to running a recurring exchange in the web app
